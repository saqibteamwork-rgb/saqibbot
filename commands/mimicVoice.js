// commands/mimicVoice.js
'use strict';

/**
 * MR SAQIB MD :: Universal Mirror / Mimic Engine (.mt)
 * ============================================================================
 * Features:
 * - .mt        : Replies to ANY message (Voice Note/Audio, Image, Video/GIF,
 *                Sticker, Document/File, View-Once, Location, or Text) and
 *                re-sends the exact same item from our own side!
 * - .mt voice  : Extracts audio from replied video/audio & sends as PTT Voice Note.
 * - .mt fresh  : Sends without quoting the original message (standalone).
 * - .mt keep   : Does not delete the .mt command message if sent by me.
 * - .mt d      : Full usage guide and examples.
 * ============================================================================
 */

const { downloadContentFromMessage, downloadMediaMessage } = require('@whiskeysockets/baileys');
const fs = require('fs-extra');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');
const crypto = require('crypto');
const {
    detectUnsafeCrashPayload,
    sendOrRelayRestoredPayload
} = require('./getcode');

ffmpeg.setFfmpegPath(ffmpegStatic);

const TEMP_DIR = path.join(__dirname, '..', 'temp');
fs.ensureDirSync(TEMP_DIR);

async function streamToBuffer(stream) {
    let buffer = Buffer.alloc(0);
    for await (const chunk of stream) {
        buffer = Buffer.concat([buffer, chunk]);
    }
    return buffer;
}

function unwrapMessage(msgObj) {
    if (!msgObj || typeof msgObj !== 'object') return null;
    let curr = msgObj;
    let depth = 0;
    while (curr && depth < 6) {
        if (curr.ephemeralMessage?.message) {
            curr = curr.ephemeralMessage.message;
        } else if (curr.viewOnceMessage?.message) {
            curr = curr.viewOnceMessage.message;
        } else if (curr.viewOnceMessageV2?.message) {
            curr = curr.viewOnceMessageV2.message;
        } else if (curr.viewOnceMessageV2Extension?.message) {
            curr = curr.viewOnceMessageV2Extension.message;
        } else if (curr.documentWithCaptionMessage?.message) {
            curr = curr.documentWithCaptionMessage.message;
        } else if (curr.audioStickerMessage?.message) {
            curr = curr.audioStickerMessage.message;
        } else {
            break;
        }
        depth++;
    }
    return curr;
}

function extractContextInfo(msg) {
    const raw = msg?.message;
    if (!raw || typeof raw !== 'object') return null;
    const unwrapped = unwrapMessage(raw) || raw;
    for (const candidate of [unwrapped, raw]) {
        if (!candidate || typeof candidate !== 'object') continue;
        for (const key of Object.keys(candidate)) {
            if (candidate[key] && typeof candidate[key] === 'object' && candidate[key].contextInfo) {
                return candidate[key].contextInfo;
            }
        }
    }
    return null;
}

/**
 * Inspects msg for ANY quoted or direct media/text/location/contact to mirror
 */
function findMimicContent(msg) {
    const contextInfo = extractContextInfo(msg);
    const rawQuoted = contextInfo?.quotedMessage || null;

    if (rawQuoted) {
        const q = unwrapMessage(rawQuoted) || rawQuoted;
        if (q.audioMessage) return { kind: 'audio', media: q.audioMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.stickerMessage) return { kind: 'sticker', media: q.stickerMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.imageMessage) return { kind: 'image', media: q.imageMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.videoMessage) return { kind: 'video', media: q.videoMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.documentMessage) return { kind: 'document', media: q.documentMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.locationMessage) return { kind: 'location', media: q.locationMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.contactMessage) return { kind: 'contact', media: q.contactMessage, quoted: rawQuoted, unwrapped: q, contextInfo };
        if (q.contactsArrayMessage || q.interactiveMessage || q.buttonsMessage || q.listMessage || q.templateMessage || q.pollCreationMessage || q.pollCreationMessageV3) {
            return { kind: 'proto', quoted: rawQuoted, unwrapped: q, contextInfo };
        }
        const extCtx = q.extendedTextMessage?.contextInfo;
        if (q.extendedTextMessage && (extCtx?.externalAdReply || extCtx?.forwardedNewsletterMessageInfo || q.extendedTextMessage.matchedText)) {
            return { kind: 'proto', quoted: rawQuoted, unwrapped: q, contextInfo };
        }

        const qText = q.conversation ||
                      q.extendedTextMessage?.text ||
                      q.buttonsResponseMessage?.selectedDisplayText ||
                      '';
        if (qText && qText.trim()) {
            return { kind: 'text', text: qText, quoted: rawQuoted, unwrapped: q, contextInfo };
        }
    }

    // Direct message fallback (e.g. image/video/doc sent with `.mt` caption)
    const direct = unwrapMessage(msg?.message) || msg?.message;
    if (direct) {
        if (direct.audioMessage) return { kind: 'audio', media: direct.audioMessage, quoted: null, unwrapped: direct, contextInfo: null };
        if (direct.stickerMessage) return { kind: 'sticker', media: direct.stickerMessage, quoted: null, unwrapped: direct, contextInfo: null };
        if (direct.imageMessage) return { kind: 'image', media: direct.imageMessage, quoted: null, unwrapped: direct, contextInfo: null };
        if (direct.videoMessage) return { kind: 'video', media: direct.videoMessage, quoted: null, unwrapped: direct, contextInfo: null };
        if (direct.documentMessage) return { kind: 'document', media: direct.documentMessage, quoted: null, unwrapped: direct, contextInfo: null };
    }

    return null;
}

async function downloadMimicMedia(sock, from, msg, found) {
    const mediaObj = found.media;
    const downloadType = found.kind;

    let rawBuffer = null;

    // 1. Try Baileys downloadMediaMessage with automatic reuploadRequest (handles expired 403 CDN URLs)
    try {
        const targetMsgToDownload = {
            key: {
                remoteJid: from,
                id: found.contextInfo?.stanzaId || msg.key.id,
                participant: found.contextInfo?.participant,
                fromMe: false
            },
            message: found.unwrapped || found.quoted || msg.message
        };

        rawBuffer = await downloadMediaMessage(
            targetMsgToDownload,
            'buffer',
            {},
            {
                logger: sock.logger,
                reuploadRequest: sock.updateMediaMessage ? sock.updateMediaMessage.bind(sock) : undefined
            }
        );
    } catch (downloadErr) {
        console.log('[MimicEngine] downloadMediaMessage failed, falling back to stream:', downloadErr.message);
    }

    // 2. Fallback to direct stream
    if (!rawBuffer || rawBuffer.length === 0) {
        try {
            const stream = await downloadContentFromMessage(mediaObj, downloadType);
            rawBuffer = await streamToBuffer(stream);
        } catch (streamErr) {
            console.error('[MimicEngine] Stream Download Error:', streamErr.message);
        }
    }

    return rawBuffer;
}

async function convertToOpusPtt(rawBuffer, sourceExt = 'audio') {
    const randId = crypto.randomBytes(6).toString('hex');
    const inPath = path.join(TEMP_DIR, `${randId}_in.${sourceExt}`);
    const outPath = path.join(TEMP_DIR, `${randId}_out.ogg`);

    try {
        await fs.writeFile(inPath, rawBuffer);
        await new Promise((resolve, reject) => {
            ffmpeg(inPath)
                .toFormat('ogg')
                .audioCodec('libopus')
                .audioChannels(1)
                .audioFrequency(48000)
                .on('end', resolve)
                .on('error', reject)
                .save(outPath);
        });
        return await fs.readFile(outPath);
    } catch (convErr) {
        console.error('[MimicEngine Audio Conversion Error]:', convErr.message);
        return rawBuffer;
    } finally {
        try { await fs.remove(inPath); } catch {}
        try { await fs.remove(outPath); } catch {}
    }
}

/**
 * .mt / .mimic / .voicecopy / .mirrorvoice
 * Mirrors/resends ANY replied voice note, audio, image, video, sticker, document, or text from our side
 */
async function mtCommand(sock, from, msg, args = []) {
    try {
        const rawArgs = (args || []).map(a => String(a).trim().toLowerCase());
        const firstArg = rawArgs[0] || '';

        if (['d', 'help', 'guide'].includes(firstArg)) {
            return await sock.sendMessage(from, {
                text:
`╭━━━〔 🔄 *UNIVERSAL MIRROR / MIMIC (.mt)* 〕━━━┈⊷
┃ 📌 *Description:*
┃ Kisi bhi aayi hui cheez — *Voice Note, Audio, Image,*
┃ *Video/GIF, Sticker, File/Document, View-Once* ya *Text* —
┃ ko bilkul same hamari taraf se wapas send karta hai!
┃
┃ 💡 *Kaise Use Karein:*
┃ 1️⃣ Kisi bhi message ko *Reply* karein.
┃ 2️⃣ Type karein: *.mt*
┃ 3️⃣ Bot wahi cheez hamari taraf se send kar dega!
┃
┃ ⚙️ *Options:*
┃ 👉 *.mt*       ➜ Original message ko reply karke mirror karein
┃ 👉 *.mt fresh* ➜ Bina quote ke fresh message send karein
┃ 👉 *.mt voice* ➜ Video/Audio ko PTT Voice Note bana kar bhejein
┃ 👉 *.mt keep*  ➜ .mt message ko chat se delete nahi karega
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
            }, { quoted: msg });
        }

        const found = findMimicContent(msg);

        if (!found) {
            return await sock.sendMessage(from, {
                text:
`╭━━━〔 🔄 *MIRROR ENGINE (.mt)* 〕━━━┈⊷
┃ ⚠️ *Kisi bhi Message ko Reply karein!*
┃
┃ ✅ *Supported:*
┃ • 🎙️ Voice Notes / Audio
┃ • 🖼️ Images / View-Once
┃ • 🎬 Videos / GIFs
┃ • 🎨 Stickers
┃ • 📄 Files / Documents
┃ • 📝 Text / Links
┃
┃ 💡 *Example:* Kisi message ko reply karke *.mt* ya *.mt fresh* likhein!
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
            }, { quoted: msg });
        }

        // Build target quote key
        let targetQuoted = null;
        const wantsFresh = rawArgs.includes('fresh') || rawArgs.includes('noquote') || rawArgs.includes('raw');
        const wantsVoice = rawArgs.includes('voice') || rawArgs.includes('ptt') || rawArgs.includes('audio');

        if (!wantsFresh && found.contextInfo?.stanzaId) {
            const isGroup = from.endsWith('@g.us');
            targetQuoted = {
                key: {
                    remoteJid: from,
                    fromMe: false,
                    id: found.contextInfo.stanzaId,
                    ...(isGroup && found.contextInfo.participant ? { participant: found.contextInfo.participant } : {})
                },
                message: found.quoted
            };
        }

        const sendOpts = {
            quoted: wantsFresh ? undefined : (targetQuoted || msg)
        };

        // 1. Plain text
        if (found.kind === 'text') {
            await sock.sendMessage(from, { react: { text: '💬', key: msg.key } }).catch(() => {});
            await sock.sendMessage(from, { text: found.text }, sendOpts);
        } else if (found.kind === 'location') {
            await sock.sendMessage(from, { react: { text: '📍', key: msg.key } }).catch(() => {});
            await sock.sendMessage(from, {
                location: {
                    degreesLatitude: found.media.degreesLatitude,
                    degreesLongitude: found.media.degreesLongitude,
                    name: found.media.name || undefined,
                    address: found.media.address || undefined
                }
            }, sendOpts);
        } else if (found.kind === 'contact') {
            await sock.sendMessage(from, { react: { text: '👤', key: msg.key } }).catch(() => {});
            await sock.sendMessage(from, {
                contacts: {
                    displayName: found.media.displayName || 'Contact',
                    contacts: [{ vcard: found.media.vcard }]
                }
            }, sendOpts);
        } else if (found.kind === 'proto') {
            const unsafe = detectUnsafeCrashPayload(found.unwrapped);
            if (unsafe) {
                await sock.sendMessage(from, { react: { text: '🚫', key: msg.key } }).catch(() => {});
                return await sock.sendMessage(from, {
                    text: `🚫 *Blocked:* ${unsafe}`
                }, { quoted: msg });
            }
            await sock.sendMessage(from, { react: { text: '🔄', key: msg.key } }).catch(() => {});
            await sendOrRelayRestoredPayload(sock, from, sendOpts.quoted || null, found.unwrapped);
        } else {
            // 2. Media types (audio, image, video, sticker, document)
            const reactIcon = found.kind === 'audio' ? '🎙️' : found.kind === 'sticker' ? '🎨' : '🔄';
            await sock.sendMessage(from, { react: { text: reactIcon, key: msg.key } }).catch(() => {});

            const rawBuffer = await downloadMimicMedia(sock, from, msg, found);
            if (!rawBuffer || rawBuffer.length === 0) {
                await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
                return await sock.sendMessage(from, {
                    text: "❌ *Media download nahi ho saki!*\nYeh file WhatsApp server par expire ho chuki hai. Kisi fresh message ko reply karein."
                }, { quoted: msg });
            }

            const mediaObj = found.media;
            const isAudioDoc = found.kind === 'document' && String(mediaObj.mimetype || '').startsWith('audio/');

            if (found.kind === 'audio' || ((found.kind === 'video' || isAudioDoc) && wantsVoice)) {
                const isAlreadyOpusOgg = (mediaObj.mimetype || '').includes('ogg') && (mediaObj.mimetype || '').includes('opus');
                const isPtt = Boolean(mediaObj.ptt);
                const finalAudioBuffer = (!isAlreadyOpusOgg && (!isPtt || found.kind === 'video' || isAudioDoc))
                    ? await convertToOpusPtt(rawBuffer, found.kind === 'video' ? 'mp4' : 'audio')
                    : rawBuffer;

                await sock.sendMessage(from, {
                    audio: finalAudioBuffer,
                    mimetype: 'audio/ogg; codecs=opus',
                    ptt: true,
                    seconds: mediaObj.seconds || undefined,
                    waveform: mediaObj.waveform || undefined
                }, sendOpts);
            } else if (found.kind === 'sticker') {
                await sock.sendMessage(from, { sticker: rawBuffer }, sendOpts);
            } else if (found.kind === 'image') {
                const cleanedCaption = found.contextInfo ? (mediaObj.caption || '') : '';
                await sock.sendMessage(from, {
                    image: rawBuffer,
                    ...(cleanedCaption ? { caption: cleanedCaption } : {})
                }, sendOpts);
            } else if (found.kind === 'video') {
                const cleanedCaption = found.contextInfo ? (mediaObj.caption || '') : '';
                await sock.sendMessage(from, {
                    video: rawBuffer,
                    ...(cleanedCaption ? { caption: cleanedCaption } : {}),
                    ...(mediaObj.gifPlayback ? { gifPlayback: true } : {})
                }, sendOpts);
            } else {
                const cleanedCaption = found.contextInfo ? (mediaObj.caption || '') : '';
                await sock.sendMessage(from, {
                    document: rawBuffer,
                    mimetype: mediaObj.mimetype || 'application/octet-stream',
                    fileName: mediaObj.fileName || 'file.bin',
                    ...(cleanedCaption ? { caption: cleanedCaption } : {})
                }, sendOpts);
            }
        }

        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

        // If triggered by owner/me, auto-delete the .mt trigger message unless `.mt keep`
        if (msg.key.fromMe && !rawArgs.includes('keep')) {
            try {
                await sock.sendMessage(from, { delete: msg.key });
            } catch {}
        }

    } catch (e) {
        console.error('[mtCommand Error]:', e);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `❌ *Mirror Failed:* ${e.message || 'Unknown error'}`
        }, { quoted: msg });
    }
}

module.exports = { mtCommand, findMimicContent };
