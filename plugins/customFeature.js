'use strict';

/**
 * MR SAQIB MD :: Universal Custom Feature / Command Saver (.addft / .addff / .delft / .listft)
 * ============================================================================
 * Owner-only saving of ANY WhatsApp content — stickers, images, videos, GIFs,
 * audio/voice notes, files/documents, code snippets, product texts, locations,
 * contacts, polls, or interactive button menus — under custom commands (e.g. `.saqibimg`).
 * Saved persistently on server so ANY user can run `.<name>` anytime.
 * ============================================================================
 */

const { downloadContentFromMessage, downloadMediaMessage } = require('@whiskeysockets/baileys');
const { cmd } = require('../command');
const store = require('../utils/customFeatureStore');
const { unwrapMessage, extractContextInfo } = require('../commands/getcode');

function parseFeatureCommandArgs(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { name: '', rest: '', hasPipe: false };

    const parenMatch = raw.match(/^\(([^)]+)\)(?:\s*([\s\S]*))?$/);
    if (parenMatch) {
        const cleanName = store.normalizeCmdName(parenMatch[1]);
        let rest = (parenMatch[2] || '').trim();
        let hasPipe = false;
        if (rest.startsWith('|')) {
            hasPipe = true;
            rest = rest.slice(1).trim();
        }
        return { name: cleanName, rest, hasPipe };
    }

    const firstMatch = raw.match(/^([^\s|]+)([\s\S]*)$/);
    if (!firstMatch) return { name: '', rest: '', hasPipe: false };

    const cleanName = store.normalizeCmdName(firstMatch[1]);
    let rest = (firstMatch[2] || '');
    const trimmedRest = rest.trimStart();
    let hasPipe = false;
    if (trimmedRest.startsWith('|')) {
        hasPipe = true;
        rest = trimmedRest.slice(1).trim();
    } else {
        rest = rest.replace(/^[ \t]+/, '').trimEnd();
        if (rest.startsWith('\n')) rest = rest.slice(1);
        else if (rest.startsWith('\r\n')) rest = rest.slice(2);
    }
    return { name: cleanName, rest, hasPipe };
}

function mapMediaType(mtype) {
    switch (String(mtype || '')) {
        case 'stickerMessage': return 'sticker';
        case 'imageMessage': return 'image';
        case 'videoMessage': return 'video';
        case 'audioMessage': return 'audio';
        case 'pttMessage': return 'audio';
        case 'documentMessage': return 'document';
        default: return 'document';
    }
}

function formatBytes(bytes) {
    const num = Number(bytes || 0);
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function getTypeLabel(type, protoKind = '') {
    if (type === 'proto') {
        const protoLabels = {
            interactive: '🎛️ Button Menu / Interactive',
            buttons: '🔘 Buttons Message',
            list: '📋 List Menu',
            location: '📍 Location',
            contact: '👤 Contact Card',
            poll: '📊 Poll',
            card: '🔗 Rich Link Card'
        };
        return protoLabels[protoKind] || '⚡ Interactive / Rich Message';
    }
    const labels = {
        sticker: '🎨 Sticker',
        image: '🖼️ Image',
        video: '🎬 Video',
        audio: '🎵 Audio/Voice',
        document: '📄 File/Document',
        text: '📝 Text/Code'
    };
    return labels[type] || '📦 Item';
}

async function downloadMediaWithFallback(sock, from, mek, msgObj, protoKey, stanzaId, participant) {
    const mediaType = mapMediaType(protoKey);
    try {
        const buf = await downloadMediaMessage(
            {
                key: {
                    remoteJid: from,
                    id: stanzaId || mek?.key?.id || String(Date.now()),
                    participant,
                    fromMe: false
                },
                message: { [protoKey]: msgObj }
            },
            'buffer',
            {},
            {
                logger: sock?.logger,
                reuploadRequest: sock?.updateMediaMessage ? sock.updateMediaMessage.bind(sock) : undefined
            }
        );
        if (buf && buf.length > 0) return buf;
    } catch (_) {}

    const stream = await downloadContentFromMessage(msgObj, mediaType);
    let buffer = Buffer.alloc(0);
    for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
    return buffer;
}

function detectProtoKind(rawObj) {
    if (!rawObj || typeof rawObj !== 'object') return 'message';
    if (rawObj.interactiveMessage) return 'interactive';
    if (rawObj.buttonsMessage || rawObj.templateMessage) return 'buttons';
    if (rawObj.listMessage) return 'list';
    if (rawObj.locationMessage || rawObj.liveLocationMessage) return 'location';
    if (rawObj.contactMessage || rawObj.contactsArrayMessage) return 'contact';
    if (rawObj.pollCreationMessage || rawObj.pollCreationMessageV3) return 'poll';
    if (rawObj.extendedTextMessage?.contextInfo?.externalAdReply) return 'card';
    return 'message';
}

cmd({
    pattern: 'addft',
    alias: ['addff', 'addfeature', 'setft', 'setff', 'saveft', 'saveff'],
    desc: 'Save ANY sticker, image, video, file, code, location, contact, or button menu as a public command (Owner Only)',
    category: 'owner',
    react: '💾',
    use: '.addft <name>  ya  .addff <name>',
    filename: __filename
}, async (conn, mek, m, { from, reply, q, isOwner, isMasterOwner, senderNumber }) => {
    if (!isOwner && !isMasterOwner) {
        return reply('❌ *Access Denied:* Sirf *Bot Owner* hi `.addft` / `.addff` se server commands save kar sakte hain.');
    }

    const { name, rest } = parseFeatureCommandArgs(q);
    if (!name) {
        return reply(
            `╭━━━〔 💾 *UNIVERSAL FEATURE SAVER (.addft / .addff)* 〕━━━┈⊷\n` +
            `┃ Kisi bhi *Sticker, Image, Video, File, Audio, Code/Text,* \n` +
            `┃ *Location, Contact,* ya *Button Menu* ko server par save karein!\n` +
            `┃\n` +
            `┃ 📌 *Tarika 1 (Reply karke):*\n` +
            `┃ • Kisi bhi message par reply karein:\n` +
            `┃   \`.addft saqibimg\`  ya  \`.addff saqibimg\`  ya  \`.addft(saqibimg)\`\n` +
            `┃\n` +
            `┃ 📌 *Tarika 2 (Media caption mein):*\n` +
            `┃ • Image/Video/File bhejte waqt caption likhein: \`.addff mypic\`\n` +
            `┃\n` +
            `┃ 📌 *Tarika 3 (Direct text/code):*\n` +
            `┃   \`.addff price | Rs. 500 VIP Package\`\n` +
            `┃\n` +
            `┃ 🚀 *Use:* Koi bhi \`.saqibimg\` bhejega to bot send kar dega!\n` +
            `┃ 📋 *List:* \`.listft\` / \`.listff\`   |   🗑️ *Delete:* \`.delft <name>\`\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        );
    }

    if (!store.isValidCmdName(name)) {
        return reply(
            `❌ Invalid command name: \`${name}\`\n` +
            `💡 Command naam letter se shuru hona chahiye aur sirf letters, numbers, \`_\` ya \`-\` use karein (max 32 chars). Example: \`.addff saqibimg\``
        );
    }

    if (store.isReservedCommand(name)) {
        return reply(
            `❌ *\`.${name}\`* bot ka built-in command hai, isko overwrite nahi kiya ja sakta!\n` +
            `💡 Koi unique naam rakhein, maslan \`.addff ${name}2\` ya \`.addff my${name}\`.`
        );
    }

    try {
        const ctx = extractContextInfo(mek);
        const rawQuoted = ctx?.quotedMessage || m.quoted?.message || null;
        const unwrappedQuoted = rawQuoted ? (unwrapMessage(rawQuoted) || rawQuoted) : null;

        // Priority 1: Replied/quoted message (ALL WhatsApp message types)
        if (unwrappedQuoted) {
            const mediaKeys = ['stickerMessage', 'imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'];
            const matchedMediaKey = mediaKeys.find(k => Boolean(unwrappedQuoted[k]));

            if (matchedMediaKey) {
                const mediaObj = unwrappedQuoted[matchedMediaKey];
                const mediaType = mapMediaType(matchedMediaKey);
                const buffer = await downloadMediaWithFallback(
                    conn,
                    from,
                    mek,
                    mediaObj,
                    matchedMediaKey,
                    ctx?.stanzaId,
                    ctx?.participant
                );

                const caption = rest ? rest : (mediaObj.caption || '');
                const saved = store.saveMediaFeature({
                    name,
                    type: mediaType,
                    buffer,
                    mimetype: mediaObj.mimetype || '',
                    originalFileName: mediaObj.fileName || '',
                    caption,
                    ptt: Boolean(mediaObj.ptt),
                    gifPlayback: Boolean(mediaObj.gifPlayback),
                    isAnimated: Boolean(mediaObj.isAnimated),
                    createdBy: senderNumber || 'Owner'
                });

                return reply(
                    `╭━━━〔 ✅ *FEATURE SAVED ON SERVER* 〕━━━┈⊷\n` +
                    `┃ 🎯 *Command:* \`.${saved.name}\`\n` +
                    `┃ 📦 *Type:* ${getTypeLabel(saved.type)}\n` +
                    `┃ 📏 *Size:* ${formatBytes(saved.sizeBytes)}\n` +
                    (saved.originalFileName ? `┃ 📄 *File:* ${saved.originalFileName}\n` : '') +
                    (saved.caption ? `┃ 📝 *Caption:* ${saved.caption.slice(0, 60)}${saved.caption.length > 60 ? '...' : ''}\n` : '') +
                    `┃ 🌐 *Access:* Ab koi bhi user \`.${saved.name}\` bhej kar use kar sakta hai!\n` +
                    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
                );
            }

            // Plain text / code / links (without rich ad card)
            const plainText = unwrappedQuoted.conversation ||
                (!unwrappedQuoted.extendedTextMessage?.contextInfo?.externalAdReply && unwrappedQuoted.extendedTextMessage?.text) ||
                '';

            if (plainText && plainText.trim()) {
                const saved = store.saveTextFeature({
                    name,
                    text: plainText,
                    createdBy: senderNumber || 'Owner'
                });

                return reply(
                    `╭━━━〔 ✅ *FEATURE SAVED ON SERVER* 〕━━━┈⊷\n` +
                    `┃ 🎯 *Command:* \`.${saved.name}\`\n` +
                    `┃ 📦 *Type:* ${getTypeLabel(saved.type)}\n` +
                    `┃ 📏 *Length:* ${saved.text.length} chars\n` +
                    `┃ 🌐 *Access:* Ab koi bhi user \`.${saved.name}\` use kar sakta hai!\n` +
                    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
                );
            }

            // Any other structured WhatsApp message: Interactive menus, Carousels, Buttons, Lists, Polls, Locations, Contacts, Rich Cards
            const protoKind = detectProtoKind(unwrappedQuoted);
            const saved = store.saveProtoFeature({
                name,
                messageObj: unwrappedQuoted,
                protoKind,
                createdBy: senderNumber || 'Owner'
            });

            return reply(
                `╭━━━〔 ✅ *FEATURE SAVED ON SERVER* 〕━━━┈⊷\n` +
                `┃ 🎯 *Command:* \`.${saved.name}\`\n` +
                `┃ 📦 *Type:* ${getTypeLabel(saved.type, saved.protoKind)}\n` +
                `┃ 📏 *Size:* ${formatBytes(saved.sizeBytes)}\n` +
                `┃ 🌐 *Access:* Ab koi bhi user \`.${saved.name}\` use kar sakta hai!\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
            );
        }

        // Priority 2: Direct media sent along with `.addft <name>` / `.addff <name>` caption
        if (m.isMedia) {
            const buffer = await m.download();
            const mediaType = mapMediaType(m.mtype);
            const directMsg = m.msg || {};

            const saved = store.saveMediaFeature({
                name,
                type: mediaType,
                buffer,
                mimetype: m.mimetype || directMsg.mimetype || '',
                originalFileName: directMsg.fileName || '',
                caption: rest || '',
                ptt: Boolean(directMsg.ptt || m.mtype === 'pttMessage'),
                gifPlayback: Boolean(directMsg.gifPlayback),
                isAnimated: Boolean(directMsg.isAnimated),
                createdBy: senderNumber || 'Owner'
            });

            return reply(
                `╭━━━〔 ✅ *FEATURE SAVED ON SERVER* 〕━━━┈⊷\n` +
                `┃ 🎯 *Command:* \`.${saved.name}\`\n` +
                `┃ 📦 *Type:* ${getTypeLabel(saved.type)}\n` +
                `┃ 📏 *Size:* ${formatBytes(saved.sizeBytes)}\n` +
                (saved.originalFileName ? `┃ 📄 *File:* ${saved.originalFileName}\n` : '') +
                `┃ 🌐 *Access:* Ab koi bhi user \`.${saved.name}\` bhej kar use kar sakta hai!\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
            );
        }

        // Priority 3: Inline text/code passed directly after command name
        if (rest && rest.trim()) {
            const saved = store.saveTextFeature({
                name,
                text: rest,
                createdBy: senderNumber || 'Owner'
            });

            return reply(
                `╭━━━〔 ✅ *FEATURE SAVED ON SERVER* 〕━━━┈⊷\n` +
                `┃ 🎯 *Command:* \`.${saved.name}\`\n` +
                `┃ 📦 *Type:* ${getTypeLabel(saved.type)}\n` +
                `┃ 📏 *Length:* ${saved.text.length} chars\n` +
                `┃ 🌐 *Access:* Ab koi bhi user \`.${saved.name}\` use kar sakta hai!\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
            );
        }

        return reply(
            `❌ Save karne ke liye kisi bhi message (sticker, image, video, file, menu, location, contact, ya text/code) par *reply* karein — ya command ke aage text likhein.\n` +
            `💡 Example: kisi image/menu par reply karke likhein \`.addff ${name}\``
        );
    } catch (err) {
        return reply(`❌ Save failed: ${err.message}`);
    }
});

cmd({
    pattern: 'delft',
    alias: ['delff', 'rmft', 'rmff', 'removeft', 'removeff', 'delfeature', 'clearft', 'clearff'],
    desc: 'Delete a saved custom server command (Owner Only)',
    category: 'owner',
    react: '🗑️',
    use: '.delft <name>  ya  .delff <name>  (.delft all)',
    filename: __filename
}, async (conn, mek, m, { reply, q, command, isOwner, isMasterOwner }) => {
    if (!isOwner && !isMasterOwner) {
        return reply('❌ *Access Denied:* Sirf *Bot Owner* hi `.delft` / `.delff` use kar sakte hain.');
    }

    const parsed = parseFeatureCommandArgs(q);
    const target = parsed.name || store.normalizeCmdName(q);

    if (command === 'clearft' || command === 'clearff' || target === 'all') {
        const count = store.clearAllFeatures();
        return reply(`🗑️ *Cleared:* Server se saare (${count}) custom commands delete kar diye gaye hain.`);
    }

    if (!target) {
        return reply('❌ Delete karne ke liye command naam likhein.\n💡 Example: `.delff saqibimg` ya sab delete karne ke liye `.delff all`');
    }

    const removed = store.deleteFeature(target);
    if (!removed) {
        return reply(`❌ *\`.${target}\`* naam ka koi saved command nahi mila. List dekhne ke liye \`.listff\` / \`.listft\` likhein.`);
    }

    return reply(`🗑️ *Deleted:* \`.${removed.name}\` (${getTypeLabel(removed.type, removed.protoKind)}) server se delete ho gaya.`);
});

cmd({
    pattern: 'listft',
    alias: ['listff', 'ftlist', 'fflist', 'customcmds', 'features'],
    desc: 'List all saved custom server commands',
    category: 'tools',
    react: '📋',
    use: '.listft  ya  .listff',
    filename: __filename
}, async (conn, mek, m, { reply }) => {
    const items = store.listFeatures();
    if (!items.length) {
        return reply(
            `📋 *SERVER CUSTOM COMMANDS (0)*\n\n` +
            `Abhi koi custom command save nahi hai.\n` +
            `💡 Owner kisi bhi sticker/image/file/menu/text par reply karke \`.addff <name>\` se save kar sakte hain!`
        );
    }

    const lines = items.map((item, idx) => {
        const extra = item.type === 'text'
            ? `${item.text.length} chars`
            : `${formatBytes(item.sizeBytes)}${item.originalFileName ? ` • ${item.originalFileName}` : ''}`;
        return `${idx + 1}. *\`.${item.name}\`* — ${getTypeLabel(item.type, item.protoKind)} (${extra}) • Uses: ${item.hits || 0}`;
    });

    return reply(
        `╭━━━〔 📋 *CUSTOM SERVER COMMANDS (${items.length})* 〕━━━┈⊷\n` +
        `${lines.map(l => `┃ ${l}`).join('\n')}\n` +
        `┃\n` +
        `┃ 💡 Kisi bhi command ko chalane ke liye bas \`.\` ke sath naam likhein!\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    );
});
