'use strict';

const config = require('../config');
const clusterSync = require('../utils/clusterSync');
const { safeUpdateBlockStatus, isTargetInBlocklist } = require('../utils/blockHelper');

const withTimeout = (p, ms = 9000, label = 'Timeout') =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]);

/**
 * Normalizes international phone digits without clobbering non-PK country codes.
 * Converts local PK 03xxxxxxxxx -> 923xxxxxxxxx and strips leading 00.
 */
function normalizeIntlPhone(raw) {
  let digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('03') && digits.length === 11) digits = '92' + digits.slice(1);
  return digits;
}

function formatUptimeSec(sec = 0) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${rem}s`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

/**
 * Parses `.sendping (num1/num2)`, `.sendping num1/num2 | quote`, `.sendping all/num2 | quote`.
 */
function parseSendPingPair(args = []) {
  const fullRaw = args.join(' ').trim();
  if (!fullRaw) return null;

  // Optional `| custom message/quote` separator
  let customMessage = '';
  let addrPart = fullRaw;
  const pipeIdx = fullRaw.indexOf('|');
  if (pipeIdx !== -1) {
    addrPart = fullRaw.slice(0, pipeIdx).trim();
    customMessage = fullRaw.slice(pipeIdx + 1).trim().slice(0, 1000);
  }

  // Strip surrounding parentheses/brackets while preserving `/` or whitespace separators
  const cleaned = addrPart.replace(/[()[\]{}]/g, ' ').trim();

  const parseSenderToken = (tok) => {
    const lower = String(tok || '').trim().toLowerCase();
    if (lower === 'all' || lower === 'mini' || lower === 'main') {
      return lower;
    }
    return normalizeIntlPhone(tok);
  };

  if (cleaned.includes('/')) {
    const parts = cleaned.split('/').map((p) => p.trim());
    if (parts.length >= 2) {
      const sender = parseSenderToken(parts[0]);
      const toDigits = normalizeIntlPhone(parts[1]);
      if ((['all', 'mini', 'main'].includes(sender) || sender.length >= 7) && toDigits.length >= 7) {
        return { fromDigits: sender, toDigits, customMessage };
      }
    }
    return null;
  }

  const tokens = cleaned
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length >= 2) {
    const sender = parseSenderToken(tokens[0]);
    const toDigits = normalizeIntlPhone(tokens[1]);
    if ((['all', 'mini', 'main'].includes(sender) || (sender.length >= 7 && sender.length <= 16)) && toDigits.length >= 7 && toDigits.length <= 16) {
      return { fromDigits: sender, toDigits, customMessage };
    }
  }
  return null;
}

function buildPingCard({ fromDigits, toDigits, iqMs, sendMs, ramMb, uptimeSec, nodeLabel, engineLabel, customMessage = '' }) {
  const speedMs = Number.isFinite(iqMs) ? iqMs : sendMs;
  const rating = speedMs < 150 ? '🟢 Ultra Fast' : speedMs < 350 ? '🟡 Fast & Stable' : '🟠 Moderate';
  const nowUtc = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const cleanQuote = String(customMessage || '').trim().slice(0, 1000);
  const quoteBlock = cleanQuote
    ? `\n\n╭━━━〔 💬 *MESSAGE / QUOTE* 〕━━━┈⊷\n${cleanQuote
        .split(/\r?\n/)
        .map((line) => `┃ ${line}`)
        .join('\n')}\n╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    : '';

  return (
    `╭━━━〔 ⚡ *GLOBAL PING SPEED REPORT* 〕━━━┈⊷\n` +
    `┃ 📤 *From Session:* +${fromDigits}\n` +
    `┃ 📥 *To Number:* +${toDigits}\n` +
    `┃ 🚀 *Ping Speed:* *${speedMs} ms* (${rating})\n` +
    (Number.isFinite(sendMs) ? `┃ 📨 *Message RTT:* ${sendMs} ms\n` : '') +
    `┃ 🖥️ *Server Node:* ${nodeLabel}\n` +
    `┃ 🤖 *Engine:* ${engineLabel}\n` +
    `┃ 📊 *Server RAM:* ${ramMb} MB\n` +
    `┃ ⏳ *Uptime:* ${formatUptimeSec(uptimeSec)}\n` +
    `┃ 🕒 *Time:* ${nowUtc}\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷` +
    quoteBlock +
    `\n✅ _Cross-country paired session ping test verified!_`
  );
}

async function executeLocalPingFromSock(
  sock,
  { fromDigits, toDigits, nodeLabel = 'Main', engineLabel = 'MR SAQIB MD', customMessage = '', autoClean = true }
) {
  const targetJid = `${toDigits}@s.whatsapp.net`;
  const isSelfTarget = fromDigits && toDigits && fromDigits === toDigits;

  // 1. Auto-Unblock before sending so repeated ping tests to the same target work smoothly
  let autoUnblockedBeforeSend = false;
  if (autoClean && !isSelfTarget && typeof sock.updateBlockStatus === 'function') {
    const isCurrentlyBlocked = await isTargetInBlocklist(sock, targetJid);
    if (isCurrentlyBlocked) {
      const unblockRes = await safeUpdateBlockStatus(sock, targetJid, 'unblock');
      if (unblockRes.ok) {
        autoUnblockedBeforeSend = true;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  let iqMs = null;
  let regExists = true;
  if (typeof sock.onWhatsApp === 'function') {
    const t0 = performance.now();
    try {
      const check = await withTimeout(sock.onWhatsApp(targetJid), 7000, 'onWhatsApp timeout');
      iqMs = Math.max(1, Math.round(performance.now() - t0));
      if (Array.isArray(check) && check[0] && check[0].exists === false) {
        regExists = false;
      }
    } catch (_) {
      iqMs = null;
    }
  }

  if (!regExists) {
    return {
      ok: false,
      found: true,
      nodeId: nodeLabel,
      error: `Target number +${toDigits} WhatsApp par registered nahi hai.`
    };
  }

  const ramMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  const uptimeSec = Math.floor(process.uptime());
  const draftMs = iqMs != null ? iqMs : 45;

  const tSend0 = performance.now();
  const cardText = buildPingCard({
    fromDigits,
    toDigits,
    iqMs: draftMs,
    sendMs: null,
    ramMb,
    uptimeSec,
    nodeLabel,
    engineLabel,
    customMessage
  });

  const sent = await withTimeout(sock.sendMessage(targetJid, { text: cardText }), 15000, 'Ping send timeout');
  const sendMs = Math.max(1, Math.round(performance.now() - tSend0));

  // 2. Post-Send Cleanup: wait briefly so delivery flushes, then Delete sender chat & Block target
  let chatDeleted = false;
  let blockedAfterSend = false;
  let deleteError = null;
  let blockError = null;
  if (autoClean) {
    await new Promise((r) => setTimeout(r, 700));
    const sentTs = Number(sent?.messageTimestamp || Math.floor(Date.now() / 1000));
    const chatJid = sent?.key?.remoteJid || targetJid;
    if (sent?.key?.id && typeof sock.chatModify === 'function') {
      const msgKey = {
        id: sent.key.id,
        remoteJid: chatJid,
        fromMe: sent.key.fromMe !== false
      };
      try {
        await withTimeout(
          sock.chatModify({ delete: true, lastMessages: [{ key: msgKey, messageTimestamp: sentTs }] }, chatJid),
          8000,
          'deleteChat'
        );
        chatDeleted = true;
      } catch (delErr1) {
        try {
          await withTimeout(
            sock.chatModify({ deleteForMe: { deleteMedia: true, key: msgKey, timestamp: sentTs } }, chatJid),
            5000,
            'deleteForMe'
          );
          chatDeleted = true;
        } catch (delErr2) {
          deleteError = delErr2?.message || delErr1?.message || 'Chat delete failed';
        }
      }
    } else if (typeof sock.chatModify !== 'function') {
      deleteError = 'chatModify not available';
    }
    if (!isSelfTarget && typeof sock.updateBlockStatus === 'function') {
      const blkRes = await safeUpdateBlockStatus(sock, targetJid, 'block', { altJid: chatJid });
      blockedAfterSend = Boolean(blkRes.ok);
      if (!blkRes.ok) {
        blockError = blkRes.error || 'Block failed';
      }
    }
  }

  return {
    ok: true,
    found: true,
    sent: true,
    nodeId: nodeLabel,
    engine: engineLabel,
    fromDigits,
    toDigits,
    iqMs: iqMs != null ? iqMs : sendMs,
    sendMs,
    ramMb,
    uptimeSec,
    quoteIncluded: Boolean(String(customMessage || '').trim()),
    autoUnblockedBeforeSend,
    chatDeleted,
    blockedAfterSend,
    deleteError: deleteError || undefined,
    blockError: blockError || undefined,
    messageId: sent?.key?.id || null
  };
}

function getAllLocalActiveSocks(sessionsMap) {
  const candidates = [];
  try {
    for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) {
      if (s && s.user) candidates.push(s);
    }
  } catch (_) {}

  if (sessionsMap) {
    const vals = sessionsMap instanceof Map ? sessionsMap.values() : Object.values(sessionsMap);
    for (const v of vals) {
      if (v?.sock && v.sock.user && !candidates.includes(v.sock)) {
        candidates.push(v.sock);
      }
    }
  }
  return candidates;
}

function findLocalMatchingSock(fromDigits, sessionsMap) {
  const cleanTarget = normalizeIntlPhone(fromDigits);
  if (!cleanTarget) return null;

  const candidates = [];
  try {
    for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) {
      if (s && s.user) candidates.push(s);
    }
  } catch (_) {}

  if (sessionsMap) {
    const vals = sessionsMap instanceof Map ? sessionsMap.values() : Object.values(sessionsMap);
    for (const v of vals) {
      if (v?.sock && v.sock.user && !candidates.includes(v.sock)) {
        candidates.push(v.sock);
      }
    }
  }

  for (const s of candidates) {
    const acct = String(s?.user?.id || '').split(':')[0].split('@')[0].replace(/\D+/g, '');
    if (acct && acct === cleanTarget) {
      return s;
    }
  }
  return null;
}

async function sendpingCommand(sock, from, msg, args, isMasterOwner, sessionsMap) {
  if (!isMasterOwner) {
    return sock.sendMessage(from, {
      text: '🔒 Yeh `.sendping` command sirf *Master Owner* ke liye hai!'
    }, { quoted: msg });
  }

  const parsed = parseSendPingPair(args);
  if (!parsed) {
    return sock.sendMessage(from, {
      text:
        `╭━━━〔 ⚡ *GLOBAL SESSION PING* 〕━━━┈⊷\n` +
        `┃ Kisi bhi paired session se kisi bhi country code\n` +
        `┃ number par live ping speed send karein.\n` +
        `┃\n` +
        `┃ *Format:*\n` +
        `┃ 👉 \`${config.prefix}sendping pairedNumber/targetNumber\`\n` +
        `┃ 👉 \`${config.prefix}sendping 923001112233/447700900077 | Custom Quote\`\n` +
        `┃ 👉 \`${config.prefix}sendping mini/923140948820 | Hello from Mini!\`\n` +
        `┃ 👉 \`${config.prefix}sendping all/923140948820 | Full Cluster Msg\`\n` +
        `┃\n` +
        `┃ *1st param:* Paired number ya \`mini\` / \`main\` / \`all\`\n` +
        `┃ *2nd param:* Target WhatsApp number\n` +
        `┃ *After | :* Optional quote ya custom message\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈⊷`
    }, { quoted: msg });
  }

  const { fromDigits, toDigits, customMessage = '' } = parsed;
  if (!['all', 'mini', 'main'].includes(fromDigits) && (fromDigits.length > 16 || toDigits.length > 16)) {
    return sock.sendMessage(from, {
      text: '❌ Invalid phone number length. Country code ke sath valid WhatsApp numbers dein (7–15 digits).'
    }, { quoted: msg });
  }

  await sock.sendMessage(from, { react: { text: '📡', key: msg.key } }).catch(() => {});

  // Broadcast Mode (`mini`, `main`, or `all`) across ALL sessions on cluster
  if (['all', 'mini', 'main'].includes(fromDigits)) {
    const scope = fromDigits;
    const statusMsg = await sock.sendMessage(from, {
      text: `📡 Dispatching *${scope.toUpperCase()}* cluster ping broadcast to *+${toDigits}*${customMessage ? ' with custom quote' : ''}...`
    }, { quoted: msg }).catch(() => null);

    let sentTotal = 0;
    let failedTotal = 0;
    const sentFromLabels = [];

    if (scope === 'all' || scope === 'main') {
      const localNode = clusterSync.getCurrentNodeId?.() || 'Main-Hub';
      const localSocks = getAllLocalActiveSocks(sessionsMap);
      for (const s of localSocks) {
        const senderNum = String(s?.user?.id || '').split(':')[0].split('@')[0].replace(/\D+/g, '');
        if (!senderNum) continue;
        try {
          const r = await executeLocalPingFromSock(s, {
            fromDigits: senderNum,
            toDigits,
            nodeLabel: localNode,
            engineLabel: 'MR SAQIB MD',
            customMessage
          });
          if (r.ok) {
            sentTotal++;
            sentFromLabels.push(`+${senderNum} (${localNode})`);
          } else {
            failedTotal++;
          }
        } catch (_) {
          failedTotal++;
        }
      }
    }

    if (typeof clusterSync.dispatchClusterPingBroadcast === 'function') {
      const remoteSummary = await clusterSync.dispatchClusterPingBroadcast({ scope, toDigits, customMessage });
      sentTotal += remoteSummary.sentTotal || 0;
      failedTotal += remoteSummary.failedTotal || 0;
      for (const lbl of remoteSummary.sentLabels || []) {
        sentFromLabels.push(lbl);
      }
    }

    await sock.sendMessage(from, { react: { text: sentTotal > 0 ? '✅' : '❌', key: msg.key } }).catch(() => {});
    const sampleList = sentFromLabels.slice(0, 15).map((l) => `• ${l}`).join('\n');
    return sock.sendMessage(from, {
      text:
        `${sentTotal > 0 ? '✅' : '❌'} *CLUSTER PING BROADCAST COMPLETE (${scope.toUpperCase()})*\n\n` +
        `📥 *Target:* +${toDigits}\n` +
        `🚀 *Delivered From:* ${sentTotal} session(s)\n` +
        `⚠️ *Failed:* ${failedTotal}\n` +
        (customMessage ? `💬 *Quote:* ${customMessage.slice(0, 120)}\n` : '') +
        (sampleList ? `\n*Active Senders (top 15):*\n${sampleList}` : '')
    }, { quoted: statusMsg || msg });
  }

  // 1) Check Local Main Server first
  const localSock = findLocalMatchingSock(fromDigits, sessionsMap);
  if (localSock) {
    try {
      const nodeLabel = clusterSync.getCurrentNodeId?.() || 'Main-Hub';
      const localRes = await executeLocalPingFromSock(localSock, {
        fromDigits,
        toDigits,
        nodeLabel,
        engineLabel: 'MR SAQIB MD',
        customMessage
      });
      if (localRes.ok) {
        await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
        return sock.sendMessage(from, {
          text:
            `✅ *GLOBAL PING SENT!*\n\n` +
            `📤 *Sender Session:* +${fromDigits} (\`${localRes.nodeId}\`)\n` +
            `📥 *Delivered To:* +${toDigits}\n` +
            `⚡ *WhatsApp RTT:* *${localRes.iqMs} ms*\n` +
            `📨 *Delivery Latency:* *${localRes.sendMs} ms*\n` +
            `📊 *Server RAM:* ${localRes.ramMb} MB`
        }, { quoted: msg });
      }
      await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      return sock.sendMessage(from, {
        text: `❌ *Send Ping Failed (+${fromDigits} ➔ +${toDigits}):*\n${localRes.error}`
      }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
      return sock.sendMessage(from, {
        text: `❌ Local session +${fromDigits} ping error: ${err.message}`
      }, { quoted: msg });
    }
  }

  // 2) Cross-Cluster Lookup across ALL Remote Main + Mini Bot Heroku servers
  const statusMsg = await sock.sendMessage(from, {
    text: `🔍 Paired session *+${fromDigits}* ko Main + Mini cluster servers par dhoondh kar ping bhej rahe hain...`
  }, { quoted: msg }).catch(() => null);

  const remote = await clusterSync.dispatchClusterPing(fromDigits, toDigits, 15000, customMessage);
  if (remote?.ok && remote?.found) {
    await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    return sock.sendMessage(from, {
      text:
        `✅ *GLOBAL PING SENT!*\n\n` +
        `📤 *Sender Session:* +${fromDigits} (\`${remote.nodeId}\`)\n` +
        `🤖 *Engine:* ${remote.engine || 'Cluster Worker'}\n` +
        `📥 *Delivered To:* +${toDigits}\n` +
        `⚡ *WhatsApp RTT:* *${remote.iqMs} ms*\n` +
        `📨 *Delivery Latency:* *${remote.sendMs} ms*\n` +
        `📊 *Server RAM:* ${remote.ramMb ?? '?'} MB`
    }, { quoted: statusMsg || msg });
  }

  await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
  if (remote?.found && !remote?.ok) {
    return sock.sendMessage(from, {
      text: `❌ Session *+${fromDigits}* mila (\`${remote.nodeId}\`) par ping send failed:\n${remote.error || 'Send error'}`
    }, { quoted: msg });
  }

  return sock.sendMessage(from, {
    text:
      `❌ *Paired Session Nahi Mila:* +${fromDigits}\n\n` +
      `Checked *${remote?.checkedNodes || 0}* Main + Mini cluster servers, lekin +${fromDigits} kisi bhi server par connected nahi mila.\n` +
      `💡 Make sure first number paired & connected hai aur country code sahi hai (e.g. \`92300.../447700...\`).`
  }, { quoted: msg });
}

module.exports = {
  normalizeIntlPhone,
  parseSendPingPair,
  buildPingCard,
  executeLocalPingFromSock,
  findLocalMatchingSock,
  getAllLocalActiveSocks,
  sendpingCommand
};
