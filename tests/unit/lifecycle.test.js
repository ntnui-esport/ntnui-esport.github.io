// The central recruitment lifecycle rules (src/modules/tryouts/lifecycle.js) and the website's input cleaning and
// session tokens: the checks every Discord button, DM button, form and website request goes through.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-ci-unit-'));
process.env.RECRUIT_SESSION_SECRET = 'unit';
const SRC = path.join(__dirname, '..', '..', 'src', 'modules', 'tryouts');
const L = require(path.join(SRC, 'lifecycle'));
const Auth = require(path.join(SRC, 'web', 'auth'));
const Api = require(path.join(SRC, 'web', 'api'));
const V = require(path.join(SRC, 'web', 'views'));

const DAY = 86_400_000;
const round = (o = {}) => ({ id: 'c1', status: 'open', deadline: Date.now() + DAY, tracks: ['competitive'], apps: {}, sessions: {}, ...o });
const session = (o = {}) => ({ id: 's1', no: '01', status: 'planned', start: Date.now() + DAY, end: Date.now() + DAY + 3_600_000, ver: 0, invites: {}, ...o });

test('finished rounds never reopen and lock applications', () => {
  for (const status of ['completed', 'archived']) {
    const c = round({ status });
    assert.equal(L.canOpenApplications(c).code, 'closed');
    assert.equal(L.canApply(c).code, 'closed');
    assert.equal(L.canEditApplication(c, { status: 'submitted' }).code, 'closed');
    assert.equal(L.canWithdraw(c, { status: 'submitted' }).code, 'closed');
  }
  const publishing = round({ publication: { status: 'revealing' } });
  assert.equal(L.canApply(publishing).code, 'closed');
  assert.equal(L.canChangeRosters(round({ announcement: { publishedAt: Date.now() } })).code, 'closed');
  assert.equal(L.canOpenApplications(round({ status: 'closed', deadline: Date.now() - 1 })).code, 'invalid');
  assert.equal(L.canOpenApplications(round({ status: 'closed' })), null);
});

test('applications: withdraw once, no editing after withdrawing, availability until the end', () => {
  const c = round();
  assert.equal(L.canWithdraw(c, { status: 'withdrawn' }).code, 'closed');
  assert.equal(L.canEditApplication(c, { status: 'withdrawn' }).code, 'not_found');
  assert.equal(L.canUpdateAvailability(round({ status: 'closed' }), { status: 'submitted' }), null);
  assert.equal(L.canUpdateAvailability(round({ status: 'completed' }), { status: 'submitted' }).code, 'closed');
  assert.match(L.canApply(round({ status: 'closed' }), { editing: true }).reason, /availability/);
});

test('invitations: cancelled, ended, started, stale versions and double confirms are refused', () => {
  const uid = 'u1';
  const mk = (s, v = { status: 'pending' }) => { const c = round({ apps: { [uid]: { status: 'submitted' } } }); s.invites[uid] = v; return c; };
  let s = session(); let c = mk(s);
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm', { ver: 0 }), null);
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm', { ver: '0' }), null);
  s.ver = 1;
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm', { ver: 0 }).code, 'stale');
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm'), null, 'My Application (no version) always answers the current one');
  s = session({ status: 'cancelled' }); c = mk(s);
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm').code, 'closed');
  s = session({ status: 'ended' }); c = mk(s);
  assert.equal(L.canAnswerInvite(c, s, uid, 'reschedule').code, 'closed');
  s = session({ start: Date.now() - 60_000 }); c = mk(s);
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm').code, 'closed');
  s = session(); c = mk(s, { status: 'confirmed' });
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm').code, 'closed');
  s = session(); c = mk(s, { status: 'confirmed', reconfirm: true });
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm'), null);
  s = session(); c = mk(s, { status: 'replaced' });
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm').code, 'closed');
  s = session(); c = mk(s); c.apps[uid].status = 'withdrawn';
  assert.equal(L.canAnswerInvite(c, s, uid, 'confirm').code, 'closed');
});

test('sessions only move forward', () => {
  assert.equal(L.canMoveSession(session(), 'live'), null);
  assert.equal(L.canMoveSession(session({ status: 'cancelled' }), 'live').code, 'closed');
  assert.equal(L.canMoveSession(session({ status: 'ended' }), 'live').code, 'closed');
  assert.equal(L.canMoveSession(session({ status: 'live' }), 'cancelled').code, 'closed');
  assert.equal(L.canMoveSession(session({ status: 'live' }), 'planned').code, 'closed');
  assert.equal(L.canInvite(round(), session({ status: 'ended' })).code, 'closed');
  assert.equal(L.canEditGame(session(), { status: 'done' }).code, 'closed');
});

test('website: session tokens, CSRF tokens and input cleaning', () => {
  const t = Auth.issue({ id: '123456789012345678', name: 'A' });
  const s = Auth.verify(t);
  assert.equal(s.uid, '123456789012345678');
  assert.equal(Auth.verify(t + 'x'), null);
  assert.equal(Auth.verify(Auth.issue({ id: '123456789012345678' }, Date.now() - 8 * DAY)), null);
  assert.equal(Auth.verify(Auth.issue({ id: 'not-a-snowflake' })), null);
  const other = Auth.verify(Auth.issue({ id: '223456789012345678' }));
  assert.notEqual(Auth.csrfFor(s), Auth.csrfFor(other));
  assert.equal(Auth.csrfOk({ headers: { 'x-csrf-token': Auth.csrfFor(s) } }, s), true);
  assert.equal(Auth.csrfOk({ headers: { 'x-csrf-token': Auth.csrfFor(other) } }, s), false);
  assert.equal(Auth.csrfOk({ headers: {} }, s), false);
  const cleaned = Api.clean({ a: 'x'.repeat(5000), b: { nested: true }, list: ['ok', 1, { x: 1 }], account: { riotId: 'A#B', bad: 5 } });
  assert.equal(cleaned.a.length, 2000);
  assert.equal('b' in cleaned, false);
  assert.deepEqual(cleaned.list, ['ok']);
  assert.deepEqual(cleaned.account, { riotId: 'A#B' });
});

test('website: test, draft and archived rounds are never public', () => {
  assert.equal(V.publicStatus(round({ test: true })), null);
  assert.equal(V.publicStatus(round({ status: 'draft' })), null);
  assert.equal(V.publicStatus(round({ status: 'archived' })), null);
  assert.equal(V.publicStatus(round({ status: 'completed' })), 'announced');
  assert.equal(V.publicStatus(round({ opensAt: Date.now() + DAY })), 'upcoming');
});
