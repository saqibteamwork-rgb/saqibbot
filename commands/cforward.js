'use strict';

/**
 * .cforward - post one message to ALL channels this account owns/administers,
 * OR directly to specific channel(s) provided via Channel Link, Invite Code, or JID.
 *
 *   Mode 1 (Paired Account Channels): reply to a post with  .cforward
 *   Mode 2 (Direct Channel Link / ID): reply to a post with .cforward https://whatsapp.com/channel/CODE  or  .cforward 1203...@newsletter
 *   Mode 3 (Direct Text to Channel):  .cforward https://whatsapp.com/channel/CODE Your announcement text
 *   Mode 4 (Post Link):               .cforward https://whatsapp.com/channel/CODE/POST_ID
 *   Mode 5 (All Sessions):            .cforward -a -s (reply to a post, or with post link)
 *
 * Flags: --force  resend even if the same content already went to a channel
 *        --sync   ignore the saved channel list and ask WhatsApp again
 *        --plain  post as a normal message (no "Forwarded" label)
 *        --fwd    add the "Forwarded" label even if the source is not a channel post
 *
 * Job Controls:
 *        .cforward status  (check progress of all-sessions job)
 *        .cforward stop    (stop current all-sessions job)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../config');
const hub = require('../utils/channelHub');

const MAX_SHOWN = 15;
const name = (rec) => rec.name || rec.jid;

const chunkLines = (lines, max = 3400) => {
  const out = [];
  let cur = '';
  for (const l of lines) {
    if ((cur + '\n' + l).length > max && cur) {
      out.push(cur);
      cur = l;
    } else {
      cur = cur ? `${cur}\n${l}` : l;
    }
  }
  if (cur) out.push(cur);
  return out;
};

function parseIndexSelections(token) {
  const nums = [];
  for (const part of String(token || '').split(',')) {
    const clean = part.trim();
    if (/^\d{1,4}$/.test(clean)) {
      nums.push(Number(clean));
    } else if (/^(\d{1,4})-(\d{1,4})$/.test(clean)) {
      const [, aStr, bStr] = clean.match(/^(\d{1,4})-(\d{1,4})$/);
      const lo = Math.min(Number(aStr), Number(bStr));
      const hi = Math.min(lo + 100, Math.max(Number(aStr), Number(bStr)));
      for (let i = lo; i <= hi; i++) nums.push(i);
    }
  }
  return nums;
}

let job = null; // the running all-sessions forward (only one at a time)
const fmtMin = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? '<1 min' : `~${m} min`; };

module.exports = {
  name: 'cforward',
  aliases: ['chforward', 'cforwared', 'chforwared', 'cforwrd', 'cfrored', 'cf', 'chfwd', 'cfall', 'cforwardall'],
  category: 'dev',
  description: 'Forward a replied post (or direct text / channel link) to channels this session owns/admins or specific target channels',
  usage: `${config.prefix}cforward [<channel link | JID>] [-a -s] [--force] [--sync] [--plain] [--fwd]   (reply to a post or provide text)`,
  ownerOnly: false,

  async execute(sock, msg, args, extra) {
    const { reply, react } = extra;
    let isMaster = false;
    try {
      const ownerManager = require('../utils/ownerManager');
      isMaster = ownerManager.checkIsMasterOwner({
        sock,
        msg,
        from: extra.from,
        isGroup: Boolean(extra?.isGroup ?? (extra?.from && String(extra.from).endsWith('@g.us'))),
        isMe: Boolean(msg?.key?.fromMe),
        rawSender: extra?.sender
      });
    } catch {}

    if (isMaster) {
      extra.isOwner = true;
      extra.isSudo = true;
    }

    if (!extra.isOwner && !extra.isSudo && !extra.isSessionOwner && !msg?.key?.fromMe) return reply('🔒 Owner / Session User only.');
    let tmpFile = null, deferCleanup = false;

    try {
      hub.registerSock(sock);
      const has = (f) => args.some((a) => a.toLowerCase() === f);
      const force = has('--force'), forceSync = has('--sync'), plain = has('--plain'), forceFwd = has('--fwd');
      const low = args.map((a) => a.toLowerCase());

      const rawArgString = args.join(' ').toLowerCase();
      const allSessions =
        low.some(a => ['-a-s', '-s-a', '-as', '-sa', '--all-sessions', '--allsessions', '-all', '--all', 'all'].includes(a)) ||
        (low.includes('-a') && low.includes('-s')) ||
        /(\s|^)(-(a-s|s-a|as|sa|all)|--all(-?sessions)?|all)(\s|$)/i.test(rawArgString);

      const hasBFlag =
        low.some(a => ['-b-s', '-s-b', '-bs', '-sb', '--list-b', '--listb', '-b'].includes(a)) ||
        /(\s|^)-(b-s|s-b|bs|sb)(\s|$)/i.test(rawArgString);
      const hasSFlag = low.includes('-s') || low.some(a => ['-b-s', '-s-b', '-bs', '-sb'].includes(a)) || /(\s|^)-(b-s|s-b|bs|sb)(\s|$)/i.test(rawArgString);
      const listBSubCmd = low.find(a => ['add', 'del', 'rm', 'remove', 'clear', 'list', '-l'].includes(a));
      const listBSessions = Boolean(hasBFlag && hasSFlag && !['add', 'del', 'rm', 'remove', 'clear', 'list'].includes(listBSubCmd || ''));

      const flagsToStrip = new Set([
        '-a-s', '-s-a', '-as', '-sa', '--all-sessions', '--allsessions', '-all', '--all', 'all', '-a',
        '-b-s', '-s-b', '-bs', '-sb', '--list-b', '--listb', '-b', '-s', '--force', '--sync', '--plain', '--fwd'
      ]);
      const rest = args.filter((a) => !flagsToStrip.has(a.toLowerCase()) && !a.startsWith('--'));

      // ---- 0a. Cross-Cluster Channel Scanner (.cfscan [keyword] / .cforward scan [keyword]) ----
      if (['scan', 'discover', 'links'].includes(low[0])) {
        if (!isMaster && !hub.isAllSessionsUser(extra)) {
          return reply('⛔ *Restricted*\nAll-sessions channel scan sirf Master Owner use kar sakta hai.');
        }
        await react('⏳');
        const keyword = args.slice(1).join(' ').trim().toLowerCase();
        await reply(`🔍 Scanning Main Bot + Mini Bot cluster sessions for Owner/Admin channels${keyword ? ` (filter: "${keyword}")` : ''}...`);
        const scan = await hub.collectUnifiedAdminChannels(sock, { force: true, includeRemote: true });
        const matched = keyword
          ? scan.channels.filter((c) => String(c.name || '').toLowerCase().includes(keyword) || String(c.jid || '').toLowerCase().includes(keyword))
          : scan.channels;

        if (!matched.length) {
          await react('❌');
          return reply(`❌ Koi Owner/Admin channel nahi mila${keyword ? ` "${keyword}" filter ke sath` : ''}.\n(Checked ${scan.localSessions} local session(s), ${scan.remoteNodesResponding} cluster node(s))`);
        }

        const lines = [
          `*📡 OWNER/ADMIN CHANNELS (${matched.length}${keyword ? ` / ${scan.channels.length} total` : ''})*`,
          `Local sessions: ${scan.localSessions} • Cluster nodes: ${scan.remoteNodesResponding}`,
          ''
        ];
        for (const ch of matched) {
          const subs = ch.followers != null ? ` — 👥 ${Number(ch.followers).toLocaleString('en-US')}` : '';
          const sessSummary = (ch.sessions || [])
            .map((s) => `${s.role === 'OWNER' ? '👑' : '🛡️'} +${s.account} (${s.isLocal ? 'Main' : s.nodeId})`)
            .join(' | ');
          lines.push(`*#${ch.index}. ${ch.name || 'Unnamed'}*${subs}`);
          lines.push(`🔗 ${ch.link || '(invite link unavailable)'}`);
          lines.push(`🆔 \`${ch.jid}\``);
          if (sessSummary) lines.push(`📱 ${sessSummary}`);
          lines.push('');
        }
        lines.push(`💡 *List B me save karne ke liye:*`);
        lines.push(`• *${config.prefix}cbadd 1 3 5* (ya *1-5*)`);
        lines.push(`• *${config.prefix}cbadd tech* (name keyword se sab save)`);
        lines.push(`• *${config.prefix}cbadd https://whatsapp.com/channel/CODE*`);
        lines.push(`• Phir post bhejne ke liye: *${config.prefix}cforward -b -s*`);

        for (const chunk of chunkLines(lines)) await reply(chunk);
        await react('✅');
        return;
      }

      // ---- 0b. List B Management (.cblist, .cbadd, .cbdel, .cbclear, .cforward -b add|del|list|clear) ----
      const isManageListB = !listBSessions && (hasBFlag || ['cblist', 'cbadd', 'cbdel', 'cbclear'].includes(low[0]));
      if (isManageListB) {
        if (!isMaster && !hub.isAllSessionsUser(extra)) {
          return reply('⛔ *Restricted*\nList B manage sirf Master Owner kar sakta hai.');
        }
        const cleanedBArgs = rest.filter((a) => !['-l'].includes(a.toLowerCase()));
        const actionWord = (cleanedBArgs[0] || '').toLowerCase();
        const op = ['add', 'del', 'rm', 'remove', 'clear', 'list'].includes(actionWord) ? actionWord : 'list';
        const opArgs = ['add', 'del', 'rm', 'remove', 'clear', 'list'].includes(actionWord) ? cleanedBArgs.slice(1) : cleanedBArgs;

        if (op === 'clear') {
          hub.clearListB();
          await react('🗑️');
          return reply(`🗑️ *List B Clear Ho Gayi!* Ab koi saved channel nahi hai.\nAdd karne ke liye \`${config.prefix}cfscan\` aur \`${config.prefix}cbadd ...\` use karein.`);
        }

        if (op === 'add') {
          if (!opArgs.length) {
            return reply(
              `📌 *List B Add Usage:*\n` +
              `• *${config.prefix}cbadd 1 3 5* (or *1-5* scan list numbers)\n` +
              `• *${config.prefix}cbadd tech* (keyword matching channel names)\n` +
              `• *${config.prefix}cbadd https://whatsapp.com/channel/CODE*\n` +
              `• *${config.prefix}cbadd 120363...@newsletter*\n\n` +
              `_Pehle *${config.prefix}cfscan* se sare sessions ke channels + links nikal lein._`
            );
          }
          await react('⏳');
          let catalog = hub.readScanCatalog();
          const hasIndexOrKeyword = opArgs.some((t) => /^\d{1,4}(-\d{1,4})?(,\d{1,4})*$/.test(t) || (!/@newsletter$/i.test(t) && !/whatsapp\.com\/channel\//i.test(t) && !/^0029/i.test(t) && !/^\d{8,}$/.test(t)));
          if (hasIndexOrKeyword && catalog.length === 0) {
            await reply('🔍 Scan list empty hai — pehle sare paired sessions scan ho rahe hain...');
            const scan = await hub.collectUnifiedAdminChannels(sock, { force: true, includeRemote: true });
            catalog = scan.channels;
          }

          const toAdd = [];
          for (const rawTok of opArgs) {
            const nums = parseIndexSelections(rawTok);
            if (nums.length > 0 && !/^\d{8,}$/.test(rawTok)) {
              for (const n of nums) {
                const hit = catalog.find((c) => c.index === n);
                if (hit) {
                  const p = hit.sessions?.[0] || {};
                  toAdd.push({
                    jid: hit.jid,
                    name: hit.name,
                    link: hit.link,
                    role: p.role || 'ADMIN',
                    account: p.account || null,
                    nodeId: p.nodeId || 'local',
                    nodeUrl: p.nodeUrl || '',
                    followers: hit.followers ?? null
                  });
                }
              }
              continue;
            }

            if (/@newsletter$/i.test(rawTok) || /^\d{8,}$/.test(rawTok) || /whatsapp\.com\/channel\//i.test(rawTok) || /^0029[a-zA-Z0-9_-]{10,}$/i.test(rawTok)) {
              let resolvedJid = /@newsletter$/i.test(rawTok) ? rawTok.toLowerCase() : (/^\d{8,}$/.test(rawTok) ? `${rawTok}@newsletter` : null);
              let resolvedName = null;
              let resolvedLink = /whatsapp\.com\/channel\//i.test(rawTok) ? rawTok : null;

              if (!resolvedJid) {
                try {
                  const { resolveChannel } = require('../utils/channelResolver');
                  const r = await resolveChannel(sock, rawTok, msg);
                  if (r?.ok && r.jid) {
                    resolvedJid = r.jid.toLowerCase();
                    resolvedName = r.name || null;
                  }
                } catch (_) {}
                if (!resolvedJid) {
                  const code = String(rawTok).replace(/https?:\/\/(?:www\.)?whatsapp\.com\/channel\//i, '').split('/')[0].split('?')[0].trim();
                  const src = await hub.resolveInvite(sock, code).catch(() => null);
                  if (src?.rec?.jid) {
                    resolvedJid = src.rec.jid.toLowerCase();
                    resolvedName = src.rec.name || null;
                    resolvedLink = `https://whatsapp.com/channel/${code}`;
                  }
                }
              }

              if (resolvedJid) {
                const catHit = catalog.find((c) => c.jid === resolvedJid);
                const p = catHit?.sessions?.[0] || {};
                const rec = hub.getChannel(resolvedJid);
                toAdd.push({
                  jid: resolvedJid,
                  name: resolvedName || catHit?.name || rec?.name || resolvedJid,
                  link: resolvedLink || catHit?.link || hub.channelLink(rec) || null,
                  role: p.role || 'ADMIN',
                  account: p.account || null,
                  nodeId: p.nodeId || 'local',
                  nodeUrl: p.nodeUrl || '',
                  followers: catHit?.followers ?? rec?.subscribers ?? null
                });
              }
              continue;
            }

            // Keyword match against scan catalog (e.g. "tech")
            const kw = rawTok.toLowerCase();
            for (const c of catalog) {
              if (String(c.name || '').toLowerCase().includes(kw)) {
                const p = c.sessions?.[0] || {};
                toAdd.push({
                  jid: c.jid,
                  name: c.name,
                  link: c.link,
                  role: p.role || 'ADMIN',
                  account: p.account || null,
                  nodeId: p.nodeId || 'local',
                  nodeUrl: p.nodeUrl || '',
                  followers: c.followers ?? null
                });
              }
            }
          }

          if (!toAdd.length) {
            await react('❌');
            return reply(`❌ Diye gaye input se koi channel match/resolve nahi hua.\nPehle *${config.prefix}cfscan* chala kar numbers ya link copy karein.`);
          }

          const saved = await hub.addToListB(toAdd);
          await react('✅');
          const lines = [
            `✅ *List B Updated!* (+${saved.added} new, ${saved.updated} updated • Total Saved: *${saved.total}*)`,
            ''
          ];
          toAdd.slice(0, 15).forEach((ch, idx) => {
            lines.push(`${idx + 1}. *${ch.name}*${ch.account ? ` (📱 +${ch.account})` : ''}`);
            if (ch.link) lines.push(`   🔗 ${ch.link}`);
          });
          if (toAdd.length > 15) lines.push(`…and ${toAdd.length - 15} more`);
          lines.push('', `🚀 Ab post forward karne ke liye reply karke likhein: *${config.prefix}cforward -b -s*`);
          return reply(lines.join('\n'));
        }

        if (op === 'del' || op === 'rm' || op === 'remove') {
          if (!opArgs.length) {
            return reply(`Usage: *${config.prefix}cbdel <listB_number | JID | link | keyword>*`);
          }
          const cur = await hub.readListB();
          const rmJids = [];
          for (const rawTok of opArgs) {
            const nums = parseIndexSelections(rawTok);
            if (nums.length > 0 && !/^\d{8,}$/.test(rawTok)) {
              for (const n of nums) if (cur.channels[n - 1]) rmJids.push(cur.channels[n - 1].jid);
              continue;
            }
            const lowTok = rawTok.toLowerCase();
            for (const c of cur.channels) {
              if (
                c.jid.toLowerCase() === lowTok ||
                (c.link && c.link.toLowerCase().includes(lowTok)) ||
                String(c.name || '').toLowerCase().includes(lowTok)
              ) {
                rmJids.push(c.jid);
              }
            }
          }
          const resRm = await hub.removeFromListB(rmJids);
          await react(resRm.removed ? '🗑️' : 'ℹ️');
          return reply(`🗑️ Removed *${resRm.removed}* channel(s) from List B. Remaining: *${resRm.total}*`);
        }

        // Default: show saved List B channels
        const cur = await hub.readListB();
        if (!cur.channels.length) {
          return reply(
            `📭 *List B Abhi Khali Hai*\n\n` +
            `1️⃣ Sab sessions ke channels + links dekhne ke liye:\n👉 *${config.prefix}cfscan*\n` +
            `2️⃣ Pasand ke channels save karne ke liye (e.g. tech):\n👉 *${config.prefix}cbadd 1 3 5* ya *${config.prefix}cbadd tech* ya *${config.prefix}cbadd <link>*\n` +
            `3️⃣ Sirf saved List B channels par post bhejne ke liye:\n👉 *${config.prefix}cforward -b -s*`
          );
        }
        const lines = [`*📋 SAVED LIST B CHANNELS (${cur.channels.length})*`, ''];
        cur.channels.forEach((c, idx) => {
          const badge = c.account ? ` — ${c.role === 'OWNER' ? '👑' : '🛡️'} +${c.account} (${c.nodeId || 'local'})` : '';
          lines.push(`*${idx + 1}. ${c.name || c.jid}*${badge}`);
          if (c.link) lines.push(`   🔗 ${c.link}`);
          lines.push(`   🆔 \`${c.jid}\``);
        });
        lines.push('', `🚀 Forward cmd: *${config.prefix}cforward -b -s* (post par reply ya text ke sath)`);
        for (const chunk of chunkLines(lines)) await reply(chunk);
        return;
      }

      // ---- job control ----
      if (low[0] === 'stop' || low[0] === 'status') {
        if (!isMaster && !hub.isAllSessionsUser(extra)) {
          return reply('⛔ *Restricted*\nAll-sessions forward job sirf Master Owner manage kar sakta hai.');
        }
        if (low[0] === 'stop') {
          if (!job) return reply('ℹ️ No all-sessions forward is running.');
          job.stop = true;
          return reply('🛑 Stopping after the post that is being sent right now...');
        }
        if (!job) return reply('ℹ️ No all-sessions forward is running.');
        const left = Math.max(0, job.total - job.done);
        return reply(`📊 *All-sessions forward*\nProgress: ${job.done}/${job.total}  (✅ ${job.sent} • ❌ ${job.failed} • ⏭️ ${job.skipped})\nRunning for ${fmtMin(Date.now() - job.startedAt)} • about ${fmtMin(left * 6500)} left\nStop with ${config.prefix}cforward stop`);
      }

      // ---- all-sessions / list-b-sessions mode: restricted strictly to the main Master Owner number ----
      if (allSessions || listBSessions) {
        if (!isMaster && !hub.isAllSessionsUser(extra)) {
          return reply(`⛔ *Restricted*\nThe ${listBSessions ? 'List B (-b -s)' : 'all-sessions (-a -s)'} mode can only be used by the main owner number.\nNormal .cforward (this session's own channels) still works for you.`);
        }
        if (job) return reply(`⏳ A multi-session forward job is already running (${job.done}/${job.total}). Wait for it, or send ${config.prefix}cforward stop`);
      }

      // ---- Extract Quoted Message / Direct Media Context ----
      let ctx = null;
      let quoted = null;

      const content = extra.utils?.getMessageContent ? extra.utils.getMessageContent(msg) : msg.message;
      const unwrapped = hub.unwrap(content) || content;

      const candidateContainers = [
        content?.extendedTextMessage,
        content?.imageMessage,
        content?.videoMessage,
        content?.documentMessage,
        content?.audioMessage,
        content?.stickerMessage,
        content?.conversation,
        unwrapped?.extendedTextMessage,
        unwrapped?.imageMessage,
        unwrapped?.videoMessage,
        unwrapped?.documentMessage,
        unwrapped?.audioMessage,
        unwrapped?.stickerMessage,
        msg?.message?.extendedTextMessage,
        msg?.message?.imageMessage,
        msg?.message?.videoMessage,
        msg?.message?.documentMessage,
        msg?.message?.ephemeralMessage?.message?.extendedTextMessage,
        msg?.message?.ephemeralMessage?.message?.imageMessage,
        msg?.message?.ephemeralMessage?.message?.videoMessage,
        msg?.message?.viewOnceMessage?.message?.imageMessage,
        msg?.message?.viewOnceMessageV2?.message?.imageMessage,
        msg?.message?.viewOnceMessage?.message?.videoMessage,
        msg?.message?.viewOnceMessageV2?.message?.videoMessage,
        msg?.message?.documentWithCaptionMessage?.message?.documentMessage
      ].filter(Boolean);

      for (const c of candidateContainers) {
        if (c?.contextInfo?.quotedMessage) {
          ctx = c.contextInfo;
          quoted = c.contextInfo.quotedMessage;
          break;
        }
      }

      // Direct media fallback if user attached media with command
      if (!quoted) {
        const directType = Object.keys(unwrapped || {}).find(k => ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].includes(k));
        if (directType) {
          quoted = unwrapped;
          ctx = { stanzaId: msg?.key?.id, participant: msg?.key?.participant || extra?.sender };
        }
      }

      // ---- Parse Destination Tokens & Text Arguments ----
      const targetTokens = [];
      const textTokens = [];

      for (const token of rest) {
        const t = token.trim();
        if (!t) continue;
        if (/whatsapp\.com\/channel\//i.test(t)) {
          targetTokens.push(t);
        } else if (/@newsletter$/i.test(t)) {
          targetTokens.push(t.toLowerCase());
        } else if (/^\d{8,}$/.test(t)) {
          targetTokens.push(`${t}@newsletter`);
        } else if (/^0029[a-zA-Z0-9_-]{10,}$/i.test(t)) {
          targetTokens.push(t);
        } else {
          textTokens.push(t);
        }
      }

      // Check if user provided a single post link without quoting: whatsapp.com/channel/CODE/POST_ID
      const sourcePostLink = !quoted ? targetTokens.find(a => /whatsapp\.com\/channel\/[^\/]+\/\d+/i.test(a)) : null;

      let post = null, sourceJid = null, sourceLabel = '', fwdInfo = null;

      // -------- Mode B: Source Post Link (only if !quoted and link has numeric post ID) --------
      if (sourcePostLink) {
        // Remove source link from targetTokens so it doesn't get treated as destination
        const idx = targetTokens.indexOf(sourcePostLink);
        if (idx !== -1) targetTokens.splice(idx, 1);

        const parsed = hub.parseChannelLink(sourcePostLink);
        if (!parsed) return reply('❌ That is not a valid channel post link.');
        if (!parsed.postId || !/^\d+$/.test(parsed.postId)) {
          return reply('❌ The link has no numeric post id. Use: https://whatsapp.com/channel/CODE/POST_ID');
        }

        await react('⏳');
        let src = null;
        try {
          src = await hub.resolveInvite(sock, parsed.code);
        } catch (e) {
          // Fallback to channelResolver
          try {
            const { resolveChannel } = require('../utils/channelResolver');
            const res = await resolveChannel(sock, sourcePostLink);
            if (res && res.ok && res.jid) {
              src = { rec: hub.ensureChannel(res.jid, 'discovered'), meta: { jid: res.jid, name: res.name } };
              src.rec.name = res.name || src.rec.name;
            }
          } catch (_) {}
        }

        if (!src || !src.rec?.jid) {
          await react('❌');
          return reply(`❌ Source channel resolve nahi ho saka (${parsed.code}). Please check channel link.`);
        }
        sourceJid = src.rec.jid;

        let got;
        try { got = await hub.getPostById(sock, sourceJid, parsed.postId); }
        catch (e) {
          await react('❌');
          return reply(`❌ Channel post #${parsed.postId} retrieve nahi ho saki (${e.message}).\n\n💡 Tip: Post ko chat mein bhej kar us par reply karke '${config.prefix}cforward' bhejein.`);
        }

        if (got.source === 'cache') {
          post = { type: got.post.type, text: got.post.text, caption: got.post.caption, mime: got.post.mime, fileName: got.post.fileName, ptt: got.post.ptt, gif: got.post.gif, size: got.post.size };
          if (got.post.media?.path && fs.existsSync(got.post.media.path)) tmpFile = { keep: true, path: got.post.media.path };
          else if (['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].includes(post.type)) {
            await react('❌'); return reply('❌ That post is cached but its media file is no longer stored.');
          }
        } else {
          const d = hub.describeContent(got.post.message);
          if (!d || d.unsupported) { await react('❌'); return reply('❌ That post type cannot be forwarded.'); }
          post = d;
          if (['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].includes(d.type)) {
            let saved = await hub.saveMedia(sock, { remoteJid: sourceJid, id: parsed.postId }, got.post.message, `fw${parsed.postId}`);
            if (!saved?.path) {
              try {
                const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
                const unwrapQuoted = hub.unwrap(got.post.message);
                const rawMedia = unwrapQuoted?.[d.type];
                if (rawMedia) {
                  const downloadType = d.type === 'stickerMessage' ? 'sticker' : d.type.replace('Message', '');
                  const stream = await downloadContentFromMessage(rawMedia, downloadType);
                  let buffer = Buffer.from([]);
                  for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                  if (buffer && buffer.length) {
                    const ext = d.type === 'stickerMessage' ? 'webp' : d.type === 'imageMessage' ? 'jpg' : d.type === 'videoMessage' ? 'mp4' : d.type === 'audioMessage' ? (d.mime?.includes('ogg') ? 'ogg' : 'mp3') : (d.fileName?.split('.').pop() || 'bin');
                    const fallbackFile = path.join(hub.MEDIA_DIR || os.tmpdir(), `${Date.now()}_cfw.${ext}`);
                    fs.writeFileSync(fallbackFile, buffer);
                    saved = { path: fallbackFile };
                  }
                }
              } catch (errDl) {
                console.error('[cforward download fallback error]:', errDl.message);
              }
            }
            if (!saved?.path) { await react('❌'); return reply('❌ Could not download the media of that post.'); }
            tmpFile = { keep: false, path: saved.path };
          }
        }
        sourceLabel = `${src.rec.name || sourceJid} / post ${parsed.postId}`;
        fwdInfo = { jid: sourceJid, serverId: parsed.postId, name: src.rec.name || undefined };
      } else if (quoted) {
        // -------- Mode A: Replied Message / Quoted Post / Attached Media --------
        const q = hub.unwrap(quoted);
        const d = hub.describeContent(quoted);
        if (!d || d.unsupported) return reply('❌ That message type cannot be posted to a channel (supported: text, image, video, audio, document, sticker).');
        post = d;

        // Custom caption / text override if user typed text
        const customText = textTokens.join(' ').trim();
        if (customText) {
          if (post.type === 'conversation' || post.type === 'extendedTextMessage') {
            post.text = customText;
          } else {
            post.caption = customText;
          }
        }

        const qInner = q?.[d.type];
        sourceJid = qInner?.contextInfo?.forwardedNewsletterMessageInfo?.newsletterJid || (String(ctx?.remoteJid || '').endsWith('@newsletter') ? ctx.remoteJid : null);
        await react('⏳');

        if (['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'].includes(d.type)) {
          let saved = await hub.saveMedia(sock, { remoteJid: extra.from, id: ctx?.stanzaId || msg?.key?.id, participant: ctx?.participant || extra?.sender }, quoted, `fw${Date.now()}`);
          if (!saved?.path) {
            try {
              const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
              const unwrapQuoted = hub.unwrap(quoted);
              const rawMedia = unwrapQuoted?.[d.type];
              if (rawMedia) {
                const downloadType = d.type === 'stickerMessage' ? 'sticker' : d.type.replace('Message', '');
                const stream = await downloadContentFromMessage(rawMedia, downloadType);
                let buffer = Buffer.from([]);
                for await (const chunk of stream) buffer = Buffer.concat([buffer, chunk]);
                if (buffer && buffer.length) {
                  const ext = d.type === 'stickerMessage' ? 'webp' : d.type === 'imageMessage' ? 'jpg' : d.type === 'videoMessage' ? 'mp4' : d.type === 'audioMessage' ? (d.mime?.includes('ogg') ? 'ogg' : 'mp3') : (d.fileName?.split('.').pop() || 'bin');
                  const fallbackFile = path.join(hub.MEDIA_DIR || os.tmpdir(), `${Date.now()}_cfw.${ext}`);
                  fs.writeFileSync(fallbackFile, buffer);
                  saved = { path: fallbackFile };
                }
              }
            } catch (errDl) {
              console.error('[cforward download fallback error]:', errDl.message);
            }
          }
          if (!saved?.path) { await react('❌'); return reply('❌ Could not download the media of the replied post.'); }
          tmpFile = { keep: false, path: saved.path };
        }
        sourceLabel = sourceJid ? `${hub.getChannel(sourceJid)?.name || sourceJid} (replied post)` : 'replied message';
        const fni = qInner?.contextInfo?.forwardedNewsletterMessageInfo;
        if (sourceJid) fwdInfo = { jid: sourceJid, serverId: fni?.serverMessageId || undefined, name: fni?.newsletterName || hub.getChannel(sourceJid)?.name || undefined };
      } else if (textTokens.length > 0 && (targetTokens.length > 0 || listBSessions || allSessions)) {
        // -------- Mode C: Direct Text Announcement to target channel / List B / All Sessions --------
        post = { type: 'extendedTextMessage', text: textTokens.join(' ').trim() };
        sourceLabel = 'direct announcement';
      }

      if (!post) {
        return reply(`📢 *How to use ${config.prefix}cforward*\n\n` +
          `1️⃣ *Forward to Paired Bot's Channels:*\n` +
          `Reply to any message/media with:\n` +
          `👉 *${config.prefix}cforward*\n\n` +
          `2️⃣ *Forward to Specific Channel (Link or ID):*\n` +
          `Reply to any message/media with:\n` +
          `👉 *${config.prefix}cforward https://whatsapp.com/channel/CODE*\n` +
          `👉 *${config.prefix}cforward 120363...@newsletter*\n\n` +
          `3️⃣ *Send Direct Text to Channel:*\n` +
          `👉 *${config.prefix}cforward <channel_link> Your text here*\n\n` +
          `4️⃣ *All Connected Sessions (-a -s):*\n` +
          `👉 *${config.prefix}cforward -a -s* (reply to post)\n\n` +
          `5️⃣ *Saved List B Channels (-b -s) [Main + Mini]:*\n` +
          `• Scan all channels + links: *${config.prefix}cfscan [tech]*\n` +
          `• Save to List B: *${config.prefix}cbadd 1 3 5* ya *${config.prefix}cbadd tech*\n` +
          `• View List B: *${config.prefix}cblist*\n` +
          `• Forward ONLY to List B: *${config.prefix}cforward -b -s*\n\n` +
          `_Flags: --force (resend duplicate) • --plain (no "Forwarded" tag) • --sync (live check)_`);
      }

      const fwd = plain ? null : (fwdInfo || (forceFwd ? {} : null));

      // -------- LIST B SAVED CHANNELS ACROSS PAIRED MAIN + MINI SESSIONS (-b -s) --------
      if (listBSessions) {
        await reply('🎯 Resolving your saved List B channels across connected Main + Mini paired sessions...');
        const plan = await hub.planListBSessions(sock, { excludeJid: sourceJid, forceLive: forceSync });
        if (plan.listBCount === 0) {
          await react('❌');
          return reply(`📭 *List B Abhi Khali Hai*\nPehle *${config.prefix}cfscan* chala kar links dekhein aur *${config.prefix}cbadd 1 3 5* (ya *${config.prefix}cbadd <link>*) se channels save karein.`);
        }
        if (!plan.dests.length) {
          await react('❌');
          return reply(`❌ List B me ${plan.listBCount} channel save hain, lekin koi connected Main/Mini session abhi un par Owner/Admin nahi mila.${plan.missing.length ? '\n' + plan.missing.slice(0, 6).map((m) => `• ${m.name}: ${m.reason}`).join('\n') : ''}`);
        }

        const uniqueUsed = new Set(
          plan.dests.map((d) => (d._isRemote ? `${d._remoteAccount || d._remoteNodeId}` : hub.accountOf(d._sock)))
        );
        job = { startedAt: Date.now(), total: plan.dests.length, done: 0, sent: 0, failed: 0, skipped: 0, stop: false };
        deferCleanup = true;
        const S = { min: Number(process.env.CFORWARD_DELAY_MIN_MS) || 4000, max: Number(process.env.CFORWARD_DELAY_MAX_MS) || 8000 };
        await reply(
          `🚀 *List B Forward Started (-b -s)*\n` +
          `Targets: ${plan.dests.length}/${plan.listBCount} saved channel(s) (${plan.localCount} Main • ${plan.remoteCount} Cluster/Mini)\n` +
          `Sessions used: ${uniqueUsed.size}\n` +
          `Style: ${fwd ? (fwd.jid ? 'forwarded from channel' : 'forwarded') : 'normal post'}\n` +
          `Estimated time: ${fmtMin(plan.dests.length * ((S.min + S.max) / 2 + 1500))}\n` +
          `Stop: ${config.prefix}cforward stop • Progress: ${config.prefix}cforward status`
        );

        const file = tmpFile?.path || null;
        console.log(`[CFORWARD] LIST-B (-b -s) type=${post.type} size=${post.size || 0} media=${file ? 'yes' : 'no'} dests=${plan.dests.length} local=${plan.localCount} remote=${plan.remoteCount}`);
        (async () => {
          try {
            let lastNote = 0;
            const res = await hub.forwardToListB(sock, post, file, plan.dests, {
              force,
              fwd,
              shouldStop: () => job.stop,
              onProgress: (r) => {
                job.done = r.sent.length + r.failed.length;
                job.sent = r.sent.length;
                job.failed = r.failed.length;
                job.skipped = r.skipped.length;
                if (job.done - lastNote >= 15) {
                  lastNote = job.done;
                  sock.sendMessage(extra.from, { text: `⏳ List B Forwarding... ${job.done}/${job.total} (✅ ${job.sent} • ❌ ${job.failed})` }).catch(() => {});
                }
              }
            });
            if (res.busy) return reply('⏳ This exact post is already being forwarded right now.');
            const bySess = new Map();
            const row = (a) => { if (!bySess.has(a)) bySess.set(a, { ok: 0, bad: 0 }); return bySess.get(a); };
            for (const r of res.sent) row(r._acct).ok++;
            for (const f of res.failed) row(f.acct).bad++;
            const kb = post.size ? ` (${post.size > 1048576 ? (post.size / 1048576).toFixed(1) + ' MB' : Math.round(post.size / 1024) + ' KB'})` : '';
            let out =
              `*📢 LIST B FORWARD (-b -s) ${res.stopped ? '— STOPPED' : 'DONE'}*\n` +
              `Source: ${sourceLabel}\nType: ${post.type.replace('Message', '')}${kb}${post.caption ? ' + caption' : ''}\n` +
              `Took: ${fmtMin(Date.now() - job.startedAt)}\n\n` +
              `✅ *Sent: ${res.sent.length}*  ❌ *Failed: ${res.failed.length}*  ⏭️ *Skipped: ${res.skipped.length}*` +
              (res.sent.length ? `\n\n*Delivered Channels:*\n` + res.sent.slice(0, 20).map((r) => `• ${r.name || r.jid} (+${r._acct})`).join('\n') : '') +
              `\n\n*By Session:*`;
            for (const [a, v] of [...bySess.entries()].slice(0, 30)) out += `\n📱 +${a}: ✅ ${v.ok}${v.bad ? `  ❌ ${v.bad}` : ''}`;
            if (res.failed.length) out += `\n\n❌ *Failures*\n` + res.failed.slice(0, 12).map((f) => `• ${name(f.rec)} (+${f.acct}) — ${f.reason}`).join('\n');
            if (plan.missing.length) out += `\n\n⚠️ *Offline / No Admin (${plan.missing.length}):*\n` + plan.missing.slice(0, 8).map((m) => `• ${m.name}`).join('\n');
            await reply(out);
          } catch (e) {
            console.error('[cforward -b -s]', e);
            try { await reply(`❌ List B forward crashed: ${e.message}`); } catch {}
          } finally {
            job = null;
            if (tmpFile && tmpFile.path && !tmpFile.keep) { try { fs.unlinkSync(tmpFile.path); } catch {} }
          }
        })();
        return;
      }

      // -------- ALL SESSIONS (background job) --------
      if (allSessions) {
        await reply('🧭 Checking which channels each connected session owns/administers...');
        const plan = await hub.planAllSessions(sock, { excludeJid: sourceJid, forceLive: forceSync });
        if (!plan.dests.length) {
          await react('❌');
          return reply(`❌ None of the ${plan.sessions.length} connected session(s) is owner/admin of a channel${sourceJid ? ' (other than the source channel)' : ''}.${plan.problems.length ? '\n⚠️ ' + plan.problems.slice(0, 5).map((p) => `+${p.account}: ${p.error}`).join('\n') : ''}`);
        }
        const used = new Set(plan.dests.map((d) => hub.accountOf(d._sock)));
        job = { startedAt: Date.now(), total: plan.dests.length, done: 0, sent: 0, failed: 0, skipped: 0, stop: false };
        deferCleanup = true;
        const S = { min: Number(process.env.CFORWARD_DELAY_MIN_MS) || 4000, max: Number(process.env.CFORWARD_DELAY_MAX_MS) || 8000 };
        await reply(`🚀 *All-sessions forward started*\nChannels: ${plan.dests.length} (via ${used.size} of ${plan.sessions.length} session(s))${plan.shared ? `\nShared channels: ${plan.shared} → posted once each` : ''}\nStyle: ${fwd ? (fwd.jid ? 'forwarded from channel' : 'forwarded') : 'normal post'}\nPause: random ${S.min / 1000}-${S.max / 1000} s between posts\nEstimated time: ${fmtMin(plan.dests.length * ((S.min + S.max) / 2 + 1500))}\nStop: ${config.prefix}cforward stop • Progress: ${config.prefix}cforward status`);
        const file = tmpFile?.path || null;
        console.log(`[CFORWARD] ALL-SESSIONS type=${post.type} size=${post.size || 0} media=${file ? 'yes' : 'no'} channels=${plan.dests.length} sessions=${used.size}`);
        (async () => {
          try {
            let lastNote = 0;
            const res = await hub.forwardToChannels(sock, post, file, plan.dests, {
              force, fwd, confirm: false,
              shouldStop: () => job.stop,
              onProgress: (r) => {
                job.done = r.sent.length + r.failed.length; job.sent = r.sent.length; job.failed = r.failed.length; job.skipped = r.skipped.length;
                if (job.done - lastNote >= 20) { lastNote = job.done; sock.sendMessage(extra.from, { text: `⏳ Forwarding... ${job.done}/${job.total} (✅ ${job.sent} • ❌ ${job.failed})` }).catch(() => {}); }
              }
            });
            if (res.busy) return reply('⏳ This exact post is already being forwarded right now.');
            const bySess = new Map();
            const row = (a) => { if (!bySess.has(a)) bySess.set(a, { ok: 0, bad: 0 }); return bySess.get(a); };
            for (const r of res.sent) row(r._acct).ok++;
            for (const f of res.failed) row(f.acct).bad++;
            const kb = post.size ? ` (${post.size > 1048576 ? (post.size / 1048576).toFixed(1) + ' MB' : Math.round(post.size / 1024) + ' KB'})` : '';
            let out = `*📢 ALL-SESSIONS FORWARD ${res.stopped ? '— STOPPED' : 'DONE'}*\nSource: ${sourceLabel}\nType: ${post.type.replace('Message', '')}${kb}${post.caption ? ' + caption' : ''}\nStyle: ${fwd ? (fwd.jid ? 'forwarded from channel' : 'forwarded') : 'normal post'}\nTook: ${fmtMin(Date.now() - job.startedAt)}\n\n✅ *Sent: ${res.sent.length}*  ❌ *Failed: ${res.failed.length}*  ⏭️ *Skipped: ${res.skipped.length}*${res.stopped ? `  🛑 *Not reached: ${plan.dests.length - res.sent.length - res.failed.length - res.skipped.length}*` : ''}\n\n*By session*`;
            for (const [a, v] of [...bySess.entries()].slice(0, 40)) out += `\n📱 +${a}: ✅ ${v.ok}${v.bad ? `  ❌ ${v.bad}` : ''}`;
            if (res.failed.length) out += `\n\n❌ *Failures*\n` + res.failed.slice(0, 15).map((f) => `• ${name(f.rec)} (+${f.acct}) — ${f.reason}`).join('\n') + (res.failed.length > 15 ? `\n…and ${res.failed.length - 15} more` : '');
            if (res.skipped.length) out += `\n\n⏭️ Skipped (already sent earlier): ${res.skipped.length} — use --force to resend`;
            if (plan.problems.length) out += `\n\n⚠️ Sessions not used:\n` + plan.problems.slice(0, 8).map((p) => `• +${p.account}: ${p.error}`).join('\n');
            await reply(out);
          } catch (e) {
            console.error('[cforward all-sessions]', e);
            try { await reply(`❌ All-sessions forward crashed: ${e.message}`); } catch { /* ignore */ }
          } finally {
            job = null;
            if (tmpFile && tmpFile.path && !tmpFile.keep) { try { fs.unlinkSync(tmpFile.path); } catch { /* ignore */ } }
          }
        })();
        return;
      }

      // -------- RESOLVE DESTINATIONS --------
      let dests = [], rejected = [], listInfo = null;

      if (targetTokens.length > 0) {
        // Resolve explicit target links, invite codes, and JIDs
        const resolvedTargets = [];
        for (const rawToken of targetTokens) {
          const subTokens = rawToken.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
          for (const token of subTokens) {
            if (/@newsletter$/i.test(token)) {
              resolvedTargets.push({ jid: token.toLowerCase(), name: 'WhatsApp Channel' });
              continue;
            }
            if (/^\d{8,}$/.test(token)) {
              resolvedTargets.push({ jid: `${token}@newsletter`, name: 'WhatsApp Channel' });
              continue;
            }
            // Resolve Channel Link / Invite Code
            try {
              const { resolveChannel } = require('../utils/channelResolver');
              const res = await resolveChannel(sock, token, msg);
              if (res && res.ok && res.jid) {
                resolvedTargets.push({ jid: res.jid.toLowerCase(), name: res.name || 'WhatsApp Channel' });
                continue;
              }
            } catch (_) {}

            // Direct Invite Code fallback
            const code = String(token).replace(/https?:\/\/(?:www\.)?whatsapp\.com\/channel\//i, '').split('/')[0].split('?')[0].trim();
            if (code) {
              try {
                const src = await hub.resolveInvite(sock, code);
                if (src?.rec?.jid) {
                  resolvedTargets.push({ jid: src.rec.jid.toLowerCase(), name: src.rec.name || 'WhatsApp Channel' });
                }
              } catch (_) {}
            }
          }
        }

        const seenJids = new Set();
        for (const item of resolvedTargets) {
          if (seenJids.has(item.jid)) continue;
          seenJids.add(item.jid);
          const rec = await hub.targetRecord(sock, item.jid);
          if (item.name && (!rec.name || rec.name === item.jid)) rec.name = item.name;
          dests.push(rec);
        }

        if (!dests.length) {
          await react('❌');
          return reply('❌ Target channel link ya ID resolve nahi ho saki. Please check link/JID format.');
        }

        await reply(`🎯 Forwarding to ${dests.length} target channel(s)${force ? ' (--force)' : ''}...`);
      } else {
        // Mode 1: No targets given -> Forward to ALL channels owned/admin by THIS paired session
        const r = await hub.eligibleDestinations(sock, { excludeJid: sourceJid, forceLive: forceSync });
        listInfo = r;
        dests = r.eligible;
        rejected = r.rejected;

        if (!dests.length) {
          await react('❌');
          const acct = hub.accountOf(sock);
          const reasonNote = listInfo?.liveError ? `\n⚠️ *Live Scan Note:* ${listInfo.liveError}` : '';
          return reply(`❌ *Koi Channel Nahi Mila*\n\nPaired bot account (+${acct}) par koi verified Admin/Owner channel detect nahi hua.${reasonNote}\n\n💡 *Aap direct Channel Link ya ID de kar foran forward kar sakte hain:*\nReply to any post or media:\n👉 *${config.prefix}cforward https://whatsapp.com/channel/CODE*\n👉 *${config.prefix}cforward 120363...@newsletter*\n\n_Note: Agar aap is account par channel admin hain, toh pehle \`${config.prefix}channels add <link>\` ya \`${config.prefix}cforward --sync\` chalayein._`);
        }

        const ago = listInfo?.syncedAt ? Math.max(0, Math.round((Date.now() - listInfo.syncedAt) / 60000)) : null;
        const src2 = !listInfo?.source ? 'verified with WhatsApp' : listInfo.source === 'live' ? 'live WhatsApp scan' : listInfo.source === 'saved' ? `saved list (${ago}m ago)` : `database fallback (${ago}m ago)`;
        await reply(`📢 Aap *${dests.length}* WhatsApp channel(s) mein Admin/Owner hain (+${listInfo?.account || hub.accountOf(sock)} · ${src2}) — sab par post ho rahi hai${force ? ' (--force)' : ''}...`);
      }

      console.log(`[CFORWARD] session=${hub.accountOf(sock)} type=${post.type} size=${post.size || 0} media=${tmpFile?.path ? 'yes' : 'no'} dests=${dests.length} fwd=${fwd ? (fwd.jid ? 'channel' : 'generic') : 'no'}`);
      // For explicit target channel link/JID by Master/Owner: attach alternate connected admin sessions as fallback if current session isn't admin (403/479)
      if (targetTokens.length > 0 && (extra.isOwner || extra.isMasterOwner || hub.isAllSessionsUser(extra))) {
        try {
          const allSocks = (globalThis.ProBoySessionManager?.getActiveSocks?.() || []).filter((s) => s && s !== sock && hub.isOpen(s));
          const adminDoc = hub.readAdminFile();
          for (const d of dests) {
            const altSocks = [];
            const rec = hub.getChannel(d.jid);
            for (const candSock of allSocks) {
              const candAcct = hub.accountOf(candSock);
              const isRegAdmin = rec && hub.isAdminFor(rec, candSock);
              const isSavedAdmin = Boolean(adminDoc?.accounts?.[candAcct]?.channels?.some((c) => String(c?.jid || '').toLowerCase() === String(d.jid).toLowerCase()));
              if (isRegAdmin || isSavedAdmin) altSocks.unshift(candSock);
              else altSocks.push(candSock);
            }
            if (altSocks.length > 0) d._altSocks = altSocks.slice(0, 6);
          }
        } catch (_) {}
      }
      const res = await hub.forwardToChannels(sock, post, tmpFile?.path || null, dests, { force, fwd });
      if (res.busy) { await react('⏳'); return reply('⏳ This exact post is already being forwarded right now. Not sending it twice.'); }

      const list = (arr, f) => arr.slice(0, MAX_SHOWN).map(f).join('\n') + (arr.length > MAX_SHOWN ? `\n…and ${arr.length - MAX_SHOWN} more` : '');
      const kb = post.size ? ` (${post.size > 1048576 ? (post.size / 1048576).toFixed(1) + ' MB' : Math.round(post.size / 1024) + ' KB'})` : '';
      let out = `*📢 CFORWARD SUMMARY*\n📱 Session: +${hub.accountOf(sock)}\nSource: ${sourceLabel}\nType: ${post.type.replace('Message', '')}${kb}${post.caption ? ' + caption' : ''}\nStyle: ${fwd ? (fwd.jid ? 'forwarded from channel' : 'forwarded') : 'normal post'}\n\n✅ *Sent: ${res.sent.length}*`;
      if (res.sent.length) out += `\n${list(res.sent, (r) => `${r._delivery === 'confirmed' ? '✅' : r._delivery === 'not-seen' ? '⚠️' : '📤'} ${name(r)}${r._delivery === 'confirmed' ? (r._serverId ? ` — accepted by WhatsApp (post #${r._serverId})` : ' — confirmed in channel') : r._delivery === 'not-seen' ? ' — sent, but not seen in feed (check channel admin)' : ' — handed over'}${r._note && r._note !== 'forwarded label' ? `\n   ↳ ${r._note}` : ''}`)}`;
      if (res.skipped.length) out += `\n\n⏭️ *Skipped (duplicate): ${res.skipped.length}*\n${list(res.skipped, (s) => `• ${name(s.rec)}`)}\n_Use ${config.prefix}cforward --force to resend._`;
      if (res.failed.length) out += `\n\n❌ *Failed: ${res.failed.length}*\n${list(res.failed, (f) => `• ${name(f.rec)} — ${f.reason}`)}`;
      if (rejected.length) out += `\n\n⚠️ *Not usable (${rejected.length}):*\n${list(rejected, (r) => `• ${name(r.rec)} — ${r.reason}`)}`;
      await reply(out);
      await react(res.failed.length && !res.sent.length ? '❌' : '✅');
    } catch (e) {
      console.error('[cforward]', e);
      const errStr = String(e?.message || e);
      if (errStr.toLowerCase().includes('rate-overlimit')) {
        await reply(`⚠️ *WhatsApp Rate Limit*: WhatsApp ke server par recent queries zyada hone ki wajah se rate-limit aayi hai. Kuch second intezar karein ya direct channel link de kar bhejein: \`${config.prefix}cforward <channel_link>\``);
      } else {
        await reply(`❌ ${errStr}`);
      }
      await react('❌');
    } finally {
      if (!deferCleanup && tmpFile && tmpFile.path && !tmpFile.keep) { try { fs.unlinkSync(tmpFile.path); } catch { /* ignore */ } }
    }
  },

  cforwardCommand: async function (sock, from, msg, args, isOwner, isAdmin, botData, saveBotData, isSessionOwner = false) {
    let resolvedOwner = isOwner;
    let isMasterOwner = false;
    try {
      const ownerManager = require('../utils/ownerManager');
      if (ownerManager.checkIsMasterOwner({
        sock,
        msg,
        from,
        isGroup: Boolean(from && String(from).endsWith('@g.us')),
        isMe: Boolean(msg?.key?.fromMe)
      })) {
        resolvedOwner = true;
        isMasterOwner = true;
      }
    } catch {}

    const extra = {
      sock,
      msg,
      from,
      sender: msg?.key?.participant || msg?.participant || from,
      isGroup: from.endsWith('@g.us'),
      isOwner: resolvedOwner,
      isMasterOwner,
      isAdmin,
      isSessionOwner,
      isSudo: resolvedOwner || isSessionOwner,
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
  }
};
