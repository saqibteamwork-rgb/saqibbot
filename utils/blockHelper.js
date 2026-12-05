'use strict';

/**
 * Shared Baileys v7 Block / Unblock + LID<->PN Resolution Helper (Main Bot)
 * Ensures DM, reply, @mention, phone number, and Ping Auto-Clean block/unblock
 * work cleanly even when lidMapping cache lacks the PN<->LID pair.
 */

const fs = require('fs');
const path = require('path');
const {
    jidNormalizedUser,
    USyncQuery,
    USyncUser,
    isLidUser,
    isPnUser
} = require('@whiskeysockets/baileys');

const withTimeout = (promise, ms = 6000, label = 'Timeout') =>
    Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]);

function normalizeBlockDigits(raw) {
    let n = String(raw || '').replace(/[^0-9]/g, '');
    if (!n) return '';
    if (n.startsWith('00')) n = n.slice(2);
    else if (n.startsWith('03') && n.length === 11) n = '92' + n.slice(1);
    else if (n.startsWith('3') && n.length === 10) n = '92' + n;
    return n;
}

function getContextInfo(msg) {
    const m = msg?.message || {};
    return (
        m.extendedTextMessage?.contextInfo ||
        m.imageMessage?.contextInfo ||
        m.videoMessage?.contextInfo ||
        m.documentMessage?.contextInfo ||
        m.audioMessage?.contextInfo ||
        m.stickerMessage?.contextInfo ||
        m.contextInfo ||
        null
    );
}

/**
 * Resolves target JID + optional altJid from:
 * 1) @mention
 * 2) quoted reply participant
 * 3) numeric phone argument (.block 923001234567)
 * 4) 1-on-1 DM remoteJid (so `.block` works directly inside chat without @mention)
 */
function extractBlockTarget(msg, args = [], from = '') {
    const ctx = getContextInfo(msg);
    if (ctx?.mentionedJid?.length > 0) {
        return {
            jid: jidNormalizedUser(ctx.mentionedJid[0]),
            altJid: null,
            source: 'mention'
        };
    }
    if (ctx?.participant) {
        return {
            jid: jidNormalizedUser(ctx.participant),
            altJid: ctx.participantAlt ? jidNormalizedUser(ctx.participantAlt) : null,
            source: 'reply'
        };
    }
    const argList = Array.isArray(args) ? args : [];
    for (const a of argList) {
        const clean = normalizeBlockDigits(a);
        if (clean.length >= 7 && clean.length <= 16 && !/^[A-Za-z]/.test(String(a || '').trim())) {
            return {
                jid: `${clean}@s.whatsapp.net`,
                altJid: null,
                source: 'arg'
            };
        }
    }
    const rawJoined = normalizeBlockDigits(argList.join(' '));
    if (rawJoined.length >= 7 && rawJoined.length <= 16) {
        return {
            jid: `${rawJoined}@s.whatsapp.net`,
            altJid: null,
            source: 'arg'
        };
    }
    const remote = jidNormalizedUser(from || msg?.key?.remoteJid || '');
    if (
        remote &&
        !remote.endsWith('@g.us') &&
        !remote.endsWith('@newsletter') &&
        remote !== 'status@broadcast'
    ) {
        const alt = msg?.key?.remoteJidAlt || msg?.key?.senderPn || null;
        return {
            jid: remote,
            altJid: alt ? jidNormalizedUser(alt) : null,
            source: 'dm'
        };
    }
    return null;
}

async function lookupReversePnFromAuthInfo(lidJid) {
    const lidUser = String(lidJid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    if (!lidUser) return null;
    try {
        const authBase = path.join(__dirname, '..', 'auth_info');
        if (!fs.existsSync(authBase)) return null;
        const dirs = fs.readdirSync(authBase);
        for (const d of dirs) {
            const filePath = path.join(authBase, d, `lid-mapping-${lidUser}_reverse.json`);
            if (!fs.existsSync(filePath)) continue;
            const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const digits = normalizeBlockDigits(raw);
            if (digits.length >= 7 && digits.length <= 16) {
                return `${digits}@s.whatsapp.net`;
            }
        }
    } catch (_) {}
    return null;
}

async function resolveLidAndPnPair(sock, targetJidOrDigits, options = {}) {
    const raw = String(targetJidOrDigits || '').trim();
    const { altJid = null } = options;
    let pnJid = null;
    let lidJid = null;

    const absorb = (candidate) => {
        if (!candidate) return;
        const s = String(candidate).trim();
        if (!s) return;
        if (s.includes('@')) {
            const norm = jidNormalizedUser(s);
            if (norm.endsWith('@lid') || norm.endsWith('@hosted.lid') || isLidUser?.(norm)) {
                if (!lidJid) lidJid = norm;
            } else if (norm.endsWith('@s.whatsapp.net') || norm.endsWith('@hosted') || isPnUser?.(norm)) {
                if (!pnJid) pnJid = norm;
            }
        } else {
            const d = normalizeBlockDigits(s);
            if (d.length >= 7 && d.length <= 16 && !pnJid) {
                pnJid = `${d}@s.whatsapp.net`;
            }
        }
    };

    absorb(raw);
    absorb(altJid);

    const lidMapping = sock?.signalRepository?.lidMapping;
    if (lidJid && !pnJid) {
        if (typeof lidMapping?.getPNForLID === 'function') {
            try {
                const mappedPn = await lidMapping.getPNForLID(lidJid);
                if (mappedPn) absorb(mappedPn);
            } catch (_) {}
        }
        if (!pnJid) {
            const filePn = await lookupReversePnFromAuthInfo(lidJid);
            if (filePn) absorb(filePn);
        }
    }

    if (pnJid && !lidJid && typeof lidMapping?.getLIDForPN === 'function') {
        try {
            const mappedLid = await lidMapping.getLIDForPN(pnJid);
            if (mappedLid) absorb(mappedLid);
        } catch (_) {}
    }

    if (pnJid && !lidJid && typeof sock?.query === 'function' && USyncQuery && USyncUser) {
        try {
            const phoneDigits = normalizeBlockDigits(pnJid);
            const q = new USyncQuery().withContext('interactive').withContactProtocol().withLIDProtocol();
            q.withUser(new USyncUser().withPhone(`+${phoneDigits}`));
            const sid = typeof sock.generateMessageTag === 'function'
                ? sock.generateMessageTag()
                : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            const iq = {
                tag: 'iq',
                attrs: { to: 's.whatsapp.net', type: 'get', xmlns: 'usync' },
                content: [{
                    tag: 'usync',
                    attrs: { context: q.context, mode: q.mode, sid, last: 'true', index: '0' },
                    content: [
                        { tag: 'query', attrs: {}, content: q.protocols.map((p) => p.getQueryElement()) },
                        {
                            tag: 'list',
                            attrs: {},
                            content: q.users.map((u) => ({
                                tag: 'user',
                                attrs: u.phone ? {} : { jid: u.id },
                                content: q.protocols.map((p) => p.getUserElement(u)).filter(Boolean)
                            }))
                        }
                    ]
                }]
            };
            const res = await withTimeout(sock.query(iq), 6000, 'USync LID');
            const parsed = q.parseUSyncQueryResult(res);
            const hit = parsed?.list?.find((item) => item?.lid || item?.id);
            if (hit?.lid) absorb(hit.lid);
            if (hit?.id) absorb(hit.id);
        } catch (_) {}
    }

    if (lidJid && pnJid && typeof lidMapping?.storeLIDPNMappings === 'function') {
        try {
            await lidMapping.storeLIDPNMappings([{ lid: lidJid, pn: pnJid }]);
        } catch (_) {}
    }

    const fallbackDigits = normalizeBlockDigits(raw);
    return {
        pnJid,
        lidJid,
        digits: pnJid ? normalizeBlockDigits(pnJid) : (lidJid ? normalizeBlockDigits(lidJid) : fallbackDigits)
    };
}

async function safeUpdateBlockStatus(sock, targetJidOrDigits, action = 'block', options = {}) {
    if (!sock || typeof sock.updateBlockStatus !== 'function') {
        return { ok: false, error: 'updateBlockStatus not available on socket' };
    }
    const { pnJid, lidJid, digits } = await resolveLidAndPnPair(sock, targetJidOrDigits, options);
    const candidates = Array.from(
        new Set(
            action === 'unblock'
                ? [lidJid, pnJid, targetJidOrDigits].filter(Boolean)
                : [pnJid, lidJid, targetJidOrDigits].filter(Boolean)
        )
    );
    if (!candidates.length) {
        return { ok: false, pnJid, lidJid, digits, error: 'No valid WhatsApp JID or number found' };
    }

    let lastErr = null;
    for (const candidate of candidates) {
        const norm = String(candidate).includes('@')
            ? jidNormalizedUser(candidate)
            : `${normalizeBlockDigits(candidate)}@s.whatsapp.net`;
        try {
            await withTimeout(sock.updateBlockStatus(norm, action), 6000, `updateBlockStatus(${action})`);
            return { ok: true, usedJid: norm, pnJid, lidJid, digits };
        } catch (err) {
            lastErr = err;
        }
    }
    return {
        ok: false,
        pnJid,
        lidJid,
        digits,
        error: lastErr?.message || `Failed to ${action} target`
    };
}

async function isTargetInBlocklist(sock, targetDigitsOrJid, options = {}) {
    const cleanDigits = normalizeBlockDigits(targetDigitsOrJid);
    const { pnJid, lidJid } = await resolveLidAndPnPair(sock, targetDigitsOrJid, options);
    if (typeof sock?.fetchBlocklist !== 'function') return true;
    try {
        const bl = await withTimeout(sock.fetchBlocklist(), 4000, 'blocklist');
        if (!Array.isArray(bl)) return true;
        const lidMapping = sock?.signalRepository?.lidMapping;
        for (const entry of bl) {
            const norm = jidNormalizedUser(String(entry || ''));
            if (!norm) continue;
            if (pnJid && norm === pnJid) return true;
            if (lidJid && norm === lidJid) return true;
            if (cleanDigits && normalizeBlockDigits(norm) === cleanDigits) return true;
            if (norm.endsWith('@lid') && typeof lidMapping?.getPNForLID === 'function') {
                try {
                    const mappedPn = await lidMapping.getPNForLID(norm);
                    if (mappedPn && cleanDigits && normalizeBlockDigits(mappedPn) === cleanDigits) return true;
                } catch (_) {}
            }
        }
        return false;
    } catch (_) {
        return true;
    }
}

module.exports = {
    normalizeBlockDigits,
    extractBlockTarget,
    resolveLidAndPnPair,
    safeUpdateBlockStatus,
    isTargetInBlocklist
};
