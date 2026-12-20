// ─── 🌐 Draft website (like drafter.lol, served by the bot itself) ───────────
// One link per League match: open it, pick 🔵 Blue captain / 🔴 Red captain / 👀 Spectator,
// both captains press Ready, then the normal tournament draft runs (same rules, timers and
// auto-picks as the Discord draft — the logic lives in draft.js, this file is only the web side).
//
// Runs on the server's own port (SparkedHost/Pterodactyl gives it as SERVER_PORT), no extra hosting.
// Settings in bot.env:
//   DRAFT_PUBLIC_URL=http://<server-ip>:<port>   ← the address people open (later e.g. https://draft.ntnuiesport.com)
//   DRAFT_PORT=8117                              ← only if the port isn't picked up automatically
//   CLOUDFLARE_TUNNEL_TOKEN=eyJ…                 ← optional: a named Cloudflare tunnel for e.g. https://draft.ntnuiesport.com
//   (no token) → a free Cloudflare "quick tunnel" is started automatically: a random https://….trycloudflare.com
//     address with the 🔒 padlock that hides the server's IP. It changes on every restart — the bot posts the
//     current link in each lobby (and updates running drafts). Set DRAFT_TUNNEL=off to use the plain port link.
//   Both need `npm install` once for the small cloudflared program.
// Live updates use "long polling" (the page asks "anything new?" and the bot answers the moment something
// changes), so it works everywhere without extra packages.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../../store');

const D = () => require('./draft');
const PAGE = path.join(__dirname, 'draft-page.html');
const VPAGE = path.join(__dirname, 'veto-page.html');
const V = () => require('./mapveto');
const ASSETS = path.join(__dirname, '..', '..', '..', 'assets');

let server = null;
let baseUrl = null;
let client = null;
const waiters = new Map(); // draft key → Set<{ res, token, timer }>
const watchers = new Map(); // draft key → Map<clientId, lastSeen>
const keyIndex = new Map(); // draft key → { gid, mid }

const newKey = (n = 10) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, '').slice(0, n);
const running = () => !!(server && baseUrl);
const urlFor = (key) => (baseUrl ? `${baseUrl}/d/${key}` : null);
// 🔑 Personal links: "?me=<user id>.<signature>" tells the draft who you are (and so which team you're on).
// The signature comes from the bot's secret token, so nobody can make a link for someone else.
let fallbackSecret = null;
// (a key derived from the token, never the token itself, so a leaked signature says nothing about the token)
let derived = null;
const secret = () => (derived ??= process.env.DISCORD_TOKEN
  ? crypto.createHmac('sha256', process.env.DISCORD_TOKEN).update('ntnui-draftweb-links-v1').digest()
  : (fallbackSecret ??= crypto.randomBytes(32)));
/** Signature for a team-card picture link, so match pictures can't be fetched by guessing numbers. */
const cardSig = (gid, mid) => crypto.createHmac('sha256', secret()).update(`card|${gid}|${mid}`).digest('base64url').slice(0, 16);
// kind: 'draft' (League) or 'veto' (Valorant) — a draft link can't be reused as a veto link and the other way round
const sign = (key, uid, kind = 'draft') => crypto.createHmac('sha256', secret()).update(`${kind}|${key}|${uid}`).digest('base64url').slice(0, 22);
const personalUrl = (key, uid) => (baseUrl ? `${baseUrl}/d/${key}?me=${uid}.${sign(key, uid)}` : null);
const personalVetoUrl = (key, uid) => (baseUrl ? `${baseUrl}/v/${key}?me=${uid}.${sign(key, uid, 'veto')}` : null);
function whoFrom(key, me, kind = 'draft') {
  const [uid, sig] = String(me ?? '').split('.');
  if (!/^\d{5,25}$/.test(uid ?? '') || !sig) return null;
  const want = Buffer.from(sign(key, uid, kind)); const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? uid : null;
}
/** Which team (1 Blue / 2 Red) a player is on in this match, or 0. */
const teamOfPlayer = (m, uid) => (m.teams?.[0]?.some((p) => p.userId === uid) ? 1 : m.teams?.[1]?.some((p) => p.userId === uid) ? 2 : 0);

function start(discordClient) {
  client = discordClient;
  if (server) return;
  const port = Number(process.env.DRAFT_PORT || process.env.SERVER_PORT || 0);
  if (!port) { console.log('[draftweb] no port found (set DRAFT_PORT in bot.env) — the website draft is off'); return; }
  const ip = process.env.SERVER_IP && process.env.SERVER_IP !== '0.0.0.0' ? process.env.SERVER_IP : null;
  baseUrl = (process.env.DRAFT_PUBLIC_URL || (ip ? `http://${ip}:${port}` : '')).replace(/\/+$/, '') || null;
  server = http.createServer((req, res) => handle(req, res).catch((err) => {
    console.error('[draftweb]', err);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong' });
  }));
  server.on('error', (err) => { console.error(`[draftweb] couldn't open port ${port}: ${err.message} — the website draft is off`); server = null; });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[draftweb] draft website running on port ${port}${baseUrl ? ` — ${baseUrl}` : ' — set DRAFT_PUBLIC_URL in bot.env so the bot knows its address'}`);
    if (process.env.CLOUDFLARE_TUNNEL_TOKEN || process.env.DRAFT_TUNNEL !== 'off') startTunnel(port).catch((err) => console.warn(`[draftweb] tunnel: ${err.message}`));
  });
}

// ── 🔒 Cloudflare tunnel (optional) ────────────────────────
let tunnel = null;
let tunnelTries = 0;
const plainUrl = () => (process.env.DRAFT_PUBLIC_URL || '').replace(/\/+$/, '') || null;
async function startTunnel(port) {
  const named = !!process.env.CLOUDFLARE_TUNNEL_TOKEN;
  let cf;
  try { cf = require('cloudflared'); } catch {
    console.warn('[draftweb] the cloudflared package is missing — run `npm install` once, then restart. Using the plain port link for now.');
    return;
  }
  if (!fs.existsSync(cf.bin)) { console.log('[draftweb] downloading cloudflared (one time)…'); await cf.install(cf.bin); }
  const { spawn } = require('child_process');
  // Named tunnel: the token goes in through the environment, so it never shows up in logs or process lists.
  // Quick tunnel: no account needed — Cloudflare hands out a random https://….trycloudflare.com address.
  tunnel = named
    ? spawn(cf.bin, ['tunnel', '--no-autoupdate', 'run'], { env: { ...process.env, TUNNEL_TOKEN: process.env.CLOUDFLARE_TUNNEL_TOKEN }, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(cf.bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let announced = false;
  const watch = (buf) => {
    const line = buf.toString();
    const quick = !named && line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (quick && baseUrl !== quick[0]) {
      baseUrl = quick[0];
      console.log(`[draftweb] 🔒 secure draft address: ${baseUrl}`);
      refreshLinks();
    }
    if (!announced && /Registered tunnel connection/i.test(line)) { announced = true; tunnelTries = 0; if (named) console.log(`[draftweb] 🔒 Cloudflare tunnel connected — ${baseUrl ?? 'set DRAFT_PUBLIC_URL to your https address'}`); }
    if (/ERR|error/i.test(line) && !/Retrying|context canceled|trycloudflare|quick Tunnel/i.test(line)) console.warn(`[draftweb] tunnel: ${line.trim().replace(/eyJ[\w-]+/g, '[token]').slice(0, 200)}`);
  };
  tunnel.stdout.on('data', watch);
  tunnel.stderr.on('data', watch);
  tunnel.on('exit', (code) => {
    tunnel = null;
    if (!named && plainUrl() && baseUrl !== plainUrl()) { baseUrl = plainUrl(); refreshLinks(); } // fall back to the port link meanwhile
    if (++tunnelTries > 5) { console.warn('[draftweb] tunnel keeps stopping — check CLOUDFLARE_TUNNEL_TOKEN in bot.env. The plain port link still works.'); return; }
    console.warn(`[draftweb] tunnel stopped (code ${code}) — restarting in 30 s`);
    setTimeout(() => startTunnel(port).catch(() => {}), 30_000);
  });
}
process.once('exit', () => { try { tunnel?.kill(); } catch { /* ignore */ } });
/** The address changed (quick tunnel restarted): update the link on every running website draft. */
function refreshLinks() {
  if (!client) return;
  for (const gid of store.guildIds()) {
    for (const m of Object.values(store.guild(gid).inhouse?.matches ?? {})) {
      if (m.status === 'live' && m.draft?.mode === 'web' && m.draft.boardId) { try { D()._web.board(client, m); } catch { /* ignore */ } }
      if (m.status === 'live' && m.veto?.web?.cardId) { try { V().refreshCard(gid, m); } catch { /* ignore */ } } // the veto card's links too
    }
  }
}

function stop() { server?.close(); server = null; try { tunnel?.kill(); } catch { /* ignore */ } tunnel = null; }

// ── Finding a draft from its link ──────────────────────────
function find(key) {
  const hit = keyIndex.get(key);
  if (hit) {
    const m = store.guild(hit.gid).inhouse?.matches?.[hit.mid];
    if (m?.draft?.key === key) return { gid: hit.gid, m };
  }
  for (const gid of store.guildIds()) {
    for (const m of Object.values(store.guild(gid).inhouse?.matches ?? {})) {
      if (m.draft?.key === key) { keyIndex.set(key, { gid, mid: m.id }); return { gid, m }; }
    }
    for (const m of Object.values(store.guild(gid).inhouse?.sandbox ?? {})) if (m.draft?.key === key) return { gid, m }; // 🧪 practice drafts
  }
  return null;
}

/** 🗺️ Valorant map veto: find a match from its veto link. */
const vetoIndex = new Map(); // veto key → { gid, mid }
function findVeto(key) {
  if (!key) return null;
  const hit = vetoIndex.get(key);
  if (hit) {
    const m = store.guild(hit.gid).inhouse?.matches?.[hit.mid];
    if (m?.veto?.web?.key === key) return { gid: hit.gid, m };
    vetoIndex.delete(key);
  }
  for (const gid of store.guildIds()) {
    for (const m of Object.values(store.guild(gid).inhouse?.matches ?? {})) {
      if (m.veto?.web?.key === key) { m.gid ??= gid; vetoIndex.set(key, { gid, mid: m.id }); return { gid, m }; }
    }
  }
  return null;
}
const urlForVeto = (m) => (baseUrl && m?.veto?.web?.key ? `${baseUrl}/v/${m.veto.web.key}` : null);
/** Wake everyone long-polling this key with a fresh state. */
function wake(key, stateFor) {
  const set = key && waiters.get(key);
  if (!set?.size) return;
  waiters.delete(key);
  for (const w of set) { clearTimeout(w.timer); send(w.res, 200, stateFor(w.token, w.who ?? null)); }
}

// ── What the page sees ─────────────────────────────────────
function teamOf(d, token) {
  if (!token) return 0;
  return d.seats?.[1] === token ? 1 : d.seats?.[2] === token ? 2 : 0;
}
function watching(key) {
  const w = watchers.get(key);
  if (!w) return 0;
  const now = Date.now();
  for (const [c, t] of w) if (now - t > 40_000) w.delete(c);
  if (!w.size) { watchers.delete(key); return 0; }
  return w.size;
}
const bountyCache = new Map(); // match id → bounty cards (names + pictures), loaded once
// 👤 Player names per team (for the pick cards), from Discord's member cache; cached once every name is known
const nameCache = new Map();
function playersOf(m) {
  if (nameCache.has(m.id)) return nameCache.get(m.id);
  const guild = client?.guilds?.cache?.get(m.draft?.gid ?? m.gid);
  let all = true;
  const nm = (u) => {
    if (!/^\d{5,25}$/.test(String(u)) || require('./index').isDummy?.(u)) return `Bot ${Number(String(u).slice(-2)) || ''}`.trim();
    const mem = guild?.members?.cache?.get(u); const usr = client?.users?.cache?.get(u);
    const n = mem?.displayName ?? usr?.globalName ?? usr?.username;
    if (!n) all = false;
    return n ? String(n).slice(0, 24) : null;
  };
  const out = { 1: (m.teams?.[0] ?? []).map((p) => ({ role: p.role ?? null, name: nm(p.userId) })), 2: (m.teams?.[1] ?? []).map((p) => ({ role: p.role ?? null, name: nm(p.userId) })) };
  if (all) { nameCache.set(m.id, out); if (nameCache.size > 50) nameCache.delete(nameCache.keys().next().value); }
  return out;
}
function bountiesOf(m) {
  if (!m.bounties?.length) return [];
  const hit = bountyCache.get(m.id);
  if (hit) return hit.list;
  bountyCache.set(m.id, { list: [] });
  if (bountyCache.size > 50) bountyCache.delete(bountyCache.keys().next().value);
  require('./index')._.bountyCards(client, m.draft?.gid ?? m.gid, m)
    .then((list) => { bountyCache.set(m.id, { list }); notify(m); })
    .catch(() => bountyCache.delete(m.id));
  return [];
}
const FIX_MS = 60_000; // an unanswered change request expires after a minute
function state(m, token, who = null) {
  const d = m.draft;
  const cur = D()._web.turnOf(d);
  const seat = (t) => (d.seats?.[t] === 'bot' ? 'bot' : d.seats?.[t] ? 'taken' : null);
  return {
    v: d.v ?? 0, epoch: d.epoch ?? 0, matchId: m.id, test: !!m.test, title: m.sandbox ? 'Practice draft' : null,
    phase: m.status !== 'live' && d.phase !== 'done' ? 'over' : d.phase,
    step: d.step, total: D().ORDER.length, phaseName: cur ? D()._web.phaseName(d.step) : null,
    turn: cur ? { team: cur[0], kind: cur[1] } : null,
    endsAt: d.endsAt ?? null, startsAt: d.startsAt ?? null, now: Date.now(), turnMs: D()._web.TURN_MS(d),
    bans: d.bans, picks: d.picks, hover: d.hover?.id ?? null,
    seats: { 1: seat(1), 2: seat(2) }, ready: d.ready ?? { 1: false, 2: false },
    you: teamOf(d, token), watching: watching(d.key), bounties: bountiesOf(m),
    me: who ? { team: teamOfPlayer(m, who), captain: m.captains?.[teamOfPlayer(m, who) - 1] === who } : null,
    confirm: d.confirm ?? null,
    players: d.phase === 'done' ? playersOf(m) : null, // 🙈 names stay hidden until role selection (after the last pick)
    fix: d.fix && Date.now() - d.fix.at < FIX_MS ? { team: d.fix.team, kind: d.fix.kind, index: d.fix.index, from: d.fix.from, to: d.fix.to, left: FIX_MS - (Date.now() - d.fix.at) } : null,
  };
}

// ── Live updates (long polling) ────────────────────────────
function notify(m) {
  const key = m?.draft?.key;
  const set = key && waiters.get(key);
  if (!set?.size) return;
  waiters.delete(key);
  for (const w of set) { clearTimeout(w.timer); send(w.res, 200, state(m, w.token, w.who)); }
}

// ── HTTP ───────────────────────────────────────────────────
// No caching of personal state, no sniffing, never inside someone else's frame, and personal links (?me=…)
// are never passed on to other websites in the Referer header.
const SECURITY_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'" };
function send(res, code, body, type = 'application/json; charset=utf-8') {
  if (res.writableEnded) return;
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, ...SECURITY_HEADERS });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 10_000) { resolve({}); req.destroy(); } });
    req.on('end', () => { try { const j = JSON.parse(raw || '{}'); resolve(j && typeof j === 'object' && !Array.isArray(j) ? j : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

let pageCache = null;
let vpageCache = null;

/** /api/v/<key>/state (long poll) and /api/v/<key>/action for the map veto. */
async function handleVeto(req, res, url, parts) {
  const key = parts[2];
  const hit = findVeto(key);
  if (!hit) return send(res, 404, { error: 'This veto link is no longer active.' });
  const { gid, m } = hit;
  const w = m.veto.web;
  if (req.method === 'GET' && parts[3] === 'state') {
    const token = url.searchParams.get('t') || null;
    const who = whoFrom(key, url.searchParams.get('me'), 'veto');
    const cid = String(url.searchParams.get('c') || '').slice(0, 40);
    if (cid) { if (!watchers.has(key)) watchers.set(key, new Map()); watchers.get(key).set(cid, Date.now()); }
    const v = Number(url.searchParams.get('v') ?? -1);
    // keep listening after the veto too: an undo request or a restart has to reach everyone right away
    if (v !== (w.v ?? 0) || m.status !== 'live') return send(res, 200, V().state(m, token, who));
    if ((waiters.get(key)?.size ?? 0) > 300) return send(res, 200, V().state(m, token, who)); // busy: answer right away
    const wt = { res, token, who, timer: null };
    wt.timer = setTimeout(() => { waiters.get(key)?.delete(wt); send(res, 200, V().state(m, token, who)); }, 25_000);
    if (!waiters.has(key)) waiters.set(key, new Set());
    waiters.get(key).add(wt);
    req.on('close', () => { clearTimeout(wt.timer); waiters.get(key)?.delete(wt); if (!waiters.get(key)?.size) waiters.delete(key); });
    return null;
  }
  if (req.method === 'POST' && parts[3] === 'action') {
    const b = await readBody(req);
    b.who = whoFrom(key, b.me, 'veto'); // never trust a user id sent by the page — only a signed personal link counts
    const out = await V().act(gid, m, b);
    if (out.error) return send(res, 400, { error: out.error, state: V().state(m, b.token, b.who) });
    return send(res, 200, { ...out, state: V().state(m, 'token' in out ? out.token : b.token, b.who) });
  }
  return send(res, 404, { error: 'Not found' });
}
// ── Flood protection: per visitor, per kind of request ──
const hits = new Map(); // "ip|kind" → { n, t }
const LOCAL = /^(::1|127\.|::ffff:127\.)/;
/** The visitor's address. Forwarded headers are only believed when the request comes from this machine
 *  (the Cloudflare tunnel runs here) — otherwise anyone could fake a new address on every request. */
function visitorIp(req) {
  const direct = String(req.socket?.remoteAddress || '?');
  if (!LOCAL.test(direct)) return direct;
  const fwd = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'];
  return fwd ? String(fwd).split(',')[0].trim() : direct;
}
function tooMany(req, kind, max, windowMs = 10_000) {
  const ip = visitorIp(req);
  if (LOCAL.test(ip)) return false; // the bot's own machine
  const k = ip + '|' + kind; const now = Date.now();
  let h = hits.get(k);
  if (!h || now - h.t > windowMs) { h = { n: 0, t: now }; hits.set(k, h); }
  h.n++;
  if (hits.size > 5000) for (const [x, v] of hits) if (now - v.t > windowMs) hits.delete(x);
  return h.n > max;
}
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  // 🌐 the recruitment website API + the Tryouts page script (src/modules/tryouts/web/api.js)
  if (await require('../tryouts/web/api').handle(req, res, url, { client, ip: visitorIp })) return;
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && parts.length === 0) return send(res, 200, '<h1 style="font-family:sans-serif">NTNUI E-Sport draft server ✓</h1><p style="font-family:sans-serif">Open a draft link from your match lobby in Discord.</p>', 'text/html; charset=utf-8');
  if (req.method === 'GET' && parts[0] === 'd' && parts[1]) {
    pageCache ??= fs.readFileSync(PAGE, 'utf8');
    return send(res, 200, pageCache, 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && url.pathname === '/logo.png') {
    const f = path.join(ASSETS, 'ntnui-logo.png');
    return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), 'image/png') : send(res, 404, { error: 'no logo' });
  }
  if (req.method === 'GET' && parts[0] === 'card' && parts[1] && /^\w+\.png$/.test(parts[2] ?? '')) { // 🖼️ team card for the lobby
    if (tooMany(req, 'card', 20)) return send(res, 429, { error: 'Slow down' });
    if (!store.guildIds().includes(parts[1])) return send(res, 404, { error: 'no match' }); // never create data for unknown servers
    const list = store.guild(parts[1]).inhouse?.matches ?? {};
    const mid = parts[2].replace('.png', '');
    const m = Object.hasOwn(list, mid) ? list[mid] : null;
    if (!m) return send(res, 404, { error: 'no match' });
    if (url.searchParams.get('s') !== cardSig(parts[1], m.id)) return send(res, 404, { error: 'no match' }); // only links the bot made itself
    const png = await require('./teamcard').render(client, parts[1], m);
    if (!png) return send(res, 503, { error: 'card unavailable' });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
    return res.end(png);
  }
  if (req.method === 'GET' && parts[0] === 'role' && /^(top|jungle|mid|adc|support|fill)\.png$/.test(parts[1] ?? '')) {
    const f = path.join(ASSETS, 'emojis', `lol_${parts[1]}`);
    return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), 'image/png') : send(res, 404, { error: 'no icon' });
  }
  if (req.method === 'GET' && url.pathname === '/api/champions') {
    const data = D()._data() ?? await D().warm();
    if (!data) return send(res, 503, { error: 'Champion list unavailable' });
    return send(res, 200, { version: data.version, list: data.list.map((c) => ({ id: c.id, key: c.key ?? null, name: c.name, img: c.img, roles: c.roles })) });
  }
  if (req.method === 'GET' && parts[0] === 'v' && parts[1]) {
    vpageCache ??= fs.readFileSync(VPAGE, 'utf8');
    return send(res, 200, vpageCache, 'text/html; charset=utf-8');
  }
  if (req.method === 'POST' && tooMany(req, 'act', 200)) return send(res, 429, { error: 'Too many clicks — slow down a little.' });
  if (req.method === 'GET' && parts[0] === 'api' && tooMany(req, 'poll', 300)) return send(res, 429, { error: 'Slow down' });
  if (parts[0] === 'api' && parts[1] === 'v' && parts[2]) return handleVeto(req, res, url, parts);
  if (parts[0] !== 'api' || parts[1] !== 'd' || !parts[2]) return send(res, 404, { error: 'Not found' });

  const key = parts[2];
  const hit = find(key);
  if (!hit) return send(res, 404, { error: 'This draft link is no longer active.' });
  const { gid, m } = hit;
  const d = m.draft;

  // GET /api/d/<key>/state?v=<version>&c=<client id>&t=<seat token>
  if (req.method === 'GET' && parts[3] === 'state') {
    const token = url.searchParams.get('t') || null;
    const who = whoFrom(key, url.searchParams.get('me'));
    const cid = String(url.searchParams.get('c') || '').slice(0, 40);
    if (cid) { if (!watchers.has(key)) watchers.set(key, new Map()); watchers.get(key).set(cid, Date.now()); }
    const v = Number(url.searchParams.get('v') ?? -1);
    // keep listening after the draft too: a fix-a-mistake request or a restart has to reach everyone right away
    if (v !== (d.v ?? 0) || m.status !== 'live') return send(res, 200, state(m, token, who));
    if ((waiters.get(key)?.size ?? 0) > 300) return send(res, 200, state(m, token, who)); // busy: answer right away
    const w = { res, token, who, timer: null };
    w.timer = setTimeout(() => { waiters.get(key)?.delete(w); send(res, 200, state(m, token, who)); }, 25_000);
    if (!waiters.has(key)) waiters.set(key, new Set());
    waiters.get(key).add(w);
    req.on('close', () => { clearTimeout(w.timer); waiters.get(key)?.delete(w); });
    return null;
  }

  // POST /api/d/<key>/action  { action, token, team, champ, lane }
  if (req.method === 'POST' && parts[3] === 'action') {
    const b = await readBody(req);
    b.who = whoFrom(key, b.me);
    const out = await act(gid, m, b);
    if (out.error) return send(res, 400, { error: out.error, state: state(m, b.token, b.who) });
    return send(res, 200, { ...out, state: state(m, out.token ?? b.token, b.who) });
  }
  return send(res, 404, { error: 'Not found' });
}

// ── Actions from the page ──────────────────────────────────
async function act(gid, m, b) {
  const W = D()._web;
  const d = m.draft;
  const token = typeof b.token === 'string' ? b.token : null;
  const team = Number(b.team) === 2 ? 2 : Number(b.team) === 1 ? 1 : 0;
  const mine = teamOf(d, token);
  if (b.action === 'restart') {
    if (!m.test && !mine) return { error: 'Only a captain can restart the draft.' };
    await W.serial(m.id, () => W.reset(client, gid, m)); return { ok: true };
  }
  if (m.status !== 'live') return { error: 'This match is over.' };
  if (b.action === 'roles') { // ✅ after the draft: the captain confirms which role each champion plays
    if (d.phase !== 'done' || !d.confirm) return { error: 'Roles can be confirmed once the draft is done.' };
    if (!mine) return { error: 'Only the captain can confirm roles.' };
    if (d.confirm[mine]) return { error: 'Roles are already confirmed.' };
    const ROLES = ['top', 'jungle', 'mid', 'adc', 'support'];
    const roles = Array.isArray(b.roles) ? b.roles.map(String) : [];
    if (roles.length !== d.picks[mine].length || new Set(roles).size !== roles.length || roles.some((r) => !ROLES.includes(r))) return { error: 'Give every champion a different role.' };
    roles.forEach((r, k) => { d.picks[mine][k].role = r; });
    d.confirm[mine] = true;
    await W.rolesConfirmed(client, gid, m, mine);
    return { ok: true };
  }
  // ✏️ Fix a mistake (like Drafter): a captain asks to change one of their picks/bans, the other captain allows it
  if (d.fix && Date.now() - d.fix.at >= FIX_MS) d.fix = null;
  if (b.action === 'fixask') {
    if (!mine) return { error: 'Only a captain can ask to change a pick or ban.' };
    if (d.phase !== 'live' && d.phase !== 'done') return { error: 'There\'s nothing to change yet.' };
    if (d.fix) return { error: 'A change is already waiting for an answer.' };
    const kind = b.kind === 'ban' ? 'ban' : 'pick'; const index = Number(b.index);
    const list = kind === 'ban' ? d.bans[mine] : d.picks[mine];
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return { error: 'That slot hasn\'t been filled yet.' };
    const c = D()._data()?.byId[b.champ];
    if (!c) return { error: 'Unknown champion.' };
    if (W.used(d).has(c.id)) return { error: `${c.name} is already banned or picked.` };
    const from = kind === 'ban' ? list[index] : list[index].id;
    d.fix = { team: mine, kind, index, from: from ?? null, to: c.id, at: Date.now() };
    const other = mine === 1 ? 2 : 1;
    if (d.seats[other] === 'bot' || !d.seats[other]) await W.fixApplied(client, gid, m); // no human on the other side: allowed straight away
    else { W.bump(m); W.board(client, m); }
    return { ok: true };
  }
  if (b.action === 'fixanswer') {
    if (!d.fix) return { error: 'That request already expired.' };
    if (!mine || mine === d.fix.team) return { error: 'Only the other captain can answer this.' };
    if (b.yes) await W.fixApplied(client, gid, m);
    else { d.fix = null; W.bump(m); W.board(client, m); }
    return { ok: true };
  }
  if (b.action === 'fixcancel') {
    if (d.fix && mine === d.fix.team) { d.fix = null; W.bump(m); }
    return { ok: true };
  }
  if (d.phase === 'done') return { error: 'The draft is already finished.' };
  const whoTeam = b.who ? teamOfPlayer(m, b.who) : 0;

  if (b.action === 'join' || b.action === 'takeover') {
    if (!team) return { error: 'Pick a side.' };
    const taken = d.seats[team];
    const nameOf = (t) => (t === 1 ? 'Blue' : 'Red');
    const open = m.test || m.sandbox; // test matches and practice drafts: anyone can sit anywhere
    if (!open) { // real match: only players of that team, recognised from their signed personal link (same rule as the map veto)
      if (!b.who) return { error: `Open the draft with 🔑 My Draft Link in the Discord lobby to take the ${nameOf(team)} seat.` };
      if (whoTeam !== team) return { error: whoTeam ? `You're on ${nameOf(whoTeam)} — pick the ${nameOf(whoTeam)} side.` : 'You\'re not playing in this match — you can watch.' };
    }
    const reclaim = !open && m.captains?.[team - 1] === b.who; // the match captain gets their seat back (new device / lost tab)
    if (taken && taken !== token && b.action !== 'takeover' && !reclaim) return { error: `${nameOf(team)} already has a captain.` };
    if (b.action === 'takeover' && taken && taken !== token && !m.test && whoTeam !== team) {
      return { error: `Only ${nameOf(team)} players can take over ${nameOf(team)}. Open the draft with 🔑 My Draft Link in the Discord lobby.` };
    }
    const t = token && (mine === team || !mine) ? token : newKey(16);
    if (mine && mine !== team) { d.seats[mine] = null; d.ready[mine] = false; } // switching sides
    d.seats[team] = t;
    if (d.phase === 'ready' && b.action === 'takeover') d.ready[team] = false;
    W.bump(m); W.board(client, m);
    return { ok: true, token: t };
  }
  if (b.action === 'bot') {
    if (!m.test) return { error: 'Bots can only play in test matches.' };
    if (!team || (d.seats[team] && d.seats[team] !== 'bot')) return { error: 'That side is taken.' };
    d.seats[team] = 'bot'; d.ready[team] = true;
    W.bump(m); W.board(client, m);
    if (d.phase === 'ready' && d.ready[1] && d.ready[2]) await W.serial(m.id, () => W.begin(client, gid, m));
    return { ok: true };
  }
  if (!mine) return { error: 'Join as Blue or Red captain first.' };
  if (b.action === 'leave') {
    d.seats[mine] = null; d.ready[mine] = false;
    W.bump(m); W.board(client, m);
    return { ok: true, token: null };
  }
  if (b.action === 'unready') {
    if (d.phase !== 'ready') return { ok: true };
    d.ready[mine] = false;
    W.bump(m); W.board(client, m);
    return { ok: true };
  }
  if (b.action === 'ready') {
    if (d.phase !== 'ready') return { ok: true };
    d.ready[mine] = true;
    W.bump(m); W.board(client, m);
    if (d.ready[1] && d.ready[2]) await W.serial(m.id, () => W.begin(client, gid, m));
    return { ok: true };
  }
  const cur = W.turnOf(d);
  if (!cur || cur[0] !== mine) return { error: 'It\'s not your turn.' };
  const lane = ['top', 'jungle', 'mid', 'adc', 'support'].includes(b.lane) ? b.lane : null;
  if (b.action === 'hover') {
    const c = D()._data()?.byId[b.champ];
    if (!c) return { error: 'Unknown champion.' };
    if (W.used(d).has(c.id)) return { error: `${c.name} is already banned or picked.` };
    d.hover = { id: c.id };
    W.bump(m);
    return { ok: true };
  }
  if ((b.action === 'lock' || b.action === 'none') && d.startsAt && Date.now() < d.startsAt) return { error: 'The draft starts in a moment!' };
  if (b.action === 'lock' || b.action === 'none') {
    const step = d.step;
    let err = null;
    await W.serial(m.id, async () => {
      if (d.step !== step || W.turnOf(d)?.[0] !== mine) { err = 'Too late — the turn moved on.'; return; }
      if (b.action === 'lock') {
        const want = typeof b.champ === 'string' ? D()._data()?.byId[b.champ] : null;
        if (want && !W.used(d).has(want.id)) d.hover = { id: want.id };
        if (!d.hover || W.used(d).has(d.hover.id)) { err = 'Hover a champion first.'; return; }
        await W.apply(client, gid, m, d.hover.id, cur[1] === 'pick' ? lane : null);
      } else if (cur[1] === 'ban') await W.apply(client, gid, m, null);
      else { const role = lane ?? W.nextRole(d, mine); await W.apply(client, gid, m, W.randomFor(d, role)?.id ?? null, role); }
    });
    return err ? { error: err } : { ok: true };
  }
  return { error: 'Unknown action.' };
}

module.exports = { publicBase: () => (server ? baseUrl : null), cardSig, start, stop, running, urlFor, personalUrl, personalVetoUrl, _whoFrom: whoFrom, _sign: sign, urlForVeto, wake, watching, notify, newKey, playersOf, _act: act, _state: state, _server: () => server, visitorIp };
