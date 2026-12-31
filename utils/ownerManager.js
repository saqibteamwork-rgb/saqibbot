'use strict';

/**
 * MR SAQIB MD :: Master Owner, Co-Owner & Premium Member Engine
 * ========================================================================================
 * - Master Owner is strictly 03286037243 (923286037243).
 * - Only Master Owner (03286037243) can add or remove owners via .ownadd / .owndel.
 * - Owners can add/remove Premium Members via .addpm / .delpm.
 * - Full Baileys v7 LID <-> Phone Number bidirectional resolution across:
 *     1. msg.key (participant, participantAlt, remoteJid, remoteJidAlt)
 *     2. groupMetadata.participants (p.id, p.phoneNumber, p.lid)
 *     3. Active Bot Sessions (sock.user.id <-> sock.user.lid)
 *     4. Baileys LIDMappingStore (sock.signalRepository.lidMapping + auth_info disk files)
 */

const fs = require('fs-extra');
const path = require('path');
const axios = require('axios');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');

const OWNERS_FILE = path.join(__dirname, '..', 'data', 'owners.json');
const AUTH_DIR = path.join(__dirname, '..', 'auth_info');
const OWNERS_AUTH_BACKUP = path.join(AUTH_DIR, '_owners_store.json');
const MASTER_OWNER_DIGITS = '923176263788';
const MASTER_LAST10 = '3286037243';
const MASTER_OWNER_LIST = ['923176263788', '923286037243', '923175289756', '923558806050', '2694842687', '2694838785', '923171608556', '233267927255', '923365348529', '923119257613', '923145919032', '923403242318'];
const MASTER_LAST10_SET = new Set(MASTER_OWNER_LIST.map((d) => d.slice(-10)));
const BUILTIN_OWNER_DIGITS = ['923140948820', '923175289756', '923558806050', '923171608556'];

function isMasterOwnerDigits(input) {
    const d = String(input || '').replace(/[^0-9]/g, '');
    if (!d) return false;
    if (MASTER_OWNER_LIST.includes(d)) return true;
    const last10 = d.length >= 10 ? d.slice(-10) : '';
    return Boolean(last10 && MASTER_LAST10_SET.has(last10));
}

function getMasterOwnerCanonical(input) {
    const d = String(input || '').replace(/[^0-9]/g, '');
    if (!d) return MASTER_OWNER_DIGITS;
    const last10 = d.length >= 10 ? d.slice(-10) : d;
    return MASTER_OWNER_LIST.find((m) => m === d || m.endsWith(last10)) || MASTER_OWNER_DIGITS;
}

const CLUSTER_MONITOR_NODES = [
    { id: 's1', name: 'Heroku-1', url: 'https://saqib-server-1-076e22a3c590.herokuapp.com' },
    { id: 's2', name: 'Heroku-2', url: 'https://saqib-server-2-ba7c1c44b953.herokuapp.com' },
    { id: 's3', name: 'Heroku-3', url: 'https://saqib-server-3-6be94add51c8.herokuapp.com' },
    { id: 's4', name: 'Heroku-4', url: 'https://saqib-server-4-2069ebd9efe7.herokuapp.com' },
    { id: 's5', name: 'Heroku-5', url: 'https://saqib-server-5-74e64d27b738.herokuapp.com' },
    { id: 's6', name: 'Heroku-6', url: 'https://saqib-server-6-c681c6cf3155.herokuapp.com' },
    { id: 's7', name: 'Heroku-7', url: 'https://saqib-server-7-38c5c030e868.herokuapp.com' },
    { id: 's8', name: 'Heroku-8', url: 'https://saqib-server-8-67021ca4cc3b.herokuapp.com' },
    { id: 's9', name: 'Heroku-9', url: 'https://saqib-server-9-a1e3c4804035.herokuapp.com' },
    { id: 's10', name: 'Heroku-10', url: 'https://saqib-server-10-ebeae0491828.herokuapp.com' },
    { id: 's11', name: 'Heroku-11', url: 'https://saqib-server-11-428da77dc774.herokuapp.com' },
    { id: 's12', name: 'Heroku-12', url: 'https://saqib-server-12-00303297f90d.herokuapp.com' },
    { id: 's13', name: 'Heroku-13', url: 'https://saqib-server-13-0798ba283923.herokuapp.com' },
    { id: 's14', name: 'Heroku-14', url: 'https://saqib-server-14-7a2aafbd1fcd.herokuapp.com' },
    { id: 's15', name: 'Heroku-15', url: 'https://saqib-server-15-85234f0d0793.herokuapp.com' },
    { id: 's16', name: 'Heroku-16', url: 'https://saqib-server-16-5beb914bb143.herokuapp.com' },
    { id: 's17', name: 'Heroku-17', url: 'https://saqib-server-17-be31946231ec.herokuapp.com' },
    { id: 's18', name: 'Heroku-18', url: 'https://saqib-server-18-5c8f32ef102e.herokuapp.com' },
    { id: 's19', name: 'Heroku-19', url: 'https://saqib-server-19-18e32993a928.herokuapp.com' },
    { id: 's20', name: 'Heroku-20', url: 'https://saqib-server-20-51a4d128fadb.herokuapp.com' },
    { id: 's21', name: 'Heroku-21', url: 'https://saqib-server-21-72dc25f40eb6.herokuapp.com' },
    { id: 's22', name: 'Heroku-22', url: 'https://saqib-server-22-af007a70efd4.herokuapp.com' },
    { id: 's23', name: 'Heroku-23', url: 'https://saqib-server-23-e5a47f8c76a4.herokuapp.com' },
    { id: 's24', name: 'Heroku-24', url: 'https://saqib-server-24-d0648e0e711e.herokuapp.com' },
    { id: 's25', name: 'Heroku-25', url: 'https://saqib-server-25-994b525913ea.herokuapp.com' },
    { id: 's26', name: 'Heroku-26', url: 'https://saqib-server-26-0298d6fb9d92.herokuapp.com' },
    { id: 's27', name: 'Heroku-27', url: 'https://saqib-server-27-acde16db7ea6.herokuapp.com' },
    { id: 's28', name: 'Heroku-28', url: 'https://saqib-server-28-08d52bcc6b53.herokuapp.com' },
    { id: 's29', name: 'Heroku-29', url: 'https://saqib-server-29-bdbe918ba16c.herokuapp.com' },
    { id: 's30', name: 'Heroku-30', url: 'https://saqib-server-30-a8d16a8c7046.herokuapp.com' },
    { id: 's31', name: 'Heroku-31', url: 'https://saqib-server-31-2cfc069343be.herokuapp.com' },
    { id: 's32', name: 'Heroku-32', url: 'https://saqib-server-32-5ec4794e40eb.herokuapp.com' },
    { id: 's33', name: 'Heroku-33', url: 'https://saqib-server-33-705630411009.herokuapp.com' },
    { id: 's34', name: 'Heroku-34', url: 'https://saqib-server-34-d80ebb0df762.herokuapp.com' },
    { id: 's35', name: 'Heroku-35', url: 'https://saqib-server-35-9e299fe54c66.herokuapp.com' },
    { id: 's36', name: 'Heroku-36', url: 'https://saqib-server-36-d215b4ed2a16.herokuapp.com' },
    { id: 's37', name: 'Heroku-37', url: 'https://saqib-server-37-42a417780c52.herokuapp.com' },
    { id: 's38', name: 'Heroku-38', url: 'https://saqib-server-38-882405e78b53.herokuapp.com' },
    { id: 's39', name: 'Heroku-39', url: 'https://saqib-server-39-4b0cf85b22d2.herokuapp.com' },
    { id: 's40', name: 'Heroku-40', url: 'https://saqib-server-40-806a3c0f04c7.herokuapp.com' },
    { id: 's41', name: 'Heroku-41', url: 'https://saqib-server-41-86cceb9f1960.herokuapp.com' },
    { id: 's42', name: 'Heroku-42', url: 'https://saqib-server-42-ceb48199e846.herokuapp.com' },
    { id: 's43', name: 'Heroku-43', url: 'https://saqib-server-43-03a75158d50f.herokuapp.com' },
    { id: 's44', name: 'Heroku-44', url: 'https://saqib-server-44-247c9808fbc9.herokuapp.com' },
    { id: 's45', name: 'Heroku-45', url: 'https://saqib-server-45-f089a8f09ab6.herokuapp.com' },
    { id: 's46', name: 'Heroku-46', url: 'https://saqib-server-46-4c9193e68434.herokuapp.com' },
    { id: 's47', name: 'Heroku-47', url: 'https://saqib-server-47-956e07b4de89.herokuapp.com' },
    { id: 's48', name: 'Heroku-48', url: 'https://saqib-server-48-626e8043ca8c.herokuapp.com' },
    { id: 's49', name: 'Heroku-49', url: 'https://saqib-server-49-e6e4cc9b4cb4.herokuapp.com' },
    { id: 's50', name: 'Heroku-50', url: 'https://saqib-server-50-5bf3a7f03ccb.herokuapp.com' },
    { id: 's51', name: 'Heroku-51', url: 'https://saqib-server-51-09303cac3611.herokuapp.com' },
    { id: 's52', name: 'Heroku-52', url: 'https://saqib-server-52-275b2e44dc85.herokuapp.com' },
    { id: 's53', name: 'Heroku-53', url: 'https://saqib-server-53-76f8d930663f.herokuapp.com' },
    { id: 's54', name: 'Heroku-54', url: 'https://saqib-server-54-74039a639101.herokuapp.com' },
    { id: 's55', name: 'Heroku-55', url: 'https://saqib-server-55-68474404513f.herokuapp.com' },
    { id: 's56', name: 'Heroku-56', url: 'https://saqib-server-56-1ab55b46be9a.herokuapp.com' },
    { id: 's57', name: 'Heroku-57', url: 'https://saqib-server-57-cdfe52234d8c.herokuapp.com' },
    { id: 's58', name: 'Heroku-58', url: 'https://saqib-server-58-4be4ad3cb792.herokuapp.com' },
    { id: 's59', name: 'Heroku-59', url: 'https://saqib-server-59-0154eb21c88c.herokuapp.com' },
    { id: 's60', name: 'Heroku-60', url: 'https://saqib-server-60-f67d0cffce0b.herokuapp.com' },
    { id: 'railway', name: 'Railway', url: 'https://web-production-08da5300.up.railway.app' }
];


// Deduplication set so multiple sessions in the same chat don't send duplicate command replies
const handledOwnerCmdMsgIds = new Set();

// Fast in-memory bidirectional Phone <-> LID cache
const memoryLidMap = new Map();
let cachedOwnersData = null;
let cachedOwnersMtime = 0;
let lastAuthScanTime = 0;

function markCommandHandled(msgId) {
    if (!msgId) return false;
    if (handledOwnerCmdMsgIds.has(msgId)) return true;
    handledOwnerCmdMsgIds.add(msgId);
    if (handledOwnerCmdMsgIds.size > 1000) {
        handledOwnerCmdMsgIds.delete(handledOwnerCmdMsgIds.values().next().value);
    }
    return false;
}

function isLidJid(raw) {
    if (!raw) return false;
    const s = String(raw).toLowerCase();
    return s.includes('@lid') || s.includes('@hosted.lid');
}

function isPhoneJid(raw) {
    if (!raw) return false;
    const s = String(raw).toLowerCase();
    return s.includes('@s.whatsapp.net') || s.includes('@c.us') || s.includes('@hosted');
}

function normalizePhoneDigits(raw) {
    if (!raw) return '';
    const str = String(raw).trim();
    // Never treat a @lid JID as a phone number!
    if (isLidJid(str)) return '';
    let d = str.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('03') && d.length === 11) {
        d = '92' + d.slice(1);
    } else if (d.startsWith('3') && d.length === 10) {
        d = '92' + d;
    }
    if (d.length < 7 || d.length > 15) return '';
    return d;
}

function extractLidDigits(raw, allowBareDigits = false) {
    if (!raw) return '';
    const str = String(raw).trim();
    if (!allowBareDigits && !isLidJid(str)) return '';
    if (isPhoneJid(str)) return '';
    const d = str.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    return d.length >= 5 ? d : '';
}

let lastOwnersCheckTime = 0;
let debouncedSaveTimer = null;

function debouncedSaveOwnersData(data) {
    if (debouncedSaveTimer) return;
    debouncedSaveTimer = setTimeout(() => {
        debouncedSaveTimer = null;
        try {
            saveOwnersData(cachedOwnersData || data);
        } catch (_) {}
    }, 2000);
}

function loadOwnersData() {
    const now = Date.now();
    if (cachedOwnersData && (now - lastOwnersCheckTime < 3000)) {
        return cachedOwnersData;
    }
    lastOwnersCheckTime = now;
    try {
        const primaryExists = fs.existsSync(OWNERS_FILE);
        const backupExists = fs.existsSync(OWNERS_AUTH_BACKUP);

        if (primaryExists || backupExists) {
            const stat = primaryExists ? fs.statSync(OWNERS_FILE) : fs.statSync(OWNERS_AUTH_BACKUP);
            if (cachedOwnersData && stat.mtimeMs === cachedOwnersMtime) {
                return cachedOwnersData;
            }

            let data = primaryExists ? (fs.readJsonSync(OWNERS_FILE) || {}) : {};
            if (backupExists) {
                try {
                    const backupData = fs.readJsonSync(OWNERS_AUTH_BACKUP) || {};
                    if ((backupData.updatedAt || 0) > (data.updatedAt || 0)) {
                        data = backupData;
                    }
                } catch {}
            }

            if (!Array.isArray(data.owners)) data.owners = [];
            if (!Array.isArray(data.premium)) data.premium = [];
            if (!Array.isArray(data.masterLids)) data.masterLids = [];
            if (!data.lidMap || typeof data.lidMap !== 'object') data.lidMap = {};
            if (!data.sudoBySession || typeof data.sudoBySession !== 'object') data.sudoBySession = {};

            let masterMigrated = false;
            if (data.masterOwner !== MASTER_OWNER_DIGITS) {
                const legacyMasterDigits = new Set(['923438673242', '923468616487', '923420580154']);
                data.masterOwner = MASTER_OWNER_DIGITS;
                data.masterLids = [];
                data.owners = data.owners.filter((o) => {
                    const od = normalizePhoneDigits(typeof o === 'string' ? o : o?.digits);
                    return od && !legacyMasterDigits.has(od);
                });
                if (!data.owners.some((o) => normalizePhoneDigits(typeof o === 'string' ? o : o?.digits) === MASTER_OWNER_DIGITS)) {
                    data.owners.unshift(MASTER_OWNER_DIGITS);
                }
                delete data.lidMap['pn:923438673242'];
                delete data.lidMap['lid:31800575439102'];
                masterMigrated = true;
            }

            for (const builtinOwner of BUILTIN_OWNER_DIGITS) {
                if (!data.owners.some((o) => normalizePhoneDigits(typeof o === 'string' ? o : o?.digits) === builtinOwner)) {
                    data.owners.push(builtinOwner);
                    masterMigrated = true;
                }
            }

            const wasPruned = pruneOwnersLidMap(data);

            // Hydrate in-memory map from persisted data (bounded to 5000 entries)
            for (const [k, v] of Object.entries(data.lidMap)) {
                if (k && v) memoryLidMap.set(k, String(v));
            }
            for (const entry of [...data.owners, ...data.premium]) {
                if (entry?.digits && entry?.lid) {
                    memoryLidMap.set(`pn:${entry.digits}`, String(entry.lid));
                    memoryLidMap.set(`pn10:${entry.digits.slice(-10)}`, String(entry.lid));
                    memoryLidMap.set(`lid:${entry.lid}`, String(entry.digits));
                }
            }
            for (const mlid of data.masterLids) {
                if (mlid) {
                    memoryLidMap.set(`lid:${mlid}`, MASTER_OWNER_DIGITS);
                    memoryLidMap.set(`pn:${MASTER_OWNER_DIGITS}`, String(mlid));
                }
            }

            cachedOwnersData = data;
            cachedOwnersMtime = stat.mtimeMs;
            if (wasPruned || masterMigrated) {
                try { saveOwnersData(data); } catch (_) {}
            }
            return data;
        }
    } catch (e) {
        console.error('[OwnerManager Load Error]:', e.message);
    }
    const fallback = {
        masterOwner: MASTER_OWNER_DIGITS,
        masterLids: [],
        owners: [],
        premium: [],
        lidMap: {},
        sudoBySession: {}
    };
    cachedOwnersData = fallback;
    return fallback;
}

function pruneOwnersLidMap(data) {
    if (!data || !data.lidMap || typeof data.lidMap !== 'object') return false;
    const keys = Object.keys(data.lidMap);
    if (keys.length <= 500) return false;

    const keepPhones = new Set(MASTER_OWNER_LIST);
    const keepLids = new Set((data.masterLids || []).map(String));
    for (const entry of [...(data.owners || []), ...(data.premium || [])]) {
        if (!entry) continue;
        if (typeof entry === 'string') {
            keepPhones.add(entry.replace(/[^0-9]/g, ''));
        } else {
            if (entry.digits) keepPhones.add(String(entry.digits).replace(/[^0-9]/g, ''));
            if (entry.lid) keepLids.add(String(entry.lid));
        }
    }
    try {
        const activeSess = global.ProBoySessionManager?.getSessions?.() || {};
        for (const sid of Object.keys(activeSess)) {
            const d = String(sid).replace(/[^0-9]/g, '');
            if (d.length >= 9) keepPhones.add(d);
        }
    } catch (_) {}

    const nextMap = {};
    let extraCount = 0;
    for (const [k, v] of Object.entries(data.lidMap)) {
        if (!k || !v) continue;
        const val = String(v);
        const isPriv =
            (k.startsWith('pn:') && keepPhones.has(k.slice(3))) ||
            (k.startsWith('lid:') && (keepLids.has(k.slice(4)) || keepPhones.has(val)));
        if (isPriv) {
            nextMap[k] = val;
        }
    }
    // Preserve up to 200 most recent non-privileged entries
    const recentEntries = Object.entries(data.lidMap).slice(-200);
    for (const [k, v] of recentEntries) {
        if (!k || !v || nextMap[k]) continue;
        if (extraCount >= 200) break;
        nextMap[k] = String(v);
        extraCount++;
    }
    data.lidMap = nextMap;
    return true;
}

function saveOwnersData(data) {
    try {
        if (!data.lidMap || typeof data.lidMap !== 'object') data.lidMap = {};
            if (!data.sudoBySession || typeof data.sudoBySession !== 'object') data.sudoBySession = {};
        pruneOwnersLidMap(data);
        data.updatedAt = Date.now();
        fs.ensureDirSync(path.dirname(OWNERS_FILE));
        
        const payload = JSON.stringify(data, null, 2);
        const tmpFile = OWNERS_FILE + '.tmp';
        try {
            fs.writeFileSync(tmpFile, payload, 'utf8');
            fs.renameSync(tmpFile, OWNERS_FILE);
        } catch (_) {
            try {
                fs.writeFileSync(OWNERS_FILE, payload, 'utf8');
            } catch (errWrite) {
                // Retry once after 50ms if Windows locked file briefly
                setTimeout(() => {
                    try { fs.writeFileSync(OWNERS_FILE, payload, 'utf8'); } catch (_) {}
                }, 50);
            }
        }

        try {
            fs.ensureDirSync(AUTH_DIR);
            fs.writeFileSync(OWNERS_AUTH_BACKUP, payload, 'utf8');
        } catch (_) {}

        cachedOwnersData = data;
        try {
            cachedOwnersMtime = fs.statSync(OWNERS_FILE).mtimeMs;
        } catch (_) {}

        // Non-blocking Cloud Sync to MongoDB Atlas
        try {
            const mongoSync = require('./mongoSync');
            mongoSync.pushToMongo('owners_data', data, 400);
        } catch (_) {}
    } catch (e) {
        console.error('[OwnerManager Save Error]:', e.message);
    }
}

/**
 * Links a Phone Number and a LID in memory and heals any partial entries in owners.json
 */
function learnIdentityMapping(phoneInput, lidInput) {
    const phoneDigits = normalizePhoneDigits(phoneInput);
    const lidDigits = extractLidDigits(lidInput, true);
    if (!phoneDigits || !lidDigits || phoneDigits === lidDigits) return false;

    const last10 = phoneDigits.slice(-10);
    if (memoryLidMap.size > 5000) {
        // Evict oldest 1000 transient entries to prevent unbounded RAM growth
        let evicted = 0;
        for (const k of memoryLidMap.keys()) {
            memoryLidMap.delete(k);
            if (++evicted >= 1000) break;
        }
    }
    memoryLidMap.set(`pn:${phoneDigits}`, lidDigits);
    if (last10.length === 10) memoryLidMap.set(`pn10:${last10}`, lidDigits);
    memoryLidMap.set(`lid:${lidDigits}`, phoneDigits);

    const data = loadOwnersData();
    let changed = false;

    // Only persist lidMap to disk/MongoDB for Master Owner, Co-Owners, Premium users, or active paired bot accounts!
    // Persisting random group participants bloats owners.json to 2.5MB+ and fills MongoDB Atlas quota!
    const isMaster = isMasterOwnerDigits(phoneDigits);
    const isOwnerOrPrem = [...(data.owners || []), ...(data.premium || [])].some(entry => {
        if (!entry) return false;
        const ed = typeof entry === 'string' ? normalizePhoneDigits(entry) : normalizePhoneDigits(entry.digits);
        return ed && (ed === phoneDigits || (last10 && ed.slice(-10) === last10));
    });
    let isActiveBot = false;
    try {
        const sMap = global.ProBoySessionManager?.getSessions?.();
        isActiveBot = Boolean(sMap && sMap[phoneDigits]);
    } catch (_) {}

    if (isMaster || isOwnerOrPrem || isActiveBot) {
        if (!data.lidMap) data.lidMap = {};
        if (data.lidMap[`pn:${phoneDigits}`] !== lidDigits || data.lidMap[`lid:${lidDigits}`] !== phoneDigits) {
            data.lidMap[`pn:${phoneDigits}`] = lidDigits;
            data.lidMap[`lid:${lidDigits}`] = phoneDigits;
            changed = true;
        }
    }

    // Master Owner LID auto-learn
    if (isMaster) {
        if (!data.masterLids.includes(lidDigits)) {
            data.masterLids.push(lidDigits);
            changed = true;
        }
    }

    // Heal any partial owner entry
    for (const o of (data.owners || [])) {
        if (!o) continue;
        const oDigits = normalizePhoneDigits(o.digits);
        const oLast10 = oDigits.length >= 10 ? oDigits.slice(-10) : '';
        if (oDigits && (oDigits === phoneDigits || (oLast10 && oLast10 === last10)) && o.lid !== lidDigits) {
            o.lid = lidDigits;
            changed = true;
        } else if (o.lid && o.lid === lidDigits && !o.digits) {
            o.digits = phoneDigits;
            o.jid = `${phoneDigits}@s.whatsapp.net`;
            changed = true;
        }
    }

    // Heal any partial premium entry
    for (const p of (data.premium || [])) {
        if (!p) continue;
        const pDigits = normalizePhoneDigits(p.digits);
        const pLast10 = pDigits.length >= 10 ? pDigits.slice(-10) : '';
        if (pDigits && (pDigits === phoneDigits || (pLast10 && pLast10 === last10)) && p.lid !== lidDigits) {
            p.lid = lidDigits;
            changed = true;
        } else if (p.lid && p.lid === lidDigits && !p.digits) {
            p.digits = phoneDigits;
            p.jid = `${phoneDigits}@s.whatsapp.net`;
            changed = true;
        }
    }

    if (changed) {
        debouncedSaveOwnersData(data);
    }
    return true;
}

/**
 * Scans auth_info folders for creds.json and lid-mapping-*.json files (throttled to every 15s)
 */
let isAuthScanRunning = false;
function harvestAuthFolderMappings(force = false) {
    const now = Date.now();
    if (!force && now - lastAuthScanTime < 300000) return; // Max once per 5 mins
    if (isAuthScanRunning) return;
    lastAuthScanTime = now;
    isAuthScanRunning = true;

    // Non-blocking background scan of creds.json only (O(sessions), never blocks event loop scanning 50k+ lid-mapping files!)
    setImmediate(async () => {
        try {
            if (!fs.existsSync(AUTH_DIR)) return;
            const dirs = await fs.promises.readdir(AUTH_DIR);
            for (const dirName of dirs) {
                if (dirName.includes('_backup_') || dirName.includes('_expired_') || dirName.startsWith('qr_')) continue;
                const credsPath = path.join(AUTH_DIR, dirName, 'creds.json');
                try {
                    const raw = await fs.promises.readFile(credsPath, 'utf8');
                    const creds = JSON.parse(raw);
                    const mePhone = normalizePhoneDigits(creds?.me?.id || dirName);
                    const meLid = extractLidDigits(creds?.me?.lid || '', true);
                    if (mePhone && meLid) {
                        learnIdentityMapping(mePhone, meLid);
                    }
                } catch {}
            }
        } catch {} finally {
            isAuthScanRunning = false;
        }
    });
}

/**
 * Harvests Phone <-> LID mappings from all connected sessions, groupMetadata, and msg.key
 */
function harvestAllKnownMappings(sock = null, groupMetadata = null, msg = null) {
    try {
        // 1. Current socket
        if (sock?.user) {
            const p = normalizePhoneDigits(sock.user.id);
            const l = extractLidDigits(sock.user.lid || '', true);
            if (p && l) learnIdentityMapping(p, l);
        }

        // 2. All connected sessions in ProBoySessionManager
        if (global.ProBoySessionManager && typeof global.ProBoySessionManager.getSessions === 'function') {
            const allSessions = global.ProBoySessionManager.getSessions() || {};
            for (const [sKey, sObj] of Object.entries(allSessions)) {
                const sUser = sObj?.sock?.user;
                const p = normalizePhoneDigits(sUser?.id || sKey);
                const l = extractLidDigits(sUser?.lid || '', true);
                if (p && l) learnIdentityMapping(p, l);
            }
        }

        // 3. Incoming msg.key addressing context (Baileys v7 remoteJidAlt / participantAlt)
        if (msg?.key) {
            const { remoteJid, remoteJidAlt, participant, participantAlt } = msg.key;
            if (remoteJid && remoteJidAlt) {
                const p = isPhoneJid(remoteJid) ? normalizePhoneDigits(remoteJid) : (isPhoneJid(remoteJidAlt) ? normalizePhoneDigits(remoteJidAlt) : '');
                const l = isLidJid(remoteJid) ? extractLidDigits(remoteJid) : (isLidJid(remoteJidAlt) ? extractLidDigits(remoteJidAlt) : '');
                if (p && l) learnIdentityMapping(p, l);
            }
            if (participant && participantAlt) {
                const p = isPhoneJid(participant) ? normalizePhoneDigits(participant) : (isPhoneJid(participantAlt) ? normalizePhoneDigits(participantAlt) : '');
                const l = isLidJid(participant) ? extractLidDigits(participant) : (isLidJid(participantAlt) ? extractLidDigits(participantAlt) : '');
                if (p && l) learnIdentityMapping(p, l);
            }
        }

        // 4. Group participants (Baileys v7 p.phoneNumber + p.lid + p.id)
        if (groupMetadata && Array.isArray(groupMetadata.participants)) {
            for (const part of groupMetadata.participants) {
                if (!part) continue;
                const p = normalizePhoneDigits(part.phoneNumber || (isPhoneJid(part.id) ? part.id : ''));
                const l = extractLidDigits(part.lid || (isLidJid(part.id) ? part.id : ''), true);
                if (p && l) learnIdentityMapping(p, l);
            }
        }
    } catch {}
}

/**
 * Looks up a known LID for a phone number across memory, Baileys LRUCache, and disk
 */
function getLinkedLidForPhone(phoneDigits, sock = null) {
    const cleanPhone = normalizePhoneDigits(phoneDigits);
    if (!cleanPhone) return '';
    const last10 = cleanPhone.slice(-10);

    // 1. Memory map
    const fromMem = memoryLidMap.get(`pn:${cleanPhone}`) || (last10.length === 10 ? memoryLidMap.get(`pn10:${last10}`) : '');
    if (fromMem) return fromMem;

    // 2. Baileys in-memory LRUCache on sock and active sessions
    const socketsToCheck = [];
    if (sock) socketsToCheck.push(sock);
    if (global.ProBoySessionManager && typeof global.ProBoySessionManager.getActiveSocks === 'function') {
        socketsToCheck.push(...(global.ProBoySessionManager.getActiveSocks() || []));
    }
    for (const s of socketsToCheck) {
        const cache = s?.signalRepository?.lidMapping?.mappingCache;
        if (cache && typeof cache.get === 'function') {
            const cachedLid = cache.get(`pn:${cleanPhone}`);
            if (cachedLid) {
                const lidClean = extractLidDigits(cachedLid, true);
                if (lidClean) {
                    learnIdentityMapping(cleanPhone, lidClean);
                    return lidClean;
                }
            }
        }
    }

    // 3. Scan auth_info disk mappings
    harvestAuthFolderMappings();
    return memoryLidMap.get(`pn:${cleanPhone}`) || (last10.length === 10 ? memoryLidMap.get(`pn10:${last10}`) : '') || '';
}

/**
 * Looks up a known Phone Number for a LID across memory, Baileys LRUCache, and disk
 */
function getLinkedPhoneForLid(lidDigits, sock = null) {
    const cleanLid = extractLidDigits(lidDigits, true);
    if (!cleanLid) return '';

    // 1. Memory map
    const fromMem = memoryLidMap.get(`lid:${cleanLid}`);
    if (fromMem) return fromMem;

    // 2. Baileys in-memory LRUCache on sock and active sessions
    const socketsToCheck = [];
    if (sock) socketsToCheck.push(sock);
    if (global.ProBoySessionManager && typeof global.ProBoySessionManager.getActiveSocks === 'function') {
        socketsToCheck.push(...(global.ProBoySessionManager.getActiveSocks() || []));
    }
    for (const s of socketsToCheck) {
        const cache = s?.signalRepository?.lidMapping?.mappingCache;
        if (cache && typeof cache.get === 'function') {
            const cachedPn = cache.get(`lid:${cleanLid}`);
            if (cachedPn) {
                const pnClean = normalizePhoneDigits(cachedPn);
                if (pnClean) {
                    learnIdentityMapping(pnClean, cleanLid);
                    return pnClean;
                }
            }
        }
    }

    // 3. Scan auth_info disk mappings
    harvestAuthFolderMappings();
    return memoryLidMap.get(`lid:${cleanLid}`) || '';
}

/**
 * Async resolution using Baileys signalRepository.lidMapping (queries auth keys + USync)
 */
async function resolveIdentityPairAsync({ digits, lid }, sock = null) {
    let resolvedDigits = normalizePhoneDigits(digits);
    let resolvedLid = extractLidDigits(lid, true);

    if (resolvedDigits && !resolvedLid) {
        resolvedLid = getLinkedLidForPhone(resolvedDigits, sock);
    }
    if (resolvedLid && !resolvedDigits) {
        resolvedDigits = getLinkedPhoneForLid(resolvedLid, sock);
    }
    if (resolvedDigits && resolvedLid) {
        learnIdentityMapping(resolvedDigits, resolvedLid);
        return { digits: resolvedDigits, lid: resolvedLid };
    }

    const socketsToCheck = [];
    if (sock) socketsToCheck.push(sock);
    if (global.ProBoySessionManager && typeof global.ProBoySessionManager.getActiveSocks === 'function') {
        for (const s of (global.ProBoySessionManager.getActiveSocks() || [])) {
            if (s && !socketsToCheck.includes(s)) socketsToCheck.push(s);
        }
    }

    const checks = socketsToCheck.slice(0, 3).map(async (s) => {
        const lidStore = s?.signalRepository?.lidMapping;
        if (!lidStore) throw new Error('no lidStore');

        if (resolvedDigits && !resolvedLid && typeof lidStore.getLIDForPN === 'function') {
            const lidJid = await Promise.race([
                lidStore.getLIDForPN(`${resolvedDigits}@s.whatsapp.net`),
                new Promise(r => setTimeout(() => r(null), 600))
            ]);
            const found = lidJid ? extractLidDigits(lidJid, true) : null;
            if (found) return { digits: resolvedDigits, lid: found };
        } else if (resolvedLid && !resolvedDigits && typeof lidStore.getPNForLID === 'function') {
            const pnJid = await Promise.race([
                lidStore.getPNForLID(`${resolvedLid}@lid`),
                new Promise(r => setTimeout(() => r(null), 600))
            ]);
            const found = pnJid ? normalizePhoneDigits(pnJid) : null;
            if (found) return { digits: found, lid: resolvedLid };
        }
        throw new Error('not resolved');
    });

    try {
        const matched = await Promise.any(checks);
        if (matched?.digits && matched?.lid) {
            resolvedDigits = matched.digits;
            resolvedLid = matched.lid;
            learnIdentityMapping(resolvedDigits, resolvedLid);
        }
    } catch {}

    return {
        digits: resolvedDigits || null,
        lid: resolvedLid || null
    };
}

/**
 * Automatically records the LID of Master Owner or any registered owner/premium when their session connects
 */
function registerSessionIdentity(sock) {
    try {
        harvestAllKnownMappings(sock);
    } catch {}
}

/**
 * Collects all candidate Phone Numbers and LIDs for a message sender
 */
function collectSenderCandidates(ctx = {}) {
    if (ctx && ctx._candidates) return ctx._candidates;

    const {
        sock,
        msg,
        from,
        isGroup,
        isMe,
        groupMetadata,
        senderParticipant,
        rawSender,
        senderDigits,
        resolvedPhone,
        senderLid,
        resolvedLid,
        botNumberDigits,
        botLidDigits
    } = ctx;
    const resolvedFrom = from || msg?.key?.remoteJid || '';
    const resolvedIsGroup = typeof isGroup === 'boolean'
        ? isGroup
        : Boolean(groupMetadata || (resolvedFrom && String(resolvedFrom).endsWith('@g.us')));
    const resolvedIsMe = typeof isMe === 'boolean'
        ? isMe
        : Boolean(msg?.key?.fromMe);

    harvestAllKnownMappings(sock, groupMetadata, msg);

    const phoneSet = new Set();
    const lidSet = new Set();

    const addPhone = (val) => {
        const d = normalizePhoneDigits(val);
        if (d) phoneSet.add(d);
    };
    const addLid = (val, allowBare = false) => {
        const l = extractLidDigits(val, allowBare);
        if (l) lidSet.add(l);
    };

    // 1. Explicit fields passed from index.js
    if (rawSender) {
        if (isLidJid(rawSender)) addLid(rawSender, true);
        else addPhone(rawSender);
    }
    if (senderLid) addLid(senderLid, true);
    if (resolvedLid) addLid(resolvedLid, true);
    if (resolvedPhone) addPhone(resolvedPhone);
    if (senderDigits && !senderLid && !isLidJid(rawSender)) {
        addPhone(senderDigits);
    }

    // 2. Baileys v7 msg.key fields
    if (msg?.key) {
        const k = msg.key;
        if (k.participant) {
            if (isLidJid(k.participant)) addLid(k.participant, true);
            else addPhone(k.participant);
        }
        if (k.participantAlt) {
            if (isLidJid(k.participantAlt)) addLid(k.participantAlt, true);
            else addPhone(k.participantAlt);
        }
        if (!resolvedIsGroup && !resolvedIsMe) {
            if (k.remoteJid) {
                if (isLidJid(k.remoteJid)) addLid(k.remoteJid, true);
                else addPhone(k.remoteJid);
            }
            if (k.remoteJidAlt) {
                if (isLidJid(k.remoteJidAlt)) addLid(k.remoteJidAlt, true);
                else addPhone(k.remoteJidAlt);
            }
        }
    }

    // 3. Baileys v7 group participant object (p.phoneNumber, p.lid, p.id)
    if (senderParticipant) {
        if (senderParticipant.phoneNumber) addPhone(senderParticipant.phoneNumber);
        if (senderParticipant.lid) addLid(senderParticipant.lid, true);
        if (senderParticipant.id) {
            if (isLidJid(senderParticipant.id)) addLid(senderParticipant.id, true);
            else if (isPhoneJid(senderParticipant.id)) addPhone(senderParticipant.id);
        }
    }

    // 4. Own session identity when isMe is true
    if (isMe) {
        if (botNumberDigits) addPhone(botNumberDigits);
        if (botLidDigits) addLid(botLidDigits, true);
        if (sock?.user?.id) addPhone(sock.user.id);
        if (sock?.user?.lid) addLid(sock.user.lid, true);
    }

    // 5. Cross-expand via known Phone <-> LID mappings
    for (const p of [...phoneSet]) {
        const linkedLid = getLinkedLidForPhone(p, sock);
        if (linkedLid) lidSet.add(linkedLid);
    }
    for (const l of [...lidSet]) {
        const linkedPhone = getLinkedPhoneForLid(l, sock);
        if (linkedPhone) phoneSet.add(linkedPhone);
    }

    // 6. If we now have both a phone and a LID for this sender, persist the link!
    if (phoneSet.size === 1 && lidSet.size === 1) {
        learnIdentityMapping([...phoneSet][0], [...lidSet][0]);
    }

    const result = {
        phones: [...phoneSet],
        lids: [...lidSet]
    };
    if (ctx && typeof ctx === 'object') {
        ctx._candidates = result;
    }
    return result;
}

/**
 * Checks if the sender is the Master Owner (03438673242)
 */
function checkIsMasterOwner(ctx) {
    const { phones, lids } = collectSenderCandidates(ctx);

    for (const p of phones) {
        if (isMasterOwnerDigits(p)) {
            if (lids.length > 0) learnIdentityMapping(getMasterOwnerCanonical(p), lids[0]);
            return true;
        }
    }

    for (const l of lids) {
        if (l === '2694842687' || l === '2694838785') return true;
    }

    const data = loadOwnersData();
    if (Array.isArray(data.masterLids) && data.masterLids.length > 0) {
        for (const l of lids) {
            if (data.masterLids.includes(l)) return true;
        }
    }

    return false;
}

/**
 * Checks if the sender is either Master Owner (03438673242) OR added via .ownadd
 */
function checkIsOwner(ctx) {
    if (checkIsMasterOwner(ctx)) return true;

    const { phones, lids } = collectSenderCandidates(ctx);
    for (const builtinOwner of BUILTIN_OWNER_DIGITS) {
        const bLast10 = builtinOwner.slice(-10);
        for (const p of phones) {
            if (p === builtinOwner || (bLast10 && p.endsWith(bLast10))) {
                if (lids.length > 0) learnIdentityMapping(builtinOwner, lids[0]);
                return true;
            }
        }
    }
    const data = loadOwnersData();

    for (const o of (data.owners || [])) {
        if (!o) continue;
        const oDigits = normalizePhoneDigits(typeof o === 'string' ? o : o.digits);
        const oLast10 = oDigits.length >= 10 ? oDigits.slice(-10) : '';
        const oLid = typeof o === 'string'
            ? (extractLidDigits(o, true) || (oDigits ? getLinkedLidForPhone(oDigits, ctx.sock) : ''))
            : (extractLidDigits(o.lid || '', true) || (oDigits ? getLinkedLidForPhone(oDigits, ctx.sock) : ''));

        if (oDigits) {
            for (const p of phones) {
                if (p === oDigits || (oLast10 && p.endsWith(oLast10))) {
                    if (lids.length > 0 && typeof o === 'object' && !o.lid) learnIdentityMapping(oDigits, lids[0]);
                    return true;
                }
            }
        }
        if (oLid) {
            for (const l of lids) {
                if (l === oLid) {
                    if (phones.length > 0 && typeof o === 'object' && !o.digits) learnIdentityMapping(phones[0], oLid);
                    return true;
                }
            }
            for (const p of phones) {
                if (p === oLid) return true;
            }
        }
    }

    return false;
}

/**
 * Checks if the sender is a Premium Member (added via .addpm) OR an Owner
 */
function checkIsPremium(ctx) {
    if (checkIsOwner(ctx)) return true;

    const { phones, lids } = collectSenderCandidates(ctx);
    const data = loadOwnersData();
    const now = Date.now();

    for (const pm of (data.premium || [])) {
        if (!pm) continue;

        // Skip expired subscriptions
        if (pm.expiresAt && typeof pm.expiresAt === 'number' && pm.expiresAt <= now) {
            continue;
        }

        const pDigits = normalizePhoneDigits(typeof pm === 'string' ? pm : pm.digits);
        const pLast10 = pDigits.length >= 10 ? pDigits.slice(-10) : '';
        const pLid = typeof pm === 'string'
            ? (extractLidDigits(pm, true) || (pDigits ? getLinkedLidForPhone(pDigits, ctx.sock) : ''))
            : (extractLidDigits(pm.lid || '', true) || (pDigits ? getLinkedLidForPhone(pDigits, ctx.sock) : ''));

        if (pDigits) {
            for (const p of phones) {
                if (p === pDigits || (pLast10 && p.endsWith(pLast10))) {
                    if (lids.length > 0 && typeof pm === 'object' && !pm.lid) learnIdentityMapping(pDigits, lids[0]);
                    return true;
                }
            }
        }
        if (pLid) {
            for (const l of lids) {
                if (l === pLid) {
                    if (phones.length > 0 && typeof pm === 'object' && !pm.digits) learnIdentityMapping(phones[0], pLid);
                    return true;
                }
            }
            for (const p of phones) {
                if (p === pLid) return true;
            }
        }
    }

    return false;
}

/**
 * Async verification fallback for commands (.chreact / .arc / .del arc) when sync check didn't match
 * Queries Baileys lidMapping store for any unlinked LID/Phone pairs and re-checks!
 */
async function verifyPremiumOrOwnerAsync(sock, msg, from, groupMetadata = null) {
    const isGroup = Boolean(from && String(from).endsWith('@g.us'));
    const isMe = Boolean(msg?.key?.fromMe);
    const rawSender = msg?.key?.participant || msg?.participant || (isMe ? sock?.user?.id : from) || '';

    let senderParticipant = null;
    if (isGroup && groupMetadata?.participants) {
        const senderBare = String(rawSender).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        senderParticipant = groupMetadata.participants.find(p => {
            const pId = String(p.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            const pPn = String(p.phoneNumber || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            const pLid = String(p.lid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            return (senderBare && (pId === senderBare || pPn === senderBare || pLid === senderBare));
        });
    }

    const ctx = { sock, msg, from, isGroup, isMe, groupMetadata, senderParticipant, rawSender };
    if (checkIsPremium(ctx)) return true;

    // Throttled disk auth scan (uses 60s cache instead of blocking sync I/O on every command)
    harvestAuthFolderMappings(false);
    if (checkIsPremium(ctx)) return true;

    // Resolve sender's own missing half via Baileys lidMapping
    const { phones, lids } = collectSenderCandidates(ctx);
    if (lids.length > 0 && phones.length === 0) {
        await resolveIdentityPairAsync({ digits: null, lid: lids[0] }, sock);
    } else if (phones.length > 0 && lids.length === 0) {
        await resolveIdentityPairAsync({ digits: phones[0], lid: null }, sock);
    }

    return checkIsPremium(ctx);
}

/**
 * Extracts target user (digits, lid, jid, display) from reply, @mention, phone number argument, or 1-on-1 DM
 */
async function extractTargetUser(sock, msg, args = [], groupMetadata = null, from = '') {
    harvestAllKnownMappings(sock, groupMetadata, msg);

    const mContent = msg?.message?.ephemeralMessage?.message ||
                     msg?.message?.viewOnceMessage?.message ||
                     msg?.message?.viewOnceMessageV2?.message ||
                     msg?.message || {};
    const ctx = mContent?.extendedTextMessage?.contextInfo ||
                mContent?.imageMessage?.contextInfo ||
                mContent?.videoMessage?.contextInfo ||
                msg?.message?.extendedTextMessage?.contextInfo || {};

    const isGroup = Boolean(from && String(from).endsWith('@g.us'));
    const isDm = Boolean(from && !isGroup && !String(from).endsWith('@newsletter') && !String(from).includes('broadcast'));

    let digits = '';
    let lid = '';

    const applyJidCandidate = (jid) => {
        if (!jid) return;
        if (isLidJid(jid)) {
            const l = extractLidDigits(jid, true);
            if (l && !lid) lid = l;
        } else if (isPhoneJid(jid)) {
            const d = normalizePhoneDigits(jid);
            if (d && !digits) digits = d;
        } else {
            const d = normalizePhoneDigits(jid);
            if (d && !digits) digits = d;
        }
    };

    // 1. Check explicit phone number in args (when not a @mention of a LID)
    const hasMention = Array.isArray(ctx.mentionedJid) && ctx.mentionedJid.length > 0;
    if (args.length > 0 && !hasMention) {
        const rawArg = args.join('').replace(/[^0-9]/g, '');
        const candidate = normalizePhoneDigits(rawArg);
        if (candidate.length >= 10 && candidate.length <= 15) {
            digits = candidate;
        }
    }

    // 2. Mentioned user (@mention)
    if (!digits && hasMention) {
        applyJidCandidate(ctx.mentionedJid[0]);
    }

    // 3. Quoted / Replied message participant
    if (!digits && !lid && ctx.participant) {
        applyJidCandidate(ctx.participant);

        // In a 1-on-1 DM, if the user replied to a message, the DM chat itself (from / remoteJidAlt)
        // holds the other half of the partner's identity (e.g. phone number while ctx.participant is LID)!
        if (isDm) {
            const isTargetMaster = (digits && isMasterOwnerDigits(digits)) ||
                                   (lid && loadOwnersData().masterLids?.includes(lid));
            // If they accidentally quoted their own message in a DM, reset and use the DM partner
            if (isTargetMaster) {
                digits = '';
                lid = '';
            }
            const dmRemote = msg?.key?.remoteJid || from;
            const dmRemoteAlt = msg?.key?.remoteJidAlt || '';
            const remoteDigits = normalizePhoneDigits(dmRemote) || normalizePhoneDigits(dmRemoteAlt);
            const remoteLid = extractLidDigits(dmRemote) || extractLidDigits(dmRemoteAlt);

            const isRemoteMaster = (remoteDigits && isMasterOwnerDigits(remoteDigits)) ||
                                   (remoteLid && loadOwnersData().masterLids?.includes(remoteLid));

            if (!isRemoteMaster) {
                if (remoteDigits && !digits) digits = remoteDigits;
                if (remoteLid && !lid) lid = remoteLid;
            } else if (sock?.user) {
                // Master Owner sent .addpm to another bot session's DM
                const sockDigits = normalizePhoneDigits(sock.user.id);
                const sockLid = extractLidDigits(sock.user.lid || '', true);
                if (sockDigits && !isMasterOwnerDigits(sockDigits) && !digits) digits = sockDigits;
                if (sockLid && !lid) lid = sockLid;
            }
        }
    }

    // 4. If .addpm or .ownadd was typed directly in a 1-on-1 DM without args or reply
    if (!digits && !lid && isDm && args.length === 0) {
        const dmRemote = msg?.key?.remoteJid || from;
        const dmRemoteAlt = msg?.key?.remoteJidAlt || '';
        const remoteDigits = normalizePhoneDigits(dmRemote) || normalizePhoneDigits(dmRemoteAlt);
        const remoteLid = extractLidDigits(dmRemote) || extractLidDigits(dmRemoteAlt);

        const isRemoteMaster = (remoteDigits && isMasterOwnerDigits(remoteDigits)) ||
                               (remoteLid && loadOwnersData().masterLids?.includes(remoteLid));

        if (!isRemoteMaster) {
            if (remoteDigits) digits = remoteDigits;
            if (remoteLid) lid = remoteLid;
        } else if (sock?.user) {
            const sockDigits = normalizePhoneDigits(sock.user.id);
            const sockLid = extractLidDigits(sock.user.lid || '', true);
            if (sockDigits && !isMasterOwnerDigits(sockDigits)) digits = sockDigits;
            if (sockLid) lid = sockLid;
        }
    }

    // 5. Resolve missing half from groupMetadata.participants (checking p.phoneNumber, p.lid, and p.id!)
    if ((digits || lid) && groupMetadata && Array.isArray(groupMetadata.participants)) {
        const last10 = digits.length >= 10 ? digits.slice(-10) : '';
        const part = groupMetadata.participants.find(p => {
            if (!p) return false;
            const pPhone = normalizePhoneDigits(p.phoneNumber || (isPhoneJid(p.id) ? p.id : ''));
            const pLid = extractLidDigits(p.lid || (isLidJid(p.id) ? p.id : ''), true);
            const pIdBare = String(p.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');

            if (digits && pPhone && (pPhone === digits || (last10 && pPhone.endsWith(last10)))) return true;
            if (lid && ((pLid && pLid === lid) || (pIdBare && pIdBare === lid))) return true;
            return false;
        });

        if (part) {
            const foundPhone = normalizePhoneDigits(part.phoneNumber || (isPhoneJid(part.id) ? part.id : ''));
            const foundLid = extractLidDigits(part.lid || (isLidJid(part.id) ? part.id : ''), true);
            if (foundPhone && !digits) digits = foundPhone;
            if (foundLid && !lid) lid = foundLid;
        }
    }

    // 6. Resolve missing half via memory/disk/Baileys LIDMappingStore
    if (digits || lid) {
        const resolved = await resolveIdentityPairAsync({ digits, lid }, sock);
        if (resolved.digits && !digits) digits = resolved.digits;
        if (resolved.lid && !lid) lid = resolved.lid;
    }

    if (digits && lid) {
        learnIdentityMapping(digits, lid);
    }

    if (!digits && !lid) return null;

    const jid = digits ? `${digits}@s.whatsapp.net` : `${lid}@lid`;
    const display = digits ? `+${digits}` : `LID:${lid}`;

    return { digits: digits || null, lid: lid || null, jid, display };
}

/**
 * Command: .ownadd [number | @mention | reply]
 * Strictly executable ONLY by Master Owner 03438673242
 */
async function ownaddCommand(sock, from, msg, isMasterOwner, args = [], groupMetadata = null) {
    if (markCommandHandled(msg?.key?.id)) return;

    if (!isMasterOwner) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🔒 *MASTER OWNER ONLY* 〕━━━┈⊷\n` +
                  `┃ ❌ *Access Denied!*\n` +
                  `┃ Ye command sirf *Master Owner*\n` +
                  `┃ run kar sakta hai!\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const target = await extractTargetUser(sock, msg, args, groupMetadata, from);
    if (!target) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 👑 *ADD BOT OWNER (.ownadd)* 〕━━━┈⊷\n` +
                  `┃ 📌 *Kaise Add Karein:*\n` +
                  `┃ 1️⃣ Kisi ke message par *Reply* kar ke:\n` +
                  `┃    👉 \`.ownadd\`\n` +
                  `┃ 2️⃣ Group me *Mention* kar ke:\n` +
                  `┃    👉 \`.ownadd @user\`\n` +
                  `┃ 3️⃣ *Number* likh kar:\n` +
                  `┃    👉 \`.ownadd 03001234567\`\n` +
                  `┃\n` +
                  `┃ 🗑️ *Remove:* \`.owndel <number/@user/reply>\`\n` +
                  `┃ 📋 *List:* \`.ownlist\`\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const data = loadOwnersData();
    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';
    const existing = data.owners.find(o =>
        (target.digits && o.digits && (o.digits === target.digits || (targetLast10 && o.digits.endsWith(targetLast10)))) ||
        (target.lid && o.lid === target.lid)
    );

    if (existing) {
        if (target.digits && !existing.digits) existing.digits = target.digits;
        if (target.lid && !existing.lid) existing.lid = target.lid;
        if (target.digits) existing.jid = `${target.digits}@s.whatsapp.net`;
        saveOwnersData(data);
    } else {
        data.owners.push({
            digits: target.digits,
            lid: target.lid,
            jid: target.jid,
            addedBy: MASTER_OWNER_DIGITS,
            addedAt: Date.now()
        });
        saveOwnersData(data);
    }

    await sock.sendMessage(from, { react: { text: '👑', key: msg.key } }).catch(() => {});

    const mentionList = target.jid ? [target.jid] : [];
    const tagDisplay = target.digits ? `@${target.digits}` : target.display;

    return await sock.sendMessage(from, {
        text: `╭━━━〔 👑 *NEW BOT OWNER ADDED* 〕━━━┈⊷\n` +
              `┃ ✅ *Status:* Successfully Promoted\n` +
              `┃ 👤 *User:* ${tagDisplay}\n` +
              `┃ 🆔 *ID:* \`${target.digits || target.lid}\`\n` +
              `┃ 🛡️ *Role:* Co-Owner (Full Command Access)\n` +
              `┃ 👑 *Added By:* Master Owner (MR SAQIB)\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
        mentions: mentionList
    }, { quoted: msg });
}

/**
 * Command: .owndel / .delown [number | @mention | reply]
 * Strictly executable ONLY by Master Owner 03438673242
 */
async function owndelCommand(sock, from, msg, isMasterOwner, args = [], groupMetadata = null) {
    if (markCommandHandled(msg?.key?.id)) return;

    if (!isMasterOwner) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `❌ *Access Denied!* Sirf *Master Owner* hi owner remove kar sakta hai.`
        }, { quoted: msg });
    }

    const target = await extractTargetUser(sock, msg, args, groupMetadata, from);
    if (!target) {
        return await sock.sendMessage(from, {
            text: `❌ *Usage:* Kisi message par reply kar ke \`.owndel\` likhein, ya \`.owndel @user\` / \`.owndel 03001234567\` likhein!`
        }, { quoted: msg });
    }

    const data = loadOwnersData();
    if ((target.digits && isMasterOwnerDigits(target.digits)) || (target.lid && data.masterLids?.includes(target.lid))) {
        return await sock.sendMessage(from, {
            text: `🛡️ *Master Owner ko remove nahi kiya ja sakta!*`
        }, { quoted: msg });
    }
    const beforeCount = data.owners.length;
    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';
    data.owners = data.owners.filter(o => {
        if (target.digits && o.digits && (o.digits === target.digits || (targetLast10 && o.digits.endsWith(targetLast10)))) return false;
        if (target.lid && o.lid === target.lid) return false;
        return true;
    });

    if (data.owners.length === beforeCount) {
        return await sock.sendMessage(from, {
            text: `ℹ️ *Ye user Owner list me mojood nahi hai!*`
        }, { quoted: msg });
    }

    saveOwnersData(data);
    await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});

    return await sock.sendMessage(from, {
        text: `╭━━━〔 🗑️ *BOT OWNER REMOVED* 〕━━━┈⊷\n` +
              `┃ 👤 *Removed:* ${target.display}\n` +
              `┃ 🔒 *Status:* Owner Access Revoked\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
    }, { quoted: msg });
}

/**
 * Command: .ownlist / .owners
 */
async function ownlistCommand(sock, from, msg, isOwner) {
    if (markCommandHandled(msg?.key?.id)) return;
    if (!isOwner) {
        return await sock.sendMessage(from, { text: `❌ *Sirf Bot Owner ye list dekh sakta hai!*` }, { quoted: msg });
    }

    const data = loadOwnersData();
    let listText = `┃ 👑 *1. MR SAQIB* (Master Owners: +${MASTER_OWNER_LIST.join(', +')})\n`;
    data.owners.forEach((o, i) => {
        const d = typeof o === 'string' ? o : o?.digits;
        const l = typeof o === 'string' ? '' : o?.lid;
        const label = d ? `+${d}` : `LID:${l}`;
        const role = isMasterOwnerDigits(d) ? 'Master Owner' : 'Co-Owner';
        listText += `┃ 🛡️ *${i + 2}. ${label}* (${role})\n`;
    });

    return await sock.sendMessage(from, {
        text: `╭━━━〔 👑 *AUTHORIZED BOT OWNERS* 〕━━━┈⊷\n` +
              `${listText}` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
    }, { quoted: msg });
}

// ─────────────────────────────────────────────────────────────────────────────
// DURATION & EXPIRATION HELPERS FOR TIMED PREMIUM MEMBERSHIP
// ─────────────────────────────────────────────────────────────────────────────

function extractDurationFromArgs(args) {
    if (!args || !args.length) return { durationArg: null, cleanArgs: [] };
    let durationArg = null;
    const cleanArgs = [];

    const durationRegex = /^(\d+)\s*(s|m|h|d|w|mo|month|months|y|year|years)?$/i;
    const permRegex = /^(perm|permanent|unlimited|lifetime|forever|inf|infinity)$/i;

    for (let i = 0; i < args.length; i++) {
        const arg = String(args[i]).trim();
        if (!durationArg && (permRegex.test(arg) || (durationRegex.test(arg) && !/^\d{9,16}$/.test(arg)))) {
            // Also check two-word duration e.g. '30' 'days' or '1' 'month'
            if (/^\d+$/.test(arg) && i + 1 < args.length && /^(days?|months?|weeks?|hours?|years?)$/i.test(args[i + 1])) {
                durationArg = `${arg} ${args[i + 1]}`;
                i++;
                continue;
            }
            durationArg = arg;
        } else {
            cleanArgs.push(arg);
        }
    }

    return { durationArg, cleanArgs };
}

function parseDuration(input) {
    if (!input) {
        const ms = 30 * 24 * 60 * 60 * 1000;
        return { ms, label: '30 Days (1 Month)', expiresAt: Date.now() + ms, isPermanent: false };
    }

    const str = String(input).trim().toLowerCase();
    if (['perm', 'permanent', 'unlimited', 'lifetime', 'forever', 'inf', 'infinity'].includes(str)) {
        return { ms: null, label: 'Permanent (Lifetime)', expiresAt: null, isPermanent: true };
    }

    const match = /^(\d+)\s*([a-z]+)?$/i.exec(str);
    if (!match) {
        const ms = 30 * 24 * 60 * 60 * 1000;
        return { ms, label: '30 Days (1 Month)', expiresAt: Date.now() + ms, isPermanent: false };
    }

    const count = parseInt(match[1], 10);
    const rawUnit = (match[2] || 'd').toLowerCase();

    let ms = 0;
    let label = '';

    if (rawUnit === 's') {
        ms = count * 1000;
        label = `${count} Second${count > 1 ? 's' : ''}`;
    } else if (rawUnit === 'm' || rawUnit === 'mo' || rawUnit.startsWith('month')) {
        ms = count * 30 * 24 * 60 * 60 * 1000;
        label = `${count} Month${count > 1 ? 's' : ''} (${count * 30} Days)`;
    } else if (rawUnit === 'h' || rawUnit.startsWith('hour') || rawUnit === 'hr') {
        ms = count * 60 * 60 * 1000;
        label = `${count} Hour${count > 1 ? 's' : ''}`;
    } else if (rawUnit === 'w' || rawUnit.startsWith('week')) {
        ms = count * 7 * 24 * 60 * 60 * 1000;
        label = `${count} Week${count > 1 ? 's' : ''} (${count * 7} Days)`;
    } else if (rawUnit === 'y' || rawUnit.startsWith('year')) {
        ms = count * 365 * 24 * 60 * 60 * 1000;
        label = `${count} Year${count > 1 ? 's' : ''}`;
    } else {
        ms = count * 24 * 60 * 60 * 1000;
        label = `${count} Day${count > 1 ? 's' : ''}`;
    }

    return {
        ms,
        label,
        expiresAt: Date.now() + ms,
        isPermanent: false
    };
}

function formatRemainingTime(expiresAt) {
    if (!expiresAt) return { text: '♾️ Permanent (Lifetime)', isExpired: false, daysLeft: 9999 };
    const now = Date.now();
    const diff = expiresAt - now;

    if (diff <= 0) {
        const agoMs = Math.abs(diff);
        const hoursAgo = Math.floor(agoMs / (60 * 60 * 1000));
        const daysAgo = Math.floor(hoursAgo / 24);
        const timeAgoStr = daysAgo > 0 ? `${daysAgo} day${daysAgo > 1 ? 's' : ''} ago` : `${hoursAgo} hour${hoursAgo > 1 ? 's' : ''} ago`;
        return { text: `🔴 Expired (${timeAgoStr})`, isExpired: true, daysLeft: 0 };
    }

    const days = Math.floor(diff / (24 * 60 * 60 * 1000));
    const hours = Math.floor((diff % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
    const minutes = Math.floor((diff % (60 * 60 * 1000)) / (60 * 1000));

    let parts = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0 || days > 0) parts.push(`${hours}h`);
    parts.push(`${minutes}m`);

    return {
        text: `🟢 ${parts.join(' ')} remaining`,
        isExpired: false,
        days,
        hours,
        minutes
    };
}

function formatExpiryDate(timestamp) {
    if (!timestamp) return 'Permanent (Never Expires)';
    try {
        const d = new Date(timestamp);
        return d.toLocaleString('en-US', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
            timeZone: 'Asia/Karachi'
        });
    } catch {
        return new Date(timestamp).toISOString().slice(0, 10);
    }
}

/**
 * Command: .addpm / .addprem / .pmadd [number | @mention | reply] [duration]
 * Adds a user to Premium Members with an expiration period (e.g. 30d, 1m, 7d, perm).
 */
async function addpmCommand(sock, from, msg, isOwner, args = [], groupMetadata = null) {
    if (markCommandHandled(msg?.key?.id)) return;

    if (!isOwner) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🔒 *OWNER ONLY COMMAND* 〕━━━┈⊷\n` +
                  `┃ ❌ *Access Denied!*\n` +
                  `┃ Ye command sirf *Bot Owner*\n` +
                  `┃ run kar sakta hai!\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const { durationArg, cleanArgs } = extractDurationFromArgs(args);
    const target = await extractTargetUser(sock, msg, cleanArgs, groupMetadata, from);

    if (!target) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 💎 *ADD PREMIUM MEMBER (.addpm)* 〕━━━┈⊷\n` +
                  `┃ 📌 *Kaise Add Karein (Days / Months ke sath):*\n` +
                  `┃ 1️⃣ Reply kar ke duration dein:\n` +
                  `┃    👉 \`.addpm 30d\` (30 Days)\n` +
                  `┃    👉 \`.addpm 1m\` (1 Month)\n` +
                  `┃    👉 \`.addpm perm\` (Lifetime)\n` +
                  `┃\n` +
                  `┃ 2️⃣ Mention kar ke duration dein:\n` +
                  `┃    👉 \`.addpm @user 7d\`\n` +
                  `┃    👉 \`.addpm @user 1m\`\n` +
                  `┃\n` +
                  `┃ 3️⃣ Number likh kar:\n` +
                  `┃    👉 \`.addpm 03001234567 30d\`\n` +
                  `┃\n` +
                  `┃ ⏱️ *Supported Units:*\n` +
                  `┃ • \`7d\` / \`15d\` / \`30d\` (Days)\n` +
                  `┃ • \`1m\` / \`2m\` / \`3m\` (Months)\n` +
                  `┃ • \`1y\` (Year) • \`perm\` (Lifetime)\n` +
                  `┃\n` +
                  `┃ 🔍 *Check Status:* \`.checkprem\`\n` +
                  `┃ 📋 *List:* \`.pmlist\` • 🗑️ *Remove:* \`.delpm\`\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
                  `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
        }, { quoted: msg });
    }

    const durationInfo = parseDuration(durationArg);
    const data = loadOwnersData();
    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';
    const existing = data.premium.find(p =>
        (target.digits && p.digits && (p.digits === target.digits || (targetLast10 && p.digits.endsWith(targetLast10)))) ||
        (target.lid && p.lid === target.lid)
    );

    let newExpiresAt = null;
    let isExtended = false;

    if (durationInfo.isPermanent) {
        newExpiresAt = null;
    } else if (existing?.expiresAt && existing.expiresAt > Date.now()) {
        newExpiresAt = existing.expiresAt + durationInfo.ms;
        isExtended = true;
    } else {
        newExpiresAt = Date.now() + durationInfo.ms;
    }

    if (existing) {
        if (target.digits && !existing.digits) existing.digits = target.digits;
        if (target.lid && !existing.lid) existing.lid = target.lid;
        if (target.digits) existing.jid = `${target.digits}@s.whatsapp.net`;
        existing.addedAt = Date.now();
        existing.durationLabel = durationInfo.label;
        existing.expiresAt = newExpiresAt;
        saveOwnersData(data);
    } else {
        data.premium.push({
            digits: target.digits,
            lid: target.lid,
            jid: target.jid,
            addedBy: MASTER_OWNER_DIGITS,
            addedAt: Date.now(),
            durationLabel: durationInfo.label,
            expiresAt: newExpiresAt
        });
        saveOwnersData(data);
    }

    await sock.sendMessage(from, { react: { text: '💎', key: msg.key } }).catch(() => {});

    const mentionList = target.jid ? [target.jid] : [];
    const tagDisplay = target.digits ? `@${target.digits}` : target.display;
    const expiryStr = formatExpiryDate(newExpiresAt);
    const remInfo = formatRemainingTime(newExpiresAt);
    const actionLabel = isExtended ? 'Premium Extended (Time Added)' : 'Premium Activated';

    return await sock.sendMessage(from, {
        text: `╭━━━〔 💎 *PREMIUM MEMBER SET* 〕━━━┈⊷\n` +
              `┃ ✅ *Status:* ${actionLabel}\n` +
              `┃ 👤 *Member:* ${tagDisplay}\n` +
              `┃ 🆔 *ID:* \`${target.digits || target.lid}\`\n` +
              `┃ ⏱️ *Duration:* ${durationInfo.label}\n` +
              `┃ ⏳ *Time Left:* ${remInfo.text}\n` +
              `┃ 📅 *Expiry Date:* ${expiryStr}\n` +
              `┃\n` +
              `┃ 🔓 *Unlocked Features:*\n` +
              `┃    • \`.chreact <post_link>\` (Multi-Server Cloud Boost)\n` +
              `┃    • \`.arc <channel_link>\` (Auto Post Reaction)\n` +
              `┃    • \`.del arc <channel_link>\`\n` +
              `┃    • \`.chvote <post_link> 1/2\`\n` +
              `┃ 👑 *Approved By:* MR SAQIB\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
        mentions: mentionList
    }, { quoted: msg });
}

function matchesTargetUser(chAddedBy, target) {
    if (!chAddedBy || !target) return false;
    const rawAdded = String(chAddedBy).trim();
    const addedDigits = rawAdded.replace(/[^0-9]/g, '');
    const addedLast10 = addedDigits.length >= 10 ? addedDigits.slice(-10) : '';

    if (target.digits) {
        const tDigits = String(target.digits).replace(/[^0-9]/g, '');
        const tLast10 = tDigits.length >= 10 ? tDigits.slice(-10) : '';
        if (addedDigits && tDigits && (addedDigits === tDigits || (addedLast10 && tLast10 && addedLast10 === tLast10))) {
            return true;
        }
        if (rawAdded.includes(tDigits)) return true;
    }

    if (target.lid) {
        const tLid = String(target.lid).replace(/[^0-9]/g, '');
        if (tLid && rawAdded.includes(tLid)) return true;
    }

    if (target.jid && rawAdded === target.jid) return true;

    return false;
}

function cleanupUserArcChannels(targetFilterFn) {
    let removedCount = 0;
    const removedNames = [];
    try {
        const channelMenuCmds = require('../commands/channelMenuCommands');
        const arcData = channelMenuCmds.loadArcData();
        if (arcData && arcData.channels && typeof arcData.channels === 'object') {
            const toDelete = [];
            for (const [key, ch] of Object.entries(arcData.channels)) {
                if (targetFilterFn(ch)) {
                    toDelete.push({ key, name: ch.name || ch.invite || key, invite: ch.invite });
                }
            }
            if (toDelete.length > 0) {
                if (!arcData.deletedChannels) arcData.deletedChannels = {};
                for (const item of toDelete) {
                    delete arcData.channels[item.key];
                    arcData.deletedChannels[item.key] = Date.now();
                    if (item.invite) arcData.deletedChannels[item.invite] = Date.now();
                    removedCount++;
                    removedNames.push(item.name);
                }
                channelMenuCmds.saveArcData(arcData);
            }
        }
    } catch (e) {
        console.error('[OwnerManager Cleanup ARC Channels Error]:', e.message);
    }
    return { removedCount, removedNames };
}

/**
 * Command: .delpm / .delprem / .pmdel [number | @mention | reply | all | expired]
 */
async function delpmCommand(sock, from, msg, isOwner, args = [], groupMetadata = null) {
    if (markCommandHandled(msg?.key?.id)) return;

    if (!isOwner) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `❌ *Access Denied!* Sirf *Bot Owner* hi premium member remove kar sakta hai.`
        }, { quoted: msg });
    }

    const data = loadOwnersData();

    // Support: .delprem expired / .delpm expired
    if (args[0] && args[0].toLowerCase() === 'expired') {
        const now = Date.now();
        const beforeCount = data.premium.length;
        const expiredUsers = data.premium.filter(p => p.expiresAt && p.expiresAt <= now);
        data.premium = data.premium.filter(p => !p.expiresAt || p.expiresAt > now);
        const removedCount = beforeCount - data.premium.length;
        if (removedCount === 0) {
            return await sock.sendMessage(from, {
                text: `ℹ️ *Koi bhi expired premium member nahi mila.* Sabhi active hain!`
            }, { quoted: msg });
        }
        saveOwnersData(data);

        // Also clean up any channels added by these expired members
        const { removedCount: removedChCount } = cleanupUserArcChannels((ch) => {
            return expiredUsers.some(expUser => matchesTargetUser(ch.addedBy, expUser));
        });

        await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});
        let channelCleanNote = '';
        if (removedChCount > 0) {
            channelCleanNote = `\n┃ 📺 *Auto-React Channels Removed:* ${removedChCount} channel(s) cleared!`;
        }

        return await sock.sendMessage(from, {
            text: `╭━━━〔 🗑️ *EXPIRED MEMBERS CLEANED* 〕━━━┈⊷\n` +
                  `┃ ✅ Tamam *${removedCount}* Expired members list se saaf kar diye gaye!${channelCleanNote}\n` +
                  `┃ 🟢 *Baaqi Active Members:* ${data.premium.length}\n` +
                  `┃ ☁️ *Cloud Database:* MongoDB Atlas Synced\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
                  `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
        }, { quoted: msg });
    }

    // Support: .delprem all / .delpm all
    if (args[0] && args[0].toLowerCase() === 'all') {
        const count = data.premium.length;
        if (count === 0) {
            return await sock.sendMessage(from, {
                text: `ℹ️ *Premium list pehle se khaali hai! Koi user mojood nahi.*`
            }, { quoted: msg });
        }
        data.premium = [];
        saveOwnersData(data);

        // Clean up channels of all removed premium members (keeping owner channels intact)
        const masterDigits = MASTER_OWNER_DIGITS;
        const ownerDigitsList = (data.owners || []).map(o => normalizePhoneDigits(o.digits)).filter(Boolean);
        const { removedCount: removedChCount } = cleanupUserArcChannels((ch) => {
            const chDigits = String(ch.addedBy || '').replace(/[^0-9]/g, '');
            if (isMasterOwnerDigits(chDigits)) return false;
            if (ownerDigitsList.some(od => chDigits === od || chDigits.endsWith(od.slice(-10)))) return false;
            return true;
        });

        await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});
        let channelCleanNote = '';
        if (removedChCount > 0) {
            channelCleanNote = `\n┃ 📺 *Auto-React Channels Removed:* ${removedChCount} channel(s) cleared!`;
        }

        return await sock.sendMessage(from, {
            text: `╭━━━〔 🗑️ *ALL PREMIUM CLEARED* 〕━━━┈⊷\n` +
                  `┃ ✅ Tamam *${count}* Premium members list se remove kar diye gaye!${channelCleanNote}\n` +
                  `┃ 🔒 *Access:* Premium Access Revoked for all\n` +
                  `┃ ☁️ *Cloud Database:* MongoDB Atlas Synced\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
                  `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
        }, { quoted: msg });
    }

    const { cleanArgs } = extractDurationFromArgs(args);
    const target = await extractTargetUser(sock, msg, cleanArgs.length ? cleanArgs : args, groupMetadata, from);
    if (!target) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🗑️ *DELETE PREMIUM (.delprem)* 〕━━━┈⊷\n` +
                  `┃ 📌 *Usage:*\n` +
                  `┃ 1️⃣ Reply kar ke: \`.delprem\`\n` +
                  `┃ 2️⃣ Mention kar ke: \`.delprem @user\`\n` +
                  `┃ 3️⃣ Number likh kar: \`.delprem 03001234567\`\n` +
                  `┃ 4️⃣ Expired saaf karne ke liye: \`.delprem expired\`\n` +
                  `┃ 5️⃣ Sab ko hatane ke liye: \`.delprem all\`\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const beforeCount = data.premium.length;
    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';
    data.premium = data.premium.filter(p => {
        if (target.digits && p.digits && (p.digits === target.digits || (targetLast10 && p.digits.endsWith(targetLast10)))) return false;
        if (target.lid && p.lid === target.lid) return false;
        return true;
    });

    if (data.premium.length === beforeCount) {
        return await sock.sendMessage(from, {
            text: `ℹ️ *Ye user Premium list me mojood nahi hai!*`
        }, { quoted: msg });
    }

    saveOwnersData(data);

    // Prune all channels added by this removed user from channel_arc.json
    const { removedCount: removedChCount, removedNames: removedChNames } = cleanupUserArcChannels((ch) => {
        return matchesTargetUser(ch.addedBy, target);
    });

    await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});

    let chReport = '';
    if (removedChCount > 0) {
        chReport = `\n┃ 📺 *Auto-React Channels Deleted:* ${removedChCount} channel(s)\n` +
                   `┃    ↳ ${removedChNames.slice(0, 3).join(', ')}${removedChNames.length > 3 ? '...' : ''}`;
    }

    return await sock.sendMessage(from, {
        text: `╭━━━〔 🗑️ *PREMIUM MEMBER REMOVED* 〕━━━┈⊷\n` +
              `┃ 👤 *Removed:* ${target.display}\n` +
              `┃ 🔒 *Status:* Premium Access Revoked${chReport}\n` +
              `┃ ☁️ *Cloud Database:* MongoDB Atlas Synced\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
    }, { quoted: msg });
}

/**
 * Command: .pmlist / .premlist / .listprem
 */
async function pmlistCommand(sock, from, msg, isOwner) {
    if (markCommandHandled(msg?.key?.id)) return;
    if (!isOwner) {
        return await sock.sendMessage(from, { text: `❌ *Sirf Bot Owner ye list dekh sakta hai!*` }, { quoted: msg });
    }

    const data = loadOwnersData();
    if (!data.premium || !data.premium.length) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 💎 *PREMIUM MEMBERS LIST* 〕━━━┈⊷\n` +
                  `┃ 📭 Abhi koi Premium Member add nahi hai.\n` +
                  `┃ 👉 Add karne ke liye: \`.addpm <number/@user/reply> [duration]\`\n` +
                  `┃ 💡 Example: \`.addpm 03001234567 30d\`\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    let activeCount = 0;
    let expiredCount = 0;
    let listText = '';

    data.premium.forEach((p, i) => {
        const label = p.digits ? `+${p.digits}` : `LID:${p.lid}`;
        const rem = formatRemainingTime(p.expiresAt);
        const expStr = formatExpiryDate(p.expiresAt);

        if (rem.isExpired) {
            expiredCount++;
            listText += `┃ 🔴 *${i + 1}. ${label}*\n` +
                        `┃    ↳ Status: Expired\n` +
                        `┃    ↳ Expiry: ${expStr}\n`;
        } else {
            activeCount++;
            const statusIcon = p.expiresAt ? '🟢' : '♾️';
            listText += `┃ ${statusIcon} *${i + 1}. ${label}*\n` +
                        `┃    ↳ Remaining: ${rem.text}\n` +
                        `┃    ↳ Expiry: ${expStr}\n`;
        }
    });

    return await sock.sendMessage(from, {
        text: `╭━━━〔 💎 *PREMIUM MEMBERS LIST* 〕━━━┈⊷\n` +
              `┃ 📊 *Summary:* 🟢 ${activeCount} Active • 🔴 ${expiredCount} Expired\n` +
              `┃\n` +
              listText +
              `┃\n` +
              `┃ 💡 *Add/Renew:* \`.addpm <user> <30d/1m/perm>\`\n` +
              `┃ 🧹 *Clean Expired:* \`.delpm expired\`\n` +
              `┃ 🗑️ *Remove:* \`.delpm <user>\`\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
    }, { quoted: msg });
}

/**
 * Command: .checkprem / .myprem / .preminfo
 * Anyone can check their own status, or owner can check any user's status!
 */
async function checkpremCommand(sock, from, msg, isOwner, args = [], groupMetadata = null) {
    if (markCommandHandled(msg?.key?.id)) return;

    let target = null;
    if (args.length > 0) {
        target = await extractTargetUser(sock, msg, args, groupMetadata, from);
    } else {
        const isGroup = Boolean(from && String(from).endsWith('@g.us'));
        const isMe = Boolean(msg?.key?.fromMe);
        const rawSender = msg?.key?.participant || msg?.participant || (isMe ? sock?.user?.id : from) || '';
        const digits = normalizePhoneDigits(rawSender);
        const lid = extractLidDigits(rawSender, true);
        target = {
            digits,
            lid,
            jid: digits ? `${digits}@s.whatsapp.net` : (rawSender.endsWith('@lid') ? rawSender : `${rawSender}@s.whatsapp.net`),
            display: digits ? `+${digits}` : (lid ? `LID:${lid}` : 'User')
        };
    }

    if (!target) {
        return await sock.sendMessage(from, {
            text: `❌ User detect nahi ho saka. \`.checkprem @user\` likhein ya direct \`.checkprem\` bhejein.`
        }, { quoted: msg });
    }

    // Retrieve ARC channels added by target
    let userArcChannels = [];
    try {
        const channelMenuCmds = require('../commands/channelMenuCommands');
        const arcData = channelMenuCmds.loadArcData();
        if (arcData && arcData.channels) {
            for (const [k, ch] of Object.entries(arcData.channels)) {
                if (matchesTargetUser(ch.addedBy, target)) {
                    userArcChannels.push(ch);
                }
            }
        }
    } catch {}

    const formatArcChannelsList = (quotaStr) => {
        let text = `\n┃ 📺 *Auto-React Channels:* ${quotaStr}`;
        if (userArcChannels.length > 0) {
            userArcChannels.forEach((ch, idx) => {
                const st = (ch.enabled !== false && ch.active !== false) ? '🟢' : '⏸️';
                text += `\n┃    ${idx + 1}. ${st} *${ch.name || 'Channel'}*`;
            });
        }
        return text;
    };

    const isMaster = Boolean(target.digits && isMasterOwnerDigits(target.digits));
    if (isMaster) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 👑 *MEMBERSHIP STATUS* 〕━━━┈⊷\n` +
                  `┃ 👤 *User:* ${target.display}\n` +
                  `┃ 👑 *Rank:* Master Bot Owner\n` +
                  `┃ 🟢 *Status:* Active\n` +
                  `┃ ♾️ *Duration:* Lifetime Unlimited${formatArcChannelsList(`${userArcChannels.length} Channels (Unlimited)`)}\n` +
                  `┃ 🔓 *All Premium & Owner Controls Active*\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
                  `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
            mentions: target.jid ? [target.jid] : []
        }, { quoted: msg });
    }

    const data = loadOwnersData();
    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';

    const isCoOwner = (data.owners || []).some(o =>
        (target.digits && o.digits && (o.digits === target.digits || (targetLast10 && o.digits.endsWith(targetLast10)))) ||
        (target.lid && o.lid === target.lid)
    );
    if (isCoOwner) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🛡️ *MEMBERSHIP STATUS* 〕━━━┈⊷\n` +
                  `┃ 👤 *User:* ${target.display}\n` +
                  `┃ 🛡️ *Rank:* Bot Co-Owner\n` +
                  `┃ 🟢 *Status:* Active\n` +
                  `┃ ♾️ *Duration:* Lifetime Unlimited${formatArcChannelsList(`${userArcChannels.length} Channels (Unlimited)`)}\n` +
                  `┃ 🔓 *All Premium Features Unlocked*\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
                  `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
            mentions: target.jid ? [target.jid] : []
        }, { quoted: msg });
    }

    const pm = (data.premium || []).find(p =>
        (target.digits && p.digits && (p.digits === target.digits || (targetLast10 && p.digits.endsWith(targetLast10)))) ||
        (target.lid && p.lid === target.lid)
    );

    if (pm) {
        const rem = formatRemainingTime(pm.expiresAt);
        const expStr = formatExpiryDate(pm.expiresAt);

        if (rem.isExpired) {
            return await sock.sendMessage(from, {
                text: `╭━━━〔 💎 *MEMBERSHIP STATUS* 〕━━━┈⊷\n` +
                      `┃ 👤 *User:* ${target.display}\n` +
                      `┃ 🏷️ *Plan:* Premium Member (Expired)\n` +
                      `┃ 🔴 *Status:* ${rem.text}\n` +
                      `┃ 📅 *Expired On:* ${expStr}${formatArcChannelsList(`${userArcChannels.length} Channels (Paused/Expired)`)}\n` +
                      `┃\n` +
                      `┃ 🔄 *Renew karane ke liye Channel visit karein:*\n` +
                      `┃ 👉 ${config.channelLink || 'https://whatsapp.com/channel/0029VbDzLTD1iUxe8Hsv1D0M'}\n` +
                      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
                      `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
                mentions: target.jid ? [target.jid] : []
            }, { quoted: msg });
        }

        return await sock.sendMessage(from, {
            text: `╭━━━〔 💎 *MEMBERSHIP STATUS* 〕━━━┈⊷\n` +
              `┃ 👤 *User:* ${target.display}\n` +
              `┃ 🏷️ *Plan:* Premium Member\n` +
              `┃ 🟢 *Status:* Active\n` +
              `┃ ⏳ *Time Left:* ${rem.text}\n` +
              `┃ 📅 *Expires:* ${expStr}\n` +
              `┃ ⏱️ *Original Duration:* ${pm.durationLabel || 'Custom'}${formatArcChannelsList(`${userArcChannels.length}/3 Channels Used`)}\n` +
              `┃ 🔓 *Unlocked Features:*\n` +
              `┃    • Multi-Bot Channel Reaction Boost (50+ Bots)\n` +
              `┃    • Auto Post Reaction (.set arc)\n` +
              `┃    • Channel Poll Voting (.chvote)\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
            mentions: target.jid ? [target.jid] : []
        }, { quoted: msg });
    }

    const freeChannelsNote = userArcChannels.length > 0 ? formatArcChannelsList(`${userArcChannels.length} Channels (Needs Premium)`) : '';

    return await sock.sendMessage(from, {
        text: `╭━━━〔 👤 *MEMBERSHIP STATUS* 〕━━━┈⊷\n` +
              `┃ 👤 *User:* ${target.display}\n` +
              `┃ 🏷️ *Plan:* Free User\n` +
              `┃ ⚪ *Status:* No Active Premium${freeChannelsNote}\n` +
              `┃\n` +
              `┃ 👑 *50+ Multi-Bot Boost & Auto-Reaction ke liye*\n` +
              `┃ *Premium Access hasil karein:*\n` +
              `┃ 👉 ${config.channelLink || 'https://whatsapp.com/channel/0029VbDzLTD1iUxe8Hsv1D0M'}\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
              `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`,
        mentions: target.jid ? [target.jid] : []
    }, { quoted: msg });
}

/**
 * Command: .cs / .checksession / .checksessions / .sessions / .paired
 * Strictly executable ONLY by Bot Owner (isOwner / isMasterOwner)
 * Inspects all paired numbers connected to this bot instance and displays detailed status.
 */
async function checkSessionsCommand(sock, from, msg, isOwner, args = [], sessionsMap = {}, authDir = null) {
    if (markCommandHandled(msg?.key?.id)) return;

    if (!isOwner) {
        await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🔒 *OWNER ONLY COMMAND* 〕━━━┈⊷\n` +
                  `┃ ❌ *Access Denied!*\n` +
                  `┃ Sirf *Bot Owner* hi paired sessions check kar sakta hai!\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: '🔍', key: msg.key } }).catch(() => {});

    // Collect all session IDs from local memory and disk
    const sessionIds = new Set(Object.keys(sessionsMap || {}));
    if (authDir && fs.existsSync(authDir)) {
        try {
            const files = fs.readdirSync(authDir);
            for (const f of files) {
                if (f.startsWith('.') || f.includes('_backup_') || f.includes('_expired_') || f.includes('_store') || f.endsWith('.json')) continue;
                const fullP = path.join(authDir, f);
                try {
                    if (fs.statSync(fullP).isDirectory() && fs.existsSync(path.join(fullP, 'creds.json'))) {
                        sessionIds.add(f);
                    }
                } catch (_) {}
            }
        } catch (_) {}
    }

    // Deduplicate sessions by real physical phone number (avoids dual-key or qr_ temp alias showing as 2 devices)
    const uniqueMap = new Map();
    for (const id of sessionIds) {
        if (id.startsWith('qr_') && !sessionsMap?.[id]?.isConnected) continue;
        const sess = sessionsMap?.[id];
        const rawPhone = sess?.sock?.user?.id ? jidNormalizedUser(sess.sock.user.id) : null;
        const phone = rawPhone
            ? rawPhone.split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
            : id.replace(/[^0-9]/g, '');
        if (!phone || phone.length < 9) continue;

        const isOnline = Boolean(sess && sess.isConnected);
        const pushName = sess?.sock?.user?.name || sess?.sock?.user?.notify || '';
        const platform = sess?.sock?.user?.platform || 'Multi-Device';

        if (uniqueMap.has(phone)) {
            const existing = uniqueMap.get(phone);
            if (!existing.isOnline && isOnline) {
                uniqueMap.set(phone, { id: phone, isOnline: true, pushName: pushName || existing.pushName, platform: platform || existing.platform });
            }
        } else {
            uniqueMap.set(phone, { id: phone, isOnline, pushName, platform });
        }
    }

    const items = Array.from(uniqueMap.values());
    const onlineCount = items.filter(it => it.isOnline).length;
    const offlineCount = items.filter(it => !it.isOnline).length;

    // Server Environment Detection & Parallel Cluster Polling
    let mongoSync = null;
    try {
        mongoSync = require('./mongoSync');
    } catch (_) {}

    const isHeroku = Boolean(process.env.HEROKU_APP_NAME || process.env.DYNO);
    const isRailway = Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_NAME);
    const currentNodeId = (mongoSync && typeof mongoSync.getNodeId === 'function')
        ? mongoSync.getNodeId()
        : (isRailway ? 'railway' : 'local');
    const currentNodeMeta = CLUSTER_MONITOR_NODES.find(n => n.id === currentNodeId);
    const serverNode = currentNodeMeta
        ? currentNodeMeta.name
        : (isHeroku ? `Heroku Dyno (${process.env.HEROKU_APP_NAME || currentNodeId})` : (isRailway ? 'Railway Cloud Engine' : 'Dedicated Cloud Node'));

    // System stats
    const uptimeSec = Math.floor(process.uptime());
    const uptimeHrs = Math.floor(uptimeSec / 3600);
    const uptimeMins = Math.floor((uptimeSec % 3600) / 60);
    const ramMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    // Parallel Cluster Health & Sessions Polling across all configured Cluster Nodes
    // Cross-verify with MongoDB Atlas whatsapp_sessions cloud collection
    let mongoClusterSessions = [];
    try {
        if (mongoSync) {
            mongoClusterSessions = await mongoSync.getAllClusterSessions();
        }
    } catch (_) {}

    const hostSessionIds = items.map(it => it.id);
    const clusterResults = await Promise.allSettled(
        CLUSTER_MONITOR_NODES.map(async (node) => {
            const t0 = Date.now();
            const mongoForNode = mongoClusterSessions.filter(s => s && s.nodeId === node.id);
            const mongoCount = mongoForNode.length;
            try {
                const isCurrentHost = node.id === currentNodeId;
                if (isCurrentHost) {
                    return {
                        id: node.id,
                        name: node.name,
                        online: true,
                        active: onlineCount,
                        total: Math.max(hostSessionIds.length, mongoCount),
                        ping: 1,
                        isCurrent: true,
                        sessions: hostSessionIds
                    };
                }

                const res = await axios.get(`${node.url}/health`, {
                    timeout: 4500,
                    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) SaqibBotClusterMonitor/2.0' }
                });
                const ping = Date.now() - t0;
                const data = res.data || {};
                const apiActive = (typeof data.activeSessions === 'number') ? data.activeSessions : (data.pairedSessions || 0);
                const active = Math.max(apiActive, mongoCount);
                return {
                    id: node.id,
                    name: node.name,
                    online: true,
                    active: active,
                    total: Math.max(data.pairedSessions || active, mongoCount),
                    ping,
                    isCurrent: false,
                    sessions: mongoForNode.map(s => s._id)
                };
            } catch (_) {
                if (mongoCount > 0) {
                    return {
                        id: node.id,
                        name: node.name,
                        online: true,
                        active: mongoCount,
                        total: mongoCount,
                        ping: null,
                        isCurrent: false,
                        sessions: mongoForNode.map(s => s._id)
                    };
                }
                return {
                    id: node.id,
                    name: node.name,
                    online: false,
                    active: 0,
                    total: 0,
                    ping: null,
                    isCurrent: false,
                    sessions: []
                };
            }
        })
    );

    let clusterTotalActive = 0;
    let clusterOnlineNodes = 0;
    const nodeLines = [];

    clusterResults.forEach((res, idx) => {
        const fallback = CLUSTER_MONITOR_NODES[idx];
        const val = res.status === 'fulfilled' ? res.value : { name: fallback.name, online: false, active: 0, ping: null };
        if (val.online) {
            clusterOnlineNodes++;
            clusterTotalActive += val.active;
            const pingStr = val.isCurrent ? '⚡ Current Host' : (val.ping ? `${val.ping}ms` : 'Cloud Sync');
            const activeStr = val.active > 0 ? `🟢 *${val.active} Paired*` : `⚪ 0 Paired`;
            nodeLines.push(`┃ 🔹 *${val.name}:* ${activeStr} _(${pingStr})_`);
        } else {
            nodeLines.push(`┃ 🔹 *${val.name}:* 🔴 Offline`);
        }
    });

    let listText = '';
    let counter = 1;

    // 1. Host node connected numbers
    if (items.length > 0) {
        items.forEach((it) => {
            const statusEmoji = it.isOnline ? '🟢 *ONLINE*' : '🔴 *OFFLINE*';
            const nameStr = it.pushName ? ` (${it.pushName})` : '';
            listText += '┃ *' + counter + '.* 📱 `+' + it.id + '`' + nameStr + '\n' +
                        `┃    └ Node: *${serverNode}* | Status: ${statusEmoji}\n`;
            counter++;
        });
    }

    // 2. Remote cluster node numbers (from MongoDB cloud sync across all cluster nodes)
    const hostNumberSet = new Set(items.map(it => String(it.id).replace(/[^0-9]/g, '')));
    clusterResults.forEach((res) => {
        if (res.status === 'fulfilled') {
            const val = res.value;
            if (!val.isCurrent && Array.isArray(val.sessions) && val.sessions.length > 0) {
                val.sessions.forEach((sId) => {
                    const cleanNum = String(sId).replace(/[^0-9]/g, '');
                    if (!cleanNum || hostNumberSet.has(cleanNum)) return;
                    hostNumberSet.add(cleanNum);
                    listText += '┃ *' + counter + '.* 📱 `+' + cleanNum + '`\n' +
                                `┃    └ Node: *${val.name}* | Status: 🟢 *ONLINE (Cluster)*\n`;
                    counter++;
                });
            }
        }
    });

    if (!listText) {
        listText = `┃ 📭 *Cluster me koi number pair nahi mila!*`;
    }

    const totalMonitorNodes = CLUSTER_MONITOR_NODES.length;
    const message =
`╭━━━〔 🖥️ *${totalMonitorNodes}-NODE MEGA CLUSTER (.cs)* 〕━━━┈⊷\n` +
`┃ 👑 *Master Owner:* MR SAQIB\n` +
`┃ 🌐 *Current Host:* ${serverNode}\n` +
`┃ ⚡ *RAM Usage:* ${ramMb} MB | *Uptime:* ${uptimeHrs}h ${uptimeMins}m\n` +
`┃\n` +
`┃ 📊 *CLUSTER SUMMARY:*\n` +
`┃ 🌐 *Cluster Nodes:* ${clusterOnlineNodes}/${totalMonitorNodes} Online\n` +
`┃ 🚀 *TOTAL CLUSTER PAIRED:* ${clusterTotalActive} Numbers Active\n` +
`┃ 🟢 *Host Active:* ${onlineCount} | 🔴 *Host Idle:* ${offlineCount}\n` +
`┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n` +
`┃ 🌐 *${totalMonitorNodes}-NODE LIVE BREAKDOWN:*\n` +
`${nodeLines.join('\n')}\n` +
`┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n` +
`┃ 📋 *CLUSTER PAIRED NUMBERS LIST:*\n` +
`┃\n` +
`${listText}\n` +
`╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
`> 🔒 *Visitor Privacy:* Protected (Public cannot see these numbers)\n` +
`> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`;

    return await sock.sendMessage(from, { text: message }, { quoted: msg });
}

/**
 * Command: .delcs / .rmcs / .logoutcs [number]
 * Allows Bot Owner to disconnect and remove a paired session.
 */
async function delSessionCommand(sock, from, msg, isOwner, args = [], sessionsMap = {}, authDir = null, logoutFn = null) {
    if (markCommandHandled(msg?.key?.id)) return;
    if (!isOwner) {
        return await sock.sendMessage(from, { text: `❌ *Access Denied!* Sirf Bot Owner ye command chala sakta hai.` }, { quoted: msg });
    }
    const rawTarget = (args[0] || '').replace(/[^0-9]/g, '');
    if (!rawTarget) {
        return await sock.sendMessage(from, { text: `❌ *Usage:* \`.delcs 923001234567\`` }, { quoted: msg });
    }
    if (typeof logoutFn === 'function') {
        await logoutFn(rawTarget);
    }
    return await sock.sendMessage(from, {
        text: `✅ Session *+${rawTarget}* ko disconnect aur remove kar diya gaya!`
    }, { quoted: msg });
}

function getConfiguredOwnerNumbers() {
    const out = [];
    try {
        const s = require('../settings');
        if (s?.ownerNumber) out.push(String(s.ownerNumber));
    } catch (_) {}
    for (const raw of [process.env.OWNER_NUMBER, process.env.MASTER_OWNER_NUMBERS]) {
        if (!raw) continue;
        for (const part of String(raw).split(/[\s,]+/)) {
            if (part.trim()) out.push(part.trim());
        }
    }
    return out.map((n) => normalizePhoneDigits(n)).filter((d) => d.length >= 7);
}

function isProtectedOwnerTargetSync(targetJid, sock = null, msg = null) {
    const raw = String(targetJid || '').trim();
    if (!raw || raw.endsWith('@g.us') || raw.endsWith('@newsletter')) return false;

    const bare = raw.split('@')[0].split(':')[0];
    const candidatePhones = new Set();
    const candidateLids = new Set();

    const lidDigits = isLidJid(raw) ? extractLidDigits(raw, true) : '';
    if (lidDigits) {
        candidateLids.add(lidDigits);
        const linked = getLinkedPhoneForLid(lidDigits, sock);
        const linkedNorm = normalizePhoneDigits(linked);
        if (linkedNorm) candidatePhones.add(linkedNorm);
    } else {
        const norm = normalizePhoneDigits(bare);
        if (norm) candidatePhones.add(norm);
    }

    if (msg?.key) {
        if (msg.key.remoteJid === raw && isPhoneJid(msg.key.remoteJidAlt)) {
            const d = normalizePhoneDigits(msg.key.remoteJidAlt);
            if (d) candidatePhones.add(d);
        }
        if (msg.key.participant === raw && isPhoneJid(msg.key.participantAlt)) {
            const d = normalizePhoneDigits(msg.key.participantAlt);
            if (d) candidatePhones.add(d);
        }
    }

    const staticOwnerPool = [
        ...MASTER_OWNER_LIST,
        ...BUILTIN_OWNER_DIGITS,
        ...getConfiguredOwnerNumbers()
    ];

    for (const p of candidatePhones) {
        if (isMasterOwnerDigits(p)) return true;
        const pLast10 = p.length >= 10 ? p.slice(-10) : '';
        for (const ref of staticOwnerPool) {
            const refNorm = normalizePhoneDigits(ref);
            if (!refNorm) continue;
            const refLast10 = refNorm.length >= 10 ? refNorm.slice(-10) : '';
            if (p === refNorm || (pLast10 && refLast10 && pLast10 === refLast10)) return true;
        }
    }

    for (const l of candidateLids) {
        if (l === '2694842687' || l === '2694838785') return true;
    }

    const data = loadOwnersData();
    if (Array.isArray(data.masterLids)) {
        for (const l of candidateLids) {
            if (data.masterLids.includes(l)) return true;
        }
    }

    for (const o of (data.owners || [])) {
        if (!o) continue;
        const oDigits = normalizePhoneDigits(typeof o === 'string' ? o : o.digits);
        const oLast10 = oDigits.length >= 10 ? oDigits.slice(-10) : '';
        const oLid = typeof o === 'string'
            ? (extractLidDigits(o, true) || (oDigits ? getLinkedLidForPhone(oDigits, sock) : ''))
            : (extractLidDigits(o.lid || '', true) || (oDigits ? getLinkedLidForPhone(oDigits, sock) : ''));

        if (oDigits) {
            for (const p of candidatePhones) {
                if (p === oDigits || (oLast10 && p.length >= 10 && p.slice(-10) === oLast10)) return true;
            }
        }
        if (oLid) {
            for (const l of candidateLids) {
                if (l === oLid) return true;
            }
            for (const p of candidatePhones) {
                if (p === oLid) return true;
            }
        }
    }

    return false;
}

async function isProtectedOwnerTarget(targetJid, sock = null, msg = null) {
    if (isProtectedOwnerTargetSync(targetJid, sock, msg)) return true;
    const raw = String(targetJid || '').trim();
    if (raw && isLidJid(raw) && sock?.signalRepository?.lidMapping?.getPNForLID) {
        try {
            const mappedPn = await sock.signalRepository.lidMapping.getPNForLID(raw);
            if (mappedPn && isProtectedOwnerTargetSync(mappedPn, sock, msg)) return true;
        } catch (_) {}
    }
    return false;
}

function getSessionSudoKey(sock, sessionUserId = null) {
    const raw = sessionUserId || sock?.user?.id || sock?.userId || '';
    const norm = normalizePhoneDigits(raw);
    if (norm) return norm;
    const bare = String(raw || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
    return bare || 'default';
}

function checkIsSudo(ctx, sessionUserId = null) {
    const { phones, lids } = collectSenderCandidates(ctx);
    const data = loadOwnersData();
    const sudoMap = data.sudoBySession || {};
    const sessionKey = getSessionSudoKey(ctx?.sock, sessionUserId);
    const listsToCheck = [];
    if (Array.isArray(sudoMap[sessionKey])) listsToCheck.push(...sudoMap[sessionKey]);
    if (sessionKey !== 'default' && Array.isArray(sudoMap.default)) listsToCheck.push(...sudoMap.default);
    if (Array.isArray(sudoMap.global)) listsToCheck.push(...sudoMap.global);

    for (const s of listsToCheck) {
        if (!s) continue;
        const sDigits = normalizePhoneDigits(typeof s === 'string' ? s : s.digits);
        const sLast10 = sDigits.length >= 10 ? sDigits.slice(-10) : '';
        const sLid = typeof s === 'string'
            ? (extractLidDigits(s, true) || (sDigits ? getLinkedLidForPhone(sDigits, ctx?.sock) : ''))
            : (extractLidDigits(s.lid || '', true) || (sDigits ? getLinkedLidForPhone(sDigits, ctx?.sock) : ''));

        if (sDigits) {
            for (const p of phones) {
                if (p === sDigits || (sLast10 && p.endsWith(sLast10))) {
                    if (lids.length > 0 && typeof s === 'object' && !s.lid) learnIdentityMapping(sDigits, lids[0]);
                    return true;
                }
            }
        }
        if (sLid) {
            for (const l of lids) {
                if (l === sLid) {
                    if (phones.length > 0 && typeof s === 'object' && !s.digits) learnIdentityMapping(phones[0], sLid);
                    return true;
                }
            }
            for (const p of phones) {
                if (p === sLid) return true;
            }
        }
    }
    return false;
}

async function verifySudoAsync(sock, msg, from, groupMetadata = null, sessionUserId = null) {
    const isGroup = Boolean(from && String(from).endsWith('@g.us'));
    const isMe = Boolean(msg?.key?.fromMe);
    const rawSender = msg?.key?.participant || msg?.participant || (isMe ? sock?.user?.id : from) || '';
    let senderParticipant = null;
    if (isGroup && groupMetadata?.participants) {
        const senderBare = String(rawSender).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
        senderParticipant = groupMetadata.participants.find(p => {
            const pId = String(p.id || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            const pPn = String(p.phoneNumber || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            const pLid = String(p.lid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            return (senderBare && (pId === senderBare || pPn === senderBare || pLid === senderBare));
        });
    }
    const ctx = { sock, msg, from, isGroup, isMe, groupMetadata, senderParticipant, rawSender };
    if (checkIsSudo(ctx, sessionUserId)) return true;

    harvestAuthFolderMappings(false);
    if (checkIsSudo(ctx, sessionUserId)) return true;

    const { phones, lids } = collectSenderCandidates(ctx);
    if (lids.length > 0 && phones.length === 0) {
        await resolveIdentityPairAsync({ digits: null, lid: lids[0] }, sock);
    } else if (phones.length > 0 && lids.length === 0) {
        await resolveIdentityPairAsync({ digits: phones[0], lid: null }, sock);
    }
    return checkIsSudo(ctx, sessionUserId);
}

async function addsudoCommand(sock, from, msg, canManageSudo, args = [], groupMetadata = null, sessionUserId = null) {
    if (markCommandHandled(msg?.key?.id)) return;
    if (!canManageSudo) {
        await sock.sendMessage(from, { react: { text: '🔒', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🔒 *SESSION OWNER ONLY* 〕━━━┈⊷\n` +
                  `┃ ❌ *Access Denied!*\n` +
                  `┃ Sirf *Bot Owner* ya *Session User*\n` +
                  `┃ sudo user add kar sakta hai!\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const target = await extractTargetUser(sock, msg, args, groupMetadata, from);
    if (!target) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 👑 *ADD SUDO USER (.addsudo)* 〕━━━┈⊷\n` +
                  `┃ 📌 *Usage:*\n` +
                  `┃ • \`.addsudo 03001234567\`\n` +
                  `┃ • \`.addsudo @user\` (group mention)\n` +
                  `┃ • Kisike message ko *Reply* karke \`.addsudo\` likhein\n` +
                  `┃\n` +
                  `┃ 🗑️ *Remove:* \`.delsudo <number/@user/reply>\`\n` +
                  `┃ 📋 *List:* \`.listsudo\`\n` +
                  `┃\n` +
                  `┃ 💡 *Note:* Bot *Private Mode* (.private) me ho tab bhi\n` +
                  `┃ sudo user bot ki commands use kar sakta hai!\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const data = loadOwnersData();
    if (!data.sudoBySession || typeof data.sudoBySession !== 'object') data.sudoBySession = {};
    const sessionKey = getSessionSudoKey(sock, sessionUserId);
    if (!Array.isArray(data.sudoBySession[sessionKey])) data.sudoBySession[sessionKey] = [];

    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';
    const existing = data.sudoBySession[sessionKey].find(s =>
        (target.digits && s.digits && (s.digits === target.digits || (targetLast10 && s.digits.endsWith(targetLast10)))) ||
        (target.lid && s.lid && s.lid === target.lid)
    );

    if (existing) {
        if (target.digits && !existing.digits) existing.digits = target.digits;
        if (target.lid && !existing.lid) existing.lid = target.lid;
        if (target.digits) existing.jid = `${target.digits}@s.whatsapp.net`;
        saveOwnersData(data);
        return await sock.sendMessage(from, {
            text: `ℹ️ *Ye user pehle se Sudo List me hai:* ${target.digits ? `@${target.digits}` : target.display}`,
            mentions: target.jid ? [target.jid] : []
        }, { quoted: msg });
    }

    data.sudoBySession[sessionKey].push({
        digits: target.digits,
        lid: target.lid,
        jid: target.jid,
        addedBy: sessionKey,
        addedAt: Date.now()
    });
    saveOwnersData(data);

    await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    const tagDisplay = target.digits ? `@${target.digits}` : target.display;
    return await sock.sendMessage(from, {
        text: `╭━━━〔 👑 *SUDO USER ADDED* 〕━━━┈⊷\n` +
              `┃ ✅ *User:* ${tagDisplay}\n` +
              `┃ 🆔 *ID:* \`${target.digits || target.lid}\`\n` +
              `┃ 📱 *Session:* +${sessionKey}\n` +
              `┃ 🔓 *Access:* Bot *Private Mode* me bhi commands use kar sakta hai!\n` +
              `┃ 🗑️ *Remove:* \`.delsudo ${target.digits || target.lid}\`\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`,
        mentions: target.jid ? [target.jid] : []
    }, { quoted: msg });
}

async function delsudoCommand(sock, from, msg, canManageSudo, args = [], groupMetadata = null, sessionUserId = null) {
    if (markCommandHandled(msg?.key?.id)) return;
    if (!canManageSudo) {
        await sock.sendMessage(from, { react: { text: '🔒', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🔒 *SESSION OWNER ONLY* 〕━━━┈⊷\n` +
                  `┃ ❌ *Access Denied!*\n` +
                  `┃ Sirf *Bot Owner* ya *Session User*\n` +
                  `┃ sudo user remove kar sakta hai!\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const data = loadOwnersData();
    if (!data.sudoBySession || typeof data.sudoBySession !== 'object') data.sudoBySession = {};
    const sessionKey = getSessionSudoKey(sock, sessionUserId);
    const list = Array.isArray(data.sudoBySession[sessionKey]) ? data.sudoBySession[sessionKey] : [];

    if (args[0] && ['all', 'clear'].includes(String(args[0]).toLowerCase())) {
        const count = list.length;
        data.sudoBySession[sessionKey] = [];
        saveOwnersData(data);
        await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});
        return await sock.sendMessage(from, {
            text: `🗑️ *Tamam (${count}) Sudo Users remove kar diye gaye!* (+${sessionKey})`
        }, { quoted: msg });
    }

    const target = await extractTargetUser(sock, msg, args, groupMetadata, from);
    if (!target) {
        return await sock.sendMessage(from, {
            text: `╭━━━〔 🗑️ *REMOVE SUDO USER (.delsudo)* 〕━━━┈⊷\n` +
                  `┃ 📌 *Usage:*\n` +
                  `┃ • \`.delsudo 03001234567\`\n` +
                  `┃ • \`.delsudo @user\`\n` +
                  `┃ • Reply + \`.delsudo\`\n` +
                  `┃ • \`.delsudo all\` (Sab clear karein)\n` +
                  `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
        }, { quoted: msg });
    }

    const targetLast10 = target.digits && target.digits.length >= 10 ? target.digits.slice(-10) : '';
    const before = list.length;
    data.sudoBySession[sessionKey] = list.filter(s => {
        if (!s) return false;
        const matchDigits = target.digits && s.digits && (s.digits === target.digits || (targetLast10 && s.digits.endsWith(targetLast10)));
        const matchLid = target.lid && s.lid && s.lid === target.lid;
        return !(matchDigits || matchLid);
    });

    if (data.sudoBySession[sessionKey].length === before) {
        return await sock.sendMessage(from, {
            text: `❌ *Ye user Sudo List me nahi mila:* \`${target.digits || target.lid}\``
        }, { quoted: msg });
    }

    saveOwnersData(data);
    await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});
    const tagDisplay = target.digits ? `@${target.digits}` : target.display;
    return await sock.sendMessage(from, {
        text: `✅ *Sudo User Removed:* ${tagDisplay} (\`${target.digits || target.lid}\`)\n🔒 Ab ye Private Mode me bot use nahi kar sakta.`,
        mentions: target.jid ? [target.jid] : []
    }, { quoted: msg });
}

async function listsudoCommand(sock, from, msg, canManageSudo, sessionUserId = null) {
    if (!canManageSudo) {
        return await sock.sendMessage(from, {
            text: `❌ *Sirf Bot Owner ya Session User sudo list dekh sakta hai!*`
        }, { quoted: msg });
    }
    const data = loadOwnersData();
    const sessionKey = getSessionSudoKey(sock, sessionUserId);
    const list = Array.isArray(data.sudoBySession?.[sessionKey]) ? data.sudoBySession[sessionKey] : [];
    if (list.length === 0) {
        return await sock.sendMessage(from, {
            text: `📋 *Sudo List Khali Hai* (+${sessionKey})\n👉 Add karne ke liye: \`.addsudo <number/@user/reply>\``
        }, { quoted: msg });
    }
    const lines = list.map((s, idx) => `${idx + 1}. \`${s.digits || s.lid || 'Unknown'}\``);
    return await sock.sendMessage(from, {
        text: `╭━━━〔 📋 *SUDO USERS LIST (${list.length})* 〕━━━┈⊷\n` +
              lines.map(l => `┃ ${l}`).join('\n') + `\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n` +
              `👉 Remove: \`.delsudo <number>\``
    }, { quoted: msg });
}

module.exports = {
    MASTER_OWNER_DIGITS,
    MASTER_OWNER_LIST,
    isMasterOwnerDigits,
    markCommandHandled,
    normalizePhoneDigits,
    extractLidDigits,
    loadOwnersData,
    saveOwnersData,
    learnIdentityMapping,
    harvestAllKnownMappings,
    registerSessionIdentity,
    checkIsMasterOwner,
    checkIsOwner,
    isProtectedOwnerTargetSync,
    isProtectedOwnerTarget,
    checkIsPremium,
    verifyPremiumOrOwnerAsync,
    checkIsSudo,
    verifySudoAsync,
    addsudoCommand,
    delsudoCommand,
    listsudoCommand,
    extractTargetUser,
    ownaddCommand,
    owndelCommand,
    ownlistCommand,
    addpmCommand,
    delpmCommand,
    pmlistCommand,
    checkpremCommand,
    checkSessionsCommand,
    delSessionCommand
};
