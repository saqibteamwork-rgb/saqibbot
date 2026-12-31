/**
 * ProBoy-MD :: Channel Hub
 * ============================================================================
 * Shared engine for WhatsApp Channels ("newsletters") used by
 *   - commands/dev/channels.js   (.channels  - list / manage channels)
 *   - commands/dev/cforward.js   (.cforward  - post to all my channels)
 *   - commands/general/antidelete.js (channel-post deletion records)
 *   - handler.js                 (observe(): caches posts of tracked channels)
 *
 * WHAT THE LIBRARY REALLY OFFERS (@whiskeysockets/baileys 7.0.0-rc14):
 *   sock.newsletterMetadata('jid'|'invite', key)  -> name, invite code, subscribers,
 *                                                    viewer_metadata.role (OWNER/ADMIN/SUBSCRIBER/GUEST)
 *   sock.newsletterFetchMessages(jid, count, since, after) -> raw binary node
 *   sock.sendMessage('<id>@newsletter', {text|image|video|audio|document|sticker})
 *   events: messages.upsert (posts of followed channels, key.server_id),
 *           newsletter.reaction / newsletter.view / newsletter-settings.update /
 *           newsletter-participants.update
 * WHAT IT DOES NOT OFFER (so this module does not pretend to):
 *   - there is NO call that lists "all channels I admin". Channels are therefore
 *     discovered from (a) channelManager's remote ids.json, (b) channel posts the
 *     bot sees, (c) `.channels add <jid|link>`; every candidate is then VERIFIED
 *     with newsletterMetadata() and only OWNER/ADMIN ones are treated as mine.
 *   - there is NO "post deleted" event for channels. Deletions are detected by
 *     comparing the cached posts with newsletterFetchMessages() (polling), and
 *     by any revoke event that does arrive (handled in antidelete.handleDelete).
 *   - a post can only be recovered if this module cached it BEFORE deletion.
 * ============================================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const memoryGuard = require('./memoryGuard');

let _baileys = null;
const baileys = () => _baileys || (_baileys = require('@whiskeysockets/baileys'));

const DB_DIR = path.join(__dirname, '..', 'database');
try { fs.mkdirSync(DB_DIR, { recursive: true }); } catch {}
const STORE_FILE = path.join(DB_DIR, 'channels_v1.json');
const MEDIA_DIR = path.join(DB_DIR, 'channel_media');
try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); } catch {}
const MB = 1024 * 1024;

const envNum = (name, d) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : d; };
const cfg = () => ({
  pollMs: Math.max(60000, envNum('CHANNEL_POLL_MS', Number(config.channelSettings?.pollMs) || 25 * 60 * 1000)),
  fetchWindow: Math.min(100, envNum('CHANNEL_FETCH_WINDOW', Number(config.channelSettings?.fetchWindow) || 40)),
  postTtlMs: envNum('CHANNEL_POST_TTL_MS', 14 * 24 * 3600 * 1000),
  maxPostsPerChannel: envNum('CHANNEL_MAX_POSTS', 150),
  maxMediaBytes: envNum('CHANNEL_MAX_MEDIA_BYTES', 15 * MB),
  maxMediaTotal: envNum('CHANNEL_MAX_MEDIA_TOTAL_BYTES', 100 * MB),
  verifyTtlMs: envNum('CHANNEL_VERIFY_TTL_MS', 6 * 3600 * 1000),
  logDeletes: config.channelSettings?.logDeletes !== false,
  // posting pace / account safety (see forwardToChannels)
  fwdDelayMin: envNum('CFORWARD_DELAY_MIN_MS', 4000),
  fwdDelayMax: envNum('CFORWARD_DELAY_MAX_MS', 8000),
  sessionGapMin: envNum('CFORWARD_SESSION_GAP_MIN_MS', 2000),
  sessionGapMax: envNum('CFORWARD_SESSION_GAP_MAX_MS', 5000),
  dailyCap: envNum('CFORWARD_DAILY_CAP', Infinity)
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ADMIN_ROLES = new Set(['OWNER', 'ADMIN']);
const isNewsletterJid = (j) => typeof j === 'string' && j.endsWith('@newsletter');
const accountOf = (sock) => {
  const id = sock?.user?.id || sock?.userId || '';
  return String(id).split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
};
const accountIdsFor = (sock) => {
  const ids = new Set();
  const add = (v) => {
    const d = String(v || '').split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
    if (d) ids.add(d);
  };
  add(sock?.user?.id);
  add(sock?.userId);
  add(sock?.user?.lid);
  return [...ids];
};
/** Baileys rc14 wraps the websocket: `ws.isOpen` is a getter, `ws.readyState` does not exist. Support both. */
const isOpen = (sock) => {
  if (!sock) return false;
  if (!sock.user && !sock.userId) return false;
  const w = sock.ws;
  if (!w) return Boolean(sock.user);
  if (typeof w.isOpen === 'boolean') return w.isOpen;
  if (typeof w.readyState === 'number') return w.readyState === 1;
  return Boolean(sock.user);
};
const toInt = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
const txt = (v) => (v && typeof v === 'object' ? v.text : v) || null;

// ---------------------------------------------------------------------------
// Persistent state (atomic, debounced)
// ---------------------------------------------------------------------------
let state = { v: 1, channels: {}, posts: {}, deleted: {}, forwarded: {}, deleteLog: [], fwdCount: {} };
let dirty = false, saveTimer = null, loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
    if (!fs.existsSync(MEDIA_DIR)) fs.mkdirSync(MEDIA_DIR, { recursive: true });
    if (fs.existsSync(STORE_FILE)) {
      const obj = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
      if (obj && typeof obj === 'object') state = { ...state, ...obj };
    }
  } catch (e) {
    try { fs.renameSync(STORE_FILE, `${STORE_FILE}.corrupt-${Date.now()}`); } catch { /* ignore */ }
    console.error('[channelHub] store unreadable, starting fresh:', e.message);
  }
  for (const k of ['channels', 'posts', 'deleted', 'forwarded', 'fwdCount']) if (!state[k] || typeof state[k] !== 'object') state[k] = {};
  if (!Array.isArray(state.deleteLog)) state.deleteLog = [];
}
function markDirty() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 5000);
  if (saveTimer.unref) saveTimer.unref();
}
function flush() {
  if (!dirty) return;
  dirty = false;
  const tmp = `${STORE_FILE}.tmp-${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(state)); fs.renameSync(tmp, STORE_FILE); }
  catch (e) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } dirty = true; console.error('[channelHub] save failed:', e.message); }
}

// ---------------------------------------------------------------------------
// Metadata parsing / verification
// ---------------------------------------------------------------------------
/** Accepts what sock.newsletterMetadata() returns (raw GraphQL object) and normalises it. */
function parseMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw.result && typeof raw.result === 'object' ? raw.result : raw;
  if (typeof r.id !== 'string') return null;
  const thread = r.thread_metadata || {};
  const viewer = r.viewer_metadata || thread.viewer_metadata || r.viewerMetadata || {};
  const role = String(viewer.role || viewer.viewer_role || r.role || r.viewer_role || '').toUpperCase() || null;
  return {
    jid: r.id,
    name: txt(thread.name) || r.name || null,
    description: txt(thread.description) || r.description || null,
    invite: thread.invite || r.invite || null,
    subscribers: toInt(thread.subscribers_count ?? r.subscribers),
    verification: thread.verification || r.verification || null,
    creationTime: toInt(thread.creation_time ?? r.creation_time),
    muted: viewer.mute ?? r.mute_state ?? null,
    role
  };
}

function ensureChannel(jid, source = 'observed') {
  load();
  if (!isNewsletterJid(jid)) return null;
  if (!state.channels[jid]) { state.channels[jid] = { jid, name: null, invite: null, source, addedAt: Date.now(), accounts: {} }; markDirty(); }
  return state.channels[jid];
}
const getChannel = (jid) => { load(); return state.channels[jid] || null; };
function removeChannel(jid) {
  load();
  const had = !!state.channels[jid];
  delete state.channels[jid];
  dropPosts(jid);
  markDirty();
  return had;
}
function listChannels() { load(); return Object.values(state.channels); }

const roleFor = (rec, sock) => {
  for (const acct of accountIdsFor(sock)) {
    const r = rec?.accounts?.[acct]?.role;
    if (r) return r;
  }
  return null;
};
const isAdminFor = (rec, sock) => ADMIN_ROLES.has(roleFor(rec, sock));
const verifiedFresh = (rec, sock, ttl) => {
  const a = rec?.accounts?.[accountOf(sock)];
  return !!a && Date.now() - (a.verifiedAt || 0) < ttl;
};
const hasAnyAdmin = (rec) => Object.values(rec?.accounts || {}).some((a) => ADMIN_ROLES.has(a.role));

const inflightVerify = new Map();
/** Ask WhatsApp who we are in this channel. Never throws. */
async function verifyChannel(sock, jid, { force = false } = {}) {
  load();
  const rec = ensureChannel(jid, 'manual');
  if (!rec) return { ok: false, error: 'not a channel jid' };
  if (!force && verifiedFresh(rec, sock, cfg().verifyTtlMs)) return { ok: true, rec, cached: true };
  const key = `${accountOf(sock)}|${jid}`;
  if (inflightVerify.has(key)) return inflightVerify.get(key);
  const p = (async () => {
    try {
      if (typeof sock?.newsletterMetadata !== 'function') throw new Error('newsletterMetadata is not supported by this library build');
      const meta = parseMeta(await sock.newsletterMetadata('jid', jid));
      if (!meta) throw new Error('WhatsApp returned no metadata (channel not found / not accessible)');
      rec.name = meta.name || rec.name;
      rec.invite = meta.invite || rec.invite;
      rec.description = meta.description ?? rec.description;
      rec.subscribers = meta.subscribers ?? rec.subscribers;
      rec.verification = meta.verification ?? rec.verification;
      rec.creationTime = meta.creationTime ?? rec.creationTime;
      rec.accounts[accountOf(sock)] = { role: meta.role, verifiedAt: Date.now(), error: null };
      if (ADMIN_ROLES.has(meta.role)) {
        try { writeAdminFile(accountOf(sock), [rec]); } catch (_) {}
      }
      markDirty();
      return { ok: true, rec };
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 160);
      rec.accounts[accountOf(sock)] = { ...(rec.accounts[accountOf(sock)] || {}), error: msg, errorAt: Date.now() };
      markDirty();
      return { ok: false, rec, error: msg };
    } finally { inflightVerify.delete(key); }
  })();
  inflightVerify.set(key, p);
  return p;
}

const channelLink = (rec) => (rec?.invite ? `https://whatsapp.com/channel/${rec.invite}` : null);
const postLink = (rec, serverId) => (rec?.invite && serverId ? `https://whatsapp.com/channel/${rec.invite}/${serverId}` : null);

/** Accepts https://whatsapp.com/channel/<code>[/<postId>] ; returns {code, postId|null} or null */
function parseChannelLink(input) {
  const m = /whatsapp\.com\/channel\/([A-Za-z0-9_-]{8,})(?:\/([A-Za-z0-9_-]+))?/i.exec(String(input || ''));
  if (!m) return null;
  return { code: m[1], postId: m[2] || null };
}

/** Resolve an invite code to a channel (cache-first, resilient, multi-socket, never crashes on rate-limit). */
async function resolveInvite(sock, code) {
  load();
  code = String(code || '').trim();
  if (!code) throw new Error('Missing channel invite code');

  // 1. Fast Cache Check in state.channels (channels_v1.json)
  for (const rec of Object.values(state.channels || {})) {
    if (rec && rec.invite === code && rec.jid) {
      return { rec, meta: { jid: rec.jid, name: rec.name, invite: rec.invite, subscribers: rec.subscribers, role: rec.accounts?.[accountOf(sock)]?.role || null } };
    }
  }

  // 2. Check data/auto_follow.json
  try {
    const afPath = path.join(__dirname, '..', 'data', 'auto_follow.json');
    if (fs.existsSync(afPath)) {
      const af = JSON.parse(fs.readFileSync(afPath, 'utf8') || '{}');
      for (const item of Object.values(af.channels || {})) {
        if (item?.inviteCode === code && item.jid) {
          const rec = ensureChannel(item.jid, 'manual');
          rec.name = item.name || rec.name;
          rec.invite = code;
          return { rec, meta: { jid: item.jid, name: item.name, invite: code } };
        }
      }
    }
  } catch (_) {}

  // 3. Check data/channel_arc.json
  try {
    const arcPath = path.join(__dirname, '..', 'data', 'channel_arc.json');
    if (fs.existsSync(arcPath)) {
      const arc = JSON.parse(fs.readFileSync(arcPath, 'utf8') || '{}');
      for (const item of Object.values(arc.channels || {})) {
        if (item?.invite === code && item.jid) {
          const rec = ensureChannel(item.jid, 'manual');
          rec.name = item.name || rec.name;
          rec.invite = code;
          return { rec, meta: { jid: item.jid, name: item.name, invite: code } };
        }
      }
    }
  } catch (_) {}

  // 4. Try channelResolver (which checks RAM cache and public web scraper WITHOUT touching WhatsApp API)
  try {
    const { resolveChannel } = require('./channelResolver');
    const res = await resolveChannel(sock, `https://whatsapp.com/channel/${code}`);
    if (res && res.ok && res.jid) {
      const rec = ensureChannel(res.jid, 'manual');
      rec.name = res.name || rec.name;
      rec.invite = code;
      if (res.initialFollowers != null) rec.subscribers = res.initialFollowers;
      markDirty();
      return { rec, meta: { jid: res.jid, name: res.name, invite: code, subscribers: res.initialFollowers } };
    }
  } catch (_) {}

  // 5. Query WhatsApp directly with multi-session rotation
  const socksToTry = [sock];
  try {
    for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) {
      if (s && s !== sock && isOpen(s)) socksToTry.push(s);
    }
  } catch (_) {}

  let lastErr = null;
  for (const s of socksToTry.slice(0, 3)) {
    try {
      if (typeof s?.newsletterMetadata === 'function') {
        const meta = parseMeta(await s.newsletterMetadata('invite', code));
        if (meta && meta.jid) {
          const rec = ensureChannel(meta.jid, 'manual');
          rec.name = meta.name || rec.name;
          rec.invite = meta.invite || code;
          rec.subscribers = meta.subscribers ?? rec.subscribers;
          if (meta.role) rec.accounts[accountOf(s)] = { role: meta.role, verifiedAt: Date.now(), error: null };
          markDirty();
          return { rec, meta };
        }
      }
    } catch (e) {
      lastErr = e;
    }
  }

  throw lastErr || new Error('Channel not found for that link');
}

// ---------------------------------------------------------------------------
// Message normalisation (shared by observe / poll / reply / link modes)
// ---------------------------------------------------------------------------
function unwrap(m) {
  let c = m;
  for (let i = 0; i < 4 && c; i++) {
    if (c.ephemeralMessage?.message) c = c.ephemeralMessage.message;
    else if (c.viewOnceMessageV2?.message) c = c.viewOnceMessageV2.message;
    else if (c.viewOnceMessage?.message) c = c.viewOnceMessage.message;
    else if (c.documentWithCaptionMessage?.message) c = c.documentWithCaptionMessage.message;
    else break;
  }
  return c || null;
}
const MEDIA_TYPES = ['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage'];
const SKIP = new Set(['protocolMessage', 'senderKeyDistributionMessage', 'messageContextInfo']);
const sizeOf = (mc) => { const v = mc?.fileLength; const n = Number(v && typeof v.toString === 'function' ? v.toString() : v); return Number.isFinite(n) ? n : 0; };

/** -> { type, text, caption, mime, fileName, ptt, gif, size } or null if unsupported/empty */
function describeContent(message) {
  const c = unwrap(message);
  if (!c) return null;
  const type = Object.keys(c).find((k) => !SKIP.has(k) && c[k] != null);
  if (!type) return null;
  const mc = c[type];
  const out = { type, text: null, caption: null, mime: null, fileName: null, ptt: false, gif: false, size: 0 };
  if (type === 'conversation') out.text = typeof mc === 'string' ? mc : null;
  else if (type === 'extendedTextMessage') out.text = mc?.text || null;
  else if (MEDIA_TYPES.includes(type)) {
    out.caption = mc?.caption || null; out.mime = mc?.mimetype || null; out.fileName = mc?.fileName || null;
    out.ptt = !!mc?.ptt; out.gif = !!mc?.gifPlayback; out.size = sizeOf(mc);
    out.width = toInt(mc?.width); out.height = toInt(mc?.height); out.seconds = toInt(mc?.seconds);
    out.thumb = mc?.jpegThumbnail && mc.jpegThumbnail.length ? Buffer.from(mc.jpegThumbnail) : null; // transient: never persisted
  } else return { ...out, unsupported: true };
  if (!out.text && !out.caption && !MEDIA_TYPES.includes(type)) return null;
  return out;
}

const extFor = (d) => {
  if (d.fileName && d.fileName.includes('.')) return path.extname(d.fileName).slice(1).replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
  if (d.type === 'stickerMessage') return 'webp';
  if (d.type === 'imageMessage') return 'jpg';
  if (d.type === 'videoMessage') return 'mp4';
  if (d.type === 'audioMessage') return d.mime?.includes('ogg') ? 'ogg' : 'mp3';
  return 'bin';
};

let activeDownloads = 0;
/**
 * Save the media of `message` to MEDIA_DIR. Handles both
 *  - channel media (not end-to-end encrypted: url/directPath, no mediaKey) and
 *  - normal encrypted media (e.g. a channel post forwarded into a chat).
 * Returns { path, mime, fileName, ptt, gif } or null (too big / no memory / failed).
 */
async function saveMedia(sock, key, message, tag) {
  const S = cfg();
  const c = unwrap(message);
  const d = describeContent(message);
  if (!c || !d || !MEDIA_TYPES.includes(d.type)) return null;
  const mc = c[d.type];
  if (d.size && d.size > S.maxMediaBytes) return null;
  if (activeDownloads >= 1) return null; // one at a time (RAM)
  if (!memoryGuard.canAllocate(d.size || 2 * MB)) return null;
  activeDownloads++;
  const file = path.join(MEDIA_DIR, `${Date.now()}_${String(tag || 'm').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)}.${extFor(d)}`);
  try {
    load();
    const encrypted = mc.mediaKey && mc.mediaKey.length > 0;
    if (encrypted) {
      const buf = await baileys().downloadMediaMessage({ key, message: c }, 'buffer', {}, { logger: undefined, reuploadRequest: sock?.updateMediaMessage });
      if (!buf || !buf.length || buf.length > S.maxMediaBytes) return null;
      fs.writeFileSync(file, buf);
    } else {
      const url = mc.url && /^https?:/.test(mc.url) ? mc.url : (mc.directPath ? `https://mmg.whatsapp.net${mc.directPath}` : null);
      if (!url) return null;
      const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      let total = 0;
      const ws = fs.createWriteStream(file);
      try {
        for await (const chunk of res.body) {
          total += chunk.length;
          if (total > S.maxMediaBytes) throw new Error('media too large');
          if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r));
        }
      } finally { await new Promise((r) => ws.end(r)); }
      if (total === 0) throw new Error('empty download');
    }
    return { path: file, mime: d.mime, fileName: d.fileName, ptt: d.ptt, gif: d.gif };
  } catch (e) {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
    return null;
  } finally { activeDownloads--; }
}

// ---------------------------------------------------------------------------
// Post cache
// ---------------------------------------------------------------------------
function dropPosts(jid) {
  const posts = state.posts[jid];
  if (posts) for (const p of Object.values(posts)) if (p.media?.path) try { fs.unlinkSync(p.media.path); } catch { /* ignore */ }
  delete state.posts[jid];
}

/** Store (or refresh) one channel post. */
async function cachePost(sock, jid, serverId, message, ts, { withMedia = true, msgId = null } = {}) {
  load();
  serverId = String(serverId);
  const d = describeContent(message);
  if (!d || d.unsupported) return null;
  const posts = (state.posts[jid] = state.posts[jid] || {});
  if (posts[serverId]) return posts[serverId];
  const rec = { serverId, msgId, jid, ts: Number(ts) || Math.floor(Date.now() / 1000), savedAt: Date.now(), type: d.type, text: d.text, caption: d.caption, mime: d.mime, fileName: d.fileName, ptt: d.ptt, gif: d.gif, size: d.size, width: d.width, height: d.height, seconds: d.seconds, media: null, miss: 0 };
  posts[serverId] = rec;
  markDirty();
  if (withMedia && MEDIA_TYPES.includes(d.type)) {
    rec.media = await saveMedia(sock, { remoteJid: jid, id: msgId || serverId }, message, `${serverId}`);
    markDirty();
  }
  prunePosts(jid);
  return rec;
}

function prunePosts(jid) {
  const S = cfg();
  const now = Date.now();
  const posts = state.posts[jid];
  if (!posts) return;
  for (const [id, p] of Object.entries(posts)) {
    if (now - p.savedAt > S.postTtlMs) { if (p.media?.path) try { fs.unlinkSync(p.media.path); } catch { /* ignore */ } delete posts[id]; }
  }
  const ids = Object.keys(posts);
  if (ids.length > S.maxPostsPerChannel) {
    ids.sort((a, b) => posts[a].savedAt - posts[b].savedAt);
    for (const id of ids.slice(0, ids.length - S.maxPostsPerChannel)) {
      if (posts[id].media?.path) try { fs.unlinkSync(posts[id].media.path); } catch { /* ignore */ }
      delete posts[id];
    }
  }
}

function pruneAll(severity = 'soft') {
  load();
  const S = cfg();
  for (const jid of Object.keys(state.posts)) prunePosts(jid);
  const now = Date.now();
  for (const [k, ts] of Object.entries(state.deleted)) if (now - ts > 30 * 24 * 3600 * 1000) delete state.deleted[k];
  for (const [k, v] of Object.entries(state.forwarded)) if (now - (v.at || 0) > 7 * 24 * 3600 * 1000) delete state.forwarded[k];
  if (state.deleteLog.length > 50) state.deleteLog = state.deleteLog.slice(-50);
  // media dir: remove files nobody references, then enforce the total-size cap
  try {
    const referenced = new Set();
    for (const posts of Object.values(state.posts)) for (const p of Object.values(posts)) if (p.media?.path) referenced.add(path.resolve(p.media.path));
    const files = fs.readdirSync(MEDIA_DIR).map((n) => { const full = path.join(MEDIA_DIR, n); try { const st = fs.statSync(full); return st.isFile() ? { full, m: st.mtimeMs, s: st.size } : null; } catch { return null; } }).filter(Boolean);
    let total = 0;
    const keep = [];
    for (const f of files) {
      if (!referenced.has(path.resolve(f.full)) && now - f.m > 10 * 60 * 1000) { try { fs.unlinkSync(f.full); } catch { /* ignore */ } continue; }
      total += f.s; keep.push(f);
    }
    const cap = severity === 'hard' ? S.maxMediaTotal / 2 : S.maxMediaTotal;
    keep.sort((a, b) => a.m - b.m);
    for (const f of keep) {
      if (total <= cap) break;
      try { fs.unlinkSync(f.full); total -= f.s; } catch { /* ignore */ }
      for (const posts of Object.values(state.posts)) for (const p of Object.values(posts)) if (p.media && path.resolve(p.media.path) === path.resolve(f.full)) p.media = null;
    }
  } catch { /* ignore */ }
  markDirty();
}
memoryGuard.registerPrune('channelHub', (sev) => { try { pruneAll(sev); return 'ok'; } catch (e) { return String(e.message); } });

/** Called by handler.js for every @newsletter message (never throws). */
async function observe(sock, msg) {
  try {
    const jid = msg?.key?.remoteJid;
    if (!isNewsletterJid(jid) || !msg.message) return;
    const serverId = msg.key.server_id;
    if (!serverId) return;
    load();
    const rec = ensureChannel(jid, 'observed');
    if (!hasAnyAdmin(rec)) {
      // unknown channel: verify in the background, cache starts once we know we admin it
      if (!rec.accounts[accountOf(sock)] || !verifiedFresh(rec, sock, cfg().verifyTtlMs)) {
        const lastTry = rec.accounts[accountOf(sock)]?.errorAt || 0;
        if (Date.now() - lastTry > 30 * 60 * 1000) verifyChannel(sock, jid).catch(() => {});
      }
      return;
    }
    if (!isAdminFor(rec, sock)) return; // another session (not the admin account) - ignore
    registerSock(sock);
    await cachePost(sock, jid, serverId, msg.message, msg.messageTimestamp, { msgId: msg.key.id });
  } catch { /* never break message handling */ }
}

// ---------------------------------------------------------------------------
// Fetching posts (link mode + polling)
// ---------------------------------------------------------------------------
const bufOf = (c) => (typeof c === 'string' ? Buffer.from(c, 'binary') : Buffer.from(c));
function decodePlaintextMessage(rawContent) {
  const { proto } = baileys();
  try {
    const m = proto.Message.decode(bufOf(rawContent));
    if (m && Object.keys(m).length > 0) return m;
  } catch { /* retry base64 if string */ }
  if (typeof rawContent === 'string') {
    try {
      const m = proto.Message.decode(Buffer.from(rawContent, 'base64'));
      if (m && Object.keys(m).length > 0) return m;
    } catch { /* undecodable */ }
  }
  return null;
}

/** Walk a binary node tree and decode every <message> that has a server id. */
function parseFetched(node) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.tag === 'message' && n.attrs && (n.attrs.server_id || n.attrs.id)) {
      const entry = { serverId: String(n.attrs.server_id || n.attrs.id), msgId: n.attrs.id || null, ts: toInt(n.attrs.t), message: null, deleted: false };
      const kids = Array.isArray(n.content) ? n.content : [];
      const pt = kids.find((k) => k && k.tag === 'plaintext' && k.content);
      if (pt) {
        entry.message = decodePlaintextMessage(pt.content);
      }
      const t = String(n.attrs.type || n.attrs.status || '').toLowerCase();
      if (/revoke|removed|deleted/.test(t) || n.attrs.is_deleted === 'true') entry.deleted = true;
      out.push(entry);
      return;
    }
    if (Array.isArray(n.content)) for (const k of n.content) walk(k);
  };
  walk(node);
  return out;
}

async function fetchRecent(sock, jid, count, after) {
  if (typeof sock?.newsletterFetchMessages !== 'function') throw new Error('newsletterFetchMessages is not supported by this library build');
  const node = await sock.newsletterFetchMessages(jid, count, undefined, after || undefined);
  return parseFetched(node);
}

/** Find one post: cache first, then ask WhatsApp. Returns {post, source} or throws with a clear reason. */
async function getPostById(sock, jid, serverId) {
  load();
  serverId = String(serverId);
  const cached = state.posts[jid]?.[serverId];
  if (cached) return { post: cached, source: 'cache' };
  const n = Number(serverId);
  const attempts = [];
  if (Number.isFinite(n) && n > 1) attempts.push({ count: 5, after: n - 1 });
  attempts.push({ count: cfg().fetchWindow, after: 0 });
  let lastErr = null, sawAny = false;

  const socksToTry = [sock];
  try {
    for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) {
      if (s && s !== sock && isOpen(s)) socksToTry.push(s);
    }
  } catch (_) {}

  for (const a of attempts) {
    for (const currentSock of socksToTry.slice(0, 3)) {
      try {
        const msgs = await fetchRecent(currentSock, jid, a.count, a.after);
        if (msgs.length) sawAny = true;
        const hit = msgs.find((m) => m.serverId === serverId && m.message && !m.deleted);
        if (hit) return { post: { serverId, jid, ts: hit.ts, message: hit.message }, source: 'fetch' };
      } catch (e) {
        lastErr = e;
      }
    }
  }
  const why = lastErr ? `WhatsApp refused the request (${String(lastErr.message).slice(0, 100)})` : (sawAny ? 'the post is not in the range WhatsApp returned (too old, deleted, or not visible to this account)' : 'WhatsApp returned no messages for that channel (the bot may need to follow it first)');
  const err = new Error(why); err.limitation = true; throw err;
}

// ---------------------------------------------------------------------------
// Sockets (to poll with the right account) + poller
// ---------------------------------------------------------------------------
const socks = new Map(); // account -> sock
function registerSock(sock) { const a = accountOf(sock); if (a && sock?.ws) socks.set(a, sock); }
function liveSockFor(account) {
  const s = socks.get(account);
  if (s && isOpen(s)) return s;
  try {
    for (const x of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) if (accountOf(x) === account && isOpen(x)) { socks.set(account, x); return x; }
  } catch { /* ignore */ }
  return null;
}

let pollTimer = null, polling = false, lastPoll = { at: 0, channels: 0, newPosts: 0, deletions: 0 };
function ensurePoller(sock) {
  if (sock) { registerSock(sock); scheduleAutoSync(sock); }
  if (pollTimer) return;
  const S = cfg();
  pollTimer = setInterval(() => { pollOnce().catch(() => {}); }, S.pollMs);
  if (pollTimer.unref) pollTimer.unref();
  const first = setTimeout(() => { pollOnce().catch(() => {}); }, 60000);
  if (first.unref) first.unref();
}

async function pollOnce() {
  if (polling) return lastPoll;
  polling = true;
  const stat = { at: Date.now(), channels: 0, newPosts: 0, deletions: 0 };
  try {
    load();
    if (memoryGuard.level() === 'critical') return stat;
    const S = cfg();
    for (const rec of listChannels()) {
      const adminAcct = Object.entries(rec.accounts || {}).find(([, a]) => ADMIN_ROLES.has(a.role));
      if (!adminAcct) continue;
      const sock = liveSockFor(adminAcct[0]);
      if (!sock) continue;
      stat.channels++;
      try {
        const msgs = await fetchRecent(sock, rec.jid, S.fetchWindow, 0);
        const ids = msgs.map((m) => Number(m.serverId)).filter(Number.isFinite);
        if (!ids.length) continue; // nothing parsed: make no judgement
        const lo = Math.min(...ids), hi = Math.max(...ids);
        const present = new Set(msgs.filter((m) => !m.deleted).map((m) => m.serverId));
        for (const m of msgs) {
          if (m.deleted) { await reportChannelDelete(sock, { jid: rec.jid, serverId: m.serverId, via: 'poll-flag' }); stat.deletions++; continue; }
          if (m.message && !state.posts[rec.jid]?.[m.serverId] && !state.deleted[`${rec.jid}|${m.serverId}`]) {
            if (await cachePost(sock, rec.jid, m.serverId, m.message, m.ts, { msgId: m.msgId })) stat.newPosts++;
          }
        }
        // cached posts inside the returned range that WhatsApp no longer lists -> deleted (2 consecutive misses)
        for (const p of Object.values(state.posts[rec.jid] || {})) {
          const n = Number(p.serverId);
          if (!Number.isFinite(n) || n < lo || n > hi) { p.miss = 0; continue; }
          if (present.has(p.serverId)) { p.miss = 0; continue; }
          p.miss = (p.miss || 0) + 1;
          if (p.miss >= 2) { await reportChannelDelete(sock, { jid: rec.jid, serverId: p.serverId, via: 'poll' }); stat.deletions++; }
        }
        markDirty();
      } catch { /* one channel failing must not stop the others */ }
      await sleep(1500);
    }
  } finally { polling = false; lastPoll = stat; }
  return stat;
}

// ---------------------------------------------------------------------------
// Deletion records
// ---------------------------------------------------------------------------
const fmtTime = (d = new Date()) => {
  try { return d.toLocaleString('en-GB', { timeZone: config.timezone || 'Asia/Karachi', hour12: false }); } catch { return d.toISOString(); }
};

function resolveLogJid(sock) {
  const getDb = () => sock?.sessionDb || require('../database');
  let dest = null;
  try {
    const db = getDb();
    dest = db.getGlobalSetting?.('channelLogDest') || null;
    if (!dest) { const ad = db.getGlobalSetting?.('antideleteDest') || config.antideleteSettings?.dest; if (ad && ad !== 'chat') dest = ad; }
  } catch { /* ignore */ }
  const me = accountOf(sock);
  if (!dest || dest === 'bot' || dest === 'owner' || dest === 'chat') return me ? `${me}@s.whatsapp.net` : null; // 'chat' is meaningless for a channel: use the private chat
  return dest.includes('@') ? dest : `${dest.replace(/\D/g, '')}@s.whatsapp.net`;
}

function loggingEnabled(sock) {
  try {
    const v = (sock?.sessionDb || require('../database')).getGlobalSetting?.('antidelete');
    const on = v === undefined ? (config.antideleteSettings?.enabled ?? true) : !!v;
    return on && cfg().logDeletes;
  } catch { return true; }
}

/**
 * Send ONE record for a deleted channel post (deduped, persistent).
 * Only the session that administers the channel reports (others are ignored).
 */
async function reportChannelDelete(sock, { jid, serverId, msgId = null, via = 'event', deletedBy = null }) {
  try {
    load();
    if (!isNewsletterJid(jid)) return false;
    const rec = getChannel(jid);
    if (!rec || !isAdminFor(rec, sock)) return false;
    // locate cached post by server id or message id
    const posts = state.posts[jid] || {};
    let post = serverId ? posts[String(serverId)] : null;
    if (!post && msgId) post = Object.values(posts).find((p) => p.msgId === msgId || p.serverId === String(msgId)) || null;
    const sid = String(post?.serverId || serverId || msgId || '');
    if (!sid) return false;
    const dkey = `${jid}|${sid}`;
    if (state.deleted[dkey]) return false;               // already reported (persisted: survives restarts)
    state.deleted[dkey] = Date.now();
    markDirty();
    if (!loggingEnabled(sock)) { if (post) { delete posts[sid]; } return false; }
    const target = resolveLogJid(sock);
    if (!target) return false;

    const name = rec.name || 'Unknown channel';
    const link = channelLink(rec), plink = postLink(rec, sid);
    const lines = [
      '*📢 CHANNEL POST DELETED*',
      `*Channel:* ${name}`,
      `*Channel ID:* ${jid}`,
      link ? `*Channel link:* ${link}` : null,
      `*Deleted post ID:* ${sid}`,
      plink ? `*Post link:* ${plink}` : null,
      post?.ts ? `*Originally posted:* ${fmtTime(new Date(post.ts * 1000))}` : null,
      `*Deleted (detected):* ${fmtTime()}`,
      `*Detected via:* ${via === 'event' ? 'WhatsApp delete event' : `comparison with channel feed (checked every ${Math.round(cfg().pollMs / 60000)} min)`}`,
      deletedBy ? `*Deleted by:* @${String(deletedBy).split('@')[0]}` : null
    ].filter(Boolean);
    const body = post ? (post.text || post.caption || '') : '';
    let text = lines.join('\n');
    if (post && body) text += `\n\n📝 *${post.text ? 'Text' : 'Caption'}:*\n${body}`;
    else if (post) text += `\n\n📎 Post type: ${post.type.replace('Message', '')} (no text/caption)`;
    else text += '\n\n⚠️ This post was never cached by the bot (it was deleted before it was seen), so its content cannot be recovered.';
    text += `\n\n\`\`\`${jid}|${sid}\`\`\``;

    const contextInfo = { forwardingScore: 1, isForwarded: true, forwardedNewsletterMessageInfo: { newsletterJid: jid, newsletterName: name, serverMessageId: Number(sid) || -1 } };
    const mentions = deletedBy ? [deletedBy] : undefined;
    let sentMedia = false;
    if (post?.media?.path && fs.existsSync(post.media.path)) {
      const content = buildSendContent(post, post.media.path, text);
      if (content) { try { await sock.sendMessage(target, { ...content, contextInfo, mentions }); sentMedia = true; } catch { /* fall back to text */ } }
    }
    if (!sentMedia) {
      if (post?.media === null && MEDIA_TYPES.includes(post?.type)) text += '\n\n⚠️ The media file was not stored (too large / low memory / expired), only the details above were kept.';
      await sock.sendMessage(target, { text, contextInfo, mentions });
    }
    if (post?.media?.path) { try { fs.unlinkSync(post.media.path); } catch { /* ignore */ } }
    state.deleteLog.push({ at: Date.now(), jid, name, serverId: sid, type: post?.type || null, snippet: body.slice(0, 120), cached: !!post });
    if (state.deleteLog.length > 50) state.deleteLog.shift();
    if (post) delete posts[sid];
    markDirty();
    return true;
  } catch (e) {
    console.error('[channelHub] reportChannelDelete failed:', e?.message || e);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sending to channels
// ---------------------------------------------------------------------------
/** record-like {type,text,caption,mime,fileName,ptt,gif} + local file -> Baileys content (or null) */
// ---------------------------------------------------------------------------
// Posting to a channel (own implementation of the newsletter send path)
// ---------------------------------------------------------------------------
// Why not sock.sendMessage()?  Baileys 7.0.0-rc14 sends newsletter MEDIA wrongly:
//   1. it uploads to /mms/<type>/...            (WhatsApp expects /newsletter/newsletter-<type>/...)
//   2. its <plaintext> node has no mediatype attr (WhatsApp rejects the media silently)
// Text works, media does not - exactly what was reported. Both points are what the whatsmeow project does
// and what Baileys forks changed ("fix media being rejected when sending to newsletter").
// Here we upload + send the stanza ourselves and wait for WhatsApp's ack, so we also learn the real result.
const NL_UPLOAD_PATH = { image: '/newsletter/newsletter-image', video: '/newsletter/newsletter-video', audio: '/newsletter/newsletter-audio', document: '/newsletter/newsletter-document', sticker: '/newsletter/newsletter-image' };
const KIND_OF = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document', stickerMessage: 'sticker' };
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const prune = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null) delete o[k]; return o; };

/** Upload a local file (unencrypted) to the newsletter media endpoint. Returns {url,directPath,handle,thumb*,fileSha256,fileLength}. */
async function uploadNewsletterMedia(sock, file, kind) {
  if (!NL_UPLOAD_PATH[kind]) throw new Error(`no newsletter upload path for ${kind}`);
  if (typeof sock?.refreshMediaConn !== 'function') throw new Error('this socket cannot refresh the media connection');
  const size = fs.statSync(file).size;
  if (size > cfg().maxMediaBytes) throw new Error(`file too large (${Math.round(size / MB)} MB)`);
  if (!memoryGuard.canAllocate(size * 2 + MB)) throw new Error('not enough free memory to upload this file right now');
  const data = fs.readFileSync(file);
  const fileSha256 = crypto.createHash('sha256').update(data).digest();
  const token = b64url(fileSha256);
  let conn = await sock.refreshMediaConn(false);
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const h of (conn?.hosts || [])) {
      const url = `https://${h.hostname}${NL_UPLOAD_PATH[kind]}/${token}?auth=${encodeURIComponent(conn.auth)}&token=${token}&server_thumb_gen=1`;
      try {
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://web.whatsapp.com' }, body: data, signal: AbortSignal.timeout(120000) });
        const j = await res.json().catch(() => null);
        if (res.ok && j && (j.url || j.direct_path)) {
          return {
            url: j.url, directPath: j.direct_path, handle: j.handle || null,
            thumbnailDirectPath: j.thumbnail_info?.thumbnail_direct_path || null,
            thumbnailSha256: j.thumbnail_info?.thumbnail_sha256 ? Buffer.from(j.thumbnail_info.thumbnail_sha256, 'base64') : null,
            fileSha256, fileLength: data.length
          };
        }
        lastErr = new Error(`upload to ${h.hostname} failed: HTTP ${res.status} ${JSON.stringify(j || {}).slice(0, 120)}`);
      } catch (e) { lastErr = e; }
    }
    conn = await sock.refreshMediaConn(true);
  }
  throw lastErr || new Error('media upload failed');
}

/** Message (plain object for proto.Message.fromObject) for one channel post. `fwd` = {jid?, serverId?, name?} adds the Forwarded label. */
function buildNewsletterMessage(p, up, fwd) {
  const ctx = fwd ? prune({
    isForwarded: true, forwardingScore: 1,
    forwardedNewsletterMessageInfo: fwd.jid ? prune({ newsletterJid: fwd.jid, serverMessageId: Number(fwd.serverId) || undefined, newsletterName: fwd.name || undefined, contentType: 'UPDATE' }) : undefined
  }) : undefined;
  const base = (extra) => prune({ url: up.url, directPath: up.directPath, fileSha256: up.fileSha256, fileLength: up.fileLength, contextInfo: ctx, ...extra });
  switch (p.type) {
    case 'conversation': case 'extendedTextMessage': {
      const text = p.text || '';
      return ctx ? { extendedTextMessage: { text, contextInfo: ctx } } : { conversation: text };
    }
    case 'imageMessage': return { imageMessage: base({ mimetype: p.mime || 'image/jpeg', caption: p.caption || undefined, width: p.width || undefined, height: p.height || undefined, jpegThumbnail: p.thumb || undefined, thumbnailDirectPath: up.thumbnailDirectPath, thumbnailSha256: up.thumbnailSha256 }) };
    case 'videoMessage': return { videoMessage: base({ mimetype: p.mime || 'video/mp4', caption: p.caption || undefined, gifPlayback: p.gif || undefined, seconds: p.seconds || undefined, width: p.width || undefined, height: p.height || undefined, jpegThumbnail: p.thumb || undefined, thumbnailDirectPath: up.thumbnailDirectPath, thumbnailSha256: up.thumbnailSha256 }) };
    case 'audioMessage': return { audioMessage: base({ mimetype: p.mime || 'audio/mpeg', ptt: p.ptt || undefined, seconds: p.seconds || undefined }) };
    case 'documentMessage': return { documentMessage: base({ mimetype: p.mime || 'application/octet-stream', fileName: p.fileName || 'file', title: p.fileName || undefined, caption: p.caption || undefined }) };
    case 'stickerMessage': return { stickerMessage: base({ mimetype: p.mime || 'image/webp', width: p.width || undefined, height: p.height || undefined, stickerSentTs: Date.now() }) };
    default: return null;
  }
}
const mediaTypeAttr = (p) => (p.type === 'videoMessage' ? (p.gif ? 'gif' : 'video') : p.type === 'audioMessage' ? (p.ptt ? 'ptt' : 'audio') : KIND_OF[p.type] || null);

const findAttr = (node, name, depth = 0) => {
  if (!node || typeof node !== 'object' || depth > 4) return null;
  if (node.attrs && node.attrs[name] != null) return node.attrs[name];
  if (Array.isArray(node.content)) for (const c of node.content) { const v = findAttr(c, name, depth + 1); if (v != null) return v; }
  return null;
};

/** Send one built message as a newsletter stanza and wait for WhatsApp's ack. -> {ok, serverId, error, timeout, code} */
async function sendNewsletterRaw(sock, jid, message, { mediatype = null, handle = null, timeoutMs = 60000 } = {}) {
  const { proto } = baileys();
  const bytes = proto.Message.encode(proto.Message.fromObject(message)).finish();
  const id = '3EB0' + crypto.randomBytes(18).toString('hex').toUpperCase();
  const stanza = {
    tag: 'message',
    attrs: { to: jid, id, type: mediatype ? 'media' : 'text', ...(handle ? { media_id: handle } : {}) },
    content: [{ tag: 'plaintext', attrs: mediatype ? { mediatype } : {}, content: bytes }]
  };
  let ack;
  try { ack = await sock.query(stanza, timeoutMs); }
  catch (e) {
    const m = String(e?.message || e);
    if (/timed? ?out/i.test(m)) return { ok: true, timeout: true, serverId: null, id }; // handed over, no ack seen
    return { ok: false, error: m.slice(0, 140), id };
  }
  const code = ack?.attrs?.error;
  if (code) return { ok: false, code: String(code), error: `WhatsApp refused the post (error ${code}${String(code) === '403' || String(code) === '479' ? ' - is this account really admin/owner of that channel?' : ''})`, id };
  const sid = findAttr(ack, 'server_id');
  return { ok: true, serverId: sid != null ? String(sid) : null, id };
}

/**
 * Post `post` (+ local `file` for media) to one channel. Optional forward label via `fwd`.
 * If WhatsApp refuses the forward label the post is retried plain. -> { ok, serverId, delivery, note, error }
 */
async function postToChannel(sock, jid, post, file, { fwd = null } = {}) {
  const isMedia = !!KIND_OF[post.type];
  if (isMedia && !file) return { ok: false, error: 'no media file available' };
  if (typeof sock?.query !== 'function') {
    // very old/odd socket: only plain text can be sent the old way
    if (isMedia) return { ok: false, error: 'this socket cannot send channel media' };
    try { await sock.sendMessage(jid, { text: post.text || '' }); return { ok: true, serverId: null, delivery: 'unconfirmed' }; } catch (e) { return { ok: false, error: String(e?.message || e).slice(0, 120) }; }
  }
  let up = post._cachedUpload || null;
  try {
    if (isMedia && !up) {
      up = await uploadNewsletterMedia(sock, file, KIND_OF[post.type]);
      post._cachedUpload = up;
    }
  } catch (e) { return { ok: false, error: `upload failed: ${String(e?.message || e).slice(0, 110)}` }; }
  const attempt = async (f, uploadData) => {
    const msg = buildNewsletterMessage(post, uploadData || {}, f);
    if (!msg) return { ok: false, error: `unsupported message type (${post.type})` };
    return sendNewsletterRaw(sock, jid, msg, { mediatype: isMedia ? mediaTypeAttr(post) : null, handle: uploadData?.handle || null });
  };
  let r = await attempt(fwd, up);
  let note = null;
  if (!r.ok && fwd && r.code) { // refused: maybe because of the forward label -> plain retry
    const r2 = await attempt(null, up);
    if (r2.ok) { r = r2; note = 'posted WITHOUT the forwarded label (WhatsApp refused it)'; }
  }
  // If failed with media error, invalidate cache and re-upload once with active socket
  if (!r.ok && isMedia && post._cachedUpload) {
    try {
      post._cachedUpload = null;
      up = await uploadNewsletterMedia(sock, file, KIND_OF[post.type]);
      post._cachedUpload = up;
      const rRetry = await attempt(fwd, up);
      if (rRetry.ok) r = rRetry;
    } catch {}
  }
  // Fallback for text messages: native sock.sendMessage
  if (!r.ok && !isMedia && typeof sock?.sendMessage === 'function') {
    try {
      const nativeSent = await sock.sendMessage(jid, { text: post.text || '' });
      if (nativeSent?.key?.id) {
        return { ok: true, serverId: nativeSent.key.id, delivery: 'confirmed', note: 'native send' };
      }
    } catch {}
  }
  // Fallback for media messages: native sock.sendMessage
  if (!r.ok && isMedia && typeof sock?.sendMessage === 'function' && file) {
    try {
      const mediaContent = buildSendContent(post, file);
      if (mediaContent) {
        const nativeMediaSent = await sock.sendMessage(jid, mediaContent);
        if (nativeMediaSent?.key?.id) {
          return { ok: true, serverId: nativeMediaSent.key.id, delivery: 'confirmed', note: 'native media send' };
        }
      }
    } catch (errNative) {
      console.error('[cforward native media send fallback error]:', errNative.message);
    }
  }
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, serverId: r.serverId, delivery: r.serverId ? 'confirmed' : 'unconfirmed', note: note || (fwd ? 'forwarded label' : null) };
}

function buildSendContent(p, file, captionOverride) {
  const caption = captionOverride !== undefined ? captionOverride : (p.caption || undefined);
  switch (p.type) {
    case 'conversation': case 'extendedTextMessage': return { text: captionOverride !== undefined ? captionOverride : (p.text || '') };
    case 'imageMessage': return file ? { image: { url: file }, caption } : null;
    case 'videoMessage': return file ? { video: { url: file }, caption, gifPlayback: !!p.gif, ...(p.mime ? { mimetype: p.mime } : {}) } : null;
    case 'audioMessage': return file ? { audio: { url: file }, mimetype: p.mime || 'audio/mpeg', ptt: !!p.ptt } : null;
    case 'documentMessage': return file ? { document: { url: file }, mimetype: p.mime || 'application/octet-stream', fileName: p.fileName || 'file', caption } : null;
    case 'stickerMessage': return file ? { sticker: { url: file } } : null;
    default: return null;
  }
}

const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out`)), ms))]);

const forwardLocks = new Set();
async function newestServerId(sock, jid) {
  try {
    const ids = (await fetchRecent(sock, jid, 10, 0)).map((m) => Number(m.serverId)).filter(Number.isFinite);
    return ids.length ? Math.max(...ids) : null;
  } catch { return null; }
}
/** Stable fingerprint of the content, used to stop duplicate sends. */
function fingerprint(p, file) {
  const h = crypto.createHash('sha1');
  h.update(`${p.type}|${p.text || ''}|${p.caption || ''}|${p.fileName || ''}|${p.size || ''}`);
  if (file) {
    try { // chunked read: never hold a whole media file in memory just to hash it
      const fd = fs.openSync(file, 'r'); const buf = Buffer.allocUnsafe(256 * 1024); let n;
      try { while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
    } catch { /* ignore */ }
  }
  return h.digest('hex');
}

// ---------------------------------------------------------------------------
// Live list of MY channels straight from WhatsApp (w:mex "subscribed newsletters")
// ---------------------------------------------------------------------------
// Baileys rc14 has no method for this, so we send the same GraphQL IQ the other newsletter calls use.
// Query id + response path (xwa2_newsletter_subscribed) are taken from the whatsmeow project (web-client id).
// WhatsApp can rotate query ids: override with env CHANNEL_SUBSCRIBED_QID if it ever stops working.
const SUBSCRIBED_QID = () => process.env.CHANNEL_SUBSCRIBED_QID || '6388546374527196';
const ADMIN_FILE = path.join(DB_DIR, 'my_admin_channels.json');
const LIST_B_FILE = path.join(DB_DIR, 'custom_channels_b.json');
const SCAN_FILE = path.join(DB_DIR, 'last_channel_scan.json');

async function fetchSubscribed(sock) {
  if (typeof sock?.query !== 'function' || typeof sock?.generateMessageTag !== 'function') throw new Error('this socket has no query()/generateMessageTag()');
  const res = await sock.query({
    tag: 'iq',
    attrs: { id: sock.generateMessageTag(), type: 'get', to: 's.whatsapp.net', xmlns: 'w:mex' },
    content: [{ tag: 'query', attrs: { query_id: SUBSCRIBED_QID() }, content: Buffer.from(JSON.stringify({ variables: {} }), 'utf-8') }]
  });
  const child = Array.isArray(res?.content) ? res.content.find((c) => c?.tag === 'result') : null;
  if (!child?.content) throw new Error('WhatsApp sent an empty answer to the subscribed-channels query');
  const data = JSON.parse(Buffer.from(child.content).toString('utf8'));
  if (Array.isArray(data.errors) && data.errors.length) throw new Error(`GraphQL: ${data.errors.map((e) => e.message || 'error').join(', ')}`);
  const list = data?.data?.xwa2_newsletter_subscribed;
  if (!Array.isArray(list)) throw new Error('unexpected answer (no xwa2_newsletter_subscribed list) - the query id may have changed');
  return list.map(parseMeta).filter(Boolean);
}

function readAdminFile() {
  try { const o = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8')); if (o && typeof o === 'object') return o; } catch { /* missing/corrupt -> fresh */ }
  return { v: 1, accounts: {} };
}
/** Separate, human-readable file with ONLY the owner/admin channels of each account (atomic write). */
function writeAdminFile(account, admin) {
  load();
  const obj = readAdminFile();
  if (!obj.accounts || typeof obj.accounts !== 'object') obj.accounts = {};

  const prevExisting = obj.accounts[account]?.channels || [];
  // Merge newly found admin channels with previously saved ones so a flaky scan never wipes data!
  const mergedChannelsMap = new Map();
  for (const ch of prevExisting) {
    if (ch && ch.jid) mergedChannelsMap.set(ch.jid, ch);
  }
  for (const r of (admin || [])) {
    if (r && r.jid) {
      mergedChannelsMap.set(r.jid, {
        jid: r.jid,
        name: r.name || mergedChannelsMap.get(r.jid)?.name || null,
        role: r.accounts?.[account]?.role || mergedChannelsMap.get(r.jid)?.role || 'ADMIN',
        link: channelLink(r) || mergedChannelsMap.get(r.jid)?.link,
        followers: r.subscribers ?? mergedChannelsMap.get(r.jid)?.followers ?? null
      });
    }
  }
  const finalChannels = Array.from(mergedChannelsMap.values());

  obj.updatedAt = new Date().toISOString();
  obj.accounts[account] = {
    syncedAt: new Date().toISOString(),
    count: finalChannels.length,
    channels: finalChannels
  };
  const tmp = `${ADMIN_FILE}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, ADMIN_FILE);
    try {
      const mongoSync = require('./mongoSync');
      if (typeof mongoSync.pushToMongoImmediate === 'function') {
        mongoSync.pushToMongoImmediate('my_admin_channels', obj);
      }
    } catch (_) {}
    return true;
  }
  catch (e) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } console.error('[channelHub] admin file save failed:', e.message); return false; }
}

const syncCache = new Map(); // account -> { at, result }
/**
 * Ask WhatsApp for every channel this account follows/owns/administers, with the role.
 * Updates the registry and rewrites database/my_admin_channels.json. Never throws.
 * -> { ok, source:'live', total, all:[rec], admin:[rec], saved, noRole } | { ok:false, error }
 */
async function syncMyChannels(sock, { force = false } = {}) {
  load();
  const acct = accountOf(sock);
  const c = syncCache.get(acct);
  if (!force && c && Date.now() - c.at < 2 * 60 * 1000) return c.result;
  let metas;
  try { metas = await fetchSubscribed(sock); }
  catch (e) { return { ok: false, source: 'live', error: String(e?.message || e).slice(0, 200) }; }
  const now = Date.now();
  const recs = [], noRole = [];
  for (const m of metas) {
    const rec = ensureChannel(m.jid, 'subscribed');
    if (!rec) continue;
    rec.name = m.name || rec.name;
    rec.invite = m.invite || rec.invite;
    rec.description = m.description ?? rec.description;
    if (m.subscribers != null) { rec.subscribers = m.subscribers; rec.followersAt = now; }
    rec.verification = m.verification ?? rec.verification;
    rec.creationTime = m.creationTime ?? rec.creationTime;
    if (m.role) rec.accounts[acct] = { role: m.role, verifiedAt: now, error: null };
    else noRole.push(rec);
    recs.push(rec);
  }
  // Channels without role are regular followed channels; do NOT hammer WhatsApp with 40 individual queries
  // (which triggers rate-overlimit on Mex GraphQL).
  markDirty();
  const admin = recs.filter((r) => ADMIN_ROLES.has(r.accounts?.[acct]?.role));
  const saved = writeAdminFile(acct, admin);
  const result = { ok: true, source: 'live', total: recs.length, all: recs, admin, saved, noRole: noRole.length, file: ADMIN_FILE };
  syncCache.set(acct, { at: now, result });
  return result;
}

// ---------------------------------------------------------------------------
// Follower counts + all-sessions overview
// ---------------------------------------------------------------------------
// who may use the "-a -s" (all sessions) modes: ONE number. Default = first configured owner number.
const digitsOf = (v) => String(v || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const allSessionsNumber = () => digitsOf(process.env.CFORWARD_ALL_NUMBER || config.channelSettings?.allSessionsNumber || (Array.isArray(config.ownerNumber) ? config.ownerNumber[0] : config.ownerNumber));
function isAllSessionsUser(extra) {
  if (extra?.isMasterOwner) return true;
  const sender = digitsOf(extra?.utils?.normalizeJidWithLid ? extra.utils.normalizeJidWithLid(extra.sender) : extra?.sender);
  const isGroup = Boolean(extra?.isGroup ?? (extra?.from && String(extra.from).endsWith('@g.us')));
  const isMe = Boolean(extra?.msg?.key?.fromMe);
  try {
    const ownerManager = require('./ownerManager');
    if (ownerManager.checkIsMasterOwner({ sock: extra?.sock, msg: extra?.msg, from: extra?.from, isGroup, isMe, rawSender: extra?.sender })) return true;
  } catch {}
  const allowed = allSessionsNumber();
  return Boolean(allowed && sender === allowed);
}

/**
 * Fill in follower counts the subscribed-channels list did not carry (newsletterMetadata per channel, paced).
 * `recs` must be this account's COMPLETE owner/admin list (it is saved back to my_admin_channels.json when counts changed).
 * Counts younger than maxAgeMs are not asked again (a channel shared by several sessions is asked once). -> number updated
 */
async function fillFollowers(sock, recs, { maxAgeMs = 30 * 60 * 1000, max = 60, delayMs = 350 } = {}) {
  load();
  let n = 0;
  for (const rec of recs.slice(0, max)) {
    if (rec.subscribers != null && rec.followersAt && Date.now() - rec.followersAt < maxAgeMs) continue;
    try {
      const meta = parseMeta(await sock.newsletterMetadata('jid', rec.jid));
      if (meta && meta.subscribers != null) { rec.subscribers = meta.subscribers; rec.followersAt = Date.now(); n++; }
    } catch { /* keep whatever we had */ }
    await sleep(delayMs);
  }
  if (n) { markDirty(); try { writeAdminFile(accountOf(sock), recs.filter((r) => ADMIN_ROLES.has(r.accounts?.[accountOf(sock)]?.role))); } catch { /* ignore */ } }
  return n;
}

/**
 * Owner/admin channels of EVERY connected session, with roles and follower counts.
 * -> { rows:[{account, followed, owners, admins, channels:[{jid,name,role,followers,link}]}], problems:[{account,error}], unique, totalFollowers }
 */
async function collectAllSessions(origSock, { force = false, max = 80, delayMs = 400, onProgress } = {}) {
  const list = [], seen = new Set();
  const add = (s) => { const a = accountOf(s); if (a && !seen.has(a) && isOpen(s)) { seen.add(a); list.push(s); } };
  if (origSock) add(origSock);
  try { for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) add(s); } catch { /* ignore */ }
  const rows = [], problems = [], uniq = new Map();
  for (const s of list.slice(0, max)) {
    const a = accountOf(s);
    if (memoryGuard.level() === 'critical') { problems.push({ account: a, error: 'skipped: server memory is critical' }); continue; }
    const r = await syncMyChannels(s, { force });
    if (!r.ok) { problems.push({ account: a, error: r.error }); continue; }
    await fillFollowers(s, r.admin);
    const channels = r.admin.map((rec) => ({ jid: rec.jid, name: rec.name || null, role: rec.accounts?.[a]?.role || null, followers: rec.subscribers ?? null, link: channelLink(rec) }))
      .sort((x, y) => (y.followers ?? -1) - (x.followers ?? -1));
    for (const c of channels) if (!uniq.has(c.jid)) uniq.set(c.jid, c.followers);
    rows.push({ account: a, followed: r.total, owners: channels.filter((c) => c.role === 'OWNER').length, admins: channels.filter((c) => c.role === 'ADMIN').length, channels });
    if (onProgress) { try { onProgress(rows.length, list.length); } catch { /* ignore */ } }
    await sleep(delayMs);
  }
  rows.sort((x, y) => y.channels.length - x.channels.length);
  let totalFollowers = 0; for (const v of uniq.values()) totalFollowers += Number(v) || 0;
  return { rows, problems, unique: uniq.size, totalFollowers, noCount: [...uniq.values()].filter((v) => v == null).length };
}

/** Saved owner/admin channels of one account -> { syncedAtMs, recs:[registry records] } or null. */
function savedAdminFor(account) {
  const e = readAdminFile().accounts?.[account];
  if (!e || !Array.isArray(e.channels)) return null;
  const syncedAtMs = Date.parse(e.syncedAt) || 0;
  const recs = [];
  for (const c of e.channels) {
    const rec = ensureChannel(c.jid, 'subscribed');
    if (!rec) continue;
    rec.name = rec.name || c.name || null;
    if (!rec.invite && c.link) rec.invite = String(c.link).split('/channel/')[1] || null;
    if (!rec.accounts[account] || !ADMIN_ROLES.has(rec.accounts[account].role)) rec.accounts[account] = { role: c.role, verifiedAt: syncedAtMs, error: null };
    recs.push(rec);
  }
  return { syncedAtMs, recs };
}

/** Everything saved: [{account, syncedAt, channels:[{jid,name,role,link,followers}]}] */
function savedAccounts() {
  const o = readAdminFile().accounts || {};
  return Object.entries(o).map(([account, e]) => ({ account, syncedAt: e.syncedAt, count: e.count ?? (e.channels || []).length, channels: e.channels || [] }));
}

/** Refresh the saved list for every connected session, one after the other. */
async function syncAllSessions({ force = true, delayMs = 500, max = 80, onProgress } = {}) {
  const socksNow = (() => { try { return globalThis.ProBoySessionManager?.getActiveSocks?.() || []; } catch { return []; } })();
  const out = { total: socksNow.length, ok: 0, failed: [], rows: [] };
  const seen = new Set();
  for (const s of socksNow.slice(0, max)) {
    const acct = accountOf(s);
    if (!acct || seen.has(acct) || !isOpen(s)) continue;
    seen.add(acct);
    if (memoryGuard.level() === 'critical') { out.failed.push({ account: acct, error: 'skipped: server memory is critical' }); continue; }
    const r = await syncMyChannels(s, { force });
    if (r.ok) { out.ok++; out.rows.push({ account: acct, followed: r.total, admin: r.admin.length }); }
    else out.failed.push({ account: acct, error: r.error });
    if (onProgress) { try { onProgress(out); } catch { /* ignore */ } }
    await sleep(delayMs);
  }
  return out;
}

const autoSyncDone = new Set();
/** Once per account per process (and only if the saved list is older than 6 h): save which channels this session administers. */
function scheduleAutoSync(sock) {
  try {
    if (process.env.CHANNEL_AUTOSYNC === '0') return;
    const acct = accountOf(sock);
    if (!acct || autoSyncDone.has(acct)) return;
    autoSyncDone.add(acct);
    const saved = readAdminFile().accounts?.[acct];
    if (saved && Date.now() - (Date.parse(saved.syncedAt) || 0) < 6 * 3600 * 1000) return;
    const t = setTimeout(async () => {
      try {
        const s = liveSockFor(acct) || sock;
        if (!isOpen(s) || memoryGuard.level() === 'critical') { autoSyncDone.delete(acct); return; }
        await syncMyChannels(s, { force: true });
      } catch { /* never throw from a timer */ }
    }, 45000 + Math.floor(Math.random() * 90000)); // spread 40+ sessions over ~2 minutes
    if (t.unref) t.unref();
  } catch { /* ignore */ }
}

/**
 * Eligible destinations for this session's account: channels where role is OWNER/ADMIN
 * (freshly verified). Returns { eligible:[rec], rejected:[{rec,reason}] }.
 */
async function eligibleDestinations(sock, { excludeJid = null, forceLive = false } = {}) {
  load();
  const acct = accountOf(sock);
  const acctIds = accountIdsFor(sock);
  const findSaved = () => {
    for (const aid of acctIds) {
      const s = savedAdminFor(aid);
      if (s && s.recs && s.recs.length > 0) return s;
    }
    return null;
  };
  // 1) Fast Path: the saved list for THIS session (database/my_admin_channels.json)
  const saved = findSaved();
  if (saved && !forceLive && saved.recs && saved.recs.length > 0) {
    return { eligible: saved.recs.filter((r) => r.jid !== excludeJid), rejected: [], source: 'saved', syncedAt: saved.syncedAtMs, account: acct };
  }
  // 2) otherwise ask WhatsApp once (and re-save the list)
  const live = await syncMyChannels(sock, { force: true });
  if (live.ok && live.admin && live.admin.length > 0) return { eligible: live.admin.filter((r) => r.jid !== excludeJid), rejected: [], source: 'live', syncedAt: Date.now(), account: acct };
  // 3) WhatsApp not reachable or returned 0: saved list is much better than empty
  if (saved && saved.recs && saved.recs.length > 0) return { eligible: saved.recs.filter((r) => r.jid !== excludeJid), rejected: [], source: 'saved-fallback', syncedAt: saved.syncedAtMs, account: acct, liveError: live?.error || null };
  // 4) Check state.channels (channels_v1.json) for any channel already verified as OWNER/ADMIN for this session (e.g. via .channels add)
  const stateAdmins = listChannels().filter((r) => r.jid !== excludeJid && isAdminFor(r, sock));
  if (stateAdmins.length > 0) {
    if (acct) writeAdminFile(acct, stateAdmins);
    return { eligible: stateAdmins, rejected: [], source: 'registry', syncedAt: Date.now(), account: acct, liveError: live?.error || null };
  }
  try { for (const e of require('./channelManager').getNewsletters()) ensureChannel(e.id, 'managed'); } catch { /* optional */ }
  const eligible = [], rejected = [];
  const checkedJids = new Set();

  // 5) Targeted candidate verification across saved admin file, registry, List B, and ARC channels (max 25)
  const candidateJids = new Set();
  try {
    const adminObj = readAdminFile();
    for (const aData of Object.values(adminObj.accounts || {})) {
      for (const c of (aData.channels || [])) {
        if (c?.jid && c.jid !== excludeJid) candidateJids.add(c.jid);
      }
    }
  } catch (_) {}
  for (const r of listChannels()) {
    if (r?.jid && r.jid !== excludeJid) candidateJids.add(r.jid);
  }
  try {
    const listB = await readListBWithCloudFallback();
    for (const c of (listB?.channels || [])) {
      if (c?.jid && c.jid !== excludeJid) candidateJids.add(c.jid);
    }
  } catch (_) {}
  try {
    const arcPath = path.join(__dirname, '..', 'data', 'channel_arc.json');
    if (fs.existsSync(arcPath)) {
      const arc = JSON.parse(fs.readFileSync(arcPath, 'utf8') || '{}');
      for (const jid of Object.keys(arc.channels || {})) {
        if (isNewsletterJid(jid) && jid !== excludeJid) candidateJids.add(jid);
      }
    }
  } catch (_) {}

  for (const jid of Array.from(candidateJids).slice(0, 25)) {
    if (checkedJids.has(jid)) continue;
    checkedJids.add(jid);
    try {
      const rec = ensureChannel(jid, 'discovered');
      const v = await verifyChannel(sock, jid, { force: forceLive });
      if (v.ok && isAdminFor(rec, sock)) {
        eligible.push(rec);
      }
      await sleep(250);
    } catch (_) {}
  }

  if (eligible.length > 0 && acct) {
    writeAdminFile(acct, eligible);
  }

  return { eligible, rejected, liveError: live?.error || null, account: acct };
}

/**
 * Send one post to many channels. `post` = {type,text,caption,mime,fileName,ptt,gif,size}, `file` = local media path or null.
 * Per-channel errors never abort the run. Returns { sent[], skipped[], failed[] , hash }.
 */
// ---- pacing / account-safety helpers ----
const randBetween = (lo, hi) => { lo = Math.floor(lo); hi = Math.max(lo, Math.floor(hi)); return lo + crypto.randomInt(0, hi - lo + 1); };
/** random pause between two channel posts (default 4-8 s) */
const randDelay = () => { const S = cfg(); return randBetween(S.fwdDelayMin, S.fwdDelayMax); };
const dayKey = () => new Date().toISOString().slice(0, 10);
function capLeft(acct) { return Infinity; }
function capUse(acct) { load(); const c = state.fwdCount[acct]; state.fwdCount[acct] = c && c.day === dayKey() ? { day: c.day, n: c.n + 1 } : { day: dayKey(), n: 1 }; markDirty(); }

/**
 * Send one post to many channels, one after the other. `post` = {type,text,caption,mime,fileName,ptt,gif,size},
 * `file` = local media path or null. `dests` = registry records; a record may carry `_sock` (the session that must
 * post to it) - used by the all-sessions mode.
 * Account safety (WhatsApp can restrict accounts that behave like spam):
 *   - strictly sequential, random 4-8 s pause before every post (+2-5 s extra when the next post comes from another session)
 *   - a session is skipped after 3 failures in a row
 *   - at most CFORWARD_DAILY_CAP (100) posts per session per UTC day
 *   - the same content is never sent twice to the same channel unless force
 * Per-channel errors never abort the run. Returns { sent[], skipped[], failed[], hash, stopped? }.
 */
async function forwardToChannels(sock, post, file, dests, { force = false, delayMs = null, onProgress, confirm = true, fwd = null, shouldStop = null } = {}) {
  load();
  const hash = fingerprint(post, file);
  const result = { hash, sent: [], skipped: [], failed: [] };
  if (forwardLocks.has(hash)) { result.busy = true; return result; }
  forwardLocks.add(hash);
  try {
    const S = cfg();
    const history = (state.forwarded[hash] = state.forwarded[hash] || { at: Date.now(), sent: [] });
    const strikes = new Map();
    let attempted = false, prevAcct = null;
    for (const item of dests) {
      const { _sock, ...rec } = item;
      const sk = _sock || sock;
      const acct = accountOf(sk);
      if (shouldStop && shouldStop()) { result.stopped = true; break; }
      if (!force && history.sent.includes(rec.jid)) { result.skipped.push({ rec, reason: 'already sent earlier (use --force to resend)' }); continue; }
      if (!KIND_OF[post.type] && post.type !== 'conversation' && post.type !== 'extendedTextMessage') { result.failed.push({ rec, acct, reason: `unsupported message type (${post.type})` }); continue; }
      if (!isOpen(sk)) { result.failed.push({ rec, acct, reason: 'bot connection is down' }); continue; }
      if ((strikes.get(acct) || 0) >= 3) { result.failed.push({ rec, acct, reason: 'skipped: 3 failures in a row on this session (protecting the account)' }); continue; }
      if (Number.isFinite(S.dailyCap) && capLeft(acct) <= 0) { result.failed.push({ rec, acct, reason: `daily limit reached (${S.dailyCap} posts per session per day)` }); continue; }
      if (attempted) { // human-like pause before every post except the first
        let d = delayMs != null ? delayMs : randDelay();
        if (delayMs == null && acct !== prevAcct) d += randBetween(S.sessionGapMin, S.sessionGapMax);
        await sleep(d);
        if (shouldStop && shouldStop()) { result.stopped = true; break; }
        if (!isOpen(sk)) { result.failed.push({ rec, acct, reason: 'bot connection is down' }); continue; }
      }
      attempted = true; prevAcct = acct;
      try {
        let r = await withTimeout(postToChannel(sk, rec.jid, post, file, { fwd }), 240000, 'send');
        // If primary socket failed on this channel, try any alternate candidate sockets that also admin this channel!
        if (!r.ok && Array.isArray(item._altSocks) && item._altSocks.length > 0) {
          for (const altSock of item._altSocks) {
            if (isOpen(altSock)) {
              const altR = await withTimeout(postToChannel(altSock, rec.jid, post, file, { fwd }), 240000, 'send').catch(() => null);
              if (altR && altR.ok) {
                r = altR;
                break;
              }
            }
          }
        }

        if (!r.ok) {
          const isChannelSpecific = r.error && (r.error.includes('403') || r.error.includes('479') || r.error.includes('admin/owner'));
          if (!isChannelSpecific) {
            strikes.set(acct, (strikes.get(acct) || 0) + 1);
          }
          result.failed.push({ rec, acct, reason: r.error || 'failed' });
        } else {
          strikes.set(acct, 0); capUse(acct);
          history.sent.push(rec.jid); history.at = Date.now(); markDirty();
          const out = { ...rec, _delivery: r.delivery, _note: r.note || null, _serverId: r.serverId || null, _acct: acct };
          // When delivery is unconfirmed, mark as delivered if socket acknowledged send
          if (r.delivery === 'unconfirmed' && confirm && process.env.CFORWARD_DOUBLE_CHECK === 'true') {
            const before = await newestServerId(sk, rec.jid);
            await sleep(2500);
            const after = await newestServerId(sk, rec.jid);
            if (before != null && after != null) out._delivery = after > before ? 'confirmed' : 'not-seen';
          }
          result.sent.push(out);
        }
      } catch (e) {
        strikes.set(acct, (strikes.get(acct) || 0) + 1);
        result.failed.push({ rec, acct, reason: String(e?.message || e).slice(0, 120) });
      }
      if (onProgress) { try { onProgress(result); } catch { /* ignore */ } }
    }
  } finally { forwardLocks.delete(hash); markDirty(); }
  return result;
}

/**
 * Plan a post over ALL connected sessions: every session contributes the channels it owns/administers
 * (saved list, refreshed when old). A channel that several sessions administer is posted ONCE (owner role first,
 * then the least-loaded session). -> { dests:[rec+_sock], sessions:[{account,admin,source}], channels, shared, problems:[{account,error}] }
 */
async function planAllSessions(origSock, { excludeJid = null, forceLive = false, max = 80 } = {}) {
  const list = [], seen = new Set();
  const add = (s) => { const a = accountOf(s); if (a && !seen.has(a) && isOpen(s)) { seen.add(a); list.push(s); } };
  add(origSock);
  try { for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) add(s); } catch { /* ignore */ }
  try {
    const sessMap = globalThis.ProBoySessionManager?.getSessions?.() || {};
    for (const v of Object.values(sessMap)) {
      if (v?.sock) add(v.sock);
    }
  } catch { /* ignore */ }

  const cand = new Map(), sessions = [], problems = [];
  for (const s of list.slice(0, max)) {
    const a = accountOf(s);
    if (memoryGuard.level() === 'critical') { problems.push({ account: a, error: 'skipped: server memory is critical' }); continue; }
    let e;
    try { e = await eligibleDestinations(s, { excludeJid, forceLive }); }
    catch (err) { problems.push({ account: a, error: String(err?.message || err).slice(0, 100) }); continue; }
    sessions.push({ account: a, admin: e.eligible.length, source: e.source || 'checked' });
    for (const rec of e.eligible) {
      if (!cand.has(rec.jid)) cand.set(rec.jid, []);
      cand.get(rec.jid).push({ s, a, rec, owner: roleFor(rec, s) === 'OWNER' ? 1 : 0 });
    }
    if (e.source === 'live') await sleep(400);
  }

  // Fallback: If cand is still empty, populate from saved database/my_admin_channels.json and data/channel_arc.json
  if (cand.size === 0) {
    const adminDoc = readAdminFile();
    for (const [acctKey, acctData] of Object.entries(adminDoc.accounts || {})) {
      const matchSock = list.find(s => accountOf(s) === acctKey) || list[0] || origSock;
      for (const ch of (acctData.channels || [])) {
        if (ch && ch.jid && ch.jid !== excludeJid) {
          const rec = ensureChannel(ch.jid, 'saved');
          if (ch.name && !rec.name) rec.name = ch.name;
          if (ch.link && !rec.link) rec.link = ch.link;
          if (!cand.has(rec.jid)) {
            cand.set(rec.jid, [{ s: matchSock, a: acctKey, rec, owner: 1 }]);
          }
        }
      }
    }
  }

  // Also include any ARC channels that belong to active sessions
  try {
    const arcFile = path.join(__dirname, '..', 'data', 'channel_arc.json');
    if (fs.existsSync(arcFile)) {
      const arcDoc = JSON.parse(fs.readFileSync(arcFile, 'utf8'));
      if (arcDoc?.channels) {
        for (const [chJid, chInfo] of Object.entries(arcDoc.channels)) {
          if (chJid && chJid.endsWith('@newsletter') && chJid !== excludeJid) {
            const rec = ensureChannel(chJid, 'arc');
            if (rec) {
              if (chInfo.name && !rec.name) rec.name = chInfo.name;
              if (chInfo.invite && !rec.invite) rec.invite = chInfo.invite;
              if (!cand.has(rec.jid)) {
                const bestSock = list[0] || origSock;
                if (bestSock) {
                  cand.set(rec.jid, [{ s: bestSock, a: accountOf(bestSock), rec, owner: 1 }]);
                }
              }
            }
          }
        }
      }
    }
  } catch {}

  const load_ = new Map(), perSession = new Map();
  let shared = 0;
  for (const [, arr] of [...cand.entries()].sort((x, y) => x[1].length - y[1].length)) { // scarcest channels first
    if (arr.length > 1) shared++;
    arr.sort((p, q) => (q.owner - p.owner) || ((load_.get(p.a) || 0) - (load_.get(q.a) || 0)));
    const pick = arr[0];
    const altSocks = arr.slice(1).map(x => x.s);
    load_.set(pick.a, (load_.get(pick.a) || 0) + 1);
    if (!perSession.has(pick.a)) perSession.set(pick.a, []);
    perSession.get(pick.a).push({ ...pick.rec, _sock: pick.s, _altSocks: altSocks });
  }
  const dests = [];
  for (const s of list) for (const d of perSession.get(accountOf(s)) || []) dests.push(d); // session by session
  return { dests, sessions, channels: cand.size, shared, problems };
}

/** Registry entry for an explicit target (created if unknown). */
async function targetRecord(sock, jid) {
  const rec = ensureChannel(jid, 'manual');
  return rec;
}

// ---------------------------------------------------------------------------
// Saved List B ("custom_channels_b.json") + Cross-Cluster Discovery & Planner
// ---------------------------------------------------------------------------
function readListB() {
  try {
    if (fs.existsSync(LIST_B_FILE)) {
      const o = JSON.parse(fs.readFileSync(LIST_B_FILE, 'utf8'));
      if (o && Array.isArray(o.channels)) return o;
    }
  } catch {}
  return { v: 1, updatedAt: null, channels: [] };
}

async function readListBWithCloudFallback() {
  const local = readListB();
  if (local.channels.length > 0) return local;
  try {
    const mongoSync = require('./mongoSync');
    if (typeof mongoSync.pullFromMongo === 'function') {
      const cloud = await mongoSync.pullFromMongo('custom_channels_b');
      if (cloud && Array.isArray(cloud.channels) && cloud.channels.length > 0) {
        saveListB(cloud, { skipMongoPush: true });
        return cloud;
      }
    }
  } catch {}
  return local;
}

function saveListB(doc, { skipMongoPush = false } = {}) {
  load();
  const seen = new Set();
  const cleanChannels = [];
  for (const ch of (doc?.channels || [])) {
    const jid = String(ch?.jid || '').trim().toLowerCase();
    if (!isNewsletterJid(jid) || seen.has(jid)) continue;
    seen.add(jid);
    cleanChannels.push({
      jid,
      name: ch.name || jid,
      link: ch.link || null,
      role: ch.role || 'ADMIN',
      account: ch.account || null,
      nodeId: ch.nodeId || 'local',
      nodeUrl: ch.nodeUrl || '',
      followers: ch.followers ?? null,
      addedAt: ch.addedAt || new Date().toISOString()
    });
  }
  const out = { v: 1, updatedAt: new Date().toISOString(), channels: cleanChannels };
  const tmp = `${LIST_B_FILE}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, LIST_B_FILE);
    if (!skipMongoPush) {
      try {
        const mongoSync = require('./mongoSync');
        if (typeof mongoSync.pushToMongoImmediate === 'function') {
          mongoSync.pushToMongoImmediate('custom_channels_b', out);
        }
      } catch (_) {}
    }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    console.error('[channelHub] saveListB error:', e.message);
  }
  return out;
}

async function addToListB(items = []) {
  const cur = await readListBWithCloudFallback();
  const map = new Map((cur.channels || []).map((c) => [String(c.jid).toLowerCase(), c]));
  let added = 0, updated = 0;
  for (const item of items) {
    const jid = String(item?.jid || '').trim().toLowerCase();
    if (!isNewsletterJid(jid)) continue;
    const prev = map.get(jid);
    if (!prev) {
      added++;
      map.set(jid, { ...item, jid, addedAt: new Date().toISOString() });
    } else {
      updated++;
      map.set(jid, {
        ...prev,
        name: item.name && item.name !== jid ? item.name : prev.name,
        link: item.link || prev.link,
        role: item.role || prev.role,
        account: item.account || prev.account,
        nodeId: item.nodeId || prev.nodeId,
        nodeUrl: item.nodeUrl || prev.nodeUrl,
        followers: item.followers ?? prev.followers
      });
    }
  }
  const saved = saveListB({ channels: Array.from(map.values()) });
  return { added, updated, total: saved.channels.length, channels: saved.channels };
}

async function removeFromListB(jids = []) {
  const cur = await readListBWithCloudFallback();
  const rmSet = new Set(jids.map((j) => String(j || '').trim().toLowerCase()).filter(Boolean));
  const before = cur.channels.length;
  const kept = cur.channels.filter((c) => !rmSet.has(String(c.jid).toLowerCase()));
  const saved = saveListB({ channels: kept });
  return { removed: before - kept.length, total: saved.channels.length, channels: saved.channels };
}

function clearListB() {
  const saved = saveListB({ channels: [] });
  return { cleared: true, total: saved.channels.length };
}

let scanCatalogMem = [];
function saveScanCatalog(channels = []) {
  scanCatalogMem = channels;
  try {
    const tmp = `${SCAN_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), channels }, null, 2));
    fs.renameSync(tmp, SCAN_FILE);
  } catch (_) {}
}
function readScanCatalog() {
  if (scanCatalogMem.length > 0) return scanCatalogMem;
  try {
    if (fs.existsSync(SCAN_FILE)) {
      const o = JSON.parse(fs.readFileSync(SCAN_FILE, 'utf8'));
      if (Array.isArray(o?.channels)) {
        scanCatalogMem = o.channels;
        return o.channels;
      }
    }
  } catch {}
  return [];
}

/**
 * Discovers ALL Owner/Admin channels across BOTH local Main Bot sessions AND remote Main + Mini cluster nodes.
 * Returns deduplicated indexed channels (#1..#N) with links + owning session numbers, plus session breakdown.
 */
async function collectUnifiedAdminChannels(origSock, { force = false, includeRemote = true } = {}) {
  load();
  const channelMap = new Map();
  const upsertEntry = (raw) => {
    const jid = String(raw?.jid || '').trim().toLowerCase();
    if (!isNewsletterJid(jid)) return;
    const rec = ensureChannel(jid, 'discovered');
    if (raw.name && raw.name !== jid) rec.name = raw.name;
    if (raw.link) {
      const code = String(raw.link).split('/channel/')[1]?.split('/')[0]?.split('?')[0];
      if (code && !rec.invite) rec.invite = code;
    }
    if (raw.followers != null) rec.subscribers = Number(raw.followers);

    let entry = channelMap.get(jid);
    if (!entry) {
      entry = {
        jid,
        name: (raw.name && raw.name !== jid ? raw.name : rec.name) || jid,
        link: raw.link || channelLink(rec) || null,
        followers: raw.followers ?? rec.subscribers ?? null,
        sessions: []
      };
      channelMap.set(jid, entry);
    } else {
      if (raw.name && raw.name !== jid && (entry.name === jid || entry.name === 'Unnamed')) entry.name = raw.name;
      if (!entry.link && (raw.link || channelLink(rec))) entry.link = raw.link || channelLink(rec);
      if (entry.followers == null && raw.followers != null) entry.followers = Number(raw.followers);
    }

    const acct = String(raw.account || '').replace(/\D/g, '');
    if (acct) {
      const role = String(raw.role || 'ADMIN').toUpperCase();
      const nodeId = raw.nodeId || 'local';
      const nodeUrl = raw.nodeUrl || '';
      const isLocal = Boolean(raw.isLocal);
      const existingSess = entry.sessions.find((s) => s.account === acct && s.isLocal === isLocal && s.nodeUrl === nodeUrl);
      if (!existingSess) {
        entry.sessions.push({ account: acct, role, nodeId, nodeUrl, isLocal });
      } else if (role === 'OWNER') {
        existingSess.role = 'OWNER';
      }
    }
  };

  // 1) Local sessions (Main Bot current server)
  const localData = await collectAllSessions(origSock, { force });
  for (const row of (localData.rows || [])) {
    for (const ch of (row.channels || [])) {
      upsertEntry({
        jid: ch.jid,
        name: ch.name,
        link: ch.link,
        followers: ch.followers,
        role: ch.role,
        account: row.account,
        nodeId: 'local',
        nodeUrl: '',
        isLocal: true
      });
    }
  }

  // Also include saved my_admin_channels.json entries matching active local sockets if localData skipped any
  let remoteErrors = [];
  let remoteNodeCount = 0;
  if (includeRemote) {
    try {
      const clusterSync = require('./clusterSync');
      if (typeof clusterSync.collectRemoteClusterAdminChannels === 'function') {
        const rem = await clusterSync.collectRemoteClusterAdminChannels({ force });
        remoteNodeCount = (rem.nodeResults || []).length;
        remoteErrors = rem.errors || [];
        for (const nr of (rem.nodeResults || [])) {
          for (const ch of (nr.channels || [])) {
            upsertEntry({
              jid: ch.jid,
              name: ch.name,
              link: ch.link,
              followers: ch.followers,
              role: ch.role,
              account: ch.account,
              nodeId: nr.nodeId || ch.nodeId || 'cluster',
              nodeUrl: nr.nodeUrl || ch.nodeUrl || '',
              isLocal: false
            });
          }
        }
      }
    } catch (_) {}
  }

  // Fill any missing links locally using any open socket
  const allOpenLocal = (() => {
    try { return (globalThis.ProBoySessionManager?.getActiveSocks?.() || []).filter(isOpen); } catch { return []; }
  })();
  if (origSock && isOpen(origSock) && !allOpenLocal.includes(origSock)) allOpenLocal.unshift(origSock);
  let linkFetches = 0;
  for (const entry of channelMap.values()) {
    if (!entry.link && allOpenLocal[0] && linkFetches < 20) {
      linkFetches++;
      try {
        const meta = parseMeta(await allOpenLocal[0].newsletterMetadata('jid', entry.jid));
        if (meta?.invite) entry.link = `https://whatsapp.com/channel/${meta.invite}`;
        if (meta?.name && (entry.name === entry.jid || entry.name === 'Unnamed')) entry.name = meta.name;
        if (entry.followers == null && meta?.subscribers != null) entry.followers = meta.subscribers;
      } catch (_) {}
    }
    entry.sessions.sort((a, b) => (b.role === 'OWNER' ? 1 : 0) - (a.role === 'OWNER' ? 1 : 0) || (b.isLocal ? 1 : 0) - (a.isLocal ? 1 : 0));
  }

  const channels = Array.from(channelMap.values())
    .sort((a, b) => (b.followers ?? -1) - (a.followers ?? -1) || String(a.name).localeCompare(String(b.name)))
    .map((ch, idx) => ({ index: idx + 1, ...ch }));

  saveScanCatalog(channels);

  return {
    channels,
    localSessions: (localData.rows || []).length,
    remoteNodesResponding: remoteNodeCount,
    problems: localData.problems || [],
    remoteErrorsCount: remoteErrors.length
  };
}

/**
 * Plans forwarding ONLY across Saved List B channels, resolving either local paired sessions
 * or remote Main/Mini cluster worker sessions that are OWNER/ADMIN of each List B channel.
 */
async function planListBSessions(origSock, { excludeJid = null, forceLive = false } = {}) {
  const listB = await readListBWithCloudFallback();
  const savedItems = (listB.channels || []).filter((c) => c?.jid && c.jid !== excludeJid);
  if (!savedItems.length) {
    return { listBCount: 0, dests: [], missing: [], localCount: 0, remoteCount: 0 };
  }

  // 1) Collect local open sockets + saved/live admin map
  const localPlan = await planAllSessions(origSock, { excludeJid, forceLive });
  const localByJid = new Map();
  for (const d of (localPlan.dests || [])) {
    localByJid.set(String(d.jid).toLowerCase(), d);
  }

  // 2) Check scan catalog first; if any List B channel is missing from local, refresh cross-cluster map
  const catalogByJid = new Map();
  for (const item of readScanCatalog()) {
    catalogByJid.set(String(item.jid).toLowerCase(), item);
  }

  const missingLocally = savedItems.filter((s) => !localByJid.has(String(s.jid).toLowerCase()));
  if (missingLocally.length > 0 && (forceLive || catalogByJid.size === 0 || missingLocally.some((m) => !catalogByJid.get(m.jid)?.sessions?.some((x) => !x.isLocal && x.nodeUrl)))) {
    const unified = await collectUnifiedAdminChannels(origSock, { force: forceLive, includeRemote: true });
    catalogByJid.clear();
    for (const ch of unified.channels) {
      catalogByJid.set(String(ch.jid).toLowerCase(), ch);
    }
  }

  const dests = [];
  const missing = [];
  let localCount = 0;
  let remoteCount = 0;

  for (const item of savedItems) {
    const jid = String(item.jid).toLowerCase();
    const localHit = localByJid.get(jid);
    if (localHit) {
      localCount++;
      dests.push({
        ...localHit,
        name: (localHit.name && localHit.name !== jid) ? localHit.name : (item.name || jid),
        _isRemote: false
      });
      continue;
    }

    // Try remote Main/Mini session from unified catalog OR saved item metadata
    const cat = catalogByJid.get(jid);
    const remoteSessions = (cat?.sessions || []).filter((s) => !s.isLocal && s.nodeUrl);
    if (remoteSessions.length > 0) {
      remoteCount++;
      const primary = remoteSessions[0];
      dests.push({
        jid,
        name: (cat?.name && cat.name !== jid) ? cat.name : (item.name || jid),
        _isRemote: true,
        _remoteNodeUrl: primary.nodeUrl,
        _remoteNodeId: primary.nodeId,
        _remoteAccount: primary.account,
        _remoteAlts: remoteSessions.slice(1)
      });
      continue;
    }

    if (item.nodeUrl) {
      remoteCount++;
      dests.push({
        jid,
        name: item.name || jid,
        _isRemote: true,
        _remoteNodeUrl: item.nodeUrl,
        _remoteNodeId: item.nodeId || 'cluster',
        _remoteAccount: item.account || null,
        _remoteAlts: []
      });
      continue;
    }

    // Final local fallback check on origSock (in case user added by link directly and sock admins it)
    const rec = ensureChannel(jid, 'listB');
    if (item.name && (!rec.name || rec.name === jid)) rec.name = item.name;
    const allLocalSocks = (() => {
      const arr = [];
      if (origSock && isOpen(origSock)) arr.push(origSock);
      try { for (const s of globalThis.ProBoySessionManager?.getActiveSocks?.() || []) if (isOpen(s) && !arr.includes(s)) arr.push(s); } catch {}
      return arr;
    })();
    let matchedLocalSock = null;
    for (const s of allLocalSocks) {
      const v = await verifyChannel(s, jid, { force: false }).catch(() => null);
      if (v?.ok && isAdminFor(v.rec, s)) {
        matchedLocalSock = s;
        break;
      }
    }
    if (matchedLocalSock) {
      localCount++;
      dests.push({ ...rec, _sock: matchedLocalSock, _altSocks: [], _isRemote: false });
    } else {
      missing.push({ jid, name: item.name || jid, reason: 'Koi paired Main/Mini session abhi is channel par Owner/Admin detect nahi hua' });
    }
  }

  return { listBCount: savedItems.length, dests, missing, localCount, remoteCount };
}

/**
 * Forwards to List B destinations across BOTH local sockets and remote Main/Mini cluster nodes,
 * preserving deduplication, pacing, and progress tracking.
 */
async function forwardToListB(origSock, post, file, dests, { force = false, delayMs = null, onProgress, fwd = null, shouldStop = null } = {}) {
  load();
  const hash = fingerprint(post, file);
  const result = { hash, sent: [], skipped: [], failed: [] };
  if (forwardLocks.has(hash)) { result.busy = true; return result; }
  forwardLocks.add(hash);

  const remoteItems = dests.filter((d) => d._isRemote);
  let mediaBase64 = null;
  if (file && remoteItems.length > 0) {
    try {
      const stat = fs.statSync(file);
      if (stat.size <= 16 * MB) {
        mediaBase64 = fs.readFileSync(file).toString('base64');
      }
    } catch (_) {}
  }

  try {
    const S = cfg();
    const history = (state.forwarded[hash] = state.forwarded[hash] || { at: Date.now(), sent: [] });
    let attempted = false;
    let prevAcct = null;
    const clusterSync = require('./clusterSync');

    const mediaTypeReverse = {
      imageMessage: 'image',
      videoMessage: 'video',
      audioMessage: 'audio',
      documentMessage: 'document',
      stickerMessage: 'sticker'
    };

    for (const item of dests) {
      const rec = { jid: item.jid, name: item.name || item.jid };
      if (shouldStop && shouldStop()) { result.stopped = true; break; }
      if (!force && history.sent.includes(rec.jid)) {
        result.skipped.push({ rec, reason: 'already sent earlier (use --force to resend)' });
        continue;
      }

      const acctLabel = item._isRemote
        ? (item._remoteAccount || item._remoteNodeId || 'remote')
        : accountOf(item._sock || origSock);

      if (attempted) {
        let d = delayMs != null ? delayMs : randDelay();
        if (delayMs == null && acctLabel !== prevAcct) d += randBetween(S.sessionGapMin, S.sessionGapMax);
        await sleep(d);
        if (shouldStop && shouldStop()) { result.stopped = true; break; }
      }
      attempted = true;
      prevAcct = acctLabel;

      if (!item._isRemote) {
        const sk = item._sock || origSock;
        if (!isOpen(sk)) {
          result.failed.push({ rec, acct: acctLabel, reason: 'local session offline' });
          continue;
        }
        try {
          let r = await withTimeout(postToChannel(sk, rec.jid, post, file, { fwd }), 240000, 'send');
          if (!r.ok && Array.isArray(item._altSocks)) {
            for (const altSock of item._altSocks) {
              if (isOpen(altSock)) {
                const altR = await withTimeout(postToChannel(altSock, rec.jid, post, file, { fwd }), 240000, 'send').catch(() => null);
                if (altR?.ok) { r = altR; break; }
              }
            }
          }
          if (r.ok) {
            capUse(acctLabel);
            history.sent.push(rec.jid); history.at = Date.now(); markDirty();
            result.sent.push({ ...rec, _delivery: r.delivery, _serverId: r.serverId || null, _acct: `${acctLabel} (Main)` });
          } else {
            result.failed.push({ rec, acct: acctLabel, reason: r.error || 'failed' });
          }
        } catch (e) {
          result.failed.push({ rec, acct: acctLabel, reason: String(e?.message || e).slice(0, 120) });
        }
      } else {
        const remotePayload = {
          targetJid: rec.jid,
          postType: post.type,
          text: post.text || '',
          caption: post.caption || '',
          mediaType: mediaTypeReverse[post.type] || null,
          mediaBase64: mediaTypeReverse[post.type] ? mediaBase64 : null,
          mimetype: post.mime || undefined,
          fileName: post.fileName || undefined,
          ptt: Boolean(post.ptt),
          gif: Boolean(post.gif),
          fwdInfo: fwd || null,
          accountHint: item._remoteAccount || undefined
        };

        const candidates = [
          { nodeUrl: item._remoteNodeUrl, nodeId: item._remoteNodeId, account: item._remoteAccount },
          ...(Array.isArray(item._remoteAlts) ? item._remoteAlts : [])
        ];
        let remoteOk = null;
        let lastErr = 'Remote forward failed';
        for (const cand of candidates.slice(0, 3)) {
          if (!cand?.nodeUrl) continue;
          const resRem = await clusterSync.dispatchRemoteSingleForward(cand.nodeUrl, {
            ...remotePayload,
            accountHint: cand.account || undefined
          });
          if (resRem?.ok) {
            remoteOk = resRem;
            break;
          }
          lastErr = resRem?.error || lastErr;
        }
        if (remoteOk) {
          const usedAcct = remoteOk.account || acctLabel;
          history.sent.push(rec.jid); history.at = Date.now(); markDirty();
          result.sent.push({
            ...rec,
            _delivery: 'confirmed',
            _serverId: remoteOk.serverId || remoteOk.messageId || null,
            _acct: `${usedAcct} (${remoteOk.nodeId || item._remoteNodeId || 'Cluster'})`
          });
        } else {
          result.failed.push({ rec, acct: `${acctLabel} (${item._remoteNodeId || 'Cluster'})`, reason: lastErr });
        }
      }

      if (onProgress) { try { onProgress(result); } catch {} }
    }
  } finally {
    forwardLocks.delete(hash);
    markDirty();
  }
  return result;
}

function status() {
  load();
  const chans = listChannels();
  return { channels: chans.length, admin: chans.filter(hasAnyAdmin).length, cachedPosts: Object.values(state.posts).reduce((a, p) => a + Object.keys(p).length, 0), polling: !!pollTimer, lastPoll, deleteLog: state.deleteLog.slice(-10), pollMs: cfg().pollMs };
}

process.on('exit', () => { try { flush(); } catch { /* ignore */ } });

module.exports = {
  // registry
  ensureChannel, getChannel, removeChannel, listChannels, verifyChannel, parseMeta, roleFor, isAdminFor, hasAnyAdmin, ADMIN_ROLES,
  channelLink, postLink, parseChannelLink, resolveInvite, accountOf,
  // content
  unwrap, describeContent, saveMedia, buildSendContent, fingerprint,
  // observe / fetch / poll
  observe, parseFetched, fetchRecent, getPostById, cachePost, ensurePoller, pollOnce, registerSock,
  // delete log
  reportChannelDelete, resolveLogJid,
  // forwarding & List B
  eligibleDestinations, forwardToChannels, planAllSessions, randDelay, capLeft, targetRecord, postToChannel, uploadNewsletterMedia, buildNewsletterMessage, sendNewsletterRaw,
  readListB: readListBWithCloudFallback, addToListB, removeFromListB, clearListB, saveScanCatalog, readScanCatalog, collectUnifiedAdminChannels, planListBSessions, forwardToListB,
  // live list from WhatsApp + separate owner/admin file
  fetchSubscribed, syncMyChannels, syncAllSessions, collectAllSessions, fillFollowers, isAllSessionsUser, allSessionsNumber, savedAdminFor, savedAccounts, scheduleAutoSync, readAdminFile, ADMIN_FILE, LIST_B_FILE, isOpen,
  // misc
  status, flush, pruneAll, _state: () => state, _reset: () => { loaded = false; state = { v: 1, channels: {}, posts: {}, deleted: {}, forwarded: {}, deleteLog: [], fwdCount: {} }; }
};
