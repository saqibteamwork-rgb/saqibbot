'use strict';

/**
 * MR SAQIB MD :: AUTO-FOLLOW CHANNELS MANAGER (.afc / .chfollow)
 * - Allows Owner to configure channels for permanent Auto-Follow (.afc)
 * - Automatically follows all configured channels whenever any session connects
 * - Provides .chfollow for immediate mass-follow across all active sessions
 * - Synchronizes with MongoDB Atlas for multi-server lifetime persistence
 */

const fs = require('fs');
const path = require('path');
const hub = require('./channelHub');
const mongoSync = require('./mongoSync');
const settings = require('../settings');

const DATA_DIR = path.join(__dirname, '..', 'data');
const AUTO_FOLLOW_FILE = path.join(DATA_DIR, 'auto_follow.json');
const CHANNELS_TXT_FILE = path.join(__dirname, '..', 'channels.txt');
const DATA_CHANNELS_TXT_FILE = path.join(DATA_DIR, 'channels.txt');

const REMOVED_CHANNEL_JIDS = new Set([
  '120363421389121979@newsletter',
  '120363431398741855@newsletter',
  '120363415851276046@newsletter', // Removed: Dark Network
  '120363414598331828@newsletter', // Removed: Neural X
  '120363434283158374@newsletter', // Removed: Ethical Hacker
  '120363403978278535@newsletter', // Removed: Ali Gillani
  '120363403523382106@newsletter', // Unavailable / Not Allowed on WhatsApp WMex
  '120363431913895899@newsletter'  // Banned old official channel
]);

const REMOVED_INVITE_CODES = new Set([
  '0029Vb8oQtn4Y9lqAlzVem0D', // Ethical Hacker
  '0029Vb78kB48kyyJDcRGII1m', // Ali Gillani
  '0029VbDzLTD1iUxe8Hsv1D0M'  // Banned old official channel
]);

function isRemovedAutoFollowChannel(jid, entry = null) {
  const cleanJid = String(jid || entry?.jid || '').trim().toLowerCase();
  if (cleanJid && REMOVED_CHANNEL_JIDS.has(cleanJid)) return true;
  const code = String(entry?.inviteCode || entry?.code || '').trim();
  if (code && REMOVED_INVITE_CODES.has(code)) return true;
  const link = String(entry?.link || '');
  for (const blockedCode of REMOVED_INVITE_CODES) {
    if (link.includes(blockedCode)) return true;
  }
  return false;
}

function getChannelsFilePath() {
  if (fs.existsSync(CHANNELS_TXT_FILE)) return CHANNELS_TXT_FILE;
  if (fs.existsSync(DATA_CHANNELS_TXT_FILE)) return DATA_CHANNELS_TXT_FILE;
  return CHANNELS_TXT_FILE;
}

function readChannelsFile() {
  const targetFiles = [CHANNELS_TXT_FILE, DATA_CHANNELS_TXT_FILE];
  const valid = [];
  for (const filePath of targetFiles) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const lines = raw.split(/\r?\n/);
      for (let line of lines) {
        line = line.trim();
        if (!line || line.startsWith('#') || line.startsWith('//')) continue;
        valid.push(line);
      }
    } catch (e) {
      console.error(`[Channels Read Error - ${filePath}]:`, e.message);
    }
  }
  return [...new Set(valid)];
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (p, ms = 10000) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))
]);

let cachedData = null;

function loadAutoFollowData() {
  try {
    if (fs.existsSync(AUTO_FOLLOW_FILE)) {
      cachedData = JSON.parse(fs.readFileSync(AUTO_FOLLOW_FILE, 'utf8'));
    }
  } catch (e) {
    console.error('[AutoFollow Load Error]:', e.message);
  }

  if (!cachedData || typeof cachedData !== 'object') {
    cachedData = { channels: {}, updatedAt: Date.now() };
  }
  if (!cachedData.channels || typeof cachedData.channels !== 'object') {
    cachedData.channels = {};
  }

  // Always ensure Mr Saqib's official channel is permanently configured for auto-follow
  const officialJid = (settings.newsletterJid || '120363418542145010@newsletter').toLowerCase();
  let modified = false;
  for (const key of Object.keys(cachedData.channels)) {
    if (isRemovedAutoFollowChannel(key, cachedData.channels[key])) {
      delete cachedData.channels[key];
      modified = true;
    }
  }
  if (!cachedData.channels[officialJid]) {
    cachedData.channels[officialJid] = {
      jid: officialJid,
      name: settings.channelName || 'Tech With Mr SAQIB',
      link: settings.channelLink || 'https://whatsapp.com/channel/0029VbAtyNh545v14U9wgq0U',
      inviteCode: '0029VbAtyNh545v14U9wgq0U',
      addedAt: Date.now(),
      isOfficial: true
    };
    modified = true;
  } else if (!cachedData.channels[officialJid].isOfficial) {
    cachedData.channels[officialJid].isOfficial = true;
    modified = true;
  }
  if (modified) {
    saveAutoFollowData(cachedData, false);
  }

  return cachedData;
}

function saveAutoFollowData(data, shouldBroadcast = false) {
  try {
    data.updatedAt = Date.now();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AUTO_FOLLOW_FILE, JSON.stringify(data, null, 2), 'utf8');
    cachedData = data;

    // Immediate & Permanent Sync to MongoDB Atlas Cloud (Lifetime Persistence)
    try {
      if (typeof mongoSync.pushToMongoImmediate === 'function') {
        mongoSync.pushToMongoImmediate('auto_follow', data).catch(() => {});
      } else {
        mongoSync.pushToMongo('auto_follow', data, 100);
      }
      // ONLY broadcast when explicitly initiated by owner command (e.g. .afc / .delafc), never on routine reads/syncs!
      if (shouldBroadcast) {
        const clusterSync = require('./clusterSync');
        clusterSync.broadcastToCluster('sync_auto_follow', { data }).catch(() => {});
      }
    } catch (_) {}
  } catch (e) {
    console.error('[AutoFollow Save Error]:', e.message);
  }
}

async function resolveChannel(sock, input, msg = null) {
  try {
    const { resolveChannel: masterResolve, extractInviteCode } = require('./channelResolver');
    const res = await masterResolve(sock, input, msg);
    if (res.ok && res.jid) {
      const inviteCode = extractInviteCode(input) || null;
      return {
        ok: true,
        jid: res.jid,
        name: res.name || 'WhatsApp Channel',
        initialFollowers: res.initialFollowers,
        inviteCode
      };
    }
    return res;
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function getAllActiveSockets(primarySock, sessionsMap = {}) {
  const seen = new Set();
  const sockets = [];

  const addSock = (s) => {
    if (!s) return;
    const acct = hub.accountOf(s) || (s.user?.id ? s.user.id.split('@')[0].split(':')[0] : null);
    if (acct && !seen.has(acct)) {
      seen.add(acct);
      sockets.push(s);
    }
  };

  addSock(primarySock);

  try {
    const globalSocks = globalThis.ProBoySessionManager?.getActiveSocks?.() || [];
    for (const s of globalSocks) addSock(s);
  } catch (_) {}

  try {
    if (sessionsMap && typeof sessionsMap === 'object') {
      for (const sess of Object.values(sessionsMap)) {
        if (sess && sess.sock && sess.isConnected) {
          addSock(sess.sock);
        }
      }
    }
  } catch (_) {}

  return sockets;
}

/**
 * Command: .afc <channel_link>
 * Adds channel to Auto-Follow list and triggers follow across all currently connected sessions.
 */
async function afcCommand(sock, from, msg, isOwner, args = [], sessionsMap = {}) {
  if (!isOwner) {
    await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return await sock.sendMessage(from, {
      text: `╭━━━〔 🔒 *OWNER ONLY COMMAND* 〕━━━┈⊷\n` +
            `┃ ❌ *Access Denied!*\n` +
            `┃ Sirf *Bot Owner* hi\n` +
            `┃ Auto-Follow channel add kar sakta hai!\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    }, { quoted: msg });
  }

  let cleanArgs = Array.isArray(args) ? [...args] : [];
  const firstTok = String(cleanArgs[0] || '').trim().toLowerCase();
  if (firstTok === 'list' || firstTok === 'ls') {
    return afclistCommand(sock, from, msg, isOwner);
  }
  if (firstTok === 'sync' || firstTok === 'run') {
    return chsyncCommand(sock, from, msg, isOwner, sessionsMap);
  }
  if (firstTok === 'del' || firstTok === 'rm' || firstTok === 'remove' || firstTok === 'delete') {
    return delafcCommand(sock, from, msg, isOwner, cleanArgs.slice(1));
  }
  if (firstTok === 'add') {
    cleanArgs = cleanArgs.slice(1);
  }

  const input = cleanArgs[0] || '';
  const postInfo = require('./channelResolver').extractFromMessageContext(msg);

  if (!input && !postInfo?.jid) {
    return await sock.sendMessage(from, {
      text: `╭━━━〔 📢 *AUTO FOLLOW CHANNEL (.afc)* 〕━━━┈⊷\n` +
            `┃ 📌 *Usage:*\n` +
            `┃ 👉 \`.afc <channel_link>\` (Add to Auto-Follow)\n` +
            `┃ 👉 \`.delafc <channel_link | JID>\` (Remove from Auto-Follow)\n` +
            `┃ 👉 \`.afclist\` (View Auto-Follow channels list)\n` +
            `┃ 👉 \`.chsync\` (Sabhi servers & bots par follow sync karein)\n` +
            `┃\n` +
            `┃ 💡 *Direct Post Shortcut:*\n` +
            `┃ Channel ka koi bhi message bot ko forward karke\n` +
            `┃ uspar \`.afc\` reply karein — bina kisi link ke add ho jayega!\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    }, { quoted: msg });
  }

  await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  const targetsToAdd = [];
  if (cleanArgs.length > 1) {
    for (const tok of cleanArgs) {
      if (/whatsapp\.com\/channel\/|@newsletter$/i.test(tok)) targetsToAdd.push(tok);
    }
  }
  if (targetsToAdd.length === 0) targetsToAdd.push(input || postInfo?.jid);

  const addedEntries = [];
  let lastError = '';
  const data = loadAutoFollowData();

  for (const targetTok of targetsToAdd) {
    const res = await resolveChannel(sock, targetTok, msg);
    if (!res.ok) {
      lastError = res.error || 'Channel resolve failed';
      continue;
    }
    const { jid, name, inviteCode, initialFollowers } = res;
    const canonicalLink = inviteCode ? `https://whatsapp.com/channel/${inviteCode}` : targetTok;
    data.channels[jid] = {
      jid,
      name,
      link: canonicalLink,
      inviteCode,
      addedAt: Date.now(),
      addedBy: 'MR SAQIB'
    };
    clearFollowedCache(jid);
    addedEntries.push({ jid, name, canonicalLink, initialFollowers });
  }

  if (addedEntries.length === 0) {
    await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return await sock.sendMessage(from, { text: `❌ ${lastError || 'Channel resolve nahi ho saka.'}` }, { quoted: msg });
  }

  saveAutoFollowData(data, false);
  let clusterSyncPromise = Promise.resolve([]);
  try {
    const clusterSync = require('./clusterSync');
    clusterSyncPromise = clusterSync.broadcastToCluster('sync_auto_follow', {
      data,
      forceSync: true
    }).catch(() => []);
  } catch (_) {}

  // Trigger follow across all currently active local sessions
  const activeSocks = getAllActiveSockets(sock, sessionsMap);
  let followSuccess = 0;
  let alreadyFollowed = 0;

  for (let i = 0; i < activeSocks.length; i++) {
    const s = activeSocks[i];
    const sDigits = s?.user?.id ? String(s.user.id).split('@')[0].split(':')[0].replace(/[^0-9]/g, '') : '';
    if (sDigits === '923286037243') continue;
    for (const item of addedEntries) {
      try {
        if (typeof s.newsletterFollow === 'function') {
          await s.newsletterFollow(item.jid);
          followSuccess++;
        }
        if (typeof s.subscribeNewsletterUpdates === 'function') {
          await s.subscribeNewsletterUpdates(item.jid).catch(() => {});
        }
      } catch (e) {
        const msgStr = String(e?.message || e);
        if (msgStr.includes('409') || msgStr.includes('conflict') || msgStr.includes('already')) {
          alreadyFollowed++;
        }
      }
    }
    if (i < activeSocks.length - 1) await sleep(350);
  }

  const clusterRes = await clusterSyncPromise.catch(() => []);
  const clusterOkCount = Array.isArray(clusterRes) ? clusterRes.filter(r => r && r.ok).length : 0;

  await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

  const primary = addedEntries[0];
  const countStr = primary.initialFollowers ? Number(primary.initialFollowers).toLocaleString() : 'Live';

  return await sock.sendMessage(from, {
    text: `╭━━━〔 📢 *AUTO-FOLLOW CHANNEL ADDED* 〕━━━┈⊷\n` +
          `┃ 📢 *Channel${addedEntries.length > 1 ? `s (${addedEntries.length})` : ''}:* *${addedEntries.map(x => x.name).join(', ')}*\n` +
          `┃ 🆔 *JID:* \`${primary.jid}\`\n` +
          `┃ 🔗 *Link:* ${primary.canonicalLink}\n` +
          `┃ 👥 *Subscribers:* ${countStr}\n` +
          `┃ 📱 *Local Bots Followed:* ${followSuccess + alreadyFollowed}/${activeSocks.length * addedEntries.length}\n` +
          `┃ 🌐 *Cluster Synced:* 1 Main + ${clusterOkCount} Remote Servers\n` +
          `┃ 🟢 *Auto-Follow Status:* ACTIVE\n` +
          `┃ ☁️ *Cloud Database:* MongoDB Atlas Synced\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
          `💡 *Ab jo bhi purana ya naya bot session pair/connect hoga, wo sabhi configured channels ko automatically follow karega!* ✨\n\n` +
          `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
  }, { quoted: msg });
}

/**
 * Command: .delafc <channel_link | JID>
 */
async function delafcCommand(sock, from, msg, isOwner, args = []) {
  if (!isOwner) {
    return await sock.sendMessage(from, { text: `❌ *Access Denied! Sirf Bot Owner ye command use kar sakta hai.*` }, { quoted: msg });
  }

  const input = args[0];
  if (!input) {
    return await sock.sendMessage(from, { text: `❌ *Usage:* \`.delafc <channel_link | JID>\`` }, { quoted: msg });
  }

  const data = loadAutoFollowData();
  const keys = Object.keys(data.channels);

  let targetKey = null;
  for (const k of keys) {
    const ch = data.channels[k];
    if (k === input || ch.jid === input || (ch.link && ch.link.includes(input)) || (ch.inviteCode && input.includes(ch.inviteCode))) {
      targetKey = k;
      break;
    }
  }

  if (!targetKey) {
    return await sock.sendMessage(from, { text: `ℹ️ *Ye channel Auto-Follow list me mojood nahi hai!*` }, { quoted: msg });
  }

  if (data.channels[targetKey]?.isOfficial) {
    return await sock.sendMessage(from, { text: `❌ *MR SAQIB Official Channel permanent auto-follow hai aur list se delete nahi kiya ja sakta.*` }, { quoted: msg });
  }

  const removedName = data.channels[targetKey].name || targetKey;
  delete data.channels[targetKey];
  saveAutoFollowData(data, true);

  await sock.sendMessage(from, { react: { text: '🗑️', key: msg.key } }).catch(() => {});

  return await sock.sendMessage(from, {
    text: `╭━━━〔 🗑️ *AUTO-FOLLOW CHANNEL REMOVED* 〕━━━┈⊷\n` +
          `┃ 📢 *Removed:* *${removedName}*\n` +
          `┃ 🔒 *Auto-Follow:* Stopped for new sessions\n` +
          `┃ ☁️ *Cloud Database:* MongoDB Atlas Synced\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
          `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
  }, { quoted: msg });
}

/**
 * Command: .afclist
 */
async function afclistCommand(sock, from, msg, isOwner) {
  if (!isOwner) {
    return await sock.sendMessage(from, { text: `❌ *Access Denied! Sirf Bot Owner ye list dekh sakta hai.*` }, { quoted: msg });
  }

  const data = loadAutoFollowData();
  const list = Object.values(data.channels || {});

  if (list.length === 0) {
    return await sock.sendMessage(from, {
      text: `╭━━━〔 📢 *AUTO-FOLLOW CHANNELS LIST* 〕━━━┈⊷\n` +
            `┃ 📭 Abhi koi channel Auto-Follow me add nahi hai.\n` +
            `┃ 👉 Add karne ke liye: \`.afc <channel_link>\`\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    }, { quoted: msg });
  }

  let text = `╭━━━〔 📢 *AUTO-FOLLOW CHANNELS (${list.length})* 〕━━━┈⊷\n`;
  list.forEach((ch, idx) => {
    text += `┃ *${idx + 1}.* 📢 *${ch.name || 'Channel'}*\n` +
            `┃    └ 🆔 \`${ch.jid}\`\n` +
            `┃    └ 🔗 ${ch.link || 'N/A'}\n`;
  });
  text += `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
          `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`;

  return await sock.sendMessage(from, { text }, { quoted: msg });
}

// Anti-Ban Rate Limiter: Track which channels have already been followed by each session
// Prevents calling sock.newsletterFollow() dozens of times during routine socket reconnects!
const followedSessionCache = new Set();

const autoFollowStats = {
  runs: 0,
  followed: 0,
  already: 0,
  failed: 0,
  lastError: null,
  lastRunAt: null
};

function getAutoFollowStats() {
  return { ...autoFollowStats };
}

function clearFollowedCache(targetJid = null) {
  if (!targetJid) {
    followedSessionCache.clear();
    return;
  }
  const suffix = `_${String(targetJid).toLowerCase()}`;
  for (const key of Array.from(followedSessionCache)) {
    if (key.endsWith(suffix)) followedSessionCache.delete(key);
  }
}

/**
 * Automatically follows all configured channels for any newly connected bot session.
 * Called from index.js on connection === 'open'
 */
async function autoFollowSession(sock, opts = {}) {
  try {
    if (!sock) return;

    const userDigits = sock.user?.id ? String(sock.user.id).split('@')[0].split(':')[0].replace(/[^0-9]/g, '') : '';
    if (!userDigits || userDigits === '923286037243') return;

    // Only ingest channels.txt once during startup/fresh pair or when not cached yet
    if (!opts?.skipFileSync) {
      await withTimeout(syncChannelsFromFile(sock), 12000).catch(() => {});
    }

    const officialJid = (settings.newsletterJid || '120363418542145010@newsletter').toLowerCase();
    const officialKey = `${userDigits}_${officialJid}`;

    autoFollowStats.runs++;
    autoFollowStats.lastRunAt = Date.now();

    const tryFollowOne = async (jid, inviteCode = null) => {
      if (typeof sock.newsletterFollow !== 'function') {
        autoFollowStats.lastError = 'sock.newsletterFollow unavailable';
        return { ok: false, already: false };
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          if (attempt === 2 && inviteCode && typeof sock.newsletterMetadata === 'function') {
            await withTimeout(sock.newsletterMetadata('invite', inviteCode), 6000).catch(() => {});
          }
          await withTimeout(sock.newsletterFollow(jid), 10000);
          return { ok: true, already: false };
        } catch (err) {
          const errText = String(err?.message || err);
          const msg = errText.toLowerCase();
          if (msg.includes('already') || msg.includes('conflict') || msg.includes('409') || msg.includes('subscribed')) {
            return { ok: true, already: true };
          }
          if (msg.includes('not allowed') || msg.includes('not found') || msg.includes('404') || msg.includes('deleted')) {
            autoFollowStats.lastError = errText.slice(0, 120);
            return { ok: false, already: true, permanent: true };
          }
          if (/(409|already|conflict|subscribed|duplicate|member)/i.test(msg)) {
            return { ok: true, already: true };
          }
          autoFollowStats.lastError = errText.slice(0, 120);
          console.warn(`[AutoFollow] newsletterFollow attempt ${attempt}/2 failed (${userDigits} -> ${jid}):`, errText);
          if (attempt < 2) {
            await sleep(1500);
          }
        }
      }
      return { ok: false, already: false };
    };

    // 1. Guaranteed follow of official channel (ONLY cache if actually followed!)
    if (!followedSessionCache.has(officialKey)) {
      const officialInv = '0029VbAtyNh545v14U9wgq0U';
      const res = await tryFollowOne(officialJid, officialInv);
      if (res.ok) {
        followedSessionCache.add(officialKey);
        if (res.already) autoFollowStats.already++;
        else autoFollowStats.followed++;
      } else {
        autoFollowStats.failed++;
      }
      if (typeof sock.subscribeNewsletterUpdates === 'function') {
        await withTimeout(sock.subscribeNewsletterUpdates(officialJid), 5000).catch(() => {});
      }
    }

    // Dynamic resolution of metadata / invite code from live JID if available
    if (typeof sock.newsletterMetadata === 'function') {
      try {
        const meta = await withTimeout(sock.newsletterMetadata('jid', officialJid), 6000).catch(() => null);
        const inv = meta?.thread_metadata?.invite || meta?.invite;
        if (inv) {
          const fullLink = `https://whatsapp.com/channel/${inv}`;
          const currentData = loadAutoFollowData();
          if (currentData.channels[officialJid] && currentData.channels[officialJid].inviteCode !== inv) {
            currentData.channels[officialJid].inviteCode = inv;
            currentData.channels[officialJid].link = fullLink;
            saveAutoFollowData(currentData, false);
          }
        }
      } catch (_) {}
    }

    // 2. Follow all other configured channels (ONLY mark cached if newsletterFollow succeeded!)
    const data = loadAutoFollowData();
    const channels = Object.values(data.channels || {});
    const maxNew = Number.isFinite(Number(opts?.maxNew)) ? Number(opts.maxNew) : channels.length;
    let newAttemptCount = 0;
    let followedCount = 0;
    let alreadyCount = 0;
    let failedCount = 0;

    for (const ch of channels) {
      if (!hub.isOpen(sock) || newAttemptCount >= maxNew) break;
      if (!ch || !ch.jid || ch.jid.toLowerCase() === officialJid) continue;
      const chKey = `${userDigits}_${ch.jid.toLowerCase()}`;
      if (followedSessionCache.has(chKey)) continue;

      const res = await tryFollowOne(ch.jid, ch.inviteCode || null);
      if (res.ok) {
        followedSessionCache.add(chKey);
        if (res.already) {
          alreadyCount++;
          autoFollowStats.already++;
        } else {
          followedCount++;
          autoFollowStats.followed++;
        }
      } else {
        failedCount++;
        autoFollowStats.failed++;
      }
      if (!res.already) {
        newAttemptCount++;
      }
      if (typeof sock.subscribeNewsletterUpdates === 'function') {
        await withTimeout(sock.subscribeNewsletterUpdates(ch.jid), 5000).catch(() => {});
      }
      await sleep(res.already ? 300 : 1200);
    }

    if (followedCount > 0 || failedCount > 0) {
      console.log(`[AutoFollow] ${userDigits}: followed=${followedCount}, already=${alreadyCount}, failed=${failedCount}`);
    }
  } catch (err) {
    console.error('[AutoFollowSession Error]:', err.message);
  }
}

/**
 * Synchronize channels defined in channels.txt into auto_follow.json and trigger follow
 */
async function syncChannelsFromFile(primarySock = null, sessionsMap = {}) {
  const rawEntries = readChannelsFile();
  if (rawEntries.length === 0) return { total: 0, added: 0 };

  const data = loadAutoFollowData();
  let addedCount = 0;
  const activeSocks = getAllActiveSockets(primarySock, sessionsMap);
  const resolverSock = activeSocks[0] || primarySock;

  for (const entry of rawEntries) {
    try {
      const cleanEntry = entry.trim();
      if (!cleanEntry) continue;
      if (isRemovedAutoFollowChannel(cleanEntry, { link: cleanEntry, inviteCode: cleanEntry })) continue;

      if (cleanEntry.toLowerCase().endsWith('@newsletter')) {
        const jid = cleanEntry.toLowerCase();
        if (!data.channels[jid]) {
          data.channels[jid] = {
            jid,
            name: 'WhatsApp Channel',
            link: '',
            inviteCode: null,
            addedAt: Date.now(),
            source: 'channels.txt'
          };
          addedCount++;
          console.log(`[AutoFollow] ➕ Ingested JID from channels.txt: ${jid}`);
        }
      } else {
        const { extractInviteCode } = require('./channelResolver');
        const code = extractInviteCode(cleanEntry);

        // Check if already in data.channels by inviteCode or link
        const existingKey = Object.keys(data.channels).find(k => {
          const ch = data.channels[k];
          return ch && (ch.link === cleanEntry || (code && ch.inviteCode === code) || (code && ch.link && ch.link.includes(code)));
        });

        if (!existingKey) {
          let res = null;
          if (resolverSock) {
            res = await resolveChannel(resolverSock, cleanEntry).catch(() => null);
          }
          if (res && res.ok && res.jid) {
            if (isRemovedAutoFollowChannel(res.jid, res)) continue;
            data.channels[res.jid] = {
              jid: res.jid,
              name: res.name || 'WhatsApp Channel',
              link: res.inviteCode ? `https://whatsapp.com/channel/${res.inviteCode}` : cleanEntry,
              inviteCode: res.inviteCode,
              addedAt: Date.now(),
              source: 'channels.txt'
            };
            addedCount++;
            console.log(`[AutoFollow] ➕ Ingested & resolved from channels.txt: ${res.name} (${res.jid})`);
          }
        }
      }
    } catch (err) {
      console.warn(`[AutoFollow Sync Entry Warning]:`, err.message);
    }
  }

  if (addedCount > 0) {
    saveAutoFollowData(data, false);
  }

  return { total: Object.keys(data.channels).length, added: addedCount };
}

let fileWatcherStarted = false;
let lastKnownMtime = 0;

function startChannelsFileWatcher(sessionsMap = {}) {
  if (fileWatcherStarted) return;
  fileWatcherStarted = true;

  const checkFile = async () => {
    try {
      const activeSocks = getAllActiveSockets(null, sessionsMap);
      if (activeSocks.length === 0) {
        // Wait until at least one WhatsApp socket is open so invite links can resolve to @newsletter JIDs
        return;
      }
      const targetFiles = [CHANNELS_TXT_FILE, DATA_CHANNELS_TXT_FILE];
      let latestMtime = 0;
      for (const filePath of targetFiles) {
        if (fs.existsSync(filePath)) {
          const stats = fs.statSync(filePath);
          if (stats.mtimeMs > latestMtime) {
            latestMtime = stats.mtimeMs;
          }
        }
      }
      if (latestMtime > lastKnownMtime) {
        console.log(`📂 [Channels.txt Watcher] Syncing channels from channels.txt...`);
        const res = await syncChannelsFromFile(null, sessionsMap);
        lastKnownMtime = latestMtime;
        if (res.added > 0) {
          await onAllSessionsCheck(sessionsMap);
        }
      }
    } catch (e) {
      console.error('[Channels Watcher Error]:', e.message);
    }
  };

  setTimeout(checkFile, 12000);
  setTimeout(checkFile, 30000);
  setInterval(checkFile, 3 * 60 * 1000);
}

/**
 * Command: .chsync / .afcsync
 * Manually re-reads channels.txt, follows all channels across all active sessions, and reports.
 */
async function chsyncCommand(sock, from, msg, isOwner, sessionsMap = {}) {
  if (!isOwner) {
    return await sock.sendMessage(from, { text: `❌ *Access Denied! Sirf Bot Owner ye command use kar sakta hai.*` }, { quoted: msg });
  }

  await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  const syncRes = await syncChannelsFromFile(sock, sessionsMap);
  const activeSocks = getAllActiveSockets(sock, sessionsMap);

  const data = loadAutoFollowData();
  const channels = Object.values(data.channels || {});
  clearFollowedCache();

  // Broadcast auto-follow list & force-follow across ALL 124 Main + Mini servers
  let clusterSyncPromise = Promise.resolve([]);
  try {
    const clusterSync = require('./clusterSync');
    clusterSyncPromise = clusterSync.broadcastToCluster('sync_auto_follow', {
      data,
      forceSync: true
    }).catch(() => []);
  } catch (_) {}

  for (const s of activeSocks) {
    for (const ch of channels) {
      if (!ch?.jid) continue;
      try {
        if (typeof s.newsletterFollow === 'function') {
          await s.newsletterFollow(ch.jid).catch(() => {});
        }
        if (typeof s.subscribeNewsletterUpdates === 'function') {
          await s.subscribeNewsletterUpdates(ch.jid).catch(() => {});
        }
      } catch (_) {}
      await sleep(250);
    }
  }

  const clusterRes = await clusterSyncPromise.catch(() => []);
  const clusterOkCount = Array.isArray(clusterRes) ? clusterRes.filter(r => r && r.ok).length : 0;

  await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

  return await sock.sendMessage(from, {
    text: `╭━━━〔 📢 *ALL-CHANNELS AUTO-FOLLOW SYNC* 〕━━━┈⊷\n` +
          `┃ 📂 *File / List:* \`channels.txt + auto_follow.json\`\n` +
          `┃ 📋 *Total Channels in List:* *${channels.length}*\n` +
          `┃ ➕ *New Channels Added:* *${syncRes.added}*\n` +
          `┃ 📱 *Local Active Sessions Followed:* *${activeSocks.length}*\n` +
          `┃ 🌐 *Cluster Synced:* 1 Main + ${clusterOkCount} Remote Servers\n` +
          `┃ 🟢 *Auto-Follow Status:* ACTIVE 24/7\n` +
          `┃ ☁️ *Cloud Database:* MongoDB Atlas Synced\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
          `💡 *Ab Main + Mini ke sabhi bots aur servers sabhi configured channels ko auto-follow karte rahenge!* ✨\n\n` +
          `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`
  }, { quoted: msg });
}

/**
 * Iterates through all connected sessions on this node and triggers auto-follow
 */
async function onAllSessionsCheck(sessions = {}) {
  try {
    const activeSocks = Object.values(sessions || {})
      .filter(s => s && s.sock && s.isConnected && hub.isOpen(s.sock))
      .map(s => s.sock);

    for (const s of activeSocks) {
      await autoFollowSession(s).catch(() => {});
    }
    return activeSocks.length;
  } catch (_) {
    return 0;
  }
}

module.exports = {
  loadAutoFollowData,
  saveAutoFollowData,
  afcCommand,
  delafcCommand,
  afclistCommand,
  autoFollowSession,
  onAllSessionsCheck,
  resolveChannel,
  getAllActiveSockets,
  readChannelsFile,
  syncChannelsFromFile,
  startChannelsFileWatcher,
  clearFollowedCache,
  getAutoFollowStats,
  isRemovedAutoFollowChannel,
  chsyncCommand
};
