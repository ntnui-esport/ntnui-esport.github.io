// The recruitment API for the website (ntnuiesport.com/tryouts/), served by the bot itself on the same web server as
// the draft website (inhouse/draftweb.js → the Cloudflare tunnel, e.g. https://draft.ntnuiesport.com). There is no
// second database and no second copy of the rules: every read comes from the bot's recruitment data (views.js) and
// every change goes through the same shared code Discord uses (service.js → lifecycle.js → store.persist()).
//
// Public (no sign-in):
//   GET  /api/recruit/v1/public                       running rounds, sessions, dates, tracks, FAQ (no test rounds)
//   GET  /api/recruit/v1/rounds/:cid/form             the form for that round's game
// Sign-in (Discord OAuth2, scope identify):
//   GET  /api/recruit/v1/auth/login?return=<page>     → Discord
//   GET  /api/recruit/v1/auth/callback                ← Discord (sets the session cookie, back to the page)
//   POST /api/recruit/v1/auth/logout
// The signed-in applicant (own data only; changes need X-CSRF-Token, an allowed Origin and server membership):
//   GET  /api/recruit/v1/me                           who am I, membership, my applications, drafts, invitations
//   PUT  /api/recruit/v1/rounds/:cid/steps/:n         save one step (1 player info · 2 team & roles · 3 availability)
//   DELETE /api/recruit/v1/rounds/:cid/draft          discard the unfinished application / edit
//   POST /api/recruit/v1/rounds/:cid/submit           submit (or save an edit)
//   POST /api/recruit/v1/rounds/:cid/availability     update availability after submitting
//   POST /api/recruit/v1/rounds/:cid/withdraw
//   POST /api/recruit/v1/rounds/:cid/invites/:sid/confirm       { ver }
//   POST /api/recruit/v1/rounds/:cid/invites/:sid/reschedule    { ver, note, canAttend[] }
//   POST /api/recruit/v1/rounds/:cid/contact          { message }
// Files: GET /recruit/ (stand-alone Tryouts page) · GET /recruit/app.js (the page script the website loads)
//
// docs/API.md describes every request and answer.

const fs = require('fs');
const path = require('path');
const store = require('../../../store');
const S = require('../state');
const Svc = require('../service');
const Auth = require('./auth');
const V = require('./views');

const PREFIX = '/api/recruit/v1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 20_000;
const STATUS = { invalid: 400, closed: 409, stale: 409, busy: 409, not_found: 404, forbidden: 403, persist: 503, unavailable: 503 };
const invite = () => process.env.RECRUIT_DISCORD_INVITE || 'https://discord.gg/ntnuiesport';

// ── Answers ──────────────────────────────────────────────────
const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" };
function corsHeaders(req, cfg) {
  const origin = req.headers?.origin;
  if (!origin || !cfg.origins.has(origin)) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' };
}
function send(req, res, code, body, { cfg = Auth.config(), headers = {}, cache = 'no-store', type = 'application/json; charset=utf-8' } = {}) {
  if (res.writableEnded) return null;
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': cache, ...SECURITY, ...corsHeaders(req, cfg), ...headers });
  res.end(data);
  return null;
}
const fail = (req, res, code, error, extra = {}) => send(req, res, STATUS[code] ?? 400, { error, code, ...extra });

// ── Flood protection ─────────────────────────────────────────
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || now - h.t > windowMs) { h = { n: 0, t: now }; hits.set(key, h); }
  h.n++;
  if (hits.size > 20_000) for (const [k, v] of hits) if (now - v.t > 600_000) hits.delete(k);
  return h.n > max;
}

// ── Reading requests ─────────────────────────────────────────
function readJson(req) {
  return new Promise((resolve) => {
    const type = String(req.headers?.['content-type'] ?? '');
    if (!/^application\/json\b/i.test(type)) { req.resume?.(); return resolve({ error: 'Send JSON (Content-Type: application/json).' }); }
    let raw = '';
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      raw += chunk;
      if (raw.length > MAX_BODY) { done = true; resolve({ error: 'That request is too big.', tooBig: true }); req.destroy?.(); }
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try { const j = JSON.parse(raw || '{}'); resolve(j && typeof j === 'object' && !Array.isArray(j) ? { body: j } : { error: 'Send a JSON object.' }); } catch { resolve({ error: 'That isn\'t valid JSON.' }); }
    });
    req.on('error', () => { if (!done) { done = true; resolve({ error: 'The request was cut off.' }); } });
  });
}

// ── Server membership (checked by the bot itself, cached for a minute) ──
const memberCache = new Map(); // uid → { at, state, member }
async function membership(client, gid, uid) {
  const hit = memberCache.get(uid);
  if (hit && Date.now() - hit.at < (hit.state === 'member' ? 60_000 : 15_000)) return hit; // a new member is seen within 15 s
  const ready = typeof client?.isReady === 'function' ? client.isReady() : Boolean(client);
  if (!ready || !gid) return { state: 'unknown' };
  const guild = client.guilds?.cache?.get?.(gid) ?? await client.guilds?.fetch?.(gid).catch(() => null);
  if (!guild) return { state: 'unknown' };
  let out;
  try {
    const m = await guild.members.fetch({ user: uid, force: false });
    out = m ? { at: Date.now(), state: 'member', member: m } : { at: Date.now(), state: 'not_member' };
  } catch (err) {
    out = [10007, 10013].includes(err?.code) || /Unknown (Member|User)/i.test(String(err?.message)) ? { at: Date.now(), state: 'not_member' } : { state: 'unknown' };
  }
  if (out.at) { memberCache.set(uid, out); if (memberCache.size > 5000) memberCache.delete(memberCache.keys().next().value); }
  return out;
}
const isManagerOf = (gid, mem, game) => Boolean(mem?.member && S.isManager({ guildId: gid, member: mem.member }, game));

/** The round a request is about, if this person may see it (test rounds: only their game's managers). */
function roundFor(gid, cid, mem) {
  const c = S.campaign(gid, String(cid ?? ''));
  if (!c) return null;
  if (V.publicStatus(c)) return { c, preview: false };
  if (c.test && c.status !== 'archived' && isManagerOf(gid, mem, c.game)) return { c, preview: true };
  return null;
}

// ── Files ────────────────────────────────────────────────────
const fileCache = new Map();
function file(name) {
  if (!fileCache.has(name)) fileCache.set(name, fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8'));
  return fileCache.get(name);
}
function page(cfg) {
  const api = cfg.publicUrl || '';
  return file('page.html').replace(/\{\{API\}\}/g, api.replace(/"/g, ''));
}

// ── The handler ──────────────────────────────────────────────
/** Handles /recruit/… and /api/recruit/…; returns true when it answered. env = { client, ip(req) } */
async function handle(req, res, url, env = {}) {
  // 2.2: the Tryout Manager dashboard (/manage/tryouts/ and /api/manage/v1/…) lives next to this API
  if (await require('./manage-api').handle(req, res, url, env)) return true;
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (!(p === '/recruit' || p.startsWith('/recruit/') || p === '/api/recruit' || p.startsWith('/api/recruit/'))) return false;
  const cfg = Auth.config();
  const ip = env.ip ? env.ip(req) : String(req.socket?.remoteAddress ?? '?');
  const method = req.method ?? 'GET';
  const client = env.client;
  const gid = cfg.guildId || store.guildIds()[0];

  if (method === 'OPTIONS') {
    const origin = req.headers?.origin;
    if (!origin || !cfg.origins.has(origin)) { send(req, res, 403, { error: 'Not allowed from this site.', code: 'forbidden' }, { cfg }); return true; }
    send(req, res, 204, '', { cfg, headers: { 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-CSRF-Token', 'Access-Control-Max-Age': '600' } });
    return true;
  }
  if (limited(`${ip}|all`, 600, 60_000)) return tooMany(req, res);

  // files
  if (method === 'GET' && p === '/recruit') { send(req, res, 200, page(cfg), { cfg, type: 'text/html; charset=utf-8', cache: 'no-cache' }); return true; }
  if (method === 'GET' && p === '/recruit/app.js') { send(req, res, 200, file('app.js'), { cfg, type: 'text/javascript; charset=utf-8', cache: 'public, max-age=300' }); return true; }
  if (!p.startsWith(PREFIX)) { fail(req, res, 'not_found', 'Not found.'); return true; }
  const route = p.slice(PREFIX.length) || '/';
  const parts = route.split('/').filter(Boolean);

  try {
    // ── public ──
    if (method === 'GET' && route === '/public') {
      if (limited(`${ip}|public`, 120, 60_000)) return tooMany(req, res);
      send(req, res, 200, { rounds: gid ? V.publicRounds(gid) : [], faq: S.FAQ, tracks: ['competitive', 'community', 'both'].map((t) => ({ id: t, ...S.TRACKS[t] })), invite: invite(), signIn: Auth.enabled(cfg), now: Date.now() }, { cfg, cache: 'public, max-age=30' });
      return true;
    }
    if (method === 'GET' && parts[0] === 'rounds' && parts[2] === 'form' && parts.length === 3) {
      const session = Auth.sessionOf(req);
      const mem = session ? await membership(client, gid, session.uid) : null;
      const r = roundFor(gid, parts[1], mem);
      if (!r) return fail(req, res, 'not_found', 'That recruitment round isn\'t available.'), true;
      send(req, res, 200, { round: V.publicRound(r.c, { preview: r.preview }), form: V.formDef(r.c) }, { cfg });
      return true;
    }

    // ── sign-in ──
    if (method === 'GET' && route === '/auth/login') {
      if (limited(`${ip}|auth`, 20, 60_000)) return tooMany(req, res);
      if (!Auth.enabled(cfg)) return fail(req, res, 'unavailable', 'Signing in on the website isn\'t set up yet. Apply on Discord instead.'), true;
      const go = Auth.begin(url.searchParams.get('return'), cfg);
      send(req, res, 302, '', { cfg, headers: { Location: go.location, 'Set-Cookie': go.setCookie }, type: 'text/plain' });
      return true;
    }
    if (method === 'GET' && route === '/auth/callback') {
      if (limited(`${ip}|auth`, 20, 60_000)) return tooMany(req, res);
      if (!Auth.enabled(cfg)) return fail(req, res, 'unavailable', 'Signing in isn\'t set up.'), true;
      const out = await Auth.finish(req, url.searchParams, cfg);
      if (out.ok) memberCache.delete(out.user.id);
      send(req, res, 302, '', { cfg, headers: { Location: out.location, 'Set-Cookie': out.setCookies }, type: 'text/plain' });
      return true;
    }
    if (method === 'POST' && route === '/auth/logout') {
      if (!originOk(req, cfg)) return fail(req, res, 'forbidden', 'Not allowed from this site.'), true;
      send(req, res, 200, { ok: true }, { cfg, headers: { 'Set-Cookie': Auth.signOutCookie(cfg) } });
      return true;
    }

    // ── signed in ──
    const session = Auth.sessionOf(req);
    if (method === 'GET' && route === '/me') {
      if (limited(`${ip}|me`, 120, 60_000)) return tooMany(req, res);
      if (!session) { send(req, res, 200, { signedIn: false, signIn: Auth.enabled(cfg), invite: invite() }, { cfg }); return true; }
      const mem = await membership(client, gid, session.uid);
      send(req, res, 200, me(gid, session, mem), { cfg });
      return true;
    }
    if (!session) { send(req, res, 401, { error: 'Please sign in with Discord first.', code: 'signin', signIn: true }, { cfg }); return true; }
    if (!['POST', 'PUT', 'DELETE'].includes(method)) return fail(req, res, 'not_found', 'Not found.'), true;
    // every change: allowed site, CSRF token, not flooding, a member of the server
    if (!originOk(req, cfg)) return fail(req, res, 'forbidden', 'Not allowed from this site.'), true;
    if (!Auth.csrfOk(req, session)) return fail(req, res, 'forbidden', 'Your page is out of date. Reload it and try again.', { reload: true }), true;
    if (limited(`u${session.uid}|write`, 40, 60_000) || limited(`${ip}|write`, 300, 60_000)) return tooMany(req, res);
    const mem = await membership(client, gid, session.uid);
    if (mem.state === 'unknown') return fail(req, res, 'unavailable', 'I can\'t reach Discord right now to check your membership. Try again in a minute.'), true;
    if (mem.state !== 'member') return fail(req, res, 'forbidden', 'Join the NTNUI E-Sport Discord server first: invitations, team channels and results are all on Discord.', { join: invite() }), true;
    if (parts[0] !== 'rounds' || !parts[1]) return fail(req, res, 'not_found', 'Not found.'), true;
    const r = roundFor(gid, parts[1], mem);
    if (!r) return fail(req, res, 'not_found', 'That recruitment round isn\'t available.'), true;
    const { c } = r;
    const body = method === 'DELETE' ? { body: {} } : await readJson(req);
    if (body.error) return send(req, res, body.tooBig ? 413 : 400, { error: body.error, code: 'invalid' }, { cfg }), true;
    const input = body.body;
    const user = { id: session.uid, username: mem.member?.user?.username ?? session.name, globalName: session.name };
    const ctx = { client, gid, c, user, displayName: mem.member?.displayName ?? session.name, source: 'web' };
    const view = () => V.applicantView(gid, c, session.uid, { preview: r.preview });
    const answer = (res2, extra = {}) => (res2.error ? fail(req, res, res2.code, res2.error, { step: res2.step, application: view() }) : send(req, res, 200, { ok: true, ...extra, application: view() }, { cfg }));

    if (method === 'PUT' && parts[2] === 'steps' && parts.length === 4) {
      const n = Number(parts[3]);
      const out = Svc.saveStep(gid, c, user, n, clean(input.input ?? input));
      if (out.error) return answer(out), true;
      return answer({}, { stepError: out.stepError ?? null, step: n }), true;
    }
    if (method === 'DELETE' && parts[2] === 'draft' && parts.length === 3) { Svc.discardDraft(c, user.id); return answer({}), true; }
    if (method === 'POST' && parts.length === 3) {
      if (parts[2] === 'submit') {
        // the Discord forms open an edit with a draft copy; the website does the same when "Edit" is pressed
        return answer(await Svc.submitApplication(ctx)), true;
      }
      if (parts[2] === 'edit') {
        const a = c.apps[user.id];
        const blocked = require('../lifecycle').canEditApplication(c, a);
        if (blocked) return answer({ error: blocked.reason, code: blocked.code }), true;
        Svc.startDraft(gid, c, user);
        return answer({}), true;
      }
      if (parts[2] === 'start') {
        const blocked = require('../lifecycle').canApply(c, { editing: Boolean(c.apps[user.id] && c.apps[user.id].status !== 'withdrawn') });
        if (blocked) return answer({ error: blocked.reason, code: blocked.code }), true;
        Svc.startDraft(gid, c, user);
        return answer({}), true;
      }
      if (parts[2] === 'availability') return answer(await Svc.updateAvailability(ctx, clean(input))), true;
      if (parts[2] === 'withdraw') return answer(await Svc.withdraw(ctx)), true;
      if (parts[2] === 'contact') {
        if (limited(`u${session.uid}|contact`, 5, 10 * 60_000)) return tooMany(req, res);
        return answer(await Svc.contactManagers(ctx, input.message)), true;
      }
    }
    if (method === 'POST' && parts[2] === 'invites' && parts[3] && ['confirm', 'reschedule'].includes(parts[4]) && parts.length === 5) {
      const ver = input.ver === undefined || input.ver === null ? undefined : String(input.ver).slice(0, 6);
      return answer(await Svc.answerInvite(ctx, parts[3], parts[4], { ver, note: input.note, canAttend: Array.isArray(input.canAttend) ? input.canAttend.slice(0, 25) : [] })), true;
    }
    fail(req, res, 'not_found', 'Not found.');
    return true;
  } catch (err) {
    require('../../../util/safe').report('recruitment website', err);
    fail(req, res, 'unavailable', 'Something went wrong on our side. Nothing was changed; please try again.');
    return true;
  }
}
const tooMany = (req, res) => { send(req, res, 429, { error: 'Too many requests. Wait a minute and try again.', code: 'busy' }); return true; };
function originOk(req, cfg) {
  const o = req.headers?.origin;
  return Boolean(o && cfg.origins.has(o));
}
/** Only plain values (strings, numbers, booleans, short lists, the account object) go further. */
function clean(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input).slice(0, 30)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (typeof v === 'string') out[k] = v.slice(0, 2000);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 30).filter((x) => typeof x === 'string').map((x) => x.slice(0, 100));
    else if (k === 'account' && v && typeof v === 'object') out.account = Object.fromEntries(Object.entries(v).slice(0, 10).filter(([kk, x]) => typeof x === 'string' && !['__proto__', 'constructor', 'prototype'].includes(kk)).map(([kk, x]) => [kk, x.slice(0, 300)]));
  }
  return out;
}
/** /me: who is signed in, and everything of theirs. */
function me(gid, session, mem) {
  const manager = mem.state === 'member' && Object.keys(require('../games').GAMES).some((g) => isManagerOf(gid, mem, g));
  const rounds = [];
  for (const c of S.campaigns(gid, { live: true })) {
    const r = roundFor(gid, c.id, mem);
    if (!r) continue;
    const v = V.applicantView(gid, c, session.uid, { preview: r.preview });
    if (v) rounds.push(v);
  }
  return {
    signedIn: true,
    user: { id: session.uid, name: mem.member?.displayName ?? session.name, avatar: session.avatar ? `https://cdn.discordapp.com/avatars/${session.uid}/${encodeURIComponent(session.avatar)}.png?size=64` : null },
    membership: mem.state, invite: invite(), csrf: Auth.csrfFor(session), manager, expiresAt: session.exp, rounds,
  };
}

module.exports = { handle, membership, clean, PREFIX, _hits: hits, _memberCache: memberCache };
