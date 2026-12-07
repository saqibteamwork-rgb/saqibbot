const { getContentType } = require('@whiskeysockets/baileys');
const {
    resolveMedia,
    unwrapMessage,
    isAutoVVEnabled,
    setAutoVV
} = require('../utils/viewOnceManager');

function getSessionAutoVV(sessionCtx) {
    if (sessionCtx?.userId && sessionCtx?.botData?.statusSettings) {
        return sessionCtx.botData.statusSettings[sessionCtx.userId]?.autovv !== false;
    }
    return isAutoVVEnabled();
}

function setSessionAutoVV(sessionCtx, enabled) {
    const boolVal = Boolean(enabled);
    if (sessionCtx?.userId && sessionCtx?.botData) {
        if (!sessionCtx.botData.statusSettings) sessionCtx.botData.statusSettings = {};
        if (!sessionCtx.botData.statusSettings[sessionCtx.userId]) {
            sessionCtx.botData.statusSettings[sessionCtx.userId] = {};
        }
        sessionCtx.botData.statusSettings[sessionCtx.userId].autovv = boolVal;
        if (typeof sessionCtx.saveBotData === 'function') {
            sessionCtx.saveBotData();
        }
        return true;
    }
    setAutoVV(boolVal);
    return true;
}

function extractContextInfo(cur) {
    if (!cur || typeof cur !== 'object') return null;
    const msgType = getContentType(cur);
    if (msgType && cur[msgType]?.contextInfo) {
        return cur[msgType].contextInfo;
    }
    return (
        cur.extendedTextMessage?.contextInfo ||
        cur.imageMessage?.contextInfo ||
        cur.videoMessage?.contextInfo ||
        cur.audioMessage?.contextInfo ||
        cur.documentMessage?.contextInfo ||
        cur.buttonsResponseMessage?.contextInfo ||
        null
    );
}

/**
 * View-Once (.vv / .autovv) command handler:
 * - `.autovv on|off|status` toggles per-session instant capture to owner's "You" self-chat
 * - `.vv` (reply to View-Once) recovers from RAM/disk cache, raw pre-arrival cache, or quoted download
 */
async function vvCommand(sock, from, msg, args = [], sessionCtx = {}) {
    try {
        const subCmd = (args[0] || '').toLowerCase().trim();
        const { cur } = unwrapMessage(msg?.message);
        const rawText = (
            cur?.conversation ||
            cur?.extendedTextMessage?.text ||
            cur?.imageMessage?.caption ||
            cur?.videoMessage?.caption ||
            ''
        ).trim().toLowerCase();
        const isAutoVvTrigger = /^\.?auto(vv|viewonce)\b/.test(rawText);

        if (subCmd === 'on' || subCmd === 'enable' || subCmd === 'true') {
            if (sessionCtx?.isOwner === false) {
                return await sock.sendMessage(from, {
                    text: '⛔ Only the bot owner can change `.autovv` settings.'
                }, { quoted: msg });
            }
            setSessionAutoVV(sessionCtx, true);
            return await sock.sendMessage(from, {
                text: '✅ *Auto View-Once (Auto-VV) ENABLED!*\n\nEvery incoming View-Once photo, video, voice note, or document will now be captured instantly and saved in your personal *"You"* Self-Chat.'
            }, { quoted: msg });
        }

        if (subCmd === 'off' || subCmd === 'disable' || subCmd === 'false') {
            if (sessionCtx?.isOwner === false) {
                return await sock.sendMessage(from, {
                    text: '⛔ Only the bot owner can change `.autovv` settings.'
                }, { quoted: msg });
            }
            setSessionAutoVV(sessionCtx, false);
            return await sock.sendMessage(from, {
                text: '⚠️ *Auto View-Once (Auto-VV) DISABLED!*\n\nView-Once messages are still cached temporarily so you can reply with `.vv` manually.'
            }, { quoted: msg });
        }

        if (subCmd === 'status' || subCmd === 'info' || (isAutoVvTrigger && !subCmd)) {
            const enabled = getSessionAutoVV(sessionCtx);
            const status = enabled ? '✅ ENABLED' : '❌ DISABLED';
            return await sock.sendMessage(from, {
                text: `📊 *Auto View-Once Status:* ${status}\n\n• \`.autovv on\` — Auto-save every incoming View-Once to your *"You"* chat\n• \`.autovv off\` — Disable auto-forward (manual \`.vv\` still works)\n• Reply to any View-Once with \`.vv\` to unlock it here`
            }, { quoted: msg });
        }

        const contextInfo = extractContextInfo(cur);
        const stanzaId = contextInfo?.stanzaId;
        const quoted = contextInfo?.quotedMessage;
        const participant = contextInfo?.participant;

        if (!quoted && !stanzaId) {
            return await sock.sendMessage(from, {
                text: '❌ *Please reply to a View-Once photo, video, or voice note with `.vv`!*\n\n💡 *Tip:* Use `.autovv on` to capture every View-Once automatically in your *"You"* chat.'
            }, { quoted: msg });
        }

        await sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {});

        const resolved = await resolveMedia({
            quoted,
            stanzaId,
            from,
            sock,
            participant,
            rawQuotedMessage: quoted
        });

        if (!resolved || !resolved.buffer) {
            return await sock.sendMessage(from, {
                text: '❌ *Could not retrieve View-Once media!*\n\nThis usually happens if the bot restarted after that message arrived and WhatsApp expired its media key.\n\n✨ *Tip:* Keep `.autovv on` enabled so every incoming View-Once is captured & saved to your *"You"* chat the instant it arrives!'
            }, { quoted: msg });
        }

        const { buffer, mediaType, mimetype, caption, ptt, fileName, source } = resolved;
        const capLines = ['🔓 *View-Once Unlocked*'];
        if (caption) capLines.push('', caption);
        if (source === 'cache_ram' || source === 'cache_disk') {
            capLines.push('', '_Recovered from View-Once Cache_');
        }
        const finalCaption = capLines.join('\n');

        if (mediaType === 'image') {
            await sock.sendMessage(from, { image: buffer, caption: finalCaption }, { quoted: msg });
        } else if (mediaType === 'video') {
            await sock.sendMessage(from, { video: buffer, caption: finalCaption }, { quoted: msg });
        } else if (mediaType === 'audio') {
            await sock.sendMessage(from, {
                audio: buffer,
                mimetype: mimetype || 'audio/mp4',
                ptt: Boolean(ptt)
            }, { quoted: msg });
        } else {
            await sock.sendMessage(from, {
                document: buffer,
                mimetype: mimetype || 'application/octet-stream',
                fileName: fileName || `viewonce_${Date.now()}.bin`,
                caption: finalCaption
            }, { quoted: msg });
        }

        await sock.sendMessage(from, { react: { text: '🔓', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('[vvCommand Error]:', err.message);
        await sock.sendMessage(from, {
            text: `❌ Error retrieving View-Once: ${err.message}`
        }, { quoted: msg }).catch(() => {});
    }
}

module.exports = vvCommand;
