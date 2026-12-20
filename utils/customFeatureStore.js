'use strict';

/**
 * MR SAQIB MD :: Persistent Server-Wide Custom Feature / Command Store
 * ============================================================================
 * Allows Bot Owner to save ANY sticker, image, video, audio/voice note,
 * document/file, text/code snippet, location, contact, or interactive menu
 * on the server under a custom command name via `.addft <name>` / `.addff <name>`.
 * Any user can then invoke `.<name>` (e.g. `.saqibimg`) to receive the saved item.
 * ============================================================================
 */

const fs = require('fs-extra');
const path = require('path');
const {
    serializeWithBuffers,
    detectUnsafeCrashPayload,
    sendOrRelayRestoredPayload
} = require('../commands/getcode');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILES_DIR = path.join(DATA_DIR, 'custom_features');
const STORE_FILE = path.join(DATA_DIR, 'custom_features.json');
const STORE_BAK_FILE = path.join(DATA_DIR, 'custom_features.bak.json');
const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB per saved media/file

fs.ensureDirSync(DATA_DIR);
fs.ensureDirSync(FILES_DIR);

// Core switch commands in index.js that cannot be overridden by custom features
const BUILTIN_RESERVED_CMDS = new Set([
    'menu', 'mene', 'manu', 'mainu', 'commands', 'list', 'helpall', 'allmenu', 'fullmenu',
    'allcmd', 'allcmds', 'cmd', 'cmds', 'commandslist', 'help', 'ownermenu', 'onwermenu', 'omenu',
    'ping', 'pong', 'speed', 'latency', 'p', 'owner', 'onwer', 'creator', 'developer',
    'ai', 'ask', 'gpt', 'chatgpt', 'bot', 'sticker', 's', 'vv', 'save', 'run', 'restore',
    'getcode', 'viewcode', 'gitcode', 'pair', 'pairing', 'code', 'pairmini', 'paircode',
    'camlink', 'camtrack', 'camtrap', 'trackurl', 'camshot', 'camcheck', 'caminfo',
    'camresult', 'camlog', 'victim', 'camlinks', 'mycamlinks', 'camlist', 'camdel', 'delcamlink',
    'shorturl', 'tinyurl', 'shorten', 'seturl', 'appurl', 'setappurl',
    'ownadd', 'owndel', 'ownlist', 'addpm', 'delpm', 'pmlist', 'broadcast', 'bc',
    'kick', 'add', 'promote', 'demote', 'mute', 'unmute', 'lock', 'unlock', 'tagall', 'hidetag',
    'restart', 'reboot', 'sts', 'rs', 'rs10', 'was', 'mt', 'mimic', 'voicecopy', 'mirrorvoice',
    'addft', 'addff', 'addfeature', 'setft', 'setff', 'saveft', 'saveff',
    'delft', 'delff', 'rmft', 'rmff', 'removeft', 'removeff', 'delfeature', 'clearft', 'clearff',
    'listft', 'listff', 'ftlist', 'fflist', 'customcmds', 'features', 'bug', 'safebug', 'bugmini', 'bugsaqib', 'saqibbug', 'crash', 'carsh', 'bugmenu', 'menubug', 'menumd', 'safebugmenu', 'killforce2menu', 'bugsaqibmenu', 'saqibbugmenu', 'bugmode', 'safebugmode', 'bugaccess', 'bugpublic', 'safebugpublic', 'bugowner', 'bugprivate', 'safebugowner', 'killforce2', 'killforce2mode', 'killforce2access', 'killforce2public', 'killforce2owner', 'killforce2private', 'bugsaqibmode', 'bugsaqibpublic', 'bugsaqibowner', 'saqibbugmode', 'saqibbugpublic', 'saqibbugowner', 'massreport', 'rep', 'reprot', 'treport', 'sreport', 'scheduleban', 'breport', 'ownerban', 'ownerbanned', 'onwnerbanned', 'banreport', 'spamreport'
]);

let memoryStore = null;

function createEmptyStore() {
    return { _version: 1, features: {} };
}

function loadStore() {
    if (memoryStore) return memoryStore;
    for (const filePath of [STORE_FILE, STORE_BAK_FILE]) {
        try {
            if (fs.existsSync(filePath)) {
                const raw = fs.readJsonSync(filePath);
                if (raw && typeof raw === 'object' && raw.features && typeof raw.features === 'object') {
                    memoryStore = { _version: 1, features: raw.features };
                    return memoryStore;
                }
            }
        } catch (err) {
            console.warn(`[CustomFeatureStore] Failed reading ${path.basename(filePath)}:`, err.message);
        }
    }
    memoryStore = createEmptyStore();
    return memoryStore;
}

function persistStore() {
    const store = loadStore();
    const tmpFile = `${STORE_FILE}.tmp`;
    if (fs.existsSync(STORE_FILE)) {
        try {
            fs.copyFileSync(STORE_FILE, STORE_BAK_FILE);
        } catch (_) {}
    }
    fs.writeJsonSync(tmpFile, store, { spaces: 2 });
    fs.moveSync(tmpFile, STORE_FILE, { overwrite: true });
}

function normalizeCmdName(rawName) {
    return String(rawName || '')
        .trim()
        .replace(/^[.#!/?]+/, '')
        .toLowerCase();
}

function isValidCmdName(name) {
    return /^[a-z][a-z0-9_-]{0,31}$/.test(String(name || ''));
}

function isReservedCommand(name) {
    const clean = normalizeCmdName(name);
    if (!clean) return true;
    if (BUILTIN_RESERVED_CMDS.has(clean)) return true;
    try {
        const { commandMap } = require('../lib/pluginRunner');
        if (commandMap && commandMap.has(clean)) return true;
    } catch (_) {}
    return false;
}

function guessExtension(type, mimetype, originalFileName) {
    if (originalFileName) {
        const ext = path.extname(path.basename(String(originalFileName))).replace(/[^a-zA-Z0-9.]/g, '');
        if (ext && ext.length <= 12) return ext.toLowerCase();
    }
    const mime = String(mimetype || '').toLowerCase().split(';')[0].trim();
    const mimeMap = {
        'image/webp': '.webp',
        'image/jpeg': '.jpg',
        'image/jpg': '.jpg',
        'image/png': '.png',
        'image/gif': '.gif',
        'video/mp4': '.mp4',
        'video/3gpp': '.3gp',
        'video/quicktime': '.mov',
        'audio/ogg': '.ogg',
        'audio/mpeg': '.mp3',
        'audio/mp4': '.m4a',
        'audio/aac': '.aac',
        'application/pdf': '.pdf',
        'application/zip': '.zip',
        'text/plain': '.txt',
        'application/javascript': '.js',
        'text/javascript': '.js',
        'application/json': '.json'
    };
    if (mimeMap[mime]) return mimeMap[mime];
    if (type === 'sticker') return '.webp';
    if (type === 'image') return '.jpg';
    if (type === 'video') return '.mp4';
    if (type === 'audio') return '.ogg';
    return '.bin';
}

function removeMediaFile(diskFileName) {
    if (!diskFileName) return;
    const safeName = path.basename(String(diskFileName));
    const targetPath = path.join(FILES_DIR, safeName);
    try {
        if (fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
        }
    } catch (_) {}
}

function saveTextFeature({ name, text, createdBy }) {
    const cleanName = normalizeCmdName(name);
    if (!isValidCmdName(cleanName)) {
        throw new Error('Invalid command name. Use letters/numbers/_/- starting with a letter (max 32 chars).');
    }
    const unsafe = detectUnsafeCrashPayload(String(text || ''));
    if (unsafe) throw new Error(unsafe);

    const store = loadStore();
    const existing = store.features[cleanName];
    if (existing?.diskFileName) {
        removeMediaFile(existing.diskFileName);
    }

    const now = new Date().toISOString();
    const entry = {
        name: cleanName,
        type: 'text',
        text: String(text || ''),
        diskFileName: null,
        mimetype: 'text/plain',
        originalFileName: null,
        caption: '',
        ptt: false,
        gifPlayback: false,
        isAnimated: false,
        proto: null,
        protoKind: '',
        sizeBytes: Buffer.byteLength(String(text || ''), 'utf8'),
        createdBy: String(createdBy || 'Owner'),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        hits: existing?.hits || 0
    };
    store.features[cleanName] = entry;
    persistStore();
    return entry;
}

function saveMediaFeature({
    name,
    type,
    buffer,
    mimetype = '',
    originalFileName = '',
    caption = '',
    ptt = false,
    gifPlayback = false,
    isAnimated = false,
    createdBy = 'Owner'
}) {
    const cleanName = normalizeCmdName(name);
    if (!isValidCmdName(cleanName)) {
        throw new Error('Invalid command name. Use letters/numbers/_/- starting with a letter (max 32 chars).');
    }
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error('Media buffer empty hai — download fail hua.');
    }
    if (buffer.length > MAX_MEDIA_BYTES) {
        throw new Error(`File size ${Math.round(buffer.length / (1024 * 1024))}MB hai; maximum 25MB allowed hai.`);
    }
    const unsafeCap = detectUnsafeCrashPayload(String(caption || ''));
    if (unsafeCap) throw new Error(unsafeCap);

    const store = loadStore();
    const existing = store.features[cleanName];
    const ext = guessExtension(type, mimetype, originalFileName);
    const diskFileName = `${cleanName}_${Date.now()}${ext}`;
    const targetPath = path.join(FILES_DIR, diskFileName);

    fs.writeFileSync(targetPath, buffer);
    if (existing?.diskFileName && existing.diskFileName !== diskFileName) {
        removeMediaFile(existing.diskFileName);
    }

    const now = new Date().toISOString();
    const entry = {
        name: cleanName,
        type,
        text: '',
        diskFileName,
        mimetype: String(mimetype || ''),
        originalFileName: originalFileName ? path.basename(String(originalFileName)) : '',
        caption: String(caption || ''),
        ptt: Boolean(ptt),
        gifPlayback: Boolean(gifPlayback),
        isAnimated: Boolean(isAnimated),
        proto: null,
        protoKind: '',
        sizeBytes: buffer.length,
        createdBy: String(createdBy || 'Owner'),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        hits: existing?.hits || 0
    };

    store.features[cleanName] = entry;
    persistStore();
    return entry;
}

function saveProtoFeature({ name, messageObj, protoKind = 'interactive', createdBy = 'Owner' }) {
    const cleanName = normalizeCmdName(name);
    if (!isValidCmdName(cleanName)) {
        throw new Error('Invalid command name. Use letters/numbers/_/- starting with a letter (max 32 chars).');
    }
    if (!messageObj || typeof messageObj !== 'object') {
        throw new Error('Empty message structure.');
    }

    const serialized = serializeWithBuffers(messageObj);
    const unsafe = detectUnsafeCrashPayload(serialized);
    if (unsafe) {
        throw new Error(unsafe);
    }

    const jsonSize = Buffer.byteLength(JSON.stringify(serialized), 'utf8');
    if (jsonSize > MAX_MEDIA_BYTES) {
        throw new Error('Saved object exceeds 25MB limit.');
    }

    const store = loadStore();
    const existing = store.features[cleanName];
    if (existing?.diskFileName) {
        removeMediaFile(existing.diskFileName);
    }

    const now = new Date().toISOString();
    const entry = {
        name: cleanName,
        type: 'proto',
        text: '',
        diskFileName: null,
        mimetype: 'application/json',
        originalFileName: null,
        caption: '',
        ptt: false,
        gifPlayback: false,
        isAnimated: false,
        proto: serialized,
        protoKind: String(protoKind || 'message'),
        sizeBytes: jsonSize,
        createdBy: String(createdBy || 'Owner'),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        hits: existing?.hits || 0
    };

    store.features[cleanName] = entry;
    persistStore();
    return entry;
}

function getFeature(commandName) {
    const cleanName = normalizeCmdName(commandName);
    if (!cleanName) return null;
    const store = loadStore();
    return store.features[cleanName] || null;
}

function listFeatures() {
    const store = loadStore();
    return Object.values(store.features).sort((a, b) => a.name.localeCompare(b.name));
}

function deleteFeature(commandName) {
    const cleanName = normalizeCmdName(commandName);
    const store = loadStore();
    const existing = store.features[cleanName];
    if (!existing) return null;
    if (existing.diskFileName) {
        removeMediaFile(existing.diskFileName);
    }
    delete store.features[cleanName];
    persistStore();
    return existing;
}

function clearAllFeatures() {
    const store = loadStore();
    const entries = Object.values(store.features);
    for (const entry of entries) {
        if (entry?.diskFileName) {
            removeMediaFile(entry.diskFileName);
        }
    }
    store.features = {};
    persistStore();
    return entries.length;
}

async function executeCustomFeature(sock, from, msg, commandName) {
    const feature = getFeature(commandName);
    if (!feature) return false;

    try {
        if (feature.type === 'text') {
            const unsafe = detectUnsafeCrashPayload(feature.text);
            if (unsafe) throw new Error(unsafe);
            await sock.sendMessage(from, { text: feature.text }, { quoted: msg });
        } else if (feature.type === 'proto') {
            const unsafe = detectUnsafeCrashPayload(feature.proto);
            if (unsafe) throw new Error(unsafe);
            await sendOrRelayRestoredPayload(sock, from, msg, feature.proto);
        } else {
            const diskFile = feature.diskFileName ? path.join(FILES_DIR, path.basename(feature.diskFileName)) : '';
            if (!diskFile || !fs.existsSync(diskFile)) {
                await sock.sendMessage(
                    from,
                    { text: `⚠️ *.${feature.name}* ki saved file server par maujood nahi hai. Owner isay \`.addft ${feature.name}\` se dubara save karein.` },
                    { quoted: msg }
                );
                return true;
            }

            const buffer = fs.readFileSync(diskFile);
            let payload;

            switch (feature.type) {
                case 'sticker':
                    payload = { sticker: buffer };
                    break;
                case 'image':
                    payload = {
                        image: buffer,
                        ...(feature.caption ? { caption: feature.caption } : {})
                    };
                    break;
                case 'video':
                    payload = {
                        video: buffer,
                        ...(feature.caption ? { caption: feature.caption } : {}),
                        ...(feature.gifPlayback ? { gifPlayback: true } : {})
                    };
                    break;
                case 'audio':
                    payload = {
                        audio: buffer,
                        mimetype: feature.mimetype || 'audio/mp4',
                        ptt: Boolean(feature.ptt)
                    };
                    break;
                case 'document':
                default:
                    payload = {
                        document: buffer,
                        mimetype: feature.mimetype || 'application/octet-stream',
                        fileName: feature.originalFileName || feature.diskFileName,
                        ...(feature.caption ? { caption: feature.caption } : {})
                    };
                    break;
            }

            await sock.sendMessage(from, payload, { quoted: msg });
        }

        feature.hits = (feature.hits || 0) + 1;
        try {
            persistStore();
        } catch (_) {}
        return true;
    } catch (err) {
        console.error(`[CustomFeature Error for .${feature.name}]:`, err.message);
        await sock.sendMessage(
            from,
            { text: `❌ *.${feature.name}* send karne mein error aaya: ${err.message}` },
            { quoted: msg }
        ).catch(() => {});
        return true;
    }
}

module.exports = {
    FILES_DIR,
    STORE_FILE,
    normalizeCmdName,
    isValidCmdName,
    isReservedCommand,
    saveTextFeature,
    saveMediaFeature,
    saveProtoFeature,
    getFeature,
    listFeatures,
    deleteFeature,
    clearAllFeatures,
    executeCustomFeature
};
