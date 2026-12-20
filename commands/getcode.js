'use strict';

/**
 * MR SAQIB MD :: CODE EXTRACTOR & PROTO RUNNER ENGINE (.gitcode / .run)
 * ============================================================================
 * Extracts raw WAMessageContent / proto from any replied message (menus,
 * interactive buttons, lottie stickers, carousels, view-once, media, etc.)
 * and exports it as a valid .js backup file.
 *
 * Commands:
 * - .gitcode / .getcode / .dumpcode / .rawcode / .gwtcode : Extract code to .js file (reply mode)
 * - .gitcode2 / .getcode2 / .lastcode                     : Extract last chat message before command (no reply needed)
 * - .viewcode / .showcode                                : View extracted code as text
 * - .run / .restore / .relaycode                         : Restore/relay replied .js backup
 * ============================================================================
 */

const { downloadContentFromMessage, downloadMediaMessage, generateWAMessageFromContent, jidNormalizedUser } = require('@whiskeysockets/baileys');

const CHAT_HISTORY_LIMIT = 25;
const MAX_TRACKED_CHATS = 400;
const chatHistoryStore = new Map();

const IGNORED_META_KEYS = new Set([
    'messageContextInfo',
    'protocolMessage',
    'senderKeyDistributionMessage',
    'reactionMessage',
    'encReactionMessage',
    'pollUpdateMessage',
    'keepInChatMessage',
    'pinInChatMessage'
]);

const BINARY_FIELD_KEYS = new Set([
    'mediaKey',
    'fileSha256',
    'fileEncSha256',
    'jpegThumbnail',
    'thumbnailDirectPath',
    'sidecar',
    'scansSidecar',
    'firstFrameSidecar',
    'historySyncKey',
    'appStateSyncKey',
    'messageSecret',
    'deviceListMetadata',
    'mid',
    'thumbnailSha256',
    'thumbnailEncSha256',
    'staticUrl'
]);

const NATIVE_FLOW_ADDITIONAL_NODES = [
    {
        tag: 'biz',
        attrs: {},
        content: [
            {
                tag: 'interactive',
                attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }]
            }
        ]
    }
];

const LEGACY_BIZ_ADDITIONAL_NODES = [
    {
        tag: 'biz',
        attrs: {}
    }
];

/**
 * Unwrap ephemeral / viewOnce / document wrappers to get innermost message
 */
function unwrapMessage(msgObj) {
    if (!msgObj || typeof msgObj !== 'object') return null;
    let curr = msgObj;
    let depth = 0;
    while (curr && depth < 8) {
        if (curr.deviceSentMessage?.message) {
            curr = curr.deviceSentMessage.message;
        } else if (curr.ephemeralMessage?.message) {
            curr = curr.ephemeralMessage.message;
        } else if (curr.viewOnceMessage?.message) {
            curr = curr.viewOnceMessage.message;
        } else if (curr.viewOnceMessageV2?.message) {
            curr = curr.viewOnceMessageV2.message;
        } else if (curr.viewOnceMessageV2Extension?.message) {
            curr = curr.viewOnceMessageV2Extension.message;
        } else if (curr.documentWithCaptionMessage?.message) {
            curr = curr.documentWithCaptionMessage.message;
        } else if (curr.editedMessage?.message) {
            curr = curr.editedMessage.message;
        } else if (curr.associatedChildMessage?.message) {
            curr = curr.associatedChildMessage.message;
        } else if (curr.botInvokeMessage?.message) {
            curr = curr.botInvokeMessage.message;
        } else if (curr.audioStickerMessage?.message) {
            curr = curr.audioStickerMessage.message;
        } else {
            break;
        }
        depth++;
    }
    return curr;
}

/**
 * Extract contextInfo from any message wrapper
 */
function extractContextInfo(msg) {
    if (!msg || !msg.message) return null;
    const unwrapped = unwrapMessage(msg.message) || msg.message;
    for (const candidate of [unwrapped, msg.message]) {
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
 * Normalize Buffer/Uint8Array objects cleanly before JSON.stringify
 */
function serializeWithBuffers(obj) {
    if (obj === null || obj === undefined) return obj;
    if (Buffer.isBuffer(obj) || obj instanceof Uint8Array) {
        return { type: 'Buffer', data: Array.from(obj) };
    }
    if (Array.isArray(obj)) {
        return obj.map(serializeWithBuffers);
    }
    if (typeof obj === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
            if (v !== undefined) {
                out[k] = serializeWithBuffers(v);
            }
        }
        return out;
    }
    return obj;
}

/**
 * Revive serialized { type: 'Buffer', data: [...] } and numeric-keyed byte maps back into Buffer
 */
function reviveBuffers(obj, parentKey = '') {
    if (obj === null || obj === undefined) return obj;
    if (Buffer.isBuffer(obj)) return obj;
    if (Array.isArray(obj)) {
        return obj.map(item => reviveBuffers(item));
    }
    if (typeof obj === 'object') {
        if (obj.type === 'Buffer' && Array.isArray(obj.data)) {
            return Buffer.from(obj.data);
        }
        if (BINARY_FIELD_KEYS.has(parentKey)) {
            const keys = Object.keys(obj);
            if (keys.length > 0 && keys.every((k, idx) => String(idx) === k && typeof obj[k] === 'number')) {
                return Buffer.from(keys.map(k => obj[k]));
            }
        }
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
            out[k] = reviveBuffers(v, k);
        }
        return out;
    }
    return obj;
}

/**
 * Guard against WhatsApp crash/virtex payloads (null-byte floods, malformed order_status bugs)
 */
function detectUnsafeCrashPayload(payload) {
    const stack = [payload];
    let visited = 0;

    while (stack.length > 0 && visited < 5000) {
        const node = stack.pop();
        visited++;
        if (!node) continue;

        if (typeof node === 'string') {
            let nullCount = 0;
            for (let i = 0; i < node.length; i++) {
                if (node.charCodeAt(i) === 0) {
                    nullCount++;
                    if (nullCount > 4) {
                        return 'Null-byte (\\u0000) crash/freeze payload blocked.';
                    }
                }
            }
            if (node.length > 65536) {
                return 'Oversized text/virtex payload (>64KB field) blocked.';
            }
            continue;
        }

        if (Array.isArray(node)) {
            for (const item of node) stack.push(item);
            continue;
        }

        if (typeof node === 'object') {
            if (typeof node.quantity === 'number' && node.quantity < 0) {
                return 'Malformed negative quantity order payload blocked.';
            }
            if (node.name === 'order_status' && typeof node.buttonParamsJson === 'string') {
                if (node.buttonParamsJson.includes('\u0000') || node.buttonParamsJson.length > 8192) {
                    return 'Malformed order_status bug payload blocked.';
                }
            }
            for (const val of Object.values(node)) {
                if ((val && typeof val === 'object') || typeof val === 'string') {
                    stack.push(val);
                }
            }
        }
    }
    return null;
}

/**
 * Safe recursive-descent JS data-literal parser (no eval/vm; supports comments,
 * single/double/template strings without interpolation, unquoted keys, trailing commas)
 */
function parseSafeJsDataLiteral(src) {
    let i = 0;
    const len = src.length;

    function skipWsAndComments() {
        while (i < len) {
            const ch = src[i];
            if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\ufeff') {
                i++;
                continue;
            }
            if (ch === '/' && src[i + 1] === '/') {
                i += 2;
                while (i < len && src[i] !== '\n') i++;
                continue;
            }
            if (ch === '/' && src[i + 1] === '*') {
                i += 2;
                while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
                i += 2;
                continue;
            }
            break;
        }
    }

    function parseString(quote) {
        i++; // skip opening quote
        let out = '';
        while (i < len) {
            const ch = src[i++];
            if (ch === quote) return out;
            if (quote === '`' && ch === '$' && src[i] === '{') {
                throw new Error('Template expressions (${...}) not allowed in backup payload.');
            }
            if (ch === '\\') {
                if (i >= len) throw new Error('Unterminated escape in string.');
                const esc = src[i++];
                switch (esc) {
                    case 'n': out += '\n'; break;
                    case 'r': out += '\r'; break;
                    case 't': out += '\t'; break;
                    case 'b': out += '\b'; break;
                    case 'f': out += '\f'; break;
                    case 'v': out += '\v'; break;
                    case '0': out += '\0'; break;
                    case '\\': out += '\\'; break;
                    case "'": out += "'"; break;
                    case '"': out += '"'; break;
                    case '`': out += '`'; break;
                    case '\n': break;
                    case '\r': if (src[i] === '\n') i++; break;
                    case 'x': {
                        const hex = src.slice(i, i + 2);
                        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new Error('Invalid \\x escape.');
                        out += String.fromCharCode(parseInt(hex, 16));
                        i += 2;
                        break;
                    }
                    case 'u': {
                        if (src[i] === '{') {
                            const end = src.indexOf('}', i + 1);
                            if (end === -1) throw new Error('Invalid \\u{...} escape.');
                            const hex = src.slice(i + 1, end);
                            out += String.fromCodePoint(parseInt(hex, 16));
                            i = end + 1;
                        } else {
                            const hex = src.slice(i, i + 4);
                            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('Invalid \\u escape.');
                            out += String.fromCharCode(parseInt(hex, 16));
                            i += 4;
                        }
                        break;
                    }
                    default: out += esc;
                }
            } else {
                out += ch;
            }
        }
        throw new Error('Unterminated string literal.');
    }

    function parseIdentifier() {
        const start = i;
        while (i < len && /[a-zA-Z0-9_$]/.test(src[i])) i++;
        return src.slice(start, i);
    }

    function parseNumber() {
        const slice = src.slice(i);
        const m = slice.match(/^-?(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
        if (!m) throw new Error(`Invalid number near position ${i}`);
        i += m[0].length;
        return Number(m[0]);
    }

    function parseArray() {
        i++; // skip [
        const arr = [];
        while (true) {
            skipWsAndComments();
            if (i >= len) throw new Error('Unterminated array.');
            if (src[i] === ']') {
                i++;
                return arr;
            }
            arr.push(parseValue());
            skipWsAndComments();
            if (src[i] === ',') {
                i++;
                continue;
            }
            if (src[i] === ']') {
                i++;
                return arr;
            }
            throw new Error(`Expected ',' or ']' at position ${i}`);
        }
    }

    function parseObject() {
        i++; // skip {
        const obj = {};
        while (true) {
            skipWsAndComments();
            if (i >= len) throw new Error('Unterminated object.');
            if (src[i] === '}') {
                i++;
                return obj;
            }
            let key;
            if (src[i] === '"' || src[i] === "'" || src[i] === '`') {
                key = parseString(src[i]);
            } else if (/[a-zA-Z_$]/.test(src[i])) {
                key = parseIdentifier();
            } else if (/[0-9]/.test(src[i])) {
                key = String(parseNumber());
            } else {
                throw new Error(`Unexpected property key at position ${i}`);
            }

            skipWsAndComments();
            if (src[i] !== ':') throw new Error(`Expected ':' after key "${key}" at position ${i}`);
            i++;

            const val = parseValue();
            if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
                obj[key] = val;
            }

            skipWsAndComments();
            if (src[i] === ',') {
                i++;
                continue;
            }
            if (src[i] === '}') {
                i++;
                return obj;
            }
            throw new Error(`Expected ',' or '}' at position ${i}`);
        }
    }

    function parseValue() {
        skipWsAndComments();
        if (i >= len) throw new Error('Unexpected end of input.');
        const ch = src[i];
        if (ch === '{') return parseObject();
        if (ch === '[') return parseArray();
        if (ch === '"' || ch === "'" || ch === '`') return parseString(ch);
        if (ch === '-' || /[0-9]/.test(ch)) return parseNumber();
        if (/[a-zA-Z_$]/.test(ch)) {
            const word = parseIdentifier();
            if (word === 'true') return true;
            if (word === 'false') return false;
            if (word === 'null') return null;
            if (word === 'undefined') return undefined;
            throw new Error(`Unsupported JS identifier "${word}" (data objects only).`);
        }
        throw new Error(`Unexpected token "${ch}" at position ${i}`);
    }

    const result = parseValue();
    skipWsAndComments();
    return result;
}

/**
 * Parse .js backup or raw JSON safely (no eval/vm execution)
 */
function parseBackupPayload(codeString) {
    const raw = String(codeString || '').trim();
    try {
        return JSON.parse(raw);
    } catch (_) {
        let normalized = raw
            .replace(/^\s*(?:['"]use strict['"]\s*;?\s*)/i, '')
            .replace(/^\s*\/\*[\s\S]*?\*\/\s*/g, '')
            .replace(/^\s*\/\/.*$/gm, '')
            .replace(/^\s*(?:module\.exports\s*=|export\s+default\s+|const\s+\w+\s*=\s*|let\s+\w+\s*=\s*|var\s+\w+\s*=\s*)/i, '')
            .replace(/;\s*$/, '')
            .trim();

        const firstBrace = normalized.indexOf('{');
        const lastBrace = normalized.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
            normalized = normalized.slice(firstBrace, lastBrace + 1);
        }

        try {
            return JSON.parse(normalized);
        } catch (jsonErr) {
            return parseSafeJsDataLiteral(normalized);
        }
    }
}

/**
 * Detect a clean author / bot brand name from quoted content or sender
 */
function detectSenderBrand(rawMsg, ctx) {
    const sampleText = [
        rawMsg?.conversation,
        rawMsg?.extendedTextMessage?.text,
        rawMsg?.imageMessage?.caption,
        rawMsg?.videoMessage?.caption,
        rawMsg?.documentMessage?.caption,
        rawMsg?.interactiveMessage?.body?.text,
        rawMsg?.interactiveMessage?.header?.title,
        rawMsg?.productMessage?.product?.title,
        rawMsg?.catalogMessage?.title,
        rawMsg?.orderMessage?.orderTitle,
        rawMsg?.listMessage?.title
    ].filter(Boolean).join(' ');

    if (/fam\s*ofc|famofc/i.test(sampleText)) return 'FAM OFC';
    if (/saqib|mr\s*saqib/i.test(sampleText)) return 'MR SAQIB';
    if (/h4k3r|hacker/i.test(sampleText)) return 'H4K3R';
    if (/alpha\s*md|alpha/i.test(sampleText)) return 'ALPHA';
    if (/proboy/i.test(sampleText)) return 'PROBOY';
    if (/cyber/i.test(sampleText)) return 'CYBER';

    if (ctx?.pushName && typeof ctx.pushName === 'string' && ctx.pushName.trim()) {
        const pName = ctx.pushName.trim();
        if (pName.length <= 25) return pName;
    }

    const sender = ctx?.participant || ctx?.remoteJid || '';
    const digits = sender.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    if (digits) {
        return `USER-${digits.slice(-4)}`;
    }
    return 'BOT';
}

function getSessionKeyForHistory(sock) {
    const raw = sock?.user?.id || '';
    return String(raw).split('@')[0].split(':')[0].replace(/[^0-9]/g, '') || 'default';
}

function normalizeHistoryChatJid(jid) {
    const clean = String(jid || '').trim();
    if (!clean) return '';
    try {
        return jidNormalizedUser(clean);
    } catch (_) {
        return clean;
    }
}

function extractTextPreview(rawMessage) {
    const unwrapped = unwrapMessage(rawMessage) || rawMessage;
    if (!unwrapped || typeof unwrapped !== 'object') return '';
    return String(
        unwrapped.conversation ||
        unwrapped.extendedTextMessage?.text ||
        unwrapped.imageMessage?.caption ||
        unwrapped.videoMessage?.caption ||
        unwrapped.documentMessage?.caption ||
        unwrapped.productMessage?.product?.title ||
        unwrapped.catalogMessage?.title ||
        unwrapped.orderMessage?.orderTitle ||
        unwrapped.interactiveMessage?.body?.text ||
        unwrapped.buttonsMessage?.contentText ||
        unwrapped.listMessage?.description ||
        ''
    ).trim();
}

function getPrimaryMessageTypeKey(rawMessage) {
    const unwrapped = unwrapMessage(rawMessage) || rawMessage;
    if (!unwrapped || typeof unwrapped !== 'object') return '';
    for (const k of Object.keys(unwrapped)) {
        if (!IGNORED_META_KEYS.has(k) && unwrapped[k] != null) {
            return k;
        }
    }
    return '';
}

function isExtractableMessageContent(rawMessage) {
    return Boolean(getPrimaryMessageTypeKey(rawMessage));
}

function isSelfCodeCommandText(text) {
    return /^[.#!/?]\s*(?:gitcode2?|getcode2?|dumpcode2?|rawcode2?|gwtcode|extractcode|lastcode|viewcode|showcode)\b/i.test(String(text || '').trim());
}

function pushHistoryEntry(bucketKey, entry) {
    let arr = chatHistoryStore.get(bucketKey);
    if (!arr) {
        arr = [];
        chatHistoryStore.set(bucketKey, arr);
        if (chatHistoryStore.size > MAX_TRACKED_CHATS) {
            const oldestKey = chatHistoryStore.keys().next().value;
            if (oldestKey) chatHistoryStore.delete(oldestKey);
        }
    }
    const existingIdx = entry.id ? arr.findIndex((item) => item.id === entry.id) : -1;
    if (existingIdx !== -1) {
        arr.splice(existingIdx, 1);
    }
    arr.push(entry);
    if (arr.length > CHAT_HISTORY_LIMIT) {
        arr.splice(0, arr.length - CHAT_HISTORY_LIMIT);
    }
}

/**
 * Record incoming/outgoing chat messages in a bounded per-chat buffer for .gitcode2
 */
function recordChatMessage(sock, msgOrUpdate, overrideRemoteJid = '') {
    try {
        if (!msgOrUpdate) return;
        const rawMessage = msgOrUpdate.message || msgOrUpdate.rawMessage;
        if (!rawMessage || typeof rawMessage !== 'object') return;
        if (!isExtractableMessageContent(rawMessage)) return;

        let remoteJid = overrideRemoteJid ||
            rawMessage.deviceSentMessage?.destinationJid ||
            msgOrUpdate.key?.remoteJid ||
            msgOrUpdate.remoteJid ||
            '';
        remoteJid = normalizeHistoryChatJid(remoteJid);
        if (!remoteJid || remoteJid === 'status@broadcast') return;

        const sessionKey = getSessionKeyForHistory(sock);
        const msgId = msgOrUpdate.key?.id || msgOrUpdate.id || `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const entry = {
            id: String(msgId),
            remoteJid,
            participant: msgOrUpdate.key?.participant || msgOrUpdate.participant || '',
            pushName: msgOrUpdate.pushName || 'User',
            fromMe: Boolean(msgOrUpdate.key?.fromMe ?? msgOrUpdate.fromMe ?? rawMessage.deviceSentMessage),
            text: extractTextPreview(rawMessage),
            timestamp: Number(msgOrUpdate.messageTimestamp || msgOrUpdate.timestamp || Math.floor(Date.now() / 1000)),
            rawMessage
        };

        pushHistoryEntry(`${sessionKey}::${remoteJid}`, entry);

        const altJid = msgOrUpdate.key?.remoteJidAlt ? normalizeHistoryChatJid(msgOrUpdate.key.remoteJidAlt) : '';
        if (altJid && altJid !== remoteJid && altJid !== 'status@broadcast') {
            pushHistoryEntry(`${sessionKey}::${altJid}`, entry);
        }
    } catch (_) {}
}

/**
 * Locate the N-th most recent non-command message right before `currentMsg` in `from`
 */
function findLastChatMessage(sock, from, currentMsg, messageLogsFallback = null, offset = 1) {
    const cleanOffset = Math.min(Math.max(parseInt(offset, 10) || 1, 1), 20);
    const sessionKey = getSessionKeyForHistory(sock);
    const currentId = String(currentMsg?.key?.id || '');
    const candidates = new Set();

    const normFrom = normalizeHistoryChatJid(from);
    if (normFrom) candidates.add(normFrom);
    if (from) candidates.add(String(from));

    if (currentMsg?.key?.remoteJidAlt) {
        const alt = normalizeHistoryChatJid(currentMsg.key.remoteJidAlt);
        if (alt) candidates.add(alt);
    }

    if (normFrom && !normFrom.endsWith('@g.us') && !normFrom.endsWith('@newsletter')) {
        try {
            const ownerManager = require('../utils/ownerManager');
            const bare = normFrom.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            if (normFrom.endsWith('@lid') && bare) {
                const linkedPn = ownerManager.getLinkedPhoneForLid?.(bare, sock);
                if (linkedPn) candidates.add(`${linkedPn}@s.whatsapp.net`);
            } else if (bare) {
                const linkedLid = ownerManager.getLinkedLidForPhone?.(bare, sock);
                if (linkedLid) candidates.add(`${linkedLid}@lid`);
            }
        } catch (_) {}
    }

    const collected = [];
    const seenIds = new Set();

    for (const chatKey of candidates) {
        const arr = chatHistoryStore.get(`${sessionKey}::${chatKey}`);
        if (!Array.isArray(arr)) continue;
        for (let i = arr.length - 1; i >= 0; i--) {
            const entry = arr[i];
            if (!entry || !entry.rawMessage) continue;
            if (currentId && entry.id === currentId) continue;
            if (seenIds.has(entry.id)) continue;
            if (!isExtractableMessageContent(entry.rawMessage)) continue;
            if (isSelfCodeCommandText(entry.text)) continue;
            seenIds.add(entry.id);
            collected.push(entry);
        }
    }

    if (collected.length < cleanOffset && messageLogsFallback && typeof messageLogsFallback === 'object') {
        const dmDigits = (!normFrom.endsWith('@g.us') && !normFrom.endsWith('@newsletter'))
            ? normFrom.split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
            : '';
        const entries = Object.entries(messageLogsFallback).reverse();
        for (const [id, entry] of entries) {
            if (!entry || !entry.rawMessage) continue;
            if (currentId && id === currentId) continue;
            if (seenIds.has(id)) continue;

            const entryRemote = normalizeHistoryChatJid(entry.remoteJid || entry.key?.remoteJid || '');
            const entryAlt = entry.key?.remoteJidAlt ? normalizeHistoryChatJid(entry.key.remoteJidAlt) : '';
            const entryDigits = entryRemote ? entryRemote.split('@')[0].split(':')[0].replace(/[^0-9]/g, '') : '';
            const matchesChat = Boolean(
                (entryRemote && candidates.has(entryRemote)) ||
                (entryAlt && candidates.has(entryAlt)) ||
                (dmDigits && entryDigits && dmDigits === entryDigits)
            );
            if (!matchesChat) continue;
            if (!isExtractableMessageContent(entry.rawMessage)) continue;
            if (isSelfCodeCommandText(entry.text || extractTextPreview(entry.rawMessage))) continue;

            seenIds.add(id);
            collected.push({
                id,
                remoteJid: entryRemote || normFrom,
                participant: entry.participant || entry.key?.participant || '',
                pushName: entry.pushName || 'User',
                fromMe: Boolean(entry.fromMe),
                text: entry.text || extractTextPreview(entry.rawMessage),
                timestamp: Number(entry.timestamp || 0),
                rawMessage: entry.rawMessage
            });
        }
    }

    collected.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return collected[cleanOffset - 1] || null;
}

/**
 * Strip foreign sender metadata before re-relaying a message
 */
function sanitizeMessageForRelay(rawMsg) {
    if (!rawMsg || typeof rawMsg !== 'object') return rawMsg;
    const cleaned = { ...rawMsg };
    delete cleaned.senderKeyDistributionMessage;
    if (cleaned.messageContextInfo) {
        cleaned.messageContextInfo = {
            deviceListMetadata: {},
            deviceListMetadataVersion: 2
        };
    }
    return cleaned;
}

/**
 * Try downloading & re-sending standard media cleanly via sock.sendMessage
 */
async function tryResendMediaCleanly(sock, from, msg, msgObj) {
    const mediaMap = [
        ['stickerMessage', 'sticker'],
        ['imageMessage', 'image'],
        ['videoMessage', 'video'],
        ['audioMessage', 'audio'],
        ['documentMessage', 'document']
    ];

    for (const [protoKey, mediaType] of mediaMap) {
        const mediaContent = msgObj?.[protoKey];
        if (!mediaContent) continue;
        if (!mediaContent.url && !mediaContent.directPath) return false;

        try {
            let buffer = null;
            try {
                buffer = await downloadMediaMessage(
                    {
                        key: { remoteJid: from, id: msg?.key?.id || String(Date.now()), fromMe: false },
                        message: { [protoKey]: mediaContent }
                    },
                    'buffer',
                    {},
                    {
                        logger: sock.logger,
                        reuploadRequest: sock.updateMediaMessage ? sock.updateMediaMessage.bind(sock) : undefined
                    }
                );
            } catch (_) {}

            if (!buffer || !buffer.length) {
                const stream = await downloadContentFromMessage(mediaContent, mediaType);
                buffer = Buffer.alloc(0);
                for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
            }
            if (!buffer.length) return false;

            if (mediaType === 'sticker') {
                await sock.sendMessage(from, { sticker: buffer }, { quoted: msg });
                return true;
            }
            if (mediaType === 'image') {
                await sock.sendMessage(from, {
                    image: buffer,
                    ...(mediaContent.caption ? { caption: mediaContent.caption } : {})
                }, { quoted: msg });
                return true;
            }
            if (mediaType === 'video') {
                await sock.sendMessage(from, {
                    video: buffer,
                    ...(mediaContent.caption ? { caption: mediaContent.caption } : {}),
                    ...(mediaContent.gifPlayback ? { gifPlayback: true } : {})
                }, { quoted: msg });
                return true;
            }
            if (mediaType === 'audio') {
                await sock.sendMessage(from, {
                    audio: buffer,
                    mimetype: mediaContent.mimetype || 'audio/mp4',
                    ptt: Boolean(mediaContent.ptt)
                }, { quoted: msg });
                return true;
            }
            if (mediaType === 'document') {
                await sock.sendMessage(from, {
                    document: buffer,
                    mimetype: mediaContent.mimetype || 'application/octet-stream',
                    fileName: mediaContent.fileName || 'restored-file.bin',
                    ...(mediaContent.caption ? { caption: mediaContent.caption } : {})
                }, { quoted: msg });
                return true;
            }
        } catch (_) {
            return false;
        }
    }
    return false;
}

function isSafeHttpUrl(urlStr) {
    try {
        const parsed = new URL(String(urlStr || ''));
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
        const host = parsed.hostname.toLowerCase();
        if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.')) {
            return false;
        }
        return true;
    } catch (_) {
        return false;
    }
}

/**
 * Shared executor to replay any parsed proto/sendMessage object cleanly
 */
async function sendOrRelayRestoredPayload(sock, from, msg, payloadObj) {
    // Support sock.sendMessage shorthand objects ({ text }, { location }, { contacts }, { poll }, { image: { url } }, etc.)
    if (typeof payloadObj.text === 'string' && !payloadObj.message) {
        await sock.sendMessage(from, { text: payloadObj.text }, { quoted: msg });
        return;
    }
    if (payloadObj.location && !payloadObj.locationMessage) {
        await sock.sendMessage(from, { location: payloadObj.location }, { quoted: msg });
        return;
    }
    if (payloadObj.contacts && !payloadObj.contactMessage && !payloadObj.contactsArrayMessage) {
        await sock.sendMessage(from, { contacts: payloadObj.contacts }, { quoted: msg });
        return;
    }
    if (payloadObj.poll && !payloadObj.pollCreationMessage) {
        await sock.sendMessage(from, { poll: payloadObj.poll }, { quoted: msg });
        return;
    }
    for (const key of ['image', 'video', 'sticker', 'audio', 'document']) {
        if (payloadObj[key] && typeof payloadObj[key] === 'object' && payloadObj[key].url) {
            if (!isSafeHttpUrl(payloadObj[key].url)) {
                throw new Error(`Invalid or blocked media URL for ${key}.`);
            }
            const sendPayload = { ...payloadObj };
            await sock.sendMessage(from, sendPayload, { quoted: msg });
            return;
        }
    }

    const rawMsgObj = reviveBuffers(payloadObj.message || payloadObj);
    const innerMsg = sanitizeMessageForRelay(unwrapMessage(rawMsgObj) || rawMsgObj);

    // 1. Plain text messages -> send cleanly
    if (innerMsg?.conversation && Object.keys(innerMsg).filter(k => k !== 'messageContextInfo').length === 1) {
        await sock.sendMessage(from, { text: innerMsg.conversation }, { quoted: msg });
        return;
    }
    const extCtx = innerMsg?.extendedTextMessage?.contextInfo;
    if (innerMsg?.extendedTextMessage && !extCtx?.externalAdReply && !extCtx?.forwardedNewsletterMessageInfo && !innerMsg.extendedTextMessage.matchedText) {
        await sock.sendMessage(from, { text: innerMsg.extendedTextMessage.text || '' }, { quoted: msg });
        return;
    }

    // 2. Location / Contact proto messages -> send via clean sock.sendMessage
    if (innerMsg?.locationMessage) {
        await sock.sendMessage(from, {
            location: {
                degreesLatitude: innerMsg.locationMessage.degreesLatitude,
                degreesLongitude: innerMsg.locationMessage.degreesLongitude,
                name: innerMsg.locationMessage.name || undefined,
                address: innerMsg.locationMessage.address || undefined
            }
        }, { quoted: msg });
        return;
    }
    if (innerMsg?.contactMessage) {
        await sock.sendMessage(from, {
            contacts: {
                displayName: innerMsg.contactMessage.displayName || 'Contact',
                contacts: [{ vcard: innerMsg.contactMessage.vcard }]
            }
        }, { quoted: msg });
        return;
    }
    if (innerMsg?.contactsArrayMessage && Array.isArray(innerMsg.contactsArrayMessage.contacts)) {
        await sock.sendMessage(from, {
            contacts: {
                displayName: innerMsg.contactsArrayMessage.displayName || 'Contacts',
                contacts: innerMsg.contactsArrayMessage.contacts.map(c => ({ vcard: c.vcard }))
            }
        }, { quoted: msg });
        return;
    }

    // 3. Standard media messages -> download fresh bytes & re-upload via sendMessage
    const resentMedia = await tryResendMediaCleanly(sock, from, msg, innerMsg);
    if (resentMedia) return;

    // 4. Interactive / Carousel / Buttons / List / Rich proto relay
    let msgToRelay = rawMsgObj;
    let additionalNodes = Array.isArray(payloadObj.additionalNodes) ? payloadObj.additionalNodes : [];

    if (innerMsg?.interactiveMessage) {
        msgToRelay = {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2
                    },
                    interactiveMessage: innerMsg.interactiveMessage
                }
            }
        };
        if (additionalNodes.length === 0) {
            additionalNodes = NATIVE_FLOW_ADDITIONAL_NODES;
        }
    } else if (innerMsg?.buttonsMessage || innerMsg?.listMessage || innerMsg?.templateMessage) {
        msgToRelay = sanitizeMessageForRelay(rawMsgObj);
        if (additionalNodes.length === 0) {
            additionalNodes = LEGACY_BIZ_ADDITIONAL_NODES;
        }
    } else {
        msgToRelay = sanitizeMessageForRelay(rawMsgObj);
    }

    const richMessage = generateWAMessageFromContent(from, msgToRelay, {
        userJid: sock.user?.id || undefined,
        ...(msg?.message ? { quoted: msg } : {})
    });

    await sock.relayMessage(from, richMessage.message, {
        messageId: richMessage.key.id,
        additionalNodes
    });
}

async function exportExtractedCodeBackup(sock, from, msg, rawTargetMsg, metaCtx = {}, sourceLabel = '') {
    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    const unwrapped = unwrapMessage(rawTargetMsg) || rawTargetMsg;
    const cleanPayload = serializeWithBuffers(unwrapped);
    const msgTypeKey = getPrimaryMessageTypeKey(unwrapped) || 'message';

    const brandName = detectSenderBrand(cleanPayload, metaCtx);
    const cleanPrefix = brandName.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase() || 'bot';
    const timestamp = Date.now();
    const fileName = `${cleanPrefix}-menu-${timestamp}.js`;
    const displayName = brandName.toUpperCase();

    let additionalNodes = [];
    if (cleanPayload?.interactiveMessage) {
        additionalNodes = NATIVE_FLOW_ADDITIONAL_NODES;
    } else if (
        cleanPayload?.buttonsMessage ||
        cleanPayload?.listMessage ||
        cleanPayload?.templateMessage ||
        cleanPayload?.productMessage ||
        cleanPayload?.catalogMessage ||
        cleanPayload?.orderMessage
    ) {
        additionalNodes = LEGACY_BIZ_ADDITIONAL_NODES;
    }

    const fileContent =
`/* ${displayName}_MENU_BACKUP_V2 */
module.exports = ${JSON.stringify({
  __famofcMenuBackup: 1,
  createdAt: new Date().toISOString(),
  relayMode: "proto-generate-v2",
  detectedType: msgTypeKey,
  message: cleanPayload,
  additionalNodes,
  originalRemoteJid: from
}, null, 2)};
`;

    const suffix = sourceLabel ? ` (${sourceLabel}: ${msgTypeKey})` : '';
    const caption = `✅ ${displayName} menu backup${suffix}. Reply to this file and use .run to restore it.`;

    await sock.sendMessage(from, {
        document: Buffer.from(fileContent, 'utf8'),
        mimetype: 'application/javascript',
        fileName: fileName,
        caption: caption
    }, { quoted: msg });

    await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
}

/**
 * Handle .gitcode / .getcode: Dumps raw code into .js file (requires reply)
 */
async function handleGitCode(sock, from, msg, args = [], botData = {}) {
    try {
        const ctx = extractContextInfo(msg);
        const quotedMsg = ctx?.quotedMessage;

        if (!quotedMsg) {
            const guide =
`╭━━━〔 ⚡ *GETCODE / GITCODE* 〕━━━┈⊷
┃ ❌ *Koi message reply nahi kiya gaya!*
┃ 
┃ 💡 *Kaise use karein:*
┃ Kisi bhi bot ke response, menu, button
┃ message, lottie sticker ya media ko 
┃ *reply* karke *.gitcode* likhein!
┃ *(Bina reply ke pichle message ka code nikalne ke liye .gitcode2 likhein)*
┃ 
┃ 📦 Bot uska complete raw Baileys / WAMessage code
┃ nikal kar *.js* backup file bana dega.
┃ 
┃ 🔄 Baad me us *.js* file ko reply karke
┃ *.run* likhein to bot us message ko 
┃ dobara live chat me restore kar dega!
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷
🚀 *Powered by MR SAQIB MD*`;
            return await sock.sendMessage(from, { text: guide }, { quoted: msg });
        }

        await exportExtractedCodeBackup(sock, from, msg, quotedMsg, ctx);
    } catch (err) {
        console.error('[handleGitCode Error]:', err);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ *Code Extraction Failed:*\n${err.message || 'Unknown error'}`
        }, { quoted: msg });
    }
}

/**
 * Handle .gitcode2 / .getcode2: Extracts the last message sent right before .gitcode2 (no reply needed!)
 */
async function handleGitCode2(sock, from, msg, args = [], botData = {}) {
    try {
        const firstArg = String(args[0] || '').trim().toLowerCase();
        if (firstArg === 'help' || firstArg === 'info' || firstArg === '?') {
            const guide =
`╭━━━〔 ⚡ *GITCODE2 (AUTO LAST MESSAGE)* 〕━━━┈⊷
┃ 💡 *Kaise use karein (Bina Reply Ke):*
┃ • Kisi bhi catalog, product, button, carousel,
┃   order, ya media message ke baad seedha
┃   *.gitcode2* likh dein!
┃ • *.gitcode2 2* — 2nd pichla message nikalne ke liye (1-20)
┃
┃ 🔄 Mili hui *.js* file par *.run* reply karke
┃ dobara live chat mein bhej sakte hain.
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷
🚀 *Powered by MR SAQIB MD*`;
            return await sock.sendMessage(from, { text: guide }, { quoted: msg });
        }

        const ctx = extractContextInfo(msg);
        if (ctx?.quotedMessage && !/^\d+$/.test(firstArg)) {
            await exportExtractedCodeBackup(sock, from, msg, ctx.quotedMessage, ctx, 'Quoted');
            return;
        }

        const offset = /^\d+$/.test(firstArg) ? Math.min(Math.max(parseInt(firstArg, 10) || 1, 1), 20) : 1;
        const targetEntry = findLastChatMessage(sock, from, msg, global.messageLogs, offset);

        if (!targetEntry || !targetEntry.rawMessage) {
            return await sock.sendMessage(from, {
                text:
`❌ *Is chat ka pichla message cache mein nahi mila!*

💡 *Tip:* Bot connect hone ke baad jab koi catalog, product, menu, ya message is chat mein aaye to uske turant baad bina reply kiye *.gitcode2* likhein.`
            }, { quoted: msg });
        }

        const entryMetaCtx = {
            pushName: targetEntry.pushName,
            participant: targetEntry.participant,
            remoteJid: targetEntry.remoteJid
        };
        await exportExtractedCodeBackup(
            sock,
            from,
            msg,
            targetEntry.rawMessage,
            entryMetaCtx,
            offset === 1 ? 'Last Msg' : `Last #${offset}`
        );
    } catch (err) {
        console.error('[handleGitCode2 Error]:', err);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ *GitCode2 Failed:*\n${err.message || 'Unknown error'}`
        }, { quoted: msg });
    }
}

/**
 * Handle .viewcode / .showcode: Shows extracted code inline or as snippet
 */
async function handleViewCode(sock, from, msg, args = [], botData = {}) {
    try {
        const ctx = extractContextInfo(msg);
        const quotedMsg = ctx?.quotedMessage;

        if (!quotedMsg) {
            return await sock.sendMessage(from, {
                text: `⚠️ *Kisi message ko reply karke .viewcode likhein taake uska raw code screen par dikh sake!*`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

        const unwrapped = unwrapMessage(quotedMsg) || quotedMsg;
        const cleanPayload = serializeWithBuffers(unwrapped);
        const jsonStr = JSON.stringify(cleanPayload, null, 2);

        if (jsonStr.length <= 3500) {
            const replyText =
`╭━━━〔 📜 *RAW MESSAGE CODE* 〕━━━┈⊷
\`\`\`javascript
${jsonStr}
\`\`\`
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷
💡 *Tip:* Is code ko .js file me save karne ke liye *.gitcode* use karein!`;
            await sock.sendMessage(from, { text: replyText }, { quoted: msg });
        } else {
            const fileName = `code-snippet-${Date.now()}.json`;
            await sock.sendMessage(from, {
                document: Buffer.from(jsonStr, 'utf8'),
                mimetype: 'application/json',
                fileName: fileName,
                caption: `📄 *Raw Message Code* (${Math.round(jsonStr.length / 1024)} KB)`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (err) {
        console.error('[handleViewCode Error]:', err);
        await sock.sendMessage(from, { text: `❌ *View Code Error:* ${err.message}` }, { quoted: msg });
    }
}

/**
 * Handle .run / .restore: Restores/relays a replied .js backup file or raw message payload
 */
async function handleRunCode(sock, from, msg, args = [], botData = {}) {
    try {
        const ctx = extractContextInfo(msg);
        const quotedMsg = ctx?.quotedMessage;
        const unwrappedQuoted = unwrapMessage(quotedMsg) || quotedMsg;

        let codeString = '';

        const docMsg = unwrappedQuoted?.documentMessage ||
                       quotedMsg?.documentMessage ||
                       quotedMsg?.documentWithCaptionMessage?.message?.documentMessage;

        if (docMsg) {
            await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
            const stream = await downloadContentFromMessage(docMsg, 'document');
            let buffer = Buffer.alloc(0);
            for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
            codeString = buffer.toString('utf8');
        } else if (unwrappedQuoted?.conversation || unwrappedQuoted?.extendedTextMessage?.text) {
            codeString = unwrappedQuoted.conversation || unwrappedQuoted.extendedTextMessage.text || '';
        } else if (args && args.length > 0) {
            codeString = args.join(' ');
        }

        if (!codeString || !codeString.trim()) {
            const guide =
`╭━━━〔 🚀 *RESTORE / RUN ENGINE* 〕━━━┈⊷
┃ ❌ *Koi file ya code provide nahi kiya gaya!*
┃ 
┃ 💡 *Kaise use karein:*
┃ 1. Kisi bhi normal message par *.gitcode* use karein.
┃ 2. Phir bot ki bheji hui *.js* file ko *reply*
┃    karke *.run* likhein!
┃ 
┃ ⚡ Bot us file ka menu, buttons, media, location,
┃ contact ya text wapas live chat me restore kar dega!
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷
🚀 *Powered by MR SAQIB MD*`;
            return await sock.sendMessage(from, { text: guide }, { quoted: msg });
        }

        let payload = null;
        try {
            payload = parseBackupPayload(codeString);
        } catch (parseErr) {
            return await sock.sendMessage(from, {
                text: `❌ *Invalid Backup Format:*\n${parseErr.message}\n\n💡 *.run* *.gitcode* `.trim() + ` `.trim() + `backup files ya valid JS/JSON message objects restore karta hai.`
            }, { quoted: msg });
        }

        if (!payload || typeof payload !== 'object') {
            return await sock.sendMessage(from, {
                text: `❌ *Payload error:* File me koi valid message object nahi mila.`
            }, { quoted: msg });
        }

        const unsafeReason = detectUnsafeCrashPayload(payload);
        if (unsafeReason) {
            await sock.sendMessage(from, { react: { text: '🚫', key: msg.key } }).catch(() => {});
            return await sock.sendMessage(from, {
                text: `🚫 *Blocked:* ${unsafeReason}\nSirf normal safe messages (menus, buttons, media, text) restore kiye ja sakte hain.`
            }, { quoted: msg });
        }

        await sendOrRelayRestoredPayload(sock, from, msg, payload);
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

    } catch (err) {
        console.error('[handleRunCode Error]:', err);
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        await sock.sendMessage(from, {
            text: `❌ *Restore / Run Error:*\n${err.message || 'Failed to relay message'}`
        }, { quoted: msg });
    }
}

module.exports = {
    handleGitCode,
    handleGitCode2,
    handleViewCode,
    handleRunCode,
    recordChatMessage,
    findLastChatMessage,
    sendOrRelayRestoredPayload,
    reviveBuffers,
    serializeWithBuffers,
    detectUnsafeCrashPayload,
    parseBackupPayload,
    unwrapMessage,
    extractContextInfo,
    sanitizeMessageForRelay,
    tryResendMediaCleanly
};
