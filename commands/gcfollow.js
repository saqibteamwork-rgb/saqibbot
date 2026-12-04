'use strict';

const fs = require('fs');
const path = require('path');
const clusterSync = require('../utils/clusterSync');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms = 9000, label = 'Timeout') =>
    Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]);

const AUTO_GROUP_FILE = path.join(__dirname, '..', 'auto_group.json');

function getQuotedText(msg) {
    const m = msg?.message || {};
    const ctx =
        m.extendedTextMessage?.contextInfo ||
        m.imageMessage?.contextInfo ||
        m.videoMessage?.contextInfo ||
        m.documentWithCaptionMessage?.message?.documentMessage?.contextInfo ||
        m.documentMessage?.contextInfo ||
        null;
    const q = ctx?.quotedMessage;
    if (!q) return '';
    return String(
        q.conversation ||
        q.extendedTextMessage?.text ||
        q.imageMessage?.caption ||
        q.videoMessage?.caption ||
        q.documentWithCaptionMessage?.message?.documentMessage?.caption ||
        q.documentMessage?.caption ||
        ''
    );
}

function stripAllSessionFlags(args = []) {
    const clean = [];
    let hasAllFlag = false;
    for (let i = 0; i < args.length; i++) {
        const tok = String(args[i] || '').trim();
        const low = tok.toLowerCase();
        if (low === '-as' || low === '--all' || low === '--all-sessions' || low === '-all' || low === 'all') {
            hasAllFlag = true;
            continue;
        }
        if (low === '-a' && String(args[i + 1] || '').trim().toLowerCase() === '-s') {
            hasAllFlag = true;
            i++;
            continue;
        }
        if (low === '-a' || low === '-s') {
            // Support `-a` or `-s` only when both flags appear anywhere in args, handled below
            clean.push(tok);
            continue;
        }
        clean.push(tok);
    }
    const lowerSet = new Set(args.map((a) => String(a || '').trim().toLowerCase()));
    if (lowerSet.has('-a') && lowerSet.has('-s')) {
        hasAllFlag = true;
        return {
            hasAllFlag: true,
            cleanArgs: clean.filter((t) => {
                const l = t.toLowerCase();
                return l !== '-a' && l !== '-s';
            })
        };
    }
    return { hasAllFlag, cleanArgs: clean };
}

function parseGroupTargetInput(args = [], msg = null, from = '', allowCurrentGroup = false) {
    const { cleanArgs } = stripAllSessionFlags(args);
    const argStr = cleanArgs.join(' ').trim();
    const quotedStr = getQuotedText(msg);
    const candidates = [argStr, quotedStr].filter(Boolean);

    let code = null;
    let jid = null;

    for (const src of candidates) {
        if (!code) {
            const urlMatch = src.match(/(?:https?:\/\/)?chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9]{15,30})/i);
            if (urlMatch) code = urlMatch[1];
        }
        if (!jid) {
            const jidMatch = src.match(/([0-9]{8,25}(?:-[0-9]+)?@g\.us)/i);
            if (jidMatch) jid = jidMatch[1].toLowerCase();
        }
        if (!code && !jid) {
            const bareToken = src.trim().split(/\s+/)[0];
            if (/^[A-Za-z0-9]{18,26}$/.test(bareToken)) {
                code = bareToken;
            }
        }
        if (code || jid) break;
    }

    let fromCurrentChat = false;
    if (!code && !jid && allowCurrentGroup && String(from || '').endsWith('@g.us')) {
        jid = String(from).trim();
        fromCurrentChat = true;
    }

    return { code, jid, fromCurrentChat };
}

function getActiveSocks(fallbackSock = null) {
    const socks = [];
    const seenDigits = new Set();

    const addSock = (s) => {
        if (!s || !s.user) return;
        const digits = String(s.user.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        const key = digits || String(s.sessionId || socks.length);
        if (seenDigits.has(key)) return;
        seenDigits.add(key);
        socks.push(s);
    };

    try {
        const activeMap = globalThis.ProBoySessionManager?.getActiveSocks?.();
        if (activeMap && typeof activeMap.values === 'function') {
            for (const s of activeMap.values()) addSock(s);
        }
    } catch (_) {}

    addSock(fallbackSock);
    return socks;
}

function lookupAutoGroupRule({ jid, code }) {
    try {
        if (!fs.existsSync(AUTO_GROUP_FILE)) return null;
        const raw = fs.readFileSync(AUTO_GROUP_FILE, 'utf8');
        const data = JSON.parse(raw);
        const groups = data?.groups || {};
        for (const [k, entry] of Object.entries(groups)) {
            const entryCode = entry?.code || k;
            const entryJid = entry?.jid || '';
            if ((code && entryCode === code) || (jid && entryJid && entryJid.toLowerCase() === jid.toLowerCase())) {
                return {
                    code: entryCode,
                    jid: entryJid || null,
                    subject: entry?.name || 'WhatsApp Group',
                    isCommunity: Boolean(entry?.isCommunity)
                };
            }
        }
    } catch (_) {}
    return null;
}

async function resolveGroupMeta(socks, { jid, code }, allowClusterLookup = true) {
    const autoRule = lookupAutoGroupRule({ jid, code });
    let resolvedJid = jid || autoRule?.jid || null;
    let subject = autoRule?.subject || null;
    let size = null;
    let isCommunity = Boolean(autoRule?.isCommunity);

    if (code) {
        const probeSocks = socks.slice(0, 3);
        for (const s of probeSocks) {
            if (typeof s.groupGetInviteInfo !== 'function') continue;
            try {
                const info = await withTimeout(s.groupGetInviteInfo(code), 4500, 'Invite lookup');
                if (info?.id) {
                    resolvedJid = resolvedJid || info.id;
                    subject = info.subject || subject;
                    size = typeof info.size === 'number' ? info.size : size;
                    if (info.isCommunity || info.isCommunityAnnounce) isCommunity = Boolean(info.isCommunity);
                    break;
                }
            } catch (_) {}
        }
    }

    if (!resolvedJid && code && allowClusterLookup) {
        try {
            const clusterRes = await clusterSync.broadcastToCluster('resolve_group', { code });
            const items = Array.isArray(clusterRes) ? clusterRes : Object.values(clusterRes || {});
            for (const res of items) {
                const d = res?.data && typeof res.data === 'object' ? res.data : res;
                if (d?.ok && d?.jid) {
                    resolvedJid = d.jid;
                    if (d.subject) subject = d.subject;
                    if (d.isCommunity) isCommunity = true;
                    break;
                }
            }
        } catch (_) {}
    }

    if (resolvedJid && (!subject || !isCommunity) && socks.length > 0) {
        for (const s of socks.slice(0, 2)) {
            if (typeof s.groupMetadata !== 'function') continue;
            try {
                const meta = await withTimeout(s.groupMetadata(resolvedJid), 3500, 'Group meta');
                if (meta?.subject) {
                    subject = meta.subject;
                    if (meta.isCommunity) isCommunity = true;
                    size = Array.isArray(meta.participants) ? meta.participants.length : size;
                    break;
                }
            } catch (_) {}
        }
    }

    return {
        jid: resolvedJid,
        code: code || autoRule?.code || null,
        subject: subject || resolvedJid || 'Target Group',
        size,
        isCommunity,
        autoGroupCode: autoRule?.code || null
    };
}

const recentSessionJoinGuard = new Map(); // `${digits}:${code}` -> timestamp

function markRecentSessionJoin(digits, code, ttlMs = 60000) {
    const key = `${digits}:${code}`;
    const now = Date.now();
    if (recentSessionJoinGuard.size > 2000) recentSessionJoinGuard.clear();
    const prev = recentSessionJoinGuard.get(key) || 0;
    if (now - prev < ttlMs) return true;
    recentSessionJoinGuard.set(key, now);
    return false;
}

async function executeJoinAll(socks, code, { initialDelayMs = 0 } = {}) {
    let success = 0;
    let already = 0;
    let requested = 0;
    let failed = 0;
    const errorCounts = {};

    const rawList = Array.isArray(socks) ? socks : [socks];
    const uniqueSocks = [];
    const seenDigits = new Set();
    for (const s of rawList) {
        if (!s || !s.user) continue;
        const digits = String(s.user.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        const key = digits || String(uniqueSocks.length);
        if (seenDigits.has(key)) continue;
        seenDigits.add(key);
        uniqueSocks.push({ s, digits: key });
    }

    if (!code || !uniqueSocks.length) {
        return { total: uniqueSocks.length, success, already, requested, failed, errorCounts };
    }

    // Stagger server start so cluster nodes never burst simultaneously on WhatsApp
    if (initialDelayMs > 0) {
        await sleep(Math.min(15000, initialDelayMs));
    }

    // Anti-ban sequential pacing + circuit breaker:
    // - 0 retries on WhatsApp rate-limit / 403 / 406 / 429 / 401 so user accounts never get flagged or logged out
    // - Stops immediately on node if 2 consecutive sessions get rate-limited by WhatsApp
    let consecutiveRateLimits = 0;

    for (let i = 0; i < uniqueSocks.length; i++) {
        const { s, digits } = uniqueSocks[i];
        if (typeof s.groupAcceptInvite !== 'function') {
            failed++;
            errorCounts['unsupported'] = (errorCounts['unsupported'] || 0) + 1;
            continue;
        }

        if (consecutiveRateLimits >= 2) {
            failed++;
            errorCounts['paused-anti-ban'] = (errorCounts['paused-anti-ban'] || 0) + 1;
            continue;
        }

        // Prevent duplicate accidental join clicks from hitting WhatsApp twice within 60s
        if (markRecentSessionJoin(digits, code, 60000)) {
            already++;
            continue;
        }

        let outcome = 'failed';
        let lastErr = 'unknown';

        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                await withTimeout(s.groupAcceptInvite(code), 10000, 'Group join timeout');
                outcome = 'success';
                consecutiveRateLimits = 0;
                break;
            } catch (err) {
                const msg = String(err?.message || err?.data || err || '');
                lastErr = msg.slice(0, 60) || 'error';

                if (/already|conflict|409|participant/i.test(msg)) {
                    outcome = 'already';
                    consecutiveRateLimits = 0;
                    break;
                }
                if (/approval|request|202|pending|membership/i.test(msg)) {
                    outcome = 'requested';
                    consecutiveRateLimits = 0;
                    break;
                }
                // Rate-limit / flood / forbidden -> NEVER retry (protects session from WhatsApp soft-ban/logout)
                if (/rate-overlimit|429|resource|limit|throttle|forbidden|403|401|406|not-authorized|logged/i.test(msg)) {
                    consecutiveRateLimits++;
                    break;
                }
                // Permanent link/ban errors -> do not retry
                if (/revoked|gone|410|404|not-found|invalid|closed|removed|banned/i.test(msg)) {
                    break;
                }
                // Only retry once on pure network timeout
                if (attempt === 1 && /timeout/i.test(msg)) {
                    await sleep(2200 + Math.floor(Math.random() * 1000));
                } else {
                    break;
                }
            }
        }

        if (outcome === 'success') success++;
        else if (outcome === 'already') already++;
        else if (outcome === 'requested') requested++;
        else {
            failed++;
            errorCounts[lastErr] = (errorCounts[lastErr] || 0) + 1;
        }

        // Safe human-like interval (1.8s - 3.0s) between sessions on same server
        if (i < uniqueSocks.length - 1) {
            await sleep(1800 + Math.floor(Math.random() * 1200));
        }
    }

    return { total: uniqueSocks.length, success, already, requested, failed, errorCounts };
}

async function executeLeaveAll(socks, targetJid, isCommunity = false) {
    let success = 0;
    let already = 0;
    let failed = 0;

    if (!targetJid || !socks.length) {
        return { total: socks.length, success, already, failed };
    }

    const BATCH = 6;
    for (let i = 0; i < socks.length; i += BATCH) {
        const chunk = socks.slice(i, i + BATCH);
        await Promise.allSettled(chunk.map(async (s) => {
            if (typeof s.groupLeave !== 'function') {
                failed++;
                return;
            }
            let leftTarget = false;
            let notMember = false;

            if (isCommunity && typeof s.groupFetchAllParticipating === 'function') {
                try {
                    const groups = await withTimeout(s.groupFetchAllParticipating(), 5000, 'Fetch groups');
                    for (const g of Object.values(groups || {})) {
                        if (g?.linkedParent === targetJid && g?.id && g.id !== targetJid) {
                            await withTimeout(s.groupLeave(g.id), 6000, 'Leave child group').catch(() => {});
                        }
                    }
                } catch (_) {}
            }

            try {
                await withTimeout(s.groupLeave(targetJid), 8000, 'Group leave timeout');
                leftTarget = true;
            } catch (err) {
                const msg = String(err?.message || err?.data || err || '');
                if (/not-found|404|not-authorized|not a participant|gone|410|item-not-found/i.test(msg)) {
                    notMember = true;
                }
            }

            if (leftTarget) success++;
            else if (notMember) already++;
            else failed++;
        }));
        if (i + BATCH < socks.length) await sleep(300);
    }

    return { total: socks.length, success, already, failed };
}

function summarizeClusterNodes(clusterResults, mode = 'join') {
    let cSessions = 0;
    let cSuccess = 0;
    let cAlready = 0;
    let cRequested = 0;
    let cFailed = 0;
    let nodesReached = 0;
    let nodesQueued = 0;

    const errorSummary = {};
    const items = Array.isArray(clusterResults) ? clusterResults : Object.values(clusterResults || {});
    for (const r of items) {
        if (!r || !r.ok || r.error) continue;
        const d = (r.data && typeof r.data === 'object') ? r.data : r;
        if (d.error) continue;
        nodesReached++;
        if (d.queued || d.accepted) {
            nodesQueued++;
            continue;
        }
        cSessions += Number(d.sessionsProcessed || 0);
        cSuccess += Number(d.success || 0);
        cAlready += Number(d.already || 0);
        cRequested += Number(d.requested || 0);
        cFailed += Number(d.failed || 0);
        if (d.errorCounts && typeof d.errorCounts === 'object') {
            for (const [k, v] of Object.entries(d.errorCounts)) {
                errorSummary[k] = (errorSummary[k] || 0) + Number(v || 0);
            }
        }
    }

    return { cSessions, cSuccess, cAlready, cRequested, cFailed, nodesReached, nodesQueued, errorSummary, mode };
}

async function joingcallCommand(sock, from, msg, args, isMasterOwner) {
    if (!isMasterOwner) {
        return sock.sendMessage(from, {
            text: '🔒 Yeh command sirf *Master Owner* ke liye hai! Normal users `.joingc <link>` se apna single bot join karwa sakte hain.'
        }, { quoted: msg });
    }

    const { code, jid } = parseGroupTargetInput(args, msg, from, false);
    if (!code) {
        const extraNote = jid ? '\n⚠️ Sirf `@g.us` JID se WhatsApp group join nahi ho sakta — invite link dein.' : '';
        return sock.sendMessage(from, {
            text:
                `👥 *MASS GROUP JOIN (ALL PAIRED SESSIONS)*\n\n` +
                `*Usage:*\n` +
                `• \`.joingcall https://chat.whatsapp.com/XXXXXX\`\n` +
                `• \`.gcfollow <group-link>\` ya kisi group link par reply karke \`.joingcall\`\n` +
                `• \`.joingc <group-link> -a -s\` (All servers & sessions)\n` +
                extraNote
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    const socks = getActiveSocks(sock);
    const meta = await resolveGroupMeta(socks, { jid, code }, false);

    const clusterPromise = clusterSync.broadcastToCluster('gcjoin', {
        code,
        jid: meta.jid,
        groupName: meta.subject
    }).catch(() => []);

    const localPromise = executeJoinAll(socks, code);
    const [localSettled, clusterSettled] = await Promise.allSettled([localPromise, clusterPromise]);

    const localStats = localSettled.status === 'fulfilled'
        ? localSettled.value
        : { total: socks.length, success: 0, already: 0, requested: 0, failed: socks.length };
    const clusterResults = clusterSettled.status === 'fulfilled' ? clusterSettled.value : [];
    const cStats = summarizeClusterNodes(clusterResults, 'join');

    const totalSessions = localStats.total + cStats.cSessions;
    const totalSuccess = localStats.success + cStats.cSuccess;
    const totalAlready = localStats.already + cStats.cAlready;
    const totalRequested = localStats.requested + cStats.cRequested;
    const totalFailed = localStats.failed + cStats.cFailed;

    const mergedErrors = { ...(localStats.errorCounts || {}) };
    for (const [k, v] of Object.entries(cStats.errorSummary || {})) {
        mergedErrors[k] = (mergedErrors[k] || 0) + v;
    }
    const topErrs = Object.entries(mergedErrors)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, v]) => `${k} (${v})`)
        .join(', ');

    await sock.sendMessage(from, { react: { text: (totalSuccess + totalAlready + totalRequested + cStats.nodesQueued) > 0 ? '✅' : '⚠️', key: msg.key } }).catch(() => {});

    return sock.sendMessage(from, {
        text:
            `╭━━━〔 👥 *MASS GROUP JOIN REPORT* 〕━━━┈⊷\n` +
            `┃ 📛 *Group:* ${meta.subject || 'WhatsApp Group'}\n` +
            (meta.jid ? `┃ 🆔 *JID:* \`${meta.jid}\`\n` : '') +
            `┃ 🔗 *Invite Code:* \`${code}\`\n` +
            `┃ 🖥️ *Cluster Nodes:* 1 Main + ${cStats.nodesReached} Remote\n` +
            `┃ 📱 *Total Sessions:* ${totalSessions}${cStats.nodesQueued ? ` (+${cStats.nodesQueued} servers finishing in background)` : ''}\n` +
            `┃\n` +
            `┃ ✅ *Joined Now:* ${totalSuccess}\n` +
            `┃ 📌 *Already Joined:* ${totalAlready}\n` +
            (totalRequested > 0 ? `┃ ⏳ *Approval Sent:* ${totalRequested}\n` : '') +
            `┃ ❌ *Failed:* ${totalFailed}\n` +
            (topErrs ? `┃ ⚠️ *Top Reasons:* ${topErrs}\n` : '') +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n` +
            `💡 *Tip:* Agar ghalti se join ho jaye to \`.leftgcall https://chat.whatsapp.com/${code}\` (ya group mein \`.leftgcall\`) se sab bots ek sath leave karwa sakte hain!`
    }, { quoted: msg });
}

async function leftgcallCommand(sock, from, msg, args, isMasterOwner) {
    if (!isMasterOwner) {
        return sock.sendMessage(from, {
            text: '🔒 Yeh command sirf *Master Owner* ke liye hai! Apni sirf ek session leave karwane ke liye `.leftgc` ya `.leftall` use karein.'
        }, { quoted: msg });
    }

    const parsed = parseGroupTargetInput(args, msg, from, true);
    if (!parsed.code && !parsed.jid) {
        return sock.sendMessage(from, {
            text:
                `🚪 *MASS GROUP LEAVE (ALL PAIRED SESSIONS)*\n\n` +
                `*Usage:*\n` +
                `• Us group ke andar likhein: \`.leftgcall\`\n` +
                `• Kisi bhi chat mein link dein: \`.leftgcall https://chat.whatsapp.com/XXXXXX\`\n` +
                `• Group JID ke sath: \`.leftgcall 120363xxxxxxx@g.us\`\n` +
                `• Ya: \`.leftgc <link> -a -s\` / \`.gcunfollow <link>\`\n\n` +
                `⚡ Sabhi servers ke tamam paired users sirf **usi ek target group** se leave ho jayenge!`
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    const socks = getActiveSocks(sock);
    const meta = await resolveGroupMeta(socks, { jid: parsed.jid, code: parsed.code }, true);

    if (!meta.jid && !parsed.code) {
        return sock.sendMessage(from, {
            text: '❌ Group JID resolve nahi ho saka! Group ke andar `.leftgcall` likhein ya `@g.us` JID dein.'
        }, { quoted: msg });
    }

    const clusterPromise = clusterSync.broadcastToCluster('gcleave', {
        jid: meta.jid,
        code: parsed.code,
        groupName: meta.subject,
        isCommunity: Boolean(meta.isCommunity)
    }).catch(() => []);

    const localPromise = meta.jid
        ? executeLeaveAll(socks, meta.jid, Boolean(meta.isCommunity))
        : Promise.resolve({ total: socks.length, success: 0, already: socks.length, failed: 0 });

    const [localSettled, clusterSettled] = await Promise.allSettled([localPromise, clusterPromise]);

    const localStats = localSettled.status === 'fulfilled'
        ? localSettled.value
        : { total: socks.length, success: 0, already: 0, failed: socks.length };
    const clusterResults = clusterSettled.status === 'fulfilled' ? clusterSettled.value : [];
    const cStats = summarizeClusterNodes(clusterResults, 'leave');

    const totalSessions = localStats.total + cStats.cSessions;
    const totalLeft = localStats.success + cStats.cSuccess;
    const totalNotInGroup = localStats.already + cStats.cAlready;
    const totalFailed = localStats.failed + cStats.cFailed;

    await sock.sendMessage(from, { react: { text: (totalLeft + totalNotInGroup + cStats.nodesQueued) > 0 ? '✅' : '⚠️', key: msg.key } }).catch(() => {});

    const ajgNote = meta.autoGroupCode
        ? `\n\n⚠️ *Notice:* Yeh group \`.ajg\` Auto-Join list mein save hai! Hamesha ke liye band karne ke liye \`.delajg ${meta.autoGroupCode}\` chalayein.`
        : '';

    return sock.sendMessage(from, {
        text:
            `╭━━━〔 🚪 *MASS GROUP LEAVE REPORT* 〕━━━┈⊷\n` +
            `┃ 📛 *Group:* ${meta.subject || 'Target Group'}\n` +
            (meta.jid ? `┃ 🆔 *JID:* \`${meta.jid}\`\n` : '') +
            `┃ 🖥️ *Cluster Nodes:* 1 Main + ${cStats.nodesReached} Remote\n` +
            `┃ 📱 *Total Sessions:* ${totalSessions}${cStats.nodesQueued ? ` (+${cStats.nodesQueued} queued nodes)` : ''}\n` +
            `┃\n` +
            `┃ 🚪 *Left Now:* ${totalLeft}\n` +
            `┃ ℹ️ *Not In Group / Already Left:* ${totalNotInGroup}\n` +
            `┃ ❌ *Failed:* ${totalFailed}\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷` +
            ajgNote
    }, { quoted: msg });
}

module.exports = {
    joingcallCommand,
    leftgcallCommand,
    executeJoinAll,
    executeLeaveAll,
    parseGroupTargetInput,
    resolveGroupMeta,
    stripAllSessionFlags
};
