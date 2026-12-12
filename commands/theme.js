'use strict';

/**
 * Owner-only Chat Theme, Bubble Color & Wallpaper Commands (MR SAQIB MD)
 * ----------------------------------------------------------------------
 * Handles `.theme`, `.bubblecolor`, `.wall`, `.themecheck` and aliases.
 */

const fs = require('fs');
const { proto, downloadMediaMessage, encryptedStream } = require('@whiskeysockets/baileys');
const {
    patchServerFile,
    patchProto,
    fixWallpaperMappings,
    resolveMessagesSendPath
} = require('../utils/chatThemePatch');

const COLORS = {
    red: 'FF0000', green: '00FF00', blue: '0000FF', yellow: 'FFFF00',
    orange: 'FF8000', pink: 'FF69B4', purple: '800080', black: '000000',
    white: 'FFFFFF', brown: 'A52A2A', grey: '808080', gray: '808080',
    cyan: '00FFFF', lime: '00FF00', gold: 'FFD700', silver: 'C0C0C0',
    maroon: '800000', navy: '000080', teal: '008080', magenta: 'FF00FF',
    violet: '8A2BE2', indigo: '4B0082', peach: 'FFDAB9', sky: '87CEEB',
    mint: '98FF98', coral: 'FF7F50', lavender: 'E6E6FA', crimson: 'DC143C',
    turquoise: '40E0D0'
};

const BUBBLES = {
    blue: 'Default-Blue@Minimal',
    tonal: 'Default-Blue@Tonal@Minimal',
    emerald: 'Emerald@Minimal',
    emeraldtonal: 'Emerald@Tonal@Minimal',
    pink: 'Pink@Minimal',
    red: 'Red@Minimal',
    royal: 'Royal-Blue@Minimal',
    purple: 'Tyrian-Purple@Minimal',
    green: 'WhatsApp-Green@Minimal'
};

const THEME_CMDS = new Set(['theme', 'chattheme', 'wallcolor']);
const BUBBLE_CMDS = new Set(['bubblecolor', 'chatbubble', 'bubblecolour']);
const WALL_CMDS = new Set(['wall', 'setwallpaper', 'chatwallpaper']);
const CHECK_CMDS = new Set(['themecheck', 'themestatus', 'checktheme']);

const SMALL_CAPS_MAP = {
    a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ғ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
    j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
    s: 's', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ'
};

function toSmallCaps(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/[a-z]/g, (c) => SMALL_CAPS_MAP[c] || c);
}

function normalizeHex(input) {
    const name = String(input || '').trim().toLowerCase();
    if (COLORS[name]) return '#' + COLORS[name] + 'FF';
    const clean = name.replace(/^#/, '').toUpperCase();
    if (/^[0-9A-F]{6}$/.test(clean)) return '#' + clean + 'FF';
    if (/^[0-9A-F]{8}$/.test(clean)) return '#' + clean;
    return null;
}

function toArgb(input) {
    const hex = normalizeHex(input);
    if (!hex) return null;
    return (0xFF000000 | parseInt(hex.slice(1, 7), 16)) >>> 0;
}

async function sendThemeSetting(sock, jid, setting, reply) {
    patchProto(proto);
    const serverState = globalThis.__stThemeServerPatch || patchServerFile();

    if (serverState === 'patched_cached') {
        await reply(
            '⚠️ sᴇʀᴠᴇʀ ᴘᴀᴛᴄʜ ᴡᴀs ᴀᴘᴘʟɪᴇᴅ ᴀғᴛᴇʀ ʙᴀɪʟᴇʏs ʟᴏᴀᴅᴇᴅ.\n' +
            'ᴘʟᴇᴀsᴇ ʀᴇsᴛᴀʀᴛ ᴛʜᴇ ʙᴏᴛ ᴏɴᴄᴇ ᴛᴏ ᴀᴄᴛɪᴠᴀᴛᴇ ᴄʜᴀᴛ ᴛʜᴇᴍᴇs.'
        );
        return 'restart';
    }
    if (typeof serverState === 'string' && serverState.startsWith('failed')) {
        await reply(`❌ ᴛʜᴇ sᴇʀᴠᴇʀ ᴘᴀᴛᴄʜ ᴄᴏᴜʟᴅ ɴᴏᴛ ʙᴇ ᴀᴘᴘʟɪᴇᴅ (${serverState}).`);
        return 'failed';
    }

    await sock.relayMessage(
        jid,
        {
            protocolMessage: {
                type: 34,
                chatThemeSetting: { settingTimestampMs: Date.now(), ...setting }
            }
        },
        { additionalAttributes: { type: 'media' } }
    );
    return 'sent';
}

function getQuotedImageContext(msg) {
    const raw = msg && msg.message;
    const ctxInfo =
        raw?.extendedTextMessage?.contextInfo ||
        raw?.imageMessage?.contextInfo ||
        raw?.videoMessage?.contextInfo ||
        null;
    const qm = ctxInfo?.quotedMessage || null;
    if (qm?.imageMessage) {
        return {
            key: {
                remoteJid: msg.key.remoteJid,
                id: ctxInfo.stanzaId,
                participant: ctxInfo.participant,
                remoteJidAlt: msg.key.remoteJidAlt
            },
            message: qm
        };
    }
    if (raw?.imageMessage) {
        return msg;
    }
    return null;
}

async function themeCommand(sock, from, msg, args = [], prefix = '.', ctx = {}) {
    prefix = prefix || '.';
    const cmdName = String(ctx?.commandName || 'theme').toLowerCase();
    const isOwner = Boolean(ctx?.isOwner || msg?.key?.fromMe);
    const botBrand = toSmallCaps(ctx?.botName || 'MR SAQIB MD');
    const footer = `\n\n> ᴘᴏᴡᴇʀᴇᴅ ʙʏ ${botBrand}`;
    const reply = (text) => sock.sendMessage(from, { text: text + footer }, { quoted: msg });
    const cmd = prefix + cmdName;

    if (!isOwner) {
        return reply('❌ ᴛʜɪs ᴄᴏᴍᴍᴀɴᴅ ɪs ғᴏʀ ᴛʜᴇ ʙᴏᴛ ᴏᴡɴᴇʀ ᴏɴʟʏ.');
    }

    const sub = String(args[0] || '').toLowerCase();

    if (THEME_CMDS.has(cmdName)) {
        if (!sub || sub === 'list' || sub === 'help') {
            return reply(
                `🎨 *ᴄʜᴀᴛ ᴛʜᴇᴍᴇ*\n\n` +
                `${cmd} <ᴄᴏʟᴏᴜʀ> — sᴇᴛ ᴀ sᴏʟɪᴅ ʙᴀᴄᴋɢʀᴏᴜɴᴅ ᴄᴏʟᴏᴜʀ\n` +
                `${cmd} ᴏғғ — ʀᴇᴍᴏᴠᴇ ᴛʜᴇ ᴛʜᴇᴍᴇ\n\n` +
                `ᴄᴏʟᴏᴜʀs: ${Object.keys(COLORS).map(toSmallCaps).join(', ')} — ᴏʀ ʜᴇx ʟɪᴋᴇ FF0000\n\n` +
                `⚠️ *ɴᴏᴛᴇ:* ɪɴ ɢʀᴏᴜᴘs, ʙᴏᴛ ᴍᴜsᴛ ʙᴇ ᴀᴅᴍɪɴ ғᴏʀ ᴇᴠᴇʀʏᴏɴᴇ ᴛᴏ sᴇᴇ ɪᴛ.`
            );
        }
        if (sub === 'off' || sub === 'clear' || sub === 'default') {
            const state = await sendThemeSetting(sock, from, { clearTheme: true }, reply);
            if (state === 'sent') return reply('✅ ᴛʜᴇᴍᴇ ᴄʟᴇᴀʀᴇᴅ. ʙᴀᴄᴋ ᴛᴏ ᴅᴇғᴀᴜʟᴛ.');
            return null;
        }
        const argb = toArgb(sub);
        if (argb == null) return reply(`❌ ᴜɴᴋɴᴏᴡɴ ᴄᴏʟᴏᴜʀ. ᴜsᴇ ${cmd} ʟɪsᴛ.`);
        const state = await sendThemeSetting(
            sock,
            from,
            { solidColor: { backgroundLightArgb: argb, backgroundDarkArgb: argb, isDoodleEnabled: false } },
            reply
        );
        if (state === 'sent') return reply(`✅ ʙᴀᴄᴋɢʀᴏᴜɴᴅ sᴇᴛ ᴛᴏ *${sub}* ғᴏʀ ᴇᴠᴇʀʏᴏɴᴇ ɪɴ ᴛʜɪs ᴄʜᴀᴛ.`);
        return null;
    }

    if (BUBBLE_CMDS.has(cmdName)) {
        if (!sub || sub === 'list' || sub === 'help') {
            return reply(`💬 *ʙᴜʙʙʟᴇ ᴄᴏʟᴏᴜʀ*\n\n${cmd} <ɴᴀᴍᴇ> — sᴇᴛ ʙᴜʙʙʟᴇs\n\n${Object.keys(BUBBLES).join(', ')}`);
        }
        const id = BUBBLES[sub];
        if (!id) return reply(`❌ ᴜɴᴋɴᴏᴡɴ ʙᴜʙʙʟᴇ. ᴜsᴇ ${cmd} ʟɪsᴛ.`);
        const state = await sendThemeSetting(sock, from, { colorSchemeId: id }, reply);
        if (state === 'sent') return reply(`✅ ʙᴜʙʙʟᴇ ᴄᴏʟᴏᴜʀ sᴇᴛ ᴛᴏ *${sub}* ғᴏʀ ᴇᴠᴇʀʏᴏɴᴇ.`);
        return null;
    }

    if (WALL_CMDS.has(cmdName)) {
        try {
            const quoted = getQuotedImageContext(msg);
            let media = null;
            if (quoted) {
                const buf = await downloadMediaMessage(quoted, 'buffer', {}, { logger: console });
                if (!Buffer.isBuffer(buf) || buf.length === 0) return reply('❌ ᴄᴏᴜʟᴅ ɴᴏᴛ ᴅᴏᴡɴʟᴏᴀᴅ ᴛʜᴀᴛ ɪᴍᴀɢᴇ.');
                media = buf;
            } else if (args[0] && /^https?:\/\//i.test(args[0])) {
                media = { url: args[0] };
            } else {
                return reply(`🖼️ *ᴡᴀʟʟᴘᴀᴘᴇʀ*\n\nʀᴇᴘʟʏ ᴛᴏ ᴀɴ ɪᴍᴀɢᴇ ᴡɪᴛʜ ${cmd}\nᴏʀ sᴇɴᴅ ${cmd} <ᴜʀʟ>`);
            }

            fixWallpaperMappings();
            if (typeof encryptedStream !== 'function') {
                return reply('❌ ᴛʜɪs ʙᴀɪʟᴇʏs ᴠᴇʀsɪᴏɴ ʜᴀs ɴᴏ ᴇɴᴄʀʏᴘᴛᴇᴅSᴛʀᴇᴀᴍ.');
            }

            const enc = await encryptedStream(media, 'chat-wallpaper-image', { logger: sock.logger || console });
            let directPath = null;
            try {
                const up = await sock.waUploadToServer(enc.encFilePath, {
                    mediaType: 'chat-wallpaper-image',
                    fileEncSha256B64: enc.fileEncSha256.toString('base64')
                });
                directPath = up && up.directPath;
            } finally {
                fs.promises.unlink(enc.encFilePath).catch(() => {});
            }

            if (!directPath) return reply('❌ ᴡᴀʟʟᴘᴀᴘᴇʀ ᴜᴘʟᴏᴀᴅ ғᴀɪʟᴇᴅ.');
            const state = await sendThemeSetting(
                sock,
                from,
                {
                    customImage: {
                        directPath,
                        mediaKey: enc.mediaKey,
                        fileEncSha256: enc.fileEncSha256,
                        fileSha256: enc.fileSha256,
                        dimLevel: 0
                    }
                },
                reply
            );
            if (state === 'sent') return reply('✅ ᴡᴀʟʟᴘᴀᴘᴇʀ sᴇᴛ ғᴏʀ ᴇᴠᴇʀʏᴏɴᴇ ɪɴ ᴛʜɪs ᴄʜᴀᴛ.');
            return null;
        } catch (err) {
            return reply('❌ ᴡᴀʟʟᴘᴀᴘᴇʀ ғᴀɪʟᴇᴅ: ' + (err && err.message ? err.message : String(err)));
        }
    }

    if (CHECK_CMDS.has(cmdName)) {
        try {
            globalThis.__stThemeServerPatch = patchServerFile();
            const { sendPath, pkgJsonPath } = resolveMessagesSendPath();

            let pkgVer = '?';
            try { pkgVer = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version || '?'; } catch (_) {}

            const src = fs.readFileSync(sendPath, 'utf8');
            const hasBranch = src.includes("return 'chat_theme';");
            const count = (src.match(/chat_theme/g) || []).length;

            let adminState = 'n/a (not a group)';
            if (String(from || '').endsWith('@g.us')) {
                try {
                    const md = ctx?.groupMetadata || await sock.groupMetadata(from);
                    const mePn = String(sock?.user?.id || '').split(':')[0].split('@')[0];
                    const meLid = String(sock?.user?.lid || '').split(':')[0].split('@')[0];
                    const p = (md.participants || []).find((x) => {
                        const pid = String(x.id || '').split(':')[0].split('@')[0];
                        const ppn = String(x.phoneNumber || '').split(':')[0].split('@')[0];
                        return (mePn && (pid === mePn || ppn === mePn)) || (meLid && pid === meLid);
                    });
                    adminState = p ? String(Boolean(p.admin)) : 'bot not in group?';
                } catch (_) {
                    adminState = 'lookup failed';
                }
            }

            return reply(
                `🔍 *ᴛʜᴇᴍᴇ ᴄʜᴇᴄᴋ*\n\n` +
                `ᴘᴀᴛᴄʜ sᴛᴀᴛᴇ: ${String(globalThis.__stThemeServerPatch)}\n` +
                `ʙᴀɪʟᴇʏs: ${pkgVer}\n` +
                `ʙʀᴀɴᴄʜ ɪɴ ғɪʟᴇ: ${hasBranch}\n` +
                `ᴄʜᴀᴛ_ᴛʜᴇᴍᴇ ᴍᴇɴᴛɪᴏɴs: ${count}\n` +
                `ʙᴏᴛ ɪs ɢʀᴏᴜᴘ ᴀᴅᴍɪɴ: ${adminState}`
            );
        } catch (err) {
            return reply('❌ ᴛʜᴇᴍᴇ ᴄʜᴇᴄᴋ ғᴀɪʟᴇᴅ: ' + (err && err.message ? err.message : String(err)));
        }
    }

    return null;
}

module.exports = themeCommand;
module.exports.meta = {
    aliases: [
        'theme', 'chattheme', 'wallcolor',
        'bubblecolor', 'chatbubble', 'bubblecolour',
        'wall', 'setwallpaper', 'chatwallpaper',
        'themecheck', 'themestatus', 'checktheme'
    ],
    access: 'owner',
    category: 'TOOLS'
};
