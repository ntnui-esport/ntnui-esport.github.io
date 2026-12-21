// ═══ Tryouts website ↔ Discord: the recruitment API against a real HTTP server and a fake Discord ═══
// Run with:  node tests/web-sim.js     (temporary data folder — never touches data/, no network)
// Covers: the public list (no test/draft rounds), the privacy allow-list, sign-in (state, return address, sessions,
// expiry, forged cookies), CSRF + Origin checks, CORS, rate limits, request validation, membership checks, the 4-step
// application on the web, editing on both platforms, shared drafts, duplicates and concurrent submits, invitations
// (confirm, another time, stale buttons after a session moves), withdrawing, contacting managers, failed saves
// (nothing reported as saved), lifecycle locks, the final result on both platforms, a 150-applicant round with three
// managers working at the same time, and that inhouse data, stats and Studiepoeng are untouched.
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-web-'));
process.env.BOT_DATA_DIR = TMP;
delete process.env.RIOT_API_KEY;
Object.assign(process.env, {
  CLIENT_ID: '111111111111111111', DISCORD_CLIENT_SECRET: 'test-secret-not-real', RECRUIT_SESSION_SECRET: 'web-sim',
  RECRUIT_SITE_URL: 'https://ntnuiesport.com/tryouts/', GUILD_ID: 'G', RECRUIT_DISCORD_INVITE: 'https://discord.gg/ntnuiesport',
});

const errors = []; const report = [];
console.error = (...a) => /simulated write failure/.test(String(a[1]?.message ?? a.join(' '))) ? null : errors.push(a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 600));
console.warn = () => {}; console.log = () => {};
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));
global.fetch = async () => ({ status: 404, json: async () => null, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) });

const S = path.join(ROOT, 'src') + '/';
const store = require(S + 'store'); store.load(); { const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id} (Discord would refuse the message)`); }
const { MessagePayload } = require(path.join(ROOT, 'node_modules/discord.js'));
const tryouts = require(S + 'modules/tryouts');
const St = require(S + 'modules/tryouts/state');
const Apply = require(S + 'modules/tryouts/apply');
const Sessions = require(S + 'modules/tryouts/sessions');
const Teams = require(S + 'modules/tryouts/teams');
const Api = require(S + 'modules/tryouts/web/api');
const Auth = require(S + 'modules/tryouts/web/auth');
const httpUtil = require(S + 'util/http');
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 5).join(' | ')); } };

// ── Fake Discord ──
const render = (p) => { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); return mp.body; };
let n = 0;
const chans = {}; const memberRoles = {}; const dms = {}; const closedDms = new Set();
const serverMembers = new Set();
const mkCh = (id) => { const ch = { id, name: id, type: 0, sent: [], toString: () => `<#${id}>`, send: async (p) => { ch.sent.push(render(p)); return { id: 'm' + (++n), pin: async () => {} }; }, messages: { edit: async () => ({}), delete: async () => {}, fetch: async () => null }, permissionOverwrites: { edit: async () => {}, set: async () => {}, delete: async () => {} }, delete: async () => {} }; return ch; };
for (const id of ['PANEL', 'STAFF', 'ANNOUNCE', 'CHAN']) chans[id] = mkCh(id);
const member = (u) => ({ id: u, displayName: `Name ${u.slice(-4)}`, user: { id: u, username: `user${u.slice(-4)}` }, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, voice: { channelId: null, setChannel: async () => {} }, permissions: { has: () => false } });
const unknownMember = () => { const e = new Error('Unknown Member'); e.code = 10007; return e; };
const guild = { id: 'G', name: 'NTNUI E-Sport', roles: { everyone: { id: 'G' }, cache: { find: () => null, get: () => null }, create: async (o) => ({ id: 'R' + (++n), name: o.name }), fetch: async () => null },
  channels: { create: async (o) => { const id = 'C' + (++n); chans[id] = mkCh(id); chans[id].name = o.name; return chans[id]; } },
  members: { fetch: async (q) => { const u = typeof q === 'string' ? q : q.user; if (!serverMembers.has(u)) throw unknownMember(); return member(u); } } };
const users = {};
let ready = true;
const client = { isReady: () => ready, user: { id: 'BOT' }, channels: { fetch: async (id) => { if (!chans[id]) throw new Error('Unknown Channel'); return chans[id]; } },
  guilds: { cache: new Map([['G', guild]]), fetch: async () => guild },
  users: { fetch: async (id) => (users[id] ??= { id, username: id, send: async (p) => { if (closedDms.has(id)) throw new Error('Cannot send messages to this user'); (dms[id] ??= []).push(render(p)); return { id: 'dm' + (++n) }; } }) } };
const last = {};
const I = (u, x = {}) => ({ guildId: 'G', guild, client, user: { id: u, username: u, globalName: u }, inGuild: () => true,
  member: { displayName: u, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: () => false } },
  channel: chans.CHAN, channelId: 'CHAN', message: { flags: { has: () => false } }, deferred: false, replied: false,
  reply: async function (p) { this.replied = true; last[u] = render(p); return {}; }, editReply: async function (p) { last[u] = render(p); },
  update: async function (p) { last[u] = render(p); }, followUp: async function (p) { last[u] = render(p); }, deferUpdate: async function () { this.deferred = true; },
  showModal: async (m) => { last[u + ':modal'] = m.toJSON(); }, ...x });
const txt = (u) => JSON.stringify(last[u] ?? {}).replace(/\\n/g, ' ');
const press = async (u, customId, x = {}) => { last[u] = null; await tryouts.onButton(I(u, { customId, ...x })); return txt(u); };
const submitModal = async (u, customId, map, selects = {}) => {
  last[u] = null;
  const fields = { getTextInputValue: (k) => { if (!(k in map)) throw new Error('no ' + k); return map[k]; }, getStringSelectValues: (k) => selects[k] ?? [] };
  await tryouts.onModal(I(u, { customId, fields }));
  return txt(u);
};

// ── HTTP ──
let BASE = '';
const SITE = 'https://ntnuiesport.com';
const token = (uid, name = 'Web Player', now) => Auth.issue({ id: uid, name, avatar: null }, now);
function call(method, p, { uid, cookie, body, origin = SITE, csrf = true, headers = {}, raw } = {}) {
  return new Promise((resolve) => {
    const h = { ...headers };
    const t = cookie ?? (uid ? token(uid) : null);
    if (t) h.Cookie = `${Auth.SESSION_COOKIE}=${encodeURIComponent(t)}`;
    if (origin) h.Origin = origin;
    if (t && csrf === true) h['X-CSRF-Token'] = Auth.csrfFor(Auth.verify(t));
    else if (typeof csrf === 'string') h['X-CSRF-Token'] = csrf;
    let data = null;
    if (raw !== undefined) data = raw;
    else if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] ??= 'application/json'; }
    const req = http.request(BASE + p, { method, headers: h }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, json: j, text: s }); });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    if (data) req.write(data);
    req.end();
  });
}
const V1 = '/api/recruit/v1';
const reset = () => { Api._hits.clear(); Api._memberCache.clear(); };

const P = (k) => `40000000000000${String(k).padStart(4, '0')}`;
const MGR = '50000000000000001'; const MGR2 = '50000000000000002'; const MGR3 = '50000000000000003';
const ROLES = ['top', 'jungle', 'mid', 'adc', 'support'];
const step1 = (k) => ({ account: { riotId: `Web${k}#EUW`, link: `https://op.gg/lol/summoners/euw/Web${k}-EUW` }, current: 'Gold 2', peak: 'Platinum 4' });
async function webApply(c, uid, k, { track = 'competitive' } = {}) {
  const base = `${V1}/rounds/${c.id}`;
  const ip = { 'x-test-ip': `10.2.${k % 250}.${Math.floor(k / 250)}` };
  const callIp = (m, p, o) => call(m, p, { ...o, headers: { ...ip, ...(o.headers ?? {}) } });
  const r0 = await callIp('POST', `${base}/start`, { uid, body: {} }); if (r0.status !== 200) return r0;
  for (const [no, input] of [[1, step1(k)], [2, { track, primary: ROLES[k % 5], secondary: ROLES[(k + 2) % 5], experience: `web experience ${k}` }], [3, { days: ['mon', 'thu'], commitment: '2', sessionAvail: [], extra: '' }]]) {
    const r = await callIp('PUT', `${base}/steps/${no}`, { uid, body: { input } });
    if (r.status !== 200 || r.json.stepError) return r;
  }
  return callIp('POST', `${base}/submit`, { uid, body: {} });
}

(async () => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    Api.handle(req, res, url, { client, ip: () => req.headers['x-test-ip'] || '10.0.0.1' }).then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}`;
  process.env.RECRUIT_PUBLIC_URL = BASE;
  memberRoles[MGR] = ['MGRROLE']; memberRoles[MGR2] = ['MGRROLE']; memberRoles[MGR3] = ['MGRROLE'];
  for (const u of [MGR, MGR2, MGR3]) serverMembers.add(u);
  Object.assign(St.settings('G'), { managerRoleId: 'MGRROLE', staffChannelId: 'STAFF', announceChannelId: 'ANNOUNCE' });
  const inhouseBefore = JSON.stringify(store.guild('G').inhouse ?? {});
  const spBefore = JSON.stringify(store.guild('G').studiepoeng ?? store.guild('G').sp ?? {});

  const c = St.newCampaign('G', { name: 'Spring 2027', game: 'lol', by: MGR });
  c.status = 'open'; c.deadline = Date.now() + 5 * 86_400_000; c.announceAt = Date.now() + 9 * 86_400_000;
  c.tracks = ['competitive', 'community']; c.requirements = 'NTNUI membership';
  const draftRound = St.newCampaign('G', { name: 'Hidden draft', game: 'val', by: MGR });
  const testRound = St.newCampaign('G', { name: 'Test round', game: 'cs2', by: MGR });
  testRound.test = true; testRound.status = 'open'; testRound.deadline = Date.now() + 86_400_000;
  store.save();

  await step('public list + files', async () => {
    const r = await call('GET', `${V1}/public`, { origin: null });
    check(r.status === 200 && Array.isArray(r.json.rounds), `public list failed (${r.status})`);
    check(r.json.rounds.length === 1 && r.json.rounds[0].id === c.id, 'public list should only show the open real round');
    check(!r.text.includes(testRound.id + '"') && !/Test round|Hidden draft/.test(r.text), 'test or draft round in the public list');
    check(r.json.rounds[0].status === 'open' && r.json.rounds[0].tracks.length === 2 && r.json.rounds[0].deadline === c.deadline, 'round details wrong');
    check(r.json.faq.length >= 5 && r.json.signIn === true, 'FAQ / sign-in flag missing');
    check(!('access-control-allow-origin' in r.headers), 'CORS header without an Origin');
    const r2 = await call('GET', `${V1}/public`, { origin: SITE });
    check(r2.headers['access-control-allow-origin'] === SITE && r2.headers['access-control-allow-credentials'] === 'true', 'CORS for the website missing');
    const r3 = await call('GET', `${V1}/public`, { origin: 'https://evil.example' });
    check(!('access-control-allow-origin' in r3.headers), 'CORS allowed a foreign site');
    const pre = await call('OPTIONS', `${V1}/me`, { origin: 'https://evil.example' });
    check(pre.status === 403, 'preflight from a foreign site allowed');
    const pre2 = await call('OPTIONS', `${V1}/me`, { origin: SITE });
    check(pre2.status === 204 && /X-CSRF-Token/.test(pre2.headers['access-control-allow-headers']), 'preflight from the website refused');
    const pg = await call('GET', '/recruit/', { origin: null });
    check(pg.status === 200 && pg.text.includes(`data-api="${BASE}"`) && !pg.text.includes('{{API}}'), 'stand-alone page wrong');
    const js = await call('GET', '/recruit/app.js', { origin: null });
    check(js.status === 200 && /text\/javascript/.test(js.headers['content-type']) && js.text.includes('ntr-app'), 'app.js not served');
    check(!/secret|token/i.test(js.text.replace(/X-CSRF-Token|CSRF token|Nothing secret|session cookie|csrf/gi, '')), 'app.js mentions secrets');
    const f = await call('GET', `${V1}/rounds/${c.id}/form`, { origin: null });
    check(f.status === 200 && f.json.form.account.some((x) => x.id === 'riotId') && f.json.form.roles.length === 5 && f.json.form.tracks.length === 3, 'form wrong');
    check((await call('GET', `${V1}/rounds/${testRound.id}/form`)).status === 404, 'test round form visible to the public');
    check((await call('GET', `${V1}/rounds/${draftRound.id}/form`)).status === 404, 'draft round form visible');
    report.push('public: open round only (no test/draft rounds) ✓ · CORS only for the website ✓ · page + script served ✓ · form from games.js ✓');
  });

  await step('sign-in + sessions', async () => {
    const b = Auth.begin('https://ntnuiesport.com/tryouts/#apply-c1');
    const loc = new URL(b.location);
    check(loc.hostname === 'discord.com' && loc.searchParams.get('scope') === 'identify' && loc.searchParams.get('redirect_uri') === `${BASE}/api/recruit/v1/auth/callback`, 'authorize URL wrong');
    check(/HttpOnly/.test(b.setCookie) && /SameSite=Lax/.test(b.setCookie), 'state cookie not HttpOnly/SameSite');
    check(Auth.safeReturn('https://evil.example/x') === 'https://ntnuiesport.com/tryouts/' && Auth.safeReturn('//evil.example') === 'https://ntnuiesport.com/tryouts/', 'open redirect possible');
    const state = loc.searchParams.get('state');
    const bind = decodeURIComponent(b.setCookie.split(';')[0].split('=')[1]);
    // wrong bind cookie → refused
    const q = (o) => new URLSearchParams(o);
    let f = await Auth.finish({ headers: { cookie: `${Auth.STATE_COOKIE}=nope` } }, q({ state, code: 'abcdefghijkl' }));
    check(f.error && /signin-error=expired/.test(f.location), 'sign-in with a wrong state cookie accepted');
    // state is single use; start again with Discord answering
    const b2 = Auth.begin('https://ntnuiesport.com/tryouts/#my-application');
    const st2 = new URL(b2.location).searchParams.get('state'); const bind2 = decodeURIComponent(b2.setCookie.split(';')[0].split('=')[1]);
    const realRequest = httpUtil.request;
    const seen = [];
    httpUtil.request = async (url, o) => { seen.push({ url, o }); if (url.endsWith('/oauth2/token')) return { ok: true, status: 200, body: { access_token: 'tok' } }; return { ok: true, status: 200, body: { id: P(900), username: 'webby', global_name: 'Webby' } }; };
    f = await Auth.finish({ headers: { cookie: `${Auth.STATE_COOKIE}=${encodeURIComponent(bind2)}` } }, q({ state: st2, code: 'abcdefghijkl' }));
    httpUtil.request = realRequest;
    check(f.ok && f.location === 'https://ntnuiesport.com/tryouts/#my-application', 'sign-in did not return to the page');
    const sc = f.setCookies.find((x) => x.startsWith(Auth.SESSION_COOKIE));
    check(sc && /HttpOnly/.test(sc) && /Max-Age=604800/.test(sc), 'session cookie wrong');
    check(seen[0].o.body.includes('client_secret=') && !f.location.includes('secret') && !JSON.stringify(f.user).includes('tok'), 'secret handling wrong');
    const again = await Auth.finish({ headers: { cookie: `${Auth.STATE_COOKIE}=${encodeURIComponent(bind2)}` } }, q({ state: st2, code: 'abcdefghijkl' }));
    check(again.error, 'state could be used twice');
    const cancelled = await Auth.finish({ headers: {} }, q({ error: 'access_denied', state: 'x' }));
    check(/signin-error=cancelled/.test(cancelled.location), 'cancel not handled');
    void bind;
    // sessions
    const t = token(P(1));
    check(Auth.verify(t)?.uid === P(1), 'session not verified');
    check(!Auth.verify(t.slice(0, -2) + 'xx'), 'forged session accepted');
    const [body] = t.split('.');
    const evil = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), u: P(2) })).toString('base64url');
    check(!Auth.verify(`${evil}.${t.split('.')[1]}`), 'changed user id accepted');
    check(!Auth.verify(token(P(1), 'x', Date.now() - 8 * 86_400_000)), 'expired session accepted');
    const me0 = await call('GET', `${V1}/me`);
    check(me0.status === 200 && me0.json.signedIn === false, '/me signed out wrong');
    report.push('sign-in: scope identify, single-use state bound to a cookie, safe return address, secret only server-side ✓ · signed sessions (forged/edited/expired refused) ✓');
  });

  await step('auth, CSRF, origin, membership, validation', async () => {
    reset();
    const base = `${V1}/rounds/${c.id}`;
    let r = await call('POST', `${base}/start`, { body: {} });
    check(r.status === 401 && r.json.signIn, 'write without sign-in not 401');
    r = await call('POST', `${base}/start`, { cookie: token(P(1), 'x', Date.now() - 8 * 86_400_000), body: {} });
    check(r.status === 401, 'expired session could write');
    r = await call('POST', `${base}/start`, { uid: P(1), body: {}, csrf: false });
    check(r.status === 403 && r.json.reload, 'write without CSRF token allowed');
    r = await call('POST', `${base}/start`, { uid: P(1), body: {}, csrf: Auth.csrfFor(Auth.verify(token(P(2)))) });
    check(r.status === 403, 'CSRF token of another session accepted');
    r = await call('POST', `${base}/start`, { uid: P(1), body: {}, origin: 'https://evil.example' });
    check(r.status === 403, 'write from a foreign site allowed');
    r = await call('POST', `${base}/start`, { uid: P(1), body: {}, origin: null });
    check(r.status === 403, 'write without Origin allowed');
    r = await call('POST', `${base}/start`, { uid: P(1), body: {} });
    check(r.status === 403 && r.json.join === 'https://discord.gg/ntnuiesport', 'non-member could apply');
    const me = await call('GET', `${V1}/me`, { uid: P(1) });
    check(me.json.signedIn && me.json.membership === 'not_member' && me.json.csrf, '/me for a non-member wrong');
    serverMembers.add(P(1)); reset();
    ready = false;
    r = await call('POST', `${base}/start`, { uid: P(1), body: {} });
    check(r.status === 503 && !c.drafts?.[P(1)], 'Discord down should refuse with 503');
    ready = true; reset();
    r = await call('POST', `${base}/start`, { uid: P(1), raw: 'not json', headers: { 'Content-Type': 'text/plain' } });
    check(r.status === 400, 'non-JSON accepted');
    r = await call('POST', `${base}/start`, { uid: P(1), raw: JSON.stringify({ x: 'y'.repeat(30_000) }), headers: { 'Content-Type': 'application/json' } });
    check(r.status === 413 || r.status === 0, `huge body accepted (${r.status})`);
    r = await call('PUT', `${V1}/rounds/${testRound.id}/steps/1`, { uid: P(1), body: { input: {} } });
    check(r.status === 404, 'normal member could write to a test round');
    const cleaned = Api.clean(JSON.parse('{"__proto__":{"admin":true},"days":["mon",{"x":1}],"account":{"riotId":"A#B","constructor":"x"},"n":{"deep":1}}'));
    check(!({}).admin && cleaned.days.length === 1 && cleaned.account.riotId === 'A#B' && !('n' in cleaned) && !Object.hasOwn(cleaned.account, 'constructor'), 'input cleaning wrong');
    report.push('writes need sign-in (401), CSRF token of that session, allowed Origin, server membership (join link), Discord reachable (503) ✓ · JSON only, size limit, prototype keys dropped ✓');
  });

  await step('apply on the web, shown on Discord', async () => {
    reset();
    const base = `${V1}/rounds/${c.id}`;
    let r = await call('POST', `${base}/start`, { uid: P(1), body: {} });
    check(r.status === 200 && r.json.application.draft && !r.json.application.application, 'start failed');
    r = await call('PUT', `${base}/steps/1`, { uid: P(1), body: { input: { ...step1(1), account: { riotId: 'Web1#EUW', link: 'not a link' } } } });
    check(r.status === 200 && /OP.GG profile link/.test(r.json.stepError ?? ''), 'bad link accepted on the web (same rules as Discord)');
    r = await call('PUT', `${base}/steps/1`, { uid: P(1), body: { input: { ...step1(1), peak: 'Banana 9' } } });
    check(/season peak/.test(r.json.stepError ?? ''), `bad peak accepted on the web ${JSON.stringify(r.json.stepError)}`);
    r = await call('PUT', `${base}/steps/1`, { uid: P(1), body: { input: step1(1) } });
    check(!r.json.stepError && r.json.application.draft.done.includes(1), 'valid step 1 refused');
    r = await call('POST', `${base}/submit`, { uid: P(1), body: {} });
    check(r.status === 400 && r.json.step === 2 && !c.apps[P(1)], `submitted with steps missing ${r.status} ${JSON.stringify(r.json).slice(0,200)}`);
    // progress is saved: Discord sees the same draft
    await press(P(1), `to:step:${c.id}:1`);
    check(JSON.stringify(last[P(1) + ':modal']).includes('Web1#EUW'), 'Discord form not filled from the web draft');
    r = await call('PUT', `${base}/steps/2`, { uid: P(1), body: { input: { track: 'both', primary: 'mid', secondary: 'mid', experience: 'web exp' } } });
    check(!r.json.stepError && c.drafts[P(1)].secondary === null, 'step 2 wrong');
    r = await call('PUT', `${base}/steps/3`, { uid: P(1), body: { input: { days: ['mon', 'zzz'], commitment: '2' } } });
    check(!r.json.stepError && c.drafts[P(1)].days.join() === 'mon', 'step 3 wrong');
    const before = chans.STAFF.sent.length;
    r = await call('POST', `${base}/submit`, { uid: P(1), body: {} });
    check(r.status === 200 && r.json.ok && c.apps[P(1)]?.status === 'submitted' && !c.drafts[P(1)], 'web submit failed');
    check(r.json.application.application.status.label === 'Awaiting review', 'status after submit wrong');
    check(chans.STAFF.sent.length > before && /New Application/.test(JSON.stringify(chans.STAFF.sent.slice(before))), 'managers not told about the web application');
    await press(P(1), `to:mine:${c.id}`);
    check(/Awaiting review/.test(txt(P(1))) && /Web1#EUW/.test(txt(P(1))), 'web application not visible in Discord My Application');
    await press(P(1), 'to:apply'); await press(P(1), `to:submit:${c.id}`);
    check(Object.keys(c.apps).length === 1, 'duplicate application');
    r = await call('POST', `${base}/submit`, { uid: P(1), body: {} });
    check(r.status !== 200 && Object.keys(c.apps).length === 1, 'second submit without a draft accepted');
    report.push('web application: same validation as Discord, saved step by step, shared draft with Discord, managers notified, visible in Discord My Application ✓ · no duplicates ✓');
  });

  await step('apply on Discord, shown and edited on the web', async () => {
    reset();
    serverMembers.add(P(2));
    await press(P(2), 'to:apply');
    await submitModal(P(2), `to:m:step:${c.id}:1`, { riotId: 'Disc2#EUW', link: 'https://op.gg/lol/summoners/euw/Disc2-EUW', current: 'Emerald 2', peak: 'Diamond 4' });
    // half-way on Discord: the web shows the unfinished draft
    let me = await call('GET', `${V1}/me`, { uid: P(2) });
    const v = me.json.rounds.find((x) => x.round.id === c.id);
    check(v?.draft && v.draft.done.includes(1) && !v.application && v.draft.answers.account.riotId === 'Disc2#EUW', 'Discord draft not visible on the web');
    // finish on the web
    const base = `${V1}/rounds/${c.id}`;
    await call('PUT', `${base}/steps/2`, { uid: P(2), body: { input: { track: 'competitive', primary: 'top' } } });
    await call('PUT', `${base}/steps/3`, { uid: P(2), body: { input: { days: ['tue'], commitment: '1' } } });
    let r = await call('POST', `${base}/submit`, { uid: P(2), body: {} });
    check(r.status === 200 && c.apps[P(2)].account.riotId === 'Disc2#EUW', 'finishing a Discord draft on the web failed');
    // manager reviews; the web edit is flagged for review again
    const a = c.apps[P(2)];
    a.notes = [{ by: MGR, at: Date.now(), text: 'PRIVATE-NOTE strong laner' }]; a.rec = 'competitive'; a.reviewedAt = Date.now(); a.direct = true; a.decision = 'pending';
    store.save();
    r = await call('POST', `${base}/edit`, { uid: P(2), body: {} });
    check(r.status === 200 && c.drafts[P(2)]?.editing, 'edit on the web did not open');
    r = await call('PUT', `${base}/steps/2`, { uid: P(2), body: { input: { track: 'competitive', primary: 'jungle', secondary: 'top' } } });
    check(r.status === 200 && !r.json.stepError, `edit step 2 refused ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
    r = await call('POST', `${base}/submit`, { uid: P(2), body: {} });
    const a2 = c.apps[P(2)];
    check(r.status === 200 && a2.primary === 'jungle' && a2.changed?.fields?.length, `web edit not saved / not flagged as changed ${r.status} ${a2.primary} ${JSON.stringify(a2.changed)}`);
    check(/Application Updated/.test(JSON.stringify(chans.STAFF.sent.slice(-3))), 'managers not told about the edit');
    await press(P(2), `to:mine:${c.id}`);
    check(/Jungle/i.test(txt(P(2))), 'Discord My Application does not show the web edit');
    // and back: edit on Discord, the web shows it
    await press(P(2), `to:edit:${c.id}`);
    await submitModal(P(2), `to:m:step:${c.id}:3`, { extra: '' }, { days: ['sat', 'sun'], commitment: ['3'], sessions: [] });
    await press(P(2), `to:submit:${c.id}`);
    me = await call('GET', `${V1}/me`, { uid: P(2) });
    const v2 = me.json.rounds.find((x) => x.round.id === c.id);
    check(v2.application.answers.days.join() === 'sat,sun' && v2.application.answers.commitment === '3', 'Discord edit not visible on the web');
    // privacy: nothing internal
    const s = JSON.stringify(me.json);
    for (const bad of ['PRIVATE-NOTE', '"notes"', '"rec"', '"direct"', '"decision"', '"changed"', '"verified"', '"log"', 'Consider for', 'Further Review', 'Direct', 'Decision pending']) check(!s.includes(bad), `applicant can see internal data: ${bad}`);
    check(!s.includes(P(1)) && !s.includes('Web1#EUW'), 'applicant can see another applicant');
    report.push('Discord application finished and edited on the web, web edits flagged for review + managers told, Discord edits visible on the web ✓ · no notes/recommendations/direct placement/decision pending/rank checks/other people in any answer ✓');
  });

  await step('concurrent submits + failed saves', async () => {
    reset();
    serverMembers.add(P(3));
    const base = `${V1}/rounds/${c.id}`;
    await call('POST', `${base}/start`, { uid: P(3), body: {} });
    await call('PUT', `${base}/steps/1`, { uid: P(3), body: { input: step1(3) } });
    await call('PUT', `${base}/steps/2`, { uid: P(3), body: { input: { track: 'community', primary: 'adc' } } });
    await call('PUT', `${base}/steps/3`, { uid: P(3), body: { input: { days: ['mon'], commitment: '2' } } });
    // the disk fails: no success, nothing saved, the draft is kept
    store._failWrites(10);
    let r = await call('POST', `${base}/submit`, { uid: P(3), body: {} });
    store._failWrites(0);
    check(r.status === 503 && !r.json.ok && !c.apps[P(3)] && c.drafts[P(3)], `failed save reported wrongly (${r.status}, app ${Boolean(c.apps[P(3)])})`);
    // web + Discord + web at the same moment: one application, one notice
    const before = chans.STAFF.sent.filter((m) => /New Application/.test(JSON.stringify(m))).length;
    const res = await Promise.all([call('POST', `${base}/submit`, { uid: P(3), body: {} }), press(P(3), `to:submit:${c.id}`), call('POST', `${base}/submit`, { uid: P(3), body: {} })]);
    const okCount = [res[0], res[2]].filter((x) => x.status === 200).length;
    const after = chans.STAFF.sent.filter((m) => /New Application/.test(JSON.stringify(m))).length;
    check(c.apps[P(3)] && after - before === 1, `concurrent submits made ${after - before} notices`);
    check(okCount <= 1, 'two web submits both reported success');
    // a failed write on availability rolls back
    store._failWrites(10);
    r = await call('POST', `${base}/availability`, { uid: P(3), body: { days: ['fri'], commitment: '1' } });
    store._failWrites(0);
    check(r.status === 503 && c.apps[P(3)].days.join() === 'mon', 'failed availability save not rolled back');
    r = await call('POST', `${base}/availability`, { uid: P(3), body: { days: ['fri'], commitment: '1' } });
    check(r.status === 200 && c.apps[P(3)].days.join() === 'fri', 'availability update failed');
    report.push('failed disk writes → 503, nothing reported as saved, draft kept, rolled back ✓ · web + Discord submitting at once → one application, one manager notice ✓');
  });

  let s1;
  await step('invitations across platforms', async () => {
    reset();
    const noon = Date.now() + 3 * 86_400_000 - ((Date.now() + 3 * 86_400_000) % 86_400_000) + 10 * 3_600_000; // 11:00/12:00 Norwegian time, so moving it by an hour never crosses midnight
    s1 = { id: 's1', no: '01', start: noon, end: noon + 3 * 3_600_000, status: 'planned', invites: {}, games: {}, checkedIn: {}, managers: [], channels: {}, plan: [], ver: 0 };
    const s2 = { ...s1, id: 's2', no: '02', start: s1.start + 86_400_000, end: s1.end + 86_400_000, invites: {}, games: {}, checkedIn: {}, channels: {} };
    c.sessions.s1 = s1; c.sessions.s2 = s2; c.counters.session = 2;
    closedDms.add(P(1));
    await Sessions.sendInvites(client, 'G', c, s1, [P(1), P(2), P(3)], MGR);
    check(s1.invites[P(1)].dm === 'failed' && s1.invites[P(2)].dm === 'sent', 'DM results not recorded');
    let me = await call('GET', `${V1}/me`, { uid: P(1) });
    let iv = me.json.rounds.find((x) => x.round.id === c.id).invites[0];
    check(iv && iv.canConfirm && iv.status === 'pending' && iv.otherSessions.some((x) => x.id === 's2'), 'invitation (DM failed) not on the web');
    const base = `${V1}/rounds/${c.id}`;
    let r = await call('POST', `${base}/invites/s1/confirm`, { uid: P(1), body: { ver: iv.ver } });
    check(r.status === 200 && s1.invites[P(1)].status === 'confirmed', 'web confirm failed');
    await press(P(1), `to:mine:${c.id}`);
    check(/Confirmed for Session #01/.test(txt(P(1))), 'web confirm not shown in Discord');
    r = await call('POST', `${base}/invites/s1/confirm`, { uid: P(1), body: { ver: iv.ver } });
    check(r.status === 409, 'confirming twice accepted');
    // Discord: another time → the web shows it
    await tryouts.onButton(I(P(2), { customId: `to:dmre:G:${c.id}:s1:0`, guildId: null, inGuild: () => false, member: null }));
    if (s1.invites[P(2)].status !== 'reschedule') await submitModal(P(2), `to:m:resched:G:${c.id}:s1`, { note: 'exam' }, { canAttend: ['s2'] });
    me = await call('GET', `${V1}/me`, { uid: P(2) });
    const v2 = me.json.rounds.find((x) => x.round.id === c.id);
    check(s1.invites[P(2)].status !== 'reschedule' || /another time/i.test(v2.application.status.label + v2.invites[0].statusText), 'Discord reschedule not shown on the web');
    // web: another time
    r = await call('POST', `${base}/invites/s1/reschedule`, { uid: P(3), body: { ver: 0, note: 'web note', canAttend: ['s2', 'bogus'] } });
    check(r.status === 200 && s1.invites[P(3)].status === 'reschedule', 'web reschedule failed');
    // the session moves: everyone confirms again, old buttons stop working
    s1.invites[P(3)].status = 'pending';
    const newDay = new Date(s1.start + 3_600_000);
    // the day in Norwegian time (the container runs in UTC: late in the evening the two dates differ)
    const dd = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(newDay).replace(/\//g, '.');
    const hh = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit' });
    await submitModal(MGR, `to:m:sedit:${c.id}:s1`, { day: dd, from: hh.format(new Date(s1.start + 3_600_000)), to: hh.format(new Date(s1.end + 3_600_000)), plan: '', notes: '' });
    check(s1.ver === 1 && s1.invites[P(1)].status === 'pending' && s1.invites[P(1)].reconfirm, 'moving the session did not ask for a new confirmation');
    me = await call('GET', `${V1}/me`, { uid: P(1) });
    iv = me.json.rounds.find((x) => x.round.id === c.id).invites[0];
    check(iv.reconfirm && iv.canConfirm && iv.ver === 1, 'web does not ask to confirm the new time');
    r = await call('POST', `${base}/invites/s1/confirm`, { uid: P(1), body: { ver: 0 } });
    check(r.status === 409 && s1.invites[P(1)].status === 'pending', 'old confirm (before the move) accepted');
    await tryouts.onButton(I(P(1), { customId: `to:dmconf:G:${c.id}:s1:0`, guildId: null, inGuild: () => false, member: null }));
    check(s1.invites[P(1)].status === 'pending', 'old DM button (before the move) accepted');
    r = await call('POST', `${base}/invites/s1/confirm`, { uid: P(1), body: { ver: 1 } });
    check(r.status === 200 && s1.invites[P(1)].status === 'confirmed' && !s1.invites[P(1)].reconfirm, 'confirming the new time failed');
    // cancelled session: no confirming
    s2.status = 'cancelled';
    s2.invites[P(3)] = { status: 'pending', at: Date.now() };
    r = await call('POST', `${base}/invites/s2/confirm`, { uid: P(3), body: { ver: 0 } });
    check(r.status === 409 && s2.invites[P(3)].status === 'pending', 'confirming a cancelled session accepted');
    report.push('invitations: failed DM still on the web, web confirm shown in Discord, Discord "another time" shown on the web, web "another time" ✓ · moved session → confirm again on both, old web + DM buttons refused ✓ · cancelled session refused ✓');
  });

  await step('contact, withdraw, lifecycle locks', async () => {
    reset();
    const base = `${V1}/rounds/${c.id}`;
    let r = await call('POST', `${base}/contact`, { uid: P(2), body: { message: 'Hello from the web' } });
    const hello = JSON.stringify(chans.STAFF.sent).match(/.{0,200}Hello from the web/)?.[0] ?? "";
    check(r.status === 200 && /via the website/i.test(hello), `contact from the web failed ${r.status} ${hello}`);
    let limited = false;
    for (let k = 0; k < 6; k++) { r = await call('POST', `${base}/contact`, { uid: P(2), body: { message: 'spam ' + k } }); if (r.status === 429) limited = true; }
    check(limited, 'contact messages not rate limited');
    r = await call('POST', `${base}/withdraw`, { uid: P(3), body: {} });
    check(r.status === 200 && c.apps[P(3)].status === 'withdrawn' && r.json.application.application.status.label === 'Withdrawn', 'web withdraw failed');
    await press(P(3), `to:mine:${c.id}`);
    check(/Withdrawn/.test(txt(P(3))), 'web withdraw not shown in Discord');
    r = await call('POST', `${base}/withdraw`, { uid: P(3), body: {} });
    check(r.status === 409, 'withdrawing twice accepted');
    r = await call('POST', `${base}/edit`, { uid: P(3), body: {} });
    check(r.status === 404 && !c.drafts?.[P(3)], 'editing a withdrawn application accepted (applying again is the way back)');
    // flood
    let flooded = false;
    for (let k = 0; k < 130; k++) { const x = await call('GET', `${V1}/public`, { headers: { 'x-test-ip': '10.9.9.9' } }); if (x.status === 429) { flooded = true; break; } }
    check(flooded, 'public API not rate limited');
    report.push('contact the managers from the web (rate limited) ✓ · withdraw on the web shown in Discord, no double withdraw / editing after ✓ · flood limit ✓');
  });

  await step('final result on both platforms', async () => {
    reset();
    const t1 = Teams.newTeam(c, { name: 'NTNUI Blue', track: 'competitive', by: MGR });
    t1.members.push({ uid: P(1), role: 'mid' });
    c.apps[P(1)].outcome = 'placed'; c.apps[P(2)].outcome = 'pending';
    // not announced yet: nothing visible
    let me = await call('GET', `${V1}/me`, { uid: P(1) });
    check(!JSON.stringify(me.json).includes('NTNUI Blue'), 'team visible before the announcement');
    c.announcement = { ...(c.announcement ?? {}), publishedAt: Date.now() }; c.status = 'completed';
    me = await call('GET', `${V1}/me`, { uid: P(1) });
    const v = me.json.rounds.find((x) => x.round.id === c.id);
    check(v?.application.team?.name === 'NTNUI Blue' && v.application.status.id === 'placed', 'result not on the web');
    await press(P(1), `to:mine:${c.id}`);
    check(/NTNUI Blue/.test(txt(P(1))), 'result not in Discord');
    me = await call('GET', `${V1}/me`, { uid: P(2) });
    const v2 = me.json.rounds.find((x) => x.round.id === c.id);
    check(v2.application.status.id === 'pending' && !v2.application.team, 'pending decision wrong on the web');
    const pub = await call('GET', `${V1}/public`);
    check(pub.json.rounds[0].status === 'announced' && !pub.text.includes('NTNUI Blue'), 'announced round wrong in public list');
    const r = await call('POST', `${V1}/rounds/${c.id}/edit`, { uid: P(1), body: {} });
    check(r.status === 409, 'edit after the announcement accepted');
    report.push('result only after the announcement, same team on the web and in Discord, "decision pending" shown as such ✓ · finished round locked ✓');
  });

  await step('test round: managers only', async () => {
    reset();
    serverMembers.add(P(5));
    const me = await call('GET', `${V1}/me`, { uid: MGR });
    check(me.json.manager && me.json.rounds.some((x) => x.round.id === testRound.id && x.round.test), 'manager does not see the test round preview');
    const me2 = await call('GET', `${V1}/me`, { uid: P(5) });
    check(!me2.json.rounds.some((x) => x.round.id === testRound.id), 'member sees the test round');
    report.push('test rounds: never public, preview (marked TEST) only for that game\'s managers ✓');
  });

  await step('150 applicants on the web + 3 managers at once', async () => {
    reset();
    const big = St.newCampaign('G', { name: 'Big round', game: 'lol', by: MGR });
    big.status = 'open'; big.deadline = Date.now() + 5 * 86_400_000; big.tracks = ['competitive', 'community'];
    const sA = { id: 's1', no: '01', start: Date.now() + 2 * 86_400_000, end: Date.now() + 2 * 86_400_000 + 3 * 3_600_000, status: 'planned', invites: {}, games: {}, checkedIn: {}, managers: [], channels: {}, plan: [], ver: 0 };
    const sB = { ...sA, id: 's2', no: '02', start: sA.start + 86_400_000, end: sA.end + 86_400_000, invites: {}, games: {}, checkedIn: {}, channels: {} };
    big.sessions = { s1: sA, s2: sB }; big.counters.session = 2;
    const ids = []; for (let k = 1000; k < 1150; k++) { ids.push(k); serverMembers.add(P(k)); }
    const t0 = Date.now();
    // half on the web, half on Discord, in waves of 25 at once
    for (let w = 0; w < ids.length; w += 25) {
      await Promise.all(ids.slice(w, w + 25).map(async (k, j) => {
        if (j % 2 === 0) { const r = await webApply(big, P(k), k, { track: k % 3 ? 'competitive' : 'community' }); if (r.status !== 200) errors.push(`web apply ${k}: ${r.status} ${r.json?.error ?? r.json?.stepError}`); return; }
        const u = P(k);
        await press(u, 'to:apply');
        await submitModal(u, `to:m:step:${big.id}:1`, { riotId: `Disc${k}#EUW`, link: `https://op.gg/lol/summoners/euw/Disc${k}-EUW`, current: 'Silver 1', peak: 'Gold 3' });
        await submitModal(u, `to:m:step:${big.id}:2`, { experience: '' }, { track: ['both'], primary: [ROLES[k % 5]], secondary: ['none'] });
        await submitModal(u, `to:m:step:${big.id}:3`, { extra: '' }, { days: ['wed'], commitment: ['flex'], sessions: [] });
        await press(u, `to:submit:${big.id}`);
      }));
    }
    const apps = Object.keys(big.apps);
    check(apps.length === 150, `${apps.length}/150 applications saved`);
    check(Object.keys(big.drafts ?? {}).length === 0, `${Object.keys(big.drafts ?? {}).length} drafts left over`);
    // three managers invite overlapping groups at the same moment while applicants confirm
    const groups = [apps.slice(0, 60), apps.slice(40, 100), apps.slice(90, 150)];
    await Promise.all([
      Sessions.sendInvites(client, 'G', big, sA, groups[0], MGR),
      Sessions.sendInvites(client, 'G', big, sB, groups[1], MGR2),
      Sessions.sendInvites(client, 'G', big, sA, groups[2], MGR3),
    ]);
    const invitedA = Object.keys(sA.invites); const invitedB = Object.keys(sB.invites);
    const open = (s) => Object.entries(s.invites).filter(([, v]) => ['pending', 'confirmed'].includes(v.status)).map(([u]) => u);
    const both = open(sA).filter((u) => open(sB).includes(u));
    check(both.length === 0, `${both.length} applicants hold open invitations to two sessions`);
    check(new Set([...invitedA, ...invitedB]).size === 150, 'not everyone was invited');
    const answers = await Promise.all(apps.slice(0, 80).map(async (u) => {
      const sid = sA.invites[u] && ['pending'].includes(sA.invites[u].status) ? 's1' : 's2';
      const s = big.sessions[sid];
      if (!s.invites[u] || s.invites[u].status !== 'pending') return 'skip';
      const r = await call('POST', `${V1}/rounds/${big.id}/invites/${sid}/confirm`, { uid: u, body: { ver: s.ver ?? 0 }, headers: { 'x-test-ip': `10.1.${apps.indexOf(u)}.1` } });
      return r.status;
    }));
    check(answers.every((x) => x === 200 || x === 'skip'), `some confirms failed: ${answers.filter((x) => x !== 200 && x !== 'skip').slice(0, 5)}`);
    const counts = St.counts(big);
    check(counts && typeof counts === 'object', 'dashboard counts missing');
    const secs = (Date.now() - t0) / 1000;
    check(secs < 60, `150-applicant round too slow (${secs}s)`);
    report.push(`150 applicants (75 web + 75 Discord, 25 at a time) → 150 applications, no drafts left ✓ · 3 managers inviting overlapping groups at once → nobody in two sessions ✓ · 80 web confirms ✓ (${secs.toFixed(1)}s)`);
  });

  await step('inhouse / stats / Studiepoeng untouched', async () => {
    check(JSON.stringify(store.guild('G').inhouse ?? {}) === inhouseBefore, 'inhouse data changed by recruitment');
    check(JSON.stringify(store.guild('G').studiepoeng ?? store.guild('G').sp ?? {}) === spBefore, 'Studiepoeng changed by recruitment');
    report.push('inhouse data, stats and Studiepoeng untouched ✓');
  });

  server.close();
  await new Promise((r) => setTimeout(r, 50));
  out('\n═══ Tryouts website ↔ Discord ═══');
  for (const r of report) out('  • ' + r);
  out(errors.length ? `\nERRORS (${errors.length}):\n  - ` + [...new Set(errors)].slice(0, 40).join('\n  - ') : '\nERRORS: none');
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(errors.length ? 1 : 0);
})();
