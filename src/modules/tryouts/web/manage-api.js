// The Tryout Manager dashboard (2.2): a web workspace for managers, served by the bot on the same web server and
// Cloudflare tunnel as the drafter and the recruitment API (e.g. https://draft.ntnuiesport.com/manage/tryouts/).
//
// There is still ONE recruitment system: the dashboard reads the bot's recruitment data (manage-views.js) and every
// change goes through tryouts/actions.js, the same code the Discord manager panels use where they overlap. Discord
// stays the place for communication, notifications, voice, channels and roles, and keeps working on its own.
//
// Security
//   • Sign-in: the same Discord OAuth2 sign-in and signed session cookie as the Tryouts page (web/auth.js, scope
//     identify). The person's Discord id always comes from the cookie, never from the browser.
//   • Permissions are decided by the BOT on every request, from the person's CURRENT Discord roles (fetched from
//     Discord, cached 20 s; sensitive requests fetch again): Tryout Managers see only the games they manage, Recruitment
//     Admins and the board see all, and admin-only work (publishing, internal exports, settings, linking channels)
//     stays admin-only. Applicants and other members get nothing but "not a manager".
//   • Every change needs X-CSRF-Token (from /me), an allowed Origin and JSON; changes are rate limited per manager.
//   • Idempotency-Key: a repeated request (double click, retry after a dropped connection) gets the first answer
//     instead of running twice.
//   • The page has a strict Content-Security-Policy (own scripts only) and is never framed.
//
// Live updates: GET /api/manage/v1/sync long-polls (≤ 25 s) and answers the moment the round's revision changes,
// whatever changed it (the website, Discord, an applicant, the 30-second scheduler). docs/MANAGER-DASHBOARD.md.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const store = require('../../../store');
const csv = require('../../../util/csv');
const { GAMES, ORDER } = require('../games');
const S = require('../state');
const A = require('../actions');
const Auth = require('./auth');
const MV = require('./manage-views');

const PREFIX = '/api/manage/v1';
const PAGE_PATH = '/manage/tryouts';
const DIR = path.join(__dirname, 'manage');
const MAX_BODY = 60_000;
const STATUS = { invalid: 400, closed: 409, stale: 409, busy: 409, conflict: 409, not_found: 404, forbidden: 403, persist: 503, unavailable: 503, signin: 401 };

const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https://cdn.discordapp.com data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function send(req, res, code, body, { headers = {}, cache = 'no-store', type = 'application/json; charset=utf-8' } = {}) {
  if (res.writableEnded) return true;
  let data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  const h = { 'Content-Type': type, 'Cache-Control': cache, ...SECURITY, ...headers };
  if (/\bgzip\b/.test(String(req.headers?.['accept-encoding'] ?? '')) && data.length > 1200) { data = zlib.gzipSync(data, { level: 5 }); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  res.writeHead(code, h);
  res.end(data);
  return true;
}
const fail = (req, res, code, error, extra = {}) => send(req, res, STATUS[code] ?? 400, { error, code, ...extra });

// ── Flood protection ─────────────────────────────────────────
const hits = new Map();
function limited(key, max, windowMs = 60_000) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || now - h.t > windowMs) { h = { n: 0, t: now }; hits.set(key, h); }
  h.n++;
  if (hits.size > 20_000) for (const [k, v] of hits) if (now - v.t > 600_000) hits.delete(k);
  return h.n > max;
}

// ── Who is asking: the manager's CURRENT Discord roles ───────
const memberCache = new Map(); // uid → { at, member, state }
async function memberOf(client, gid, uid, { force = false } = {}) {
  const hit = memberCache.get(uid);
  if (!force && hit && Date.now() - hit.at < 20_000) return hit;
  const ready = typeof client?.isReady === 'function' ? client.isReady() : Boolean(client);
  if (!ready || !gid) return { state: 'unknown' };
  const guild = client.guilds?.cache?.get?.(gid) ?? await client.guilds?.fetch?.(gid).catch(() => null);
  if (!guild) return { state: 'unknown' };
  let out;
  try {
    const m = await guild.members.fetch({ user: uid, force: true });
    out = m ? { at: Date.now(), state: 'member', member: m } : { at: Date.now(), state: 'not_member' };
  } catch (err) {
    out = [10007, 10013].includes(err?.code) || /Unknown (Member|User)/i.test(String(err?.message)) ? { at: Date.now(), state: 'not_member' } : { state: 'unknown' };
  }
  if (out.at) { memberCache.set(uid, out); if (memberCache.size > 2000) memberCache.delete(memberCache.keys().next().value); }
  return out;
}
/** → { uid, name, admin, games[] } or null when this person manages nothing. */
function rights(gid, mem) {
  if (mem?.state !== 'member') return null;
  const i = { guildId: gid, member: mem.member };
  const games = S.managedGames(i);
  if (!games.length) return null;
  return { admin: S.isAdmin(i), games };
}
/** Rounds this manager may open (their games; archived included, newest first). */
const visibleRounds = (gid, r) => S.campaigns(gid).filter((c) => r.games.includes(c.game));
const roundSummary = (c) => ({ id: c.id, name: c.name, game: c.game, gameName: GAMES[c.game]?.name, short: GAMES[c.game]?.short, status: c.status, statusLabel: S.CAMPAIGN_STATUS[c.status]?.label ?? c.status, test: Boolean(c.test), applicants: S.activeApps(c).length, live: Object.values(c.sessions ?? {}).some((s) => s.status === 'live'), createdAt: c.createdAt });

// ── Idempotency (a repeated request gets the first answer) ───
const done = new Map(); // `${uid}|${key}` → { at, promise }
function once(uid, key, fn) {
  if (!key) return fn();
  const k = `${uid}|${String(key).slice(0, 80)}`;
  const now = Date.now();
  for (const [x, v] of done) if (now - v.at > 10 * 60_000) done.delete(x); else break;
  const hit = done.get(k);
  if (hit) return hit.promise.then((r) => ({ ...r, body: { ...r.body, repeated: true } }));
  const promise = Promise.resolve().then(fn);
  done.set(k, { at: now, promise });
  if (done.size > 5000) done.delete(done.keys().next().value);
  return promise;
}

// ── Live updates: long polling ───────────────────────────────
const waiters = new Set(); // { gid, cid, rev, finish }
let wakeTimer = null;
store.onChange(() => {
  if (wakeTimer || !waiters.size) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    for (const w of [...waiters]) {
      const c = S.campaign(w.gid, w.cid);
      const now = c ? MV.roundRev(w.gid, c) : 'gone';
      if (now !== w.rev) w.finish(now);
    }
  }, 120);
  wakeTimer.unref?.();
});

// ── Reading requests ─────────────────────────────────────────
function readJson(req) {
  return new Promise((resolve) => {
    if (!/^application\/json\b/i.test(String(req.headers?.['content-type'] ?? ''))) { req.resume?.(); return resolve({ error: 'Send JSON (Content-Type: application/json).' }); }
    let raw = ''; let over = false;
    // too big: stop keeping it (the rest is read and dropped, so the answer still reaches the browser)
    req.on('data', (chunk) => { if (over) return; raw += chunk; if (raw.length > MAX_BODY) { over = true; raw = ''; resolve({ error: 'That request is too big.', tooBig: true }); } });
    req.on('end', () => { if (over) return; try { const j = JSON.parse(raw || '{}'); resolve(j && typeof j === 'object' && !Array.isArray(j) ? { body: j } : { error: 'Send a JSON object.' }); } catch { resolve({ error: 'That isn\'t valid JSON.' }); } });
    req.on('error', () => resolve({ error: 'The request was cut off.' }));
  });
}
/** Only plain JSON values go further (no prototype tricks, bounded sizes). */
function cleanValue(v, depth = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.slice(0, 4000);
  if (depth > 4) return null;
  if (Array.isArray(v)) return v.slice(0, 300).map((x) => cleanValue(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) if (!['__proto__', 'constructor', 'prototype'].includes(k)) out[k.slice(0, 40)] = cleanValue(x, depth + 1);
    return out;
  }
  return null;
}

// ── Files ────────────────────────────────────────────────────
const fileCache = new Map();
function file(name) {
  if (!fileCache.has(name)) fileCache.set(name, fs.readFileSync(path.join(DIR, name)));
  return fileCache.get(name);
}
// 2.3: the page is split into several scripts (manage/js/…, loaded in order by index.html) and uses the bot's own game
// and role icons. Only files in these lists are ever served (no paths from the browser reach the disk).
const SCRIPTS = (() => {
  const out = new Set();
  for (const sub of ['js', 'js/views']) { try { for (const f of fs.readdirSync(path.join(DIR, sub))) if (/^[a-z0-9-]+\.js$/.test(f)) out.add(`${sub}/${f}`); } catch { /* none */ } }
  return out;
})();
const ASSET_DIR = path.join(__dirname, '..', '..', '..', '..', 'assets');
const ASSETS = {
  'game-lol.png': 'emojis/game_lol.png', 'game-val.png': 'emojis/game_val.png', 'game-ow.png': 'emojis/game_ow.png',
  'role-top.png': 'emojis/lol_top.png', 'role-jungle.png': 'emojis/lol_jungle.png', 'role-mid.png': 'emojis/lol_mid.png', 'role-adc.png': 'emojis/lol_adc.png', 'role-support.png': 'emojis/lol_support.png', 'role-fill.png': 'emojis/lol_fill.png',
  'banner-lol.jpg': 'banners/banner-recruit-lol.jpg', 'banner-val.jpg': 'banners/banner-recruit-val.jpg', 'banner-cs2.jpg': 'banners/banner-recruit-cs2.jpg', 'banner-ow.jpg': 'banners/banner-recruit-ow.jpg', 'banner-dl.jpg': 'banners/banner-recruit-deadlock.jpg',
};
const assetCache = new Map();
function asset(name) {
  if (!ASSETS[name]) return null;
  if (!assetCache.has(name)) { try { assetCache.set(name, fs.readFileSync(path.join(ASSET_DIR, ASSETS[name]))); } catch { assetCache.set(name, null); } }
  return assetCache.get(name);
}
const VERSION = (() => { try { return require('../../../../package.json').version; } catch { return 'dev'; } })();

// ── Actions: who may run what ────────────────────────────────
// level: manager (anyone who manages the round's game) · admin (Recruitment Admins and the board)
// fresh: re-check the person's Discord roles right now (not from the 20-second cache) before running it
// Admin area (not tied to one round). manager = may run it for the games they manage; admin = Recruitment Admins.
const ADMIN_OPS = {
  'round.create': { run: (x, b) => A.createRound(x, b) },
  'round.copy': { run: (x, b, gid) => A.copyRound(x, S.campaign(gid, String(b.from ?? '')), b) },
  'test.create': { run: (x, b) => A.createTestRound(x, String(b.game ?? ''), b.size) },
  'test.clean': { run: (x, b, gid) => A.cleanTestRound(x, S.campaign(gid, String(b.cid ?? ''))), fresh: true },
  'setup.set': { run: (x, b) => A.setSetup(x, String(b.key ?? ''), b.game ?? null, b.value ?? null), level: 'admin', fresh: true },
};
const OPS = {
  'app.set': { run: (x, c, b) => A.setApp(x, c, String(b.uid), b.set, b.expect) },
  'app.note': { run: (x, c, b) => A.addNote(x, c, String(b.uid), { text: b.text, tags: b.tags, sid: b.sid ?? null, gno: b.gno ?? null, rec: b.rec ?? null }) },
  'app.noteEdit': { run: (x, c, b) => A.editNote(x, c, String(b.uid), String(b.id), { text: b.text, tags: b.tags, rec: b.rec }) },
  'app.eval': { run: (x, c, b) => A.saveEvaluation(x, c, String(b.uid), b.values, { sid: b.sid ?? null, gno: b.gno ?? null }) },
  'app.closePending': { run: (x, c, b) => A.closePending(x, c, String(b.uid)), fresh: true },
  handover: { run: (x, c, b) => A.addHandover(x, c, b.text) },
  'bulk.preview': { run: (x, c, b) => A.bulkPreview(x, c, b.kind, b.uids, b.sid ?? null) },
  'bulk.run': { run: (x, c, b) => A.bulkRun(x, c, b.token), fresh: true },
  'session.create': { run: (x, c, b) => A.createSession(x, c, b.fields) },
  'session.edit': { run: (x, c, b) => A.editSession(x, c, String(b.sid), b.fields, b.rev ?? null), fresh: true },
  'session.cancel': { run: (x, c, b) => A.cancelSession(x, c, String(b.sid)), fresh: true },
  'session.start': { run: (x, c, b) => A.startSession(x, c, String(b.sid)), fresh: true },
  'session.repair': { run: (x, c, b) => A.startSession(x, c, String(b.sid), { repairOnly: true }) },
  'session.end': { run: (x, c, b) => A.endSession(x, c, String(b.sid)), fresh: true },
  'session.managers': { run: (x, c, b) => A.setSessionManagers(x, c, String(b.sid), b.uids) },
  'session.invite': { run: (x, c, b) => A.invite(x, c, String(b.sid), b.uids), fresh: true },
  'session.uninvite': { run: (x, c, b) => A.cancelInvite(x, c, String(b.sid), String(b.uid)) },
  'session.remind': { run: (x, c, b) => A.remindPending(x, c, String(b.sid)) },
  'session.checkin': { run: (x, c, b) => A.checkIn(x, c, String(b.sid), String(b.uid), b.on !== false) },
  'session.checkinWaiting': { run: (x, c, b) => A.checkInWaiting(x, c, String(b.sid)) },
  'session.move': { run: (x, c, b) => A.moveMember(x, c, String(b.sid), String(b.uid), b.target) },
  'session.standby': { run: (x, c, b) => A.setStandby(x, c, String(b.sid), String(b.uid), b.on !== false) },
  'session.away': { run: (x, c, b) => A.setAway(x, c, String(b.sid), String(b.uid), b.on !== false) },
  'game.staff': { run: (x, c, b) => A.setGameStaff(x, c, String(b.sid), b.no, b.uids) },
  'game.new': { run: (x, c, b) => A.newGame(x, c, String(b.sid), { copyFrom: b.copyFrom ?? null }) },
  'game.roster': { run: (x, c, b) => A.setRoster(x, c, String(b.sid), b.no, b.teams, b.base ?? null) },
  'game.discard': { run: (x, c, b) => A.discardRoster(x, c, String(b.sid), b.no) },
  'game.publish': { run: (x, c, b) => A.publishGame(x, c, String(b.sid), b.no, b.base ?? null) },
  'game.voice': { run: (x, c, b) => A.gameVoice(x, c, String(b.sid), b.no, b.to === 'team' ? 'team' : 'wait') },
  'game.finish': { run: (x, c, b) => A.finishGame(x, c, String(b.sid), b.no) },
  'game.cancel': { run: (x, c, b) => A.cancelGame(x, c, String(b.sid), b.no) },
  'game.time': { run: (x, c, b) => A.setGameTime(x, c, String(b.sid), b.no, b.at) },
  'team.create': { run: (x, c, b) => A.createTeam(x, c, { name: b.name, track: b.track }) },
  'team.edit': { run: (x, c, b) => A.editTeam(x, c, String(b.tid), { name: b.name, track: b.track }, b.rev ?? null) },
  'team.delete': { run: (x, c, b) => A.deleteTeam(x, c, String(b.tid)) },
  'team.place': { run: (x, c, b) => A.placeMember(x, c, String(b.uid), b.to ? String(b.to) : null, 'from' in b ? (b.from ? String(b.from) : null) : undefined, b.fields ?? {}) },
  'team.member': { run: (x, c, b) => A.setMember(x, c, String(b.tid), String(b.uid), b.fields ?? {}) },
  'team.text': { run: (x, c, b) => A.setAnnouncementText(x, c, { intro: b.intro, outro: b.outro }) },
  'team.approve': { run: (x, c, b) => A.approveTeam(x, c, String(b.tid), b.on !== false) },
  'team.onboard': { run: (x, c, b) => A.setOnboarding(x, c, String(b.tid), b.uid ? String(b.uid) : null, b.fields ?? {}) },
  'test.tools': { run: (x, c, b) => A.testTools(x, c, String(b.what), b.n) },
  'team.link': { run: (x, c, b) => A.linkExisting(x, c, String(b.tid), b.kind ?? null, b.id ?? null), level: 'admin', fresh: true },
  'pub.preflight': {
    run: async (x, c) => {
      const r = await require('../publish').preflight(x.client, x.gid, c, null);
      // remembered, so the final review shows when the last check ran and whether it passed
      c.announcement ??= {};
      Object.assign(c.announcement, { preflightAt: Date.now(), preflightOk: !r.errors.length, preflightBy: x.by });
      store.save();
      return { ok: !r.errors.length, errors: r.errors.map((e) => MV.plain(e)), warnings: (r.warnings ?? []).map((e) => MV.plain(e)) };
    },
    level: 'admin', discord: true,
  },
  'pub.publish': { run: (x, c, b) => A.publish(x, c, { confirmName: b.confirmName }), level: 'admin', fresh: true },
  'pub.resume': { run: (x, c, b) => A.resumeOrRepair(x, c, { only: b.only ?? null }), level: 'admin', fresh: true },
  'pub.stop': { run: (x, c) => A.stopPublish(x, c), level: 'admin', fresh: true },
  'pub.dismiss': { run: (x, c, b) => A.dismissRole(x, c, String(b.tid), String(b.uid)), level: 'admin' },
  'round.edit': { run: (x, c, b) => A.editRound(x, c, b.fields ?? {}) },
  'round.applications': { run: (x, c, b) => A.setApplications(x, c, Boolean(b.open)) },
  'settings.criteria': { run: (x, c, b) => A.setCriteria(x, c.game, b.list), level: 'admin', fresh: true },
};

// ── The handler ──────────────────────────────────────────────
/** Handles /manage/tryouts… and /api/manage/…; returns true when it answered. env = { client, ip(req) } */
async function handle(req, res, url, env = {}) {
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const isPage = p === PAGE_PATH || p.startsWith(`${PAGE_PATH}/`) || p === '/manage';
  if (!isPage && !(p === '/api/manage' || p.startsWith('/api/manage/'))) return false;
  const method = req.method ?? 'GET';
  const ip = env.ip ? env.ip(req) : String(req.socket?.remoteAddress ?? '?');
  const client = env.client;
  const cfg = Auth.config();
  const gid = cfg.guildId || store.guildIds()[0];
  if (limited(`${ip}|all`, 900)) return send(req, res, 429, { error: 'Too many requests. Wait a minute.', code: 'busy' });

  // ── the page and its files (same origin as the API: the session cookie works without third-party cookies) ──
  if (isPage) {
    if (method !== 'GET') return fail(req, res, 'not_found', 'Not found.');
    if (p === '/manage' || p === PAGE_PATH) {
      if (!url.pathname.endsWith('/')) return send(req, res, 302, '', { headers: { Location: `${PAGE_PATH}/` }, type: 'text/plain' });
      return send(req, res, 200, file('index.html').toString('utf8').replace(/\{\{V\}\}/g, VERSION), { type: 'text/html; charset=utf-8', cache: 'no-cache', headers: { 'Content-Security-Policy': PAGE_CSP } });
    }
    const name = p.slice(PAGE_PATH.length + 1);
    // scripts and styles: versioned by the bot version (?v=) in index.html; revalidated so an update shows at once
    const etag = `"${VERSION}"`;
    const fresh = (type) => (req.headers?.['if-none-match'] === etag ? send(req, res, 304, '', { type, cache: 'no-cache', headers: { ETag: etag } }) : null);
    if (name === 'app.css') return fresh('text/css; charset=utf-8') ?? send(req, res, 200, file('app.css'), { type: 'text/css; charset=utf-8', cache: 'no-cache', headers: { ETag: etag } });
    if (SCRIPTS.has(name)) return fresh('text/javascript; charset=utf-8') ?? send(req, res, 200, file(name), { type: 'text/javascript; charset=utf-8', cache: 'no-cache', headers: { ETag: etag } });
    const m = name.match(/^assets\/([a-z0-9-]+\.(png|jpg))$/);
    if (m) { const buf = asset(m[1]); if (buf) return send(req, res, 200, buf, { type: m[2] === 'png' ? 'image/png' : 'image/jpeg', cache: 'public, max-age=86400' }); }
    return fail(req, res, 'not_found', 'Not found.');
  }

  const route = p.slice(PREFIX.length) || '/';
  const parts = route.split('/').filter(Boolean);
  try {
    const session = Auth.sessionOf(req);
    // ── who am I ──
    if (method === 'GET' && route === '/me') {
      if (limited(`${ip}|me`, 120)) return send(req, res, 429, { error: 'Too many requests.', code: 'busy' });
      const login = `/api/recruit/v1/auth/login?return=${encodeURIComponent(`${cfg.publicUrl || ''}${PAGE_PATH}/`)}`;
      if (!session) return send(req, res, 200, { signedIn: false, signIn: Auth.enabled(cfg), login, version: VERSION });
      const mem = await memberOf(client, gid, session.uid);
      if (mem.state === 'unknown') return fail(req, res, 'unavailable', 'I can\'t reach Discord right now to check your roles. Try again in a minute.', { retry: true });
      const r = rights(gid, mem);
      const user = { id: session.uid, name: mem.member?.displayName ?? session.name, avatar: session.avatar ? `https://cdn.discordapp.com/avatars/${session.uid}/${encodeURIComponent(session.avatar)}.png?size=64` : null };
      if (!r) return send(req, res, 200, { signedIn: true, manager: false, user, member: mem.state === 'member', login, version: VERSION, csrf: Auth.csrfFor(session) });
      const rounds = visibleRounds(gid, r).map(roundSummary).sort((a, b) => (a.status === 'archived') - (b.status === 'archived') || ORDER.indexOf(a.game) - ORDER.indexOf(b.game) || b.createdAt - a.createdAt);
      return send(req, res, 200, { signedIn: true, manager: true, user, admin: r.admin, games: r.games.map((g) => ({ key: g, name: GAMES[g].name, short: GAMES[g].short })), rounds, csrf: Auth.csrfFor(session), expiresAt: session.exp, version: VERSION, discord: Boolean(client?.isReady?.() ?? client) });
    }
    if (!session) return send(req, res, 401, { error: 'Please sign in with Discord.', code: 'signin', signIn: true });

    // every other request: a manager of the round's game, checked against their current Discord roles
    const isWrite = method === 'POST';
    if (isWrite) {
      if (!originOk(req, cfg)) return fail(req, res, 'forbidden', 'Not allowed from this site.');
      if (!Auth.csrfOk(req, session)) return fail(req, res, 'forbidden', 'Your page is out of date. Reload it and try again.', { reload: true });
      if (limited(`u${session.uid}|write`, 240)) return send(req, res, 429, { error: 'Too many changes at once. Wait a moment.', code: 'busy' });
    } else if (limited(`u${session.uid}|read`, 400)) return send(req, res, 429, { error: 'Too many requests. Wait a moment.', code: 'busy' });

    // ── live updates (long polling) ──
    if (method === 'GET' && route === '/sync') {
      const cid = String(url.searchParams.get('cid') ?? '');
      const mem = await memberOf(client, gid, session.uid);
      const r = rights(gid, mem);
      if (!r) return mem.state === 'unknown' ? fail(req, res, 'unavailable', 'Discord can\'t be reached.') : fail(req, res, 'forbidden', 'Only Tryout Managers can use the dashboard.');
      const c = S.campaign(gid, cid);
      if (!c || !r.games.includes(c.game)) return fail(req, res, 'not_found', 'That round isn\'t available.');
      const have = String(url.searchParams.get('rev') ?? '');
      const now = MV.roundRev(gid, c);
      if (have !== now) return send(req, res, 200, { changed: true, rev: now });
      if ([...waiters].filter((w) => w.uid === session.uid).length >= 6) return send(req, res, 200, { changed: false, rev: now });
      return new Promise((resolve) => {
        let finished = false;
        const w = { gid, cid, rev: have, uid: session.uid };
        const timer = setTimeout(() => w.finish(null), Math.min(25_000, Number(process.env.MANAGE_POLL_MS) || 25_000));
        timer.unref?.();
        w.finish = (rev) => {
          if (finished) return; finished = true;
          waiters.delete(w); clearTimeout(timer);
          const latest = S.campaign(gid, cid);
          const cur = rev ?? (latest ? MV.roundRev(gid, latest) : 'gone');
          resolve(send(req, res, 200, { changed: cur !== have, rev: cur }));
        };
        req.on('close', () => { if (!finished) { finished = true; waiters.delete(w); clearTimeout(timer); resolve(true); } });
        waiters.add(w);
      });
    }

    // ── all divisions at once (Recruitment Admins) and the Admin area ──
    if (parts[0] === 'overview' || parts[0] === 'admin') {
      const fresh = isWrite && ADMIN_OPS[String(url.searchParams.get('op') ?? '')]?.fresh;
      const mem = await memberOf(client, gid, session.uid, { force: Boolean(fresh) });
      if (mem.state === 'unknown') return fail(req, res, 'unavailable', 'I can\'t reach Discord right now to check your roles. Nothing was changed: try again in a minute.', { retry: true });
      const r = rights(gid, mem);
      if (!r) return fail(req, res, 'forbidden', 'Only Tryout Managers can use the dashboard.');
      const mine = visibleRounds(gid, r);
      if (method === 'GET' && parts[0] === 'overview' && parts.length === 1) {
        if (!r.admin) return fail(req, res, 'forbidden', 'The all-games overview is for Recruitment Admins and the board.');
        return send(req, res, 200, { rounds: MV.crossOverview(gid, mine.filter((c) => c.status !== 'archived')), now: Date.now() });
      }
      if (method === 'GET' && parts[0] === 'admin' && parts.length === 1) {
        const v = MV.adminView(gid, client, mine);
        return send(req, res, 200, { ...v, admin: r.admin, games: v.games.filter((g) => r.games.includes(g.key)), setup: r.admin ? v.setup : null, managers: r.admin ? v.managers : null });
      }
      if (method === 'GET' && parts[0] === 'admin' && parts[1] === 'resources' && parts.length === 2) {
        if (!r.admin) return fail(req, res, 'forbidden', 'Only Recruitment Admins can change the setup.');
        return send(req, res, 200, await resources(client, gid));
      }
      if (isWrite && parts[0] === 'admin' && parts[1] === 'action' && parts.length === 2) {
        const op2 = ADMIN_OPS[String(url.searchParams.get('op') ?? '')];
        if (!op2) return fail(req, res, 'invalid', 'Unknown action.');
        if (op2.level === 'admin' && !r.admin) return fail(req, res, 'forbidden', 'Only Recruitment Admins and the board can do that.');
        if (store.readOnly?.()) return fail(req, res, 'persist', 'The bot is in recovery mode and can\'t save anything right now.');
        const body = await readJson(req);
        if (body.error) return send(req, res, body.tooBig ? 413 : 400, { error: body.error, code: 'invalid' });
        const input = cleanValue(body.body) ?? {};
        const ctx = { client: Boolean(client?.isReady?.() ?? client) ? client : null, gid, by: session.uid, admin: r.admin, games: r.games, source: 'web' };
        const key = req.headers?.['idempotency-key'];
        const out = await once(session.uid, key ? `admin|${url.searchParams.get('op')}|${key}` : null, async () => {
          const result = await op2.run(ctx, input, gid);
          return { status: result?.error ? (STATUS[result.code] ?? 400) : 200, body: result ?? { ok: true } };
        });
        return send(req, res, out.status, out.body);
      }
      return fail(req, res, 'not_found', 'Not found.');
    }

    if (parts[0] !== 'rounds' || !parts[1]) return fail(req, res, 'not_found', 'Not found.');
    const c = S.campaign(gid, parts[1]);
    const op = isWrite && parts[2] === 'action' ? OPS[String(url.searchParams.get('op') ?? '')] : null;
    const sensitive = (isWrite && op?.fresh) || (method === 'GET' && parts[2] === 'export.csv');
    const mem = await memberOf(client, gid, session.uid, { force: sensitive });
    if (mem.state === 'unknown') return fail(req, res, 'unavailable', 'I can\'t reach Discord right now to check your roles. Nothing was changed: try again in a minute.', { retry: true });
    const r = rights(gid, mem);
    if (!r) return fail(req, res, 'forbidden', 'Only Tryout Managers can use the dashboard.');
    if (!c || !r.games.includes(c.game)) return fail(req, res, 'not_found', 'That round isn\'t available to you.');
    const me = { uid: session.uid, admin: r.admin };
    const discordUp = Boolean(client?.isReady?.() ?? client);
    const snap = () => MV.snapshot(gid, c, me, { client, discord: discordUp });

    if (method === 'GET' && parts.length === 2) {
      const have = url.searchParams.get('have');
      const rev = MV.roundRev(gid, c);
      if (have && have === rev) return send(req, res, 200, { same: true, rev });
      return send(req, res, 200, snap());
    }
    if (method === 'GET' && parts[2] === 'apps' && parts[3] && parts.length === 4) {
      const d = MV.applicantDetail(gid, c, parts[3]);
      return d ? send(req, res, 200, d) : fail(req, res, 'not_found', 'That application no longer exists.');
    }
    if (method === 'GET' && parts[2] === 'sessions' && parts[3] && parts[4] === 'voice') {
      const s = c.sessions?.[parts[3]];
      if (!s) return fail(req, res, 'not_found', 'That session no longer exists.');
      return send(req, res, 200, await A.voiceOf({ client: discordUp ? client : null, gid, by: session.uid }, c, s));
    }
    if (method === 'GET' && parts[2] === 'announcement' && parts.length === 3) {
      if (!r.admin) return fail(req, res, 'forbidden', 'The publication workspace is for Recruitment Admins and the board.');
      return send(req, res, 200, MV.announcement(gid, c));
    }
    if (method === 'GET' && parts[2] === 'managers' && parts.length === 3) return send(req, res, 200, { managers: await managerList(client, gid, c) });
    if (method === 'GET' && parts[2] === 'resources' && parts.length === 3) {
      if (!r.admin) return fail(req, res, 'forbidden', 'Only Recruitment Admins can link existing channels and roles.');
      return send(req, res, 200, await resources(client, gid));
    }
    if (method === 'GET' && parts[2] === 'export.csv' && parts.length === 3) {
      // a download link: it carries the CSRF token, so another site can't make a manager's browser export
      if (url.searchParams.get('t') !== Auth.csrfFor(session)) return fail(req, res, 'forbidden', 'This download link is out of date. Reload the dashboard and export again.', { reload: true });
      const scope = url.searchParams.get('scope') ?? 'all';
      const internal = scope === 'internal' || url.searchParams.get('internal') === '1';
      if (internal && !r.admin) return fail(req, res, 'forbidden', 'Only Recruitment Admins and the board can export internal observations.');
      // scope=list: exactly the applicants listed (a filtered view or a selection). An empty list exports nobody: it
      // never falls back to "everyone" (2.3 fix).
      const listed = url.searchParams.has('uids') || url.searchParams.get('pick') === 'list';
      const wanted = String(url.searchParams.get('uids') ?? '').split(',').filter(Boolean);
      if (listed && !wanted.length) return fail(req, res, 'invalid', 'There is nobody to export with these filters.');
      const list = (listed ? wanted.map((u) => c.apps[u]).filter(Boolean) : Object.values(c.apps).filter((a) => a.status !== 'withdrawn'));
      const text = csv.toCsv(require('../export').rows(c, list, { internal }));
      S.history(c, session.uid, `exported ${list.length} applications from the dashboard${internal ? ' (with internal observations)' : ''}`);
      store.save();
      return send(req, res, 200, text, { type: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="${csv.fileName(`recruitment-${c.game}-${c.name}${internal ? '-internal' : ''}${c.test ? '-test' : ''}`)}.csv"` } });
    }

    if (isWrite && parts[2] === 'action' && parts.length === 3) {
      if (!op) return fail(req, res, 'invalid', 'Unknown action.');
      if (op.level === 'admin' && !r.admin) return fail(req, res, 'forbidden', 'Only Recruitment Admins and the board can do that.');
      if (store.readOnly?.()) return fail(req, res, 'persist', 'The bot is in recovery mode and can\'t save anything right now.');
      const body = await readJson(req);
      if (body.error) return send(req, res, body.tooBig ? 413 : 400, { error: body.error, code: 'invalid' });
      const input = cleanValue(body.body) ?? {};
      const ctx = { client: discordUp ? client : null, gid, by: session.uid, admin: r.admin, source: 'web' };
      const key = req.headers?.['idempotency-key'];
      const out = await once(session.uid, key ? `${c.id}|${url.searchParams.get('op')}|${key}` : null, async () => {
        const result = await op.run(ctx, c, input);
        return { status: result?.error ? (STATUS[result.code] ?? 400) : 200, body: result ?? { ok: true } };
      });
      return send(req, res, out.status, { ...out.body, snapshot: snap() });
    }
    return fail(req, res, 'not_found', 'Not found.');
  } catch (err) {
    require('../../../util/safe').report('manager dashboard', err);
    return fail(req, res, 'unavailable', 'Something went wrong on our side. Nothing was changed; please try again.');
  }
}
function originOk(req, cfg) {
  const o = req.headers?.origin;
  return Boolean(o && cfg.origins.has(o));
}
/** People who manage this round's game (for "responsible managers"), from Discord's cache of the manager roles. */
async function managerList(client, gid, c) {
  const guild = client?.guilds?.cache?.get?.(gid);
  if (!guild) return [];
  const st = S.settings(gid);
  const ids = [st.adminRoleId, st.managerRoleId, st.gameRoles?.[c.game], store.guild(gid).board?.roleId].filter(Boolean);
  const out = new Map();
  for (const id of ids) {
    const role = guild.roles?.cache?.get?.(id);
    for (const [uid, m] of role?.members ?? []) if (!m.user?.bot) out.set(uid, m.displayName ?? m.user?.username ?? uid);
  }
  return [...out].map(([uid, name]) => ({ uid, name })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200);
}
/** Existing categories, channels and roles an admin can link to a team. */
async function resources(client, gid) {
  const guild = client?.guilds?.cache?.get?.(gid);
  if (!guild) return { categories: [], text: [], voice: [], roles: [] };
  const chans = [...(guild.channels?.cache?.values?.() ?? [])];
  const pick = (type) => chans.filter((ch) => ch.type === type).map((ch) => ({ id: ch.id, name: ch.name, parent: ch.parent?.name ?? null })).sort((a, b) => String(a.parent).localeCompare(String(b.parent)) || a.name.localeCompare(b.name)).slice(0, 400);
  const roles = [...(guild.roles?.cache?.values?.() ?? [])].filter((x) => x.id !== gid && !x.managed).map((x) => ({ id: x.id, name: x.name })).slice(0, 400);
  return { categories: pick(4), text: pick(0), voice: pick(2), roles };
}

/** The address of the dashboard (null when the website isn't set up): used for the Discord buttons. */
function dashboardUrl(hash = '') {
  const base = Auth.config().publicUrl;
  return base ? `${base}${PAGE_PATH}/${hash ? `#${hash}` : ''}` : null;
}

module.exports = { handle, dashboardUrl, PREFIX, PAGE_PATH, OPS, ADMIN_OPS, SCRIPTS, _hits: hits, _memberCache: memberCache, _waiters: waiters, _done: done, cleanValue };
