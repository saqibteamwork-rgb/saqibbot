const fs = require('fs-extra');
const path = require('path');
const {
    downloadMediaMessage,
    downloadContentFromMessage,
    normalizeMessageContent,
    getContentType,
    jidNormalizedUser
} = require('@whiskeysockets/baileys');

const CACHE_DIR = path.join(__dirname, '../tmp/viewonce');
const CONFIG_FILE = path.join(__dirname, '../data/autovv.json');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CACHE_ENTRIES = 300;
const MAX_RAM_ENTRIES = 60;
const MAX_PROCESSED_IDS = 500;
const DOWNLOAD_RETRY_DELAYS_MS = [0, 1500, 3500];

const SILENT_LOGGER = {
    level: 'silent',
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    trace: () => {},
    child: () => SILENT_LOGGER
};

const WRAPPER_KEYS = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'associatedChildMessage',
    'editedMessage',
    'botInvokeMessage',
    'groupStatusMessage',
    'groupStatusMessageV2',
    'lottieStickerMessage'
];

const MEDIA_SPECS = [
    { key: 'imageMessage', mediaType: 'image', dlType: 'image', defaultMime: 'image/jpeg' },
    { key: 'videoMessage', mediaType: 'video', dlType: 'video', defaultMime: 'video/mp4' },
    { key: 'audioMessage', mediaType: 'audio', dlType: 'audio', defaultMime: 'audio/ogg; codecs=opus' },
    { key: 'documentMessage', mediaType: 'document', dlType: 'document', defaultMime: 'application/octet-stream' }
];

// Bounded caches (FIFO eviction prevents stalls once size reaches capacity)
const mediaCache = new Map();
const rawStore = new Map();
const processedForwardIds = new Map();
const inFlightIds = new Set();
const debugLogs = [];

const vvStats = {
    detected: 0,
    unavailableStubs: 0,
    cached: 0,
    autoForwarded: 0,
    resolvedByCmd: 0,
    downloadFailed: 0,
    forwardFailed: 0,
    lastCapturedAt: null,
    lastError: null
};

try {
    fs.ensureDirSync(CACHE_DIR);
} catch (_) {}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function setBounded(map, key, value, maxEntries, onEvict = null) {
    if (!key) return;
    if (map.has(key)) map.delete(key);
    while (map.size >= maxEntries) {
        const oldestKey = map.keys().next().value;
        const oldestVal = map.get(oldestKey);
        map.delete(oldestKey);
        if (onEvict) {
            try { onEvict(oldestKey, oldestVal); } catch (_) {}
        }
    }
    map.set(key, value);
}

function addLog(type, msgId, details = {}) {
    debugLogs.unshift({
        time: new Date().toISOString(),
        type,
        msgId,
        ...details
    });
    if (debugLogs.length > 50) debugLogs.pop();
}

/**
 * Recursively unwrap WhatsApp container wrappers (ephemeral, viewOnce, device/child, edited, etc.)
 * and detect whether the payload represents a View-Once message.
 */
function unwrapMessage(message) {
    let cur = message;
    let isViewOnce = false;
    const wrappers = [];

    for (let depth = 0; depth < 12; depth++) {
        if (!cur || typeof cur !== 'object') break;

        let matchedWrapper = null;
        for (const wKey of WRAPPER_KEYS) {
            if (cur[wKey]?.message) {
                matchedWrapper = wKey;
                break;
            }
        }
        if (matchedWrapper) {
            if (matchedWrapper.startsWith('viewOnce')) isViewOnce = true;
            wrappers.push(matchedWrapper);
            cur = cur[matchedWrapper].message;
            continue;
        }

        // protocolMessage (e.g. edited inner message)
        if (cur.protocolMessage?.editedMessage) {
            wrappers.push('protocolMessage.editedMessage');
            cur = cur.protocolMessage.editedMessage;
            continue;
        }

        break;
    }

    // Check Baileys normalizeMessageContent as a fallback for any unfamiliar container wrapper
    if (cur && typeof normalizeMessageContent === 'function') {
        try {
            const cType = getContentType(cur);
            const hasKnownMedia = MEDIA_SPECS.some((spec) => Boolean(cur[spec.key]));
            if (!hasKnownMedia && cType && !['conversation', 'extendedTextMessage'].includes(cType)) {
                const normalized = normalizeMessageContent(cur);
                if (normalized && normalized !== cur) {
                    if (cur.viewOnceMessage || cur.viewOnceMessageV2 || cur.viewOnceMessageV2Extension) {
                        isViewOnce = true;
                    }
                    cur = normalized;
                }
            }
        } catch (_) {}
    }

    if (cur && typeof cur === 'object') {
        for (const spec of MEDIA_SPECS) {
            if (cur[spec.key]?.viewOnce === true) {
                isViewOnce = true;
                break;
            }
        }
    }

    return { cur, isViewOnce, wrappers };
}

function isViewOnceMessage(msg) {
    const raw = msg?.message || msg;
    if (!raw || typeof raw !== 'object') return false;
    return unwrapMessage(raw).isViewOnce;
}

/**
 * Extract downloadable media metadata from an arbitrary message/quoted payload using getContentType.
 */
function extractMediaDetails(msg) {
    const raw = msg?.message || msg;
    if (!raw || typeof raw !== 'object') return null;

    const { cur, isViewOnce, wrappers } = unwrapMessage(raw);
    if (!cur || typeof cur !== 'object') return null;

    const contentType = getContentType(cur);
    let spec = MEDIA_SPECS.find((s) => s.key === contentType);
    if (!spec) {
        spec = MEDIA_SPECS.find((s) => Boolean(cur[s.key]));
    }
    if (!spec) return null;

    const mediaNode = cur[spec.key];
    if (!mediaNode || typeof mediaNode !== 'object') return null;

    return {
        mediaType: spec.mediaType,
        dlType: spec.dlType,
        mediaNode,
        unwrappedCur: cur,
        isViewOnce: isViewOnce || Boolean(mediaNode.viewOnce),
        wrappers,
        caption: mediaNode.caption || '',
        mimetype: mediaNode.mimetype || spec.defaultMime,
        ptt: Boolean(mediaNode.ptt),
        fileName: mediaNode.fileName || undefined,
        contextInfo: mediaNode.contextInfo || null
    };
}

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const data = fs.readJsonSync(CONFIG_FILE);
            return { enabled: data?.enabled !== false };
        }
    } catch (err) {
        console.warn('[ViewOnceManager] loadConfig error:', err.message);
    }
    return { enabled: true };
}

function saveConfig(cfg) {
    try {
        fs.ensureDirSync(path.dirname(CONFIG_FILE));
        fs.writeJsonSync(CONFIG_FILE, { enabled: cfg?.enabled !== false }, { spaces: 2 });
    } catch (err) {
        console.error('[ViewOnceManager] saveConfig error:', err.message);
    }
}

function isAutoVVEnabled() {
    return loadConfig().enabled !== false;
}

function setAutoVV(enabled) {
    saveConfig({ enabled: Boolean(enabled) });
}

function cleanupExpiredCache() {
    const now = Date.now();
    for (const [id, item] of mediaCache.entries()) {
        if (!item || (now - item.timestamp) > CACHE_TTL_MS) {
            mediaCache.delete(id);
            if (item?.filePath) {
                try { fs.unlinkSync(item.filePath); } catch (_) {}
            }
        }
    }
    for (const [id, item] of rawStore.entries()) {
        if (!item || (now - item.timestamp) > CACHE_TTL_MS) {
            rawStore.delete(id);
        }
    }
    for (const [id, ts] of processedForwardIds.entries()) {
        if ((now - ts) > CACHE_TTL_MS) {
            processedForwardIds.delete(id);
        }
    }
    // Clean orphaned disk files inside tmp/viewonce older than TTL
    try {
        if (fs.existsSync(CACHE_DIR)) {
            for (const file of fs.readdirSync(CACHE_DIR)) {
                const fullPath = path.join(CACHE_DIR, file);
                try {
                    const stat = fs.statSync(fullPath);
                    if ((now - stat.mtimeMs) > CACHE_TTL_MS) {
                        fs.unlinkSync(fullPath);
                    }
                } catch (_) {}
            }
        }
    } catch (_) {}
}

function getSafeLogger(sock) {
    return (sock?.logger && typeof sock.logger.info === 'function') ? sock.logger : SILENT_LOGGER;
}

async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

/**
 * Download media buffer with reuploadRequest support, unwrapped-payload fallback,
 * downloadContentFromMessage fallback, and bounded retries for CDN propagation lag.
 */
async function downloadMediaWithFallback(sock, msgKey, rawMessage, details) {
    const safeLogger = getSafeLogger(sock);
    const candidateMessages = [];
    if (details?.unwrappedCur) {
        candidateMessages.push({ key: msgKey || {}, message: details.unwrappedCur });
    }
    if (rawMessage && rawMessage !== details?.unwrappedCur) {
        candidateMessages.push({ key: msgKey || {}, message: rawMessage });
    }

    for (let attempt = 0; attempt < DOWNLOAD_RETRY_DELAYS_MS.length; attempt++) {
        if (DOWNLOAD_RETRY_DELAYS_MS[attempt] > 0) {
            await sleep(DOWNLOAD_RETRY_DELAYS_MS[attempt]);
        }

        // Strategy A: downloadMediaMessage (with reuploadRequest on sock if available)
        for (const candidate of candidateMessages) {
            try {
                const options = { logger: safeLogger };
                if (typeof sock?.updateMediaMessage === 'function') {
                    options.reuploadRequest = sock.updateMediaMessage;
                }
                const buf = await downloadMediaMessage(candidate, 'buffer', {}, options);
                if (Buffer.isBuffer(buf) && buf.length > 0) {
                    return buf;
                }
            } catch (err) {
                vvStats.lastError = err?.message || String(err);
            }
        }

        // Strategy B: direct stream download using mediaNode
        if (details?.mediaNode && details?.dlType) {
            try {
                const stream = await downloadContentFromMessage(details.mediaNode, details.dlType);
                const buf = await streamToBuffer(stream);
                if (Buffer.isBuffer(buf) && buf.length > 0) {
                    return buf;
                }
            } catch (err) {
                vvStats.lastError = err?.message || String(err);
            }
        }
    }

    return null;
}

/**
 * Resolve phone digits from key / Alt JIDs / Baileys LID->PN signal repository.
 */
async function resolveSenderDigits(sock, msg) {
    const key = msg?.key || {};
    const remoteJid = String(key.remoteJid || '');
    const isGroup = remoteJid.endsWith('@g.us');

    const candidates = [
        key.participantAlt,
        !isGroup && !key.fromMe ? key.remoteJidAlt : null,
        key.participant,
        remoteJid
    ].filter(Boolean);

    for (const rawJid of candidates) {
        const str = String(rawJid);
        if (str.endsWith('@s.whatsapp.net') || str.endsWith('@c.us')) {
            const digits = str.split('@')[0].split(':')[0].replace(/\D/g, '');
            if (digits.length >= 7) return digits;
        }
    }

    for (const rawJid of candidates) {
        const str = String(rawJid);
        if (str.endsWith('@lid') && sock?.signalRepository?.lidMapping?.getPNForLID) {
            try {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(str);
                if (pn) {
                    const digits = String(pn).split('@')[0].split(':')[0].replace(/\D/g, '');
                    if (digits.length >= 7) return digits;
                }
            } catch (_) {}
        }
    }

    const fallback = String(key.participant || remoteJid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    return fallback.length >= 5 ? fallback : 'Unknown';
}

function storeMediaCacheEntry(msgId, entry) {
    setBounded(mediaCache, msgId, entry, MAX_CACHE_ENTRIES, (_oldId, oldItem) => {
        if (oldItem?.filePath) {
            try { fs.unlinkSync(oldItem.filePath); } catch (_) {}
        }
    });

    // Keep RAM buffer only on the newest MAX_RAM_ENTRIES to protect container memory
    let ramCount = 0;
    const keysNewestFirst = Array.from(mediaCache.keys()).reverse();
    for (const k of keysNewestFirst) {
        const item = mediaCache.get(k);
        if (!item?.buffer) continue;
        ramCount++;
        if (ramCount > MAX_RAM_ENTRIES && item.filePath && fs.existsSync(item.filePath)) {
            item.buffer = null;
        }
    }
}

function readCachedBuffer(item) {
    if (!item) return null;
    if (Buffer.isBuffer(item.buffer) && item.buffer.length > 0) {
        return item.buffer;
    }
    if (item.filePath && fs.existsSync(item.filePath)) {
        try {
            const buf = fs.readFileSync(item.filePath);
            if (buf && buf.length > 0) return buf;
        } catch (_) {}
    }
    return null;
}

/**
 * Intercept every incoming / updated message immediately upon arrival:
 * 1) Cache rawMessage in FIFO rawStore for Signal retries & quoted `.vv` recovery
 * 2) If View-Once: download + persist media in RAM/disk cache + auto-forward to owner's You chat
 */
async function processIncoming(sock, msg, opts = {}) {
    try {
        const isUnavailableStub = Boolean(
            msg?.key?.isViewOnce ||
            (Array.isArray(msg?.messageStubParameters) && msg.messageStubParameters.includes('view_once_unavailable'))
        );
        if (!msg?.message) {
            if (isUnavailableStub && msg?.key?.id) {
                vvStats.unavailableStubs += 1;
                vvStats.lastError = 'view_once_unavailable_fanout (WhatsApp withheld media from companion)';
                addLog('UNAVAILABLE_STUB', msg.key.id, { from: msg.key.remoteJid });
                console.log(`[ViewOnceManager] ⚠️ View-Once withheld by WhatsApp server (view_once_unavailable) ID: ${msg.key.id}`);
            }
            return;
        }
        if (!msg?.key?.id) return;
        const msgId = msg.key.id;

        setBounded(rawStore, msgId, {
            message: msg.message,
            key: msg.key,
            pushName: msg.pushName || 'User',
            timestamp: Date.now()
        }, MAX_CACHE_ENTRIES);

        const { isViewOnce } = unwrapMessage(msg.message);
        if (!isViewOnce) return;

        const details = extractMediaDetails(msg.message);
        if (!details) return;

        if (inFlightIds.has(msgId)) return;
        inFlightIds.add(msgId);

        try {
            const existing = mediaCache.get(msgId);
            let cachedItem = existing || null;

            if (!cachedItem || !readCachedBuffer(cachedItem)) {
                vvStats.detected += 1;
                console.log(`[ViewOnceManager] 🎯 View-Once incoming! ID: ${msgId}, Type: ${details.mediaType}`);
                addLog('INCOMING_VV', msgId, { mediaType: details.mediaType, from: msg.key.remoteJid });

                const buffer = await downloadMediaWithFallback(sock, msg.key, msg.message, details);
                if (!buffer || buffer.length === 0) {
                    vvStats.downloadFailed += 1;
                    console.warn(`[ViewOnceManager] ❌ Download failed for ${msgId}`);
                    addLog('DOWNLOAD_FAIL', msgId, { error: vvStats.lastError || 'empty buffer' });
                    return;
                }

                const extMap = {
                    image: 'jpg',
                    video: 'mp4',
                    audio: 'ogg',
                    document: (details.fileName?.split('.').pop() || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'bin'
                };
                const ext = extMap[details.mediaType] || 'bin';
                const safeId = msgId.replace(/[^a-zA-Z0-9_-]/g, '');
                const filePath = path.join(CACHE_DIR, `${safeId}.${ext}`);

                try {
                    await fs.ensureDir(CACHE_DIR);
                    await fs.writeFile(filePath, buffer);
                } catch (_) {}

                cachedItem = {
                    buffer,
                    filePath,
                    mediaType: details.mediaType,
                    mimetype: details.mimetype,
                    caption: details.caption,
                    ptt: details.ptt,
                    fileName: details.fileName,
                    timestamp: Date.now(),
                    pushName: msg.pushName || 'User',
                    from: msg.key.remoteJid
                };
                storeMediaCacheEntry(msgId, cachedItem);
                vvStats.cached += 1;
                vvStats.lastCapturedAt = new Date().toISOString();
                addLog('CACHED_OK', msgId, { size: buffer.length, mediaType: details.mediaType });
            }

            const shouldAutoVV = opts.autoVVEnabled !== undefined
                ? Boolean(opts.autoVVEnabled)
                : isAutoVVEnabled();

            if (shouldAutoVV && !msg.key.fromMe && !processedForwardIds.has(msgId)) {
                await autoForwardToOwner(sock, msg, cachedItem, opts);
            }
        } finally {
            inFlightIds.delete(msgId);
        }
    } catch (err) {
        vvStats.lastError = err?.message || String(err);
        console.warn('[ViewOnceManager] processIncoming error:', err.message);
    }
}

/**
 * Auto-forward captured View-Once cleanly to the bot owner's personal Self-Chat ("You").
 */
async function autoForwardToOwner(sock, msg, cachedItem, opts = {}) {
    const msgId = msg?.key?.id;
    if (!sock || !cachedItem || !msgId) return false;
    if (msg.key?.fromMe || processedForwardIds.has(msgId)) return false;

    try {
        const buffer = readCachedBuffer(cachedItem);
        if (!buffer || buffer.length === 0) return false;

        let targetInbox = opts.ownerJid;
        if (!targetInbox && sock?.user?.id) {
            targetInbox = jidNormalizedUser(sock.user.id);
        }
        if (!targetInbox) return false;

        const senderDigits = await resolveSenderDigits(sock, msg);
        const fromJid = String(msg.key?.remoteJid || '');
        const isGroup = fromJid.endsWith('@g.us');
        const pushLabel = cachedItem.pushName && cachedItem.pushName !== 'User'
            ? ` (${cachedItem.pushName})`
            : '';

        const lines = [
            '🔓 *AUTO VIEW-ONCE SAVED*',
            `👤 *From:* +${senderDigits}${pushLabel}`,
            `📍 *Source:* ${isGroup ? 'Group Chat' : 'Private Chat'}`
        ];
        if (cachedItem.caption) {
            lines.push(`📝 *Caption:* ${cachedItem.caption}`);
        }
        const voCaption = lines.join('\n');

        let payload;
        if (cachedItem.mediaType === 'image') {
            payload = { image: buffer, caption: voCaption };
        } else if (cachedItem.mediaType === 'video') {
            payload = { video: buffer, caption: voCaption };
        } else if (cachedItem.mediaType === 'audio') {
            payload = {
                audio: buffer,
                mimetype: cachedItem.mimetype || 'audio/mp4',
                ptt: Boolean(cachedItem.ptt)
            };
        } else {
            payload = {
                document: buffer,
                mimetype: cachedItem.mimetype || 'application/octet-stream',
                fileName: cachedItem.fileName || `viewonce_${Date.now()}.bin`,
                caption: voCaption
            };
        }

        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                await sock.sendMessage(targetInbox, payload);
                // Send text label alongside audio since audio/ptt cannot carry a visible caption
                if (cachedItem.mediaType === 'audio') {
                    await sock.sendMessage(targetInbox, { text: voCaption }).catch(() => {});
                }
                setBounded(processedForwardIds, msgId, Date.now(), MAX_PROCESSED_IDS);
                vvStats.autoForwarded += 1;
                console.log(`[ViewOnceManager] 🚀 Auto-forwarded View-Once to ${targetInbox} from +${senderDigits}`);
                addLog('AUTO_FORWARDED', msgId, { to: targetInbox, mediaType: cachedItem.mediaType, senderDigits });
                return true;
            } catch (sendErr) {
                lastErr = sendErr;
                if (attempt === 0) await sleep(1200);
            }
        }

        if (lastErr) throw lastErr;
    } catch (err) {
        vvStats.forwardFailed += 1;
        vvStats.lastError = err?.message || String(err);
        console.warn('[ViewOnceManager] autoForwardToOwner error:', err.message);
        addLog('AUTO_FORWARD_FAIL', msgId, { error: err.message });
    }
    return false;
}

/**
 * Multi-tier View-Once resolver for `.vv` replies and stealth triggers:
 * Tier 1: RAM/Disk cache by stanzaId
 * Tier 2: Raw pre-Arrival store + global.getMessage / global.messageLogs by stanzaId
 * Tier 3: Quoted payload unwrap & direct/reupload download
 */
async function resolveMedia({ quoted, stanzaId, from, sock, participant, rawQuotedMessage }) {
    addLog('RESOLVE_REQ', stanzaId || 'no-id', { from });

    // Tier 1: Pre-cached RAM or Disk media
    if (stanzaId && mediaCache.has(stanzaId)) {
        const item = mediaCache.get(stanzaId);
        const buf = readCachedBuffer(item);
        if (buf && buf.length > 0) {
            vvStats.resolvedByCmd += 1;
            addLog('RESOLVE_CACHE_HIT', stanzaId, { source: item.buffer ? 'ram' : 'disk' });
            return {
                buffer: buf,
                mediaType: item.mediaType,
                mimetype: item.mimetype,
                caption: item.caption,
                ptt: Boolean(item.ptt),
                fileName: item.fileName,
                source: item.buffer ? 'cache_ram' : 'cache_disk'
            };
        }
    }

    // Tier 2: Raw pre-arrival store (survives WhatsApp stripping fields in quoted replies)
    const rawCandidate = (stanzaId && rawStore.get(stanzaId)) ||
        (stanzaId && global.getMessage ? (() => {
            const m = global.getMessage({ id: stanzaId });
            return m ? { message: m, key: { id: stanzaId, remoteJid: from, participant } } : null;
        })() : null);

    if (rawCandidate?.message) {
        const rawDetails = extractMediaDetails(rawCandidate.message);
        if (rawDetails) {
            const msgKey = rawCandidate.key || { id: stanzaId, remoteJid: from, participant };
            const buf = await downloadMediaWithFallback(sock, msgKey, rawCandidate.message, rawDetails);
            if (buf && buf.length > 0) {
                vvStats.resolvedByCmd += 1;
                addLog('RESOLVE_RAW_OK', stanzaId || 'raw', { size: buf.length });
                return {
                    buffer: buf,
                    mediaType: rawDetails.mediaType,
                    mimetype: rawDetails.mimetype,
                    caption: rawDetails.caption,
                    ptt: rawDetails.ptt,
                    fileName: rawDetails.fileName,
                    source: 'raw_store'
                };
            }
        }
    }

    // Tier 3: Quoted message directly from command context
    const targetMsg = rawQuotedMessage || quoted;
    if (targetMsg) {
        const qDetails = extractMediaDetails(targetMsg);
        if (qDetails) {
            const qKey = {
                id: stanzaId,
                remoteJid: from,
                participant: participant || qDetails.contextInfo?.participant
            };
            const buf = await downloadMediaWithFallback(sock, qKey, targetMsg, qDetails);
            if (buf && buf.length > 0) {
                vvStats.resolvedByCmd += 1;
                addLog('RESOLVE_QUOTED_OK', stanzaId || 'quoted', { size: buf.length });
                return {
                    buffer: buf,
                    mediaType: qDetails.mediaType,
                    mimetype: qDetails.mimetype,
                    caption: qDetails.caption,
                    ptt: qDetails.ptt,
                    fileName: qDetails.fileName,
                    source: 'quoted'
                };
            }
        }
    }

    addLog('RESOLVE_FAIL', stanzaId || 'no-id', { hadRaw: Boolean(rawCandidate), hadQuoted: Boolean(targetMsg) });
    return null;
}

function getRawMessage(id) {
    if (!id) return undefined;
    return rawStore.get(id)?.message;
}

function getAutoVVStats() {
    return {
        ...vvStats,
        mediaCacheSize: mediaCache.size,
        rawStoreSize: rawStore.size,
        forwardedCount: processedForwardIds.size,
        globalAutoVVDefault: isAutoVVEnabled()
    };
}

function getDebugStatus() {
    return {
        autoVV: isAutoVVEnabled(),
        mediaCacheSize: mediaCache.size,
        rawStoreSize: rawStore.size,
        forwardedCacheSize: processedForwardIds.size,
        stats: { ...vvStats },
        recentLogs: debugLogs.slice(0, 15)
    };
}

const cleanupTimer = setInterval(cleanupExpiredCache, 30 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

module.exports = {
    processIncoming,
    autoForwardToOwner,
    resolveMedia,
    unwrapMessage,
    isViewOnceMessage,
    extractMediaDetails,
    resolveSenderDigits,
    getRawMessage,
    getAutoVVStats,
    getDebugStatus,
    cleanupExpiredCache,
    isAutoVVEnabled,
    setAutoVV,
    loadConfig,
    saveConfig
};
