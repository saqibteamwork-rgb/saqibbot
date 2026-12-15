'use strict';

/**
 * MR SAQIB MD :: MULTI-SERVER CLUSTER MESH SYNCHRONIZER
 * ============================================================================
 * Synchronizes actions and data in real-time across all 11 bot nodes:
 * - Railway (Master/Hub)
 * - Heroku Dynos s1 through s10 (Cluster Workers)
 *
 * Capabilities:
 * 1. Broadcasts .chfollow across all 11 servers simultaneously (Mass Follow).
 * 2. Broadcasts .chunfollow across all 11 servers.
 * 3. Broadcasts .setmenupic -g (Base64 image sync across all ephemeral dynos).
 * 4. Broadcasts Auto-Follow (.afc) & ARC Auto-Reacts (.achr) configuration updates.
 * 5. Background periodic sync to pull latest MongoDB changes without restart.
 * ============================================================================
 */

const crypto = require('crypto');
const axios = require('axios');
const fs = require('fs-extra');
const path = require('path');
const mongoSync = require('./mongoSync');

const LEGACY_LEAKED_CLUSTER_SECRET = 'saqib_cluster_secure_mesh_2026';
const DEFAULT_ROTATED_CLUSTER_SECRET = 'sigma_mesh_2026_7bfcb2d8488b98db67950d902acb5c4337a17c8717fe8d1e';
const _envClusterSecret = String(process.env.CLUSTER_SECRET || '').trim();
const CLUSTER_SECRET = (_envClusterSecret && _envClusterSecret !== LEGACY_LEAKED_CLUSTER_SECRET)
    ? _envClusterSecret
    : DEFAULT_ROTATED_CLUSTER_SECRET;

function getClusterSecretCandidates() {
    const raw = [
        process.env.CLUSTER_SECRET,
        process.env.MESH_CLUSTER_SECRET,
        process.env.WORKER_CLUSTER_SECRET,
        DEFAULT_ROTATED_CLUSTER_SECRET,
        ...(process.env.DISABLE_LEGACY_CLUSTER_SECRET === 'true' ? [] : [LEGACY_LEAKED_CLUSTER_SECRET])
    ];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
        const clean = String(item || '').trim();
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
        }
    }
    return out;
}

function timingSafeSecretMatch(provided, expected) {
    const a = crypto.createHash('sha256').update(String(provided || ''), 'utf8').digest();
    const b = crypto.createHash('sha256').update(String(expected || ''), 'utf8').digest();
    return crypto.timingSafeEqual(a, b);
}

function verifyClusterSecret(candidate) {
    const provided = String(candidate || '').trim();
    if (!provided) return false;
    let matched = false;
    for (const expected of getClusterSecretCandidates()) {
        if (timingSafeSecretMatch(provided, expected)) {
            matched = true;
        }
    }
    return matched;
}

async function postClusterActionWithFallback(url, bodyObj, timeoutMs = 10000) {
    const secrets = getClusterSecretCandidates();
    let lastErr = null;
    for (const secret of secrets) {
        try {
            return await axios.post(
                url,
                { ...bodyObj, secret },
                {
                    timeout: timeoutMs,
                    headers: {
                        'x-cluster-secret': secret,
                        'Content-Type': 'application/json'
                    }
                }
            );
        } catch (err) {
            lastErr = err;
            if (err?.response?.status === 401) {
                continue;
            }
            throw err;
        }
    }
    throw lastErr || new Error('Cluster authentication failed');
}
const recentClusterDispatches = new Map();
const recentClusterExecutions = new Map();

function markClusterDedup(map, key, ttlMs = 15000) {
    if (!key) return false;
    const now = Date.now();
    for (const [k, ts] of map.entries()) {
        if (now - ts > ttlMs) map.delete(k);
    }
    const prev = map.get(key);
    if (prev && (now - prev) < ttlMs) return true;
    if (map.size >= 300) {
        map.delete(map.keys().next().value);
    }
    map.set(key, now);
    return false;
}

const withClusterTimeout = (promise, ms = 3500) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
]);

const KNOWN_NODES = {
    s1: 'https://saqib-bot-v1-d3ecc6f0292e.herokuapp.com',
    s2: 'https://saqib-bot-s2-1cceb03e9698.herokuapp.com',
    s3: 'https://saqibbot3-bb2b46aa1cb4.herokuapp.com',
    s4: 'https://saqibot4-1469f73b3d77.herokuapp.com',
    s5: 'https://saqibbot5-5ffa090fe31f.herokuapp.com',
    s6: 'https://saqibot6-061b6d17645d.herokuapp.com',
    s7: 'https://saqibot7-b9d00e67a587.herokuapp.com',
    s8: 'https://saqibbot8-f10fafc8b934.herokuapp.com',
    s9: 'https://saqibbot9-bebb531508e3.herokuapp.com',
    s10: 'https://saqibot10-d27e9f3ad01e.herokuapp.com',
    s11: 'https://saqibbot11-815563078799.herokuapp.com',
    s12: 'https://saqibbot12-2fb338ff529a.herokuapp.com',
    s13: 'https://saqibot13-392b066b37a5.herokuapp.com',
    s14: 'https://saqibbot14-d84e8d59500a.herokuapp.com',
    s16: 'https://saqibbot16-b071c813d801.herokuapp.com',
    s17: 'https://saqibot17-a471970ef223.herokuapp.com',
    s18: 'https://saqibbot18-45854000f60b.herokuapp.com',
    s19: 'https://saqibbot19-bb306a89a5f4.herokuapp.com',
    s20: 'https://saqibbot20-317bb68e4db0.herokuapp.com',
    s21: 'https://saqibbot21-ac7859f5f0fb.herokuapp.com',
    s21b: 'https://saqibot21-0b44cf00a75a.herokuapp.com',
    s22: 'https://saqibbot22-9318c2de0250.herokuapp.com',
    s23: 'https://saqibot23-1f4bec48d0f2.herokuapp.com',
    s25: 'https://saqibbot25-46c4cf949a77.herokuapp.com',
    s25b: 'https://saqibot25-0974df36edd8.herokuapp.com',
    s26: 'https://saqibot26-69a8011cc819.herokuapp.com',
    s27: 'https://saqibot27-1c1d295781fa.herokuapp.com',
    s28: 'https://saqibbot28-658e7de676c8.herokuapp.com',
    s29: 'https://saqibot29-94eae3596692.herokuapp.com',
    s30: 'https://saqibot30-e89854c3fef2.herokuapp.com',
    s32: 'https://saqibot32-daa98fd51f65.herokuapp.com',
    s33: 'https://saqibot33-454998cdc49b.herokuapp.com',
    s34: 'https://saqibot34-88b9afd45ae5.herokuapp.com',
    s35: 'https://saqibot35-b5a65594dc78.herokuapp.com',
    s36: 'https://saqibot36-822da6a7cddd.herokuapp.com',
    s37: 'https://saqibot37-46d3819a472c.herokuapp.com',
    s38: 'https://saqibot38-520caade1fd3.herokuapp.com',
    s39: 'https://saqibot39-6fa296b89e98.herokuapp.com',
    s40: 'https://saqibot40-d19a79bf6170.herokuapp.com',
    s41: 'https://saqibbot41-fd5991fd6038.herokuapp.com',
    s42: 'https://saqibbot42-18e1d04afef3.herokuapp.com',
    s43: 'https://saqibot43-4ac9ae252f6b.herokuapp.com',
    s44: 'https://saqibobot44-6379b396e027.herokuapp.com',
    s45: 'https://saqibot45-4fee2ad8369c.herokuapp.com',
    s46: 'https://saqibbt46-3c399938d5a6.herokuapp.com',
    s47: 'https://saqibot47-6f2e03e874fc.herokuapp.com',
    s48: 'https://saqibot48-ac004fb8d44b.herokuapp.com',
    s49: 'https://saqibot49-e792da7c6864.herokuapp.com',
    s50: 'https://saqibot50-d29d71852e9a.herokuapp.com',
    railway: 'https://web-production-08da5300.up.railway.app'
};

const DATA_DIR = path.join(__dirname, '..', 'data');
const MENU_PICS_DIR = path.join(DATA_DIR, 'menu_pics');
const MINI_NODES_FILE = path.join(DATA_DIR, 'mini_cluster_nodes.json');

const DEFAULT_MINI_NODES = [
    'https://sigmaminibot-8fdafb0f00ef.herokuapp.com',
    'https://sigmamd1-e9ba2ddb7952.herokuapp.com',
    'https://sigmamd2-dac52d0ec315.herokuapp.com',
    'https://sigmamd3-742ea8059ac5.herokuapp.com',
    'https://sigmamd4-3210191dd5b7.herokuapp.com',
    'https://sigmamd5-eeb628662210.herokuapp.com',
    'https://sigmamd6-d1980316af94.herokuapp.com',
    'https://sigmamd7-ac6c1ce80134.herokuapp.com',
    'https://sigmamd8-5a26c622514b.herokuapp.com',
    'https://saqibmd9-ce63fbf0652a.herokuapp.com',
    'https://saqibmd10-576e7bfc2db7.herokuapp.com',
    'https://sigmamd11-da6327734ba1.herokuapp.com',
    'https://sihmdmd12-f8ea58cbb097.herokuapp.com',
    'https://sigmamd13-2486f545961f.herokuapp.com',
    'https://sigmmd14-8543a0648b86.herokuapp.com',
    'https://saqibmd15-628cabe638c0.herokuapp.com',
    'https://sigmamd16-c00d15ff8c04.herokuapp.com',
    'https://sigmamd17-84dcd8aa20f4.herokuapp.com',
    'https://sigmamd18-f07152e853b0.herokuapp.com',
    'https://sigmamd19-d0a4e0873c5a.herokuapp.com',
    'https://sigmamd20-a30563efa030.herokuapp.com',
    'https://sigmamd21-1624ab74c49d.herokuapp.com',
    'https://sigmamd22-06b51f5e22f3.herokuapp.com',
    'https://sigmamd23-a0cf0f49bfe6.herokuapp.com',
    'https://sigmamd24-df0e0cd41a90.herokuapp.com',
    'https://sigmamd26-8fbba774768e.herokuapp.com',
    'https://sigdmamd28-bfcf8eb47785.herokuapp.com',
    'https://sigmamd29-342173701de1.herokuapp.com',
    'https://sigmamd31-123bd320243d.herokuapp.com',
    'https://sigmamd32-79bf05309902.herokuapp.com',
    'https://sigmamd33-b2b8ac742fde.herokuapp.com',
    'https://sigmamd34-1a7d6d9adc67.herokuapp.com',
    'https://sigmamd35-ccd293d26124.herokuapp.com',
    'https://sigmamd36-5d667dc537b4.herokuapp.com',
    'https://sigmamd37-0d3b69534d8f.herokuapp.com',
    'https://sigmamd38-17bd7878d5bc.herokuapp.com',
    'https://sigmamd39-54eb87ce8621.herokuapp.com',
    'https://sigmamd40-77197bfe2b35.herokuapp.com',
    'https://sigmamd41-dfd45b8b4c7d.herokuapp.com',
    'https://sigmamd42-13c05d5afc0d.herokuapp.com',
    'https://sigmamd43-356352989436.herokuapp.com',
    'https://sigmamd44-431f0bd71f44.herokuapp.com',
    'https://sigmamd45-a1e9b0757f35.herokuapp.com',
    'https://sigmamd46-18b99224a47a.herokuapp.com',
    'https://sigmamd47-fb9e6d519a8a.herokuapp.com',
    'https://sigmamd48-b45b068f427e.herokuapp.com',
    'https://sigmamd49-f714511a36d2.herokuapp.com',
    'https://sigmamd50-06dc42b24bb8.herokuapp.com',
    'https://sigmamd51-984ec2d4aaf1.herokuapp.com',
    'https://sigmamd52-f7865344e529.herokuapp.com',
    'https://sigmamd53-65fe9c5ee9d2.herokuapp.com',
    'https://sigmamd54-3adc32316bf4.herokuapp.com',
    'https://sigmamd55-27e211c997e6.herokuapp.com',
    'https://sigmamd56-7e251e0f1b37.herokuapp.com',
    'https://sigmamd57-f27de90cd113.herokuapp.com',
    'https://sigmamd58-cc09f9c83439.herokuapp.com',
    'https://sigmamd59-c7133d7086ff.herokuapp.com',
    'https://sigmamd60-1746f6049147.herokuapp.com',
    'https://sigmamd61-aaa1aa4527f6.herokuapp.com',
    'https://sigmamd62-64e76cc30b0b.herokuapp.com',
    'https://sigmamd63-b010115edca4.herokuapp.com',
    'https://sigmamd64-93133b9588ee.herokuapp.com',
    'https://sigmamd65-513396346c4e.herokuapp.com',
    'https://sigmamd66-7b94c0539741.herokuapp.com',
    'https://sigmamd67-4f50f82a3fd4.herokuapp.com',
    'https://sigmamd68-6816e1221d4d.herokuapp.com',
    'https://sigmamd69-1d5853f024c4.herokuapp.com',
    'https://sigmamd70-4154ec3e8689.herokuapp.com',
    'https://sigmamd71-cf999c1c8433.herokuapp.com',
    'https://sigmamd72-82238b21833d.herokuapp.com',
    'https://sigmamd73-c0e11a9200b5.herokuapp.com',
    'https://sigmamd74-98481a8e11e7.herokuapp.com',
    'https://sigmamd75-867a657849c4.herokuapp.com',
    'https://sigmamd76-46d3ed79badd.herokuapp.com'
];
const dynamicMiniNodes = new Set();

function normalizeMiniNodeUrl(url) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[A-Za-z0-9.-]+/i.test(clean)) return '';
    if (/^(https?:\/\/)?(localhost|127\.0\.0\.1)/i.test(clean)) return '';
    return clean;
}

function getMiniBotNodes() {
    const seen = new Set();
    const out = [];
    const pushUrl = (raw) => {
        const clean = normalizeMiniNodeUrl(raw);
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
        }
    };

    const envList = String(process.env.MINI_CLUSTER_NODES || process.env.MINI_BOT_NODES || '').split(/[\s,]+/).filter(Boolean);
    envList.forEach(pushUrl);
    if (process.env.MINI_BACKEND_URL) pushUrl(process.env.MINI_BACKEND_URL);
    DEFAULT_MINI_NODES.forEach(pushUrl);

    try {
        if (fs.existsSync(MINI_NODES_FILE)) {
            const disk = fs.readJsonSync(MINI_NODES_FILE);
            if (Array.isArray(disk?.nodes)) disk.nodes.forEach(pushUrl);
        }
    } catch (_) {}

    for (const u of dynamicMiniNodes) pushUrl(u);
    return out;
}

function registerMiniBotNode(url) {
    const clean = normalizeMiniNodeUrl(url);
    if (!clean) return { added: false, nodes: getMiniBotNodes() };
    const existing = getMiniBotNodes();
    const added = !existing.includes(clean);
    dynamicMiniNodes.add(clean);
    if (added) {
        const nextNodes = Array.from(new Set([...existing, clean]));
        try {
            fs.ensureDirSync(DATA_DIR);
            const payload = { nodes: nextNodes, updatedAt: Date.now() };
            fs.writeJsonSync(MINI_NODES_FILE, payload, { spaces: 2 });
            mongoSync.pushToMongo('mini_cluster_nodes', payload, 200);
        } catch (_) {}
        return { added: true, nodes: nextNodes };
    }
    return { added: false, nodes: existing };
}

/**
 * Get current server's node ID to avoid sending webhook to self
 */
function getCurrentNodeId() {
    return mongoSync.getNodeId() || 'default';
}

function getTargetPool() {
    const pool = { ...KNOWN_NODES };
    const seenUrls = new Set(Object.values(pool).map((u) => String(u).replace(/\/+$/, '')));

    const envMain = String(process.env.MAIN_CLUSTER_NODES || process.env.CLUSTER_NODES || '').split(/[\s,]+/).filter(Boolean);
    envMain.forEach((rawUrl, idx) => {
        const clean = normalizeMiniNodeUrl(rawUrl);
        if (clean && !seenUrls.has(clean)) {
            seenUrls.add(clean);
            const slug = clean.replace(/^https?:\/\//i, '').split('/')[0].split('.')[0].replace(/[^a-z0-9_-]/gi, '').toLowerCase() || `main_${idx + 1}`;
            pool[slug] = clean;
        }
    });

    const miniNodes = getMiniBotNodes();
    miniNodes.forEach((u, idx) => {
        if (!seenUrls.has(u)) {
            seenUrls.add(u);
            pool[`mini_${idx + 1}`] = u;
        }
    });
    return pool;
}

/**
 * Broadcast an action payload to all other cluster nodes in clean concurrency batches (scales to 120–200+ servers)
 */
async function broadcastToCluster(action, payload = {}) {
    if (action === 'chreact' || action === 'chvote') {
        const targetId = payload?.jid || payload?.code || '';
        const extra = action === 'chvote'
            ? (payload?.optHashHex || payload?.selectedOptionName || payload?.optionIndexOrName || '1')
            : '';
        const dedupeKey = `${action}:${targetId}:${payload?.serverId || ''}:${extra}`;
        if (markClusterDedup(recentClusterDispatches, dedupeKey, 12000)) {
            return [{ ok: true, deduplicated: true }];
        }
    }

    const currentNode = getCurrentNodeId();
    const targetPool = getTargetPool();
    const targets = Object.entries(targetPool).filter(([nodeId]) => nodeId !== currentNode);
    const isGroupBulk = (action === 'gcjoin' || action === 'gcleave' || action === 'owner_report');
    const timeoutMs = (action === 'owner_report') ? 12000 : (isGroupBulk ? 25000 : 12000);
    const BATCH_SIZE = (action === 'owner_report') ? 50 : (isGroupBulk ? 10 : 50);
    const flatResults = [];

    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        const batch = targets.slice(i, i + BATCH_SIZE);
        const batchRes = await Promise.allSettled(
            batch.map(([nodeId, baseUrl], idxInBatch) =>
                postClusterActionWithFallback(
                    `${baseUrl}/api/cluster-action`,
                    {
                        action,
                        fromNode: currentNode,
                        payload: isGroupBulk
                            ? { ...payload, staggerMs: idxInBatch * 650 + Math.floor(Math.random() * 800) }
                            : payload,
                        timestamp: Date.now()
                    },
                    timeoutMs
                ).then(res => ({
                    nodeId,
                    ok: true,
                    data: res.data
                })).catch(err => ({
                    nodeId,
                    ok: false,
                    error: err.response?.data?.error || err.message
                }))
            )
        );
        for (const r of batchRes) {
            flatResults.push(r.value || { ok: false, error: 'Unknown' });
        }
        if (isGroupBulk && i + BATCH_SIZE < targets.length) {
            await new Promise((r) => setTimeout(r, 2000));
        }
    }

    return flatResults;
}

/**
 * Handle incoming cluster action received from another node
 */
async function handleIncomingClusterAction(body, appLocals = {}) {
    const { action, secret, payload, fromNode } = body || {};

    if (!verifyClusterSecret(secret)) {
        throw new Error('Unauthorized cluster secret');
    }

    // console.log(`🛰️ [Cluster Action] Received "${action}" from Node "${fromNode}"`);

    switch (action) {
        case 'owner_report': {
            try {
                const { getReportWorkers, fireUserWorkers, fireChannelWorkers, resolveChannelJid, normalizeTarget } = require('../commands/onwnerbanned');
                const kind = payload?.kind === 'channel' ? 'channel' : 'user';
                const workers = getReportWorkers();
                if (!workers.length) {
                    return { nodeId: getCurrentNodeId(), ok: false, success: 0, failed: 0, blocked: 0, error: 'No active workers' };
                }
                const targetJid = kind === 'channel'
                    ? await resolveChannelJid(workers[0].sock, payload?.target)
                    : normalizeTarget(payload?.target);
                if (!targetJid) {
                    return { nodeId: getCurrentNodeId(), ok: false, success: 0, failed: 0, blocked: 0, error: 'Invalid target' };
                }

                const dedupeKey = `owner_report:${kind}:${targetJid}:${payload?.roundTag || ''}`;
                if (payload?.roundTag && markClusterDedup(recentClusterExecutions, dedupeKey, 15000)) {
                    return { nodeId: getCurrentNodeId(), ok: true, deduplicated: true, target: targetJid };
                }

                const qty = Math.min(25, Math.max(1, parseInt(payload?.quantity, 10) || 1));
                const delayMs = Number(payload?.delayMs) >= 300 ? Number(payload.delayMs) : 1200;
                const delayRange = { min: delayMs, max: delayMs + 600 };
                const realKeys = Array.isArray(payload?.realKeys) ? payload.realKeys : null;
                const shouldBlock = payload?.block !== false;
                const initialDelay = payload?.staggerMs > 0 ? Math.min(payload.staggerMs, 2500) : 0;

                // Queue smoothly in background like chvote so HTTP never times out across multi-session clusters
                setImmediate(async () => {
                    try {
                        if (initialDelay > 0) await new Promise((r) => setTimeout(r, initialDelay));
                        if (kind === 'channel') {
                            await fireChannelWorkers(workers, targetJid, qty, delayRange);
                        } else {
                            await fireUserWorkers(workers, targetJid, qty, delayRange, realKeys, { block: shouldBlock });
                        }
                    } catch (err) {
                        console.error('[Cluster OwnerReport Background Error]:', err.message);
                    }
                });

                return {
                    nodeId: getCurrentNodeId(),
                    ok: true,
                    queued: true,
                    workers: workers.length,
                    block: shouldBlock && kind !== 'channel',
                    target: targetJid
                };
            } catch (e) {
                return { nodeId: getCurrentNodeId(), ok: false, success: 0, failed: 0, blocked: 0, error: e.message };
            }
        }

        case 'chfollow': {
            const jid = await resolveNumericNewsletterJid(payload?.jid, payload?.code || payload?.input);
            if (!jid) throw new Error('Missing channel JID');

            let activeSocks = [];
            try {
                activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || [];
            } catch (_) {}

            let success = 0;
            let already = 0;
            let failed = 0;

            for (let i = 0; i < activeSocks.length; i++) {
                const s = activeSocks[i];
                let isFollowed = false;
                let isAlready = false;

                // Smart Retry Engine: Try up to 2 times with backoff
                for (let attempt = 1; attempt <= 2; attempt++) {
                    try {
                        if (typeof s.newsletterFollow === 'function') {
                            await s.newsletterFollow(jid);
                            isFollowed = true;
                            break;
                        }
                    } catch (err) {
                        const msg = String(err?.message || err).toLowerCase();
                        if (
                            msg.includes('409') ||
                            msg.includes('already') ||
                            msg.includes('conflict') ||
                            msg.includes('subscribed') ||
                            msg.includes('duplicate') ||
                            msg.includes('member')
                        ) {
                            isAlready = true;
                            break;
                        }
                        if (attempt < 2) {
                            await new Promise(r => setTimeout(r, 1200));
                        }
                    }
                }

                if (isFollowed) {
                    success++;
                } else if (isAlready) {
                    already++;
                } else {
                    failed++;
                }

                // Smooth delay between sessions to prevent rate-limit
                if (i < activeSocks.length - 1) {
                    await new Promise(r => setTimeout(r, 1500));
                }
            }

            return {
                nodeId: getCurrentNodeId(),
                sessionsProcessed: activeSocks.length,
                success,
                already,
                failed
            };
        }

        case 'chunfollow': {
            const jid = await resolveNumericNewsletterJid(payload?.jid, payload?.code || payload?.input);
            if (!jid) throw new Error('Missing channel JID');

            let activeSocks = [];
            try {
                activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || [];
            } catch (_) {}

            let success = 0;
            let failed = 0;

            for (let i = 0; i < activeSocks.length; i++) {
                const s = activeSocks[i];
                let isDone = false;

                for (let attempt = 1; attempt <= 2; attempt++) {
                    try {
                        if (typeof s.newsletterUnfollow === 'function') {
                            await s.newsletterUnfollow(jid);
                            isDone = true;
                            break;
                        }
                    } catch (err) {
                        if (attempt < 2) {
                            await new Promise(r => setTimeout(r, 1200));
                        }
                    }
                }

                if (isDone) success++;
                else failed++;

                if (i < activeSocks.length - 1) {
                    await new Promise(r => setTimeout(r, 1500));
                }
            }

            return {
                nodeId: getCurrentNodeId(),
                sessionsProcessed: activeSocks.length,
                success,
                failed
            };
        }

        case 'chreact': {
            const { jid, code, serverId, emojiPool, customEmojis, hasCustomEmoji, emoji } = payload || {};
            if ((!jid && !code) || !serverId) throw new Error('Missing channel reaction target parameters');

            setImmediate(() => {
                executeSmoothClusterReactions(jid, serverId, { code, emojiPool, customEmojis, hasCustomEmoji, emoji })
                    .catch(e => console.error('[Cluster Chreact Background Error]:', e.message));
            });

            return {
                nodeId: getCurrentNodeId(),
                queued: true,
                target: `${jid || code}/${serverId}`
            };
        }

        case 'chvote': {
            const { jid, code, serverId, optionIndexOrName, selectedOptionName, optionsList, optHashHex, pollResolved } = payload || {};
            if ((!jid && !code) || !serverId) throw new Error('Missing channel vote target parameters');

            setImmediate(() => {
                executeSmoothClusterVotes(jid, serverId, {
                    code,
                    optionIndexOrName,
                    selectedOptionName,
                    optionsList,
                    optHashHex,
                    pollResolved
                }).catch(e => console.error('[Cluster Chvote Background Error]:', e.message));
            });

            return {
                nodeId: getCurrentNodeId(),
                queued: true,
                target: `${jid || code}/${serverId}`
            };
        }

        case 'gcjoin': {
            const { code, staggerMs } = payload || {};
            if (!code) throw new Error('Missing group invite code');
            const channelHub = require('./channelHub');
            const socks = [];
            const seenDigits = new Set();
            const pushSock = (s) => {
                if (!s || !s.user) return;
                const d = channelHub.accountOf(s) || String(socks.length);
                if (!seenDigits.has(d) && channelHub.isOpen(s)) {
                    seenDigits.add(d);
                    socks.push(s);
                }
            };
            try { for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) pushSock(s); } catch (_) {}
            if (appLocals?.sessions) {
                const vals = appLocals.sessions instanceof Map ? appLocals.sessions.values() : Object.values(appLocals.sessions);
                for (const v of vals) if (v?.sock) pushSock(v.sock);
            }
            if (!socks.length) {
                return { nodeId: getCurrentNodeId(), sessionsProcessed: 0, success: 0, already: 0, requested: 0, failed: 0 };
            }
            const { executeJoinAll } = require('../commands/gcfollow');
            const initialDelayMs = Number.isFinite(Number(staggerMs)) ? Number(staggerMs) : Math.floor(Math.random() * 2500);
            const stats = await executeJoinAll(socks, code, { initialDelayMs });
            return {
                nodeId: getCurrentNodeId(),
                sessionsProcessed: stats.total,
                success: stats.success,
                already: stats.already,
                requested: stats.requested,
                failed: stats.failed,
                errorCounts: stats.errorCounts || {},
                code
            };
        }

        case 'gcleave': {
            const { jid, code, isCommunity } = payload || {};
            const activeMap = globalThis.ProBoySessionManager?.getActiveSocks?.() || new Map();
            const socks = Array.from(activeMap.values()).filter(s => s && s.user);
            if (!socks.length) {
                return { nodeId: getCurrentNodeId(), sessionsProcessed: 0, success: 0, already: 0, failed: 0 };
            }
            const { resolveGroupMeta, executeLeaveAll } = require('../commands/gcfollow');
            let targetJid = jid;
            let communityFlag = Boolean(isCommunity);
            if (!targetJid && code) {
                const meta = await resolveGroupMeta(socks, { jid: null, code }, false);
                targetJid = meta?.jid;
                if (meta?.isCommunity) communityFlag = true;
            }
            if (!targetJid) {
                return { nodeId: getCurrentNodeId(), sessionsProcessed: socks.length, success: 0, already: 0, failed: socks.length };
            }
            const stats = await executeLeaveAll(socks, targetJid, communityFlag);
            return {
                nodeId: getCurrentNodeId(),
                sessionsProcessed: stats.total,
                success: stats.success,
                already: stats.already,
                failed: stats.failed,
                jid: targetJid
            };
        }

        case 'resolve_group': {
            const { code } = payload || {};
            if (!code) return { ok: false, error: 'Missing group code' };
            const activeMap = globalThis.ProBoySessionManager?.getActiveSocks?.() || new Map();
            const socks = Array.from(activeMap.values()).filter(s => s && s.user);
            if (!socks.length) return { ok: false };
            const { resolveGroupMeta } = require('../commands/gcfollow');
            const meta = await resolveGroupMeta(socks, { jid: null, code }, false);
            if (meta?.jid) {
                return { ok: true, nodeId: getCurrentNodeId(), jid: meta.jid, subject: meta.subject, isCommunity: Boolean(meta.isCommunity) };
            }
            return { ok: false, nodeId: getCurrentNodeId() };
        }

        case 'resolve_poll': {
            const { jid, serverId, code } = payload || {};
            if ((!jid && !code) || !serverId) throw new Error('Missing poll lookup parameters');
            // Support in-chat Group/DM poll lookup (returns cached options + secretBase64 across servers)
            if (!code && jid && !String(jid).endsWith('@newsletter')) {
                try {
                    const pollStore = require('./pollStore');
                    const foundChatPoll = await (pollStore.getPollAsync ? pollStore.getPollAsync(serverId, jid) : Promise.resolve(pollStore.getPoll(serverId, jid))).catch(() => null);
                    if (foundChatPoll && (foundChatPoll.options?.length || foundChatPoll.secretBase64)) {
                        return {
                            ok: true,
                            jid,
                            name: foundChatPoll.name || 'Poll',
                            options: foundChatPoll.options || [],
                            secretBase64: foundChatPoll.secretBase64 || null
                        };
                    }
                } catch {}
                return { ok: false, error: 'In-chat poll not cached on this node' };
            }
            const targetJid = await resolveNumericNewsletterJid(jid, code);
            if (!targetJid) return { ok: false, error: 'Could not resolve channel JID' };
            const found = await resolveChannelPollLocally(targetJid, serverId);
            if (found?.options?.length) {
                return { ok: true, jid: targetJid, name: found.name || 'Channel Poll', options: found.options };
            }
            return { ok: false, error: 'Poll options not found on this node' };
        }

        case 'setmenupic': {
            const { imageBase64 } = payload || {};
            if (!imageBase64) throw new Error('Missing imageBase64');

            fs.ensureDirSync(MENU_PICS_DIR);
            const globalPicPath = path.join(MENU_PICS_DIR, 'global_default.jpg');
            const buffer = Buffer.from(imageBase64, 'base64');
            await fs.writeFile(globalPicPath, buffer);

            const botData = appLocals.botData;
            if (botData) {
                if (!botData.globalSettings) botData.globalSettings = {};
                botData.globalSettings.menuImage = globalPicPath;
                botData.globalSettings.menuImageBase64 = imageBase64;
                if (typeof appLocals.saveBotData === 'function') {
                    appLocals.saveBotData();
                }
            }

            return {
                nodeId: getCurrentNodeId(),
                applied: true,
                path: globalPicPath
            };
        }

        case 'sync_auto_follow': {
            try {
                const autoFollowManager = require('./autoFollowManager');
                const autoFollowFile = path.join(DATA_DIR, 'auto_follow.json');
                let targetData = payload?.data || null;

                if (!targetData && (payload?.action === 'add' || payload?.action === 'del' || payload?.channel?.jid)) {
                    const current = autoFollowManager.loadAutoFollowData();
                    current.channels = current.channels || {};
                    if (payload.action === 'del') {
                        const delJid = payload.jid || payload.channel?.jid;
                        if (delJid && current.channels[delJid] && !current.channels[delJid].isOfficial) {
                            delete current.channels[delJid];
                        }
                    } else if (payload.channel?.jid && /^\d{8,}@newsletter$/.test(String(payload.channel.jid).trim())) {
                        const cleanJid = String(payload.channel.jid).trim();
                        const chAddedBy = String(payload.channel.addedBy || '').trim();
                        if (chAddedBy && chAddedBy !== 'MR SAQIB') {
                            return { nodeId: getCurrentNodeId(), synced: false, error: 'Rejected non-master auto_follow channel' };
                        }
                        current.channels[cleanJid] = {
                            ...(current.channels[cleanJid] || {}),
                            jid: cleanJid,
                            name: payload.channel.name || 'WhatsApp Channel',
                            link: payload.channel.link || '',
                            code: payload.channel.code || '',
                            addedBy: chAddedBy || 'MR SAQIB',
                            addedAt: payload.channel.addedAt || Date.now()
                        };
                    }
                    current.updatedAt = Date.now();
                    targetData = current;
                } else if (!targetData) {
                    targetData = await mongoSync.pullFromMongo('auto_follow');
                }

                if (targetData && targetData.channels && typeof targetData.channels === 'object') {
                    const sanitizedChannels = {};
                    for (const [k, v] of Object.entries(targetData.channels)) {
                        const cleanK = String(k).trim();
                        if (/^\d{8,}@newsletter$/.test(cleanK) && v && typeof v === 'object' && !autoFollowManager.isRemovedAutoFollowChannel(cleanK, v)) {
                            sanitizedChannels[cleanK] = v;
                        }
                    }
                    targetData = { ...targetData, channels: sanitizedChannels };
                    fs.ensureDirSync(DATA_DIR);
                    fs.writeJsonSync(autoFollowFile, targetData, { spaces: 2 });
                    autoFollowManager.loadAutoFollowData();
                }

                // Background follow without blocking HTTP response or re-broadcasting
                if (payload?.forceSync || payload?.channel?.jid) {
                    autoFollowManager.clearFollowedCache?.(payload?.channel?.jid || null);
                }
                const sessions = global.ProBoySessionManager?.getSessions?.() || {};
                autoFollowManager.onAllSessionsCheck(sessions).catch(() => {});

                return {
                    nodeId: getCurrentNodeId(),
                    synced: true
                };
            } catch (e) {
                return { nodeId: getCurrentNodeId(), synced: false, error: e.message };
            }
        }

        case 'sync_auto_group': {
            try {
                const autoGroupManager = require('./autoGroupManager');
                let targetData = payload?.data || null;
                if (!targetData) {
                    targetData = await mongoSync.pullFromMongo('auto_group');
                }
                if (targetData) {
                    const autoGroupFile = path.join(DATA_DIR, 'auto_group.json');
                    fs.writeJsonSync(autoGroupFile, targetData, { spaces: 2 });
                    autoGroupManager.loadAutoGroupData();
                }
                return { nodeId: getCurrentNodeId(), synced: true };
            } catch (e) {
                return { nodeId: getCurrentNodeId(), synced: false, error: e.message };
            }
        }

        case 'sync_channel_arc': {
            try {
                const channelMenuCmds = require('../commands/channelMenuCommands');
                let targetData = payload?.data || null;

                if (!targetData && (payload?.op === 'add' || payload?.op === 'del' || payload?.op === 'toggle' || payload?.channel?.jid)) {
                    const current = channelMenuCmds.loadArcData();
                    current.channels = current.channels || {};
                    current.deletedChannels = current.deletedChannels || {};

                    if (payload.op === 'del' && payload.jid) {
                        delete current.channels[payload.jid];
                        current.deletedChannels[payload.jid] = Date.now();
                    } else if (payload.op === 'toggle' && payload.jid && current.channels[payload.jid]) {
                        current.channels[payload.jid].enabled = Boolean(payload.enabled);
                    } else if (payload.channel?.jid) {
                        const jid = payload.channel.jid;
                        delete current.deletedChannels[jid];
                        current.channels[jid] = {
                            ...(current.channels[jid] || {}),
                            jid,
                            name: payload.channel.name || 'WhatsApp Channel',
                            link: payload.channel.link || '',
                            invite: payload.channel.invite || '',
                            emojis: Array.isArray(payload.channel.emojis) && payload.channel.emojis.length ? payload.channel.emojis : ['❤️', '🔥', '👍'],
                            enabled: payload.channel.enabled !== false,
                            addedBy: payload.channel.addedBy || '',
                            isMaster: Boolean(payload.channel.isMaster),
                            addedAt: payload.channel.addedAt || Date.now()
                        };
                    }
                    current.updatedAt = Date.now();
                    targetData = current;
                } else if (!targetData) {
                    targetData = await mongoSync.pullFromMongo('channel_arc');
                }

                if (targetData) {
                    // Save locally + MongoDB with skipBroadcast = true to prevent webhook loop storms!
                    channelMenuCmds.saveArcData(targetData, true);
                    const sessions = global.ProBoySessionManager?.getSessions?.() || {};
                    for (const sess of Object.values(sessions)) {
                        const s = sess?.sock;
                        if (s && s.user && typeof s.subscribeNewsletterUpdates === 'function') {
                            for (const [jid, chConf] of Object.entries(targetData.channels || {})) {
                                const addedBy = String(chConf?.addedBy || '').trim();
                                const isMasterArc = !addedBy || addedBy === 'MR SAQIB' || chConf?.isMaster === true || chConf?.isOfficial === true;
                                if (isMasterArc) {
                                    s.newsletterFollow?.(jid).catch(() => {});
                                }
                                s.subscribeNewsletterUpdates(jid).catch(() => {});
                            }
                        }
                    }
                }

                return { nodeId: getCurrentNodeId(), synced: true };
            } catch (e) {
                return { nodeId: getCurrentNodeId(), synced: false, error: e.message };
            }
        }

        case 'register_mini_node': {
            const resInfo = registerMiniBotNode(payload?.url);
            return { nodeId: getCurrentNodeId(), ok: true, added: resInfo.added, totalMiniNodes: resInfo.nodes.length };
        }

        case 'sync_bot_data': {
            try {
                const cloudData = await mongoSync.pullFromMongo('bot_data');
                if (cloudData && appLocals.botData) {
                    Object.assign(appLocals.botData, cloudData);
                    // Ensure global default image is restored if Base64 present
                    if (cloudData.globalSettings?.menuImageBase64) {
                        fs.ensureDirSync(MENU_PICS_DIR);
                        const globalPicPath = path.join(MENU_PICS_DIR, 'global_default.jpg');
                        if (!fs.existsSync(globalPicPath)) {
                            fs.writeFileSync(globalPicPath, Buffer.from(cloudData.globalSettings.menuImageBase64, 'base64'));
                            appLocals.botData.globalSettings.menuImage = globalPicPath;
                        }
                    }
                }
                return { nodeId: getCurrentNodeId(), synced: true };
            } catch (e) {
                return { nodeId: getCurrentNodeId(), synced: false, error: e.message };
            }
        }

        case 'resolve_channel': {
            const { code } = payload || {};
            if (!code) throw new Error('Missing invite code');

            // 1. Fast Cache Check first (0ms)
            try {
                const { resolvedCache } = require('./channelResolver');
                if (resolvedCache && (resolvedCache.has(code) || resolvedCache.has(code.toLowerCase()))) {
                    const c = resolvedCache.get(code) || resolvedCache.get(code.toLowerCase());
                    if (c && c.jid) {
                        return {
                            ok: true,
                            jid: c.jid,
                            name: c.name || 'WhatsApp Channel',
                            subscribers: c.followers || null,
                            source: 'cached_node'
                        };
                    }
                }
            } catch (_) {}

            // 2. Fast check local database files (channels_v1.json, channel_arc.json) (0ms)
            try {
                const fs = require('fs-extra');
                const path = require('path');
                const v1File = path.join(__dirname, '..', 'database', 'channels_v1.json');
                if (fs.existsSync(v1File)) {
                    const v1 = fs.readJsonSync(v1File) || {};
                    for (const ch of Object.values(v1.channels || {})) {
                        if (ch && ch.jid && (ch.invite === code || (ch.link && ch.link.includes(code)))) {
                            return {
                                ok: true,
                                jid: ch.jid,
                                name: ch.name || 'WhatsApp Channel',
                                subscribers: ch.subscribers || null,
                                source: 'channels_v1_db'
                            };
                        }
                    }
                }
                const arcFile = path.join(__dirname, '..', 'data', 'channel_arc.json');
                if (fs.existsSync(arcFile)) {
                    const arc = fs.readJsonSync(arcFile) || {};
                    for (const ch of Object.values(arc.channels || {})) {
                        if (ch && ch.jid && (ch.invite === code || (ch.link && ch.link.includes(code)))) {
                            return {
                                ok: true,
                                jid: ch.jid,
                                name: ch.name || 'WhatsApp Channel',
                                subscribers: null,
                                source: 'channel_arc_db'
                            };
                        }
                    }
                }
            } catch (_) {}

            let activeSocks = [];
            try {
                activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || [];
            } catch (_) {}

            for (const s of activeSocks.slice(0, 3)) {
                try {
                    if (typeof s.newsletterMetadata === 'function') {
                        const meta = await withClusterTimeout(s.newsletterMetadata('invite', code), 3000);
                        const jid = meta?.id || meta?.jid || meta?.thread_metadata?.jid;
                        if (jid) {
                            return {
                                ok: true,
                                jid,
                                name: meta.name || meta.thread_metadata?.name?.text || 'WhatsApp Channel',
                                subscribers: meta.subscribers || meta.thread_metadata?.subscribers_count || null
                            };
                        }
                    }
                } catch (_) {}
            }
            return { ok: false, error: 'Could not resolve on this node' };
        }

        case 'collect_admin_channels': {
            try {
                const channelHub = require('./channelHub');
                const activeSocks = [];
                const seen = new Set();
                const pushSock = (s) => {
                    const a = channelHub.accountOf(s);
                    if (a && !seen.has(a) && channelHub.isOpen(s)) {
                        seen.add(a);
                        activeSocks.push(s);
                    }
                };
                try { for (const s of global.ProBoySessionManager?.getActiveSocks?.() || []) pushSock(s); } catch (_) {}
                if (appLocals?.sessions) {
                    const vals = appLocals.sessions instanceof Map ? appLocals.sessions.values() : Object.values(appLocals.sessions);
                    for (const v of vals) if (v?.sock) pushSock(v.sock);
                }
                if (!activeSocks.length) {
                    return { ok: true, nodeId: getCurrentNodeId(), sessions: 0, channels: [] };
                }
                const data = await channelHub.collectAllSessions(activeSocks[0], { force: Boolean(payload?.force) });
                const channels = [];
                for (const row of (data.rows || [])) {
                    for (const ch of (row.channels || [])) {
                        channels.push({
                            jid: ch.jid,
                            name: ch.name || ch.jid,
                            role: ch.role || 'ADMIN',
                            followers: ch.followers ?? null,
                            link: ch.link || null,
                            account: row.account,
                            nodeId: getCurrentNodeId(),
                            nodeUrl: KNOWN_NODES[getCurrentNodeId()] || ''
                        });
                    }
                }
                return { ok: true, nodeId: getCurrentNodeId(), sessions: activeSocks.length, channels };
            } catch (e) {
                return { ok: false, nodeId: getCurrentNodeId(), error: e.message, channels: [] };
            }
        }

        case 'cforward_single': {
            const os = require('os');
            let tmpFilePath = null;
            try {
                const channelHub = require('./channelHub');
                const targetJid = String(payload?.targetJid || '').trim().toLowerCase();
                if (!targetJid || !targetJid.endsWith('@newsletter')) {
                    return { ok: false, nodeId: getCurrentNodeId(), error: 'Invalid target newsletter JID' };
                }

                const activeSocks = [];
                const seen = new Set();
                const pushSock = (s) => {
                    const a = channelHub.accountOf(s);
                    if (a && !seen.has(a) && channelHub.isOpen(s)) {
                        seen.add(a);
                        activeSocks.push(s);
                    }
                };
                try { for (const s of global.ProBoySessionManager?.getActiveSocks?.() || []) pushSock(s); } catch (_) {}
                if (appLocals?.sessions) {
                    const vals = appLocals.sessions instanceof Map ? appLocals.sessions.values() : Object.values(appLocals.sessions);
                    for (const v of vals) if (v?.sock) pushSock(v.sock);
                }

                const accountHint = String(payload?.accountHint || '').replace(/\D/g, '');
                activeSocks.sort((a, b) => {
                    const ad = channelHub.accountOf(a);
                    const bd = channelHub.accountOf(b);
                    if (accountHint) {
                        if (ad === accountHint && bd !== accountHint) return -1;
                        if (bd === accountHint && ad !== accountHint) return 1;
                    }
                    return 0;
                });

                const eligible = [];
                for (const s of activeSocks) {
                    const acct = channelHub.accountOf(s);
                    const saved = channelHub.savedAdminFor(acct);
                    const savedHit = saved?.recs?.find((r) => r.jid === targetJid);
                    if (savedHit) {
                        eligible.push({ s, acct, owner: channelHub.roleFor(savedHit, s) === 'OWNER' ? 1 : 0 });
                        if (accountHint && acct === accountHint) break;
                        continue;
                    }
                    const v = await channelHub.verifyChannel(s, targetJid, { force: false }).catch(() => null);
                    if (v?.ok && channelHub.isAdminFor(v.rec, s)) {
                        eligible.push({ s, acct, owner: channelHub.roleFor(v.rec, s) === 'OWNER' ? 1 : 0 });
                        if (accountHint && acct === accountHint) break;
                    }
                }

                if (!eligible.length) {
                    return { ok: false, nodeId: getCurrentNodeId(), error: 'No admin/owner session for target channel on this node' };
                }

                eligible.sort((a, b) => {
                    if (accountHint) {
                        if (a.acct === accountHint && b.acct !== accountHint) return -1;
                        if (b.acct === accountHint && a.acct !== accountHint) return 1;
                    }
                    return b.owner - a.owner;
                });

                const mediaType = String(payload?.mediaType || '').toLowerCase();
                const typeMap = {
                    image: 'imageMessage',
                    video: 'videoMessage',
                    audio: 'audioMessage',
                    document: 'documentMessage',
                    sticker: 'stickerMessage'
                };
                const postType = typeMap[mediaType] || payload?.postType || 'extendedTextMessage';
                const post = {
                    type: postType,
                    text: payload?.text || '',
                    caption: payload?.caption || '',
                    mime: payload?.mimetype || undefined,
                    fileName: payload?.fileName || undefined,
                    ptt: Boolean(payload?.ptt),
                    gif: Boolean(payload?.gif)
                };

                if (payload?.mediaBase64 && typeMap[mediaType]) {
                    const ext = mediaType === 'sticker' ? 'webp' : mediaType === 'image' ? 'jpg' : mediaType === 'video' ? 'mp4' : mediaType === 'audio' ? 'ogg' : (String(payload?.fileName || '').split('.').pop() || 'bin');
                    tmpFilePath = path.join(channelHub.MEDIA_DIR || os.tmpdir(), `cfremote_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`);
                    fs.writeFileSync(tmpFilePath, Buffer.from(String(payload.mediaBase64), 'base64'));
                }

                let lastErr = 'Send failed';
                for (const cand of eligible.slice(0, 3)) {
                    const r = await channelHub.postToChannel(cand.s, targetJid, post, tmpFilePath, { fwd: payload?.fwdInfo || null });
                    if (r.ok) {
                        return {
                            ok: true,
                            sent: true,
                            jid: targetJid,
                            account: cand.acct,
                            serverId: r.serverId || null,
                            delivery: r.delivery || 'sent',
                            nodeId: getCurrentNodeId()
                        };
                    }
                    lastErr = r.error || lastErr;
                }
                return { ok: false, nodeId: getCurrentNodeId(), error: lastErr };
            } catch (e) {
                return { ok: false, nodeId: getCurrentNodeId(), error: e.message };
            } finally {
                if (tmpFilePath) {
                    try { fs.unlinkSync(tmpFilePath); } catch (_) {}
                }
            }
        }

        case 'send_ping_from_session': {
            try {
                const {
                    normalizeIntlPhone,
                    findLocalMatchingSock,
                    getAllLocalActiveSocks,
                    executeLocalPingFromSock
                } = require('../commands/sendping');
                const toDigits = normalizeIntlPhone(payload?.toDigits);
                const customMessage = String(payload?.customMessage || payload?.quote || payload?.message || '').trim().slice(0, 1000);
                const autoClean = payload?.autoClean !== false;
                const allSessions = Boolean(payload?.allSessions);

                if (allSessions) {
                    if (!toDigits) {
                        return { ok: false, found: false, nodeId: getCurrentNodeId(), error: 'Invalid toDigits' };
                    }
                    const socks = getAllLocalActiveSocks(appLocals?.sessions);
                    if (!socks.length) {
                        return { ok: true, found: false, broadcast: true, nodeId: getCurrentNodeId(), sentCount: 0, failedCount: 0, results: [] };
                    }
                    const results = [];
                    let sentCount = 0;
                    let failedCount = 0;
                    for (const s of socks) {
                        const senderDigits = String(s?.user?.id || '').split(':')[0].split('@')[0].replace(/\D+/g, '');
                        if (!senderDigits) continue;
                        try {
                            const r = await executeLocalPingFromSock(s, {
                                fromDigits: senderDigits,
                                toDigits,
                                nodeLabel: getCurrentNodeId(),
                                engineLabel: 'MR SAQIB MD',
                                customMessage,
                                autoClean
                            });
                            if (r.ok) sentCount++;
                            else failedCount++;
                            results.push(r);
                        } catch (err) {
                            failedCount++;
                            results.push({ ok: false, fromDigits: senderDigits, nodeId: getCurrentNodeId(), error: err.message });
                        }
                    }
                    return { ok: true, found: true, broadcast: true, nodeId: getCurrentNodeId(), totalSessions: results.length, sentCount, failedCount, results };
                }

                const fromDigits = normalizeIntlPhone(payload?.fromDigits);
                if (!fromDigits || !toDigits) {
                    return { ok: false, found: false, nodeId: getCurrentNodeId(), error: 'Invalid fromDigits/toDigits' };
                }
                const matchSock = findLocalMatchingSock(fromDigits, appLocals?.sessions);
                if (!matchSock) {
                    return { ok: true, found: false, nodeId: getCurrentNodeId() };
                }
                return await executeLocalPingFromSock(matchSock, {
                    fromDigits,
                    toDigits,
                    nodeLabel: getCurrentNodeId(),
                    engineLabel: 'MR SAQIB MD',
                    customMessage,
                    autoClean
                });
            } catch (e) {
                return { ok: false, found: true, nodeId: getCurrentNodeId(), error: e.message };
            }
        }

        default:
            return { nodeId: getCurrentNodeId(), unknownAction: action };
    }
}

/**
 * Ensures global menu image is written to disk from Base64 if missing
 */
function ensureGlobalMenuPicOnDisk(botData) {
    try {
        const base64 = botData?.globalSettings?.menuImageBase64;
        if (!base64) return;

        fs.ensureDirSync(MENU_PICS_DIR);
        const globalPicPath = path.join(MENU_PICS_DIR, 'global_default.jpg');
        if (!fs.existsSync(globalPicPath) || fs.statSync(globalPicPath).size === 0) {
            fs.writeFileSync(globalPicPath, Buffer.from(base64, 'base64'));
            botData.globalSettings.menuImage = globalPicPath;
            // console.log('🖼️ [Cluster Sync] Restored global_default.jpg from MongoDB Base64!');
        }
    } catch (e) {
        console.warn('[Cluster Sync Warning] ensureGlobalMenuPicOnDisk failed:', e.message);
    }
}

/**
 * Periodic background cloud synchronization (checks every 60s)
 */
function startPeriodicClusterSync(botData, saveBotData) {
    setInterval(async () => {
        try {
            // 1. Sync bot_data global settings
            const cloudBotData = await mongoSync.pullFromMongo('bot_data');
            if (cloudBotData && botData) {
                if (cloudBotData.globalSettings) {
                    botData.globalSettings = { ...botData.globalSettings, ...cloudBotData.globalSettings };
                    ensureGlobalMenuPicOnDisk(botData);
                }
            }

            // 2. Sync auto_follow channels
            const cloudAutoFollow = await mongoSync.pullFromMongo('auto_follow');
            if (cloudAutoFollow) {
                const autoFollowFile = path.join(DATA_DIR, 'auto_follow.json');
                const local = fs.existsSync(autoFollowFile) ? fs.readJsonSync(autoFollowFile) : null;
                if (!local || (cloudAutoFollow.updatedAt || 0) > (local.updatedAt || 0)) {
                    fs.writeJsonSync(autoFollowFile, cloudAutoFollow, { spaces: 2 });
                    const autoFollowManager = require('./autoFollowManager');
                    autoFollowManager.loadAutoFollowData();
                    autoFollowManager.clearFollowedCache?.();
                    const sessions = global.ProBoySessionManager?.getSessions?.() || {};
                    autoFollowManager.onAllSessionsCheck(sessions).catch(() => {});
                }
            }

            // 3. Sync channel ARC auto-reacts
            const cloudArc = await mongoSync.pullFromMongo('channel_arc');
            if (cloudArc) {
                const arcFile = path.join(DATA_DIR, 'channel_arc.json');
                const local = fs.existsSync(arcFile) ? fs.readJsonSync(arcFile) : null;
                if (!local || (cloudArc.updatedAt || 0) > (local.updatedAt || 0)) {
                    fs.writeJsonSync(arcFile, cloudArc, { spaces: 2 });
                    const channelMenuCmds = require('../commands/channelMenuCommands');
                    channelMenuCmds.loadArcData();
                }
            }

            // 4. Sync Mini Bot 40-server node registry
            const cloudMiniNodes = await mongoSync.pullFromMongo('mini_cluster_nodes');
            if (cloudMiniNodes && Array.isArray(cloudMiniNodes.nodes)) {
                const local = fs.existsSync(MINI_NODES_FILE) ? fs.readJsonSync(MINI_NODES_FILE) : null;
                if (!local || (cloudMiniNodes.updatedAt || 0) > (local.updatedAt || 0)) {
                    fs.ensureDirSync(DATA_DIR);
                    fs.writeJsonSync(MINI_NODES_FILE, cloudMiniNodes, { spaces: 2 });
                }
            }
        } catch (_) {}
    }, 25 * 60 * 1000); // Optimized to 25 minutes to prevent Mongo Atlas query hammering & RAM spikes
}

/**
 * Resolves numeric <id>@newsletter JID from local caches, channelHub/channelResolver, or open local sockets.
 */
async function resolveNumericNewsletterJid(jid, code = null) {
    if (jid && /^\d+@newsletter$/.test(String(jid).trim())) {
        return String(jid).trim();
    }
    let inviteCode = String(code || (jid && String(jid).endsWith('@newsletter') ? String(jid).split('@')[0] : '')).trim();
    const urlMatch = inviteCode.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,})/i);
    if (urlMatch) inviteCode = urlMatch[1];
    if (!inviteCode) return null;

    try {
        const resolver = require('./channelResolver');
        if (resolver?.resolvedCache) {
            const hit = resolver.resolvedCache.get(inviteCode) || resolver.resolvedCache.get(inviteCode.toLowerCase());
            const hitJid = typeof hit === 'string' ? hit : hit?.jid;
            if (hitJid && /^\d+@newsletter$/.test(hitJid)) return hitJid;
        }
    } catch (_) {}

    let activeSocks = [];
    try {
        activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || [];
    } catch (_) {}

    for (const s of activeSocks.slice(0, 4)) {
        try {
            if (typeof s?.newsletterMetadata === 'function') {
                const meta = await withClusterTimeout(s.newsletterMetadata('invite', inviteCode), 3000);
                const resolvedJid = meta?.id || meta?.jid || meta?.thread_metadata?.jid;
                if (resolvedJid && /^\d+@newsletter$/.test(resolvedJid)) {
                    const chName = meta.name || meta.thread_metadata?.name?.text || 'WhatsApp Channel';
                    try { require('./channelResolver').saveToCache?.(inviteCode, resolvedJid, chName); } catch (_) {}
                    return resolvedJid;
                }
            }
        } catch (_) {}
    }

    return null;
}

const POLL_LETTER_INDEX = { a: 0, b: 1, c: 2, d: 3, e: 4 };

function matchPollOptionFromList(optionIndexOrName, optionsList = []) {
    const raw = String(optionIndexOrName ?? '1').trim();
    const lower = raw.toLowerCase();
    if (!Array.isArray(optionsList) || optionsList.length === 0) {
        if (raw && !/^\d+$/.test(raw) && POLL_LETTER_INDEX[lower] === undefined) {
            return { optIndex: 0, selectedOptionName: raw, exactMatched: true };
        }
        return { optIndex: 0, selectedOptionName: null, exactMatched: false };
    }
    let optIndex = 0;
    let selectedOptionName = null;
    if (/^\d+$/.test(raw)) {
        optIndex = Math.max(0, Math.min(optionsList.length - 1, parseInt(raw, 10) - 1));
        selectedOptionName = optionsList[optIndex];
    } else if (POLL_LETTER_INDEX[lower] !== undefined) {
        optIndex = Math.max(0, Math.min(optionsList.length - 1, POLL_LETTER_INDEX[lower]));
        selectedOptionName = optionsList[optIndex];
    } else {
        const hitIdx = optionsList.findIndex(o => {
            const s = String(o).toLowerCase();
            return s === lower || s.includes(lower);
        });
        if (hitIdx !== -1) {
            optIndex = hitIdx;
            selectedOptionName = optionsList[hitIdx];
        } else {
            selectedOptionName = raw;
        }
    }
    return { optIndex, selectedOptionName, exactMatched: Boolean(selectedOptionName) };
}

/**
 * Fetches channel poll option names locally from pollStore or open sockets via newsletterFetchMessages.
 */
async function resolveChannelPollLocally(jid, serverId) {
    if (!jid || !/^\d+@newsletter$/.test(jid) || !serverId) return null;
    serverId = String(serverId);
    let pollStore = null;
    try { pollStore = require('./pollStore'); } catch (_) {}

    const cached = await (pollStore?.getPollAsync ? pollStore.getPollAsync(serverId, jid) : Promise.resolve(pollStore?.getPoll?.(serverId, jid))).catch(() => null);
    if (cached?.options?.length) {
        return { name: cached.name || 'Channel Poll', options: cached.options };
    }

    let hub = null;
    try { hub = require('./channelHub'); } catch (_) {}
    let activeSocks = [];
    try { activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || []; } catch (_) {}
    if (!hub || typeof pollStore?.fetchAndCacheChannelPoll !== 'function') return null;

    return await pollStore.fetchAndCacheChannelPoll(activeSocks, hub, jid, serverId, withClusterTimeout).catch(() => null);
}

/**
 * Smooth Rate-Limited Queue for Cluster Reaction Execution
 * Paces reactions across all connected accounts on this node (650ms - 1100ms delay)
 */
async function executeSmoothClusterReactions(jid, serverId, opts = {}) {
    const { code, emojiPool, customEmojis, hasCustomEmoji, emoji } = opts || {};
    const targetJid = await resolveNumericNewsletterJid(jid, code);
    if (!targetJid || !serverId) return { count: 0, success: 0 };

    if (markClusterDedup(recentClusterExecutions, `chreact:${targetJid}:${serverId}`, 15000)) {
        return { count: 0, success: 0, deduplicated: true };
    }

    let activeSocks = [];
    try {
        activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || [];
    } catch (_) {}

    if (!activeSocks || activeSocks.length === 0) {
        return { count: 0, success: 0 };
    }

    let pool = ['❤️', '🔥', '👍', '😍', '👏'];
    if (Array.isArray(customEmojis) && customEmojis.length > 0) {
        pool = customEmojis;
    } else if (hasCustomEmoji && emoji) {
        pool = [emoji];
    } else if (Array.isArray(emojiPool) && emojiPool.length > 0) {
        pool = emojiPool;
    }

    let successCount = 0;

    for (let i = 0; i < activeSocks.length; i++) {
        const s = activeSocks[i];
        if (!s) continue;
        const reactEmoji = pool[i % pool.length];

        try {
            if (typeof s.newsletterReactMessage === 'function') {
                await withClusterTimeout(s.newsletterReactMessage(targetJid, String(serverId), reactEmoji), 3500);
                successCount++;
            }
        } catch (_) {
            try {
                if (typeof s.subscribeNewsletterUpdates === 'function') {
                    await withClusterTimeout(s.subscribeNewsletterUpdates(targetJid), 2500).catch(() => {});
                }
                await new Promise(r => setTimeout(r, 250));
                if (typeof s.newsletterReactMessage === 'function') {
                    await withClusterTimeout(s.newsletterReactMessage(targetJid, String(serverId), reactEmoji), 3000);
                    successCount++;
                }
            } catch (__) {}
        }

        if (i < activeSocks.length - 1) {
            const jitterDelay = 350 + Math.floor(Math.random() * 300);
            await new Promise(r => setTimeout(r, jitterDelay));
        }
    }

    console.log(`[Cluster Reaction] Node "${getCurrentNodeId()}" finished reacting: ${successCount}/${activeSocks.length} accounts on post ${serverId}`);
    return { count: activeSocks.length, success: successCount };
}

/**
 * Smooth Rate-Limited Queue for Cluster Channel Poll Vote Execution (.chvote / .vote1-4)
 */
async function executeSmoothClusterVotes(jid, serverId, opts = {}) {
    const { code, optionIndexOrName, selectedOptionName, optionsList, optHashHex, pollResolved } = opts || {};
    const targetJid = await resolveNumericNewsletterJid(jid, code);
    if (!targetJid || !serverId) return { count: 0, success: 0 };

    let optHashBuf = null;
    if (optHashHex && /^[0-9a-f]{64}$/i.test(optHashHex)) {
        optHashBuf = Buffer.from(optHashHex, 'hex');
    } else if (pollResolved && selectedOptionName) {
        optHashBuf = crypto.createHash('sha256').update(String(selectedOptionName), 'utf8').digest();
    } else {
        let localOpts = Array.isArray(optionsList) && optionsList.length > 0 ? optionsList : [];
        if (localOpts.length === 0) {
            const localPoll = await resolveChannelPollLocally(targetJid, serverId);
            if (localPoll?.options?.length) localOpts = localPoll.options;
        }
        const matched = matchPollOptionFromList(optionIndexOrName ?? selectedOptionName, localOpts);
        if (matched.exactMatched && matched.selectedOptionName) {
            optHashBuf = crypto.createHash('sha256').update(String(matched.selectedOptionName), 'utf8').digest();
        }
    }

    if (!optHashBuf) {
        console.warn(`[Cluster Vote] Node "${getCurrentNodeId()}" skipped post ${serverId}: poll option text unresolved.`);
        return { count: 0, success: 0 };
    }

    const hashHex = optHashBuf.toString('hex');
    if (markClusterDedup(recentClusterExecutions, `chvote:${targetJid}:${serverId}:${hashHex}`, 15000)) {
        return { count: 0, success: 0, deduplicated: true };
    }

    let activeSocks = [];
    try {
        activeSocks = global.ProBoySessionManager?.getActiveSocks?.() || [];
    } catch (_) {}
    if (!activeSocks || activeSocks.length === 0) {
        return { count: 0, success: 0 };
    }

    let successCount = 0;
    const votesNode = [{ tag: 'vote', attrs: {}, content: optHashBuf }];

    for (let i = 0; i < activeSocks.length; i++) {
        const s = activeSocks[i];
        if (!s || typeof s.query !== 'function') continue;

        try {
            const msgTag = typeof s.generateMessageTag === 'function' ? s.generateMessageTag() : `${Date.now()}_${i}`;
            await withClusterTimeout(s.query({
                tag: 'message',
                attrs: {
                    to: targetJid,
                    id: msgTag,
                    type: 'poll',
                    server_id: String(serverId)
                },
                content: [
                    { tag: 'meta', attrs: { polltype: 'vote' } },
                    { tag: 'votes', attrs: {}, content: votesNode }
                ]
            }, 3500), 4000);
            successCount++;
        } catch (_) {
            try {
                if (typeof s.subscribeNewsletterUpdates === 'function') {
                    await withClusterTimeout(s.subscribeNewsletterUpdates(targetJid), 2500).catch(() => {});
                }
                await new Promise(r => setTimeout(r, 250));
                const retryTag = typeof s.generateMessageTag === 'function' ? s.generateMessageTag() : `${Date.now()}_r_${i}`;
                await withClusterTimeout(s.query({
                    tag: 'message',
                    attrs: {
                        to: targetJid,
                        id: retryTag,
                        type: 'poll',
                        server_id: String(serverId)
                    },
                    content: [
                        { tag: 'meta', attrs: { polltype: 'vote' } },
                        { tag: 'votes', attrs: {}, content: votesNode }
                    ]
                }, 3500), 4000);
                successCount++;
            } catch (__) {}
        }

        if (i < activeSocks.length - 1) {
            const jitterDelay = 550 + Math.floor(Math.random() * 350);
            await new Promise(r => setTimeout(r, jitterDelay));
        }
    }

    console.log(`[Cluster Vote] Node "${getCurrentNodeId()}" finished voting: ${successCount}/${activeSocks.length} accounts on post ${serverId}`);
    return { count: activeSocks.length, success: successCount };
}

/**
 * Fast parallel race to resolve channel poll options across all cluster nodes.
 */
async function resolvePollFromCluster(jid, serverId, code = null) {
    if ((!jid && !code) || !serverId) return { ok: false };
    const currentNode = getCurrentNodeId();
    const targetPool = getTargetPool();

    return new Promise((resolve) => {
        let pending = 0;
        let resolved = false;

        for (const [nodeId, baseUrl] of Object.entries(targetPool)) {
            if (nodeId === currentNode) continue;
            pending++;

            postClusterActionWithFallback(
                `${baseUrl}/api/cluster-action`,
                {
                    action: 'resolve_poll',
                    fromNode: currentNode,
                    payload: { jid, serverId: String(serverId), code },
                    timestamp: Date.now()
                },
                4500
            ).then(res => {
                const data = res.data;
                if (data?.ok && Array.isArray(data.options) && data.options.length > 0 && !resolved) {
                    resolved = true;
                    resolve({ ok: true, nodeId, name: data.name || 'Channel Poll', options: data.options, jid: data.jid || jid });
                }
            }).catch(() => {}).finally(() => {
                pending--;
                if (pending === 0 && !resolved) resolve({ ok: false });
            });
        }

        if (pending === 0) resolve({ ok: false });
    });
}

/**
 * Fast parallel race to resolve channel invite code across all cluster nodes.
 * Exits instantly as soon as ANY node responds with a valid JID!
 */
async function resolveChannelFromCluster(inviteCode) {
    if (!inviteCode) return { ok: false };
    const currentNode = getCurrentNodeId();
    const targetPool = getTargetPool();

    return new Promise((resolve) => {
        let pending = 0;
        let resolved = false;

        for (const [nodeId, baseUrl] of Object.entries(targetPool)) {
            if (nodeId === currentNode) continue;
            pending++;

            postClusterActionWithFallback(
                `${baseUrl}/api/cluster-action`,
                {
                    action: 'resolve_channel',
                    fromNode: currentNode,
                    payload: { code: inviteCode },
                    timestamp: Date.now()
                },
                4500
            ).then(res => {
                const data = res.data?.jid ? res.data : (res.data?.data?.jid ? res.data.data : null);
                if (data?.jid && /^\d+@newsletter$/.test(data.jid) && !resolved) {
                    resolved = true;
                    resolve({
                        ok: true,
                        nodeId,
                        data
                    });
                }
            }).catch(() => {}).finally(() => {
                pending--;
                if (pending === 0 && !resolved) {
                    resolve({ ok: false });
                }
            });
        }

        if (pending === 0) resolve({ ok: false });
    });
}

/**
 * Collects all owner/admin channels (with links, roles, followers & session phones)
 * from EVERY remote Main Bot + Mini Bot cluster server.
 */
async function collectRemoteClusterAdminChannels({ force = false, timeoutMs = 8500 } = {}) {
    const currentNode = getCurrentNodeId();
    const targetPool = getTargetPool();
    const targets = Object.entries(targetPool).filter(([nodeId]) => nodeId !== currentNode);
    const BATCH_SIZE = 25;
    const nodeResults = [];
    const errors = [];

    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        const batch = targets.slice(i, i + BATCH_SIZE);
        const settled = await Promise.allSettled(
            batch.map(([nodeId, baseUrl]) =>
                postClusterActionWithFallback(
                    `${baseUrl}/api/cluster-action`,
                    {
                        action: 'collect_admin_channels',
                        fromNode: currentNode,
                        payload: { force },
                        timestamp: Date.now()
                    },
                    timeoutMs
                ).then((res) => ({
                    nodeId,
                    baseUrl,
                    data: res.data
                }))
            )
        );

        for (let idx = 0; idx < settled.length; idx++) {
            const item = settled[idx];
            const [nodeId, baseUrl] = batch[idx];
            if (item.status === 'fulfilled' && item.value?.data?.ok) {
                const chans = Array.isArray(item.value.data.channels) ? item.value.data.channels : [];
                nodeResults.push({
                    nodeId,
                    nodeUrl: baseUrl,
                    sessions: Number(item.value.data.sessions || 0),
                    channels: chans.map((c) => ({ ...c, nodeId, nodeUrl: baseUrl }))
                });
            } else {
                const errReason = item.status === 'rejected'
                    ? (item.reason?.response?.data?.error || item.reason?.message || 'offline')
                    : (item.value?.data?.error || 'unsupported');
                errors.push({ nodeId, nodeUrl: baseUrl, error: errReason });
            }
        }
    }

    return { nodeResults, errors };
}

/**
 * Dispatches a single-channel post/media forward directly to a remote Main or Mini cluster node.
 */
async function dispatchRemoteSingleForward(nodeUrl, payload, timeoutMs = 24000) {
    if (!nodeUrl || !payload?.targetJid) {
        return { ok: false, error: 'Missing remote node URL or target channel JID' };
    }
    const cleanUrl = String(nodeUrl).trim().replace(/\/+$/, '');
    try {
        const res = await postClusterActionWithFallback(
            `${cleanUrl}/api/cluster-action`,
            {
                action: 'cforward_single',
                fromNode: getCurrentNodeId(),
                payload,
                timestamp: Date.now()
            },
            timeoutMs
        );
        return res.data || { ok: false, error: 'Empty cluster response' };
    } catch (err) {
        return {
            ok: false,
            error: err?.response?.data?.error || err?.message || 'Remote forward failed'
        };
    }
}

/**
 * Races ALL remote Main + Mini cluster nodes in batches to locate a paired session
 * matching `fromDigits` and send a live ping report to `toDigits`.
 */
async function dispatchClusterPing(fromDigits, toDigits, timeoutMs = 15000, customMessage = '') {
    const currentNode = getCurrentNodeId();
    const targetPool = getTargetPool();
    const targets = Object.entries(targetPool).filter(([nodeId]) => nodeId !== currentNode);
    const BATCH_SIZE = 35;
    let checkedNodes = 0;

    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        const batch = targets.slice(i, i + BATCH_SIZE);
        const batchResult = await new Promise((resolve) => {
            let pending = batch.length;
            let settledWinner = null;
            if (!pending) return resolve(null);

            for (const [nodeId, baseUrl] of batch) {
                checkedNodes++;
                postClusterActionWithFallback(
                    `${baseUrl}/api/cluster-action`,
                    {
                        action: 'send_ping_from_session',
                        fromNode: currentNode,
                        payload: { fromDigits, toDigits, customMessage },
                        timestamp: Date.now()
                    },
                    timeoutMs
                ).then((res) => {
                    const d = res?.data;
                    if (!settledWinner && d && d.found) {
                        settledWinner = { ...d, nodeId: d.nodeId || nodeId };
                        resolve(settledWinner);
                    }
                }).catch(() => {}).finally(() => {
                    pending--;
                    if (pending === 0 && !settledWinner) resolve(null);
                });
            }
        });

        if (batchResult) {
            return { ...batchResult, checkedNodes };
        }
    }

    return { ok: false, found: false, checkedNodes };
}

async function dispatchClusterPingBroadcast({ scope = 'mini', toDigits, customMessage = '', timeoutMs = 20000 }) {
    const currentNode = getCurrentNodeId();
    const miniNodes = getMiniBotNodes();
    const mainNodes = KNOWN_NODES;
    let poolEntries = [];

    if (scope === 'mini') {
        poolEntries = Object.entries(miniNodes);
    } else if (scope === 'main') {
        poolEntries = Object.entries(mainNodes).filter(([nodeId]) => nodeId !== currentNode);
    } else {
        poolEntries = Object.entries(getTargetPool()).filter(([nodeId]) => nodeId !== currentNode);
    }

    let sentTotal = 0;
    let failedTotal = 0;
    const sentLabels = [];
    const BATCH_SIZE = 25;

    for (let i = 0; i < poolEntries.length; i += BATCH_SIZE) {
        const batch = poolEntries.slice(i, i + BATCH_SIZE);
        await Promise.all(
            batch.map(async ([nodeId, baseUrl]) => {
                try {
                    const res = await postClusterActionWithFallback(
                        `${baseUrl}/api/cluster-action`,
                        {
                            action: 'send_ping_from_session',
                            fromNode: currentNode,
                            payload: { allSessions: true, toDigits, customMessage },
                            timestamp: Date.now()
                        },
                        timeoutMs
                    );
                    const d = res?.data;
                    if (d?.broadcast && Array.isArray(d.results)) {
                        for (const item of d.results) {
                            if (item?.ok) {
                                sentTotal++;
                                if (item.fromDigits) sentLabels.push(`+${item.fromDigits} (${d.nodeId || nodeId})`);
                            } else {
                                failedTotal++;
                            }
                        }
                    }
                } catch (_) {}
            })
        );
    }

    return { ok: true, sentTotal, failedTotal, sentLabels };
}

module.exports = {
    KNOWN_NODES,
    CLUSTER_SECRET,
    verifyClusterSecret,
    getCurrentNodeId,
    getMiniBotNodes,
    registerMiniBotNode,
    getTargetPool,
    resolveNumericNewsletterJid,
    resolveChannelPollLocally,
    broadcastToCluster,
    collectRemoteClusterAdminChannels,
    dispatchRemoteSingleForward,
    dispatchClusterPing,
    dispatchClusterPingBroadcast,
    resolveChannelFromCluster,
    resolvePollFromCluster,
    handleIncomingClusterAction,
    executeSmoothClusterReactions,
    executeSmoothClusterVotes,
    ensureGlobalMenuPicOnDisk,
    startPeriodicClusterSync
};
