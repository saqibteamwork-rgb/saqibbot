'use strict';

/**
 * MR SAQIB MD :: Owner-Only Mass Report & Timed Random-Interval Engine
 * ============================================================================
 * Immediate Commands:
 *   .massreport / .rep / .ownerban / .ownerbanned / .onwnerbanned / .banreport / .spamreport
 * Timed Random-Interval Commands:
 *   .reprot <number|channel> <10m|1h|...>
 *   .reprot status | .reprot stop [id|all]
 *
 * Access: Strictly Bot Owner Only (isOwner || isMasterOwner)
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const hub = require('../utils/channelHub');
const { resolveChannel } = require('../utils/channelResolver');
const ownerManager = require('../utils/ownerManager');
const settings = require('../settings');

const TIMED_JOBS_FILE = path.join(__dirname, '..', 'data', 'timed_reports.json');

const PERMANENT_OWNER_NUMBERS = new Set([
    '923175289756',
    '923176263788',
    '923286037243',
    '923140948820'
]);

const activeReportJobs = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;
const onlyDigits = (s) => String(s || '').replace(/[^0-9]/g, '');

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
    const d = normalizePhoneDigits(raw);
    if (d.length < 8 || d.length > 15) return null;
    return `${d}@s.whatsapp.net`;
}

function isAuthorizedOwnerCaller(msg, isOwner, isMasterOwner) {
    if (isOwner || isMasterOwner) return true;
    try {
        const rawSender = msg?.key?.participant || msg?.key?.remoteJid || '';
        const digits = normalizePhoneDigits(String(rawSender).split('@')[0].split(':')[0]);
        if (digits && PERMANENT_OWNER_NUMBERS.has(digits)) return true;
    } catch (_) {}
    return false;
}

function syntheticKeys(count = 1) {
    const now = Math.floor(Date.now() / 1000);
    return Array.from({ length: count }, () => ({
        id: '3EB0' + Math.random().toString(16).slice(2, 14).toUpperCase(),
        fromMe: false,
        t: now - rand(60, 3600)
    }));
}

function extractRealQuotedKeys(msg) {
    try {
        const ctx = msg?.message?.extendedTextMessage?.contextInfo
            || msg?.message?.imageMessage?.contextInfo
            || msg?.message?.videoMessage?.contextInfo;
        if (ctx?.stanzaId) {
            return [{
                id: String(ctx.stanzaId),
                fromMe: false,
                t: Math.floor(Date.now() / 1000) - 30
            }];
        }
    } catch (_) {}
    return null;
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
    // For >= 15m durations (e.g. 1h, 30m, 2h): random interval between 7 and 12 minutes
    let minWait = 7 * 60 * 1000;
    let maxWait = 12 * 60 * 1000;

    // For shorter windows (< 15m, e.g. 10m): scale random intervals so multiple rounds fit inside the window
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

async function resolveTarget(sock, mek, m, quoted, args = [], from = '') {
    let rawTarget = null;
    if (quoted?.sender) rawTarget = quoted.sender;
    else if (m?.quoted?.sender) rawTarget = m.quoted.sender;
    else {
        const ctx = mek?.message?.extendedTextMessage?.contextInfo
            || mek?.message?.imageMessage?.contextInfo
            || mek?.message?.videoMessage?.contextInfo;
        if (ctx?.mentionedJid?.[0]) rawTarget = ctx.mentionedJid[0];
        else if (ctx?.participant) rawTarget = ctx.participant;
        else if (m?.mentionedJid?.[0]) rawTarget = m.mentionedJid[0];
        else {
            const nonDurArg = (args || []).find((a) => !parseDurationMs([a]) && normalizeTarget(a));
            if (nonDurArg) rawTarget = normalizeTarget(nonDurArg);
            else if (from && (from.endsWith('@s.whatsapp.net') || from.endsWith('@lid'))) rawTarget = from;
        }
    }

    if (!rawTarget) return null;
    if (String(rawTarget).endsWith('@lid')) {
        try {
            if (sock?.signalRepository?.lidMapping?.getPNForLID) {
                const pn = await sock.signalRepository.lidMapping.getPNForLID(rawTarget);
                const digits = normalizePhoneDigits(pn);
                if (digits && digits.length >= 10) return `${digits}@s.whatsapp.net`;
            }
        } catch (_) {}
        try {
            const lidDigits = onlyDigits(String(rawTarget).split('@')[0]);
            const linked = ownerManager.getLinkedPhoneForLid?.(lidDigits, sock);
            const digits = normalizePhoneDigits(linked);
            if (digits && digits.length >= 10) return `${digits}@s.whatsapp.net`;
        } catch (_) {}
    }
    return rawTarget;
}

function buildReportNode(jid, flow = 'newsletter_info_report', subject = '') {
    const attrs = { jid, spam_flow: flow };
    if (flow === 'newsletter_info_report') attrs.subject = subject || '';
    return {
        tag: 'iq',
        attrs: { type: 'set', to: 's.whatsapp.net', xmlns: 'spam' },
        content: [{ tag: 'spam_list', attrs, content: [] }]
    };
}

function findReportId(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.tag === 'report' && node.attrs?.id) return String(node.attrs.id);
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

function getReportWorkers(primarySock = null) {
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

async function fireStanza(ws, targetJid, keys) {
    if (typeof ws.reportSpam === 'function') {
        return await withTimeout(ws.reportSpam(targetJid, keys), 15000, 'reportSpam timeout');
    }
    try {
        return await withTimeout(
            ws.query({
                tag: 'iq',
                attrs: { to: 's.whatsapp.net', type: 'set', xmlns: 'spam' },
                content: [{
                    tag: 'report',
                    attrs: { jid: targetJid },
                    content: keys.map((k) => ({
                        tag: 'message',
                        attrs: { id: String(k.id), t: String(k.t) }
                    }))
                }]
            }),
            15000,
            'Spam IQ timeout'
        );
    } catch (primaryErr) {
        const parsed = extractError(primaryErr);
        const msg = String(parsed.message || '').toLowerCase();
        if (parsed.code === 400 || msg.includes('bad-request') || msg.includes('not implemented')) {
            return await withTimeout(
                ws.query(buildReportNode(targetJid, '1_to_1_spam', '')),
                15000,
                'Spam list fallback timeout'
            );
        }
        throw primaryErr;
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
                : syntheticKeys(1);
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

async function reportPerWorker(ws, targetJid, count = 1, delayRange = { min: 1200, max: 2500 }, realKeys = null) {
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
    return await workerFire(hub.accountOf(ws) || 'worker', ws, targetJid, count, delayRange, realKeys);
}

async function fireUserWorkers(workers, targetJid, perWorker = 1, delayRange = { min: 1200, max: 2500 }, realKeys = null) {
    const results = [];
    for (let i = 0; i < (workers || []).length; i++) {
        const w = workers[i];
        if (i > 0) await sleep(rand(800, 1500));
        const res = await workerFire(w.account || 'worker', w.sock || w, targetJid, perWorker, delayRange, realKeys);
        results.push(res);
    }
    const success = results.reduce((acc, r) => acc + r.ok, 0);
    const failed = results.reduce((acc, r) => acc + r.fail, 0);
    return { success, failed, total: success + failed, results };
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

async function fireReportFleet({ kind = 'user', target, quantity = null, delayMs = null, primarySock = null, realKeys = null }) {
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

    if (!targetJid) {
        return { success: 0, failed: 0, total: 0, queuedNodes: 0, servers: [{ name: 'Local', ok: false, success: 0, total: 0, error: 'Invalid target' }] };
    }

    const localPromise = workers.length > 0
        ? (kind === 'channel'
            ? fireChannelWorkers(workers, targetJid, perWorker, delayRange)
            : fireUserWorkers(workers, targetJid, perWorker, delayRange, realKeys))
        : Promise.resolve({ success: 0, failed: 0, total: 0, results: [] });

    let clusterPromise = Promise.resolve([]);
    try {
        const clusterSync = require('../utils/clusterSync');
        if (typeof clusterSync.broadcastToCluster === 'function') {
            clusterPromise = clusterSync.broadcastToCluster('owner_report', {
                kind,
                target: targetJid,
                quantity: perWorker,
                delayMs: delayRange.min,
                realKeys
            }).catch(() => []);
        }
    } catch (_) {}

    const [localRes, clusterRes] = await Promise.all([localPromise, clusterPromise]);

    const servers = [{
        name: 'Main',
        ok: localRes.success > 0 || localRes.failed === 0,
        success: localRes.success,
        total: localRes.total,
        error: localRes.results.find((r) => r.lastError)?.lastError || ''
    }];

    let clusterOk = 0;
    let clusterFail = 0;
    let queuedNodes = 0;
    if (Array.isArray(clusterRes)) {
        for (const nodeRes of clusterRes) {
            if (!nodeRes || typeof nodeRes !== 'object') continue;
            const d = (nodeRes.data && typeof nodeRes.data === 'object') ? nodeRes.data : nodeRes;
            if (d.queued && d.success === undefined) {
                queuedNodes++;
                servers.push({
                    name: nodeRes.nodeId || d.nodeId || 'Node',
                    ok: Boolean(nodeRes.ok),
                    queued: true,
                    success: 0,
                    total: 0,
                    error: ''
                });
                continue;
            }
            const s = Number(d.success || 0);
            const f = Number(d.failed || 0);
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
    return {
        success: totalSuccess,
        failed: totalFailed,
        total: totalSuccess + totalFailed,
        queuedNodes,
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
                targetJid: j.targetJid,
                targetShow: j.targetShow,
                kind: j.kind,
                startedAt: j.startedAt,
                endAt: j.endAt,
                durationMs: j.durationMs,
                rounds: j.rounds,
                totalSuccess: j.totalSuccess,
                totalFail: j.totalFail,
                nextRunAt: j.nextRunAt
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
            lastFleet = await fireReportFleet({
                kind: job.kind,
                target: job.targetJid,
                quantity: null,
                primarySock: liveSock,
                realKeys: job.realKeys || null
            });
            job.totalSuccess += Number(lastFleet.success || 0);
            job.totalFail += Number(lastFleet.failed || 0);
            console.log(`[TimedReport ${job.id}] Round ${roundNum}: ok=${lastFleet.success}, fail=${lastFleet.failed}, queued=${lastFleet.queuedNodes || 0}`);
        } catch (err) {
            console.warn(`[TimedReport ${job.id}] Round ${roundNum} error:`, err.message);
        }

        if (job.stopped) return;
        const remainingMs = job.endAt - Date.now();
        const nextDelayMs = computeNextRandomDelayMs(job.durationMs, remainingMs);

        // Send live Round 1 diagnostic feedback so owner immediately sees real WhatsApp response
        if (roundNum === 1 && typeof notifyChatFn === 'function' && lastFleet) {
            const firstErr = (lastFleet.servers || []).find((s) => s.error)?.error || '';
            const nextText = nextDelayMs ? `⏱️ Next random round in: *${formatDuration(nextDelayMs)}*` : '🏁 Final round complete!';
            await notifyChatFn(
                `📊 *Round 1 Update (\`${job.id}\`)*\n` +
                `✔️ Success: *${lastFleet.success}* | ✖️ Fail: *${lastFleet.failed}*${lastFleet.queuedNodes ? ` | 🌐 Cluster: *${lastFleet.queuedNodes}*` : ''}\n` +
                `${firstErr ? `⚠️ Info: _${String(firstErr).slice(0, 80)}_\n` : ''}` +
                `${nextText}`
            ).catch(() => {});
        }

        if (!nextDelayMs) {
            activeReportJobs.delete(job.id);
            persistTimedJobs();
            if (typeof notifyChatFn === 'function') {
                await notifyChatFn(
                    `╭━━━〔 ✅ *TIMED REPORT COMPLETED* 〕━━━┈⊷\n` +
                    `┃ 🆔 *Task:* \`${job.id}\`\n` +
                    `┃ 🎯 *Target:* ${job.targetShow}\n` +
                    `┃ 🔄 *Total Rounds:* ${job.rounds}\n` +
                    `┃ ✔️ *Total Success:* ${job.totalSuccess}\n` +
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

async function startTimedReportJob({ sock, from, msg, targetJid, isChannelInput, durationMs, realKeys = null }) {
    const jobId = 'TR' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();
    const startedAt = Date.now();
    const endAt = startedAt + durationMs;
    const targetShow = isChannelInput ? targetJid : `+${targetJid.split('@')[0]}`;

    const job = {
        id: jobId,
        from,
        targetJid,
        targetShow,
        kind: isChannelInput ? 'channel' : 'user',
        startedAt,
        endAt,
        durationMs,
        rounds: 0,
        totalSuccess: 0,
        totalFail: 0,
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

    await sock.sendMessage(from, { react: { text: '⏱️', key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, {
        text:
            `⏱️ *Timed Auto-Report Started (\`${jobId}\`)*\n` +
            `🎯 *Target:* ${targetShow}\n` +
            `⌛ *Total Duration:* ${formatDuration(durationMs)}\n` +
            `🎲 *Random Interval:* ${intervalLabel}\n` +
            `🚀 *Round 1 firing now across ALL connected numbers...*\n\n` +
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
            const getSock = () => getReportWorkers()[0]?.sock || null;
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
        if (jobs.length === 0) {
            return await sock.sendMessage(from, { text: '📭 *Koi active timed report task nahi chal raha.*' }, { quoted: msg });
        }
        const now = Date.now();
        const lines = jobs.map((j) => {
            const rem = formatDuration(Math.max(0, j.endAt - now));
            const nextIn = j.nextRunAt ? formatDuration(Math.max(0, j.nextRunAt - now)) : 'Running now';
            return `• \`${j.id}\` → ${j.targetShow}\n  Rounds: ${j.rounds} | ✅ ${j.totalSuccess} | ⏳ Left: ${rem} | Next: ${nextIn}`;
        }).join('\n');
        return await sock.sendMessage(from, {
            text: `╭━━━〔 ⏱️ *ACTIVE TIMED REPORTS* 〕━━━┈⊷\n${lines}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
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
    if (!isAuthorizedOwnerCaller(msg, isOwner, isMasterOwner)) {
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
                `┃ • *.reprot 923001234567 10m*\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const durationMs = parseDurationMs(args.slice(1)) || parseDurationMs(args);
    const workers = getReportWorkers(sock);
    if (!workers.length) {
        return await sock.sendMessage(from, {
            text: '❌ *No connected workers available.*'
        }, { quoted: msg });
    }

    const realKeys = extractRealQuotedKeys(msg);

    if (durationMs) {
        return await startTimedReportJob({
            sock,
            from,
            msg,
            targetJid: resolvedTarget,
            isChannelInput,
            durationMs,
            realKeys
        });
    }

    const rawCount = parseInt(args[1], 10);
    const quantity = (!isNaN(rawCount) && rawCount >= 1) ? Math.min(rawCount, 50) : null;
    const rawDelaySec = parseFloat(args[2]);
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
            `⏳ *Task \`${taskId}\` Started*\n` +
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
        realKeys
    });

    const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const lines = (fleet.servers || [])
        .slice(0, 12)
        .map((s) => s.queued
            ? `• ${s.name}: 🚀 queued (running with delay)`
            : `• ${s.name}: ✅ ${s.success}/${s.total}${s.ok ? '' : (s.error ? ` (${String(s.error).slice(0, 35)})` : '')}`)
        .join('\n');

    await sock.sendMessage(from, { react: { text: (fleet.success > 0 || fleet.queuedNodes > 0) ? '✅' : '⚠️', key: msg.key } }).catch(() => {});
    return await sock.sendMessage(from, {
        text:
            `╭━━━〔 🛡️ *${settings.botName || 'MR SAQIB MD'} — REPORT RESULT* 〕━━━┈⊷\n` +
            `┃ ✅ *Task:* \`${taskId}\` (${sec}s)\n` +
            `┃ 🎯 *Target:* ${isChannelInput ? resolvedTarget : '+' + targetShow}\n` +
            `┃ ✔️ *Success:* ${fleet.success}\n` +
            `┃ ✖️ *Fail:* ${fleet.failed}${fleet.queuedNodes ? `\n┃ 🌐 *Cluster Nodes Running:* ${fleet.queuedNodes}` : ''}\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n` +
            `${lines ? `${lines}\n\n` : ''}` +
            `🔒 *Owner Only* · ⚡ *Powered by SAQIB*`
    }, { quoted: msg }).catch(() => {});
}

module.exports = {
    buildReportNode,
    findReportId,
    extractError,
    errorCardText,
    sendReport,
    resolveTarget,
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
