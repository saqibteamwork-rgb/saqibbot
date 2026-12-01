// commands/yt.js
'use strict';

/**
 * YouTube Downloader Engine (YTMP3 & YTMP4) - High Reliability Multi-Tier Edition
 * Features:
 * - Multi-source ytdlAuto: ytdl-lite + savetube.vip + savenow direct
 * - Proper RFC 'audio/mpeg' mimetype for seamless WhatsApp native audio playback
 * - In-Memory Link Cache for instant repeated requests
 * - Extended 75s download timeout + native fetch fallback to avoid timeout drops
 * - Commands:
 *     Audio: .play, .song, .ytmp3, .yta, .audio, .mp3, .music
 *     Video: .video, .ytmp4, .ytv, .yt, .ytdl, .mp4
 */

const axios = require('axios');
const yts = require('yt-search');
const ytdl = require('ytdl-lite');
const fsSync = require('fs');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const settings = require('../settings');
const { ytdlAuto } = require('../lib/ytdlScraper');
const { toAudio } = require('../lib/converter');

// 30-minute in-memory cache for ultra-smooth re-requests
const linkCache = new Map();

const USER_AGENTS = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36'
];

function isYoutubeUrl(text) {
    const patterns = [
        /youtube\.com\/watch\?v=/,
        /youtu\.be\//,
        /youtube\.com\/shorts\//,
        /youtube\.com\/embed\//,
        /m\.youtube\.com\/watch\?v=/
    ];
    return patterns.some(pattern => pattern.test(text));
}

/**
 * Parse duration string (e.g. "3:45", "1:02:15") into total seconds
 */
function parseDurationToSeconds(durationStr) {
    if (!durationStr || typeof durationStr !== 'string') return 0;
    const parts = durationStr.split(':').map(Number);
    if (parts.some(isNaN)) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
}

/**
 * High-Speed YouTube Search (Resolves in ~1s)
 */
async function searchYoutube(query) {
    // 1. Primary: yt-search
    try {
        const search = await yts(query);
        if (search?.videos?.length > 0) {
            const v = search.videos[0];
            return {
                title: v.title,
                url: v.url,
                author: v.author?.name || 'YouTube Creator',
                thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
                duration: v.timestamp || '0:00',
                seconds: v.seconds || parseDurationToSeconds(v.timestamp)
            };
        }
    } catch {}

    // 2. Fallback: ytdl-lite search
    try {
        const results = await ytdl.search(query, 1);
        if (results && results.length > 0) {
            const v = results[0];
            return {
                title: v.title || query,
                url: v.url || `https://www.youtube.com/watch?v=${v.id}`,
                author: v.author || 'YouTube Creator',
                thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
                duration: v.duration || '0:00',
                seconds: parseDurationToSeconds(v.duration)
            };
        }
    } catch {}

    throw new Error('Koi video nahi mili. Baraye meharbani title ya link dobara check karein.');
}

/**
 * Resolves Video / Audio Stream Links with Multi-Tier Fallback & Cache
 */
async function getYoutubeDownloadLinks(url, type = 'mp4') {
    const isAudio = (type === 'mp3' || type === 'audio');
    const format = isAudio ? 'mp3' : '360';

    // Check memory cache first (instant response)
    const cacheKey = `${type}:${url}`;
    const cached = linkCache.get(cacheKey);
    if (cached && (Date.now() - cached.time < 30 * 60 * 1000)) {
        return cached.data;
    }

    try {
        const result = await ytdlAuto(url, format);
        if (result && result.status && result.download_url) {
            const safeTitle = (result.title && String(result.title).trim().toLowerCase() !== 'unknown')
                ? result.title
                : null;
            const resultData = {
                title: safeTitle,
                author: result.author || 'YouTube Creator',
                thumbnail: result.thumbnail || null,
                duration: result.duration || null,
                mp3: isAudio ? result.download_url : null,
                mp4: isAudio ? null : result.download_url,
                fallback_url: result.fallback_url || null,
                headers: result.headers || null,
                engine: result.source || 'multi-source-ytdl'
            };
            linkCache.set(cacheKey, { time: Date.now(), data: resultData });
            return resultData;
        }
    } catch (e) {
        console.warn(`[YouTube DL] ytdlAuto error: ${e.message}`);
    }

    throw new Error('Download link generate nahi ho saka. Baraye meharbani kuch dair baad dobara koshish karein.');
}

/**
 * Resilient Binary Buffer Downloader (Axios with Node.js fetch fallback)
 * Propagates Innertube or CDN headers cleanly and blocks HTML/JSON bot gates.
 */
function getMediaHeaders(url, extraHeaders = null) {
    const needsY2Referer = /(?:y2down|savenow|savetube)/i.test(String(url || ''));
    return {
        'User-Agent': USER_AGENTS[0],
        'Accept': '*/*',
        ...(needsY2Referer ? { 'Referer': 'https://y2down.cc/', 'Origin': 'https://y2down.cc' } : {}),
        ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {})
    };
}

function looksLikeHtmlOrJson(buf) {
    if (!buf || buf.length === 0) return false;
    const headStr = buf.slice(0, 128).toString('utf8').trimStart().toLowerCase();
    return headStr.startsWith('<!doctype') || headStr.startsWith('<html') || headStr.startsWith('{');
}

async function fetchRangeChunk(url, headers, start, end, timeoutMs = 18000) {
    return await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: timeoutMs,
        headers: { ...headers, Range: `bytes=${start}-${end}` }
    });
}

/**
 * Downloads googlevideo.com streams in 512KB Range slices (concurrency 8)
 * to bypass single-stream bandwidth throttling.
 */
async function downloadGooglevideoChunked(url, headers, { maxBytes = 60 * 1024 * 1024, destPath = null, chunkBytes = 524288 } = {}) {
    if (!/googlevideo\.com/i.test(String(url || ''))) return null;
    try {
        const headBytes = Math.min(262144, chunkBytes);
        const first = await fetchRangeChunk(url, headers, 0, headBytes - 1, 15000);
        const ct = String(first.headers['content-type'] || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json')) return null;

        const firstBuf = Buffer.from(first.data);
        if (firstBuf.length <= 5000 || looksLikeHtmlOrJson(firstBuf)) return null;

        if (first.status === 200) {
            if (firstBuf.length > maxBytes) return null;
            if (destPath) {
                await fs.writeFile(destPath, firstBuf);
                return { destPath, size: firstBuf.length };
            }
            return firstBuf;
        }

        const cr = String(first.headers['content-range'] || '');
        const match = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
        if (first.status !== 206 || !match) return null;

        const firstEnd = Number(match[2]);
        const totalSize = Number(match[3]);
        if (!Number.isFinite(totalSize) || totalSize <= 5000 || totalSize > maxBytes) return null;

        const ranges = [];
        for (let s = firstEnd + 1; s < totalSize; s += chunkBytes) {
            ranges.push([s, Math.min(s + chunkBytes - 1, totalSize - 1)]);
        }

        if (destPath) {
            const fh = await fs.open(destPath, 'w');
            try {
                await fh.write(firstBuf, 0, firstBuf.length, 0);
                for (let i = 0; i < ranges.length; i += 8) {
                    const batch = ranges.slice(i, i + 8);
                    await Promise.all(batch.map(async ([s, e]) => {
                        const res = await fetchRangeChunk(url, headers, s, e);
                        if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
                        const b = Buffer.from(res.data);
                        await fh.write(b, 0, b.length, s);
                    }));
                }
            } finally {
                await fh.close().catch(() => {});
            }
            return { destPath, size: totalSize };
        }

        const outBuf = Buffer.allocUnsafe(totalSize);
        firstBuf.copy(outBuf, 0);
        for (let i = 0; i < ranges.length; i += 8) {
            const batch = ranges.slice(i, i + 8);
            await Promise.all(batch.map(async ([s, e]) => {
                const res = await fetchRangeChunk(url, headers, s, e);
                if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
                const b = Buffer.from(res.data);
                b.copy(outBuf, s, 0, Math.min(b.length, totalSize - s));
            }));
        }
        return outBuf;
    } catch (err) {
        if (destPath) {
            try { if (fsSync.existsSync(destPath)) fsSync.unlinkSync(destPath); } catch (_) {}
        }
        console.warn('[Googlevideo Chunked Warning]:', err.message);
        return null;
    }
}

async function downloadMediaBuffer(url, timeoutMs = 90000, extraHeaders = null) {
    const headers = getMediaHeaders(url, extraHeaders);

    if (/googlevideo\.com/i.test(String(url || ''))) {
        const chunked = await downloadGooglevideoChunked(url, headers, { maxBytes: 40 * 1024 * 1024 });
        if (Buffer.isBuffer(chunked) && chunked.length > 5000 && !looksLikeHtmlOrJson(chunked)) {
            return chunked;
        }
    }

    const wallTimeout = Math.min(Math.max(Number(timeoutMs) || 35000, 8000), 40000);

    let axTimedOut = false;
    try {
        const axCtrl = new AbortController();
        const axTimer = setTimeout(() => { axTimedOut = true; axCtrl.abort(); }, wallTimeout);
        let res;
        try {
            res = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: wallTimeout,
                signal: axCtrl.signal,
                headers
            });
        } finally {
            clearTimeout(axTimer);
        }
        const ct = String(res.headers['content-type'] || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json')) {
            throw new Error(`Invalid media content-type: ${ct}`);
        }
        const buf = Buffer.from(res.data);
        if (buf.length > 5000 && !looksLikeHtmlOrJson(buf)) {
            return buf;
        }
    } catch (err) {
        console.warn('[downloadMediaBuffer Axios Warning]:', err.message);
    }

    if (axTimedOut) return null;

    // Secondary fallback: Native fetch with strict body-read wall deadline
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), Math.min(wallTimeout, 25000));
        try {
            const fRes = await fetch(url, {
                headers,
                signal: ctrl.signal
            });
            if (fRes.ok) {
                const ct = String(fRes.headers.get('content-type') || '').toLowerCase();
                if (ct.includes('text/html') || ct.includes('application/json')) {
                    throw new Error(`Invalid media content-type: ${ct}`);
                }
                const ab = await fRes.arrayBuffer();
                const buf = Buffer.from(ab);
                if (buf.length > 5000 && !looksLikeHtmlOrJson(buf)) {
                    return buf;
                }
            }
        } finally {
            clearTimeout(timer);
        }
    } catch (fErr) {
        console.warn('[downloadMediaBuffer Fetch Warning]:', fErr.message);
    }

    return null;
}

/**
 * Resilient File-Based Downloader for Video (Streams chunk-by-chunk to disk)
 * Avoids Node.js 50MB arraybuffer heap crashes and guarantees genuine MP4 container.
 */
async function downloadMediaToFile(url, destPath, timeoutMs = 180000, extraHeaders = null) {
    const headers = getMediaHeaders(url, extraHeaders);

    const verifyFileValid = () => {
        if (!fsSync.existsSync(destPath)) return { valid: false, size: 0 };
        const size = fsSync.statSync(destPath).size;
        if (size <= 50000) return { valid: false, size };
        const fd = fsSync.openSync(destPath, 'r');
        const headBuf = Buffer.alloc(100);
        fsSync.readSync(fd, headBuf, 0, 100, 0);
        fsSync.closeSync(fd);
        if (looksLikeHtmlOrJson(headBuf)) {
            throw new Error('Downloaded file contains HTML/JSON bot challenge.');
        }
        return { valid: true, size };
    };

    // Zero-throttle chunked Range download directly to disk for googlevideo.com streams
    if (/googlevideo\.com/i.test(String(url || ''))) {
        const chunkedRes = await downloadGooglevideoChunked(url, headers, { maxBytes: 85 * 1024 * 1024, destPath });
        if (chunkedRes) {
            const check = verifyFileValid();
            if (check.valid) return { success: true, size: check.size };
        }
        try { if (fsSync.existsSync(destPath)) fsSync.unlinkSync(destPath); } catch (_) {}
    }

    const wallTimeout = Math.min(Math.max(Number(timeoutMs) || 60000, 10000), 65000);

    let axStreamTimedOut = false;
    // Primary: Axios streaming directly to disk with wall-clock deadline
    try {
        const axCtrl = new AbortController();
        const axTimer = setTimeout(() => { axStreamTimedOut = true; axCtrl.abort(); }, wallTimeout);
        try {
            const res = await axios({
                method: 'GET',
                url,
                responseType: 'stream',
                timeout: wallTimeout,
                signal: axCtrl.signal,
                headers
            });

            const ct = String(res.headers['content-type'] || '').toLowerCase();
            if (ct.includes('text/html') || ct.includes('application/json')) {
                throw new Error(`Server returned non-media content type (${ct})`);
            }

            const ws = fsSync.createWriteStream(destPath);
            res.data.pipe(ws);

            await new Promise((resolve, reject) => {
                ws.on('finish', resolve);
                ws.on('error', reject);
                res.data.on('error', reject);
            });

            const check = verifyFileValid();
            if (check.valid) return { success: true, size: check.size };
        } finally {
            clearTimeout(axTimer);
        }
    } catch (err) {
        console.warn('[downloadMediaToFile Axios Stream Warning]:', err.message);
        try { if (fsSync.existsSync(destPath)) fsSync.unlinkSync(destPath); } catch (_) {}
    }

    if (axStreamTimedOut) return { success: false };

    // Secondary fallback: Native fetch streaming
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), Math.min(wallTimeout, 45000));
        try {
            const fRes = await fetch(url, {
                headers,
                signal: ctrl.signal
            });

            if (fRes.ok && fRes.body) {
                const ct = String(fRes.headers.get('content-type') || '').toLowerCase();
                if (ct.includes('text/html') || ct.includes('application/json')) {
                    throw new Error(`Server returned non-media content type (${ct})`);
                }
                const { pipeline } = require('stream/promises');
                const { Readable } = require('stream');
                const ws = fsSync.createWriteStream(destPath);
                await pipeline(Readable.fromWeb(fRes.body), ws);

                const check = verifyFileValid();
                if (check.valid) return { success: true, size: check.size };
            }
        } finally {
            clearTimeout(timer);
        }
    } catch (fErr) {
        console.warn('[downloadMediaToFile Fetch Stream Warning]:', fErr.message);
        try { if (fsSync.existsSync(destPath)) fsSync.unlinkSync(destPath); } catch (_) {}
    }

    return { success: false };
}

/**
 * .ytmp3 / .song / .play / .yta / .audio / .mp3 / .music
 * Ultra-Fast Playable Audio Downloader
 */
async function ytmp3Command(sock, from, msg, args = []) {
    const query = args.join(' ').trim();
    if (!query) {
        return await sock.sendMessage(from, {
            text:
`╭━━━〔 🎵 *YOUTUBE AUDIO PLAYER* 〕━━━┈⊷
┃ 📌 *Usage:*
┃ 👉 *.play <song name ya youtube link>*
┃ 👉 *.song <song name>*
┃ 👉 *.ytmp3 <youtube link>*
┃
┃ 💡 *Example:*
┃ .play faasle kaavish
┃ .song despacito
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷
🚀 *${settings.botName || 'MR SAQIB MD'}*`
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '⚡', key: msg.key } }).catch(() => {});

    try {
        let videoInfo;
        if (isYoutubeUrl(query)) {
            const vidMatch = query.match(/(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i);
            const meta = vidMatch ? await yts({ videoId: vidMatch[1] }).catch(() => null) : null;
            videoInfo = {
                url: vidMatch ? `https://www.youtube.com/watch?v=${vidMatch[1]}` : query,
                title: meta?.title || 'YouTube Audio',
                thumbnail: meta?.thumbnail || null,
                seconds: meta?.seconds || 0,
                duration: meta?.timestamp || null
            };
        } else {
            videoInfo = await searchYoutube(query);
        }

        // Safety: Avoid multi-hour live streams that crash server memory (> 20 mins)
        if (videoInfo.seconds && videoInfo.seconds > 1200) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
            return await sock.sendMessage(from, {
                text: `⚠️ *Song Bohat Lamba Hai:* (${videoInfo.duration})\nServer par bot ko crash hone se bachane ke liye 20 minutes se chhota song select karein.`
            }, { quoted: msg });
        }

        const dlData = await getYoutubeDownloadLinks(videoInfo.url, 'mp3');
        const audioUrl = dlData.mp3;
        if (!audioUrl) throw new Error('Audio stream link generate nahi hua.');

        const finalTitle = dlData.title || videoInfo.title || 'audio';
        const cleanTitle = finalTitle.replace(/[\\/:*?"<>|]/g, '').slice(0, 60);

        // 1. Send Beautiful Song Info Card with Cover Art
        const thumbUrl = dlData.thumbnail || videoInfo.thumbnail || settings.websiteThumbnail;
        if (thumbUrl) {
            await sock.sendMessage(from, {
                image: { url: thumbUrl },
                caption:
`╭━━━〔 🎵 *${settings.botName || 'MR SAQIB MD'} PLAYER* 〕━━━┈⊷
┃ 📌 *Title:* ${finalTitle}
┃ 👤 *Channel:* ${dlData.author || videoInfo.author || 'YouTube'}
┃ ⏱️ *Duration:* ${videoInfo.duration || 'N/A'}
┃ ⚡ *Status:* Downloading Audio...
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
            }, { quoted: msg }).catch(() => {});
        }

        // 2. Fetch Audio Buffer directly for 100% Baileys delivery
        let audioBuffer = await downloadMediaBuffer(audioUrl, 75000, dlData.headers);
        if ((!audioBuffer || audioBuffer.length === 0) && dlData.fallback_url) {
            audioBuffer = await downloadMediaBuffer(dlData.fallback_url, 75000, dlData.headers);
        }

        // Fallback API tier re-resolve if primary CDN rejected/expired
        if (!audioBuffer || audioBuffer.length === 0) {
            linkCache.delete(`mp3:${videoInfo.url}`);
            try {
                const { ytdlAuto } = require('../lib/ytdlScraper');
                const fresh = await ytdlAuto(videoInfo.url, 'mp3', {
                    skipInnertube: true,
                    excludeSources: dlData.engine ? [dlData.engine] : []
                });
                if (fresh?.status && fresh?.download_url) {
                    audioBuffer = await downloadMediaBuffer(fresh.download_url, 75000, fresh.headers);
                }
            } catch (_) {}
        }

        // Local yt-dlp / ytdl-core fallback if CDN fetch failed
        if (!audioBuffer || audioBuffer.length === 0) {
            try {
                const mediaDl = require('../lib/media-dl');
                const local = await mediaDl.downloadAudio(videoInfo.url, { fallbackQuery: finalTitle });
                if (local?.buffer?.length > 1000) {
                    audioBuffer = local.buffer;
                }
            } catch (localErr) {
                console.warn('[YTMP3 Local Fallback Warning]:', localErr.message);
            }
        }

        // 3. Send Playable Audio with proper MP3 conversion if stream is M4A/MP4 container
        if (audioBuffer && audioBuffer.length > 0) {
            let finalAudioBuffer = audioBuffer;
            let finalMime = 'audio/mpeg';
            let finalExt = 'mp3';
            const isFtypContainer = audioBuffer.length > 12 &&
                (audioBuffer.slice(4, 8).toString('ascii') === 'ftyp' || audioBuffer.slice(0, 3).toString('hex') === '000000');
            if (isFtypContainer) {
                try {
                    const converted = await toAudio(audioBuffer, 'mp4');
                    if (converted && converted.length > 1000) {
                        finalAudioBuffer = converted;
                    } else {
                        finalMime = 'audio/mp4';
                        finalExt = 'm4a';
                    }
                } catch (_) {
                    finalMime = 'audio/mp4';
                    finalExt = 'm4a';
                }
            }
            await sock.sendMessage(from, {
                audio: finalAudioBuffer,
                mimetype: finalMime,
                fileName: `${cleanTitle}.${finalExt}`,
                ptt: false
            }, { quoted: msg });
        } else if (!/innertube/i.test(dlData.engine || '')) {
            // Stream URL fallback for non-header-locked CDNs
            await sock.sendMessage(from, {
                audio: { url: audioUrl },
                mimetype: 'audio/mpeg',
                fileName: `${cleanTitle}.mp3`,
                ptt: false
            }, { quoted: msg });
        } else {
            throw new Error('Audio stream download failed across all engines.');
        }

        await sock.sendMessage(from, { react: { text: '🎶', key: msg.key } }).catch(() => {});

    } catch (err) {
        console.error('[YTMP3 Error]:', err.message);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ *Audio download fail ho gayi:*\n_${err.message}_`
        }, { quoted: msg });
    }
}

/**
 * .ytmp4 / .video / .ytv / .yt / .ytdl / .mp4
 * High-Quality Video Downloader
 */
async function ytmp4Command(sock, from, msg, args = []) {
    const query = args.join(' ').trim();
    if (!query) {
        return await sock.sendMessage(from, {
            text:
`╭━━━〔 🎬 *YOUTUBE MP4 VIDEO DOWNLOADER* 〕━━━┈⊷
┃ 📌 *Usage:*
┃ 👉 *.ytmp4 <video name ya youtube link>*
┃ 👉 *.video <video name>*
┃ 👉 *.yt <video name>*
┃
┃ 💡 *Example:*
┃ .video faasle kaavish
┃ .ytmp4 https://youtu.be/...
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷
🚀 *${settings.botName || 'MR SAQIB MD'}*`
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '⚡', key: msg.key } }).catch(() => {});

    try {
        let videoInfo;
        if (isYoutubeUrl(query)) {
            const vidMatch = query.match(/(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i);
            const meta = vidMatch ? await yts({ videoId: vidMatch[1] }).catch(() => null) : null;
            videoInfo = {
                url: vidMatch ? `https://www.youtube.com/watch?v=${vidMatch[1]}` : query,
                title: meta?.title || 'YouTube Video',
                thumbnail: meta?.thumbnail || null,
                seconds: meta?.seconds || 0,
                duration: meta?.timestamp || null
            };
        } else {
            videoInfo = await searchYoutube(query);
        }

        // Safety: Avoid multi-hour videos
        if (videoInfo.seconds && videoInfo.seconds > 1200) {
            await sock.sendMessage(from, { react: { text: '⚠️', key: msg.key } }).catch(() => {});
            return await sock.sendMessage(from, {
                text: `⚠️ *Video Bohat Lambi Hai:* (${videoInfo.duration})\nServer memory limit ke mutabiq 20 minutes se kam video download karein.`
            }, { quoted: msg });
        }

        const dlData = await getYoutubeDownloadLinks(videoInfo.url, 'mp4');
        const videoUrl = dlData.mp4;
        if (!videoUrl) throw new Error('Video stream link generate nahi hua.');

        const finalTitle = dlData.title || videoInfo.title || 'video';
        const cleanTitle = finalTitle.replace(/[\\/:*?"<>|]/g, '').slice(0, 60);

        const caption =
`╭━━━〔 🎬 *YOUTUBE VIDEO* 〕━━━┈⊷
┃ 📌 *Title:* ${finalTitle}
┃ 👤 *Channel:* ${dlData.author || videoInfo.author || 'YouTube'}
┃ ⚡ *Powered by:* ${settings.botName || 'MR SAQIB MD'}
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`;

        // Download to temp file on disk for rock-solid Baileys video delivery without memory exhaustion
        const tempDir = path.join(process.cwd(), 'temp');
        if (!fsSync.existsSync(tempDir)) fsSync.mkdirSync(tempDir, { recursive: true });
        const tempFileName = `yt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.mp4`;
        const tempFilePath = path.join(tempDir, tempFileName);

        try {
            let dlResult = await downloadMediaToFile(videoUrl, tempFilePath, 180000, dlData.headers);
            if (!dlResult.success && dlData.fallback_url) {
                dlResult = await downloadMediaToFile(dlData.fallback_url, tempFilePath, 180000, dlData.headers);
            }
            if (!dlResult.success) {
                linkCache.delete(`mp4:${videoInfo.url}`);
                try {
                    const { ytdlAuto } = require('../lib/ytdlScraper');
                    const fresh = await ytdlAuto(videoInfo.url, '360', {
                        skipInnertube: true,
                        excludeSources: dlData.engine ? [dlData.engine] : []
                    });
                    if (fresh?.status && fresh?.download_url) {
                        dlResult = await downloadMediaToFile(fresh.download_url, tempFilePath, 180000, fresh.headers);
                    }
                } catch (_) {}
            }

            if (dlResult.success && fsSync.existsSync(tempFilePath)) {
                const videoBuffer = await fs.readFile(tempFilePath);
                await sock.sendMessage(from, {
                    video: videoBuffer,
                    mimetype: 'video/mp4',
                    fileName: `${cleanTitle}.mp4`,
                    caption
                }, { quoted: msg });
            } else {
                linkCache.delete(`mp4:${videoInfo.url}`);
                let localVideoBuf = null;
                try {
                    const mediaDl = require('../lib/media-dl');
                    const local = await mediaDl.downloadVideo(videoInfo.url, { fallbackQuery: finalTitle });
                    if (local?.buffer?.length > 50000) {
                        localVideoBuf = local.buffer;
                    }
                } catch (localErr) {
                    console.warn('[YTMP4 Local Fallback Warning]:', localErr.message);
                }

                if (localVideoBuf) {
                    await sock.sendMessage(from, {
                        video: localVideoBuf,
                        mimetype: 'video/mp4',
                        fileName: `${cleanTitle}.mp4`,
                        caption
                    }, { quoted: msg });
                } else if (!/innertube/i.test(dlData.engine || '')) {
                    await sock.sendMessage(from, {
                        video: { url: dlData.fallback_url || videoUrl },
                        mimetype: 'video/mp4',
                        fileName: `${cleanTitle}.mp4`,
                        caption
                    }, { quoted: msg });
                } else {
                    throw new Error('Video stream download failed across all engines.');
                }
            }
        } finally {
            try {
                if (fsSync.existsSync(tempFilePath)) {
                    await fs.unlink(tempFilePath);
                }
            } catch (_) {}
        }

        await sock.sendMessage(from, { react: { text: '🎬', key: msg.key } }).catch(() => {});

    } catch (err) {
        console.error('[YTMP4 Error]:', err.message);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ *Video download fail ho gayi:*\n_${err.message}_`
        }, { quoted: msg });
    }
}

module.exports = {
    ytmp3Command,
    ytmp4Command,
    downloadMediaBuffer
};
