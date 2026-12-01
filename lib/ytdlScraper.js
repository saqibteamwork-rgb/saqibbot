/**
 * ╭━━━[ MR SAQIB MD — MULTI-SOURCE YOUTUBE ENGINE ]━━━╮
 * ┃ Tier 1: ytdl-lite (Fastest, zero-dependency)
 * ┃ Tier 2: savetube.vip (AES Decrypted High-Speed CDN)
 * ┃ Tier 3: SaveNow Engine (Direct API Polling)
 * ┃ Supported: MP3 Audio & MP4 Video (360p / 720p)
 * ╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯
 */

'use strict';

const axios = require('axios');
const https = require('https');
const crypto = require('crypto');
const ytdl = require('ytdl-lite');

const agent = new https.Agent({ rejectUnauthorized: false });

// ═══════════════════════════════════════════════════════
// SOURCE 1: ytdl-lite Direct Stream Engine
// ═══════════════════════════════════════════════════════
async function ytdl_lite_engine(url, type = 'audio') {
    try {
        if (type === 'audio' || type === 'mp3') {
            const res = await ytdl.ytmp3(url);
            if (res && res.url) {
                return {
                    status: true,
                    title: res.title || 'YouTube Audio',
                    download_url: res.url,
                    thumbnail: res.thumbnail || '',
                    duration: res.duration || ''
                };
            }
        } else {
            const res = await ytdl.ytmp4(url, '360');
            if (res && res.url) {
                return {
                    status: true,
                    title: res.title || 'YouTube Video',
                    download_url: res.url,
                    thumbnail: res.thumbnail || '',
                    duration: res.duration || ''
                };
            }
        }
    } catch (e) {
        console.warn('[YTDL-Lite Engine Warning]:', e.message);
    }
    return { status: false };
}

// ═══════════════════════════════════════════════════════
// SOURCE 2: SaveTube.vip AES Decryption Engine (LIVE CDN)
// ═══════════════════════════════════════════════════════
const savetube = {
    api: {
        base: 'https://media.savetube.vip/api',
        cdn: '/random-cdn',
        info: '/v2/info',
        download: '/download'
    },
    headers: {
        accept: '*/*',
        'content-type': 'application/json',
        origin: 'https://save-tube.com',
        referer: 'https://save-tube.com/',
        'user-agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36'
    },
    crypto: {
        hexToBuffer: (hexString) => {
            const matches = hexString.match(/.{1,2}/g) || [];
            return Buffer.from(matches.join(''), 'hex');
        },
        decrypt: (enc) => {
            const secretKey = 'C5D58EF67A7584E4A29F6C35BBC4EB12';
            const data = Buffer.from(enc, 'base64');
            const iv = data.slice(0, 16);
            const content = data.slice(16);
            const key = savetube.crypto.hexToBuffer(secretKey);
            const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
            let decrypted = Buffer.concat([decipher.update(content), decipher.final()]);
            return JSON.parse(decrypted.toString());
        }
    },
    youtubeId: (url) => {
        if (!url) return null;
        const patterns = [
            /youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/,
            /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
            /youtube\.com\/v\/([a-zA-Z0-9_-]{11})/,
            /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
            /youtu\.be\/([a-zA-Z0-9_-]{11})/
        ];
        for (const p of patterns) {
            const match = url.match(p);
            if (match && match[1]) return match[1];
        }
        return null;
    },
    download: async (link, format = 'mp3') => {
        const id = savetube.youtubeId(link);
        if (!id) return { status: false };

        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const { data: cdnRes } = await axios.get(savetube.api.base + savetube.api.cdn, {
                    headers: savetube.headers,
                    timeout: 8000
                });
                const cdn = cdnRes.cdn;
                if (!cdn) continue;

                const { data: infoRes } = await axios.post('https://' + cdn + savetube.api.info, {
                    url: 'https://www.youtube.com/watch?v=' + id
                }, { headers: savetube.headers, timeout: 12000 });

                if (!infoRes || !infoRes.data) continue;
                const decrypted = savetube.crypto.decrypt(infoRes.data);

                const isAudio = format === 'mp3' || format === 'audio';
                const { data: dlRes } = await axios.post('https://' + cdn + savetube.api.download, {
                    id,
                    downloadType: isAudio ? 'audio' : 'video',
                    quality: isAudio ? '128' : '360',
                    key: decrypted.key
                }, { headers: savetube.headers, timeout: 15000 });

                if (dlRes?.data?.downloadUrl) {
                    return {
                        status: true,
                        title: decrypted.title || 'YouTube Media',
                        download_url: dlRes.data.downloadUrl,
                        thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
                        duration: decrypted.duration || ''
                    };
                }
            } catch (err) {
                console.warn(`[savetube.vip attempt ${attempt}]:`, err.message);
            }
        }
        return { status: false };
    }
};

// ═══════════════════════════════════════════════════════
// SOURCE 3: SaveNow Engine (Direct Polling)
// ═══════════════════════════════════════════════════════
const SaveNow = {
    _api: 'https://p.savenow.to',
    _key: 'dfcb6d76f2f6a9894gjkege8a4ab232222',
    _agent: agent,
    poll: async (url, limit = 15) => {
        for (let i = 0; i < limit; i++) {
            try {
                const { data } = await axios.get(url, {
                    httpsAgent: SaveNow._agent,
                    timeout: 15000,
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
                });
                if (data && data.success === 1 && data.download_url) return data;
                if (data && data.success === -1) break;
            } catch {}
            await new Promise((resolve) => setTimeout(resolve, 2000));
        }
        return null;
    }
};

async function ytdlv3_savenow(url, res = 'mp3') {
    try {
        const format = res === 'audio' || res === 'mp3' ? 'mp3' : (res || '360');
        const { data: init } = await axios.get(`${SaveNow._api}/ajax/download.php`, {
            params: {
                copyright: 0,
                format,
                url,
                api: SaveNow._key
            },
            httpsAgent: SaveNow._agent,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                'Referer': 'https://savenow.to/'
            },
            timeout: 20000
        });

        if (!init || !init.success || !init.progress_url) return { status: false };
        const result = await SaveNow.poll(init.progress_url);
        if (result && result.download_url) {
            return {
                status: true,
                title: init.info?.title || 'YouTube Media',
                download_url: result.download_url
            };
        }
        return { status: false };
    } catch {
        return { status: false };
    }
}

// ═══════════════════════════════════════════════════════
// MASTER MULTI-SOURCE YOUTUBE AUTO ENGINE
// ═══════════════════════════════════════════════════════
function extractVideoId(url) {
    if (!url) return null;
    const str = String(url).trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;
    return savetube.youtubeId(str);
}

function toCanonicalYoutubeUrl(url) {
    const id = extractVideoId(url);
    return id ? `https://www.youtube.com/watch?v=${id}` : String(url || '').trim();
}

function formatDurationSeconds(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n <= 0) return '';
    const mins = Math.floor(n / 60);
    const secs = Math.floor(n % 60);
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

const INNERTUBE_CLIENTS = [
    {
        id: 'android',
        ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
        clientNameHeader: '3',
        clientVersionHeader: '20.10.38',
        client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38',
            androidSdkVersion: 34,
            osName: 'Android',
            osVersion: '14',
            hl: 'en',
            gl: 'US'
        }
    },
    {
        id: 'ios',
        ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)',
        clientNameHeader: '5',
        clientVersionHeader: '20.10.4',
        client: {
            clientName: 'IOS',
            clientVersion: '20.10.4',
            deviceMake: 'Apple',
            deviceModel: 'iPhone16,2',
            osName: 'iPhone',
            osVersion: '18.3.2.22D82',
            hl: 'en',
            gl: 'US'
        }
    },
    {
        id: 'android_vr',
        ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        clientNameHeader: '28',
        clientVersionHeader: '1.60.19',
        client: {
            clientName: 'ANDROID_VR',
            clientVersion: '1.60.19',
            androidSdkVersion: 32,
            deviceMake: 'Oculus',
            deviceModel: 'Quest 3',
            osName: 'Android',
            osVersion: '12L',
            hl: 'en',
            gl: 'US'
        }
    }
];

function pickInnertubeFormat(streamingData, isAudio, quality = '360') {
    const muxed = (streamingData?.formats || []).filter((f) => f && f.url);
    const adaptive = (streamingData?.adaptiveFormats || []).filter((f) => f && f.url);

    if (isAudio) {
        const audioStreams = adaptive.filter((f) => /^audio\//i.test(f.mimeType || ''));
        const mp4Audio = audioStreams
            .filter((f) => /audio\/mp4/i.test(f.mimeType || ''))
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        const otherAudio = audioStreams
            .filter((f) => !/audio\/mp4/i.test(f.mimeType || ''))
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        const safeMuxed = muxed.filter((f) => {
            const cl = Number(f.contentLength || 0);
            return !cl || cl <= 25 * 1024 * 1024;
        });
        const ordered = [...mp4Audio.slice(0, 2), ...otherAudio.slice(0, 1), ...safeMuxed.slice(0, 1)];
        if (!ordered.length) return null;
        return { primary: ordered[0], fallback: ordered[1] || null, candidates: ordered };
    }

    const muxedMp4 = muxed.filter((f) => /video\/mp4/i.test(f.mimeType || ''));
    const targetH = parseInt(quality, 10) || 360;
    const sorted = (muxedMp4.length ? muxedMp4 : muxed).sort((a, b) => {
        const da = Math.abs((a.height || 360) - targetH);
        const db = Math.abs((b.height || 360) - targetH);
        return da - db;
    });
    if (!sorted.length) return null;
    return { primary: sorted[0], fallback: sorted[1] || null, candidates: sorted.slice(0, 3) };
}

async function probeStreamUrl(url, headers = null) {
    if (!url) return false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await axios.get(url, {
            responseType: 'stream',
            signal: ctrl.signal,
            timeout: 8000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                Accept: '*/*',
                ...(headers && typeof headers === 'object' ? headers : {})
            }
        });
        if (res.status !== 200 && res.status !== 206) {
            try { res.data?.destroy?.(); } catch (_) {}
            return false;
        }
        const ct = String(res.headers['content-type'] || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json')) {
            try { res.data?.destroy?.(); } catch (_) {}
            return false;
        }
        const sample = await new Promise((resolve) => {
            let buf = Buffer.alloc(0);
            const done = (b) => resolve(b);
            res.data.on('data', (chunk) => {
                buf = Buffer.concat([buf, chunk]);
                if (buf.length >= 128) {
                    try { res.data.destroy(); ctrl.abort(); } catch (_) {}
                    done(buf);
                }
            });
            res.data.on('end', () => done(buf));
            res.data.on('error', () => done(buf));
        });
        if (!sample || sample.length < 32) return false;
        const head = sample.slice(0, 64).toString('utf8').trimStart().toLowerCase();
        if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
            return false;
        }
        return true;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

// SOURCE 0 (Primary): Direct YouTube Innertube Player API (ANDROID -> IOS -> ANDROID_VR)
async function innertube_engine(url, res = 'mp3') {
    const id = extractVideoId(url);
    if (!id) throw new Error('Invalid YouTube video ID');
    const isAudio = (res === 'mp3' || res === 'audio');
    const quality = ['360', '480', '720'].includes(String(res)) ? String(res) : '360';

    let lastErr = null;
    for (const c of INNERTUBE_CLIENTS) {
        try {
            const { data } = await axios.post(
                'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
                {
                    context: { client: c.client },
                    videoId: id,
                    contentCheckOk: true,
                    racyCheckOk: true
                },
                {
                    timeout: 12000,
                    headers: {
                        'User-Agent': c.ua,
                        'Content-Type': 'application/json',
                        'X-YouTube-Client-Name': c.clientNameHeader,
                        'X-YouTube-Client-Version': c.clientVersionHeader,
                        'Origin': 'https://www.youtube.com'
                    }
                }
            );

            const status = data?.playabilityStatus?.status;
            if (status !== 'OK' || !data?.streamingData) {
                throw new Error(data?.playabilityStatus?.reason || `Playability: ${status || 'UNKNOWN'}`);
            }

            const picked = pickInnertubeFormat(data.streamingData, isAudio, quality);
            if (!picked?.primary?.url) {
                throw new Error(`No ${isAudio ? 'audio' : 'muxed mp4'} direct URL in ${c.id}`);
            }

            const streamHeaders = {
                'User-Agent': c.ua,
                'Accept': '*/*'
            };
            const candidates = (picked.candidates && picked.candidates.length)
                ? picked.candidates
                : [picked.primary, picked.fallback].filter(Boolean);
            let chosen = null;
            let chosenIdx = -1;
            for (let idx = 0; idx < candidates.length; idx++) {
                if (await probeStreamUrl(candidates[idx].url, streamHeaders)) {
                    chosen = candidates[idx];
                    chosenIdx = idx;
                    break;
                }
            }
            if (!chosen) {
                throw new Error(`Innertube ${c.id} stream returned 403/unplayable`);
            }
            const finalUrl = chosen.url;
            const altUrl = candidates[chosenIdx + 1]?.url || null;

            const details = data.videoDetails || {};
            const thumbs = details.thumbnail?.thumbnails || [];
            return {
                status: true,
                source: `youtube-innertube-${c.id}`,
                title: details.title || null,
                author: details.author || null,
                duration: formatDurationSeconds(details.lengthSeconds),
                thumbnail: thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
                download_url: finalUrl,
                fallback_url: altUrl,
                mimetype: chosen.mimeType || (isAudio ? 'audio/mp4' : 'video/mp4'),
                headers: streamHeaders
            };
        } catch (e) {
            lastErr = e;
            console.warn(`[Innertube ${c.id} warning]:`, e.message);
        }
    }
    throw lastErr || new Error('All Innertube clients failed');
}

// SOURCE 1: backend1.tioo.eu.org (ab-downloader API)
async function ab_downloader_engine(url, res = 'mp3') {
    const canonicalUrl = toCanonicalYoutubeUrl(url);
    const isAudio = (res === 'mp3' || res === 'audio');
    const { data } = await axios.get(
        `https://backend1.tioo.eu.org/api/downloader/youtube?url=${encodeURIComponent(canonicalUrl)}`,
        {
            timeout: 14000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': 'application/json'
            }
        }
    );
    const dlUrl = isAudio ? (data?.mp3 || data?.audio) : (data?.mp4 || data?.video);
    if (!data?.status || !dlUrl) {
        throw new Error('backend1.tioo.eu.org returned no stream');
    }
    return {
        status: true,
        source: 'ab-downloader',
        title: data.title || null,
        author: data.author || null,
        thumbnail: data.thumbnail || null,
        download_url: dlUrl,
        fallback_url: null
    };
}

// SOURCE 2: yt-dl-api.faizankhichi.me
async function faizankhichi_engine(url, res = 'mp3') {
    const canonicalUrl = toCanonicalYoutubeUrl(url);
    const isAudio = (res === 'mp3' || res === 'audio');
    const quality = ['360', '480', '720', '1080'].includes(String(res)) ? String(res) : '360';
    const endpoint = isAudio
        ? `https://yt-dl-api.faizankhichi.me/?url=${encodeURIComponent(canonicalUrl)}&format=mp3`
        : `https://yt-dl-api.faizankhichi.me/?url=${encodeURIComponent(canonicalUrl)}&format=mp4&quality=${quality}`;

    const { data } = await axios.get(endpoint, {
        timeout: 20000,
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Accept': 'application/json'
        }
    });

    if (!data?.success) {
        throw new Error(data?.error || 'yt-dl-api.faizankhichi.me returned unsuccessful response');
    }
    const dlUrl = data.downloadUrl || data.directUrl;
    if (!dlUrl) {
        throw new Error('yt-dl-api.faizankhichi.me returned empty downloadUrl');
    }

    const cleanTitle = (data.title && String(data.title).trim().toLowerCase() !== 'unknown')
        ? String(data.title).trim()
        : null;

    return {
        status: true,
        source: 'yt-dl-api.faizankhichi.me',
        title: cleanTitle,
        thumbnail: data.thumbnail || null,
        download_url: dlUrl,
        fallback_url: (data.directUrl && data.directUrl !== dlUrl) ? data.directUrl : null,
        format: data.format || (isAudio ? 'mp3' : 'mp4'),
        quality: data.quality || (isAudio ? '128' : quality)
    };
}

// SOURCE 3: januxyt.vercel.app (ERFAN-API fallback: ytaudio -> ytmp3 | ytvideo -> ytmp4)
async function januxyt_engine(url, res = 'mp3') {
    const canonicalUrl = toCanonicalYoutubeUrl(url);
    const isAudio = (res === 'mp3' || res === 'audio');
    const endpoints = isAudio ? ['ytaudio', 'ytmp3'] : ['ytvideo', 'ytmp4'];
    let lastErr = null;

    for (const ep of endpoints) {
        try {
            const { data } = await axios.get(
                `https://januxyt.vercel.app/api/${ep}?url=${encodeURIComponent(canonicalUrl)}`,
                {
                    timeout: 18000,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                        'Accept': 'application/json'
                    }
                }
            );
            const dlUrl = data?.download || data?.url;
            if (data?.ok && dlUrl && /^https?:\/\//i.test(dlUrl)) {
                const cleanTitle = (data.title && String(data.title).trim().toLowerCase() !== 'unknown')
                    ? String(data.title).trim()
                    : null;
                return {
                    status: true,
                    source: `januxyt-${ep}`,
                    title: cleanTitle,
                    author: data.author || null,
                    duration: data.duration ? formatDurationSeconds(data.duration) : null,
                    thumbnail: data.thumbnail || null,
                    download_url: dlUrl,
                    fallback_url: null
                };
            }
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('januxyt.vercel.app returned no usable stream');
}

async function ytdlAuto(url, res = 'mp3', opts = {}) {
    console.log(`[YTDL-Engine] Attempting download for: ${url} (format: ${res})`);

    const excluded = new Set(
        (Array.isArray(opts?.excludeSources) ? opts.excludeSources : [])
            .map((s) => String(s || '').toLowerCase())
            .filter(Boolean)
    );
    const isExcluded = (name) => {
        for (const ex of excluded) {
            if (ex === name || ex.includes(name) || name.includes(ex)) return true;
        }
        return false;
    };

    const rawTiers = [
        ...(!opts?.skipInnertube ? [{ name: 'innertube', fn: () => innertube_engine(url, res), preProbed: true }] : []),
        { name: 'ytdl-lite', fn: () => ytdl_lite_engine(url, res) },
        { name: 'januxyt', fn: () => januxyt_engine(url, res) },
        { name: 'faizankhichi', fn: () => faizankhichi_engine(url, res) },
        { name: 'ab-downloader', fn: () => ab_downloader_engine(url, res) },
        { name: 'savetube', fn: () => savetube.download(url, res) },
        { name: 'savenow', fn: () => ytdlv3_savenow(url, res) }
    ];
    const tiers = rawTiers.filter((t) => !isExcluded(t.name));

    for (let i = 0; i < tiers.length; i++) {
        const t = tiers[i];
        try {
            const out = await t.fn();
            if (out && out.status && out.download_url) {
                if (!t.preProbed) {
                    const ok = await probeStreamUrl(out.download_url, out.headers);
                    if (!ok) {
                        if (out.fallback_url && await probeStreamUrl(out.fallback_url, out.headers)) {
                            out.download_url = out.fallback_url;
                            out.fallback_url = null;
                        } else {
                            throw new Error(`${t.name} returned unreachable or non-media URL`);
                        }
                    }
                }
                console.log(`[YTDL-Engine] ✅ Tier ${i + 1} (${out.source || t.name}) succeeded!`);
                return out;
            }
        } catch (e) {
            console.warn(`[YTDL-Engine Tier ${i + 1} ${t.name} error]:`, e.message);
        }
    }

    return { status: false, error: 'All YouTube download sources exhausted.' };
}

module.exports = {
    ytdlAuto,
    probeStreamUrl,
    innertube_engine,
    ab_downloader_engine,
    faizankhichi_engine,
    januxyt_engine,
    ytdl_lite_engine,
    savetube,
    SaveNow,
    ytdlv3_savenow,
    extractVideoId
};
