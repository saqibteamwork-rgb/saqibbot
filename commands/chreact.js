'use strict';

/**
 * ProBoy-MD / MR SAQIB MD :: Channel Reaction & Authentic WhatsApp Poll Voting Automation
 * ============================================================================
 * .chreact <post link> [emoji]
 *   Reacts with emoji to any WhatsApp Channel post from ALL connected bot sessions!
 *
 * .vote1 / .vote2 / .vote3 / .vote4
 *   - WhatsApp Channel Polls: Casts authentic votes on Option 1/2/3/4 on the channel poll!
 *   - WhatsApp Chat Polls: Casts encrypted authentic votes on Option 1/2/3/4 in group/chat!
 *
 * .chvote / .vote <option>
 *   General voting command supporting both WhatsApp Channel Polls and Chat Polls!
 * ============================================================================
 */

const crypto = require('crypto');
const { proto, jidNormalizedUser } = require('@whiskeysockets/baileys');
const { hmacSign, sha256, aesEncryptGCM } = require('@whiskeysockets/baileys/lib/Utils/crypto');
const config = require('../config');
const hub = require('../utils/channelHub');
const pollStore = require('../utils/pollStore');
const boostManager = require('../utils/boostManager');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms = 3500) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
]);

function getClusterServerCount() {
  try {
    const clusterSync = require('../utils/clusterSync');
    const pool = typeof clusterSync.getTargetPool === 'function'
      ? clusterSync.getTargetPool()
      : (clusterSync.KNOWN_NODES || {});
    const n = Object.keys(pool).length;
    if (n > 0) return n;
  } catch {}
  return 50;
}

const VOTE_EMOJI_MAP = {
  '1': '1️⃣',
  '2': '2️⃣',
  '3': '3️⃣',
  '4': '4️⃣',
  '5': '5️⃣',
  'thumb': '👍',
  'like': '👍',
  'love': '❤️',
  'heart': '❤️',
  'fire': '🔥',
  'laugh': '😂',
  'lol': '😂',
  'clap': '👏'
};

/**
 * Encrypts a chat poll vote according to WhatsApp's Signal/GCM protocol
 */
function encryptPollVote(selectedOptions, { pollCreatorJid, pollMsgId, pollEncKey, voterJid }) {
  const sign = Buffer.concat([
    Buffer.from(pollMsgId),
    Buffer.from(pollCreatorJid),
    Buffer.from(voterJid),
    Buffer.from('Poll Vote'),
    new Uint8Array([1])
  ]);
  const key0 = hmacSign(pollEncKey, new Uint8Array(32), 'sha256');
  const decKey = hmacSign(sign, key0, 'sha256');
  const aad = Buffer.from(pollMsgId + '\u0000' + voterJid);

  const pollVoteMessage = proto.Message.PollVoteMessage.encode({
    selectedOptions: selectedOptions.map(opt => Buffer.isBuffer(opt) ? opt : Buffer.from(opt))
  }).finish();

  const encIv = crypto.randomBytes(12);
  const encPayload = aesEncryptGCM(pollVoteMessage, decKey, encIv, aad);

  return { encPayload, encIv };
}

/**
 * Checks if message is quoting a WhatsApp Chat Poll
 */
function extractQuotedPoll(msg) {
  const mContent = msg?.message?.ephemeralMessage?.message 
    || msg?.message?.viewOnceMessage?.message 
    || msg?.message?.viewOnceMessageV2?.message 
    || msg?.message?.documentWithCaptionMessage?.message 
    || msg?.message;

  const ctx = mContent?.extendedTextMessage?.contextInfo 
    || mContent?.imageMessage?.contextInfo 
    || mContent?.videoMessage?.contextInfo 
    || msg?.message?.extendedTextMessage?.contextInfo
    || msg?.message?.contextInfo;

  if (!ctx) return null;

  const stanzaId = ctx.stanzaId;
  const participant = ctx.participant || ctx.remoteJid;
  
  const rawQuoted = ctx.quotedMessage;
  const quoted = rawQuoted?.ephemeralMessage?.message 
    || rawQuoted?.viewOnceMessage?.message 
    || rawQuoted?.viewOnceMessageV2?.message 
    || rawQuoted;

  if (!quoted) return null;

  const extractedPoll = typeof pollStore.extractPollFromMessageObject === 'function'
    ? pollStore.extractPollFromMessageObject(rawQuoted)
    : null;

  const poll = extractedPoll
    || quoted.pollCreationMessage 
    || quoted.pollCreationMessageV2 
    || quoted.pollCreationMessageV3
    || quoted.pollCreationMessageV4?.message?.pollCreationMessage
    || quoted.pollCreationMessageV4?.message?.pollCreationMessageV3
    || quoted.pollCreationMessageV5
    || quoted.pollResultSnapshotMessage
    || quoted.pollResultSnapshotMessageV3;

  if (!poll) return null;

  const rawOpts = poll.options || poll.pollVotes || [];
  const options = rawOpts.map(o => typeof o === 'string' ? o : (o?.optionName || '')).filter(Boolean);

  let secret = pollStore.extractMessageSecretDeep?.(quoted)
    || pollStore.extractMessageSecretDeep?.(rawQuoted)
    || pollStore.extractMessageSecretDeep?.(mContent)
    || quoted.messageContextInfo?.messageSecret
    || rawQuoted?.messageContextInfo?.messageSecret
    || ctx.quotedMessage?.messageContextInfo?.messageSecret
    || mContent?.messageContextInfo?.messageSecret
    || msg?.message?.messageContextInfo?.messageSecret;

  if (!secret && stanzaId) {
    const stored = pollStore.getPoll(stanzaId, msg?.key?.remoteJid || null);
    if (stored?.secret) secret = stored.secret;
  }

  // Check if this quoted poll is from a newsletter channel (reply context or inner quoted wrapper)
  let fnmi = ctx?.forwardedNewsletterMessageInfo || null;
  if (!fnmi && quoted && typeof quoted === 'object') {
    for (const k of Object.keys(quoted)) {
      if (quoted[k]?.contextInfo?.forwardedNewsletterMessageInfo) {
        fnmi = quoted[k].contextInfo.forwardedNewsletterMessageInfo;
        break;
      }
    }
  }
  const newsletterJid = fnmi?.newsletterJid || null;
  const serverMessageId = fnmi?.serverMessageId ?? fnmi?.newsletterServerMessageId ?? null;
  const channelName = fnmi?.newsletterName || null;

  // Persist discovered poll options/secret (even on replies to 2+ day old polls) for all bots & restarts
  if (options.length > 0) {
    try {
      if (newsletterJid && serverMessageId) {
        pollStore.registerPoll(String(serverMessageId), {
          serverId: String(serverMessageId),
          remoteJid: newsletterJid,
          name: poll.name || 'Channel Poll',
          options
        });
      } else if (stanzaId && secret) {
        pollStore.registerPoll(String(stanzaId), {
          id: String(stanzaId),
          remoteJid: msg?.key?.remoteJid || null,
          participant,
          name: poll.name || 'Poll',
          options,
          secret
        });
      }
    } catch (_) {}
  }

  return {
    stanzaId,
    participant,
    poll,
    name: poll.name || 'Poll',
    options,
    secret: secret ? (Buffer.isBuffer(secret) ? secret : Buffer.from(secret)) : null,
    isChannel: Boolean(newsletterJid),
    newsletterJid,
    serverMessageId: serverMessageId ? String(serverMessageId) : null,
    channelName
  };
}

/**
 * Attempts to fetch poll details for a WhatsApp Channel post (MongoDB + Cluster + Multi-Page Deep Scan)
 */
async function fetchChannelPollDetails(sock, jid, serverId, code = null) {
  serverId = String(serverId);
  // 1. Check pollStore memory + MongoDB cloud (remembers 2+ day old polls across restarts!)
  const stored = await (pollStore.getPollAsync ? pollStore.getPollAsync(serverId, jid) : Promise.resolve(pollStore.getPoll(serverId, jid))).catch(() => null);
  if (stored && stored.options && stored.options.length) {
    return {
      name: stored.name || 'Channel Poll',
      options: stored.options
    };
  }

  if (!jid || !/^\d+@newsletter$/.test(jid)) {
    return null;
  }

  // 2 & 3. Run cluster poll lookup and local multi-socket fetch IN PARALLEL so neither stalls the other
  const clusterLookup = (async () => {
    try {
      const clusterSync = require('../utils/clusterSync');
      if (typeof clusterSync.resolvePollFromCluster === 'function') {
        const cRes = await withTimeout(clusterSync.resolvePollFromCluster(jid, serverId, code), 7000).catch(() => null);
        if (cRes?.ok && Array.isArray(cRes.options) && cRes.options.length > 0) {
          pollStore.registerPoll(serverId, { remoteJid: jid, serverId, name: cRes.name || 'Channel Poll', options: cRes.options });
          return { name: cRes.name || 'Channel Poll', options: cRes.options };
        }
      }
    } catch {}
    return null;
  })();

  const localFetch = (typeof pollStore.fetchAndCacheChannelPoll === 'function')
    ? pollStore.fetchAndCacheChannelPoll(getActiveSockets(sock), hub, jid, serverId, withTimeout).catch(() => null)
    : Promise.resolve(null);

  const raceWinner = await Promise.race([
    clusterLookup.then((r) => (r?.options?.length ? r : localFetch)),
    localFetch.then((r) => (r?.options?.length ? r : clusterLookup))
  ]).catch(() => null);

  if (raceWinner?.options?.length) return raceWinner;
  const [cFinal, lFinal] = await Promise.all([clusterLookup, localFetch]).catch(() => [null, null]);
  return (lFinal?.options?.length ? lFinal : null) || (cFinal?.options?.length ? cFinal : null);
}

/**
 * Robustly retrieves all connected, active bot sockets
 */
function getActiveSockets(primarySock) {
  let activeSocks = [];
  try {
    if (typeof globalThis.ProBoySessionManager?.getActiveSocks === 'function') {
      activeSocks = globalThis.ProBoySessionManager.getActiveSocks();
    }
  } catch {}

  const seen = new Set();
  const result = [];

  const checkAndAdd = (s) => {
    if (!s) return;
    const acct = hub.accountOf(s);
    if (!acct) return;
    if (seen.has(acct)) return;
    const isUp = Boolean(hub.isOpen(s) || s.ws?.isOpen === true || s.ws?.readyState === 1);
    if (isUp) {
      seen.add(acct);
      result.push(s);
    }
  };

  if (primarySock) checkAndAdd(primarySock);
  for (const s of activeSocks) {
    checkAndAdd(s);
  }

  if (!result.length && primarySock) result.push(primarySock);
  return result;
}

const LETTER_OPTION_MAP = { a: 0, b: 1, c: 2, d: 3, e: 4 };

function resolvePollOptionChoice(optionIndexOrName, optionsList = []) {
  let optIndex = 0;
  let selectedOptionName = null;
  let exactMatched = false;

  if (typeof optionIndexOrName === 'number') {
    optIndex = Math.max(0, optionIndexOrName);
  } else if (typeof optionIndexOrName === 'string') {
    const trimmed = optionIndexOrName.trim();
    const lower = trimmed.toLowerCase();
    if (/^[0-9]+$/.test(trimmed)) {
      optIndex = Math.max(0, parseInt(trimmed, 10) - 1);
    } else if (LETTER_OPTION_MAP[lower] !== undefined) {
      optIndex = LETTER_OPTION_MAP[lower];
    } else if (trimmed) {
      const foundIdx = optionsList.findIndex(o =>
        String(o).toLowerCase() === lower || String(o).toLowerCase().includes(lower)
      );
      if (foundIdx !== -1) {
        optIndex = foundIdx;
        selectedOptionName = optionsList[foundIdx];
        exactMatched = true;
      } else {
        selectedOptionName = trimmed;
        exactMatched = true;
      }
    }
  }

  if (!selectedOptionName && optionsList.length > 0) {
    const safeIdx = Math.max(0, Math.min(optionsList.length - 1, optIndex));
    optIndex = safeIdx;
    selectedOptionName = optionsList[safeIdx];
    exactMatched = true;
  }

  if (!selectedOptionName) {
    const letter = ['A', 'B', 'C', 'D', 'E'][optIndex] || String(optIndex + 1);
    selectedOptionName = `Option ${optIndex + 1} (${letter})`;
  }

  return { optIndex, selectedOptionName, exactMatched };
}

/**
 * Executes authentic WhatsApp Channel Poll vote across ALL connected bot sessions AND ALL Cluster Servers!
 */
async function executeMultiSessionChannelPollVote(sock, from, msg, target, optionIndexOrName = 0, relayOpt = null, allowArcRelay = true) {
  let { jid, code, serverId, channelName } = target;

  // Resolve invite code -> numeric @newsletter JID if needed
  if ((!jid || !/^\d+@newsletter$/.test(jid)) && code) {
    try {
      const clusterSync = require('../utils/clusterSync');
      if (typeof clusterSync.resolveNumericNewsletterJid === 'function') {
        const resolved = await withTimeout(clusterSync.resolveNumericNewsletterJid(jid, code), 4000).catch(() => null);
        if (resolved) jid = resolved;
      }
    } catch {}
  }

  // Deduplicate by message ID + post key so multiple sessions don't send duplicate replies in group/self-chat
  const dedupeKey = msg?.key?.id ? `vote_msg:${msg.key.id}:${jid || code}:${serverId}` : `vote_post:${jid || code}:${serverId}:${optionIndexOrName}`;
  if (processedChreactIds.has(dedupeKey)) return;
  processedChreactIds.add(dedupeKey);
  if (processedChreactIds.size > 1000) {
    processedChreactIds.delete(processedChreactIds.values().next().value);
  }

  await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  // Silently relay .chvote <link> <opt> into Master Owner's .set arc Group/Chat only for authorized senders
  if (allowArcRelay) {
    try {
      const fwd = require('../utils/channelPostForwarder');
      if (typeof fwd.relayChvoteToArcTarget === 'function') {
        const optToSend = relayOpt !== null && relayOpt !== undefined
          ? String(relayOpt)
          : (typeof optionIndexOrName === 'number' ? String(optionIndexOrName + 1) : String(optionIndexOrName || '1'));
        const relayedId = await fwd.relayChvoteToArcTarget(sock, from, { ...target, jid, code }, optToSend);
        if (relayedId) {
          processedChreactIds.add(`vote_msg:${relayedId}:${jid || code}:${serverId}`);
          processedChreactIds.add(`msg:${relayedId}:${jid || code}:${serverId}`);
        }
      }
    } catch {}
  }

  const uniqueSocks = getActiveSockets(sock);

  let pollName = 'Channel Poll';
  let optionsList = [];

  if (target.pollInfo && Array.isArray(target.pollInfo.options) && target.pollInfo.options.length > 0) {
    pollName = target.pollInfo.name || pollName;
    optionsList = target.pollInfo.options || [];
  } else if (jid && /^\d+@newsletter$/.test(jid)) {
    const details = await withTimeout(fetchChannelPollDetails(sock, jid, serverId, code), 18000).catch(() => null);
    if (details) {
      pollName = details.name || pollName;
      optionsList = details.options || [];
    }
  }

  const { optIndex, selectedOptionName, exactMatched } = resolvePollOptionChoice(optionIndexOrName, optionsList);

  if (!exactMatched) {
    await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
    return await sock.sendMessage(from, {
      text: `❌ *Channel Poll ke options fetch nahi ho sake!*\n\n` +
            `WhatsApp ne is channel post ki poll options abhi return nahi kin (ya post ID galat hai).\n\n` +
            `⚡ *Instant Solution:*\n` +
            `1️⃣ Channel ke Poll post ko chat/group mein *Forward* karein aur us par reply kar ke \`.chvote ${optionIndexOrName || 1}\` likhein!\n` +
            `2️⃣ Ya link ke saath **Option ka exact naam** likhein, jaise:\n` +
            `👉 \`${config.prefix || '.'}chvote ${target.rawLink || '<link>'} Yes\``
    }, { quoted: msg });
  }

  const optHash = crypto.createHash('sha256').update(String(selectedOptionName), 'utf8').digest();
  const optHashHex = optHash.toString('hex');
  const votesNode = [{ tag: 'vote', attrs: {}, content: optHash }];

  // 🛰️ CLUSTER MESH DISPATCH: Broadcast real Channel Poll vote across ALL servers!
  const totalClusterNodes = getClusterServerCount();
  let clusterVotePromise = Promise.resolve([]);
  let clusterSync = null;
  try { clusterSync = require('../utils/clusterSync'); } catch (_) {}

  const voteSec = boostManager.getSection('vote');
  const targetCount = target?.boostCount !== undefined ? Number(target.boostCount) : Number(voteSec.count || 0);
  const voteDurationMs = target?.boostDurationMs !== undefined ? Number(target.boostDurationMs) : Number(voteSec.durationMs || 0);

  const remoteTargets = [];
  if (clusterSync && typeof clusterSync.getTargetPool === 'function') {
    const curNode = typeof clusterSync.getCurrentNodeId === 'function' ? clusterSync.getCurrentNodeId() : 'default';
    for (const [nodeId, url] of Object.entries(clusterSync.getTargetPool() || {})) {
      if (nodeId !== curNode && url) remoteTargets.push({ nodeId, url });
    }
  }
  const alloc = await boostManager.allocateClusterQuotas({
    totalCount: targetCount,
    localCapacity: uniqueSocks.length,
    remoteTargets,
    durationMs: voteDurationMs
  });
  const localTargets = targetCount > 0 ? uniqueSocks.slice(0, alloc.localQuota) : uniqueSocks;

  const baseVotePayload = {
    jid,
    code: code || null,
    serverId,
    optionIndexOrName,
    selectedOptionName,
    optionsList,
    optHashHex,
    pollResolved: Boolean(optionsList.length > 0),
    channelName: target.channelName
  };

  if (clusterSync && typeof clusterSync.broadcastAllocatedToCluster === 'function') {
    clusterVotePromise = clusterSync.broadcastAllocatedToCluster('chvote', baseVotePayload, alloc.remoteQuotas)
      .catch(e => { console.error('[Cluster Chvote Broadcast Error]:', e.message); return []; });
  } else if (clusterSync) {
    clusterVotePromise = clusterSync.broadcastToCluster('chvote', baseVotePayload)
      .catch(e => { console.error('[Cluster Chvote Broadcast Error]:', e.message); return []; });
  }

  const sendOneVote = async (s, i) => {
    if (!s || typeof s.query !== 'function') return false;
    const sendVoteIq = async () => {
      const messageId = typeof s.generateMessageTag === 'function' ? s.generateMessageTag() : `${Date.now()}_${i}`;
      return withTimeout(s.query({
        tag: 'message',
        attrs: { to: jid, id: messageId, type: 'poll', server_id: String(serverId) },
        content: [
          { tag: 'meta', attrs: { polltype: 'vote' } },
          { tag: 'votes', attrs: {}, content: votesNode }
        ]
      }, 3500), 4000);
    };
    try {
      await sendVoteIq();
      return true;
    } catch {
      try {
        if (typeof s.subscribeNewsletterUpdates === 'function') {
          await withTimeout(s.subscribeNewsletterUpdates(jid), 2500).catch(() => {});
        }
        await sendVoteIq();
        return true;
      } catch {
        return false;
      }
    }
  };

  if (voteDurationMs > 8000 && jid && /^\d+@newsletter$/.test(jid)) {
    setImmediate(() => {
      boostManager.runPacedQueue(localTargets, sendOneVote, {
        kind: 'chvote',
        target: jid,
        channelName: channelName || jid,
        durationMs: voteDurationMs,
        minGapMs: 250
      }).catch(() => {});
    });
    await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    const styledChannel = toSmallCaps(channelName || 'WhatsApp Channel');
    const styledOption = toSmallCaps(selectedOptionName || `Option ${optIndex + 1}`);
    return await sock.sendMessage(from, {
      text:
        `🚀 *ᴛɪᴍᴇᴅ ᴠᴏᴛɪɴɢ sᴛᴀʀᴛᴇᴅ!*\n\n` +
        `🎯 *ᴄʜᴀɴɴᴇʟ:* ${styledChannel}\n` +
        `📝 *ᴘᴏsᴛ:* ${serverId}\n` +
        `🗳️ *ᴏᴘᴛɪᴏɴ:* ${styledOption}\n` +
        `🔢 *ᴛᴀʀɢᴇᴛ ᴠᴏᴛᴇs:* ${targetCount > 0 ? targetCount : alloc.estimatedTotal}\n` +
        `⏳ *ᴅᴜʀᴀᴛɪᴏɴ:* ${boostManager.formatDuration(voteDurationMs)}\n` +
        `🖥️ *sᴇʀᴠᴇʀs:* ${1 + alloc.remoteQuotas.length} (${localTargets.length} Local)\n\n` +
        `📊 \`.booststatus\` | 🛑 \`.booststop\``
    }, { quoted: msg }).catch(() => {});
  }

  if (jid && /^\d+@newsletter$/.test(jid)) {
    for (let i = 0; i < localTargets.length; i++) {
      await sendOneVote(localTargets[i], i);
      if (i < localTargets.length - 1) {
        await sleep(200);
      }
    }
  }

  const voteClusterRes = await clusterVotePromise.catch(() => []);
  const voteDelivered = Array.isArray(voteClusterRes) ? voteClusterRes.filter(r => r && r.ok).length : 0;

  await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

  const styledChannel = toSmallCaps(channelName || 'WhatsApp Channel');
  const styledOption = toSmallCaps(selectedOptionName || `Option ${optIndex + 1}`);
  const localCount = uniqueSocks.length;

  const summaryText =
    `✅ *ᴠᴏᴛᴇs sᴇɴᴛ sᴜᴄᴄᴇssғᴜʟʟʏ!*\n\n` +
    `📊 *ᴅᴇᴛᴀɪʟs:*\n` +
    `🎯 *ᴄʜᴀɴɴᴇʟ:* ${styledChannel}\n` +
    `📝 *ᴘᴏsᴛ:* ${serverId}\n` +
    `🗳️ *ᴏᴘᴛɪᴏɴ:* ${styledOption}\n` +
    `🖥️ 🌐 *${1 + voteDelivered}/${totalClusterNodes} sᴇʀᴠᴇʀs ᴅɪsᴘᴀᴛᴄʜᴇᴅ* (${localCount} Local Bots)\n\n` +
    `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`;

  await sock.sendMessage(from, { text: summaryText }, { quoted: msg }).catch(() => {});
}

/**
 * Executes real WhatsApp In-Chat Poll vote across ALL connected bot sessions
 */
async function executeMultiSessionPollVote(sock, from, msg, quotedPoll, optionIndex = 0) {
  let { stanzaId, participant, name, options, secret } = quotedPoll;

  if (optionIndex < 0 || optionIndex >= options.length) {
    return sock.sendMessage(from, {
      text: `❌ *Invalid Option!*\n\nIs poll mein sirf *${options.length}* options hain:\n` +
            options.map((opt, i) => `${i + 1}. *${opt}*`).join('\n')
    }, { quoted: msg });
  }

  // Fallback recovery for old polls (2+ days old / bots paired later): check MongoDB & cluster nodes for poll secret
  if (!secret && stanzaId) {
    try {
      const cloudPoll = await (pollStore.getPollAsync ? pollStore.getPollAsync(stanzaId, from) : Promise.resolve(pollStore.getPoll(stanzaId, from))).catch(() => null);
      if (cloudPoll?.secret) {
        secret = cloudPoll.secret;
        if (!participant && cloudPoll.participant) participant = cloudPoll.participant;
      }
    } catch {}
    if (!secret) {
      try {
        const clusterSync = require('../utils/clusterSync');
        if (typeof clusterSync.resolvePollFromCluster === 'function') {
          const cPoll = await withTimeout(clusterSync.resolvePollFromCluster(from, stanzaId, null), 4000).catch(() => null);
          if (cPoll?.secretBase64) {
            secret = Buffer.from(cPoll.secretBase64, 'base64');
            pollStore.registerPoll(stanzaId, { id: stanzaId, remoteJid: from, participant, name, options, secret });
          }
        }
      } catch {}
    }
  }

  const selectedOptionName = options[optionIndex];
  const optHash = sha256(Buffer.from(selectedOptionName));

  // Gather all active connected bot sessions
  const uniqueSocks = getActiveSockets(sock);

  // If secret key is not available
  if (!secret) {
    console.log('[PollDebug] ⚠️ Poll Secret missing for stanzaId:', stanzaId);
    return sock.sendMessage(from, {
      text: 
`╭━━━〔 ⚡ *WHATSAPP POLL VOTE* 〕━━━┈⊷
┃ ⚠️ *Poll Secret Key Missing!*
┃
┃ Ye group/DM poll bot pair hone se pehle ka hai aur WhatsApp
┃ ne quote mein end-to-end encryption key (` + '`messageSecret`' + `) nahi bheji.
┃
┃ 👉 *Solutions:*
┃ 1️⃣ Group mein naye poll par reply kar ke \`.vote1\` / \`.vote2\` karein.
┃ 2️⃣ Agar *WhatsApp Channel Poll* hai to link ke sath ya post forward
┃    karke \`.vote 1 <link>\` ya \`.vote <link> OptionName\` chalayein!
╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    }, { quoted: msg });
  }

  const isGroup = from.endsWith('@g.us');
  const pollCreatorJid = participant ? jidNormalizedUser(participant) : jidNormalizedUser(from);

  let success = 0;
  let failed = 0;
  const details = [];

  for (let i = 0; i < uniqueSocks.length; i++) {
    const s = uniqueSocks[i];
    const acct = hub.accountOf(s) || `Session ${i + 1}`;
    const voterJid = s.user?.id ? jidNormalizedUser(s.user.id) : null;

    if (!voterJid) {
      failed++;
      continue;
    }

    try {
      const { encPayload, encIv } = encryptPollVote([optHash], {
        pollCreatorJid,
        pollMsgId: stanzaId,
        pollEncKey: secret,
        voterJid
      });

      const pollUpdateMessage = {
        pollCreationMessageKey: {
          remoteJid: from,
          fromMe: false,
          id: stanzaId,
          ...(isGroup ? { participant: pollCreatorJid } : {})
        },
        vote: {
          encPayload,
          encIv
        },
        senderTimestampMs: Date.now()
      };

      await s.relayMessage(from, { pollUpdateMessage }, {
        additionalNodes: [
          {
            tag: 'meta',
            attrs: {
              polltype: 'vote'
            }
          }
        ]
      });

      success++;
    } catch (err) {
      failed++;
    }

    if (i < uniqueSocks.length - 1) {
      await sleep(250);
    }
  }

  await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

  const styledPoll = toSmallCaps(name || 'WhatsApp Poll');
  const styledOpt = toSmallCaps(selectedOptionName || `Option ${optionIndex + 1}`);
  const serverCount = Math.max(uniqueSocks.length, 1);

  const summaryText =
    `✅ *ᴠᴏᴛᴇs sᴇɴᴛ sᴜᴄᴄᴇssғᴜʟʟʏ!*\n\n` +
    `📊 *ᴅᴇᴛᴀɪʟs:*\n` +
    `🎯 *ᴘᴏʟʟ:* ${styledPoll}\n` +
    `🗳️ *ᴏᴘᴛɪᴏɴ:* ${styledOpt}\n` +
    `🖥️ 🌐 *ᴀʟʟ ${serverCount} sᴇʀᴠᴇʀs*\n\n` +
    `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`;

  await sock.sendMessage(from, { text: summaryText }, { quoted: msg });
}

/**
 * Extracts channel target, post server_id, and custom token from args or quoted message
 */
function parseTargetAndEmoji(args, msg, defaultEmoji = '❤️', opts = {}) {
  let rawText = (args || []).join(' ').trim();
  let code = null;
  let jid = null;
  let serverId = null;
  let customEmoji = null;
  let customOptionText = null;
  let channelName = 'WhatsApp Channel';
  let pollInfo = null;

  // 1. Check for Channel post URL in args: https://whatsapp.com/channel/CODE/POST_ID
  const urlMatch = rawText.match(/(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,})(?:\/([0-9]+))?(?:\?[^\s]*)?/i);
  if (urlMatch) {
    code = urlMatch[1];
    if (urlMatch[2]) serverId = urlMatch[2];
    rawText = rawText.replace(urlMatch[0], '').trim();
  }

  // 2. Check for Newsletter JID in args if no URL: 120363431913895899@newsletter[/POST_ID]
  if (!code) {
    const jidMatch = rawText.match(/([0-9]{10,}@newsletter)(?:[\s/]+([0-9]+))?/i);
    if (jidMatch) {
      jid = jidMatch[1];
      if (jidMatch[2]) serverId = jidMatch[2];
      rawText = rawText.replace(jidMatch[0], '').trim();
    }
  }

  // 3. Inspect msg / quoted context BEFORE checking bare numbers in rawText (so ".chvote 1" / ".vote 1" on a quoted post doesn't mistake "1" for serverId!)
  const unwrapMsgObj = (m) => m?.ephemeralMessage?.message
    || m?.viewOnceMessage?.message
    || m?.viewOnceMessageV2?.message
    || m?.viewOnceMessageV2Extension?.message
    || m?.documentWithCaptionMessage?.message
    || m?.editedMessage?.message
    || m;
  const getMsgContext = (m) => {
    if (!m || typeof m !== 'object') return null;
    const candidates = [
      m.extendedTextMessage?.contextInfo,
      m.imageMessage?.contextInfo,
      m.videoMessage?.contextInfo,
      m.documentMessage?.contextInfo,
      m.audioMessage?.contextInfo,
      m.stickerMessage?.contextInfo,
      m.pollCreationMessage?.contextInfo,
      m.pollCreationMessageV2?.contextInfo,
      m.pollCreationMessageV3?.contextInfo,
      m.pollCreationMessageV4?.contextInfo,
      m.pollCreationMessageV5?.contextInfo,
      m.contextInfo
    ];
    for (const c of candidates) {
      if (c && typeof c === 'object') return c;
    }
    for (const k of Object.keys(m)) {
      if (m[k]?.contextInfo && typeof m[k].contextInfo === 'object') return m[k].contextInfo;
    }
    return null;
  };
  const mContent = unwrapMsgObj(msg?.message);
  const ctx = getMsgContext(mContent) || getMsgContext(msg?.message);
  const qMsg = ctx?.quotedMessage;
  const qUnwrapped = unwrapMsgObj(qMsg);

  // Check forwardedNewsletterMessageInfo
  let fnmi = ctx?.forwardedNewsletterMessageInfo || getMsgContext(qUnwrapped)?.forwardedNewsletterMessageInfo || null;
  if (fnmi && fnmi.newsletterJid && (fnmi.serverMessageId ?? fnmi.newsletterServerMessageId)) {
    if (!jid && !code) jid = fnmi.newsletterJid;
    if (!serverId) serverId = String(fnmi.serverMessageId ?? fnmi.newsletterServerMessageId);
    if (fnmi.newsletterName) channelName = fnmi.newsletterName;
  }

  // If quoted message is a poll
  if (qMsg) {
    const extracted = typeof pollStore.extractPollFromMessageObject === 'function'
      ? pollStore.extractPollFromMessageObject(qMsg)
      : null;
    if (extracted && Array.isArray(extracted.options) && extracted.options.length > 0) {
      pollInfo = {
        name: extracted.name || 'Poll',
        options: extracted.options
      };
    }
  }

  // Check quoted message text, preview URLs, interactive buttons, and adReply for a channel URL or @newsletter JID
  if ((!code && !jid) || !serverId) {
    const textCandidates = [
      qUnwrapped?.conversation,
      qUnwrapped?.extendedTextMessage?.text,
      qUnwrapped?.extendedTextMessage?.canonicalUrl,
      qUnwrapped?.extendedTextMessage?.matchedText,
      qUnwrapped?.extendedTextMessage?.contextInfo?.externalAdReply?.sourceUrl,
      qUnwrapped?.imageMessage?.caption,
      qUnwrapped?.videoMessage?.caption,
      qUnwrapped?.documentMessage?.caption,
      qUnwrapped?.buttonsMessage?.contentText,
      qUnwrapped?.interactiveMessage?.body?.text,
      ...(qUnwrapped?.interactiveMessage?.nativeFlowMessage?.buttons || []).map((b) => b?.buttonParamsJson),
      qUnwrapped?.viewOnceMessage?.message?.interactiveMessage?.body?.text,
      ...(qUnwrapped?.viewOnceMessage?.message?.interactiveMessage?.nativeFlowMessage?.buttons || []).map((b) => b?.buttonParamsJson)
    ].filter(Boolean);
    const quotedText = textCandidates.join(' ');

    if (quotedText) {
      const qUrlMatch = quotedText.match(/(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,})(?:\/([0-9]+))?/i);
      if (qUrlMatch) {
        if (!code && !jid) code = qUrlMatch[1];
        if (!serverId && qUrlMatch[2]) serverId = qUrlMatch[2];
      } else {
        const qJidMatch = quotedText.match(/([0-9]{10,}@newsletter)(?:[\s/]+([0-9]+))?/i);
        if (qJidMatch) {
          if (!code && !jid) jid = qJidMatch[1];
          if (!serverId && qJidMatch[2]) serverId = qJidMatch[2];
        }
      }
    }
  }

  // 4. Check for serverId in rawText ONLY if still not found
  if (!serverId && rawText) {
    const allNums = rawText.match(/\b([0-9]{1,10})\b/g);
    if (allNums && allNums.length > 0) {
      const picked = allNums.length > 1
        ? (allNums.find(n => Number(n) > 12) || allNums[allNums.length - 1])
        : allNums[0];
      serverId = picked;
      rawText = rawText.replace(new RegExp(`\\b${picked}\\b`), '').trim();
    }
  }

  // Extract count & duration overrides before parsing remaining emoji / option tokens
  let boostCount;
  let boostDurationMs;
  if (rawText) {
    const extractedBoost = boostManager.extractBoostOverrides(
      rawText.split(/\s+/).filter(Boolean),
      {},
      { skipFirstNumeric: opts.skipFirstNumeric || 0 }
    );
    if (extractedBoost.hasExplicitCount) boostCount = extractedBoost.count;
    if (extractedBoost.hasExplicitDuration) boostDurationMs = extractedBoost.durationMs;
    rawText = extractedBoost.remainingTokens.join(' ').trim();
  }

  // 5. Check for emoji or option text in remaining text
  let customEmojis = [];
  if (rawText) {
    customOptionText = rawText.trim();
    const extracted = extractReactionEmojis(rawText);
    if (extracted.length > 0) {
      customEmojis = extracted;
      customEmoji = customEmojis[0];
    } else {
      const token = rawText.split(/\s+/)[0]?.trim().toLowerCase();
      if (token) {
        customEmoji = (VOTE_EMOJI_MAP && VOTE_EMOJI_MAP[token]) || token;
        customEmojis = [customEmoji];
      }
    }
  }

  // Extract link preview title if WhatsApp client attached one
  const previewTitle = mContent?.extendedTextMessage?.title || msg?.message?.extendedTextMessage?.title || null;
  if (previewTitle && typeof previewTitle === 'string' && channelName === 'WhatsApp Channel') {
    channelName = previewTitle.replace(/\s*\|\s*WhatsApp Channel$/i, '').trim() || channelName;
  }

  const rawLink = (code && serverId) ? `https://whatsapp.com/channel/${code}/${serverId}` : null;
  const emoji = customEmoji || defaultEmoji;
  return {
    code,
    jid,
    serverId,
    rawLink,
    emoji,
    customEmojis: customEmojis.length > 0 ? customEmojis : null,
    hasCustomEmoji: customEmojis.length > 0,
    customOptionText,
    channelName,
    pollInfo,
    boostCount,
    boostDurationMs
  };
}

/**
 * Extracts all emoji characters and tokens from a string.
 * Supports:
 * - Comma-separated: "🥺,😭,🤧" or "❤️,🔥,👍"
 * - Space-separated: "🥺 😭 🤧"
 * - Concatenated: "🥺😭🤧"
 * - Named vote numbers / keywords: "1", "2", "heart", "fire"
 */
function extractReactionEmojis(str) {
  if (!str || typeof str !== 'string') return [];
  const clean = str.trim();
  if (!clean) return [];

  const tokens = clean.split(/[\s,]+/).map(t => t.trim()).filter(Boolean);
  const result = [];

  for (const token of tokens) {
    if (!token) continue;
    try {
      const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
      const graphemes = [...seg.segment(token)]
        .map(s => s.segment)
        .filter(g => /(\p{Extended_Pictographic}|[\u2000-\u3300])/u.test(g));

      if (graphemes.length > 0) {
        result.push(...graphemes);
        continue;
      }
    } catch {}

    const lower = token.toLowerCase();
    if (VOTE_EMOJI_MAP && VOTE_EMOJI_MAP[lower]) {
      result.push(VOTE_EMOJI_MAP[lower]);
    } else if (/(\p{Extended_Pictographic}|[\u2000-\u3300])/u.test(token)) {
      result.push(token);
    }
  }

  return result;
}

/**
 * Resolves invite code to JID and channel metadata (0ms cache-first + multi-socket 2.5s timeout fallback)
 */
async function resolveChannelPost(sock, parsed) {
  let { code, jid, serverId, rawLink, emoji, customEmojis, hasCustomEmoji, customOptionText, channelName, pollInfo } = parsed;

  // 1. Instant 0ms lookup from local caches (channel_arc.json, channels_v1.json, my_admin_channels.json)
  if (code && !jid) {
    try {
      const channelMenuCmds = require('./channelMenuCommands');
      const arcData = typeof channelMenuCmds.loadArcData === 'function' ? channelMenuCmds.loadArcData() : {};
      const arcMatch = Object.values(arcData.channels || {}).find(c =>
        c && (c.invite === code || (c.link && c.link.includes(code))) && c.jid && !c.jid.startsWith(code)
      );
      if (arcMatch) {
        jid = arcMatch.jid;
        if (arcMatch.name && arcMatch.name !== 'WhatsApp Channel') channelName = arcMatch.name;
      }
    } catch {}

    if (!jid) {
      try {
        const cachedList = typeof hub.listChannels === 'function' ? hub.listChannels() : [];
        const cached = cachedList.find(c => c && (c.invite === code || (c.link && c.link.includes(code))) && c.jid);
        if (cached) {
          jid = cached.jid;
          if (cached.name) channelName = cached.name;
        }
      } catch {}
    }

    if (!jid) {
      try {
        if (typeof hub.readAdminFile === 'function') {
          const adminDoc = hub.readAdminFile() || {};
          for (const acc of Object.values(adminDoc.accounts || {})) {
            const found = (acc.channels || []).find(c =>
              c && (c.invite === code || (c.link && c.link.includes(code))) && c.jid
            );
            if (found) {
              jid = found.jid;
              if (found.name) channelName = found.name;
              break;
            }
          }
        }
      } catch {}
    }
  }

  // 2. Direct multi-socket newsletterMetadata lookup (fast 2.5s per socket, avoids circular slow scraper)
  if (code && !jid) {
    const candidateSocks = getActiveSockets(sock).slice(0, 5);
    for (const s of candidateSocks) {
      if (!s || typeof s.newsletterMetadata !== 'function') continue;
      try {
        const meta = await withTimeout(s.newsletterMetadata('invite', code), 2500);
        const rJid = meta?.id || meta?.jid || meta?.thread_metadata?.jid;
        if (rJid && /^\d+@newsletter$/.test(rJid)) {
          jid = rJid;
          channelName = meta.name || meta.thread_metadata?.name?.text || channelName;
          try { require('../utils/channelResolver').saveToCache?.(code, jid, channelName); } catch {}
          break;
        }
      } catch {}
    }

    // 3. Parallel 50-server Cluster Race if not resolved locally
    if (!jid) {
      try {
        const clusterSync = require('../utils/clusterSync');
        if (typeof clusterSync.resolveChannelFromCluster === 'function') {
          const cRes = await withTimeout(clusterSync.resolveChannelFromCluster(code), 4500).catch(() => null);
          if (cRes?.ok && cRes.data?.jid && /^\d+@newsletter$/.test(cRes.data.jid)) {
            jid = cRes.data.jid;
            channelName = cRes.data.name || channelName;
          }
        }
      } catch {}
    }

    // 4. Fallback hub.resolveInvite (mongo cache / web resolver)
    if (!jid) {
      try {
        const res = await withTimeout(hub.resolveInvite(sock, code), 4500);
        if (res?.rec?.jid && /^\d+@newsletter$/.test(res.rec.jid)) {
          jid = res.rec.jid;
          channelName = res.rec.name || channelName;
        }
      } catch {}
    }
  }

  if (!jid && !code) {
    return { ok: false, error: 'Channel link ya JID nahi mila! Barah-e-karam channel post ka link dein ya Poll par reply karein.' };
  }

  if (code && (!jid || !/^\d+@newsletter$/.test(jid))) {
    return {
      ok: false,
      error: `Channel invite link resolve nahi ho saka (WhatsApp temporary rate-limit).\n\n` +
             `⚡ *Instant Solution:*\n` +
             `Is channel ki koi post bot ko *Forward* karein aur us post par reply kar ke \`.chreact ❤️\` ya \`.chvote 1\` likhein!`
    };
  }

  if (!serverId) {
    return {
      ok: false,
      error: 'Post ID nahi mili! Link me post ID honi chahiye jaise:\n👉 `https://whatsapp.com/channel/CODE/123`\nYa channel post par reply kar ke command dein!'
    };
  }

  if (channelName === 'WhatsApp Channel') {
    try {
      const cached = (typeof hub.listChannels === 'function' ? hub.listChannels() : []).find(c => c && c.jid === jid);
      if (cached?.name) {
        channelName = cached.name;
      }
    } catch {}
  }

  return {
    ok: true,
    code,
    jid,
    serverId: String(serverId),
    rawLink,
    emoji,
    customEmojis: customEmojis || null,
    hasCustomEmoji: Boolean(hasCustomEmoji),
    customOptionText,
    channelName,
    pollInfo,
    boostCount: parsed.boostCount,
    boostDurationMs: parsed.boostDurationMs
  };
}

const DEFAULT_REACTION_EMOJIS = ['❤️', '🔥', '👍', '🥰', '🎉', '✨', '😍', '👏'];
const processedChreactIds = new Set();
const processedVoteMsgIds = new Set();
const normalUserChreactCooldown = new Map();
const normalUserVoteCooldown = new Map();

function markMessageIdSeen(set, id, maxSize = 1500) {
  if (!id) return false;
  if (set.has(id)) return true;
  if (set.size >= maxSize) set.delete(set.values().next().value);
  set.add(id);
  return false;
}

function toSmallCaps(str) {
  const map = {
    a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ғ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
    j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
    s: 's', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ'
  };
  return String(str || '').split('').map(ch => map[ch.toLowerCase()] || ch).join('');
}

/**
 * Executes emoji reaction across ALL connected bot sessions and cluster nodes
 */
async function executeMultiSessionReaction(sock, from, msg, target, title = 'CHANNEL REACTION BOOST', allowArcRelay = false) {
  const { jid, code, serverId, emoji, customEmojis, hasCustomEmoji, channelName } = target;

  // Deduplicate by message ID + target JID + post ID (allows .chreactall across multiple posts of the same channel!)
  const dedupeKey = msg?.key?.id ? `msg:${msg.key.id}:${jid || code}:${serverId}` : `post:${jid || code}:${serverId}`;
  if (processedChreactIds.has(dedupeKey)) return;
  processedChreactIds.add(dedupeKey);
  if (processedChreactIds.size > 1000) {
    processedChreactIds.delete(processedChreactIds.values().next().value);
  }

  await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

  // Only Master/Owner relays into private .setarc target group when explicitly requested
  if (allowArcRelay) {
    try {
      const fwd = require('../utils/channelPostForwarder');
      if (typeof fwd.relayChreactToArcTarget === 'function') {
        const relayedId = await fwd.relayChreactToArcTarget(sock, from, target);
        if (relayedId) {
          processedChreactIds.add(`msg:${relayedId}:${jid || code}:${serverId}`);
        }
      }
    } catch {}
  }

  const uniqueSocks = getActiveSockets(sock);
  let emojiPool = [];

  // Priority 1: User explicitly passed custom emojis in command (e.g. .chreact <link> 🥺,😭,🤧)
  if (Array.isArray(customEmojis) && customEmojis.length > 0) {
    emojiPool = customEmojis;
  } else if (hasCustomEmoji && emoji) {
    emojiPool = [emoji];
  } else {
    // Priority 2: Channel-specific emojis configured in .arc (channel_arc.json)
    try {
      const fs = require('fs-extra');
      const path = require('path');
      const arcFile = path.join(__dirname, '..', 'data', 'channel_arc.json');
      if (fs.existsSync(arcFile)) {
        const arcData = fs.readJsonSync(arcFile) || {};
        const arcCh = arcData.channels?.[jid] || Object.values(arcData.channels || {}).find(c => c && (c.jid === jid || (c.invite && target.code === c.invite)));
        if (arcCh && Array.isArray(arcCh.emojis) && arcCh.emojis.length > 0) {
          emojiPool = arcCh.emojis;
        } else if (arcCh?.emoji) {
          emojiPool = [arcCh.emoji];
        }
      }
    } catch {}
  }

  // Priority 3: Fallback to default emojis
  if (!emojiPool || emojiPool.length === 0) {
    emojiPool = DEFAULT_REACTION_EMOJIS;
  }

  // 🛰️ CLUSTER MESH DISPATCH: Broadcast reaction boost across ALL configured cluster servers!
  const totalClusterNodes = getClusterServerCount();
  let clusterReactPromise = Promise.resolve([]);
  let clusterSync = null;
  try { clusterSync = require('../utils/clusterSync'); } catch (_) {}

  const reactSec = boostManager.getSection('react');
  const targetCount = target?.boostCount !== undefined ? Number(target.boostCount) : Number(reactSec.count || 0);
  const reactDurationMs = target?.boostDurationMs !== undefined ? Number(target.boostDurationMs) : Number(reactSec.durationMs || 0);

  const remoteTargets = [];
  if (clusterSync && typeof clusterSync.getTargetPool === 'function') {
    const curNode = typeof clusterSync.getCurrentNodeId === 'function' ? clusterSync.getCurrentNodeId() : 'default';
    for (const [nodeId, url] of Object.entries(clusterSync.getTargetPool() || {})) {
      if (nodeId !== curNode && url) remoteTargets.push({ nodeId, url });
    }
  }
  const alloc = await boostManager.allocateClusterQuotas({
    totalCount: targetCount,
    localCapacity: uniqueSocks.length,
    remoteTargets,
    durationMs: reactDurationMs
  });
  const localTargets = targetCount > 0 ? uniqueSocks.slice(0, alloc.localQuota) : uniqueSocks;

  const baseReactPayload = {
    jid,
    code: code || null,
    serverId,
    emojiPool,
    customEmojis,
    hasCustomEmoji,
    emoji,
    channelName: target.channelName
  };
  if (clusterSync && typeof clusterSync.broadcastAllocatedToCluster === 'function') {
    clusterReactPromise = clusterSync.broadcastAllocatedToCluster('chreact', baseReactPayload, alloc.remoteQuotas)
      .catch(e => { console.error('[Cluster Chreact Broadcast Error]:', e.message); return []; });
  } else if (clusterSync) {
    clusterReactPromise = clusterSync.broadcastToCluster('chreact', baseReactPayload)
      .catch(e => { console.error('[Cluster Chreact Broadcast Error]:', e.message); return []; });
  }

  const sendOneReact = async (s, i) => {
    const reactEmoji = emojiPool[i % emojiPool.length];
    try {
      if (typeof s.newsletterReactMessage === 'function') {
        await withTimeout(s.newsletterReactMessage(jid, String(serverId), reactEmoji), 4000);
        return true;
      }
      return false;
    } catch {
      try {
        if (typeof s.subscribeNewsletterUpdates === 'function') {
          await withTimeout(s.subscribeNewsletterUpdates(jid), 2500).catch(() => {});
        }
        await sleep(250);
        if (typeof s.newsletterReactMessage === 'function') {
          await withTimeout(s.newsletterReactMessage(jid, String(serverId), reactEmoji), 4000);
          return true;
        }
      } catch {}
      return false;
    }
  };

  if (reactDurationMs > 8000) {
    setImmediate(() => {
      boostManager.runPacedQueue(localTargets, sendOneReact, {
        kind: 'chreact',
        target: jid,
        channelName: channelName || jid,
        durationMs: reactDurationMs,
        minGapMs: 250
      }).catch(() => {});
    });
    await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    const styledChannel = toSmallCaps(channelName || 'WhatsApp Channel');
    return await sock.sendMessage(from, {
      text:
        `🚀 *ᴛɪᴍᴇᴅ ʀᴇᴀᴄᴛɪᴏɴs sᴛᴀʀᴛᴇᴅ!*\n\n` +
        `🎯 *ᴄʜᴀɴɴᴇʟ:* ${styledChannel}\n` +
        `📝 *ᴘᴏsᴛ:* ${serverId}\n` +
        `😊 *ᴇᴍᴏᴊɪs:* ${emojiPool.join(' ')}\n` +
        `🔢 *ᴛᴀʀɢᴇᴛ ʀᴇᴀᴄᴛs:* ${targetCount > 0 ? targetCount : alloc.estimatedTotal}\n` +
        `⏳ *ᴅᴜʀᴀᴛɪᴏɴ:* ${boostManager.formatDuration(reactDurationMs)}\n` +
        `🖥️ *sᴇʀᴠᴇʀs:* ${1 + alloc.remoteQuotas.length} (${localTargets.length} Local)\n\n` +
        `📊 \`.booststatus\` | 🛑 \`.booststop\``
    }, { quoted: msg }).catch(() => {});
  }

  for (let i = 0; i < localTargets.length; i++) {
    await sendOneReact(localTargets[i], i);
    if (i < localTargets.length - 1) {
      await sleep(200);
    }
  }

  const clusterReactRes = await clusterReactPromise.catch(() => []);
  const clusterDeliveredCount = Array.isArray(clusterReactRes) ? clusterReactRes.filter(r => r && r.ok).length : 0;

  await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});

  const styledChannel = toSmallCaps(channelName || 'WhatsApp Channel');
  const displayEmojis = emojiPool.join(' ');
  const localCount = uniqueSocks.length;

  const summaryText =
    `✅ *ʀᴇᴀᴄᴛɪᴏɴs sᴇɴᴛ sᴜᴄᴄᴇssғᴜʟʟʏ!*\n\n` +
    `📊 *ᴅᴇᴛᴀɪʟs:*\n` +
    `🎯 *ᴄʜᴀɴɴᴇʟ:* ${styledChannel}\n` +
    `📝 *ᴘᴏsᴛ:* ${serverId}\n` +
    `😊 *ᴇᴍᴏᴊɪs:* ${displayEmojis}\n` +
    `🖥️ 🌐 *${1 + clusterDeliveredCount}/${totalClusterNodes} sᴇʀᴠᴇʀs ᴅɪsᴘᴀᴛᴄʜᴇᴅ* (${localCount} Local Bots)\n\n` +
    `> *ᴘᴏᴡᴇʀᴇᴅ ʙʏ ᴍʀ-sᴀǫɪʙ*`;

  await sock.sendMessage(from, { text: summaryText }, { quoted: msg }).catch(() => {});
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTED COMMAND HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * .chreact <post link> [emoji]
 * - Premium / Owner: Relays to ARC group and boosts across ALL connected bots!
 * - Normal (Free) User: Reacts with 1 bot only (this session) without ARC relay!
 */
function resolveMasterOwnerCheck(sock, from, msg, explicitFlag = false) {
  if (explicitFlag) return true;
  try {
    const ownerManager = require('../utils/ownerManager');
    return Boolean(ownerManager.checkIsMasterOwner({
      sock,
      msg,
      from,
      isGroup: Boolean(from && String(from).endsWith('@g.us')),
      isMe: Boolean(msg?.key?.fromMe)
    }));
  } catch {
    return false;
  }
}

function formatBoostSettingLine(sectionKey) {
  try {
    const sec = boostManager.getSection(sectionKey) || {};
    const cnt = Number(sec.count) > 0 ? `${sec.count}x` : 'All (Max)';
    const dur = boostManager.formatDuration(sec.durationMs || 0);
    return `${cnt} | ⏳ ${dur}`;
  } catch {
    return 'All (Max) | ⏳ Instant';
  }
}

function formatReactUsageMenu(p = '.') {
  return (
    `╭━━━〔 📢 *MR SAQIB MD — REACT FULL MENU* 〕━━━┈⊷\n` +
    `┃ ⚙️ *Default Setting:* ${formatBoostSettingLine('react')}\n` +
    `┃\n` +
    `┃ 1️⃣ *Normal / Single React (Link ya Reply):*\n` +
    `┃ • \`${p}react <link>\` ya \`${p}chreact <link>\` _(Default mix)_\n` +
    `┃ • \`${p}react <link> ❤️\` ya \`${p}react ❤️ <link>\`\n` +
    `┃ • \`${p}react <link> ❤️🔥😍👍\` _(Multi-emoji rotation)_\n` +
    `┃ • Channel post reply par: \`${p}react 🔥\` / \`${p}chreact ❤️🔥\`\n` +
    `┃ • Chat msg reply par: \`${p}react ❤️\`\n` +
    `┃\n` +
    `┃ 2️⃣ *Custom Count (Kitne Reactions):*\n` +
    `┃ • \`${p}react <link> ❤️ 100\` _(100 reactions)_\n` +
    `┃ • \`${p}chreact <link> ❤️🔥 250\` _(250 reactions)_\n` +
    `┃ • \`${p}react <link> ❤️ all\` _(Tamam active bots/cluster)_\n` +
    `┃\n` +
    `┃ 3️⃣ *Custom Time Spread (Kitne Time Mein):*\n` +
    `┃ • \`${p}react <link> ❤️ 100 30m\` _(100 in 30 mins)_\n` +
    `┃ • \`${p}chreact <link> ❤️🔥 200 1h\` _(200 in 1 hour)_\n` +
    `┃ • \`${p}react <link> ❤️ 50 45s\` _(50 in 45 secs)_\n` +
    `┃ • _Time skip karein ya \`0s\`/\`instant\` = Full Speed_\n` +
    `┃\n` +
    `┃ 4️⃣ *Auto-React & Settings:*\n` +
    `┃ • \`${p}arc <link> ❤️🔥 50 1h\` _(Naye posts auto-react)_\n` +
    `┃ • \`${p}chconfig react 100 1h\` _(Default save karein)_\n` +
    `┃ • \`${p}booststatus\` | \`${p}booststop\` | \`${p}chconfig\`\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
  );
}

function formatVoteUsageMenu(p = '.', optionNum = null) {
  const optTag = optionNum ? ` (OPTION ${optionNum})` : ' FULL MENU';
  const optVal = optionNum || 1;
  return (
    `╭━━━〔 🗳️ *MR SAQIB MD — VOTE${optTag}* 〕━━━┈⊷\n` +
    `┃ ⚙️ *Default Setting:* ${formatBoostSettingLine('vote')}\n` +
    `┃\n` +
    `┃ 1️⃣ *Poll Par Reply Karke Vote:*\n` +
    `┃ • Channel / Group poll par reply: \`${p}vote ${optVal}\` ya \`${p}vote${optVal}\`\n` +
    `┃ • Shortcut buttons: \`${p}vote1\` \`${p}vote2\` \`${p}vote3\` \`${p}vote4\`\n` +
    `┃\n` +
    `┃ 2️⃣ *Channel Link + Option Number ya Naam:*\n` +
    `┃ • \`${p}vote <link> ${optVal}\` _(Option ${optVal} par)_\n` +
    `┃ • \`${p}chvote 2 <link>\` _(Option 2 par)_\n` +
    `┃ • \`${p}vote <link> Yes\` _(Exact option naam se)_\n` +
    `┃\n` +
    `┃ 3️⃣ *Custom Vote Count (Kitne Votes):*\n` +
    `┃ • \`${p}vote <link> ${optVal} 50\` _(50 votes)_\n` +
    `┃ • \`${p}chvote <link> 2 150\` _(150 votes)_\n` +
    `┃ • \`${p}vote <link> ${optVal} all\` _(Tamam active bots/cluster)_\n` +
    `┃\n` +
    `┃ 4️⃣ *Custom Time Spread (Kitne Time Mein):*\n` +
    `┃ • \`${p}vote <link> ${optVal} 100 30m\` _(100 votes in 30 mins)_\n` +
    `┃ • \`${p}chvote <link> 2 200 1h\` _(200 votes in 1 hour)_\n` +
    `┃ • \`${p}vote <link> ${optVal} 50 90s\` _(50 votes in 90 secs)_\n` +
    `┃ • _Time skip karein ya \`0s\`/\`instant\` = Full Speed_\n` +
    `┃\n` +
    `┃ 5️⃣ *Permanent Settings & Controls:*\n` +
    `┃ • \`${p}chconfig vote 150 1h\` _(Default vote count & time)_\n` +
    `┃ • \`${p}chconfig vote all 0s\` _(Wapas instant full speed)_\n` +
    `┃ • \`${p}booststatus\` | \`${p}booststop\` | \`${p}chconfig\`\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
  );
}

async function chreactCommand(sock, from, msg, args, isOwner, isAdmin, isPremium = false, commandName = 'chreact', isMasterOwner = false, isSessionOwner = false) {
  const resolvedMaster = resolveMasterOwnerCheck(sock, from, msg, isMasterOwner);
  let resolvedPrivileged = Boolean(resolvedMaster || isOwner || isPremium);

  if (!resolvedPrivileged) {
    try {
      const ownerManager = require('../utils/ownerManager');
      if (await ownerManager.verifyPremiumOrOwnerAsync(sock, msg, from)) {
        resolvedPrivileged = true;
      }
    } catch {}
  }

  const parsed = parseTargetAndEmoji(args, msg, '❤️');

  if ((!parsed.code && !parsed.jid) || !parsed.serverId) {
    // Support .react ❤️ when quoting a normal (non-channel) chat message (public)
    if (String(commandName || '').toLowerCase() === 'react' && Array.isArray(args) && args.length > 0 && !parsed.code && !parsed.jid) {
      const mInner = msg?.message?.ephemeralMessage?.message || msg?.message;
      const qCtx = mInner?.extendedTextMessage?.contextInfo || mInner?.imageMessage?.contextInfo || mInner?.videoMessage?.contextInfo || msg?.message?.extendedTextMessage?.contextInfo;
      if (qCtx?.stanzaId && qCtx?.quotedMessage) {
        const targetKey = {
          remoteJid: from,
          fromMe: qCtx.participant ? (sock.user?.id && jidNormalizedUser(qCtx.participant) === jidNormalizedUser(sock.user.id)) : false,
          id: qCtx.stanzaId,
          ...(from.endsWith('@g.us') && qCtx.participant ? { participant: qCtx.participant } : {})
        };
        await sock.sendMessage(from, { react: { text: parsed.emoji || args[0] || '❤️', key: targetKey } }).catch(() => {});
        return;
      }
    }

    const p = config.prefix || '.';
    return sock.sendMessage(from, {
      text: formatReactUsageMenu(p)
    }, { quoted: msg });
  }

  // Deduplicate same message across multiple paired bots in a group BEFORE checking per-sender cooldown
  if (markMessageIdSeen(processedChreactIds, msg?.key?.id ? `cmd:${msg.key.id}` : null)) {
    return;
  }

  if (!resolvedPrivileged) {
    const senderId = msg?.key?.participant || from;
    const now = Date.now();
    const lastUsed = normalUserChreactCooldown.get(senderId) || 0;
    if (now - lastUsed < 5000) {
      const waitSec = Math.ceil((5000 - (now - lastUsed)) / 1000);
      return sock.sendMessage(from, {
        text: `⏳ *Slow Down!* Baraye meharbani ${waitSec} second intezar karein.`
      }, { quoted: msg });
    }
    if (normalUserChreactCooldown.size > 2000) normalUserChreactCooldown.clear();
    normalUserChreactCooldown.set(senderId, now);
  }

  if (resolvedMaster || isOwner) {
    try {
      const fwd = require('../utils/channelPostForwarder');
      if (typeof fwd.relayChreactToArcTarget === 'function') {
        const relayedId = await fwd.relayChreactToArcTarget(sock, from, parsed);
        if (relayedId) {
          processedChreactIds.add(`msg:${relayedId}:${parsed.jid || parsed.code}:${parsed.serverId}`);
        }
      }
    } catch {}
  }

  const resolved = await resolveChannelPost(sock, parsed);
  if (!resolved.ok) {
    return sock.sendMessage(from, { text: `❌ ${resolved.error}` }, { quoted: msg });
  }

  // Both Owner and Public users boost across ALL paired bot sessions & ALL cluster servers
  return await executeMultiSessionReaction(sock, from, msg, resolved, 'CHANNEL REACTION BOOST', false);
}

/**
 * Check public rate-limit for .vote / .chvote (no cooldown for Master Owner / Owner / Premium)
 */
async function checkPublicVoteCooldown(sock, from, msg, isOwner, isMasterOwner, isPremium) {
  if (markMessageIdSeen(processedVoteMsgIds, msg?.key?.id ? `cmd:${msg.key.id}` : null)) {
    return { ok: false, privileged: false, duplicate: true };
  }

  let privileged = Boolean(resolveMasterOwnerCheck(sock, from, msg, isMasterOwner) || isOwner || isPremium);
  if (!privileged) {
    try {
      const ownerManager = require('../utils/ownerManager');
      if (await ownerManager.verifyPremiumOrOwnerAsync(sock, msg, from)) {
        privileged = true;
      }
    } catch {}
  }
  if (privileged) return { ok: true, privileged: true };

  const senderId = msg?.key?.participant || from;
  const now = Date.now();
  const lastUsed = normalUserVoteCooldown.get(senderId) || 0;
  if (now - lastUsed < 5000) {
    const waitSec = Math.ceil((5000 - (now - lastUsed)) / 1000);
    await sock.sendMessage(from, {
      text: `⏳ *Slow Down!* Baraye meharbani ${waitSec} second intezar karein.`
    }, { quoted: msg });
    return { ok: false, privileged: false };
  }
  if (normalUserVoteCooldown.size > 2000) normalUserVoteCooldown.clear();
  normalUserVoteCooldown.set(senderId, now);
  return { ok: true, privileged: false };
}

/**
 * .vote1 / .vote2 / .vote3 / .vote4 <post link or reply> (Public)
 * Always executes authentic POLL VOTES (NEVER reactions)!
 */
async function voteCommand(sock, from, msg, args, isOwner, isAdmin, optionNum = 1, isMasterOwner = false, isPremium = false) {
  const gate = await checkPublicVoteCooldown(sock, from, msg, isOwner, isMasterOwner, isPremium);
  if (!gate.ok) return;
  const canArcRelay = gate.privileged;

  const optIndex = (parseInt(optionNum, 10) || 1) - 1;
  const relayOptStr = String(parseInt(optionNum, 10) || 1);

  // Check 1: Did the user reply to a poll?
  const quotedPoll = extractQuotedPoll(msg);

  // If quoted poll is from a channel (or has forwarded newsletter info)
  if (quotedPoll && quotedPoll.isChannel && quotedPoll.newsletterJid && quotedPoll.serverMessageId) {
    const target = {
      jid: quotedPoll.newsletterJid,
      serverId: quotedPoll.serverMessageId,
      channelName: quotedPoll.channelName || 'WhatsApp Channel',
      pollInfo: {
        name: quotedPoll.name,
        options: quotedPoll.options
      }
    };
    return await executeMultiSessionChannelPollVote(sock, from, msg, target, optIndex, relayOptStr, canArcRelay);
  }

  // If quoted poll is a normal in-chat poll (group or DM)
  if (quotedPoll) {
    return await executeMultiSessionPollVote(sock, from, msg, quotedPoll, optIndex);
  }

  // Check 2: Did the user provide a Channel post link or reply to a channel post?
  const parsed = parseTargetAndEmoji(args, msg, '1', { skipFirstNumeric: 0 });
  if ((parsed.code || parsed.jid) && parsed.serverId) {
    if (canArcRelay) {
      try {
        const fwd = require('../utils/channelPostForwarder');
        if (typeof fwd.relayChvoteToArcTarget === 'function') {
          const relayedId = await fwd.relayChvoteToArcTarget(sock, from, parsed, parsed.customOptionText || relayOptStr);
          if (relayedId) {
            processedChreactIds.add(`vote_msg:${relayedId}:${parsed.jid || parsed.code}:${parsed.serverId}`);
            processedChreactIds.add(`msg:${relayedId}:${parsed.jid || parsed.code}:${parsed.serverId}`);
          }
        }
      } catch {}
    }

    const resolved = await resolveChannelPost(sock, parsed);
    if (!resolved.ok) {
      return sock.sendMessage(from, { text: `❌ ${resolved.error}` }, { quoted: msg });
    }
    if (parsed.boostCount !== undefined) resolved.boostCount = parsed.boostCount;
    if (parsed.boostDurationMs !== undefined) resolved.boostDurationMs = parsed.boostDurationMs;

    // Pass custom option text if provided (e.g. .vote1 <link> Assalamualaikum)
    const optArg = parsed.customOptionText || optIndex;
    return await executeMultiSessionChannelPollVote(sock, from, msg, resolved, optArg, parsed.customOptionText || relayOptStr, canArcRelay);
  }

  // Help message if neither poll reply nor channel post was detected
  return sock.sendMessage(from, {
    text: formatVoteUsageMenu(config.prefix || '.', optionNum)
  }, { quoted: msg });
}

/**
 * .chvote / .vote <option_number_or_name> [link] (Public)
 * Universal voting command for both WhatsApp Channel Polls and Chat Polls!
 */
async function chvoteCommand(sock, from, msg, args, isOwner, isAdmin, isPremium = false, isMasterOwner = false) {
  const gate = await checkPublicVoteCooldown(sock, from, msg, isOwner, isMasterOwner, isPremium);
  if (!gate.ok) return;
  const canArcRelay = gate.privileged;

  const fullVoteArg = (args || []).join(' ').trim();
  const hasExplicitTargetInArgs = /(?:whatsapp\.com\/channel\/|[0-9]{10,}@newsletter)/i.test(fullVoteArg);
  let optIndexOrName = fullVoteArg || '1';

  // Check 1: Quoted in-chat or channel poll (only when args doesn't pass a new explicit channel URL/JID)
  const quotedPoll = !hasExplicitTargetInArgs ? extractQuotedPoll(msg) : null;

  if (quotedPoll && quotedPoll.isChannel && quotedPoll.newsletterJid && quotedPoll.serverMessageId) {
    const target = {
      jid: quotedPoll.newsletterJid,
      serverId: quotedPoll.serverMessageId,
      channelName: quotedPoll.channelName || 'WhatsApp Channel',
      pollInfo: {
        name: quotedPoll.name,
        options: quotedPoll.options
      }
    };
    return await executeMultiSessionChannelPollVote(sock, from, msg, target, optIndexOrName, optIndexOrName, canArcRelay);
  }

  if (quotedPoll) {
    const { optIndex } = resolvePollOptionChoice(optIndexOrName, quotedPoll.options || []);
    return await executeMultiSessionPollVote(sock, from, msg, quotedPoll, optIndex);
  }

  // Check 2: Channel link or context (.vote / .chvote <link> 1 [count] [time])
  const parsed = parseTargetAndEmoji(args, msg, '1', { skipFirstNumeric: 1 });
  if ((parsed.code || parsed.jid) && parsed.serverId) {
    if (parsed.customOptionText) {
      optIndexOrName = parsed.customOptionText;
    } else {
      const nonUrlArg = (args || []).find(a => !/whatsapp\.com\/channel\/|@newsletter/i.test(a) && String(a).trim() !== String(parsed.serverId));
      optIndexOrName = nonUrlArg ? nonUrlArg.trim() : '1';
    }

    if (canArcRelay) {
      try {
        const fwd = require('../utils/channelPostForwarder');
        if (typeof fwd.relayChvoteToArcTarget === 'function') {
          const relayedId = await fwd.relayChvoteToArcTarget(sock, from, parsed, optIndexOrName);
          if (relayedId) {
            processedChreactIds.add(`vote_msg:${relayedId}:${parsed.jid || parsed.code}:${parsed.serverId}`);
            processedChreactIds.add(`msg:${relayedId}:${parsed.jid || parsed.code}:${parsed.serverId}`);
          }
        }
      } catch {}
    }

    const resolved = await resolveChannelPost(sock, parsed);
    if (!resolved.ok) {
      return sock.sendMessage(from, { text: `❌ ${resolved.error}` }, { quoted: msg });
    }
    if (parsed.boostCount !== undefined) resolved.boostCount = parsed.boostCount;
    if (parsed.boostDurationMs !== undefined) resolved.boostDurationMs = parsed.boostDurationMs;

    return await executeMultiSessionChannelPollVote(sock, from, msg, resolved, optIndexOrName, optIndexOrName, canArcRelay);
  }

  return sock.sendMessage(from, {
    text: formatVoteUsageMenu(config.prefix || '.')
  }, { quoted: msg });
}

module.exports = {
  chreactCommand,
  voteCommand,
  chvoteCommand,
  executeMultiSessionReaction,
  executeMultiSessionPollVote,
  executeMultiSessionChannelPollVote,
  extractQuotedPoll,
  getActiveSockets,
  resolveChannelPost,
  extractReactionEmojis
};
