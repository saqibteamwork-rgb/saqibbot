'use strict';

/**
 * ProBoy-MD / MR SAQIB MD :: Persistent WhatsApp Poll Store
 * Stores poll creation messages and their encryption keys (messageSecret)
 * for both in-chat polls (groups/DMs) and WhatsApp Channels (newsletters).
 */

const fs = require('fs');
const path = require('path');

const POLLS_FILE = path.join(__dirname, '..', 'data', 'polls.json');
const POLL_COLLECTION = 'saqib_polls';
const pollMap = new Map();
let mongoHydrated = false;
let mongoHydrateInFlight = null;

// Seed known channel poll 1432 for instant resolution
const KNOWN_SEEDS = [
    {
        id: '1432',
        serverId: '1432',
        remoteJid: '120363426969260431@newsletter',
        name: 'Hi',
        options: ['Assalamualaikum', 'Ws'],
        selectableOptionsCount: 1,
        timestamp: Date.now()
    }
];

function getMongoDbSafe() {
    try {
        const mongoSync = require('./mongoSync');
        return typeof mongoSync.getDb === 'function' ? mongoSync.getDb() : null;
    } catch {
        return null;
    }
}

function storeRecordInMemory(record) {
    if (!record || (!record.id && !record.serverId)) return;
    if (record.id) pollMap.set(String(record.id), record);
    if (record.serverId) {
        if (record.remoteJid) {
            pollMap.set(`${record.remoteJid}/${record.serverId}`, record);
        } else {
            pollMap.set(String(record.serverId), record);
        }
    }
    if (record.remoteJid && record.id) {
        pollMap.set(`${record.remoteJid}/${record.id}`, record);
    }
}

function upsertPollToMongo(record) {
    try {
        const db = getMongoDbSafe();
        if (!db || !record) return;
        const primaryKey = (record.remoteJid && record.serverId)
            ? `${record.remoteJid}/${record.serverId}`
            : (record.remoteJid && record.id ? `${record.remoteJid}/${record.id}` : String(record.id || record.serverId));
        if (!primaryKey) return;
        const doc = {
            _id: primaryKey,
            id: record.id ? String(record.id) : primaryKey,
            serverId: record.serverId ? String(record.serverId) : null,
            remoteJid: record.remoteJid || null,
            participant: record.participant || null,
            fromMe: Boolean(record.fromMe),
            name: record.name || 'Poll',
            options: Array.isArray(record.options) ? record.options : [],
            selectableOptionsCount: record.selectableOptionsCount || 1,
            secretBase64: record.secretBase64 || null,
            timestamp: record.timestamp || Date.now()
        };
        db.collection(POLL_COLLECTION).updateOne(
            { _id: primaryKey },
            { $set: doc },
            { upsert: true }
        ).catch(() => {});
    } catch (_) {}
}

async function hydratePollsFromMongo(force = false) {
    if (mongoHydrated && !force) return true;
    if (mongoHydrateInFlight) return mongoHydrateInFlight;
    const db = getMongoDbSafe();
    if (!db) return false;

    mongoHydrateInFlight = (async () => {
        try {
            const docs = await db.collection(POLL_COLLECTION)
                .find({})
                .sort({ timestamp: -1 })
                .limit(600)
                .toArray();
            for (const doc of docs) {
                if (doc && (doc.id || doc.serverId) && Array.isArray(doc.options) && doc.options.length > 0) {
                    storeRecordInMemory(doc);
                }
            }
            mongoHydrated = true;
            return true;
        } catch {
            return false;
        } finally {
            mongoHydrateInFlight = null;
        }
    })();
    return mongoHydrateInFlight;
}

// Background lazy hydration once Mongo connects
const hydrateTimer = setInterval(() => {
    if (mongoHydrated) {
        clearInterval(hydrateTimer);
        return;
    }
    if (getMongoDbSafe()) {
        hydratePollsFromMongo().then((ok) => {
            if (ok) clearInterval(hydrateTimer);
        }).catch(() => {});
    }
}, 8000);
if (hydrateTimer.unref) hydrateTimer.unref();

// Load existing polls from disk
function loadPolls() {
    try {
        // First insert known seeds
        for (const item of KNOWN_SEEDS) {
            pollMap.set(item.id, item);
            pollMap.set(`${item.remoteJid}/${item.serverId}`, item);
        }

        if (fs.existsSync(POLLS_FILE)) {
            const data = JSON.parse(fs.readFileSync(POLLS_FILE, 'utf8'));
            for (const item of data) {
                if (item && item.id) {
                    pollMap.set(item.id, item);
                    if (item.serverId) {
                        pollMap.set(String(item.serverId), item);
                    }
                    if (item.remoteJid && item.serverId) {
                        pollMap.set(`${item.remoteJid}/${item.serverId}`, item);
                    }
                }
            }
            console.log(`[PollStore] Loaded ${pollMap.size} cached polls from disk.`);
        }
    } catch (err) {
        console.error('[PollStore] Failed to load polls:', err.message);
    }
}

// Save polls to disk (debounced)
let saveTimeout = null;
function persistPolls() {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
        try {
            const items = Array.from(new Set(pollMap.values())).slice(-500); // keep last 500 polls
            fs.writeFileSync(POLLS_FILE, JSON.stringify(items, null, 2));
        } catch (err) {
            console.error('[PollStore] Failed to persist polls:', err.message);
        }
    }, 1500);
}

// Universal helper to extract poll question & options from any WhatsApp message or newsletter poll snapshot
function extractPollFromMessageObject(m, depth = 0) {
    if (!m || typeof m !== 'object' || depth > 5) return null;

    // 1. Check direct PollCreationMessage variants (options: [{ optionName }])
    const directCandidates = [
        m.pollCreationMessage,
        m.pollCreationMessageV2,
        m.pollCreationMessageV3,
        m.pollCreationMessageV5,
        m.pollCreationMessageV4?.message?.pollCreationMessage,
        m.pollCreationMessageV4?.message?.pollCreationMessageV2,
        m.pollCreationMessageV4?.message?.pollCreationMessageV3,
        m.pollCreationMessageV4?.message?.pollCreationMessageV5,
        m.pollCreationOptionImageMessage?.message?.pollCreationMessage,
        m.pollCreationOptionImageMessage?.message?.pollCreationMessageV2,
        m.pollCreationOptionImageMessage?.message?.pollCreationMessageV3,
        m.pollCreationOptionImageMessage?.message?.pollCreationMessageV5
    ];

    for (const c of directCandidates) {
        if (c && Array.isArray(c.options) && c.options.length > 0) {
            const options = c.options.map(opt => typeof opt === 'string' ? opt : (opt?.optionName || '')).filter(Boolean);
            if (options.length > 0) {
                return {
                    name: c.name || 'Poll',
                    options,
                    selectableOptionsCount: c.selectableOptionsCount || 1
                };
            }
        }
    }

    // 2. Check Newsletter / Channel PollResultSnapshotMessage variants (pollVotes: [{ optionName, optionVoteCount }])
    const snapshotCandidates = [
        m.pollResultSnapshotMessage,
        m.pollResultSnapshotMessageV3,
        m.pollCreationMessageV4?.message?.pollResultSnapshotMessage,
        m.pollCreationMessageV4?.message?.pollResultSnapshotMessageV3
    ];

    for (const s of snapshotCandidates) {
        if (s && Array.isArray(s.pollVotes) && s.pollVotes.length > 0) {
            const options = s.pollVotes.map(v => typeof v === 'string' ? v : (v?.optionName || '')).filter(Boolean);
            if (options.length > 0) {
                return {
                    name: s.name || 'Channel Poll',
                    options,
                    selectableOptionsCount: 1
                };
            }
        }
    }

    // 3. Check if m itself has options or pollVotes
    if (Array.isArray(m.options) && m.options.length > 0) {
        const options = m.options.map(opt => typeof opt === 'string' ? opt : (opt?.optionName || '')).filter(Boolean);
        if (options.length > 0) {
            return { name: m.name || 'Poll', options, selectableOptionsCount: m.selectableOptionsCount || 1 };
        }
    }
    if (Array.isArray(m.pollVotes) && m.pollVotes.length > 0) {
        const options = m.pollVotes.map(v => typeof v === 'string' ? v : (v?.optionName || '')).filter(Boolean);
        if (options.length > 0) {
            return { name: m.name || 'Channel Poll', options, selectableOptionsCount: 1 };
        }
    }

    // 4. Unwrap FutureProof / Ephemeral / ViewOnce / Edited wrappers recursively
    const wrappers = [
        m.ephemeralMessage?.message,
        m.viewOnceMessage?.message,
        m.viewOnceMessageV2?.message,
        m.viewOnceMessageV2Extension?.message,
        m.documentWithCaptionMessage?.message,
        m.editedMessage?.message,
        m.associatedChildMessage?.message,
        m.pollCreationMessageV4?.message,
        m.pollCreationOptionImageMessage?.message,
        m.groupStatusMessage?.message,
        m.groupStatusMessageV2?.message,
        m.botForwardedMessage?.message,
        m.message
    ];
    for (const w of wrappers) {
        if (w && typeof w === 'object' && w !== m) {
            const found = extractPollFromMessageObject(w, depth + 1);
            if (found) return found;
        }
    }

    return null;
}

// Recursively extract WhatsApp poll encryption secret across all protobuf wrappers
function extractMessageSecretDeep(m, depth = 0) {
    if (!m || typeof m !== 'object' || depth > 6) return null;

    const directCandidates = [
        m.messageContextInfo?.messageSecret,
        m.pollCreationMessage?.messageContextInfo?.messageSecret,
        m.pollCreationMessageV2?.messageContextInfo?.messageSecret,
        m.pollCreationMessageV3?.messageContextInfo?.messageSecret,
        m.pollCreationMessageV4?.messageContextInfo?.messageSecret,
        m.pollCreationMessageV5?.messageContextInfo?.messageSecret,
        m.pollResultSnapshotMessage?.messageContextInfo?.messageSecret,
        m.pollResultSnapshotMessageV3?.messageContextInfo?.messageSecret,
        m.pollCreationOptionImageMessage?.messageContextInfo?.messageSecret
    ];
    for (const cand of directCandidates) {
        if (cand && (Buffer.isBuffer(cand) || cand instanceof Uint8Array || Array.isArray(cand) || typeof cand === 'string')) {
            try {
                const buf = Buffer.isBuffer(cand)
                    ? cand
                    : (typeof cand === 'string' ? Buffer.from(cand, 'base64') : Buffer.from(cand));
                if (buf.length >= 16) return buf;
            } catch {}
        }
    }

    const wrappers = [
        m.ephemeralMessage?.message,
        m.viewOnceMessage?.message,
        m.viewOnceMessageV2?.message,
        m.viewOnceMessageV2Extension?.message,
        m.documentWithCaptionMessage?.message,
        m.editedMessage?.message,
        m.associatedChildMessage?.message,
        m.pollCreationMessageV4?.message,
        m.pollCreationOptionImageMessage?.message,
        m.quotedMessage,
        m.message
    ];
    for (const w of wrappers) {
        if (w && typeof w === 'object' && w !== m) {
            const found = extractMessageSecretDeep(w, depth + 1);
            if (found) return found;
        }
    }
    return null;
}

// Save poll message from incoming upsert, history sync, or channel fetch
function savePollMessage(msg) {
    if (!msg || !msg.message || !msg.key) return null;

    const extracted = extractPollFromMessageObject(msg.message);
    if (!extracted || !extracted.options || !extracted.options.length) return null;

    const rawSecret = extractMessageSecretDeep(msg.message);
    let secretBase64 = rawSecret ? rawSecret.toString('base64') : null;

    const options = extracted.options;
    const isNewsletter = String(msg.key.remoteJid || '').endsWith('@newsletter');
    const serverId = msg.key.server_id
        || msg.server_id
        || msg.messageServerId
        || msg.newsletterServerId
        || (isNewsletter && /^\d+$/.test(String(msg.key.id || '')) ? String(msg.key.id) : null);
    const msgId = msg.key.id || (serverId ? String(serverId) : null);

    if (!msgId) return null;

    const existing = pollMap.get(msgId) || (serverId && msg.key.remoteJid ? pollMap.get(`${msg.key.remoteJid}/${serverId}`) : null);
    if (!secretBase64 && existing?.secretBase64) {
        secretBase64 = existing.secretBase64;
    }

    const record = {
        id: msgId,
        serverId: serverId ? String(serverId) : null,
        remoteJid: msg.key.remoteJid,
        participant: msg.key.participant || msg.participant || msg.key.remoteJid,
        fromMe: Boolean(msg.key.fromMe),
        name: extracted.name || 'Poll',
        options,
        selectableOptionsCount: extracted.selectableOptionsCount || 1,
        secretBase64,
        timestamp: existing?.timestamp || Date.now()
    };

    storeRecordInMemory(record);
    persistPolls();
    upsertPollToMongo(record);
    return record;
}

// Manual register or cache a poll (preserves secretBase64 if supplied)
function registerPoll(id, data) {
    if (!id || !data) return;
    let secretBase64 = data.secretBase64 || null;
    if (!secretBase64 && data.secret) {
        secretBase64 = Buffer.isBuffer(data.secret)
            ? data.secret.toString('base64')
            : Buffer.from(data.secret).toString('base64');
    }
    const existing = getPoll(id, data.remoteJid || null);
    if (!secretBase64 && existing?.secretBase64) {
        secretBase64 = existing.secretBase64;
    }

    const record = {
        id: String(id),
        serverId: data.serverId ? String(data.serverId) : (data.remoteJid?.endsWith('@newsletter') || /^\d+$/.test(String(id)) ? String(id) : existing?.serverId || null),
        remoteJid: data.remoteJid || existing?.remoteJid || null,
        participant: data.participant || existing?.participant || null,
        name: data.name || existing?.name || 'Poll',
        options: (Array.isArray(data.options) && data.options.length > 0) ? data.options : (existing?.options || []),
        selectableOptionsCount: data.selectableOptionsCount || existing?.selectableOptionsCount || 1,
        secretBase64,
        timestamp: Date.now()
    };
    storeRecordInMemory(record);
    persistPolls();
    upsertPollToMongo(record);
    return record;
}

// Retrieve poll synchronously from memory/disk cache
function getPoll(pollId, jid = null) {
    if (!pollId) return null;
    let record = null;
    if (jid) {
        record = pollMap.get(`${jid}/${pollId}`);
    }
    if (!record) {
        const fallback = pollMap.get(String(pollId));
        if (fallback && (!jid || !fallback.remoteJid || fallback.remoteJid === jid)) {
            record = fallback;
        }
    }
    if (!record) return null;

    return {
        ...record,
        secret: record.secretBase64 ? Buffer.from(record.secretBase64, 'base64') : null
    };
}

// Retrieve poll checking local memory first, then MongoDB cloud storage (for restarts & paired bots)
async function getPollAsync(pollId, jid = null) {
    const mem = getPoll(pollId, jid);
    const needsSecretCheck = Boolean(jid && !String(jid).endsWith('@newsletter') && !mem?.secret);
    if (mem && !needsSecretCheck && Array.isArray(mem.options) && mem.options.length > 0) {
        return mem;
    }

    const db = getMongoDbSafe();
    if (!db || !pollId) return mem;

    try {
        const sid = String(pollId);
        const query = jid
            ? {
                $or: [
                    { _id: `${jid}/${sid}` },
                    { remoteJid: jid, serverId: sid },
                    { remoteJid: jid, id: sid },
                    { id: sid }
                ]
            }
            : { $or: [{ _id: sid }, { serverId: sid }, { id: sid }] };

        const doc = await Promise.race([
            db.collection(POLL_COLLECTION).findOne(query),
            new Promise((r) => setTimeout(() => r(null), 3500))
        ]).catch(() => null);

        if (doc && (doc.id || doc.serverId)) {
            storeRecordInMemory(doc);
            return {
                ...doc,
                secret: doc.secretBase64 ? Buffer.from(doc.secretBase64, 'base64') : null
            };
        }
    } catch (_) {}

    return mem;
}

// Shared deep channel poll scanner across sockets (parallel batches + surgical cursor + auto-follow fallback)
async function fetchAndCacheChannelPoll(sockets = [], hub = null, jid = null, serverId = null, withTimeoutFn = null) {
    if (!jid || !/^\d+@newsletter$/.test(jid) || !serverId || !hub || typeof hub.fetchRecent !== 'function') {
        return null;
    }
    const targetId = String(serverId);
    const numId = Number(targetId);
    const runTimed = typeof withTimeoutFn === 'function'
        ? (p, ms) => withTimeoutFn(p, ms)
        : (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

    const recordEntries = (entries) => {
        if (!Array.isArray(entries)) return null;
        let hit = null;
        for (const entry of entries) {
            if (!entry?.message) continue;
            const extracted = extractPollFromMessageObject(entry.message);
            if (extracted?.options?.length) {
                const eid = String(entry.serverId || targetId);
                registerPoll(eid, {
                    remoteJid: jid,
                    serverId: eid,
                    name: extracted.name || 'Channel Poll',
                    options: extracted.options,
                    selectableOptionsCount: extracted.selectableOptionsCount || 1
                });
                if (eid === targetId) {
                    hit = { name: extracted.name || 'Channel Poll', options: extracted.options };
                }
            }
        }
        if (!hit) {
            const postFetch = getPoll(targetId, jid);
            if (postFetch?.options?.length) {
                return { name: postFetch.name || 'Channel Poll', options: postFetch.options };
            }
        }
        return hit;
    };

    const fetchWithAttempt = async (s, att) => {
        if (att.since && typeof s.newsletterFetchMessages === 'function') {
            const node = await runTimed(s.newsletterFetchMessages(jid, att.count, att.since, undefined), 3500).catch(() => null);
            return (node && typeof hub.parseFetched === 'function') ? hub.parseFetched(node) : [];
        }
        return await runTimed(hub.fetchRecent(s, jid, att.count, att.after), 3500).catch(() => []);
    };

    const scanSingleSocket = async (s) => {
        const attempts = [];
        if (Number.isFinite(numId) && numId > 0) {
            attempts.push({ count: 15, after: numId + 3 });
            attempts.push({ count: 25, after: Math.max(0, numId - 2) });
        }
        attempts.push({ count: 80, after: 0 });
        const eightDaysAgoSec = Math.floor((Date.now() - 8 * 86400 * 1000) / 1000);
        attempts.push({ count: 80, since: eightDaysAgoSec });

        let sawAny = false;
        let lowestSeen = null;

        for (const att of attempts) {
            const recent = await fetchWithAttempt(s, att);
            if (Array.isArray(recent) && recent.length > 0) {
                sawAny = true;
                const hit = recordEntries(recent);
                if (hit) return hit;
                for (const e of recent) {
                    const sid = Number(e?.serverId);
                    if (Number.isFinite(sid) && (lowestSeen === null || sid < lowestSeen)) lowestSeen = sid;
                }
            }
        }

        // If channel isn't followed/subscribed yet on this session, silently follow + subscribe and retry surgically
        if (!sawAny) {
            if (typeof s.newsletterFollow === 'function') {
                await runTimed(s.newsletterFollow(jid), 2500).catch(() => {});
            }
            if (typeof s.subscribeNewsletterUpdates === 'function') {
                await runTimed(s.subscribeNewsletterUpdates(jid), 2000).catch(() => {});
            }
            const afterWarm = Number.isFinite(numId) ? (numId + 3) : 0;
            const retryRecent = await fetchWithAttempt(s, { count: 25, after: afterWarm });
            const warmHit = recordEntries(retryRecent);
            if (warmHit) return warmHit;
            const retryLatest = await fetchWithAttempt(s, { count: 60, after: 0 });
            const latestHit = recordEntries(retryLatest);
            if (latestHit) return latestHit;
        }

        // Backwards cursor walk (up to 3 extra pages = ~300 older posts) for high-volume channels
        const seenCursors = new Set();
        let page = 0;
        while (lowestSeen !== null && Number.isFinite(numId) && lowestSeen > numId && page < 3) {
            page++;
            const cursor = String(lowestSeen);
            if (seenCursors.has(cursor)) break;
            seenCursors.add(cursor);
            const older = await fetchWithAttempt(s, { count: 100, after: lowestSeen });
            if (!Array.isArray(older) || !older.length) break;
            const hit = recordEntries(older);
            if (hit) return hit;
            let nextLowest = lowestSeen;
            for (const e of older) {
                const sid = Number(e?.serverId);
                if (Number.isFinite(sid) && sid < nextLowest) nextLowest = sid;
            }
            if (nextLowest >= lowestSeen) break;
            lowestSeen = nextLowest;
        }
        return null;
    };

    const candidateSocks = Array.isArray(sockets) ? sockets.filter(Boolean).slice(0, 9) : [];
    for (let i = 0; i < candidateSocks.length; i += 3) {
        const batch = candidateSocks.slice(i, i + 3);
        const results = await Promise.all(batch.map((s) => scanSingleSocket(s).catch(() => null)));
        const found = results.find((r) => r?.options?.length);
        if (found) return found;
    }
    return null;
}

loadPolls();

module.exports = {
    extractPollFromMessageObject,
    extractMessageSecretDeep,
    savePollMessage,
    registerPoll,
    getPoll,
    getPollAsync,
    hydratePollsFromMongo,
    fetchAndCacheChannelPoll,
    pollMap
};
