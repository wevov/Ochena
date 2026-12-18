/**
 * Ochena - Full Working Chat Server
 *
 * Based on the public.zip backend (Socket.IO + WebRTC matchmaking),
 * serving the Ochena front-end from /public.
 *
 * Features:
 *  - Static hosting for all Ochena pages (index, help, terms, privacy, etc.)
 *  - Socket.IO real-time signaling
 *  - Random matchmaking by interests + country
 *  - Matchmaking scope from the gate screen: Worldwide or Only Bangladesh
 *    (matchCountry="BD": both sides must be connected from Bangladesh)
 *  - Stranger's country sent with each match ("partner" event): the header
 *    shows a flag pill when the two people are in different countries
 *  - WebRTC peer-to-peer video/audio relay
 *  - Text chat + binary file transfer between matched strangers
 *  - Online user count broadcast
 *  - IP-based country detection (CDN country header first, then ipapi.co +
 *    ipinfo.io + ipwho.is fallbacks)
 *  - Friends ("Not strangers anymore?"): after 10 text messages from EACH
 *    side both get the offer; both must say yes. Friend ids are random
 *    12-hex device ids (no phone numbers, no profiles, no names shared).
 *    The name you give a friend stays on your phone only. Friends see each
 *    other's online status and can invite each other to chat again. A friend
 *    can be removed anytime; Report ends the friendship instantly and for
 *    good. Block suspends it (no invites, no status, no matching) and lifts
 *    with an unblock, which brings the friendship back on both terms.
 *    Friendships and blocks survive a server restart (data.json).
 *  - Server-side block list: a blocked stranger is never matched with you
 *    again. Reports store the last 50 messages of the chat for review
 *    (reports.log) - normal chats are never stored.
 *  - Message editing (Messenger-style): an edited text is relayed to the
 *    partner; both bubbles show the new text with an "edited" marker.
 *  - Friends' conversation history: chats between FRIENDS are archived (a
 *    stranger chat that turns into a friendship is archived the moment both
 *    say yes) and shown above every new chat between the two. Stranger
 *    chats are never stored. Edits update the archive.
 */

const express = require('express');
const fetch = require('node-fetch');
const crypto = require('crypto');   // friends backup-code generation
const path = require('path');
const app = express();
const http = require('http').createServer(app);

// Socket.IO with increased buffer size for video file transfers
const io = require('socket.io')(http, {
  maxHttpBufferSize: 1e8, // 100 MB
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

// Serve all Ochena static front-end files
app.use(express.static(path.join(__dirname, 'public'), {
  index: 'index.html',
  extensions: ['html']
}));

// Friendly 404 fallback to home for unknown .html routes (keeps nav links working)
app.use((req, res, next) => {
  if (req.method === 'GET' && path.extname(req.path) === '.html') {
    const candidate = path.join(__dirname, 'public', req.path);
    const fs = require('fs');
    if (!fs.existsSync(candidate)) {
      return res.sendFile(path.join(__dirname, 'public', 'index.html'));
    }
  }
  next();
});

// ------------------------------------------------------------------
// Matchmaking state
// ------------------------------------------------------------------
let waitingUsers = [];
let onlineUsers = 0;

// ------------------------------------------------------------------
// Friends ("Not strangers anymore?") - server side
//
// Privacy model (mirrors twostrangers.bd):
//   - Every browser generates a random 12-hex DEVICE id (kept in
//     localStorage). That id is the only thing the server ever learns
//     about a person: no phone number, no profile, no name.
//   - A friendship is just a pair of device ids. The names people give
//     their friends never leave the phone (localStorage only).
//   - The offer ("Not strangers anymore?") is shown to both only after
//     each side sent 10 text messages in that chat, and only once per
//     chat. BOTH must say yes; nothing happens otherwise.
//   - Friends can see each other's online status (on / in a chat / off)
//     and invite each other to a new chat. One invite at a time, with a
//     30 s timeout and a rate limit.
//   - Removing a friend or reporting them ends the friendship instantly on
//     both sides (Report is final). Blocking a friend SUSPENDS the friendship
//     (the pair stays on record) and stops matching; the blocker can unblock
//     later, which restores the friendship. Blocking a stranger is final.
// ------------------------------------------------------------------
const fs = require('fs');

const FR_MSGS_NEEDED = 10;      // clean text messages from EACH side before the offer
const FR_INVITE_TTL = 35000;    // a pending invite dies after 35 s (client gives up at 30 s)
const FR_INVITE_WINDOW = 120000;// rate limit window for outgoing invites
const FR_INVITE_MAX = 3;        // max outgoing invites per window
const FR_PAIR_TTL = 90 * 24 * 3600 * 1000;  // a friendship unused for 90 days expires

// Test-harness switch: when ALLOW_CLIENT_GEO=1, a socket client may declare its
// own country via setInterests({ location }) — used only by the test bots to
// simulate people in Bangladesh / Hong Kong / etc. In production (default) the
// client-supplied location is IGNORED: every visitor's country comes from the
// server's own detection (CDN country header or IP lookup), so nobody can fake
// their way into the "Only Bangladesh" pool from the browser console.
const ALLOW_CLIENT_GEO = process.env.ALLOW_CLIENT_GEO === '1';
// data.json / reports.log live in $DATA_DIR when the host provides one
// (ZCode Sites, Render disks) so friendships, blocks and history survive
// restarts; locally they sit next to server.js.
const DATA_DIR = process.env.DATA_DIR || __dirname;
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { /* unwritable: memory only */ }
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const REPORTS_FILE = path.join(DATA_DIR, 'reports.log');

const deviceSockets = new Map();   // deviceId -> Set<socket> (a phone can have several tabs)
const pendingInvites = new Map();  // targetId -> { fromId, at } (one incoming invite per target)
const inviteTimes = new Map();     // fromId -> [timestamps] for rate limiting

/** Friendships: Map<"a|b"> (sorted pair) -> last chat timestamp. */
let friendPairs = new Map();
/** Blocks: deviceId -> Set<deviceId I blocked>. */
let blockLists = new Map();
/** Friends' conversation history: Map<pairKey -> [{ f: fromDeviceId, x: text, t: at, e?: 1, i?: msgId }]>.
 *  Only chats between FRIENDS are archived (a chat that turns two strangers
 *  into friends is backfilled the moment both say yes). Stranger chats are
 *  never stored. Capped at the last HIST_MAX messages per pair. */
const HIST_MAX = 300;
let histPairs = new Map();
function histOf(a, b) {
  const k = pairKey(a, b);
  let arr = histPairs.get(k);
  if (!arr) { arr = []; histPairs.set(k, arr); }
  return arr;
}
function histAdd(a, b, entry) {
  const arr = histOf(a, b);
  arr.push(entry);
  if (arr.length > HIST_MAX) arr.splice(0, arr.length - HIST_MAX);
  saveData();
}

function validDeviceId(id) {
  return /^[0-9a-f]{12}$/.test(String(id || '').toLowerCase());
}
/** Client message ids ("m12-abc34"): relayed verbatim, never trusted beyond shape. */
function validMsgId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(id);
}
function pairKey(a, b) { return [a, b].sort().join('|'); }
function areFriends(a, b) {
  if (!a || !b) return false;
  // A block suspends the friendship: the pair stays on record (so an unblock
  // can bring it back), but it is not usable — no invites, no status, no offers.
  if (isBlocked(a, b) || isBlocked(b, a)) return false;
  return friendPairs.has(pairKey(a, b));
}
function addFriendship(a, b) {
  friendPairs.set(pairKey(a, b), Date.now());
  saveData();
}
function removeFriendship(a, b) {
  const key = pairKey(a, b);
  histPairs.delete(key);   // their conversation history ends with the friendship
  const had = friendPairs.delete(key);
  if (had) saveData();
  return had;
}
function blockedSet(id) {
  let s = blockLists.get(id);
  if (!s) { s = new Set(); blockLists.set(id, s); }
  return s;
}
function isBlocked(a, b) {
  // a blocked b?
  const s = blockLists.get(a);
  return !!(s && s.has(b));
}

/* ------------------------------------------------------------------
 * Friends backup code ("Keep your friends safe").
 * Friends live in the browser's localStorage; a backup code is the way
 * to carry them to a new phone or browser. The code is a random
 * 28-character key; the vault it opens holds the device id, the
 * friends list and the blocked list (with the nicknames this person
 * gave them). Whoever holds the code can restore that identity — that
 * is the whole point, so clients warn never to share it. Vaults that
 * nobody syncs for 120 days are dropped.
 * ------------------------------------------------------------------ */
const vaults = new Map();     // normalized code -> { uid, fr, bl, at }
const VAULT_TTL = 120 * 24 * 3600 * 1000;
const VAULT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  // no I L O 0 1
const VAULT_RE = /^[A-Z0-9]{28}$/;

function normVaultCode(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

function newVaultCode() {
  let code;
  do {
    const b = crypto.randomBytes(28);
    code = Array.from(b, x => VAULT_ALPHABET[x % VAULT_ALPHABET.length]).join('');
  } while (vaults.has(code));
  return code;
}

/* One vault list entry: a 12-hex friend id plus the nickname (max 20,
 * no control chars or tags) and when they were added. */
function cleanVaultList(a) {
  if (!Array.isArray(a)) return [];
  const out = [];
  for (const x of a.slice(0, 20)) {
    const id = String(x && x.id || '').toLowerCase();
    if (!validDeviceId(id)) continue;
    const n = String(x && x.n || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    out.push({ id: id, n: n || 'Friend', at: Number(x && x.at) || 0 });
  }
  return out;
}

function loadData() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (Array.isArray(raw.friends)) {
      const now = Date.now();
      raw.friends.forEach(p => {
        if (Array.isArray(p) && p.length >= 2 && validDeviceId(p[0]) && validDeviceId(p[1])) {
          const at = Number(p[2]) || now;
          if (now - at < FR_PAIR_TTL) friendPairs.set(pairKey(p[0], p[1]), at);
        }
      });
    }
    if (raw.blocks && typeof raw.blocks === 'object') {
      for (const [k, list] of Object.entries(raw.blocks)) {
        if (!validDeviceId(k) || !Array.isArray(list)) continue;
        const s = new Set(list.filter(validDeviceId));
        if (s.size) blockLists.set(k, s);
      }
    }
    if (raw.hist && typeof raw.hist === 'object') {
      for (const [k, arr] of Object.entries(raw.hist)) {
        if (!Array.isArray(arr)) continue;
        const clean = arr.filter(e => e && validDeviceId(e.f) && typeof e.x === 'string').slice(-HIST_MAX)
          .map(e => ({ f: e.f, x: String(e.x).slice(0, 500), t: Number(e.t) || 0, e: e.e ? 1 : 0, i: validMsgId(e.i) ? e.i : undefined }));
        if (clean.length) histPairs.set(k, clean);
      }
    }
    if (Array.isArray(raw.vaults)) {
      const now = Date.now();
      raw.vaults.forEach(v => {
        const code = normVaultCode(v && v.code);
        const uid = String(v && v.uid || '').toLowerCase();
        if (VAULT_RE.test(code) && validDeviceId(uid) && now - (Number(v.at) || 0) < VAULT_TTL) {
          vaults.set(code, { uid: uid, fr: cleanVaultList(v.fr), bl: cleanVaultList(v.bl), at: Number(v.at) || now });
        }
      });
    }
    console.log(`Loaded ${friendPairs.size} friendships, ${blockLists.size} block lists, ${histPairs.size} friend histories, ${vaults.size} backup vaults from data.json`);
  } catch (e) {
    /* first boot: no data yet */
  }
}
let saveTimer = null;
function saveData() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data = {
      friends: Array.from(friendPairs.entries()).map(([k, at]) => [...k.split('|'), at]),
      blocks: {},
      hist: {}
    };
    for (const [k, s] of blockLists.entries()) data.blocks[k] = Array.from(s);
    for (const [k, arr] of histPairs.entries()) if (arr.length) data.hist[k] = arr;
    if (vaults.size) {
      data.vaults = [];
      for (const [code, v] of vaults.entries()) data.vaults.push({ code: code, uid: v.uid, fr: v.fr, bl: v.bl, at: v.at });
    }
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(data)); } catch (e) { console.warn('data.json write failed:', e.message); }
  }, 150);
}
loadData();

// Expire friendships nobody used for 90 days (checked once an hour).
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [k, at] of friendPairs.entries()) {
    if (now - at > FR_PAIR_TTL) { friendPairs.delete(k); histPairs.delete(k); changed = true; }
  }
  for (const [code, v] of vaults.entries()) {
    if (now - v.at > VAULT_TTL) { vaults.delete(code); changed = true; }
  }
  if (changed) saveData();
}, 3600 * 1000).unref();

function registerDevice(socket, id) {
  id = String(id || '').toLowerCase();
  if (!validDeviceId(id)) return;
  // Restoring a friends backup code switches this tab to another device id:
  // leave the old id's socket set first so statuses follow the new id.
  if (socket.deviceId && socket.deviceId !== id) {
    const old = deviceSockets.get(socket.deviceId);
    if (old) { old.delete(socket); if (!old.size) deviceSockets.delete(socket.deviceId); }
  }
  socket.deviceId = id;
  let set = deviceSockets.get(id);
  if (!set) { set = new Set(); deviceSockets.set(id, set); }
  set.add(socket);
}

/** on = has a live connection, busy = in a chat, off = not connected. */
function statusOf(deviceId) {
  const set = deviceSockets.get(deviceId);
  if (!set || !set.size) return 'off';
  for (const s of set) if (s.partner) return 'busy';
  return 'on';
}

function socketsOf(deviceId) {
  const set = deviceSockets.get(deviceId);
  return set && set.size ? Array.from(set) : [];
}

/** Reset per-chat counters (message count, friend-offer flags, report log). */
function resetChatState(socket) {
  socket.chatMsgs = 0;
  socket.frOffered = false;
  socket.frYes = false;
  socket.frNo = false;
  socket.chatLog = [];
}

/** Tell every tab of a device that a friendship is gone (removed / reported / blocked). */
function notifyFriendGone(whoRemoved, otherId) {
  socketsOf(otherId).forEach(s => s.emit('fr:gone', { id: whoRemoved }));
}

/** End the current partnership of a socket (used by report, block, endChat). */
function endPartnership(socket) {
  const p = socket.partner;
  if (!p) return;
  p.emit('partner-left');
  p.partner = null;
  socket.partner = null;
}

/** End any friendship between two devices and tell both sides. */
function endFriendship(a, b) {
  if (!a || !b || !areFriends(a, b)) return;
  removeFriendship(a, b);
  notifyFriendGone(a, b);
  notifyFriendGone(b, a);
}

/** Match two specific sockets (a friend invite was accepted). */
function directMatch(a, b) {
  if (!a || !b || a === b || a.partner || b.partner) return false;
  waitingUsers = waitingUsers.filter(u => u.socket.id !== a.id && u.socket.id !== b.id);
  a.partner = b;
  b.partner = a;
  resetChatState(a);
  resetChatState(b);
  a.emit('clearChat');
  b.emit('clearChat');
  const friends = !!(a.deviceId && b.deviceId);
  if (friends) {
    friendPairs.set(pairKey(a.deviceId, b.deviceId), Date.now());
    saveData();
  }
  a.emit('partner', {
    id: b.id,
    country: b.country || 'Unknown',
    countryCode: b.countryCode || 'UN',
    you: { country: a.country || 'Unknown', countryCode: a.countryCode || 'UN' },
    friend: friends ? b.deviceId : null
  });
  b.emit('partner', {
    id: a.id,
    country: a.country || 'Unknown',
    countryCode: a.countryCode || 'UN',
    you: { country: b.country || 'Unknown', countryCode: b.countryCode || 'UN' },
    friend: friends ? a.deviceId : null
  });
  console.log(`Friend chat: ${a.id} <-> ${b.id}`);
  return true;
}

/** The offer: after enough clean messages from BOTH sides, ask both once. */
function maybeFriendOffer(sender) {
  const p = sender.partner;
  if (!p || !sender.deviceId || !p.deviceId) return;
  if (sender.frOffered || p.frOffered) return;         // once per chat
  if (sender.frNo || p.frNo) return;                   // someone already said no
  if (areFriends(sender.deviceId, p.deviceId)) return; // already friends
  if (isBlocked(sender.deviceId, p.deviceId) || isBlocked(p.deviceId, sender.deviceId)) return;
  if ((sender.chatMsgs || 0) < FR_MSGS_NEEDED || (p.chatMsgs || 0) < FR_MSGS_NEEDED) return;
  sender.frOffered = true;
  p.frOffered = true;
  sender.emit('fr:offer');
  p.emit('fr:offer');
  console.log(`Friend offer in chat ${sender.id} <-> ${p.id}`);
}

/** One side said yes (fr:add from the offer card, fr:yes from the request card). */
function friendYes(socket) {
  const p = socket.partner;
  if (!p || !socket.deviceId || !p.deviceId) return;
  if (areFriends(socket.deviceId, p.deviceId)) return;
  socket.frYes = true;
  if (p.frYes) {
    // Both said yes: create the friendship, tell both sides who their friend is.
    addFriendship(socket.deviceId, p.deviceId);
    // This chat just turned two strangers into friends: archive it ("those who
    // become friends") so their history starts from the chat that made them.
    const arr = histOf(socket.deviceId, p.deviceId);
    (socket.chatLog || []).slice(-HIST_MAX).forEach(e => {
      if (!e || typeof e.x !== 'string') return;
      arr.push({ f: e.m ? socket.deviceId : p.deviceId, x: e.x, t: Date.now(), e: e.e ? 1 : 0, i: validMsgId(e.i) ? e.i : undefined });
    });
    if (arr.length > HIST_MAX) arr.splice(0, arr.length - HIST_MAX);
    saveData();
    socket.emit('fr:done', { id: p.deviceId });
    p.emit('fr:done', { id: socket.deviceId });
    console.log(`Friendship created: ${socket.deviceId} <-> ${p.deviceId}`);
  } else if (p.frNo) {
    socket.emit('fr:off');
  } else {
    socket.emit('fr:sent');
    p.emit('fr:req');
  }
}

/** Clean up invites that involve a device when it goes fully offline. */
function dropInvitesFor(deviceId) {
  // An invite TO me that I can no longer answer: tell the inviter I am offline.
  const incoming = pendingInvites.get(deviceId);
  if (incoming) {
    pendingInvites.delete(deviceId);
    socketsOf(incoming.fromId).forEach(s => s.emit('fr:decline', { id: deviceId, why: 'off' }));
  }
  // Invites I sent: cancel them on the targets' screens.
  for (const [targetId, inv] of pendingInvites.entries()) {
    if (inv.fromId === deviceId) {
      pendingInvites.delete(targetId);
      socketsOf(targetId).forEach(s => s.emit('fr:invite-cancelled', { id: deviceId }));
    }
  }
}

// Expire stale invites (client gives up at 30 s; server sweeps at 35 s).
setInterval(() => {
  const now = Date.now();
  for (const [targetId, inv] of pendingInvites.entries()) {
    if (now - inv.at > FR_INVITE_TTL) {
      pendingInvites.delete(targetId);
      socketsOf(inv.fromId).forEach(s => s.emit('fr:decline', { id: targetId, why: 'timeout' }));
      socketsOf(targetId).forEach(s => s.emit('fr:invite-cancelled', { id: inv.fromId }));
    }
  }
}, 5000).unref();

// ------------------------------------------------------------------
// Public REST endpoint: current online user count.
// The landing page (index.html) polls this via fetch('/api/online-count')
// so it can display the live "N+ online" counter WITHOUT opening a
// Socket.IO / WebSocket connection just for that number. (chat.html and
// video.html, which already have a Socket.IO connection for chat, receive
// the same value via the 'onlineCount' event.)
//
// Response: 200 OK, application/json  ->  { "online": <number> }
// ------------------------------------------------------------------
app.get('/api/online-count', (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({ online: onlineUsers });
});

// ------------------------------------------------------------------
// Friends backup code: vault sync + restore (REST, no socket needed).
//   POST /api/friends/backup   { uid, fr, bl, code? }  -> { ok, code }
//   POST /api/friends/restore { code }                 -> { ok, uid, fr, bl }
// The vault holds only what the browser already keeps: the device id,
// the friends and the blocked friends with their nicknames. Requests
// are rate-limited per IP; a wrong code just answers 404 (the keyspace
// is 28 characters, guessing is hopeless).
// ------------------------------------------------------------------
function clientIpOf(req) {
  let ip = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] ||
           (req.socket && req.socket.remoteAddress) || '';
  if (String(ip).includes(',')) ip = String(ip).split(',')[0].trim();
  return normalizeIP(ip);
}

app.use('/api/friends', express.json({ limit: '16kb' }));

const apiHits = new Map();   // key -> [timestamps] for the small per-IP limiter
function overRate(key, max, windowMs) {
  const now = Date.now();
  const hits = (apiHits.get(key) || []).filter(t => now - t < windowMs);
  apiHits.set(key, hits);
  if (hits.length >= max) return true;
  hits.push(now);
  apiHits.set(key, hits);
  return false;
}

app.post('/api/friends/backup', (req, res) => {
  if (overRate('bk:' + clientIpOf(req), 120, 10 * 60000)) return res.status(429).json({ ok: false, error: 'rate' });
  const b = req.body || {};
  const uid = String(b.uid || '').toLowerCase();
  if (!validDeviceId(uid)) return res.status(400).json({ ok: false, error: 'uid' });
  let code = normVaultCode(b.code);
  if (!VAULT_RE.test(code)) code = '';
  if (!code) code = newVaultCode();
  vaults.set(code, { uid: uid, fr: cleanVaultList(b.fr), bl: cleanVaultList(b.bl), at: Date.now() });
  saveData();
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, code: code });
});

app.post('/api/friends/restore', (req, res) => {
  if (overRate('rs:' + clientIpOf(req), 20, 10 * 60000)) return res.status(429).json({ ok: false, error: 'rate' });
  const code = normVaultCode((req.body || {}).code);
  const v = VAULT_RE.test(code) ? vaults.get(code) : null;
  if (!v) return res.status(404).json({ ok: false, error: 'notfound' });
  v.at = Date.now();   // actively used vaults stay alive
  saveData();
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, uid: v.uid, fr: v.fr, bl: v.bl });
});

function normalizeIP(ip) {
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.replace('::ffff:', '');
  return ip;
}

// ISO-3166 country name → alpha-2 code map (module-level so it can also be
// reversed for code → name lookups).
const COUNTRY_CODES = {
    'Philippines': 'PH','United States': 'US','United Kingdom': 'GB','Canada': 'CA',
    'Australia': 'AU','India': 'IN','Germany': 'DE','France': 'FR','Italy': 'IT',
    'Spain': 'ES','Netherlands': 'NL','Brazil': 'BR','Japan': 'JP','China': 'CN',
    'Russia': 'RU','Mexico': 'MX','South Korea': 'KR','Indonesia': 'ID',
    'Turkey': 'TR','Saudi Arabia': 'SA','Switzerland': 'CH','Taiwan': 'TW',
    'Belgium': 'BE','Ireland': 'IE','Israel': 'IL','Austria': 'AT','Norway': 'NO',
    'United Arab Emirates': 'AE','Nigeria': 'NG','Egypt': 'EG','South Africa': 'ZA',
    'Argentina': 'AR','Thailand': 'TH','Poland': 'PL','Malaysia': 'MY',
    'Colombia': 'CO','Chile': 'CL','Finland': 'FI','Singapore': 'SG',
    'Denmark': 'DK','Hong Kong': 'HK','Sweden': 'SE','Vietnam': 'VN',
    'Portugal': 'PT','Romania': 'RO','Czech Republic': 'CZ','New Zealand': 'NZ',
    'Peru': 'PE','Greece': 'GR','Pakistan': 'PK','Bangladesh': 'BD',
    'Hungary': 'HU','Kuwait': 'KW','Ukraine': 'UA','Iraq': 'IQ','Algeria': 'DZ',
    'Qatar': 'QA','Morocco': 'MA','Slovakia': 'SK','Ecuador': 'EC',
    'Belarus': 'BY','Angola': 'AO','Sudan': 'SD','Azerbaijan': 'AZ',
    'Ethiopia': 'ET','Kazakhstan': 'KZ','Tanzania': 'TZ','Guatemala': 'GT',
    'Bulgaria': 'BG','Serbia': 'RS','Kenya': 'KE','Croatia': 'HR',
    'Venezuela': 'VE','Uzbekistan': 'UZ','Libya': 'LY','Lebanon': 'LB',
    'Ghana': 'GH','Oman': 'OM','Mozambique': 'MZ','Panama': 'PA',
    'Nepal': 'NP','Bolivia': 'BO',"Côte d'Ivoire": 'CI','Cameroon': 'CM',
    'Uruguay': 'UY','Luxembourg': 'LU','Senegal': 'SN','Paraguay': 'PY',
    'Jordan': 'JO','El Salvador': 'SV','Costa Rica': 'CR','Bahrain': 'BH',
    'Tunisia': 'TN','Estonia': 'EE','Latvia': 'LV','Slovenia': 'SI',
    'Lithuania': 'LT','Macedonia': 'MK','Moldova': 'MD','Armenia': 'AM',
    'Albania': 'AL','Bosnia and Herzegovina': 'BA','Georgia': 'GE',
    'Mongolia': 'MN','Yemen': 'YE','Afghanistan': 'AF','Zimbabwe': 'ZW',
    'Myanmar': 'MM','Cyprus': 'CY','Honduras': 'HN','Nicaragua': 'NI',
    'Cambodia': 'KH','Laos': 'LA','Mali': 'ML','Malta': 'MT','Zambia': 'ZM',
    'Botswana': 'BW','Namibia': 'NA','Gabon': 'GA','Jamaica': 'JM',
    'Trinidad and Tobago': 'TT','Papua New Guinea': 'PG','Fiji': 'FJ',
    'Bhutan': 'BT','Guyana': 'GY','Uganda': 'UG','Gambia': 'GM',
    'Guinea': 'GN','Rwanda': 'RW','Benin': 'BJ','Burundi': 'BI',
    'Togo': 'TG','Sierra Leone': 'SL','Malawi': 'MW','Lesotho': 'LS',
    'Swaziland': 'SZ','Somalia': 'SO','Liberia': 'LR','Djibouti': 'DJ',
    'Comoros': 'KM','Cape Verde': 'CV','São Tomé and Príncipe': 'ST',
    'Seychelles': 'SC','Mauritius': 'MU','Eritrea': 'ER','Unknown': 'UN'
};

function getCountryCode(country) {
  return COUNTRY_CODES[country] || 'UN';
}

// Reverse lookup: alpha-2 code → country name (e.g. 'BD' → 'Bangladesh').
// Needed because ipinfo.io's free response only contains the ISO code.
let _codeToCountry = null;
function getCountryName(code) {
  if (!_codeToCountry) {
    _codeToCountry = {};
    for (const [name, cc] of Object.entries(COUNTRY_CODES)) _codeToCountry[cc] = name;
  }
  return _codeToCountry[code] || null;
}

// Detect client country from IP — runs in the background so it never blocks
// event-handler registration. Updates socket.country / socket.countryCode
// when it resolves. Safe to call multiple times.
async function detectCountry(socket) {
  const request = socket.request;
  let ip = request.headers['x-forwarded-for'] ||
           request.headers['x-real-ip'] ||
           request.connection.remoteAddress ||
           request.socket.remoteAddress ||
           (request.connection.socket ? request.connection.socket.remoteAddress : null);

  if (ip && ip.includes(',')) ip = ip.split(',')[0].trim();
  ip = normalizeIP(ip);

  // A CDN in front of the server (e.g. Cloudflare) already knows the visitor's
  // country and passes it in a header — the same source twostrangers.bd uses.
  // When present it wins: no third-party lookup, instant, and VPN users show
  // the VPN's country.
  const cdnCountry = String(
    request.headers['cf-ipcountry'] ||
    request.headers['x-vercel-ip-country'] ||
    request.headers['x-geo-country'] || ''
  ).trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(cdnCountry) && cdnCountry !== 'UN') {
    socket.countryCode = cdnCountry;
    socket.country = getCountryName(cdnCountry) || 'Unknown';
    console.log(`User ${socket.id} country from CDN header: ${socket.country} (${socket.countryCode})`);
    tryMatchForWaiting(socket);
    return;
  }

  let country = 'Unknown';
  let countryCode = 'UN';

  const isPrivateIP =
    !ip || ip === '127.0.0.1' || ip === '::1' ||
    ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.');

  if (isPrivateIP) {
    try {
      const publicIpRes = await fetch('https://api.ipify.org?format=json');
      const publicIpData = await publicIpRes.json();
      ip = publicIpData.ip;
    } catch (err) {
      console.error('Error fetching public IP:', err.message);
    }
  }

  // Primary: ipapi.co
  try {
    const response = await fetch(`https://ipapi.co/${ip}/json/`);
    const data = await response.json();
    if (data && !data.error) {
      country = data.country_name || 'Unknown';
      countryCode = data.country || 'UN';
    }
  } catch (e) {
    console.warn('ipapi.co failed:', e.message);
  }

  // Fallback: ipinfo.io
  // NOTE: ipinfo.io's free /json response contains ONLY the ISO alpha-2 code
  // (e.g. { country: "BD" }) — no country name. Resolve the name locally via
  // the reverse map so users see "Bangladesh" instead of the raw code "BD".
  if (country === 'Unknown') {
    try {
      const fallbackRes = await fetch(`https://ipinfo.io/${ip}/json`);
      const fallbackData = await fallbackRes.json();
      if (fallbackData && fallbackData.country) {
        countryCode = fallbackData.country || 'UN';
        country = getCountryName(countryCode) || 'Unknown';
      }
    } catch (fallbackErr) {
      console.error('ipinfo.io fallback failed:', fallbackErr.message);
    }
  }

  // Last resort: ipwho.is (free, no key, returns BOTH the country name and
  // code). Covers the case where both ipapi.co and ipinfo.io are rate-limited
  // or blocked (common on cloud/datacenter egress IPs such as Render's).
  if (country === 'Unknown') {
    try {
      const whoRes = await fetch(`https://ipwho.is/${ip}`);
      const whoData = await whoRes.json();
      if (whoData && whoData.success !== false && whoData.country_code) {
        country = whoData.country || getCountryName(whoData.country_code) || 'Unknown';
        countryCode = whoData.country_code || 'UN';
      }
    } catch (whoErr) {
      console.error('All geolocation APIs failed:', whoErr.message);
    }
  }

  // Only overwrite if the client hasn't supplied its own location meanwhile
  // and we got something better than Unknown.
  if (country !== 'Unknown' || countryCode !== 'UN') {
    if (socket.country === 'Unknown') socket.country = country;
    if (socket.countryCode === 'UN') socket.countryCode = countryCode;
  }
  console.log(`User ${socket.id} detected country: ${socket.country} (Code: ${socket.countryCode}) (IP: ${ip})`);

  // If this socket is still waiting for a partner, its now-known country may unlock
  // a match with another waiting user (e.g. "Only Bangladesh" scope).
  tryMatchForWaiting(socket);
}

// Find a partner for any combination of picks (interests and/or a campus):
// best fit first, plain users match anyone open — as usual.
// ---- match by interests (the gate picker): id + university validation ----
// The gate picker sends it: [interest ids 1..21] — any number, zero to all
// (same list as the client). Legacy/bot clients may send interests: strings.
function normInterests(data) {
  let it = [];
  if (data && Array.isArray(data.it)) {
    const ids = Array.from(new Set(data.it.map(Number)));
    it = ids.filter(n => Number.isInteger(n) && n >= 1 && n <= 21).slice(0, 21);
  } else if (data && Array.isArray(data.interests)) {
    it = data.interests
      .filter(x => typeof x === 'string' || Number.isInteger(x))
      .map(String)
      .filter(x => x.length > 0 && x.length <= 24)
      .slice(0, 21);
  }
  return it;
}
// University code: short lowercase slug. Only ever compared for equality (and
// shown to both sides only when both picked the same one), so the client's
// pick list defines the meaning; any slug is accepted but never echoed alone.
function validUni(un) {
  const u = String(un || '').toLowerCase();
  return /^[a-z]{2,10}$/.test(u) ? u : '';
}


// New optional filters (only applied when the user supplied them):
//   matchCountry — only match with partners from this country code (e.g. "BD" for the
//                  "Only Bangladesh" scope on the gate screen, "" for Worldwide)
//   identity     — this user's identity (male/female/couple/nonbinary)
//   lookingFor   — what this user wants to meet ('anyone' or a specific identity)
function findMatchingUser(socket, interests, location, filters = {}) {
  const { matchCountry, identity, lookingFor, university } = filters;

  // Filter predicate combining all user-supplied filters
  // Checks BOTH directions:
  //   - my filters must accept the candidate partner
  //   - the candidate partner's stored filters must also accept me
  // This prevents e.g. a country-filtered user ("Only Bangladesh") from being matched
  // with someone who didn't pass the filter — in either direction. Geo values are read
  // from the LIVE socket (not the queue-time snapshot): server-side country detection
  // may resolve AFTER the user was queued, and the live value is always at least as
  // fresh as the snapshot captured at setInterests time.
  const passesUserFilters = (u) => {
    if (!u || !u.socket || u.socket.id === socket.id) return false;
    // Blocked (either direction): never match these two people again.
    if (socket.deviceId && u.socket.deviceId &&
        (isBlocked(socket.deviceId, u.socket.deviceId) || isBlocked(u.socket.deviceId, socket.deviceId))) return false;
    // === My filters vs candidate ===
    // Country filter: I want a partner from matchCountry (e.g. "Only Bangladesh")
    if (matchCountry && ((u.socket.countryCode || 'UN') !== matchCountry)) return false;
    // "Looking for" filter — partner's identity must match what I want to meet
    if (lookingFor && lookingFor !== 'anyone' && u.identity && u.identity !== lookingFor) return false;
    // Mutual identity preference — partner must want my identity (or anyone)
    if (identity && u.lookingFor && u.lookingFor !== 'anyone' && u.lookingFor !== identity) return false;

    // === Candidate's filters vs me (using my socket's stored values) ===
    // Candidate wants someone from a specific country (e.g. they chose "Only Bangladesh")?
    if (u.socket.matchCountry && (socket.countryCode || 'UN') !== u.socket.matchCountry) return false;
    // Candidate wants a specific identity?
    if (u.socket && u.socket.lookingFor && u.socket.lookingFor !== 'anyone'
        && socket.identity && socket.identity !== u.socket.lookingFor) return false;
    return true;
  };

  // A waiting user who may be matched WITHOUT satisfying the picks: someone
  // who picked nothing at all, or a picker whose 8-second window already
  // expired (relaxed by the sweep below). Keeps the picker promise: "we look
  // for someone who fits your picks; if nobody does within a few seconds, you
  // meet anyone" — while a still-hopeful picker is left alone. A picker who
  // chose only a campus waits for that campus the same way.
  const openToAnyone = (u) => (!(u.interests && u.interests.length) && !u.university) || !!u.relaxed;
  const shared = (u) => (u.interests || []).some(i => interests.includes(i));
  const sameUni = (u) => !!(university && (u.university || u.socket.university) === university);
  const sameCountry = (u) => u.socket.country === socket.country;

  let partnerIndex = -1;
  if ((interests && interests.length) || university) {
    // Some picks were made — interests, a campus, or both. Try the tiers,
    // best fit first: both picks + same country, then drop the bonuses one at
    // a time, down to either one shared interest or just the same campus.
    // Every tier satisfies BOTH sides at once: a shared interest satisfies
    // whoever picked interests, the same university satisfies whoever picked
    // a campus — so nobody is handed a partner who ignores what they chose.
    const tiers = [
      u => passesUserFilters(u) && shared(u) && sameUni(u) && sameCountry(u),
      u => passesUserFilters(u) && shared(u) && sameUni(u),
      u => passesUserFilters(u) && shared(u) && sameCountry(u),
      u => passesUserFilters(u) && sameUni(u) && sameCountry(u),
      u => passesUserFilters(u) && shared(u),
      u => passesUserFilters(u) && sameUni(u)
    ];
    for (const tier of tiers) {
      partnerIndex = waitingUsers.findIndex(tier);
      if (partnerIndex !== -1) break;
    }
    // No partner who fits the picks yet: WAIT (the promise is a real try), do
    // not grab a non-matching stranger instantly. The relax sweep below opens
    // this user to anyone after the window expires.
  } else {
    // No picks at all: continue as usual. Candidates must pass both-way
    // filters AND be open to a pick-less match (see openToAnyone).
    partnerIndex = waitingUsers.findIndex(u => passesUserFilters(u) && openToAnyone(u));
  }
  return partnerIndex;
}

function createMatch(user1, user2) {
  waitingUsers = waitingUsers.filter(
    u => u.socket.id !== user1.socket.id && u.socket.id !== user2.socket.id
  );

  user1.socket.partner = user2.socket;
  user2.socket.partner = user1.socket;

  // Fresh chat: reset the friend-offer counters and the report log.
  resetChatState(user1.socket);
  resetChatState(user2.socket);

  user1.socket.emit('clearChat');
  user2.socket.emit('clearChat');

  // Two friends who found each other again by chance: say so (the "friend"
  // field carries the other person's device id so each phone can show the
  // name it gave them) and refresh the pair's last-chat time.
  const friendPair = !!(user1.socket.deviceId && user2.socket.deviceId &&
    areFriends(user1.socket.deviceId, user2.socket.deviceId));
  if (friendPair) {
    friendPairs.set(pairKey(user1.socket.deviceId, user2.socket.deviceId), Date.now());
    saveData();
  }

  // Use the LIVE socket geo values (not the queue-time snapshot): server-side
  // detection may resolve AFTER the user was queued, and the live value is
  // always at least as fresh as the snapshot captured at setInterests time.
  // "you" tells each side its own country, so the header pill only shows the
  // stranger's flag when the two people are in DIFFERENT countries (same as
  // twostrangers.bd).
  // Shared picks are announced to both: only interests BOTH picked, and the
  // university only when BOTH chose the same one (never one side's alone).
  const sharedUni = (user1.university && user2.university &&
    user1.university === user2.university) ? user1.university : null;

  user1.socket.emit('partner', {
    id: user2.socket.id,
    country: user2.socket.country || user2.country || 'Unknown',
    countryCode: user2.socket.countryCode || user2.countryCode || 'UN',
    you: { country: user1.socket.country || user1.country || 'Unknown', countryCode: user1.socket.countryCode || user1.countryCode || 'UN' },
    interests: (user2.interests || []).filter(i => (user1.interests || []).includes(i)),
    uni: sharedUni,
    friend: friendPair ? user2.socket.deviceId : null
  });

  user2.socket.emit('partner', {
    id: user1.socket.id,
    country: user1.socket.country || user1.country || 'Unknown',
    countryCode: user1.socket.countryCode || user1.countryCode || 'UN',
    you: { country: user2.socket.country || user2.country || 'Unknown', countryCode: user2.socket.countryCode || user2.countryCode || 'UN' },
    interests: (user1.interests || []).filter(i => (user2.interests || []).includes(i)),
    uni: sharedUni,
    friend: friendPair ? user1.socket.deviceId : null
  });

  console.log(`Matched ${user1.socket.id} (${user1.socket.country || user1.country}) with ${user2.socket.id} (${user2.socket.country || user2.country})`);
}

// A waiting user's country was just detected (server-side geo resolves AFTER the user
// may already be queued). Their now-known country can unlock a match with another
// waiting user — e.g. two "Only Bangladesh" strangers who both connected before their
// geo lookup finished, or a worldwide stranger in Bangladesh matching a BD-scoped
// waiter. Re-run matchmaking for that one waiting socket.
function tryMatchForWaiting(socket) {
  if (socket.partner) return;
  const i = waitingUsers.findIndex(u => u.socket.id === socket.id);
  if (i === -1) return;
  const user = waitingUsers[i];
  const filters = {
    matchCountry: socket.matchCountry || '',
    identity: socket.identity || '',
    lookingFor: socket.lookingFor || 'anyone',
    // without this, a campus-only waiter would retry as a plain user and
    // grab anyone the moment their country resolves — breaking the campus try
    university: socket.university || ''
  };
  const partnerIndex = findMatchingUser(
    socket,
    user.interests || [],
    { country: socket.country, countryCode: socket.countryCode },
    filters
  );
  if (partnerIndex !== -1) {
    console.log(`Country known for waiting user ${socket.id} (${socket.countryCode}) — retrying matchmaking`);
    createMatch(user, waitingUsers[partnerIndex]);
  }
}

// ------------------------------------------------------------------
// Match by interests: the relax sweep
// The picker promises "we look for someone who fits your picks; if nobody
// does within a few seconds, you meet anyone". A picker (interests and/or a
// campus) is held out of pick-less matches for that window; after it expires
// the sweep marks them relaxed (open to anyone) and pairs relaxed waiters
// with any other waiter who is open to a pick-less match (nothing picked, or
// relaxed).
// ------------------------------------------------------------------
const RELAX_AFTER_MS = 8000;
const SWEEP_MS = 2000;
setInterval(() => {
  try {
    const now = Date.now();
    waitingUsers.forEach(u => {
      if (!u.relaxed && ((u.interests && u.interests.length) || u.university) &&
          now - (u.queuedAt || 0) > RELAX_AFTER_MS) {
        u.relaxed = true;
        console.log(`User ${u.socket.id} (picks: it=${(u.interests || []).join(',') || '-'}, un=${u.university || '-'}) relaxed to anyone after ${Math.round((now - u.queuedAt) / 1000)}s`);
      }
    });
    // Oldest first: relaxed waiters pair with open-to-anyone waiters.
    for (let i = 0; i < waitingUsers.length; i++) {
      const a = waitingUsers[i];
      if (!a.relaxed) continue;
      for (let j = i + 1; j < waitingUsers.length; j++) {
        const b = waitingUsers[j];
        if (!(b.relaxed || (!(b.interests && b.interests.length) && !b.university))) continue; // b still wants their picks honored
        // both-way filter compatibility (blocks, scope, identity prefs)
        const sa = a.socket, sb = b.socket;
        if (!sa || !sb || sa.id === sb.id) continue;
        if (sa.deviceId && sb.deviceId &&
            (isBlocked(sa.deviceId, sb.deviceId) || isBlocked(sb.deviceId, sa.deviceId))) continue;
        if (sa.matchCountry && (sb.countryCode || 'UN') !== sa.matchCountry) continue;
        if (sb.matchCountry && (sa.countryCode || 'UN') !== sb.matchCountry) continue;
        if (sa.lookingFor && sa.lookingFor !== 'anyone' && b.identity && b.identity !== sa.lookingFor) continue;
        if (sb.lookingFor && sb.lookingFor !== 'anyone' && a.identity && a.identity !== sb.lookingFor) continue;
        if (a.identity && sb.lookingFor && sb.lookingFor !== 'anyone' && a.identity !== sb.lookingFor) continue;
        if (b.identity && sa.lookingFor && sa.lookingFor !== 'anyone' && b.identity !== sa.lookingFor) continue;
        createMatch(a, b);
        break; // a is now matched (and both are out of the queue)
      }
    }
  } catch (e) { console.warn('interests relax sweep error:', e.message); }
}, SWEEP_MS);

// ------------------------------------------------------------------
// Socket.IO connection lifecycle
// ------------------------------------------------------------------
io.on('connection', socket => {
  console.log('User connected:', socket.id);
  onlineUsers++;
  io.emit('onlineCount', onlineUsers);

  // Initialize with neutral defaults so events that arrive before
  // geolocation completes still work.
  socket.country = 'Unknown';
  socket.countryCode = 'UN';
  socket.interests = [];
  // New optional matchmaking filters (set by the client in setInterests)
  socket.matchCountry = '';   // '' = any country
  socket.identity = '';       // '' = not specified (male/female/couple/nonbinary)
  socket.lookingFor = 'anyone';
  resetChatState(socket);

  // Fire geolocation lookup in the background. Handlers below use
  // socket.country / socket.countryCode which will be updated when the
  // lookup resolves.
  detectCountry(socket).catch(err => {
    console.warn(`Geolocation failed for ${socket.id}:`, err.message);
  });

  // ---------- friends: device registration ----------
  // The client sends its random 12-hex device id on every connect (also
  // after reconnects). Friend ids, blocks and statuses key off it.
  socket.on('device', data => {
    registerDevice(socket, data && (data.id || data));
  });

  // ---------- friends: leave everything without closing the connection ----------
  // People who have friends keep their socket open on the home screen (so
  // friends see them online); endChat leaves the queue and any running chat.
  socket.on('endChat', () => {
    endPartnership(socket);
    waitingUsers = waitingUsers.filter(u => u.socket.id !== socket.id);
  });

  // ---------- friends: the "Not strangers anymore?" handshake ----------
  socket.on('fr:add', () => friendYes(socket));
  socket.on('fr:yes', () => friendYes(socket));
  socket.on('fr:no', () => {
    socket.frNo = true;
    const p = socket.partner;
    // Silent on purpose: nobody is told "no", the other card simply goes away.
    if (p) p.emit('fr:off');
  });

  // ---------- friends: list with online status ----------
  socket.on('fr:list', data => {
    const me = socket.deviceId;
    if (!me || !data || !Array.isArray(data.ids)) return;
    const ids = data.ids.filter(validDeviceId).slice(0, 50);
    const l = [];
    const gone = [];
    ids.forEach(id => {
      if (id === me) return;
      if (areFriends(me, id)) l.push({ id, st: statusOf(id) });
      else gone.push(id);
    });
    socket.emit('fr:status', { l, gone });
  });

  // ---------- friends: invite a friend to chat ----------
  socket.on('fr:invite', data => {
    const me = socket.deviceId;
    const id = String((data && data.id) || '').toLowerCase();
    if (!me || !validDeviceId(id)) return;
    if (!areFriends(me, id)) { socket.emit('fr:decline', { id, why: 'gone' }); return; }
    const targets = socketsOf(id);
    if (!targets.length) { socket.emit('fr:decline', { id, why: 'off' }); return; }
    if (targets.some(s => s.partner)) { socket.emit('fr:decline', { id, why: 'busy' }); return; }
    if (pendingInvites.has(id)) { socket.emit('fr:decline', { id, why: 'later' }); return; }
    // Rate limit: too many invites in a short time.
    const now = Date.now();
    const times = (inviteTimes.get(me) || []).filter(t => now - t < FR_INVITE_WINDOW);
    if (times.length >= FR_INVITE_MAX) {
      inviteTimes.set(me, times);
      socket.emit('fr:decline', { id, why: 'slow' });
      return;
    }
    times.push(now);
    inviteTimes.set(me, times);
    // One outgoing invite at a time: silently cancel an earlier one.
    for (const [targetId, inv] of pendingInvites.entries()) {
      if (inv.fromId === me) {
        pendingInvites.delete(targetId);
        socketsOf(targetId).forEach(s => s.emit('fr:invite-cancelled', { id: me }));
      }
    }
    pendingInvites.set(id, { fromId: me, at: now });
    targets.forEach(s => s.emit('fr:incoming', { id: me }));
    console.log(`Invite: ${me} -> ${id}`);
  });

  // ---------- friends: accept an incoming invite ----------
  socket.on('fr:accept', data => {
    const me = socket.deviceId;
    const fromId = String((data && data.id) || '').toLowerCase();
    if (!me || !validDeviceId(fromId)) return;
    const inv = pendingInvites.get(me);
    if (!inv || inv.fromId !== fromId) {
      // The invite is gone (expired or cancelled): nothing to accept.
      socket.emit('fr:invite-cancelled', { id: fromId });
      return;
    }
    pendingInvites.delete(me);
    const fromSockets = socketsOf(fromId);
    const free = fromSockets.filter(s => !s.partner);
    if (socket.partner) {
      // I got matched with a stranger in the meantime.
      fromSockets.forEach(s => s.emit('fr:decline', { id: me, why: 'busy' }));
      return;
    }
    if (!free.length) {
      // The inviter left or is busy: show the "not available" note.
      socket.emit('fr:invite-cancelled', { id: fromId });
      fromSockets.forEach(s => s.emit('fr:decline', { id: me, why: 'busy' }));
      return;
    }
    directMatch(free[0], socket);
  });

  // ---------- friends: decline / cancel an invite ----------
  socket.on('fr:decline-invite', data => {
    const me = socket.deviceId;
    const id = String((data && data.id) || '').toLowerCase();
    const inv = pendingInvites.get(me);
    if (me && inv && inv.fromId === id) {
      pendingInvites.delete(me);
      socketsOf(id).forEach(s => s.emit('fr:decline', { id: me, why: 'later' }));
    }
  });
  socket.on('fr:cancel-invite', data => {
    const me = socket.deviceId;
    const id = String((data && data.id) || '').toLowerCase();
    const inv = pendingInvites.get(id);
    if (me && inv && inv.fromId === me) {
      pendingInvites.delete(id);
      socketsOf(id).forEach(s => s.emit('fr:invite-cancelled', { id: me }));
    }
  });

  // ---------- friends: remove a friend ----------
  socket.on('fr:remove', data => {
    const me = socket.deviceId;
    const id = String((data && data.id) || '').toLowerCase();
    if (!me || !validDeviceId(id) || !areFriends(me, id)) return;
    removeFriendship(me, id);
    socketsOf(id).forEach(s => s.emit('fr:gone', { id: me }));
    console.log(`Friend removed: ${me} -> ${id}`);
  });

  // ---------- report: ends the chat AND any friendship with that person ----------
  socket.on('report', data => {
    const p = socket.partner;
    if (!p) return;
    const reason = ['spam', 'harassment', 'underage'].includes(data && data.reason) ? data.reason : 'other';
    // Keep the last 50 messages of THIS chat for review (never stored otherwise).
    const log = (socket.chatLog || []).slice(-50).map(e => ({ who: e.m ? 'reporter' : 'stranger', text: e.x }));
    const line = JSON.stringify({ at: new Date().toISOString(), reason, reporter: socket.deviceId || null, reported: p.deviceId || null, log }) + '\n';
    fs.appendFile(REPORTS_FILE, line, () => {});
    console.log(`Report (${reason}) from ${socket.id} about ${p.id}`);
    endFriendship(socket.deviceId, p.deviceId);
    endPartnership(socket);
  });

  // ---------- block: ends the chat, the friendship, and future matching ----------
  socket.on('block', () => {
    const p = socket.partner;
    if (!p) return;
    if (socket.deviceId && p.deviceId) {
      blockedSet(socket.deviceId).add(p.deviceId);
      saveData();
      // Block a FRIEND: suspend the friendship instead of deleting it. The
      // blocked side is told it is over (they cannot tell a block from a
      // remove); the blocker's own tabs are told to move the name to their
      // Blocked list, so an unblock can bring the friendship back later.
      if (friendPairs.has(pairKey(socket.deviceId, p.deviceId))) {
        notifyFriendGone(socket.deviceId, p.deviceId);
        socketsOf(socket.deviceId).forEach(s => s.emit('fr:blocked', { id: p.deviceId }));
      }
    }
    console.log(`Block from ${socket.id} against ${p.id}`);
    endPartnership(socket);
  });

  // ---------- friends: unblock (brings a suspended friendship back) ----------
  socket.on('fr:unblock', data => {
    const me = socket.deviceId;
    const id = String((data && data.id) || '').toLowerCase();
    if (!me || !validDeviceId(id)) return;
    const set = blockLists.get(me);
    const had = !!(set && set.delete(id));
    if (set && !set.size) blockLists.delete(me);
    let ok = false;
    if (had) {
      // The friendship this block suspended comes back to life (unless it
      // expired in the meantime): fresh timestamp = a fresh 90-day window.
      if (friendPairs.has(pairKey(me, id))) {
        friendPairs.set(pairKey(me, id), Date.now());
        ok = true;
      }
      saveData();
      console.log(`Unblock: ${me} -> ${id} (friendship ${ok ? 'restored' : 'expired'})`);
    } else {
      console.log(`Unblock ignored: ${me} never blocked ${id}`);
    }
    // Ack to all my tabs: ok = the friendship is active again. ok=false means
    // "not blocked (stale entry) or the friendship expired" — drop the entry.
    socketsOf(me).forEach(s => s.emit('fr:unblocked', { id, ok }));
  });

  socket.on('setInterests', data => {
    let interests, location, matchCountry, identity, lookingFor;
    if (Array.isArray(data)) {
      interests = data;
      location = { country: socket.country, countryCode: socket.countryCode };
      matchCountry = ''; identity = ''; lookingFor = 'anyone';
    } else {
      // The interests picker sends it: [ids] + un: code; older/other clients
      // send interests: [...]. Both are normalized here.
      interests = (Array.isArray(data.it) && data.it.length) ? normInterests(data) : (data.interests || []);
      // Client-declared location is honored ONLY with ALLOW_CLIENT_GEO=1 (test
      // harness). In production the server-detected country always wins.
      location = (ALLOW_CLIENT_GEO && data.location) || { country: socket.country, countryCode: socket.countryCode };
      matchCountry = (data.matchCountry || '').toUpperCase().slice(0, 2);
      identity = (data.identity || '').toLowerCase();
      lookingFor = (data.lookingFor || 'anyone').toLowerCase();
    }

    socket.interests = interests;
    socket.university = validUni(data && data.un);
    socket.matchCountry = matchCountry;
    socket.identity = identity;
    socket.lookingFor = lookingFor;
    // Only overwrite server-detected values if client passed real ones
    if (location.country && location.country !== 'Unknown') socket.country = location.country;
    if (location.countryCode && location.countryCode !== 'UN') socket.countryCode = location.countryCode;

    console.log(`User ${socket.id} interests:`, interests, `location: ${socket.country} (${socket.countryCode})`,
      `filters: match=${matchCountry || '-'}, identity=${identity || '-'}, lookingFor=${lookingFor}`);

    const user = {
      socket,
      country: socket.country,
      interests,
      university: socket.university,
      countryCode: socket.countryCode,
      identity,
      lookingFor,
      queuedAt: Date.now(),
      relaxed: false
    };

    const partnerIndex = findMatchingUser(socket, interests, location, { matchCountry, identity, lookingFor, university: socket.university });

    if (partnerIndex !== -1) {
      const partner = waitingUsers[partnerIndex];
      createMatch(user, partner);
    } else {
      waitingUsers.push(user);
      console.log(`User ${socket.id} added to waiting queue (size: ${waitingUsers.length})`);
      socket.emit('searching');
    }
  });

  socket.on('newMatch', (data) => {
    console.log(`User ${socket.id} requested a new match`);

    // The client re-sends its current filter selections with newMatch so
    // mid-session changes (the Worldwide / Only Bangladesh scope on the gate
    // screen, country dropdown, I am / Looking for chips) apply to THIS match
    // instead of the values captured at connect time.
    // Payload is optional and validated exactly like setInterests. The Ochena
    // gate screen sends { matchCountry: "BD" } for "Only Bangladesh" and
    // { matchCountry: "" } for "Worldwide".
    if (data && typeof data === 'object') {
      if (typeof data.matchCountry === 'string') socket.matchCountry = data.matchCountry.toUpperCase().slice(0, 2);
      if (typeof data.identity === 'string')     socket.identity = data.identity.toLowerCase();
      if (typeof data.lookingFor === 'string')   socket.lookingFor = data.lookingFor.toLowerCase() || 'anyone';
      // The interests picker rides along on every search (scope + picks).
      // The payload always mirrors the picker's CURRENT state: it is present
      // when picks are on and absent when off — so absence clears both.
      if (Array.isArray(data.it) || Array.isArray(data.interests)) socket.interests = normInterests(data);
      else socket.interests = [];
      if (data.un !== undefined) socket.university = validUni(data.un);
      else socket.university = '';
      console.log(`User ${socket.id} filters updated: match=${socket.matchCountry || '-'}, identity=${socket.identity || '-'}, lookingFor=${socket.lookingFor}, interests=${(socket.interests || []).join(',') || '-'}, uni=${socket.university || '-'}`);
    }

    if (socket.partner) {
      socket.partner.emit('partner-left');
      socket.partner.partner = null;
      socket.partner = null;
    }

    waitingUsers = waitingUsers.filter(u => u.socket.id !== socket.id);

    const interests = socket.interests || [];
    const location = { country: socket.country || 'Unknown', countryCode: socket.countryCode || 'UN' };
    const matchCountry = socket.matchCountry || '';
    const identity = socket.identity || '';
    const lookingFor = socket.lookingFor || 'anyone';

    const partnerIndex = findMatchingUser(socket, interests, location, { matchCountry, identity, lookingFor, university: socket.university });

    if (partnerIndex !== -1) {
      const partner = waitingUsers[partnerIndex];
      const user = {
        socket,
        country: socket.country,
        interests,
        university: socket.university,
        countryCode: socket.countryCode,
        identity,
        lookingFor,
        queuedAt: Date.now(),
        relaxed: false
      };
      createMatch(user, partner);
    } else {
      waitingUsers.push({ socket, country: socket.country, interests, university: socket.university, countryCode: socket.countryCode, identity, lookingFor, queuedAt: Date.now(), relaxed: false });
      socket.emit('searching');
    }
  });

  socket.on('signal', data => {
    if (socket.partner) {
      socket.partner.emit('signal', data);
    }
  });

  socket.on('chatMessage', data => {
    if (socket.partner) {
      const p = socket.partner;
      // Friend-offer counting and the report log (text messages only).
      if (data && typeof data.text === 'string' && data.text.trim()) {
        socket.chatMsgs = (socket.chatMsgs || 0) + 1;
        socket.chatLog = socket.chatLog || [];
        socket.chatLog.push({ m: 1, x: String(data.text).slice(0, 500), i: validMsgId(data.id) ? data.id : undefined });
        if (socket.chatLog.length > 50) socket.chatLog = socket.chatLog.slice(-50);
        p.chatLog = p.chatLog || [];
        p.chatLog.push({ m: 0, x: String(data.text).slice(0, 500), i: validMsgId(data.id) ? data.id : undefined });
        if (p.chatLog.length > 50) p.chatLog = p.chatLog.slice(-50);
        maybeFriendOffer(socket);
      } else if (data && data.file && data.file.name) {
        const note = '[file] ' + String(data.file.name).slice(0, 80);
        socket.chatLog = socket.chatLog || [];
        socket.chatLog.push({ m: 1, x: note });
        p.chatLog = p.chatLog || [];
        p.chatLog.push({ m: 0, x: note });
      }
      // Friends' conversation history: archive every message of a FRIEND chat
      // (stranger chats are never stored). Files are archived as a name note.
      if (socket.deviceId && p.deviceId && areFriends(socket.deviceId, p.deviceId)) {
        if (data && typeof data.text === 'string' && data.text.trim()) {
          histAdd(socket.deviceId, p.deviceId, { f: socket.deviceId, x: String(data.text).slice(0, 500), t: Date.now(), i: validMsgId(data.id) ? data.id : undefined });
        } else if (data && data.file && data.file.name) {
          histAdd(socket.deviceId, p.deviceId, { f: socket.deviceId, x: '[file] ' + String(data.file.name).slice(0, 80), t: Date.now() });
        }
      }
      p.emit('chatMessage', data);
    }
  });

  // Read receipts: partner confirms they rendered (saw) the sender's messages.
  // Relayed to the partner so they can turn their ✓ into a blue ✓✓.
  socket.on('message-seen', () => {
    if (socket.partner) {
      socket.partner.emit('message-seen');
    }
  });

  // Emoji reactions on a message: relayed so the partner's client shows/removes the badge.
  // emoji is the reaction name (laugh/heart/wow/sad/angry/like), "" removes it.
  socket.on('messageReaction', (data) => {
    if (socket.partner) {
      socket.partner.emit('messageReaction', data);
    }
  });

  // Edit a message you already sent (Messenger-style): the new text is relayed
  // so both bubbles show it with an "edited" marker. Only text messages.
  socket.on('messageEdit', data => {
    const p = socket.partner;
    if (!p || !data || !validMsgId(data.id) || typeof data.text !== 'string' || !data.text.trim()) return;
    const text = String(data.text).slice(0, 500);
    // Update the report log on both sides...
    [socket, p].forEach(s => {
      if (!s.chatLog) return;
      s.chatLog.forEach(e => { if (e && e.i === data.id) { e.x = text; e.e = 1; } });
    });
    // ...and the friends' history archive for this pair.
    if (socket.deviceId && p.deviceId && areFriends(socket.deviceId, p.deviceId)) {
      const arr = histPairs.get(pairKey(socket.deviceId, p.deviceId)) || [];
      arr.forEach(e => { if (e && e.i === data.id) { e.x = text; e.e = 1; } });
      saveData();
    }
    p.emit('messageEdit', { id: data.id, text: text });
    console.log(`Edit from ${socket.id}: ${data.id}`);
  });

  // Friends' conversation history: sent when a friend chat starts, so both can
  // scroll back through everything they said to each other before.
  socket.on('fr:history', data => {
    const me = socket.deviceId;
    const id = String((data && data.id) || '').toLowerCase();
    if (!me || !validDeviceId(id) || !areFriends(me, id)) return;
    const arr = (histPairs.get(pairKey(me, id)) || []).slice(-HIST_MAX);
    socket.emit('fr:history', { id, msgs: arr.map(e => ({ me: e.f === me, x: e.x, t: e.t, e: e.e ? 1 : 0 })) });
  });

  socket.on('typing', data => {
    if (socket.partner) {
      socket.partner.emit('typing', data);
    }
  });

  socket.on('disconnect', () => {
    console.log('User disconnected:', socket.id);
    onlineUsers = Math.max(0, onlineUsers - 1);
    io.emit('onlineCount', onlineUsers);

    if (socket.partner) {
      socket.partner.emit('partner-left');
      socket.partner.partner = null;
    }
    waitingUsers = waitingUsers.filter(u => u.socket.id !== socket.id);

    // Friends: forget this tab. When the last tab of a device goes away,
    // cancel anything pending so the other side is never left waiting.
    if (socket.deviceId) {
      const set = deviceSockets.get(socket.deviceId);
      if (set) {
        set.delete(socket);
        if (!set.size) {
          deviceSockets.delete(socket.deviceId);
          dropInvitesFor(socket.deviceId);
        }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => {
  console.log('===============================================');
  console.log(` Ochena server running on port ${PORT}`);
  console.log(` Open: http://localhost:${PORT}`);
  console.log('===============================================');
});
