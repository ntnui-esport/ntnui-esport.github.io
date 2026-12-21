// Website sign-in with Discord (OAuth2, authorization code flow) and the website session.
//
//   • Scope: `identify` only (who you are). Server membership is checked by the bot itself, not with an extra scope.
//   • The Discord access token is used once to read the user id and then thrown away: nothing from Discord is stored.
//   • The website session is a signed cookie (HMAC-SHA256) holding only { Discord id, display name, avatar hash,
//     issued, expires }. HttpOnly, Secure, SameSite=Lax, 7 days. It can't be read by page scripts or forged, and
//     the applicant's Discord id always comes from here, never from anything the browser sends.
//   • Login CSRF: the `state` parameter is random, single-use, expires after 10 minutes and must match a short-lived
//     cookie set when the sign-in started.
//   • Request CSRF: every change needs the X-CSRF-Token header (derived from the session; a page on another site can't
//     read it) and an allowed Origin.
//   • Secrets (DISCORD_CLIENT_SECRET, the bot token) never leave the server. The session key is derived from
//     RECRUIT_SESSION_SECRET (or, if that is empty, from the bot token, never the token itself).
//
// bot.env: CLIENT_ID, DISCORD_CLIENT_SECRET, RECRUIT_PUBLIC_URL (this API's https address), RECRUIT_SITE_URL (the
// Tryouts page), optional RECRUIT_ALLOWED_ORIGINS, RECRUIT_SESSION_SECRET, RECRUIT_GUILD_ID. See docs/WEBSITE.md.

const crypto = require('crypto');
const http = require('../../../util/http');

const SESSION_COOKIE = 'ntr_s';
const STATE_COOKIE = 'ntr_o';
const SESSION_DAYS = 7;
const STATE_MS = 10 * 60_000;

// ── Settings ─────────────────────────────────────────────────
const trim = (u) => String(u ?? '').trim().replace(/\/+$/, '');
function config() {
  const publicUrl = trim(process.env.RECRUIT_PUBLIC_URL || process.env.DRAFT_PUBLIC_URL);
  const siteUrl = String(process.env.RECRUIT_SITE_URL || 'https://ntnuiesport.com/tryouts/').trim();
  const origins = new Set();
  const add = (u) => { try { origins.add(new URL(u).origin); } catch { /* not a URL */ } };
  add(siteUrl);
  try { const u = new URL(siteUrl); if (u.hostname.startsWith('www.')) add(`${u.protocol}//${u.hostname.slice(4)}`); else add(`${u.protocol}//www.${u.hostname}`); } catch { /* ignore */ }
  for (const o of String(process.env.RECRUIT_ALLOWED_ORIGINS || '').split(',')) if (o.trim()) add(o.trim());
  if (publicUrl) add(publicUrl);
  return {
    clientId: String(process.env.CLIENT_ID || '').trim(),
    clientSecret: String(process.env.DISCORD_CLIENT_SECRET || '').trim(),
    publicUrl, siteUrl, origins,
    guildId: String(process.env.RECRUIT_GUILD_ID || process.env.GUILD_ID || '').trim(),
    redirectUri: publicUrl ? `${publicUrl}/api/recruit/v1/auth/callback` : null,
    secure: /^https:/.test(publicUrl),
  };
}
/** Is website sign-in configured? (Public information works without it.) */
function enabled(cfg = config()) {
  return Boolean(cfg.clientId && cfg.clientSecret && cfg.publicUrl && cfg.guildId);
}

let key = null;
function sessionKey() {
  if (key) return key;
  const base = process.env.RECRUIT_SESSION_SECRET || process.env.DISCORD_TOKEN;
  key = base ? crypto.createHmac('sha256', base).update('ntnui-recruit-session-v1').digest() : crypto.randomBytes(32); // random = sessions end at restart
  return key;
}
const mac = (text) => crypto.createHmac('sha256', sessionKey()).update(text).digest('base64url');
const safeEqual = (a, b) => { const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ── Cookies ──────────────────────────────────────────────────
function cookies(req) {
  const out = {};
  for (const part of String(req.headers?.cookie ?? '').split(';')) {
    const k = part.indexOf('=');
    if (k > 0) out[part.slice(0, k).trim()] = decodeURIComponent(part.slice(k + 1).trim());
  }
  return out;
}
function cookie(name, value, { maxAge, cfg = config() } = {}) {
  return [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', cfg.secure ? 'Secure' : null, maxAge !== undefined ? `Max-Age=${maxAge}` : null].filter(Boolean).join('; ');
}

// ── Sessions ─────────────────────────────────────────────────
/** Make a session token for a Discord user. */
function issue(user, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ u: String(user.id), n: String(user.name ?? '').slice(0, 64), a: user.avatar ?? null, iat: now, exp: now + SESSION_DAYS * 86_400_000, v: 1 })).toString('base64url');
  return `${body}.${mac(body)}`;
}
/** Read and check a session token. → { uid, name, avatar, exp } or null (missing, forged, or expired). */
function verify(token, now = Date.now()) {
  const [body, sig] = String(token ?? '').split('.');
  if (!body || !sig || !safeEqual(sig, mac(body))) return null;
  let p;
  try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!p || p.v !== 1 || !/^\d{15,22}$/.test(p.u) || typeof p.exp !== 'number' || p.exp <= now) return null;
  return { uid: p.u, name: p.n, avatar: p.a, exp: p.exp, sig };
}
const sessionOf = (req) => verify(cookies(req)[SESSION_COOKIE]);
/** The CSRF token for a session: the page gets it from /me and sends it back with every change. */
const csrfFor = (session) => (session ? mac(`csrf|${session.sig}`).slice(0, 32) : null);
const csrfOk = (req, session) => Boolean(session) && safeEqual(req.headers?.['x-csrf-token'], csrfFor(session));

// ── Sign-in ──────────────────────────────────────────────────
const states = new Map(); // state → { ret, bind, at }
/** Where to send the person after signing in: only our own website (no open redirects). */
function safeReturn(ret, cfg = config()) {
  try {
    const u = new URL(String(ret ?? ''), cfg.siteUrl);
    if (cfg.origins.has(u.origin) && /^https?:$/.test(u.protocol)) return u.toString();
  } catch { /* fall through */ }
  return cfg.siteUrl;
}
/** Start: → { location, setCookie } */
function begin(ret, cfg = config()) {
  const state = crypto.randomBytes(24).toString('base64url');
  const bind = crypto.randomBytes(18).toString('base64url');
  const now = Date.now();
  for (const [k, v] of states) if (now - v.at > STATE_MS) states.delete(k);
  if (states.size > 5000) states.delete(states.keys().next().value);
  states.set(state, { ret: safeReturn(ret, cfg), bind, at: now });
  const q = new URLSearchParams({ response_type: 'code', client_id: cfg.clientId, scope: 'identify', redirect_uri: cfg.redirectUri, state });
  return { location: `https://discord.com/oauth2/authorize?${q}`, setCookie: cookie(STATE_COOKIE, bind, { maxAge: STATE_MS / 1000, cfg }) };
}
/**
 * Discord sent the person back. Checks the state, swaps the code for a token (once, server to server), reads the
 * user, and makes the session. → { ok, location, setCookies[] } or { error, location }
 */
async function finish(req, query, cfg = config()) {
  const clear = cookie(STATE_COOKIE, '', { maxAge: 0, cfg });
  const st = states.get(String(query.get('state') ?? ''));
  // errors go back to the page the sign-in started from (the Tryouts page or the manager dashboard)
  const back = (why) => { const u = new URL(st?.ret ?? cfg.siteUrl); u.hash = `signin-error=${why}`; return u.toString(); };
  if (st) states.delete(String(query.get('state')));
  if (query.get('error')) return { error: 'cancelled', location: back('cancelled'), setCookies: [clear] };
  if (!st || Date.now() - st.at > STATE_MS || !safeEqual(cookies(req)[STATE_COOKIE], st.bind)) return { error: 'state', location: back('expired'), setCookies: [clear] };
  const code = String(query.get('code') ?? '');
  if (!/^[\w-]{10,100}$/.test(code)) return { error: 'code', location: back('failed'), setCookies: [clear] };
  const tok = await http.request('https://discord.com/api/v10/oauth2/token', {
    method: 'POST', service: 'discord-oauth', retries: 0, timeoutMs: 8000, dedupe: false,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'authorization_code', code, redirect_uri: cfg.redirectUri }).toString(),
  });
  if (!tok.ok || !tok.body?.access_token) return { error: 'token', location: back(tok.kind === 'outage' ? 'discord-down' : 'failed'), setCookies: [clear] };
  const me = await http.request('https://discord.com/api/v10/users/@me', { service: 'discord-oauth', retries: 1, timeoutMs: 8000, dedupe: false, headers: { Authorization: `Bearer ${tok.body.access_token}` } });
  if (!me.ok || !/^\d{15,22}$/.test(String(me.body?.id ?? ''))) return { error: 'user', location: back('failed'), setCookies: [clear] };
  const user = { id: String(me.body.id), name: me.body.global_name || me.body.username || 'Player', avatar: me.body.avatar ?? null };
  return { ok: true, user, location: st.ret, setCookies: [clear, cookie(SESSION_COOKIE, issue(user), { maxAge: SESSION_DAYS * 86_400, cfg })] };
}
const signOutCookie = (cfg = config()) => cookie(SESSION_COOKIE, '', { maxAge: 0, cfg });

module.exports = {
  config, enabled, issue, verify, sessionOf, csrfFor, csrfOk, cookies, cookie, begin, finish, safeReturn, signOutCookie,
  SESSION_COOKIE, STATE_COOKIE, _states: states, _resetKey: () => { key = null; },
};
