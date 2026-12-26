// ═══ Tryout Manager dashboard (2.2 + 2.3): the manager API against a real HTTP server and a fake Discord ═══
// Run with:  node tests/manage-sim.js     (temporary data folder, never touches data/, no network)
// Covers: the page and its security headers, sign-in and expired/forged sessions, who may see what (applicants and
// members get nothing, Tryout Managers only their games, admins everything, admin-only actions), CSRF + Origin +
// JSON checks, rate limits, idempotency (double clicks), conflicts between managers (marks, rosters, team placement,
// session edits), stale bulk confirmations, concurrent session starts, a 150-applicant round with three managers and
// Discord working at the same time, several live games, failed saves (nothing reported as saved), Discord being
// unreachable, live updates (long polling), exports, the Discord "Open in Dashboard" links, and that inhouse data,
// stats and Studiepoeng are untouched.
const H = require('./manage-harness');
H.setupEnv();
process.env.MANAGE_POLL_MS = '1500';
const http = require('http');
const zlib = require('zlib');

const errors = []; const report = [];
console.error = (...a) => (/simulated write failure|Discord is having trouble/.test(a.map((x) => x?.message ?? x).join(' ')) ? null : errors.push(a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 600)));
console.warn = () => {}; console.log = () => {};
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));

const S = H.S;
const store = require(S + 'store'); store.load();
{ const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id}`); }
const tryouts = require(S + 'modules/tryouts');
const St = require(S + 'modules/tryouts/state');
const A = require(S + 'modules/tryouts/actions');
const Auth = require(S + 'modules/tryouts/web/auth');
const MA = require(S + 'modules/tryouts/web/manage-api');
const D = H.fakeDiscord();
H.setupPeople(D);
const { IDS } = H;
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 5).join(' | ')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = '';
const tok = (uid, now) => Auth.issue({ id: uid, name: D.names[uid] ?? 'x', avatar: null }, now);
let keyN = 0;
function call(method, p, { uid, cookie, body, origin = 'self', csrf = true, headers = {}, raw, key } = {}) {
  return new Promise((resolve) => {
    const h = { ...headers };
    const t = cookie ?? (uid ? tok(uid) : null);
    if (t) h.Cookie = `${Auth.SESSION_COOKIE}=${encodeURIComponent(t)}`;
    if (origin) h.Origin = origin === 'self' ? BASE : origin;
    if (t && csrf === true && Auth.verify(t)) h['X-CSRF-Token'] = Auth.csrfFor(Auth.verify(t));
    else if (typeof csrf === 'string') h['X-CSRF-Token'] = csrf;
    if (key) h['Idempotency-Key'] = key;
    let data = null;
    if (raw !== undefined) data = raw;
    else if (body !== undefined) { data = JSON.stringify(body); h['Content-Type'] ??= 'application/json'; }
    const req = http.request(BASE + p, { method, headers: h }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') buf = zlib.gunzipSync(buf);
        const s = buf.toString('utf8'); let j = null; try { j = JSON.parse(s); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, json: j, text: s, bytes: chunks.reduce((n, c) => n + c.length, 0) });
      });
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    if (data) req.write(data);
    req.end();
  });
}
const M = '/api/manage/v1';
const act = (uid, cid, op, body, o = {}) => call('POST', `${M}/rounds/${cid}/action?op=${op}`, { uid, body, key: o.key ?? `k${++keyN}`, ...o });
const reset = () => { MA._hits.clear(); MA._memberCache.clear(); };

(async () => {
  const srv = await H.startServer(D.client, { assets: false });
  BASE = srv.base;
  const inhouseBefore = JSON.stringify(store.guild('G').inhouse ?? {});
  const spBefore = JSON.stringify(store.guild('G').studiepoeng ?? store.guild('G').sp ?? {});
  const c = H.seedDemo(D, { applicants: 150 });
  const val = St.newCampaign('G', { name: 'Valorant Spring 2027', game: 'val', by: IDS.ADMIN }); val.status = 'open'; store.save();
  const uids = Object.keys(c.apps);
  const s1 = c.sessions.s1; const s2 = c.sessions.s2;

  await step('page + files', async () => {
    const r = await call('GET', '/manage/tryouts/', { origin: null });
    check(r.status === 200 && /<div id="app">/.test(r.text) && !r.text.includes('{{V}}'), 'dashboard page not served');
    check(/script-src 'self'/.test(r.headers['content-security-policy'] ?? '') && /frame-ancestors 'none'/.test(r.headers['content-security-policy']), 'page CSP missing');
    check(r.headers['x-frame-options'] === 'DENY' && r.headers['x-content-type-options'] === 'nosniff', 'security headers missing');
    const red = await call('GET', '/manage/tryouts', { origin: null });
    check(red.status === 302 && red.headers.location === '/manage/tryouts/', 'no redirect to the trailing slash');
    // 2.3: the page is split into scripts; every one index.html loads is served (gzipped) and none injects HTML or evals
    const srcs = [...r.text.matchAll(/<script src="([^"?]+)\?v=/g)].map((m) => m[1]);
    check(srcs.length >= 10 && srcs[0].endsWith('/js/core.js') && srcs.at(-1).endsWith('/js/main.js'), 'index.html does not load the split scripts in order');
    for (const src of srcs) {
      const js = await call('GET', src, { origin: null, headers: { 'Accept-Encoding': 'gzip' } });
      check(js.status === 200 && /text\/javascript/.test(js.headers['content-type']) && js.text.includes('Tryout Manager') && (js.text.length < 1200 || js.headers['content-encoding'] === 'gzip'), `${src} not served (gzipped)`);
      check(!/innerHTML|insertAdjacentHTML|eval\(|new Function/.test(js.text), `${src} uses HTML injection or eval`);
      check(js.headers.etag && (await call('GET', src, { origin: null, headers: { 'If-None-Match': js.headers.etag } })).status === 304, `${src}: no revalidation`);
    }
    const ic = await call('GET', '/manage/tryouts/assets/role-top.png', { origin: null });
    check(ic.status === 200 && /image\/png/.test(ic.headers['content-type']), 'role icon not served');
    check((await call('GET', '/manage/tryouts/assets/..%2Fbot.env', { origin: null })).status === 404, 'asset traversal');
    check((await call('GET', '/manage/tryouts/js/../../manage-api.js', { origin: null })).status === 404, 'script traversal');
    const css = await call('GET', '/manage/tryouts/app.css', { origin: null });
    check(css.status === 200 && /text\/css/.test(css.headers['content-type']), 'app.css not served');
    check((await call('GET', '/manage/tryouts/../../store.js', { origin: null })).status === 404, 'path traversal');
    check((await call('GET', '/manage/tryouts/secret.json', { origin: null })).status === 404, 'unknown file served');
    report.push('page: served with strict CSP, no framing, gzip; only the listed scripts, styles and icons; no HTML injection or eval in any script ✓');
  });

  await step('who may see what', async () => {
    reset();
    const anon = await call('GET', `${M}/me`, { origin: null });
    check(anon.status === 200 && anon.json.signedIn === false && /auth\/login\?return=/.test(anon.json.login), 'signed-out /me wrong');
    check((await call('GET', `${M}/rounds/${c.id}`, {})).status === 401, 'round without sign-in');
    check((await call('GET', `${M}/rounds/${c.id}`, { cookie: tok(IDS.LOL).slice(0, -3) + 'abc' })).status === 401, 'forged cookie accepted');
    check((await call('GET', `${M}/rounds/${c.id}`, { cookie: tok(IDS.LOL, Date.now() - 8 * 86_400_000) })).status === 401, 'expired sign-in accepted');
    const app = await call('GET', `${M}/me`, { uid: IDS.APPLICANT });
    check(app.status === 200 && app.json.manager === false && !app.json.rounds, 'an applicant got manager data from /me');
    const appRound = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.APPLICANT });
    check(appRound.status === 403 && !appRound.text.includes('notes'), 'an applicant could read a round');
    check((await act(IDS.APPLICANT, c.id, 'app.note', { uid: uids[0], text: 'x' })).status === 403, 'an applicant could write a note');
    const outsider = await call('GET', `${M}/me`, { uid: IDS.OUTSIDER });
    check(outsider.json?.manager === false && outsider.json.member === false, 'someone outside the server not told');
    const lol = await call('GET', `${M}/me`, { uid: IDS.LOL });
    check(lol.json.manager && lol.json.games.map((g) => g.key).join() === 'lol' && lol.json.rounds.every((r) => r.game === 'lol') && lol.json.admin === false, 'LoL manager sees other games');
    const valM = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.VAL });
    check(valM.status === 404, 'Valorant manager could open the LoL round');
    check((await call('GET', `${M}/sync?cid=${c.id}&rev=x`, { uid: IDS.VAL })).status === 404, 'Valorant manager could sync the LoL round');
    check((await act(IDS.VAL, c.id, 'app.note', { uid: uids[0], text: 'x' })).status === 404, 'Valorant manager could change the LoL round');
    check((await call('GET', `${M}/rounds/${c.id}/apps/${uids[0]}`, { uid: IDS.VAL })).status === 404, 'cross-game applicant detail');
    const admin = await call('GET', `${M}/me`, { uid: IDS.ADMIN });
    check(admin.json.admin === true && admin.json.games.length === 5 && admin.json.rounds.some((r) => r.id === val.id), 'admin does not see all games');
    // roles are re-checked: take the LoL role away and the next sensitive request is refused
    D.memberRoles[IDS.LOL2] = [];
    const gone = await act(IDS.LOL2, c.id, 'session.remind', { sid: s1.id });
    check(gone.status === 403, `a manager whose role was removed could still act (${gone.status})`);
    D.memberRoles[IDS.LOL2] = ['RLOL']; MA._memberCache.clear();
    // admin-only work
    for (const [op, body] of [['pub.publish', { confirmName: c.name }], ['settings.criteria', { list: ['a'] }], ['team.link', { tid: 't1', kind: 'role', id: 'R1' }], ['pub.stop', {}]]) {
      check((await act(IDS.LOL, c.id, op, body)).status === 403, `a Tryout Manager could run ${op}`);
    }
    check((await call('GET', `${M}/rounds/${c.id}/announcement`, { uid: IDS.LOL })).status === 403, 'manager could open the publication workspace');
    report.push('permissions: signed out / forged / expired → 401 · applicants + members → nothing · LoL managers only LoL (other games 404) · admins all games · removed role refused at once · 4 admin-only actions refused for managers ✓');
  });

  await step('request checks', async () => {
    reset();
    const p = `${M}/rounds/${c.id}/action?op=app.note`;
    check((await call('POST', p, { uid: IDS.LOL, body: { uid: uids[0], text: 'x' }, csrf: false })).status === 403, 'no CSRF token accepted');
    check((await call('POST', p, { uid: IDS.LOL, body: { uid: uids[0], text: 'x' }, csrf: 'wrong' })).status === 403, 'wrong CSRF token accepted');
    check((await call('POST', p, { uid: IDS.LOL, body: { uid: uids[0], text: 'x' }, origin: 'https://evil.example' })).status === 403, 'foreign Origin accepted');
    check((await call('POST', p, { uid: IDS.LOL, body: { uid: uids[0], text: 'x' }, origin: null })).status === 403, 'missing Origin accepted');
    check((await call('POST', p, { uid: IDS.LOL, raw: 'uid=1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status === 400, 'form post accepted');
    check((await call('POST', p, { uid: IDS.LOL, raw: '{bad json', headers: { 'Content-Type': 'application/json' } })).status === 400, 'bad JSON accepted');
    check((await call('POST', p, { uid: IDS.LOL, raw: JSON.stringify({ text: 'x'.repeat(70_000) }), headers: { 'Content-Type': 'application/json' } })).status === 413, 'huge body accepted');
    check((await act(IDS.LOL, c.id, 'nope', {})).status === 400, 'unknown action accepted');
    const clean = MA.cleanValue(JSON.parse('{"__proto__":{"admin":true},"a":{"constructor":1,"b":2}}'));
    check(!('admin' in {}) && clean.a.b === 2 && !Object.prototype.hasOwnProperty.call(clean.a, 'constructor'), 'prototype keys not removed');
    // rate limit on changes
    let limited = 0;
    for (let k = 0; k < 260; k++) { const r = await act(IDS.LOL, c.id, 'handover', { text: `spam ${k}` }); if (r.status === 429) limited++; }
    check(limited > 0, 'no rate limit on changes');
    reset();
    c.handover = c.handover.filter((x) => !/^spam/.test(x.text)); store.save();
    report.push(`requests: CSRF, Origin, JSON, size limit, unknown actions and prototype keys checked · rate limit hit after 240 changes/min (${limited} refused) ✓`);
  });

  await step('snapshot of a 150-applicant round', async () => {
    reset();
    const t0 = Date.now();
    const r = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.LOL, headers: { 'Accept-Encoding': 'gzip' } });
    const ms = Date.now() - t0;
    check(r.status === 200 && r.json.apps.length === 150 && r.json.sessions.length === 2 && r.json.teams.length === 3, 'snapshot incomplete');
    check(r.headers['content-encoding'] === 'gzip', 'snapshot not gzipped');
    check(r.json.me.admin === false && !('token' in r.json) && !/test-secret|manage-sim/.test(r.text), 'snapshot leaks secrets');
    check(r.json.sessions[0].games.length === 3 && r.json.sessions[0].games.some((g) => g.status === 'published'), 'live games missing');
    const same = await call('GET', `${M}/rounds/${c.id}?have=${r.json.rev}`, { uid: IDS.LOL });
    check(same.json?.same === true, '"same revision" shortcut not used');
    report.push(`snapshot: 150 applicants, 2 sessions, 3 games, 3 teams in ${ms} ms (${Math.round(r.bytes / 1024)} KB gzipped, ${Math.round(r.text.length / 1024)} KB raw); unchanged → tiny answer ✓`);
  });

  await step('conflicts and double clicks', async () => {
    reset();
    const u = uids[60];
    const flags = A.appFlags(c.apps[u]);
    const a1 = await act(IDS.LOL, c.id, 'app.set', { uid: u, set: { rec: 'competitive' }, expect: { rec: flags.rec } });
    const a2 = await act(IDS.LOL2, c.id, 'app.set', { uid: u, set: { rec: 'community' }, expect: { rec: flags.rec } });
    check(a1.status === 200 && a2.status === 409 && a2.json.code === 'conflict' && a2.json.current.rec === 'competitive' && c.apps[u].rec === 'competitive', 'second manager overwrote the first (recommendation)');
    // the same request twice (double click / retry after a dropped connection) runs once
    const before = (c.apps[u].notes ?? []).length;
    const [n1, n2] = await Promise.all([act(IDS.LOL, c.id, 'app.note', { uid: u, text: 'Good comms' }, { key: 'same-key' }), act(IDS.LOL, c.id, 'app.note', { uid: u, text: 'Good comms' }, { key: 'same-key' })]);
    check(n1.status === 200 && n2.status === 200 && (c.apps[u].notes ?? []).length === before + 1 && (n1.json.repeated || n2.json.repeated), 'a repeated request saved twice');
    // roster: two managers edit the same draft game from the same version
    const g3 = s1.games['3'];
    const base = A.rosterRev(g3);
    const free = Object.keys(s1.checkedIn).filter((x) => ![0, 1].some((sd) => Object.values(s1.games['2'].teams[sd]).includes(x)));
    const r1 = await act(IDS.LOL, c.id, 'game.roster', { sid: s1.id, no: 3, base, teams: [{ ...g3.teams[0] }, { ...g3.teams[1], support: free[15] }] });
    const r2 = await act(IDS.LOL2, c.id, 'game.roster', { sid: s1.id, no: 3, base, teams: [{ ...g3.teams[0] }, { ...g3.teams[1], support: free[16] }] });
    check(r1.status === 200 && r2.status === 409 && g3.teams[1].support === free[15], 'two roster edits from the same version both saved');
    const bad = await act(IDS.LOL, c.id, 'game.roster', { sid: s1.id, no: 3, base: A.rosterRev(g3), teams: [{ top: free[15] }, { top: free[15] }] });
    check(bad.status === 400 && /two slots/.test(bad.json.error), 'one player in two slots accepted');
    const wd = uids.find((x) => c.apps[x].status === 'withdrawn');
    check((await act(IDS.LOL, c.id, 'game.roster', { sid: s1.id, no: 3, teams: [{ top: wd }, {}] })).status === 400, 'withdrawn player put in a game');
    const pubStale = await act(IDS.LOL, c.id, 'game.publish', { sid: s1.id, no: 3, base: 'old' });
    check(pubStale.status === 409, 'publishing a roster the manager had not seen');
    // team placement: both managers drag the same player
    const p = uids.find((x) => c.apps[x].status === 'reviewed' && !St.teamOf(c, x));
    const [t1, t2] = await Promise.all([act(IDS.LOL, c.id, 'team.place', { uid: p, to: 't1', from: null }), act(IDS.LOL2, c.id, 'team.place', { uid: p, to: 't2', from: null })]);
    check([t1.status, t2.status].sort().join() === '200,409' && St.teamOf(c, p), 'one player placed on two teams by two managers');
    const ren = await act(IDS.LOL, c.id, 'team.edit', { tid: 't3', name: 'NTNUI Lavender', rev: 'old' });
    check(ren.status === 409 && c.teams.t3.name === 'NTNUI Lilac', 'rename with an old version saved');
    // session edit from an old version
    const se = await act(IDS.LOL, c.id, 'session.edit', { sid: s2.id, rev: 'old', fields: { start: s2.start + 3_600_000, end: s2.end + 3_600_000 } });
    check(se.status === 409 && s2.start !== se.json?.start, 'session edited from an old version');
    report.push('conflicts: marks, rosters (same base), publishing an unseen roster, team placement, team rename and session edits from an old version are all refused with the current state · a double-clicked note is saved once ✓');
  });

  await step('bulk confirmations', async () => {
    reset();
    const pick = uids.filter((x) => c.apps[x].status === 'submitted').slice(0, 6);
    const prev = await act(IDS.LOL, c.id, 'bulk.preview', { kind: 'review', uids: pick });
    check(prev.status === 200 && prev.json.go.length === 6 && prev.json.token, 'bulk preview failed');
    // an applicant changes something after the preview
    c.apps[pick[0]].updatedAt = Date.now() + 1; store.save();
    const run1 = await act(IDS.LOL, c.id, 'bulk.run', { token: prev.json.token });
    check(run1.status === 409 && run1.json.preview?.token && c.apps[pick[1]].status === 'submitted', 'a stale bulk preview was run');
    const run2 = await act(IDS.LOL, c.id, 'bulk.run', { token: run1.json.preview.token });
    check(run2.status === 200 && pick.every((x) => c.apps[x].status === 'reviewed'), 'fresh bulk preview did not run');
    const run3 = await act(IDS.LOL, c.id, 'bulk.run', { token: run1.json.preview.token });
    check(run3.status === 409 && run3.json.code === 'stale', 'a bulk confirmation ran twice');
    // invitations: preview → another manager invites one of them on Discord meanwhile → conflict
    const inv = uids.filter((x) => c.apps[x].status === 'reviewed' && !St.currentInvite(c, x) && c.apps[x].track !== 'community').slice(0, 5);
    const ip = await act(IDS.LOL, c.id, 'bulk.preview', { kind: 'invite', uids: inv, sid: s2.id });
    await A.invite({ client: D.client, gid: 'G', by: IDS.LOL2, admin: false, source: 'discord' }, c, s2.id, [inv[0]]);
    const ir = await act(IDS.LOL, c.id, 'bulk.run', { token: ip.json.token });
    check(ir.status === 409, 'an invite preview stayed valid after another manager invited one of them');
    const ir2 = await act(IDS.LOL, c.id, 'bulk.run', { token: ir.json.preview.token });
    check(ir2.status === 200 && inv.every((x) => s2.invites[x]), 'invitations after a fresh preview failed');
    report.push('bulk: preview → applicant changed → refused with a new preview · runs once · second confirmation refused · invite preview refused after another manager invited on Discord ✓');
  });

  await step('concurrent start, several live games, voice', async () => {
    reset();
    const before = Object.keys(D.chans).length;
    const rs = await Promise.all([1, 2, 3, 4].map((k) => act(k % 2 ? IDS.LOL : IDS.LOL2, c.id, 'session.start', { sid: s2.id })));
    check(rs.filter((r) => r.status === 200).length >= 1 && s2.status === 'live', 'session did not start');
    const made = Object.keys(D.chans).length - before;
    check(made === 2, `starting the same session 4 times at once made ${made} channels (expected 2)`);
    // a second running game in the same session + a game in the other session at the same time
    const ng = await act(IDS.LOL, c.id, 'game.new', { sid: s2.id });
    const conf = Object.keys(s2.invites).filter((x) => s2.invites[x].status === 'confirmed');
    for (const u of conf) await act(IDS.LOL, c.id, 'session.checkin', { sid: s2.id, uid: u, on: true });
    const slots = ['top', 'jungle', 'mid', 'adc', 'support'];
    const teams = [{}, {}]; conf.slice(0, 8).forEach((u, k) => { teams[k < 5 ? 0 : 1][slots[k % 5]] = u; });
    const g = c.sessions.s2.games[ng.json.no];
    await act(IDS.LOL, c.id, 'game.roster', { sid: s2.id, no: g.no, base: A.rosterRev(g), teams });
    const pub = await act(IDS.LOL, c.id, 'game.publish', { sid: s2.id, no: g.no, base: A.rosterRev(g) });
    check(pub.status === 200 && g.status === 'published', `publishing a game failed: ${pub.json?.error}`);
    // a player of a running game can't go into another game at the same time
    const ng2 = await act(IDS.LOL2, c.id, 'game.new', { sid: s2.id });
    const g2 = c.sessions.s2.games[ng2.json.no];
    await act(IDS.LOL2, c.id, 'game.roster', { sid: s2.id, no: g2.no, base: A.rosterRev(g2), teams: [{ top: conf[0] }, {}] });
    const pub2 = await act(IDS.LOL2, c.id, 'game.publish', { sid: s2.id, no: g2.no, base: A.rosterRev(g2) });
    check(pub2.status === 400 && /playing/.test(pub2.json.error), 'a player was put in two running games');
    const v = await call('GET', `${M}/rounds/${c.id}/sessions/${s1.id}/voice`, { uid: IDS.LOL });
    check(v.status === 200 && v.json.waiting.length >= 10 && Object.keys(v.json.games).length === 1, 'voice view wrong');
    const ciw = await act(IDS.LOL, c.id, 'session.checkinWaiting', { sid: s1.id });
    check(ciw.status === 200 && ciw.json.added === 2, `check in waiting room added ${ciw.json?.added}`);
    report.push('live: starting one session 4× at once made its channels once · two sessions live with running games · a player can\'t be in two running games · waiting room read from voice, "check in waiting room" added the 2 who were waiting ✓');
  });

  await step('150 applicants, three managers and Discord at the same time', async () => {
    reset();
    const work = [];
    const target = uids.slice(0, 120).filter((x) => c.apps[x].status !== 'withdrawn');
    const notesBefore = target.reduce((n, x) => n + (c.apps[x].notes?.length ?? 0), 0);
    target.forEach((u, k) => {
      const who = [IDS.LOL, IDS.LOL2, IDS.ADMIN][k % 3];
      work.push(act(who, c.id, 'app.note', { uid: u, text: `Observation ${k}`, tags: ['Teamwork'] }));
      if (k % 4 === 0) work.push(act(who, c.id, 'app.set', { uid: u, set: { shortlist: true } }));
    });
    // Discord at the same time: notes through the same action layer, and screens being opened
    target.slice(0, 30).forEach((u) => work.push(Promise.resolve(A.addNote({ client: D.client, gid: 'G', by: IDS.LOL2, source: 'discord' }, c, u, { text: 'From Discord' }))));
    const t0 = Date.now();
    const res = await Promise.all(work);
    const ms = Date.now() - t0;
    const failed = res.filter((r) => r.status && r.status !== 200);
    check(!failed.length, `${failed.length} concurrent changes failed (${failed[0]?.status} ${failed[0]?.json?.error})`);
    const notesAfter = target.reduce((n, x) => n + (c.apps[x].notes?.length ?? 0), 0);
    check(notesAfter - notesBefore === target.length + 30, `notes lost or doubled: ${notesAfter - notesBefore} vs ${target.length + 30}`);
    check(target.filter((u, k) => k % 4 === 0).every((u) => c.apps[u].shortlist), 'a shortlist mark was lost');
    store.flush();
    const disk = JSON.parse(require('fs').readFileSync(require('path').join(process.env.BOT_DATA_DIR, 'db.json'), 'utf8'));
    const onDisk = disk.guilds?.G?.recruitment?.campaigns?.[c.id];
    check(onDisk && target.every((u) => (onDisk.apps[u].notes ?? []).length === c.apps[u].notes.length), 'what is on disk differs from memory');
    report.push(`load: ${work.length} changes by 3 managers + 30 from Discord at the same time in ${ms} ms · nothing lost or doubled · saved to disk ✓`);
  });

  await step('failed saves and Discord outages', async () => {
    reset();
    store._failWrites(3);
    const s = await act(IDS.LOL, c.id, 'session.create', { fields: { start: Date.now() + 9 * 86_400_000, end: Date.now() + 9 * 86_400_000 + 7_200_000 } });
    check(s.status === 503 && !Object.values(c.sessions).some((x) => x.start > Date.now() + 8 * 86_400_000), 'a failed save was reported as saved (session)');
    store._failWrites(0);
    const remindBefore = JSON.stringify(Object.values(s1.invites).map((v) => v.remindedAt ?? null));
    store._failWrites(3);
    const rm = await act(IDS.LOL, c.id, 'session.remind', { sid: s1.id });
    check(rm.status !== 200 || JSON.stringify(Object.values(s1.invites).map((v) => v.remindedAt ?? null)) === remindBefore || rm.json?.sent === 0, 'reminders marked as sent although nothing was saved');
    store._failWrites(0);
    // Discord can't be reached: roles can't be checked → nothing happens
    MA._memberCache.clear();
    D.failFetch = true;
    const me = await call('GET', `${M}/me`, { uid: IDS.LOL });
    check(me.status === 503 && me.json.retry, '/me while Discord is down');
    const nt = (c.apps[uids[1]].notes ?? []).length;
    const w = await act(IDS.LOL, c.id, 'app.note', { uid: uids[1], text: 'x' });
    check(w.status === 503 && (c.apps[uids[1]].notes ?? []).length === nt, 'a change went through without checking roles');
    D.failFetch = false; MA._memberCache.clear();
    // the bot is connected to the store but not to Discord: actions that need Discord say so
    D.ready = false;
    const pubOff = await act(IDS.ADMIN, c.id, 'game.voice', { sid: s1.id, no: 2, to: 'team' });
    check([503, 409].includes(pubOff.status), `voice move while Discord is down answered ${pubOff.status}`);
    const snap = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.ADMIN });
    check(snap.status === 503 || snap.json?.discord === false, 'snapshot does not say Discord is down');
    D.ready = true; MA._memberCache.clear();
    report.push('failures: failed saves → 503 and nothing kept · Discord unreachable → nothing changed (roles can\'t be checked) · Discord actions refused while the bot is offline ✓');
  });

  await step('live updates (long polling)', async () => {
    reset();
    const r0 = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.LOL });
    const rev = r0.json.rev;
    const t0 = Date.now();
    const poll = call('GET', `${M}/sync?cid=${c.id}&rev=${rev}`, { uid: IDS.LOL });
    await sleep(200);
    // a change from Discord (same action layer, no website involved)
    A.addHandover({ client: D.client, gid: 'G', by: IDS.LOL2, source: 'discord' }, c, 'Changed on Discord');
    const p = await poll;
    const waited = Date.now() - t0;
    check(p.status === 200 && p.json.changed === true && p.json.rev !== rev && waited < 1400, `sync did not wake up on a Discord change (${waited} ms)`);
    const idle = Date.now();
    const q = await call('GET', `${M}/sync?cid=${c.id}&rev=${p.json.rev}`, { uid: IDS.LOL });
    check(q.json?.changed === false && Date.now() - idle >= 1300, 'idle sync did not wait');
    const old = await call('GET', `${M}/sync?cid=${c.id}&rev=stale`, { uid: IDS.LOL });
    check(old.json?.changed === true, 'an old revision was not told at once');
    // an applicant acting on the website/Discord also wakes managers
    const poll2 = call('GET', `${M}/sync?cid=${c.id}&rev=${p.json.rev}`, { uid: IDS.LOL2 });
    await sleep(150);
    const a = c.apps[uids[3]]; a.updatedAt = Date.now(); store.save();
    check((await poll2).json?.changed === true, 'an applicant change did not reach managers');
    report.push(`live updates: a Discord change reached a waiting dashboard in ${waited} ms · idle polls wait · stale views are told at once ✓`);
  });

  await step('exports', async () => {
    reset();
    const tL = tok(IDS.LOL); const tA = tok(IDS.ADMIN); const tV = tok(IDS.VAL);
    const csrfL = Auth.csrfFor(Auth.verify(tL)); const csrfA = Auth.csrfFor(Auth.verify(tA));
    const ok = await call('GET', `${M}/rounds/${c.id}/export.csv?scope=all&t=${csrfL}`, { cookie: tL, origin: null });
    check(ok.status === 200 && /text\/csv/.test(ok.headers['content-type']) && /attachment/.test(ok.headers['content-disposition']) && ok.text.split('\n').length > 140, `manager export failed (${ok.status})`);
    check(!/Observation \d+/.test(ok.text), 'a manager export contained internal observations');
    check((await call('GET', `${M}/rounds/${c.id}/export.csv?scope=internal&t=${csrfL}`, { cookie: tL, origin: null })).status === 403, 'manager could export internal observations');
    check((await call('GET', `${M}/rounds/${c.id}/export.csv?scope=all&t=wrong`, { cookie: tL, origin: null })).status === 403, 'export without the page token');
    const int = await call('GET', `${M}/rounds/${c.id}/export.csv?scope=internal&t=${csrfA}`, { cookie: tA, origin: null });
    check(int.status === 200 && /Observation \d+/.test(int.text), `admin internal export missing observations (${int.status})`);
    check((await call('GET', `${M}/rounds/${c.id}/export.csv?scope=all&t=${Auth.csrfFor(Auth.verify(tV))}`, { cookie: tV, origin: null })).status === 404, 'another game\'s manager could export');
    check(c.log.some((l) => /exported .* from the dashboard \(with internal/.test(l.text)), 'internal export not logged');
    report.push('exports: managers get the spreadsheet without observations · internal export admin-only and logged · needs the page token · other games refused ✓');
  });

  await step('2.3: reviewers, notes, sessions, games, teams', async () => {
    reset();
    const u = uids.find((x) => c.apps[x].status === 'submitted');
    const f0 = A.appFlags(c.apps[u]);
    const rv = await act(IDS.LOL, c.id, 'app.set', { uid: u, set: { reviewer: IDS.LOL2, followUp: 'Ask about Thursdays', reserve: true }, expect: { reviewer: f0.reviewer, followUp: f0.followUp, reserve: f0.reserve } });
    check(rv.status === 200 && c.apps[u].reviewer === IDS.LOL2 && c.apps[u].followUp?.text === 'Ask about Thursdays' && c.apps[u].reserve?.by === IDS.LOL, `reviewer / follow-up / reserve not saved (${rv.status} ${rv.json?.error})`);
    const rv2 = await act(IDS.LOL, c.id, 'app.set', { uid: u, set: { reviewer: IDS.LOL }, expect: { reviewer: null } });
    check(rv2.status === 409 && c.apps[u].reviewer === IDS.LOL2, 'taking a review someone else took meanwhile was not refused');
    check((await act(IDS.LOL, c.id, 'app.set', { uid: u, set: { reviewer: 'not-an-id' }, expect: { reviewer: IDS.LOL2 } })).status === 400 || c.apps[u].reviewer === IDS.LOL2, 'a reviewer that is not a Discord id was accepted');
    // observations: a recommendation with the note; corrections keep the old text; only the author (or an admin) may correct
    const n = await act(IDS.LOL, c.id, 'app.note', { uid: u, text: 'Sharp laning', tags: ['Mechanics'], rec: 'competitive' });
    const note = c.apps[u].notes.at(-1);
    check(n.status === 200 && note.rec === 'competitive', 'suggestion with an observation not saved');
    const id = note.id ?? `${note.at}`;
    check((await act(IDS.LOL2, c.id, 'app.noteEdit', { uid: u, id, text: 'Rewritten by someone else' })).status === 403 && note.text === 'Sharp laning', 'another manager corrected someone else\'s observation');
    const ed = await act(IDS.LOL, c.id, 'app.noteEdit', { uid: u, id, text: 'Sharp laning, weak teamfights' });
    check(ed.status === 200 && note.text === 'Sharp laning, weak teamfights' && note.edits?.[0]?.text === 'Sharp laning' && note.editedAt, 'correcting an observation lost its history');
    check((await act(IDS.ADMIN, c.id, 'app.noteEdit', { uid: u, id, tags: ['Mechanics', 'Teamwork'] })).status === 200 && note.edits.length === 2, 'an admin could not correct an observation');
    const snap = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.LOL });
    const row = snap.json.apps.find((x) => x.uid === u);
    check(row?.reviewer === IDS.LOL2 && row.followUp?.text && row.reserve && Number.isFinite(snap.json.seq) && Number.isFinite(snap.json.boot), 'snapshot misses 2.3 fields (reviewer, follow-up, reserve, seq/boot)');
    // sessions: standby, away, names and capacity
    const sb = uids.find((x) => c.apps[x].status === 'reviewed' && !s1.invites[x]);
    check((await act(IDS.LOL, c.id, 'session.standby', { sid: s1.id, uid: sb })).status === 200 && s1.standby?.includes(sb), 'standby not saved');
    check((await act(IDS.LOL, c.id, 'session.standby', { sid: s1.id, uid: sb, on: false })).status === 200 && !s1.standby.includes(sb), 'standby not removed');
    const ci = Object.keys(s1.checkedIn)[0];
    check((await act(IDS.LOL, c.id, 'session.away', { sid: s1.id, uid: ci })).status === 200 && s1.away?.[ci], 'away not saved');
    check((await act(IDS.LOL, c.id, 'session.away', { sid: s1.id, uid: sb })).status === 400, 'a player who is not checked in was marked away');
    await act(IDS.LOL, c.id, 'session.away', { sid: s1.id, uid: ci, on: false });
    const ns = await act(IDS.LOL, c.id, 'session.create', { fields: { name: 'Mid laners only', capacity: 20, start: s2.start + 86_400_000 * 3, end: s2.end + 86_400_000 * 3 } });
    const made = Object.values(c.sessions).find((x) => x.name === 'Mid laners only');
    check(ns.status === 200 && made?.capacity === 20, `session name / capacity not saved (${ns.status} ${ns.json?.error})`);
    // games: who runs or watches it
    check((await act(IDS.LOL, c.id, 'game.staff', { sid: s1.id, no: 3, uids: [IDS.LOL, IDS.LOL2, 'junk'] })).status === 200 && JSON.stringify(s1.games['3'].staff) === JSON.stringify([IDS.LOL, IDS.LOL2]), 'game staff not saved (or junk kept)');
    // teams: approving a roster is recorded with who and when; it is a mark, never a placement
    const members = JSON.stringify(c.teams.t1.members);
    check((await act(IDS.LOL, c.id, 'team.approve', { tid: 't1' })).status === 200 && c.teams.t1.approved?.by === IDS.LOL && JSON.stringify(c.teams.t1.members) === members, 'team approval not saved, or it changed the roster');
    check((await act(IDS.LOL, c.id, 'team.onboard', { tid: 't1', fields: { membership: true } })).status === 409, 'onboarding accepted before the announcement');
    // test tools only on test rounds
    check((await act(IDS.LOL, c.id, 'test.tools', { what: 'fakes', n: 5 })).status === 400 && Object.keys(c.apps).length === 150, 'test tools ran on a real round');
    // empty exports export nobody (2.2 exported everyone)
    const tL = tok(IDS.LOL); const csrfL = Auth.csrfFor(Auth.verify(tL));
    const ex0 = await call('GET', `${M}/rounds/${c.id}/export.csv?pick=list&uids=&t=${csrfL}`, { cookie: tL, origin: null });
    check(ex0.status === 400 && /nobody/i.test(ex0.json?.error ?? ''), `an export with no rows exported something (${ex0.status})`);
    const ex2 = await call('GET', `${M}/rounds/${c.id}/export.csv?pick=list&uids=${uids.slice(0, 2).join(',')}&t=${csrfL}`, { cookie: tL, origin: null });
    check(ex2.status === 200 && ex2.text.trim().split('\n').length === 3, `exporting 2 picked applicants gave ${ex2.text.trim().split('\n').length - 1} rows`);
    report.push('2.3 actions: reviewer / follow-up / reserve (with conflicts) · suggestion with a note · corrections keep history, author or admin only · standby, away, session name + capacity · game staff · team approval never moves players · onboarding only after the announcement · test tools refuse real rounds · empty export refused ✓');
  });

  await step('2.3: Admin area, all games, setup', async () => {
    reset();
    check((await call('GET', `${M}/overview`, { uid: IDS.LOL })).status === 403, 'a game manager got the all-games overview');
    const ov = await call('GET', `${M}/overview`, { uid: IDS.ADMIN });
    check(ov.status === 200 && ov.json.rounds.some((r) => r.id === c.id) && ov.json.rounds.some((r) => r.id === val.id), 'all-games overview misses a round');
    const ad = await call('GET', `${M}/admin`, { uid: IDS.LOL });
    check(ad.status === 200 && ad.json.setup === null && ad.json.managers === null && ad.json.games.every((g) => g.key === 'lol'), 'a game manager sees setup, managers or other games in Admin');
    check((await call('GET', `${M}/admin/resources`, { uid: IDS.LOL })).status === 403, 'a game manager could list roles and channels');
    const aa = (uid, op, body, o = {}) => call('POST', `${M}/admin/action?op=${op}`, { uid, body, key: o.key ?? `k${++keyN}` });
    const before = Object.keys(St.rec('G').campaigns).length;
    check((await aa(IDS.LOL, 'round.create', { game: 'val', name: 'Not mine' })).status === 403, 'a LoL manager created a Valorant round');
    check((await aa(IDS.LOL, 'round.create', { game: 'lol', name: '' })).status === 400, 'a round without a name was created');
    const [r1, r2] = await Promise.all([aa(IDS.LOL, 'round.create', { game: 'lol', name: 'Autumn 2027' }, { key: 'same-round' }), aa(IDS.LOL, 'round.create', { game: 'lol', name: 'Autumn 2027' }, { key: 'same-round' })]);
    const made = St.campaign('G', r1.json?.cid);
    check(r1.status === 200 && r2.status === 200 && ['draft', 'closed'].includes(made?.status), `new round not created closed (${r1.status} ${made?.status})`);
    check(Object.keys(St.rec('G').campaigns).length === before + 1, 'a double-clicked "Create round" made two rounds');
    check(made && !Object.keys(made.apps ?? {}).length, 'a new round has applicants');
    const cp = await aa(IDS.LOL, 'round.copy', { from: c.id, name: 'Spring 2028' });
    const copy = St.campaign('G', cp.json?.cid);
    check(cp.status === 200 && copy && copy.requirements === c.requirements && !Object.keys(copy.apps ?? {}).length && !Object.keys(copy.sessions ?? {}).length, 'copying a round copied applicants or sessions, or lost its texts');
    check((await aa(IDS.VAL, 'round.copy', { from: c.id })).status === 403, 'a Valorant manager copied a LoL round');
    // test rounds: fictional applicants only, tools work, nothing real is touched
    const real = JSON.stringify(c.apps);
    const tr = await aa(IDS.LOL, 'test.create', { game: 'lol', size: 80 });
    const test = St.campaign('G', tr.json?.cid);
    check(tr.status === 200 && test?.test && Object.keys(test.apps).length >= 80 && Object.keys(test.apps).every((x) => St.isFake(x)), `test round wrong (${tr.status} ${tr.json?.error} ${Object.keys(test?.apps ?? {}).length})`);
    check((await act(IDS.LOL, test.id, 'test.tools', { what: 'fakes', n: 20 })).status === 200 && Object.keys(test.apps).length >= 100, 'adding fake applicants failed');
    check(JSON.stringify(c.apps) === real, 'making a test round changed the real round');
    check((await aa(IDS.LOL, 'test.clean', { cid: c.id })).status === 400, 'clean-up accepted a real round');
    const cl = await aa(IDS.LOL, 'test.clean', { cid: test.id });
    check(cl.status === 200 && !St.campaign('G', test.id), `test round not cleaned up (${cl.status} ${cl.json?.error})`);
    // setup: admins only, ids only
    check((await aa(IDS.LOL, 'setup.set', { key: 'announceChannelId', value: '60000000000000001' })).status === 403, 'a game manager changed the setup');
    check((await aa(IDS.ADMIN, 'setup.set', { key: 'botToken', value: 'x' })).status === 400, 'an unknown setup key was accepted');
    check((await aa(IDS.ADMIN, 'setup.set', { key: 'announceChannelId', value: '<script>' })).status === 400, 'a setup value that is not an id was accepted');
    const old = St.settings('G').announceChannelId;
    check((await aa(IDS.ADMIN, 'setup.set', { key: 'announceChannelId', value: '60000000000000001' })).status === 200 && St.settings('G').announceChannelId === '60000000000000001', 'admin setup change not saved');
    if (old) St.settings('G').announceChannelId = old; else delete St.settings('G').announceChannelId;
    for (const x of [made, copy]) if (x) delete St.rec('G').campaigns[x.id];
    store.save();
    report.push('Admin: all-games overview and Discord setup for admins only · managers create/copy rounds only for their games (closed, no applicants, double click → one round) · test rounds hold fictional applicants only and clean up; real rounds refused · setup accepts known keys and ids only ✓');
  });

  await step('a bot restart: snapshot order', async () => {
    reset();
    const a = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.LOL });
    A.addHandover({ client: D.client, gid: 'G', by: IDS.LOL2, source: 'discord' }, c, 'seq check');
    const b = await call('GET', `${M}/rounds/${c.id}`, { uid: IDS.LOL });
    check(b.json.seq > a.json.seq && b.json.boot === a.json.boot, 'snapshots are not ordered (seq did not grow)');
    report.push('snapshots carry a change counter and the bot start time, so the dashboard never shows an older answer over a newer one ✓');
  });

  await step('publication through the dashboard', async () => {
    reset();
    // a small clean round: two teams with five players each
    const r = St.newCampaign('G', { name: 'Publish Test', game: 'lol', by: IDS.ADMIN });
    r.status = 'closed';
    require(S + 'modules/tryouts/testmode').addFakes(r, 10);
    const Teams = require(S + 'modules/tryouts/teams');
    const ids = Object.keys(r.apps);
    const ta = Teams.newTeam(r, { name: 'Alpha', track: 'competitive', by: IDS.ADMIN });
    const tb = Teams.newTeam(r, { name: 'Bravo', track: 'community', by: IDS.ADMIN });
    ids.forEach((u, k) => { r.apps[u].status = 'reviewed'; r.apps[u].track = 'both'; Teams.assign(r, u, k < 5 ? ta.id : tb.id); });
    for (const t of [ta, tb]) { t.members.forEach((m, k) => { m.role = ['top', 'jungle', 'mid', 'adc', 'support'][k]; }); t.members[0].captain = true; }
    store.save();
    const wrong = await act(IDS.ADMIN, r.id, 'pub.publish', { confirmName: 'nope' });
    check(wrong.status === 400 && !r.announcement?.publishedAt, 'published without typing the round name');
    const pre = await act(IDS.ADMIN, r.id, 'pub.preflight', {});
    check(pre.status === 200 && Array.isArray(pre.json.errors), 'preflight failed');
    const ann = await call('GET', `${M}/rounds/${r.id}/announcement`, { uid: IDS.ADMIN });
    check(ann.status === 200 && ann.json.teams.length === 2 && ann.json.results.placed.count === 10 && ann.json.setup.channels.length === 2, 'publication workspace wrong');
    const [p1, p2] = await Promise.all([act(IDS.ADMIN, r.id, 'pub.publish', { confirmName: 'publish test' }), act(IDS.ADMIN, r.id, 'pub.publish', { confirmName: 'Publish Test' })]);
    check([p1, p2].some((x) => x.status === 200), `publishing failed: ${p1.json?.error ?? JSON.stringify(p1.json?.result)} / ${p2.json?.error}`);
    check([p1, p2].filter((x) => x.status === 200 && x.json.result && !x.json.result.busy).length <= 1, 'two publications ran at the same time');
    check(Boolean(r.announcement?.publishedAt), 'round not marked as published');
    const after = await act(IDS.ADMIN, r.id, 'team.place', { uid: ids[0], to: null, from: ta.id });
    check(after.status === 409 || after.status === 400, 'rosters changed after the announcement');
    check(r.announcement?.preflightAt && r.announcement.preflightBy === IDS.ADMIN, 'pre-flight check time not stored');
    const ob = await act(IDS.ADMIN, r.id, 'team.onboard', { tid: ta.id, uid: ids[0], fields: { membership: true, roleOk: true } });
    check(ob.status === 200 && r.teams[ta.id].onboard?.[ids[0]]?.membership && r.teams[ta.id].onboard[ids[0]].by === IDS.ADMIN, 'onboarding not saved after the announcement');
    check((await act(IDS.ADMIN, r.id, 'team.onboard', { tid: ta.id, uid: ids[7], fields: { membership: true } })).status === 400, 'onboarding accepted for a player on another team');
    check((await act(IDS.ADMIN, r.id, 'team.onboard', { tid: tb.id, fields: { league: true, note: 'Registered for Telialigaen' } })).status === 200 && r.teams[tb.id].onboardTeam?.league, 'team onboarding not saved');
    report.push('publication: needs the typed round name · pre-flight (time kept) and workspace (teams, results, channels) · two presses at once publish once · rosters locked afterwards · onboarding per player and team afterwards ✓');
  });

  await step('Discord panels link to the dashboard', async () => {
    const last = {};
    const I = (u, x = {}) => ({ guildId: 'G', guild: D.guild, client: D.client, user: { id: u, username: u }, inGuild: () => true,
      member: { displayName: u, roles: { cache: new Map((D.memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: () => false } },
      channel: D.chans.STAFF, channelId: 'STAFF', message: { flags: { has: () => false } }, deferred: false, replied: false,
      reply: async function (p) { this.replied = true; last[u] = p; return {}; }, editReply: async (p) => { last[u] = p; }, update: async (p) => { last[u] = p; }, followUp: async (p) => { last[u] = p; }, deferUpdate: async function () { this.deferred = true; }, showModal: async () => {}, ...x });
    const json = (p) => JSON.stringify((p?.components ?? []).map((r) => (r.toJSON ? r.toJSON() : r)));
    await tryouts.onButton(I(IDS.LOL, { customId: `to:dash:${c.id}` }));
    check(json(last[IDS.LOL]).includes(`${BASE}/manage/tryouts/#${c.id}/overview`), 'round dashboard has no link to the website');
    await tryouts.onButton(I(IDS.LOL, { customId: `to:a:${c.id}:${uids[20]}` }));
    check(json(last[IDS.LOL]).includes(`#${c.id}/applications/${uids[20]}`), 'applicant screen has no link to the website');
    await tryouts.onButton(I(IDS.LOL, { customId: `to:s:${c.id}:${s1.id}` }));
    check(json(last[IDS.LOL]).includes(`#${c.id}/games?s=${s1.id}`), 'live session screen has no link to the website');
    const panel = require(S + 'modules/panels');
    const entry = panel.entryMessage ? panel.entryMessage('G', 'tryouts') : null;
    if (entry) check(JSON.stringify(entry.components.map((x) => (x.toJSON ? x.toJSON() : x))).includes('/manage/tryouts/'), 'Tryouts Panel has no Manager Dashboard button');
    report.push('Discord: round dashboard, applicant, live session (and the Tryouts Panel) link to the matching dashboard page ✓');
  });

  await step('other systems untouched', async () => {
    check(JSON.stringify(store.guild('G').inhouse ?? {}) === inhouseBefore, 'inhouse data changed');
    check(JSON.stringify(store.guild('G').studiepoeng ?? store.guild('G').sp ?? {}) === spBefore, 'Studiepoeng changed');
    report.push('inhouse, stats and Studiepoeng unchanged ✓');
  });

  await srv.close();
  out('Tryout Manager dashboard (manage-sim)');
  for (const r of report) out(' •', r);
  out(errors.length ? `ERRORS (${errors.length}):\n  - ${[...new Set(errors)].join('\n  - ')}` : 'ERRORS: none');
  process.exit(errors.length ? 1 : 0);
})();
