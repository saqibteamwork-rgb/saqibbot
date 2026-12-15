'use strict';

/**
 * MR SAQIB MD :: Owner-Only Mass Report / Spam IQ Engine
 * ============================================================================
 * Commands: .massreport / .rep / .ownerban / .ownerbanned / .onwnerbanned / .banreport / .spamreport
 * Access: Strictly Bot Owner Only (isOwner || isMasterOwner)
 * ============================================================================
 */

const hub = require('../utils/channelHub');
const { resolveChannel } = require('../utils/channelResolver');
const settings = require('../settings');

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

function syntheticKeys(count = 1) {
    const now = Math.floor(Date.now() / 1000);
    return Array.from({ length: count }, () => ({
        id: '3EB0' + Math.random().toString(16).slice(2, 14).toUpperCase(),
        fromMe: false,
        t: now - rand(60, 3600)
    }));
}

function withTimeout(promise, ms = 15000, label = 'Timeout') {
    let t;
    const timeout = new Promise((_, reject) => {
        t = setTimeout(() => reject(new Error(label)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

function resolveTarget(mek, m, quoted, args = [], from = '') {
    if (quoted?.sender) return quoted.sender;
    if (m?.quoted?.sender) return m.quoted.sender;
    const ctx = mek?.message?.extendedTextMessage?.contextInfo
        || mek?.message?.imageMessage?.contextInfo
        || mek?.message?.videoMessage?.contextInfo;
    if (ctx?.mentionedJid?.[0]) return ctx.mentionedJid[0];
    if (ctx?.participant) return ctx.participant;
    if (m?.mentionedJid?.[0]) return m.mentionedJid[0];
    if (args[0]) {
        const jid = normalizeTarget(args[0]);
        if (jid) return jid;
    }
    if (from && (from.endsWith('@s.whatsapp.net') || from.endsWith('@lid'))) return from;
    return null;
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

function getReportWorkers(primarySock = null) {
    let activeSocks = [];
    try {
        activeSocks = globalThis.ProBoySessionManager?.getActiveSocks?.() || [];
    } catch (_) {}

    const seen = new Set();
    const workers = [];
    for (const s of [primarySock, ...activeSocks]) {
        if (!s || !hub.isOpen(s)) continue;
        const acct = hub.accountOf(s) || onlyDigits(s.user?.id || '');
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
}

async function workerFire(workerNumber, ws, targetJid, count) {
    let ok = 0;
    let fail = 0;
    let lastError = '';

    for (let i = 0; i < count; i++) {
        const keys = syntheticKeys(1);
        try {
            await fireStanza(ws, targetJid, keys);
            ok++;
        } catch (err) {
            fail++;
            lastError = String(err?.message || err || 'unknown error');
            const msg = lastError.toLowerCase();
            if (msg.includes('overlimit') || msg.includes('rate') || msg.includes('429')) {
                await sleep(rand(4000, 7000));
            } else if (
                msg.includes('not-authorized') ||
                msg.includes('forbidden') ||
                msg.includes('not implemented') ||
                msg.includes('bad-request')
            ) {
                break;
            }
        }
        if (i + 1 < count) {
            await sleep(rand(400, 1000));
        }
    }
    return { worker: workerNumber, ok, fail, lastError };
}

async function reportPerWorker(ws, targetJid, count = 1) {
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
                lastError = String(err?.message || err || 'unknown error');
            }
            if (i + 1 < count) await sleep(rand(400, 900));
        }
        return { worker: hub.accountOf(ws) || 'worker', ok, fail, lastError };
    }
    return await workerFire(hub.accountOf(ws) || 'worker', ws, targetJid, count);
}

async function fireUserWorkers(workers, targetJid, perWorker = 1) {
    const results = await Promise.all(
        (workers || []).map((w) => workerFire(w.account || 'worker', w.sock || w, targetJid, perWorker))
    );
    const success = results.reduce((acc, r) => acc + r.ok, 0);
    const failed = results.reduce((acc, r) => acc + r.fail, 0);
    return { success, failed, total: success + failed, results };
}

async function fireChannelWorkers(workers, channelJid, perWorker = 1) {
    const results = await Promise.all(
        (workers || []).map((w) => reportPerWorker(w.sock || w, channelJid, perWorker))
    );
    const success = results.reduce((acc, r) => acc + r.ok, 0);
    const failed = results.reduce((acc, r) => acc + r.fail, 0);
    return { success, failed, total: success + failed, results };
}

async function fireReportFleet({ kind = 'user', target, quantity = null, primarySock = null }) {
    const workers = getReportWorkers(primarySock);
    const requested = (quantity && quantity >= 1) ? quantity : Math.max(1, workers.length);
    const perWorker = workers.length > 0
        ? Math.min(25, Math.max(1, Math.ceil(requested / workers.length)))
        : 1;

    let targetJid = null;
    if (kind === 'channel') {
        targetJid = await resolveChannelJid(primarySock || workers[0]?.sock, target);
    } else {
        targetJid = normalizeTarget(target);
    }

    if (!targetJid) {
        return { success: 0, failed: 0, total: 0, servers: [{ name: 'Local', ok: false, success: 0, total: 0, error: 'Invalid target' }] };
    }

    const localPromise = workers.length > 0
        ? (kind === 'channel'
            ? fireChannelWorkers(workers, targetJid, perWorker)
            : fireUserWorkers(workers, targetJid, perWorker))
        : Promise.resolve({ success: 0, failed: 0, total: 0, results: [] });

    let clusterPromise = Promise.resolve([]);
    try {
        const clusterSync = require('../utils/clusterSync');
        if (typeof clusterSync.broadcastToCluster === 'function') {
            clusterPromise = clusterSync.broadcastToCluster('owner_report', {
                kind,
                target: targetJid,
                quantity: perWorker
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
    if (Array.isArray(clusterRes)) {
        for (const nodeRes of clusterRes) {
            if (!nodeRes || typeof nodeRes !== 'object') continue;
            const s = Number(nodeRes.success || 0);
            const f = Number(nodeRes.failed || 0);
            clusterOk += s;
            clusterFail += f;
            servers.push({
                name: nodeRes.nodeId || nodeRes.node || 'Node',
                ok: Boolean(nodeRes.ok),
                success: s,
                total: s + f,
                error: nodeRes.error || ''
            });
        }
    }

    const totalSuccess = localRes.success + clusterOk;
    const totalFailed = localRes.failed + clusterFail;
    return {
        success: totalSuccess,
        failed: totalFailed,
        total: totalSuccess + totalFailed,
        perWorker,
        workersCount: workers.length,
        servers
    };
}

async function ownerBannedCommand(sock, from, msg, isOwner, args = [], isMasterOwner = false) {
    if (!isOwner && !isMasterOwner) {
        return await sock.sendMessage(from, {
            text: '❌ *Access Denied:* Sirf Bot Owner is command ko use kar sakta hai!'
        }, { quoted: msg });
    }

    const firstArg = String(args[0] || '').trim();
    const isChannelInput = /whatsapp\.com\/channel\/|@newsletter$/i.test(firstArg);
    const resolvedTarget = isChannelInput
        ? await resolveChannelJid(sock, firstArg)
        : resolveTarget(msg, null, null, args, from);

    if (!resolvedTarget) {
        return await sock.sendMessage(from, {
            text:
                `╭━━━〔 🛡️ *OWNER REPORT / BAN TOOL* 〕━━━┈⊷\n` +
                `┃ 📌 *Usage (Owner Only):*\n` +
                `┃ • *.massreport <number> [quantity]*\n` +
                `┃ • *.ownerban <number> [quantity]*\n` +
                `┃ • *.rep <channel_link> [quantity]*\n` +
                `┃ • Ya kisi user ko @mention / reply karke likhein\n` +
                `┃\n` +
                `┃ 💡 *Example:* *.massreport 923001234567 5*\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const rawCount = parseInt(args[1], 10);
    const quantity = (!isNaN(rawCount) && rawCount >= 1) ? Math.min(rawCount, 50) : null;
    const workers = getReportWorkers(sock);
    if (!workers.length) {
        return await sock.sendMessage(from, {
            text: '❌ *No connected workers available.*'
        }, { quoted: msg });
    }

    const requested = quantity || workers.length;
    const perWorker = Math.min(25, Math.max(1, Math.ceil(requested / workers.length)));
    const totalCap = perWorker * workers.length;
    const targetShow = resolvedTarget.split('@')[0];
    const taskId = 'R' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase();
    const startedAt = Date.now();

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});
    await sock.sendMessage(from, {
        text:
            `⏳ *Task \`${taskId}\` Started*\n` +
            `🎯 *Target:* ${isChannelInput ? resolvedTarget : '+' + targetShow}\n` +
            `📊 *Requested:* ${requested} (capped ${totalCap})\n` +
            `⚙️ *Workers:* ${workers.length} × ${perWorker} (local + cluster)`
    }, { quoted: msg }).catch(() => {});

    const fleet = await fireReportFleet({
        kind: isChannelInput ? 'channel' : 'user',
        target: resolvedTarget,
        quantity,
        primarySock: sock
    });

    const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const lines = (fleet.servers || [])
        .slice(0, 12)
        .map((s) => `• ${s.name}: ✅ ${s.success}/${s.total}${s.ok ? '' : (s.error ? ` (${String(s.error).slice(0, 35)})` : '')}`)
        .join('\n');

    await sock.sendMessage(from, { react: { text: fleet.success > 0 ? '✅' : '⚠️', key: msg.key } }).catch(() => {});
    return await sock.sendMessage(from, {
        text:
            `╭━━━〔 🛡️ *${settings.botName || 'MR SAQIB MD'} — REPORT RESULT* 〕━━━┈⊷\n` +
            `┃ ✅ *Task:* \`${taskId}\` (${sec}s)\n` +
            `┃ 🎯 *Target:* ${isChannelInput ? resolvedTarget : '+' + targetShow}\n` +
            `┃ ✔️ *Success:* ${fleet.success}\n` +
            `┃ ✖️ *Fail:* ${fleet.failed}\n` +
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
    ownerBannedCommand
};
