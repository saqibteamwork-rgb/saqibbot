'use strict';

/**
 * .chfollow / .followall / .boostchannel
 * Makes ALL connected bot sessions follow a specified WhatsApp Channel to boost followers!
 *
 * .chunfollow / .unfollowall
 * Unfollows the specified WhatsApp Channel from ALL connected bot sessions.
 */

const config = require('../config');
const hub = require('../utils/channelHub');
const { resolveChannel, extractInviteCode } = require('../utils/channelResolver');

const withTimeout = (promise, ms = 10000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {
  name: 'chfollow',
  aliases: ['followall', 'boostchannel', 'chboost', 'channelboost'],
  category: 'dev',
  description: 'Make ALL connected bot sessions follow a WhatsApp channel to boost followers',
  usage: `${config.prefix}chfollow <channel link or @newsletter JID>`,
  ownerOnly: true,

  async execute(sock, msg, args, extra) {
    const { reply, react, isMasterOwner } = extra || {};
    if (!isMasterOwner) {
      return reply(
        `╭━━━〔 🔒 *MASTER OWNER ONLY COMMAND* 〕━━━┈⊷\n` +
        `┃ ❌ *Access Denied!*\n` +
        `┃ Sirf *Master Owner* hi\n` +
        `┃ Channel Follow/Boost kar sakta hai!\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
      );
    }

    const input = args[0];
    if (!input) {
      return reply(
        `📢 *MR SAQIB MD — ALL SESSIONS CHANNEL FOLLOWER BOOSTER*\n\n` +
        `📌 *Usage:*\n` +
        `  ${config.prefix}chfollow <channel link or jid>\n` +
        `  ${config.prefix}chunfollow <channel link or jid>\n\n` +
        `💡 *Examples:*\n` +
        `  ${config.prefix}chfollow https://whatsapp.com/channel/0029VbDzLTD1iUxe8Hsv1D0M\n` +
        `  ${config.prefix}chfollow 120363431913895899@newsletter\n\n` +
        `✨ Every connected WhatsApp session will follow the specified channel!`
      );
    }

    await react('⏳');

    const resolved = await resolveChannel(sock, input);
    if (!resolved.ok) {
      await react('❌');
      return reply(`❌ ${resolved.error}`);
    }

    const { jid, name: channelName, initialFollowers } = resolved;

    // Get all active sessions
    let activeSocks = [];
    try {
      activeSocks = globalThis.ProBoySessionManager?.getActiveSocks?.() || [];
    } catch {}

    const seen = new Set();
    const uniqueSocks = [];
    for (const s of [sock, ...activeSocks]) {
      const acct = hub.accountOf(s);
      if (acct && !seen.has(acct) && hub.isOpen(s)) {
        seen.add(acct);
        uniqueSocks.push(s);
      }
    }

    if (!uniqueSocks.length) {
      uniqueSocks.push(sock);
    }

    const initCountStr = initialFollowers != null ? Number(initialFollowers).toLocaleString('en-US') : 'Hidden/Unknown';
    await reply(
      `🚀 *STARTING CHANNEL FOLLOWER BOOST*\n\n` +
      `📢 *Channel:* *${channelName}*\n` +
      `🆔 *JID:* \`${jid}\`\n` +
      `👥 *Initial Followers:* ${initCountStr}\n` +
      `📱 *Connected Sessions Found:* ${uniqueSocks.length}\n\n` +
      `⏳ Following channel across all active sessions... please wait.`
    );

    let success = 0;
    let already = 0;
    let failed = 0;
    const details = [];

    // Trigger parallel cluster broadcast across all Main + Mini nodes
    const inviteCode = extractInviteCode(input);
    let clusterPromise = null;
    try {
      const clusterSync = require('../utils/clusterSync');
      clusterPromise = clusterSync.broadcastToCluster('chfollow', { jid, code: inviteCode, input }).catch(() => []);
    } catch (_) {}

    for (let i = 0; i < uniqueSocks.length; i++) {
      const s = uniqueSocks[i];
      const acct = hub.accountOf(s) || `Session ${i + 1}`;

      let done = false;
      let isAlready = false;
      let lastErr = '';

      // Smart Retry Engine: Try up to 2 times with backoff + 10s timeout
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          if (typeof s.newsletterFollow === 'function') {
            if (attempt === 2 && inviteCode && typeof s.newsletterMetadata === 'function') {
              await withTimeout(s.newsletterMetadata('invite', inviteCode), 5000).catch(() => {});
            }
            await withTimeout(s.newsletterFollow(jid), 10000);
            if (typeof s.subscribeNewsletterUpdates === 'function') {
              await withTimeout(s.subscribeNewsletterUpdates(jid), 3000).catch(() => {});
            }
            done = true;
            break;
          } else {
            lastErr = 'Socket does not support newsletterFollow';
            break;
          }
        } catch (err) {
          const errMsg = String(err?.message || err).toLowerCase();
          if (
            errMsg.includes('409') ||
            errMsg.includes('already') ||
            errMsg.includes('conflict') ||
            errMsg.includes('subscribed') ||
            errMsg.includes('duplicate') ||
            errMsg.includes('member')
          ) {
            isAlready = true;
            break;
          }
          lastErr = errMsg;
          if (attempt < 2) {
            await sleep(1500); // 1.5s delay before retry
          }
        }
      }

      if (done) {
        success++;
        details.push(`• +${acct}: ✅ Followed`);
      } else if (isAlready) {
        already++;
        details.push(`• +${acct}: ℹ️ Already following`);
      } else {
        failed++;
        details.push(`• +${acct}: ❌ ${lastErr.slice(0, 45)}`);
      }

      if (i < uniqueSocks.length - 1) {
        await sleep(1800); // 1.8s delay between sessions to prevent rate limit
      }
    }

    // Await cluster responses
    let clusterResults = [];
    if (clusterPromise) {
      try {
        clusterResults = await clusterPromise;
      } catch (_) {}
    }

    let clusterSuccess = 0;
    let clusterAlready = 0;
    let clusterFailed = 0;
    let clusterSessions = 0;
    let clusterReachable = 0;
    const clusterNodesLogs = [];

    if (Array.isArray(clusterResults)) {
      for (const r of clusterResults) {
        if (r?.ok && r.data) {
          clusterReachable++;
          const proc = Number(r.data.sessionsProcessed || 0);
          const succ = Number(r.data.success || 0);
          const alr = Number(r.data.already || 0);
          const fail = Number(r.data.failed || 0);
          clusterSessions += proc;
          clusterSuccess += succ;
          clusterAlready += alr;
          clusterFailed += fail;
          if (proc > 0) {
            const label = String(r.data.nodeId || r.nodeId || 'node').toUpperCase();
            clusterNodesLogs.push(`🌐 ${label}: +${succ} follows${alr > 0 ? `, ${alr} already` : ''} (${proc} active)`);
          }
        }
      }
    }

    const totalSessions = uniqueSocks.length + clusterSessions;
    const totalSuccess = success + clusterSuccess;
    const totalAlready = already + clusterAlready;
    const totalFailed = failed + clusterFailed;

    // Try to query updated followers count with small pause
    let updatedFollowers = 'N/A';
    try {
      await sleep(1000);
      const meta = await sock.newsletterMetadata('jid', jid);
      const parsed = hub.parseMeta(meta);
      if (parsed && parsed.subscribers != null) {
        updatedFollowers = Number(parsed.subscribers).toLocaleString('en-US');
      } else if (meta?.subscribers != null) {
        updatedFollowers = Number(meta.subscribers).toLocaleString('en-US');
      } else if (meta?.thread_metadata?.subscribers_count != null) {
        updatedFollowers = Number(meta.thread_metadata.subscribers_count).toLocaleString('en-US');
      }
    } catch {}

    if ((updatedFollowers === 'N/A' || !updatedFollowers) && initialFollowers != null && totalSuccess > 0) {
      updatedFollowers = Number(Number(initialFollowers) + totalSuccess).toLocaleString('en-US') + ' (+Boosted)';
    }

    await react('✅');

    const statusLine = (totalFailed === 0)
      ? `┃ 🎯 *Success Rate:* 100% (All Sessions Boosted ✅)\n`
      : `┃ ❌ *Failed:* ${totalFailed}\n`;

    const summary =
      `╭━━━〔 📢 *GLOBAL CLUSTER FOLLOWER BOOST* 〕━━━┈⊷\n` +
      `┃ 📛 *Channel:* ${channelName}\n` +
      `┃ 🆔 *JID:* \`${jid}\`\n` +
      `┃ 👥 *Initial Followers:* ${initCountStr}\n` +
      `┃ 📈 *Current Followers:* ${updatedFollowers}\n` +
      `┃ 🖥️ *Servers Online:* 1 Local + ${clusterReachable} Remote (Main+Mini)\n` +
      `┃ 🌐 *Total Sessions (All Nodes):* ${totalSessions}\n` +
      `┃ 🎉 *New Follows:* ${totalSuccess}\n` +
      `┃ ℹ️ *Already Following:* ${totalAlready}\n` +
      statusLine +
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
      (clusterNodesLogs.length > 0 ? `*Cluster Nodes Report:*\n${clusterNodesLogs.join('\n')}\n\n` : '') +
      `*Local Node Logs:*\n` +
      details.slice(0, 15).join('\n') +
      (details.length > 15 ? `\n...and ${details.length - 15} more sessions` : '') +
      `\n\n⚡ *Multi-Cluster Synced across Heroku & Railway*`;

    return reply(summary);
  },

  async executeUnfollow(sock, msg, args, extra) {
    const { reply, react, isMasterOwner } = extra || {};
    if (!isMasterOwner) {
      return reply(
        `╭━━━〔 🔒 *MASTER OWNER ONLY COMMAND* 〕━━━┈⊷\n` +
        `┃ ❌ *Access Denied!*\n` +
        `┃ Sirf *Master Owner* hi\n` +
        `┃ Channel Unfollow kar sakta hai!\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
      );
    }

    const input = args[0];
    if (!input) {
      return reply(`❌ Usage: ${config.prefix}chunfollow <channel link or jid>`);
    }

    await react('⏳');

    const resolved = await resolveChannel(sock, input);
    if (!resolved.ok) {
      await react('❌');
      return reply(`❌ ${resolved.error}`);
    }

    const { jid, name: channelName } = resolved;

    let activeSocks = [];
    try {
      activeSocks = globalThis.ProBoySessionManager?.getActiveSocks?.() || [];
    } catch {}

    const seen = new Set();
    const uniqueSocks = [];
    for (const s of [sock, ...activeSocks]) {
      const acct = hub.accountOf(s);
      if (acct && !seen.has(acct) && hub.isOpen(s)) {
        seen.add(acct);
        uniqueSocks.push(s);
      }
    }
    if (!uniqueSocks.length) uniqueSocks.push(sock);

    await reply(`🔄 Unfollowing *${channelName}* across all connected cluster sessions...`);

    let clusterPromise = null;
    try {
      const clusterSync = require('../utils/clusterSync');
      clusterPromise = clusterSync.broadcastToCluster('chunfollow', { jid, code: extractInviteCode(input), input }).catch(() => []);
    } catch (_) {}

    let success = 0;
    let failed = 0;
    const details = [];

    for (let i = 0; i < uniqueSocks.length; i++) {
      const s = uniqueSocks[i];
      const acct = hub.accountOf(s) || `Session ${i + 1}`;
      let done = false;
      let lastErr = '';

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          if (typeof s.newsletterUnfollow === 'function') {
            await s.newsletterUnfollow(jid);
            done = true;
            break;
          } else {
            lastErr = 'newsletterUnfollow not supported';
            break;
          }
        } catch (err) {
          lastErr = String(err?.message || err);
          if (attempt < 2) await sleep(1200);
        }
      }

      if (done) {
        success++;
        details.push(`• +${acct}: ✅ Unfollowed`);
      } else {
        failed++;
        details.push(`• +${acct}: ❌ ${lastErr.slice(0, 40)}`);
      }
      if (i < uniqueSocks.length - 1) await sleep(1500);
    }

    let clusterResults = [];
    if (clusterPromise) {
      try { clusterResults = await clusterPromise; } catch (_) {}
    }
    let clusterSuccess = 0;
    let clusterFailed = 0;
    let clusterSessions = 0;
    if (Array.isArray(clusterResults)) {
      for (const r of clusterResults) {
        if (r?.ok && r.data) {
          clusterSessions += Number(r.data.sessionsProcessed || 0);
          clusterSuccess += Number(r.data.success || 0);
          clusterFailed += Number(r.data.failed || 0);
        }
      }
    }

    const totalSessions = uniqueSocks.length + clusterSessions;
    const totalSuccess = success + clusterSuccess;
    const totalFailed = failed + clusterFailed;

    await react('✅');
    return reply(
      `✅ *GLOBAL UNFOLLOW COMPLETED*\n\n` +
      `📢 *Channel:* ${channelName}\n` +
      `📱 *Sessions Processed (All Nodes):* ${totalSessions}\n` +
      `👋 *Unfollowed:* ${totalSuccess}\n` +
      `❌ *Failed / Not Following:* ${totalFailed}\n\n` +
      details.slice(0, 15).join('\n')
    );
  },

  chfollowCommand: async function (sock, from, msg, args, isOwner, isAdmin, botData, saveBotData, isMasterOwner = false) {
    const extra = {
      from,
      sender: msg.key.participant || from,
      isGroup: from.endsWith('@g.us'),
      isOwner,
      isMasterOwner: Boolean(isMasterOwner),
      isAdmin,
      isSudo: isOwner || isAdmin,
      database: {
        getGlobalSetting: (key) => (botData ? botData[key] : null),
        setGlobalSetting: (key, val) => {
          if (botData) botData[key] = val;
          if (typeof saveBotData === 'function') saveBotData();
        }
      },
      reply: (text) => sock.sendMessage(from, { text: typeof text === 'string' ? text : JSON.stringify(text) }, { quoted: msg }),
      react: (emoji) => sock.sendMessage(from, { react: { text: emoji, key: msg.key } })
    };
    return module.exports.execute(sock, msg, args, extra);
  },

  chunfollowCommand: async function (sock, from, msg, args, isOwner, isAdmin, botData, saveBotData, isMasterOwner = false) {
    const extra = {
      from,
      sender: msg.key.participant || from,
      isGroup: from.endsWith('@g.us'),
      isOwner,
      isMasterOwner: Boolean(isMasterOwner),
      isAdmin,
      isSudo: isOwner || isAdmin,
      database: {
        getGlobalSetting: (key) => (botData ? botData[key] : null),
        setGlobalSetting: (key, val) => {
          if (botData) botData[key] = val;
          if (typeof saveBotData === 'function') saveBotData();
        }
      },
      reply: (text) => sock.sendMessage(from, { text: typeof text === 'string' ? text : JSON.stringify(text) }, { quoted: msg }),
      react: (emoji) => sock.sendMessage(from, { react: { text: emoji, key: msg.key } })
    };
    return module.exports.executeUnfollow(sock, msg, args, extra);
  },

  /**
   * .chunfollowbulk — Master Owner only
   * Unfollow multiple channels (by JID list) across ALL sessions + cluster nodes
   * Usage: .chunfollowbulk (no args — reads pending task from MongoDB bot_data)
   */
  async executeBulkUnfollow(sock, msg, args, extra) {
    const { reply, react, isMasterOwner } = extra || {};
    if (!isMasterOwner) {
      return reply(
        `╭━━━〔 🔒 *MASTER OWNER ONLY* 〕━━━┈⊷\n` +
        `┃ ❌ Sirf Master Owner bulk unfollow kar sakta hai!\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
      );
    }

    await react('⏳');

    // Load JIDs from args OR from MongoDB pending task
    let jidsToUnfollow = [];
    let taskSource = 'args';

    if (args.length > 0) {
      // Manual: .chunfollowbulk jid1 jid2 jid3
      jidsToUnfollow = args.map(a => a.trim()).filter(a => a.includes('@newsletter'));
    } else {
      // Auto: read from MongoDB bot_data mass_unfollow_task
      try {
        const mongoSync = require('../utils/mongoSync');
        let db = mongoSync.getDb ? mongoSync.getDb() : null;
        let standaloneClient = null;
        if (!db) {
          const uri = mongoSync.getMongoUri ? mongoSync.getMongoUri() : (process.env.MONGODB_URI || process.env.MONGO_URI || process.env.DATABASE_URL);
          if (!uri) throw new Error('MONGODB_URI configured nahi hai');
          const { MongoClient } = require('mongodb');
          standaloneClient = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
          await standaloneClient.connect();
          db = standaloneClient.db('mr_saqib_bot');
        }
        const task = await db.collection('bot_data').findOne({ _id: 'mass_unfollow_task', status: 'pending' });
        if (task && Array.isArray(task.jids)) {
          jidsToUnfollow = task.jids;
          taskSource = 'mongodb';
          // Mark as processing
          await db.collection('bot_data').updateOne(
            { _id: 'mass_unfollow_task' },
            { $set: { status: 'processing', startedAt: Date.now() } }
          );
        }
        if (standaloneClient) await standaloneClient.close();
      } catch (e) {
        return reply(`❌ MongoDB error: ${e.message}`);
      }
    }

    if (!jidsToUnfollow.length) {
      return reply(`❌ Koi JID nahi mili! Use: .chunfollowbulk jid1@newsletter jid2@newsletter\nYa pehle remove script run karo.`);
    }

    await reply(`🔄 *BULK UNFOLLOW START*\n📋 Channels: ${jidsToUnfollow.length}\n📡 Source: ${taskSource}\n\nSab sessions pe unfollow ho raha hai...`);

    // Get all active sessions
    let activeSocks = [];
    try { activeSocks = globalThis.ProBoySessionManager?.getActiveSocks?.() || []; } catch {}

    const seen = new Set();
    const uniqueSocks = [];
    for (const s of [sock, ...activeSocks]) {
      const acct = hub.accountOf(s);
      if (acct && !seen.has(acct) && hub.isOpen(s)) {
        seen.add(acct);
        uniqueSocks.push(s);
      }
    }
    if (!uniqueSocks.length) uniqueSocks.push(sock);

    // Broadcast to cluster nodes
    let clusterPromise = null;
    try {
      const clusterSync = require('../utils/clusterSync');
      clusterPromise = clusterSync.broadcastToCluster('chunfollowbulk', { jids: jidsToUnfollow }).catch(() => []);
    } catch (_) {}

    let totalSuccess = 0;
    let totalFailed = 0;
    const channelLogs = [];

    for (const jid of jidsToUnfollow) {
      let chSuccess = 0;
      let chFailed = 0;
      for (let i = 0; i < uniqueSocks.length; i++) {
        const s = uniqueSocks[i];
        try {
          if (typeof s.newsletterUnfollow === 'function') {
            await s.newsletterUnfollow(jid);
            chSuccess++;
          }
        } catch (_) { chFailed++; }
        if (i < uniqueSocks.length - 1) await sleep(800);
      }
      totalSuccess += chSuccess;
      totalFailed += chFailed;
      channelLogs.push(`• \`${jid.slice(0,20)}...\`: ✅ ${chSuccess} unfollowed`);
      await sleep(1200); // Between channels
    }

    // Wait for cluster
    let clusterSuccess = 0;
    if (clusterPromise) {
      try {
        const cr = await clusterPromise;
        if (Array.isArray(cr)) {
          for (const r of cr) clusterSuccess += Number(r?.data?.success || 0);
        }
      } catch (_) {}
    }

    // Mark task done in MongoDB
    if (taskSource === 'mongodb') {
      try {
        const mongoSync = require('../utils/mongoSync');
        let db = mongoSync.getDb ? mongoSync.getDb() : null;
        let standaloneClient = null;
        if (!db) {
          const uri = mongoSync.getMongoUri ? mongoSync.getMongoUri() : (process.env.MONGODB_URI || process.env.MONGO_URI || process.env.DATABASE_URL);
          if (uri) {
            const { MongoClient } = require('mongodb');
            standaloneClient = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
            await standaloneClient.connect();
            db = standaloneClient.db('mr_saqib_bot');
          }
        }
        if (db) {
          await db.collection('bot_data').updateOne(
            { _id: 'mass_unfollow_task' },
            { $set: { status: 'done', doneAt: Date.now(), totalSuccess, totalFailed, clusterSuccess } }
          );
        }
        if (standaloneClient) await standaloneClient.close();
      } catch (_) {}
    }

    await react('✅');
    return reply(
      `╭━━━〔 ✅ *BULK UNFOLLOW DONE* 〕━━━┈⊷\n` +
      `┃ 📋 *Channels:* ${jidsToUnfollow.length}\n` +
      `┃ 📱 *Local Sessions:* ${uniqueSocks.length}\n` +
      `┃ ✅ *Unfollowed (Local):* ${totalSuccess}\n` +
      `┃ 🌐 *Cluster Unfollowed:* ${clusterSuccess}\n` +
      `┃ ❌ *Failed:* ${totalFailed}\n` +
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷\n\n` +
      channelLogs.join('\n')
    );
  },

  chunfollowbulkCommand: async function (sock, from, msg, args, isOwner, isAdmin, botData, saveBotData, isMasterOwner = false) {
    const extra = {
      from,
      sender: msg.key.participant || from,
      isGroup: from.endsWith('@g.us'),
      isOwner,
      isMasterOwner: Boolean(isMasterOwner),
      isAdmin,
      isSudo: isOwner || isAdmin,
      reply: (text) => sock.sendMessage(from, { text: typeof text === 'string' ? text : JSON.stringify(text) }, { quoted: msg }),
      react: (emoji) => sock.sendMessage(from, { react: { text: emoji, key: msg.key } })
    };
    return module.exports.executeBulkUnfollow(sock, msg, args, extra);
  }
};
