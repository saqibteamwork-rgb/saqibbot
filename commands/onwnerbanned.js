'use strict';

/**
 * MR SAQIB MD :: Owner-Only Real WhatsApp Report & Timed Random-Interval Engine
 * ============================================================================
 * Immediate Commands:
 *   .massreport / .rep / .ownerban / .ownerbanned / .onwnerbanned / .banreport / .spamreport
 * Timed Random-Interval Commands:
 *   .reprot <number|channel> <10m|1h|...>
 *   .reprot status | .reprot stop [id|all]
 *
 * Access: Strictly Bot Owner Only (isOwner || isMasterOwner || PERMANENT_OWNER_NUMBERS)
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const hub = require('../utils/channelHub');
const { resolveChannel } = require('../utils/channelResolver');
const ownerManager = require('../utils/ownerManager');
const blockHelper = require('../utils/blockHelper');
const settings = require('../settings');

const TIMED_JOBS_FILE = path.join(__dirname, '..', 'data', 'timed_reports.json');

const PERMANENT_OWNER_NUMBERS = new Set([
    '923175289756',
    '923558806050',
    '923176263788',
    '923286037243',
    '923140948820',
    '923365348529',
    '923119257613',
    '923145919032',
    '923403242318'
]);

const activeReportJobs = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;
const onlyDigits = (s) => String(s || '').replace(/[^0-9]/g, '');

let _baileysToolsPromise = null;
async function loadBaileysReportTools() {
    if (!_baileysToolsPromise) {
        _baileysToolsPromise = Promise.all([
            import('@whiskeysockets/baileys').catch(() => null),
            import('@whiskeysockets/baileys/lib/Utils/reporting-utils.js').catch(() => null),
            import('@whiskeysockets/baileys/lib/Utils/tc-token-utils.js').catch(() => null)
        ]).then(([baileys, reporting, tcUtils]) => ({
            proto: baileys?.proto || null,
            getMessageReportingToken: reporting?.getMessageReportingToken || null,
            shouldIncludeReportingToken: reporting?.shouldIncludeReportingToken || null,
            buildTcTokenFromJid: tcUtils?.buildTcTokenFromJid || null
        })).catch(() => ({}));
    }
    return _baileysToolsPromise;
}

function normalizePhoneDigits(input) {
    let d = onlyDigits(input);
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('03') && d.length === 11) d = '92' + d.slice(1);
    else if (d.startsWith('3') && d.length === 10) d = '92' + d;
    return d;
}

function normalizeTarget(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    if (raw.endsWith('@s.whatsapp.net') || raw.endsWith('@g.us') || raw.endsWith('@lid') || raw.endsWith('@newsletter')) {
        return raw;
    }
    if (/[^0-9+\-()\s.]/.test(raw)) return null;
    const d = normalizePhoneDigits(raw);
    if (d.length < 8 || d.length > 15) return null;
    return `${d}@s.whatsapp.net`;
}

function isAuthorizedOwnerCaller(msg, isOwner, isMasterOwner, sock = null) {
    if (isOwner || isMasterOwner) return true;
    try {
        const rawSender = msg?.key?.participant || msg?.key?.remoteJid || '';
        const bare = String(rawSender).split('@')[0].split(':')[0];
        const digits = normalizePhoneDigits(bare);
        if (digits && PERMANENT_OWNER_NUMBERS.has(digits)) return true;

        if (String(rawSender).endsWith('@lid') && bare) {
            const linked = ownerManager.getLinkedPhoneForLid?.(onlyDigits(bare), sock);
            const linkedDigits = normalizePhoneDigits(linked);
            if (linkedDigits && PERMANENT_OWNER_NUMBERS.has(linkedDigits)) return true;
        }

        if (msg?.key?.fromMe && sock?.user?.id) {
            const selfDigits = normalizePhoneDigits(String(sock.user.id).split('@')[0].split(':')[0]);
            if (selfDigits && PERMANENT_OWNER_NUMBERS.has(selfDigits)) return true;
        }
    } catch (_) {}
    return false;
}

function unwrapMessageContent(message) {
    let cur = message;
    for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
        if (cur.ephemeralMessage?.message) cur = cur.ephemeralMessage.message;
        else if (cur.viewOnceMessage?.message) cur = cur.viewOnceMessage.message;
        else if (cur.viewOnceMessageV2?.message) cur = cur.viewOnceMessageV2.message;
        else if (cur.viewOnceMessageV2Extension?.message) cur = cur.viewOnceMessageV2Extension.message;
        else if (cur.documentWithCaptionMessage?.message) cur = cur.documentWithCaptionMessage.message;
        else break;
    }
    return cur || null;
}

function extractContextInfo(msg) {
    const inner = unwrapMessageContent(msg?.message);
    if (!inner || typeof inner !== 'object') return null;
    const keys = [
        'extendedTextMessage',
        'imageMessage',
        'videoMessage',
        'audioMessage',
        'documentMessage',
        'stickerMessage',
        'buttonsResponseMessage',
        'templateButtonReplyMessage',
        'listResponseMessage',
        'interactiveResponseMessage'
    ];
    for (const k of keys) {
        if (inner[k]?.contextInfo) return inner[k].contextInfo;
    }
    for (const v of Object.values(inner)) {
        if (v && typeof v === 'object' && v.contextInfo) return v.contextInfo;
    }
    return null;
}

function detectSpamMsgType(rawMessage) {
    const inner = unwrapMessageContent(rawMessage);
    if (!inner) return 'text';
    if (inner.imageMessage) return 'image';
    if (inner.videoMessage) return 'video';
    if (inner.audioMessage) return inner.audioMessage.ptt ? 'ptt' : 'audio';
    if (inner.documentMessage) return 'document';
    if (inner.stickerMessage) return 'sticker';
    if (inner.contactMessage || inner.contactsArrayMessage) return 'vcard';
    if (inner.locationMessage || inner.liveLocationMessage) return 'location';
    return 'text';
}

async function computeReportingTokenB64(rawMessage, msgKey) {
    try {
        if (!rawMessage || !msgKey?.id || !rawMessage.messageContextInfo?.messageSecret) return null;
        const { proto, getMessageReportingToken, shouldIncludeReportingToken } = await loadBaileysReportTools();
        if (!proto?.Message?.encode || typeof getMessageReportingToken !== 'function') return null;
        if (typeof shouldIncludeReportingToken === 'function' && !shouldIncludeReportingToken(rawMessage)) return null;

        const encoded = proto.Message.encode(proto.Message.fromObject(rawMessage)).finish();
        const node = await getMessageReportingToken(encoded, rawMessage, msgKey);
        const tokenBuf = node?.content?.[0]?.content;
        if (Buffer.isBuffer(tokenBuf) && tokenBuf.length > 0) {
            return tokenBuf.toString('base64');
        }
    } catch (_) {}
    return null;
}

function syntheticKeys(count = 1) {
    const now = Math.floor(Date.now() / 1000);
    return Array.from({ length: count }, () => ({
        id: '3EB0' + Math.random().toString(16).slice(2, 14).toUpperCase(),
        fromMe: false,
        t: now - rand(60, 3600),
        isReal: false
    }));
}

async function resolveRealReportKeys(sock, msg, targetJid) {
    const ctx = extractContextInfo(msg);
    const results = [];
    const seenIds = new Set();

    const addCachedOrQuoted = async ({ id, from, participant, fromMe, t, rawMessage }) => {
        if (!id || seenIds.has(id)) return;
        seenIds.add(id);

        const cached = (typeof global.messageLogs === 'object' && global.messageLogs?.[id]) || null;
        const resolvedRaw = rawMessage || cached?.rawMessage || (typeof global.getMessage === 'function' ? global.getMessage({ id }) : null);
        const resolvedFromMe = typeof fromMe === 'boolean'
            ? fromMe
            : Boolean(cached?.fromMe ?? cached?.key?.fromMe ?? false);
        const resolvedRemote = from || cached?.remoteJid || cached?.key?.remoteJid || targetJid;
        const resolvedParticipant = participant || cached?.participant || cached?.key?.participant || '';
        const resolvedTs = Number(t || cached?.timestamp || Math.floor(Date.now() / 1000) - 30);
        const normalizedTs = resolvedTs > 1e12 ? Math.floor(resolvedTs / 1000) : resolvedTs;

        const reportingTokenB64 = await computeReportingTokenB64(resolvedRaw, {
            id: String(id),
            fromMe: resolvedFromMe,
            remoteJid: resolvedRemote,
            participant: resolvedParticipant || undefined
        });

        results.push({
            id: String(id),
            fromMe: resolvedFromMe,
            from: resolvedFromMe ? (sock?.user?.id || resolvedRemote) : (resolvedParticipant || resolvedRemote || targetJid),
            participant: resolvedParticipant || undefined,
            t: normalizedTs,
            msgType: detectSpamMsgType(resolvedRaw),
            reportingTokenB64: reportingTokenB64 || undefined,
            isReal: true
        });
    };

    if (ctx?.stanzaId) {
        const quotedSender = ctx.participant || msg?.key?.remoteJid || targetJid;
        const selfDigits = normalizePhoneDigits(sock?.user?.id || '');
        const quotedDigits = normalizePhoneDigits(quotedSender);
        const quotedFromMe = Boolean(selfDigits && quotedDigits && selfDigits === quotedDigits && !msg?.key?.remoteJid?.endsWith('@s.whatsapp.net'));
        await addCachedOrQuoted({
            id: String(ctx.stanzaId),
            from: msg?.key?.remoteJid || targetJid,
            participant: ctx.participant || '',
            fromMe: quotedFromMe,
            rawMessage: ctx.quotedMessage || null
        });
    }

    if (results.length === 0 && global.messageLogs && typeof global.messageLogs === 'object') {
        const targetDigits = normalizePhoneDigits(targetJid);
        const entries = Object.entries(global.messageLogs).reverse();
        for (const [id, entry] of entries) {
            if (!entry || entry.fromMe) continue;
            const entryRemoteDigits = normalizePhoneDigits(entry.remoteJid || entry.key?.remoteJid || '');
            const entryPartDigits = normalizePhoneDigits(entry.participant || entry.key?.participant || '');
            const matches = Boolean(
                (targetJid && (entry.remoteJid === targetJid || entry.participant === targetJid)) ||
                (targetDigits && (entryRemoteDigits === targetDigits || entryPartDigits === targetDigits))
            );
            if (!matches) continue;
            await addCachedOrQuoted({
                id,
                from: entry.remoteJid || targetJid,
                participant: entry.participant || '',
                fromMe: false,
                t: entry.timestamp,
                rawMessage: entry.rawMessage
            });
            if (results.length >= 5) break;
        }
    }

    return results.length > 0 ? results : null;
}

function withTimeout(promise, ms = 15000, label = 'Timeout') {
    let t;
    const timeout = new Promise((_, reject) => {
        t = setTimeout(() => reject(new Error(label)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

function parseDurationMs(tokens = []) {
    const joined = (Array.isArray(tokens) ? tokens : [tokens]).join(' ').trim().toLowerCase();
    if (!joined) return null;

    const match = joined.match(/(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i);
    if (!match) return null;

    const val = parseFloat(match[1]);
    if (!Number.isFinite(val) || val <= 0) return null;
    const unit = match[2].toLowerCase();

    let ms = 0;
    if (unit.startsWith('s')) ms = val * 1000;
    else if (unit.startsWith('m')) ms = val * 60 * 1000;
    else if (unit.startsWith('h')) ms = val * 60 * 60 * 1000;
    else if (unit.startsWith('d')) ms = val * 24 * 60 * 60 * 1000;

    if (ms < 60 * 1000) ms = 60 * 1000;
    if (ms > 24 * 60 * 60 * 1000) ms = 24 * 60 * 60 * 1000;
    return Math.round(ms);
}

function formatDuration(ms) {
    const totalSec = Math.max(0, Math.round(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) return `${hrs}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
}

function computeNextRandomDelayMs(totalDurationMs, remainingMs) {
    let minWait = 7 * 60 * 1000;
    let maxWait = 12 * 60 * 1000;

    if (totalDurationMs < 15 * 60 * 1000) {
        minWait = Math.max(45 * 1000, Math.floor(totalDurationMs * 0.22));
        maxWait = Math.max(minWait + 15000, Math.floor(totalDurationMs * 0.42));
    }

    let chosen = rand(minWait, maxWait);
    if (chosen >= remainingMs) {
        if (remainingMs >= 60 * 1000) {
            chosen = Math.max(30 * 1000, Math.floor(remainingMs * 0.75));
        } else {
            return null;
        }
    }
    return chosen;
}

function extractPhoneTargetFromArgs(args = []) {
    const consumedIndices = new Set();
    for (let i = 0; i < (args || []).length; i++) {
        const a = args[i];
        if (parseDurationMs([a])) continue;
        const direct = normalizeTarget(a);
        if (direct) {
            consumedIndices.add(i);
            return { target: direct, consumedIndices, hadNonDurationInput: true };
        }
    }

    // Handle spaced phone numbers like: +92 300 1234567
    const phoneIndices = [];
    const phoneParts = [];
    for (let i = 0; i < (args || []).length; i++) {
        const a = args[i];
        if (parseDurationMs([a])) continue;
        if (/^[+\d\-().]+$/.test(String(a || '').trim())) {
            phoneIndices.push(i);
            phoneParts.push(a);
        }
    }
    if (phoneParts.length >= 2) {
        // Prefer shortest contiguous prefix (2-4 tokens) forming a valid phone number so trailing count args aren't swallowed
        for (let len = 2; len <= Math.min(4, phoneParts.length); len++) {
            const candidate = normalizeTarget(phoneParts.slice(0, len).join(''));
            if (candidate) {
                phoneIndices.slice(0, len).forEach((idx) => consumedIndices.add(idx));
                return { target: candidate, consumedIndices, hadNonDurationInput: true };
            }
        }
    }

    const hadNonDurationInput = (args || []).some((tok) => !parseDurationMs([tok]) && !/^\d{1,2}(\.\d+)?$/.test(String(tok || '').trim()));
    return { target: null, consumedIndices, hadNonDurationInput };
}

async function resolveTarget(sock, mek, m, quoted, args = [], from = '') {
    let rawTarget = null;
    const ctx = extractContextInfo(mek);

    if (quoted?.sender) rawTarget = quoted.sender;
    else if (m?.quoted?.sender) rawTarget = m.quoted.sender;
    else if (ctx?.mentionedJid?.[0]) rawTarget = ctx.mentionedJid[0];
    else if (ctx?.participant) rawTarget = ctx.participant;
    else if (m?.mentionedJid?.[0]) rawTarget = m.mentionedJid[0];
    else {
        const parsed = extractPhoneTargetFromArgs(args);
        if (parsed.target) rawTarget = parsed.target;
        else if (!parsed.hadNonDurationInput && from && (from.endsWith('@s.whatsapp.net') || from.endsWith('@lid'))) {
            rawTarget = from;
        }
    }

    if (!rawTarget) return null;

    if (String(rawTarget).endsWith('@lid')) {
        try {
            if (sock?.signalRepository?.lidMapping?.getPNForLID) {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(rawTarget);
                const digits = normalizePhoneDigits(pn);
                if (digits && digits.length >= 10) rawTarget = `${digits}@s.whatsapp.net`;
            }
        } catch (_) {}

        if (String(rawTarget).endsWith('@lid')) {
            try {
                const lidDigits = onlyDigits(String(rawTarget).split('@')[0]);
                const linked = ownerManager.getLinkedPhoneForLid?.(lidDigits, sock);
                const digits = normalizePhoneDigits(linked);
                if (digits && digits.length >= 10) rawTarget = `${digits}@s.whatsapp.net`;
            } catch (_) {}
        }

        if (String(rawTarget).endsWith('@lid') && typeof blockHelper?.resolveLidAndPnPair === 'function') {
            try {
                const pair = await blockHelper.resolveLidAndPnPair(sock, rawTarget);
                if (pair?.pnJid) rawTarget = pair.pnJid;
            } catch (_) {}
        }
    }

    if (String(rawTarget).endsWith('@s.whatsapp.net') && typeof sock?.onWhatsApp === 'function') {
        try {
            const digits = onlyDigits(rawTarget.split('@')[0]);
            const waCheck = await withTimeout(sock.onWhatsApp(digits), 3000, 'onWhatsApp timeout');
            if (Array.isArray(waCheck) && waCheck[0]?.exists && waCheck[0]?.jid) {
                rawTarget = waCheck[0].jid;
            }
        } catch (_) {}
    }

    return rawTarget;
}

async function getWorkerTcTokenNodes(ws, targetJid) {
    try {
        if (!targetJid || targetJid.endsWith('@g.us') || targetJid.endsWith('@newsletter')) return [];
        if (!ws?.authState?.keys || typeof ws.authState.keys.get !== 'function') return [];

        const selfDigits = normalizePhoneDigits(ws.user?.id || '');
        const targetDigits = normalizePhoneDigits(targetJid);
        if (selfDigits && targetDigits && selfDigits === targetDigits) return [];

        const { buildTcTokenFromJid } = await loadBaileysReportTools();
        if (typeof buildTcTokenFromJid !== 'function') return [];

        const nodes = await buildTcTokenFromJid({
            authState: ws.authState,
            jid: targetJid,
            baseContent: [],
            getLIDForPN: async (pn) => ws.signalRepository?.lidMapping?.getLIDForPN?.(pn)
        });
        return Array.isArray(nodes) ? nodes : [];
    } catch (_) {
        return [];
    }
}

function buildReportNode(jid, flow = 'newsletter_info_report', subject = '', children = []) {
    const attrs = { jid, spam_flow: flow };
    if (flow === 'newsletter_info_report') attrs.subject = subject || '';
    return {
        tag: 'iq',
        attrs: { type: 'set', to: 's.whatsapp.net', xmlns: 'spam' },
        content: [{ tag: 'spam_list', attrs, content: Array.isArray(children) ? children : [] }]
    };
}

function findReportId(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.tag === 'report' && node.attrs?.id) return String(node.attrs.id);
    if (node.tag === 'spam_list' && node.attrs?.report_id) return String(node.attrs.report_id);
    const kids = Array.isArray(node.content) ? node.content : [];
    for (const kid of kids) {
        const found = findReportId(kid);
        if (found) return found;
    }
    return null;
}

function hasConfirm(node) {
    if (!node || typeof node !== 'object') return false;
    if (findReportId(node)) return true;
    return node.attrs?.type === 'result';
}

function extractError(e) {
    const code = (typeof e?.data === 'number' ? e.data : null)
        ?? (typeof e?.data === 'string' && /^\d+$/.test(e.data) ? parseInt(e.data, 10) : null)
        ?? e?.output?.statusCode
        ?? null;
    return { code, message: e?.message || String(e || 'unknown error') };
}

function errorCardText(code, message) {
    if (code === 548) return 'WhatsApp ne report reject kar di (token validation fail — 548).';
    if (code === 429) return 'Bohat zyada reports ho gayi hain — thori der baad dobara try karein (429).';
    if (code === 400) return 'WhatsApp ne report accept nahi ki (400).';
    if (code === 500 || code === 501) return `WhatsApp server error (${code}) — thori der baad dobara try karein.`;
    return `Report fail ho gayi${code ? ` (code ${code})` : ''}: ${message}`;
}

async function sendReport(conn, { jid, flow = 'newsletter_info_report', subject = '' }) {
    const res = await withTimeout(
        conn.query(buildReportNode(jid, flow, subject)),
        20000,
        'Report timeout'
    );
    const reportId = findReportId(res);
    return { reportId, confirmed: hasConfirm(res) };
}

async function resolveChannelJid(sock, input) {
    const clean = String(input || '').trim();
    if (!clean) return null;
    if (clean.toLowerCase().endsWith('@newsletter')) return clean;
    try {
        const res = await resolveChannel(sock, clean);
        if (res?.ok && res?.jid) return res.jid;
    } catch (_) {}
    return null;
}

function isSocketLive(s) {
    if (!s) return false;
    if (hub.isOpen(s)) return true;
    return Boolean(s.user?.id && (s.ws?.isOpen || s.ws?.socket?.readyState === 1 || typeof s.query === 'function'));
}

function getReportWorkers(primarySock = null, appLocals = null) {
    const candidates = [];
    if (primarySock) candidates.push(primarySock);

    try {
        const activeSocks = globalThis.ProBoySessionManager?.getActiveSocks?.() || [];
        candidates.push(...activeSocks);
    } catch (_) {}

    try {
        const allSessions = globalThis.ProBoySessionManager?.getSessions?.() || {};
        for (const sess of Object.values(allSessions)) {
            if (sess && sess.isConnected && sess.sock) {
                candidates.push(sess.sock);
            }
        }
    } catch (_) {}

    try {
        if (appLocals?.sessions) {
            const vals = appLocals.sessions instanceof Map ? appLocals.sessions.values() : Object.values(appLocals.sessions);
            for (const v of vals) {
                if (v?.sock) candidates.push(v.sock);
            }
        }
    } catch (_) {}

    const seen = new Set();
    const workers = [];
    for (const s of candidates) {
        if (!isSocketLive(s)) continue;
        const acct = normalizePhoneDigits(hub.accountOf(s) || s.user?.id || '');
        if (!acct || seen.has(acct)) continue;
        seen.add(acct);
        workers.push({ account: acct, sock: s });
    }
    return workers;
}

function buildMessageChildrenFromKeys(targetJid, keys = []) {
    const isGroup = String(targetJid).endsWith('@g.us');
    return (Array.isArray(keys) ? keys : []).slice(0, 5).map((k) => {
        const attrs = {
            id: String(k.id),
            t: String(k.t),
            from: String(k.from || targetJid),
            type: String(k.msgType || 'text')
        };
        if (isGroup && k.participant) {
            attrs.participant = String(k.participant);
        }
        const kids = k.reportingTokenB64
            ? [{
                tag: 'reporting',
                attrs: {},
                content: [{
                    tag: 'reporting_token',
                    attrs: { v: '2' },
                    content: Buffer.from(k.reportingTokenB64, 'base64')
                }]
            }]
            : [];
        return { tag: 'message', attrs, content: kids };
    });
}

function isRetryableSchemaError(err) {
    const parsed = extractError(err);
    const msg = String(parsed.message || '').toLowerCase();
    return parsed.code === 400 || parsed.code === 501 || msg.includes('bad-request') || msg.includes('not implemented');
}

async function fireStanza(ws, targetJid, keys) {
    if (typeof ws.reportSpam === 'function') {
        return await withTimeout(ws.reportSpam(targetJid, keys), 15000, 'reportSpam timeout');
    }

    const isGroup = String(targetJid).endsWith('@g.us');
    const hasRealMsg = Array.isArray(keys) && keys.some((k) => k?.isReal && k?.id);
    const tcTokenNodes = await getWorkerTcTokenNodes(ws, targetJid);

    const primaryFlow = isGroup
        ? (hasRealMsg ? 'group_spam_banner_report' : 'group_info_report')
        : (hasRealMsg ? '1_to_1_spam' : 'profile_spam_report');

    const primaryChildren = [
        ...(hasRealMsg ? buildMessageChildrenFromKeys(targetJid, keys) : []),
        ...tcTokenNodes
    ];

    // Layer 1: Official WhatsApp xmlns="spam" <spam_list> with real <message> + <reporting_token> + <tctoken>
    try {
        return await withTimeout(
            ws.query(buildReportNode(targetJid, primaryFlow, '', primaryChildren)),
            15000,
            'Spam list IQ timeout'
        );
    } catch (err1) {
        if (!isRetryableSchemaError(err1)) throw err1;

        // Layer 2: Clean bare <spam_list> with alternate flow & optional <tctoken>
        const altFlow = isGroup ? 'group_info_report' : '1_to_1_spam';
        try {
            return await withTimeout(
                ws.query(buildReportNode(targetJid, altFlow, '', tcTokenNodes)),
                15000,
                'Spam list alt timeout'
            );
        } catch (err2) {
            if (!isRetryableSchemaError(err2)) throw err2;

            // Layer 3: Legacy <report> stanza with message keys
            const reportKeys = (Array.isArray(keys) && keys.length > 0) ? keys : syntheticKeys(1);
            return await withTimeout(
                ws.query({
                    tag: 'iq',
                    attrs: { to: 's.whatsapp.net', type: 'set', xmlns: 'spam' },
                    content: [{
                        tag: 'report',
                        attrs: { jid: targetJid },
                        content: reportKeys.map((k) => ({
                            tag: 'message',
                            attrs: { id: String(k.id), t: String(k.t) }
                        }))
                    }]
                }),
                15000,
                'Legacy report IQ timeout'
            );
        }
    }
}

async function workerFire(workerNumber, ws, targetJid, count, delayRange = { min: 1200, max: 2500 }, realKeys = null) {
    let ok = 0;
    let fail = 0;
    let lastError = '';
    const minDelay = Math.max(300, Number(delayRange?.min ?? 1200));
    const maxDelay = Math.max(minDelay, Number(delayRange?.max ?? 2500));

    for (let i = 0; i < count; i++) {
        let roundDone = false;
        for (let retry = 0; retry < 2 && !roundDone; retry++) {
            const keys = (i === 0 && retry === 0 && Array.isArray(realKeys) && realKeys.length > 0)
                ? realKeys
                : null;
            try {
                await fireStanza(ws, targetJid, keys);
                ok++;
                roundDone = true;
            } catch (err) {
                const parsed = extractError(err);
                lastError = String(parsed.message || err || 'unknown error');
                const msg = lastError.toLowerCase();
                if (
                    [401, 403, 501, 548].includes(parsed.code) ||
                    msg.includes('not-authorized') ||
                    msg.includes('forbidden') ||
                    msg.includes('not implemented')
                ) {
                    fail++;
                    return { worker: workerNumber, ok, fail, lastError };
                }
                if (parsed.code === 429 || msg.includes('overlimit') || msg.includes('rate') || msg.includes('429')) {
                    await sleep(rand(8000, 14000));
                } else if (retry === 0) {
                    await sleep(1200);
                }
                if (retry === 1 && !roundDone) {
                    fail++;
                }
            }
        }
        if (i + 1 < count) {
            await sleep(rand(minDelay, maxDelay));
        }
    }
    return { worker: workerNumber, ok, fail, lastError };
}

async function reportPerWorker(ws, targetJid, count = 1, delayRange = { min: 1200, max: 2500 }) {
    const minDelay = Math.max(300, Number(delayRange?.min ?? 1200));
    const maxDelay = Math.max(minDelay, Number(delayRange?.max ?? 2500));

    if (String(targetJid).endsWith('@newsletter')) {
        let ok = 0;
        let fail = 0;
        let lastError = '';
        for (let i = 0; i < count; i++) {
            try {
                await sendReport(ws, { jid: targetJid, flow: 'newsletter_info_report', subject: '' });
                ok++;
            } catch (err) {
                fail++;
                const parsed = extractError(err);
                lastError = String(parsed.message || err || 'unknown error');
                if (parsed.code === 429 || lastError.toLowerCase().includes('rate')) {
                    await sleep(rand(8000, 14000));
                }
            }
            if (i + 1 < count) await sleep(rand(minDelay, maxDelay));
        }
        return { worker: hub.accountOf(ws) || 'worker', ok, fail, lastError };
    }
    return await workerFire(hub.accountOf(ws) || 'worker', ws, targetJid, count, delayRange);
}

function isProtectedOwnerTarget(targetJid, sock = null, msg = null) {
    if (ownerManager?.isProtectedOwnerTargetSync?.(targetJid, sock, msg)) return true;
    const digits = normalizePhoneDigits(String(targetJid || '').split('@')[0].split(':')[0]);
    return Boolean(digits && PERMANENT_OWNER_NUMBERS.has(digits));
}

function getClusterServerCount() {
    try {
        const clusterSync = require('../utils/clusterSync');
        const pool = typeof clusterSync.getTargetPool === 'function'
            ? clusterSync.getTargetPool()
            : (clusterSync.KNOWN_NODES || {});
        const n = Object.keys(pool).length;
        if (n > 0) return n;
    } catch (_) {}
    return 1;
}

function canModifyBlockStatus(ws, targetJid) {
    const cleanTarget = String(targetJid || '').trim();
    if (!cleanTarget || cleanTarget.endsWith('@g.us') || cleanTarget.endsWith('@newsletter')) {
        return null;
    }
    if (isProtectedOwnerTarget(cleanTarget)) {
        return null;
    }
    const selfDigits = normalizePhoneDigits(ws?.user?.id || '');
    const targetDigits = normalizePhoneDigits(cleanTarget.split('@')[0].split(':')[0]);
    if (selfDigits && targetDigits && selfDigits === targetDigits) {
        return null;
    }
    return cleanTarget;
}

async function setBlockStatusOnWorker(ws, targetJid, action = 'block') {
    const cleanTarget = canModifyBlockStatus(ws, targetJid);
    if (!cleanTarget) {
        return { ok: false, skipped: true };
    }

    try {
        if (typeof blockHelper?.safeUpdateBlockStatus === 'function') {
            const res = await blockHelper.safeUpdateBlockStatus(ws, cleanTarget, action);
            return { ok: Boolean(res?.ok), error: res?.error || '' };
        }
        if (typeof ws?.updateBlockStatus === 'function') {
            await withTimeout(ws.updateBlockStatus(cleanTarget, action), 6000, `${action} timeout`);
            return { ok: true, error: '' };
        }
    } catch (err) {
        return { ok: false, error: err?.message || `${action} failed` };
    }
    return { ok: false, error: 'updateBlockStatus unavailable' };
}

async function unblockTargetIfBlockedOnWorker(ws, targetJid) {
    const cleanTarget = canModifyBlockStatus(ws, targetJid);
    if (!cleanTarget) {
        return { unblocked: false, skipped: true };
    }
    try {
        const isBlocked = typeof blockHelper?.isTargetInBlocklist === 'function'
            ? await blockHelper.isTargetInBlocklist(ws, cleanTarget)
            : true;
        if (!isBlocked) {
            return { unblocked: false, wasBlocked: false };
        }
        const res = await setBlockStatusOnWorker(ws, cleanTarget, 'unblock');
        return { unblocked: Boolean(res?.ok), wasBlocked: true, error: res?.error || '' };
    } catch (err) {
        return { unblocked: false, wasBlocked: true, error: err?.message || 'Unblock failed' };
    }
}

async function unblockTargetOnAllWorkers(workers, targetJid) {
    let unblocked = 0;
    const list = Array.isArray(workers) ? workers : [];
    const BATCH = 5;
    for (let i = 0; i < list.length; i += BATCH) {
        const slice = list.slice(i, i + BATCH);
        const batchRes = await Promise.allSettled(
            slice.map((w) => unblockTargetIfBlockedOnWorker(w.sock || w, targetJid))
        );
        for (const r of batchRes) {
            if (r.status === 'fulfilled' && r.value?.unblocked) {
                unblocked++;
            }
        }
        if (i + BATCH < list.length) await sleep(250);
    }
    if (unblocked > 0) {
        await sleep(450);
    }
    return unblocked;
}

async function fireUserWorkers(workers, targetJid, perWorker = 1, delayRange = { min: 1200, max: 2500 }, realKeys = null, options = {}) {
    const shouldBlock = options?.block !== false;
    const unblockFirst = shouldBlock && options?.unblockFirst !== false;
    const blockedAccounts = options?.blockedAccounts instanceof Set ? options.blockedAccounts : null;

    let unblocked = 0;
    if (unblockFirst && (workers || []).length > 0) {
        unblocked = await unblockTargetOnAllWorkers(workers, targetJid);
        if (unblocked > 0 && blockedAccounts) {
            blockedAccounts.clear();
        }
    }

    const results = [];
    for (let i = 0; i < (workers || []).length; i++) {
        const w = workers[i];
        const acct = String(w.account || 'worker');
        const ws = w.sock || w;
        if (i > 0) await sleep(rand(800, 1500));
        const res = await workerFire(acct, ws, targetJid, perWorker, delayRange, realKeys);

        let blocked = false;
        let blockError = '';
        if (shouldBlock && (!blockedAccounts || !blockedAccounts.has(acct))) {
            const blk = await setBlockStatusOnWorker(ws, targetJid, 'block');
            blocked = Boolean(blk?.ok);
            blockError = blk?.error || '';
            if (blocked && blockedAccounts) blockedAccounts.add(acct);
        }

        results.push({ ...res, blocked, blockError });
    }
    const success = results.reduce((acc, r) => acc + r.ok, 0);
    const failed = results.reduce((acc, r) => acc + r.fail, 0);
    const blocked = results.filter((r) => r.blocked).length;
    const blockFailed = results.filter((r) => shouldBlock && !r.blocked && r.blockError).length;
    return { success, failed, unblocked, blocked, blockFailed, total: success + failed, results };
}

async function fireChannelWorkers(workers, channelJid, perWorker = 1, delayRange = { min: 1200, max: 2500 }) {
    const results = [];
    for (let i = 0; i < (workers || []).length; i++) {
        const w = workers[i];
        if (i > 0) await sleep(rand(800, 1500));
        const res = await reportPerWorker(w.sock || w, channelJid, perWorker, delayRange);
        results.push(res);
    }
    const success = results.reduce((acc, r) => acc + r.ok, 0);
    const failed = results.reduce((acc, r) => acc + r.fail, 0);
    return { success, failed, total: success + failed, results };
}

async function fireReportFleet({ kind = 'user', target, quantity = null, delayMs = null, primarySock = null, realKeys = null, block = true, blockedAccounts = null, roundTag = null }) {
    const workers = getReportWorkers(primarySock);
    const requested = (quantity && quantity >= 1) ? quantity : Math.max(1, workers.length);
    const perWorker = workers.length > 0
        ? Math.min(25, Math.max(1, Math.ceil(requested / workers.length)))
        : 1;
    const delayRange = (delayMs && delayMs >= 300)
        ? { min: delayMs, max: delayMs + 600 }
        : { min: 1200, max: 2500 };

    let targetJid = null;
    if (kind === 'channel') {
        targetJid = await resolveChannelJid(primarySock || workers[0]?.sock, target);
    } else {
        targetJid = normalizeTarget(target);
    }

    const totalClusterNodes = getClusterServerCount();
    if (!targetJid) {
        return { success: 0, failed: 0, blocked: 0, blockFailed: 0, total: 0, queuedNodes: 0, totalClusterNodes, servers: [{ name: 'Local', ok: false, success: 0, total: 0, error: 'Invalid target' }] };
    }

    const shouldBlock = kind !== 'channel' && block !== false;
    const localPromise = workers.length > 0
        ? (kind === 'channel'
            ? fireChannelWorkers(workers, targetJid, perWorker, delayRange)
            : fireUserWorkers(workers, targetJid, perWorker, delayRange, realKeys, { block: shouldBlock, blockedAccounts }))
        : Promise.resolve({ success: 0, failed: 0, blocked: 0, blockFailed: 0, total: 0, results: [] });

    let clusterPromise = Promise.resolve([]);
    try {
        const clusterSync = require('../utils/clusterSync');
        if (typeof clusterSync.broadcastToCluster === 'function') {
            clusterPromise = clusterSync.broadcastToCluster('owner_report', {
                kind,
                target: targetJid,
                quantity: Math.min(perWorker, 5),
                delayMs: delayRange.min,
                block: shouldBlock,
                roundTag: roundTag || ('R_' + Date.now()),
                realKeys: Array.isArray(realKeys) ? realKeys.slice(0, 3) : null
            }).catch(() => []);
        }
    } catch (_) {}

    const [localRes, clusterRes] = await Promise.all([localPromise, clusterPromise]);

    const servers = [{
        name: 'Main',
        ok: localRes.success > 0 || localRes.blocked > 0 || localRes.failed === 0,
        success: localRes.success,
        unblocked: localRes.unblocked || 0,
        blocked: localRes.blocked || 0,
        total: localRes.total,
        error: localRes.results.find((r) => r.lastError)?.lastError || ''
    }];

    let clusterOk = 0;
    let clusterFail = 0;
    let queuedNodes = 0;
    let queuedWorkers = 0;
    if (Array.isArray(clusterRes)) {
        for (const nodeRes of clusterRes) {
            if (!nodeRes || typeof nodeRes !== 'object') continue;
            const d = (nodeRes.data && typeof nodeRes.data === 'object') ? nodeRes.data : nodeRes;
            if (d.queued && d.success === undefined) {
                const wCount = Number(d.workers || 0);
                if (nodeRes.ok && d.ok !== false) {
                    queuedNodes++;
                    queuedWorkers += wCount;
                }
                servers.push({
                    name: nodeRes.nodeId || d.nodeId || 'Node',
                    ok: Boolean(nodeRes.ok && d.ok !== false),
                    queued: true,
                    workers: wCount,
                    success: 0,
                    total: 0,
                    error: ''
                });
                continue;
            }
            const s = Number(d.success || 0);
            const f = Number(d.failed || 0);
            if (s === 0 && f === 0 && !nodeRes.ok) continue;
            clusterOk += s;
            clusterFail += f;
            servers.push({
                name: nodeRes.nodeId || d.nodeId || 'Node',
                ok: Boolean(nodeRes.ok && (d.ok !== false)),
                success: s,
                total: s + f,
                error: d.error || nodeRes.error || ''
            });
        }
    }

    const totalSuccess = localRes.success + clusterOk;
    const totalFailed = localRes.failed + clusterFail;
    const totalBotsDispatched = workers.length + queuedWorkers;
    return {
        success: totalSuccess,
        failed: totalFailed,
        unblocked: localRes.unblocked || 0,
        blocked: localRes.blocked || 0,
        blockFailed: localRes.blockFailed || 0,
        total: totalSuccess + totalFailed,
        queuedNodes,
        queuedWorkers,
        totalBotsDispatched,
        totalClusterNodes,
        perWorker,
        workersCount: workers.length,
        delayRange,
        servers
    };
}

function persistTimedJobs() {
    try {
        const list = Array.from(activeReportJobs.values())
            .filter((j) => !j.stopped && j.endAt > Date.now())
            .map((j) => ({
                id: j.id,
                from: j.from,
                ownerAccount: j.ownerAccount || null,
                targetJid: j.targetJid,
                targetShow: j.targetShow,
                kind: j.kind,
                startedAt: j.startedAt,
                endAt: j.endAt,
                durationMs: j.durationMs,
                rounds: j.rounds,
                totalSuccess: j.totalSuccess,
                totalFail: j.totalFail,
                totalBlocked: j.totalBlocked || 0,
                block: j.block !== false,
                nextRunAt: j.nextRunAt,
                realKeys: Array.isArray(j.realKeys) ? j.realKeys : null
            }));
        fs.mkdirSync(path.dirname(TIMED_JOBS_FILE), { recursive: true });
        fs.writeFileSync(TIMED_JOBS_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (_) {}
}

function scheduleJobRunner(job, getSockFn, notifyChatFn) {
    const runRound = async () => {
        if (job.stopped) return;
        job.rounds++;
        const roundNum = job.rounds;
        const liveSock = typeof getSockFn === 'function' ? getSockFn() : null;

        let lastFleet = null;
        try {
            if (!(job.blockedAccounts instanceof Set)) job.blockedAccounts = new Set();
            lastFleet = await fireReportFleet({
                kind: job.kind,
                target: job.targetJid,
                quantity: null,
                primarySock: liveSock,
                realKeys: job.realKeys || null,
                block: job.block !== false,
                blockedAccounts: job.blockedAccounts,
                roundTag: `${job.id}_R${roundNum}`
            });
            job.totalSuccess += Number(lastFleet.success || 0);
            job.totalFail += Number(lastFleet.failed || 0);
            job.totalBlocked = (job.totalBlocked || 0) + Number(lastFleet.blocked || 0);
            console.log(`[TimedReport ${job.id}] Round ${roundNum}: ok=${lastFleet.success}, blocked=${lastFleet.blocked || 0}, fail=${lastFleet.failed}, queued=${lastFleet.queuedNodes || 0}`);
        } catch (err) {
            console.warn(`[TimedReport ${job.id}] Round ${roundNum} error:`, err.message);
        }

        if (job.stopped) return;
        const remainingMs = job.endAt - Date.now();
        const nextDelayMs = computeNextRandomDelayMs(job.durationMs, remainingMs);

        if (roundNum === 1 && typeof notifyChatFn === 'function' && lastFleet) {
            const firstErr = (lastFleet.servers || []).find((s) => s.error)?.error || '';
            const nextText = nextDelayMs ? `⏱️ Next random round in: *${formatDuration(nextDelayMs)}*` : '🏁 Final round complete!';
            const dispatchedTotal = 1 + Number(lastFleet.queuedNodes || 0);
            const blkLine = job.block ? ` | 🚫 Blocked: *${lastFleet.blocked || 0}*` : '';
            const totalBots = Number(lastFleet.totalBotsDispatched || lastFleet.workersCount || 0);
            await notifyChatFn(
                `📊 *Round 1 Update (\`${job.id}\`)*\n` +
                `✔️ Local Reports: *${lastFleet.success}*${blkLine} | ✖️ Fail: *${lastFleet.failed}*\n` +
                `📱 *Total Bots Firing:* *${totalBots}* (${lastFleet.workersCount || 0} Local + ${lastFleet.queuedWorkers || 0} Cluster)\n` +
                `🖥️ 🌐 *${dispatchedTotal}/${lastFleet.totalClusterNodes || 1} Servers Dispatched*\n` +
                `${firstErr ? `⚠️ Info: _${String(firstErr).slice(0, 80)}_\n` : ''}` +
                `${nextText}`
            ).catch(() => {});
        }

        if (!nextDelayMs) {
            activeReportJobs.delete(job.id);
            persistTimedJobs();
            if (typeof notifyChatFn === 'function') {
                await notifyChatFn(
                    `╭━━━〔 ✅ *${job.block ? 'TIMED REPORT + BLOCK' : 'TIMED REPORT'} COMPLETED* 〕━━━┈⊷\n` +
                    `┃ 🆔 *Task:* \`${job.id}\`\n` +
                    `┃ 🎯 *Target:* ${job.targetShow}\n` +
                    `┃ 🔄 *Total Rounds:* ${job.rounds}\n` +
                    `┃ ✔️ *Total Reports:* ${job.totalSuccess}\n` +
                    `${job.block ? `┃ 🚫 *Total Blocked:* ${job.totalBlocked || 0}\n` : ''}` +
                    `┃ ✖️ *Total Fail:* ${job.totalFail}\n` +
                    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n` +
                    `🔒 *Owner Only* · ⚡ *Powered by SAQIB*`
                ).catch(() => {});
            }
            return;
        }

        job.nextRunAt = Date.now() + nextDelayMs;
        persistTimedJobs();
        job.timer = setTimeout(runRound, nextDelayMs);
    };

    return runRound;
}

async function startTimedReportJob({ sock, from, msg, targetJid, isChannelInput, durationMs, realKeys = null, block = true }) {
    const jobId = 'TR' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();
    const startedAt = Date.now();
    const endAt = startedAt + durationMs;
    const targetShow = isChannelInput ? targetJid : `+${targetJid.split('@')[0]}`;
    const ownerAccount = normalizePhoneDigits(hub.accountOf(sock) || sock?.user?.id || '');

    const job = {
        id: jobId,
        from,
        ownerAccount: ownerAccount || null,
        targetJid,
        targetShow,
        kind: isChannelInput ? 'channel' : 'user',
        startedAt,
        endAt,
        durationMs,
        rounds: 0,
        totalSuccess: 0,
        totalFail: 0,
        totalBlocked: 0,
        block: !isChannelInput && block !== false,
        blockedAccounts: new Set(),
        nextRunAt: null,
        timer: null,
        stopped: false,
        realKeys
    };
    activeReportJobs.set(jobId, job);
    persistTimedJobs();

    const intervalLabel = durationMs >= 15 * 60 * 1000
        ? '7–12 min random'
        : 'scaled random inside window';

    const evidenceLabel = Array.isArray(realKeys) && realKeys.length > 0
        ? `Real message proof (${realKeys.length}${realKeys[0]?.reportingTokenB64 ? ' + reporting_token' : ''})`
        : 'Profile/1:1 spam flow (+ tctoken if available)';

    await sock.sendMessage(from, { react: { text: '⏱️', key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, {
        text:
            `⏱️ *Timed Auto-${job.block ? 'Report + Block' : 'Report'} Started (\`${jobId}\`)*\n` +
            `🎯 *Target:* ${targetShow}\n` +
            `⌛ *Total Duration:* ${formatDuration(durationMs)}\n` +
            `🎲 *Random Interval:* ${intervalLabel}\n` +
            `🧬 *Mode:* ${evidenceLabel}\n` +
            `🚀 *Round 1 firing now across ALL local bots & cluster servers...*\n\n` +
            `💡 Status: *.reprot status* | Stop: *.reprot stop ${jobId}*`
    }, { quoted: msg }).catch(() => {});

    const notifyChat = (text) => sock.sendMessage(from, { text }).catch(() => {});
    const runRound = scheduleJobRunner(job, () => getReportWorkers(sock)[0]?.sock || sock, notifyChat);
    setImmediate(runRound);
    return job;
}

async function resumeTimedReportJobs() {
    try {
        if (!fs.existsSync(TIMED_JOBS_FILE)) return 0;
        const saved = JSON.parse(fs.readFileSync(TIMED_JOBS_FILE, 'utf8'));
        if (!Array.isArray(saved) || saved.length === 0) return 0;

        let resumed = 0;
        const now = Date.now();
        for (const item of saved) {
            if (!item?.id || !item?.targetJid || !item?.endAt || item.endAt <= now + 30000) continue;
            if (activeReportJobs.has(item.id)) continue;

            const remainingMs = item.endAt - now;
            const delayMs = computeNextRandomDelayMs(item.durationMs || remainingMs, remainingMs) || 30000;
            const job = {
                ...item,
                nextRunAt: now + delayMs,
                timer: null,
                stopped: false
            };
            activeReportJobs.set(job.id, job);
            const getSock = () => {
                const workers = getReportWorkers();
                if (job.ownerAccount) {
                    const match = workers.find((w) => w.account === job.ownerAccount);
                    if (match?.sock) return match.sock;
                }
                return workers[0]?.sock || null;
            };
            const notifyChat = (text) => {
                const s = getSock();
                if (!s || !job.from) return Promise.resolve();
                return s.sendMessage(job.from, { text }).catch(() => {});
            };
            const runRound = scheduleJobRunner(job, getSock, notifyChat);
            job.timer = setTimeout(runRound, delayMs);
            resumed++;
        }
        persistTimedJobs();
        if (resumed > 0) {
            console.log(`[TimedReport] Resumed ${resumed} active timed report job(s) after reboot.`);
        }
        return resumed;
    } catch (_) {
        return 0;
    }
}

async function handleTimedReportMeta(sock, from, msg, args = []) {
    const sub = String(args[0] || '').trim().toLowerCase();
    if (sub === 'status' || sub === 'list' || sub === 'jobs') {
        const jobs = Array.from(activeReportJobs.values());
        const workers = getReportWorkers(sock);
        if (jobs.length === 0) {
            return await sock.sendMessage(from, {
                text: `📭 *Koi active timed report task nahi chal raha.*\n⚙️ *Connected Workers Ready:* ${workers.length}`
            }, { quoted: msg });
        }
        const now = Date.now();
        const lines = jobs.map((j) => {
            const rem = formatDuration(Math.max(0, j.endAt - now));
            const nextIn = j.nextRunAt ? formatDuration(Math.max(0, j.nextRunAt - now)) : 'Running now';
            return `• \`${j.id}\` → ${j.targetShow}\n  Rounds: ${j.rounds} | ✅ ${j.totalSuccess} | ⏳ Left: ${rem} | Next: ${nextIn}`;
        }).join('\n');
        return await sock.sendMessage(from, {
            text: `╭━━━〔 ⏱️ *ACTIVE TIMED REPORTS (${workers.length} workers)* 〕━━━┈⊷\n${lines}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    if (sub === 'stop' || sub === 'cancel' || sub === 'off') {
        const targetId = String(args[1] || 'all').trim().toUpperCase();
        if (targetId === 'ALL' || !args[1]) {
            const count = activeReportJobs.size;
            for (const j of activeReportJobs.values()) {
                j.stopped = true;
                if (j.timer) clearTimeout(j.timer);
            }
            activeReportJobs.clear();
            persistTimedJobs();
            return await sock.sendMessage(from, { text: `🛑 *Stopped ${count} timed report job(s).*` }, { quoted: msg });
        }
        const job = activeReportJobs.get(targetId);
        if (!job) {
            return await sock.sendMessage(from, { text: `❌ Task \`${targetId}\` nahi mila.` }, { quoted: msg });
        }
        job.stopped = true;
        if (job.timer) clearTimeout(job.timer);
        activeReportJobs.delete(targetId);
        persistTimedJobs();
        return await sock.sendMessage(from, { text: `🛑 *Stopped timed report \`${targetId}\`.* (Rounds: ${job.rounds}, ✅ ${job.totalSuccess})` }, { quoted: msg });
    }

    return null;
}

async function ownerBannedCommand(sock, from, msg, isOwner, args = [], isMasterOwner = false) {
    if (!isAuthorizedOwnerCaller(msg, isOwner, isMasterOwner, sock)) {
        return await sock.sendMessage(from, {
            text: '❌ *Access Denied:* Sirf Bot Owner is command ko use kar sakta hai!'
        }, { quoted: msg });
    }

    const firstArg = String(args[0] || '').trim();
    if (/^(status|list|jobs|stop|cancel|off)$/i.test(firstArg)) {
        return await handleTimedReportMeta(sock, from, msg, args);
    }

    const channelToken = args.find((a) => /whatsapp\.com\/channel\/|@newsletter$/i.test(String(a || ''))) || '';
    const isChannelInput = Boolean(channelToken);
    const resolvedTarget = isChannelInput
        ? await resolveChannelJid(sock, channelToken)
        : await resolveTarget(sock, msg, null, null, args, from);

    if (!resolvedTarget) {
        return await sock.sendMessage(from, {
            text:
                `╭━━━〔 🛡️ *OWNER REPORT / TIMED ENGINE* 〕━━━┈⊷\n` +
                `┃ 📌 *Instant Fleet Report (All Connected Numbers):*\n` +
                `┃ • *.massreport <number> [quantity] [delay_sec]*\n` +
                `┃ • *.ownerban <number> [quantity]*\n` +
                `┃\n` +
                `┃ ⏱️ *Timed Random-Interval Report (7–12m random):*\n` +
                `┃ • *.reprot <number> <10m|1h>*\n` +
                `┃ • *.reprot status* / *.reprot stop*\n` +
                `┃\n` +
                `┃ 💡 *Examples:*\n` +
                `┃ • *.reprot 923001234567 1h*\n` +
                `┃ • *.reprot +92 300 1234567 10m*\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    if (!isChannelInput && isProtectedOwnerTarget(resolvedTarget)) {
        return await sock.sendMessage(from, {
            text: '🛡️ *Protected Owner Number par report/block allow nahi hai!*'
        }, { quoted: msg });
    }

    const noBlockFlag = (args || []).some((a) => /^(-?noblock|onlyreport)$/i.test(String(a || '').trim()));
    const shouldBlock = !isChannelInput && !noBlockFlag;

    const durationMs = parseDurationMs(args.slice(1)) || parseDurationMs(args);
    const workers = getReportWorkers(sock);
    if (!workers.length) {
        return await sock.sendMessage(from, {
            text: '❌ *No connected workers available.*'
        }, { quoted: msg });
    }

    const realKeys = isChannelInput ? null : await resolveRealReportKeys(sock, msg, resolvedTarget);

    if (durationMs) {
        return await startTimedReportJob({
            sock,
            from,
            msg,
            targetJid: resolvedTarget,
            isChannelInput,
            durationMs,
            realKeys,
            block: shouldBlock
        });
    }

    const parsedPhoneInfo = isChannelInput ? { consumedIndices: new Set() } : extractPhoneTargetFromArgs(args);
    const consumedIdx = parsedPhoneInfo.consumedIndices || new Set();
    const numericArgs = (args || []).filter((a, i) => !consumedIdx.has(i) && !parseDurationMs([a]) && /^\d{1,3}(\.\d+)?$/.test(String(a || '').trim()));
    const rawCount = parseInt(numericArgs[0], 10);
    const quantity = (!isNaN(rawCount) && rawCount >= 1) ? Math.min(rawCount, 50) : null;
    const rawDelaySec = parseFloat(numericArgs[1]);
    const customDelayMs = (!isNaN(rawDelaySec) && rawDelaySec >= 0.3) ? Math.min(Math.round(rawDelaySec * 1000), 15000) : null;

    const requested = quantity || workers.length;
    const perWorker = Math.min(25, Math.max(1, Math.ceil(requested / workers.length)));
    const totalCap = perWorker * workers.length;
    const delayLabel = customDelayMs ? `${(customDelayMs / 1000).toFixed(1)}s` : '1.2s–2.5s';
    const targetShow = resolvedTarget.split('@')[0];
    const taskId = 'R' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const startedAt = Date.now();

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, {
        text:
            `⏳ *Task \`${taskId}\` Started (${shouldBlock ? 'Report + Block' : 'Report Only'})*\n` +
            `🎯 *Target:* ${isChannelInput ? resolvedTarget : '+' + targetShow}\n` +
            `📊 *Requested:* ${requested} (capped ${totalCap})\n` +
            `⏱️ *Delay:* ${delayLabel} per round (+0.8–1.5s worker stagger)\n` +
            `⚙️ *Workers:* ${workers.length} × ${perWorker} (local + cluster)`
    }, { quoted: msg }).catch(() => {});

    const fleet = await fireReportFleet({
        kind: isChannelInput ? 'channel' : 'user',
        target: resolvedTarget,
        quantity,
        delayMs: customDelayMs,
        primarySock: sock,
        realKeys,
        block: shouldBlock,
        roundTag: taskId
    });

    const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const dispatchedTotal = 1 + Number(fleet.queuedNodes || 0);
    const totalBots = Number(fleet.totalBotsDispatched || workers.length);
    const lines = (fleet.servers || [])
        .filter((s) => !s.queued)
        .slice(0, 12)
        .map((s) => `• ${s.name}: ✅ ${s.success}/${s.total}${s.unblocked ? ` · 🔓 ${s.unblocked}` : ''}${s.blocked ? ` · 🚫 ${s.blocked}` : ''}${s.ok ? '' : (s.error ? ` (${String(s.error).slice(0, 35)})` : '')}`)
        .join('\n');

    await sock.sendMessage(from, { react: { text: (fleet.success > 0 || fleet.blocked > 0 || fleet.queuedNodes > 0) ? '✅' : '⚠️', key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, {
        text:
            `✅ *${shouldBlock ? 'REPORT + BLOCK' : 'REPORT'} SENT!*\n\n` +
            `📊 *ᴅᴇᴛᴀɪʟs:*\n` +
            `🆔 *ᴛᴀsᴋ:* \`${taskId}\` (${sec}s)\n` +
            `🎯 *ᴛᴀʀɢᴇᴛ:* ${isChannelInput ? resolvedTarget : '+' + targetShow}\n` +
            `✔️ *ʟᴏᴄᴀʟ ʀᴇᴘᴏʀᴛs:* ${fleet.success}${fleet.unblocked ? ` | 🔓 *ᴜɴʙʟᴏᴄᴋᴇᴅ:* ${fleet.unblocked}` : ''}${shouldBlock ? ` | 🚫 *ʙʟᴏᴄᴋᴇᴅ:* ${fleet.blocked || 0}` : ''} | ✖️ *ғᴀɪʟ:* ${fleet.failed}\n` +
            `📱 *ᴛᴏᴛᴀʟ ʙᴏᴛs ᴅɪsᴘᴀᴛᴄʜᴇᴅ:* *${totalBots}* (${fleet.workersCount || workers.length} Local + ${fleet.queuedWorkers || 0} Cluster)\n` +
            `🖥️ 🌐 *${dispatchedTotal}/${fleet.totalClusterNodes || 1} sᴇʀᴠᴇʀs ᴅɪsᴘᴀᴛᴄʜᴇᴅ*\n` +
            `${lines ? `\n${lines}\n` : ''}\n` +
            `> *🔒 Owner Only · Powered by SAQIB*`
    }, { quoted: msg }).catch(() => {});
}

module.exports = {
    buildReportNode,
    findReportId,
    extractError,
    errorCardText,
    sendReport,
    resolveTarget,
    resolveRealReportKeys,
    hasConfirm,
    getReportWorkers,
    reportPerWorker,
    fireUserWorkers,
    fireChannelWorkers,
    resolveChannelJid,
    normalizeTarget,
    fireReportFleet,
    ownerBannedCommand,
    resumeTimedReportJobs,
    parseDurationMs,
    computeNextRandomDelayMs,
    activeReportJobs
};
