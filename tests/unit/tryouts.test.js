const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-tryouts-unit-'));
const SRC = path.join(__dirname, '..', '..', 'src');
const { GAMES, rankBands, parseOpgg } = require(path.join(SRC, 'modules', 'tryouts', 'games'));
const S = require(path.join(SRC, 'modules', 'tryouts', 'state'));
const Sessions = require(path.join(SRC, 'modules', 'tryouts', 'sessions'));
const Lobby = require(path.join(SRC, 'modules', 'tryouts', 'lobby'));
const Teams = require(path.join(SRC, 'modules', 'tryouts', 'teams'));

test('ranks are read for every game, and higher ranks sort higher', () => {
  assert.equal(GAMES.lol.rank('Diamond 2 45 LP').text, 'Diamond 2 (45 LP)');
  assert.equal(GAMES.lol.rank('master 250 lp').text, 'Master 250 LP');
  assert.ok(GAMES.lol.rank('Diamond 1').score > GAMES.lol.rank('Diamond 4').score);
  assert.ok(GAMES.lol.rank('Master').score > GAMES.lol.rank('Diamond 1').score);
  assert.equal(GAMES.lol.rank('plat 3').text, 'Platinum 3');
  assert.equal(GAMES.lol.rank('banana'), null);
  assert.equal(GAMES.val.rank('Immortal 2').text, 'Immortal 2');
  assert.ok(GAMES.val.rank('Immortal 3').score > GAMES.val.rank('Immortal 1').score);
  assert.ok(GAMES.ow.rank('GM 1').score > GAMES.ow.rank('GM 5').score);
  assert.ok(GAMES.deadlock.rank('Eternus 1').score > GAMES.deadlock.rank('Phantom 6').score);
  assert.equal(GAMES.cs2.rank('FACEIT 8').text, 'FACEIT 8');
  assert.equal(GAMES.cs2.rank('Premier 18,500').text, 'Premier 18 500');
  assert.equal(GAMES.cs2.rank('faceit 7 / premier 16000').text, 'FACEIT 7 · Premier 16 000');
  assert.equal(GAMES.lol.rank('Unranked').score, -1);
});

test('profile links are checked and tidied', () => {
  const a = { riotId: '', link: 'https://op.gg/lol/summoners/euw/Maja%20Lund-EUW' };
  assert.equal(GAMES.lol.validate(a), null);
  assert.equal(a.riotId, 'Maja Lund#EUW');
  assert.deepEqual(parseOpgg('https://op.gg/summoners/euw/Name-TAG'), { region: 'euw', riotId: 'Name#TAG' });
  assert.match(GAMES.lol.validate({ riotId: 'x', link: 'https://u.gg/x' }), /OP.GG/);
  const v = { riotId: 'Ana # NTNU', link: 'https://tracker.gg/valorant/profile/riot/Ana%23NTNU/overview' };
  assert.equal(GAMES.val.validate(v), null);
  assert.equal(v.riotId, 'Ana#NTNU');
  const cs = { steam: 'https://steamcommunity.com/id/ana', faceit: 'ana_cs' };
  assert.equal(GAMES.cs2.validate(cs), null);
  assert.equal(cs.faceit, 'https://www.faceit.com/en/players/ana_cs');
  assert.equal(GAMES.cs2.validate({ steam: 'https://steamcommunity.com/id/ana', faceit: '' }), null); // Premier only
  const ow = { battletag: '', link: 'https://tracker.gg/overwatch/profile/battlenet/Ana-1234/overview' };
  assert.equal(GAMES.ow.validate(ow), null);
  assert.equal(ow.battletag, 'Ana#1234');
  assert.match(GAMES.deadlock.validate({ steam: 'steam' }), /Steam/);
});

test('every game fits Discord: at most 5 form fields, 25 roles, a trial team per side', () => {
  for (const g of Object.values(GAMES)) {
    assert.ok(g.account.length <= 5, g.key);
    assert.ok(g.roles.length >= 2 && g.roles.length <= 24, g.key);
    assert.equal(g.slots.length, g.teamSize, g.key);
    assert.equal(new Set(g.slots.map((x) => x.id)).size, g.slots.length, g.key);
    assert.ok(rankBands(g.key).length > 0, g.key);
    assert.equal(typeof g.ign({}), g.key === 'lol' || g.key === 'val' || g.key === 'ow' ? 'undefined' : 'string');
  }
});

test('fake test applicants never look like real Discord ids', () => {
  assert.ok(S.isFake(S.fakeId(1)));
  assert.equal(S.fakeId(12).length, 18);
  assert.ok(!S.isFake('123456789012345678'));
  assert.ok(!S.isFake('900000000000000001')); // the inhouse dummy players are a different range
});

test('session times: same day, after midnight, and typed dates', () => {
  const day = Sessions.parseDay('20.01.2027');
  assert.ok(day);
  const t18 = Sessions.timeOnDay(day, '18:00');
  const t01 = Sessions.timeOnDay(t18, '00:30');
  assert.ok(t01 > t18); // half past midnight belongs to the same evening
  assert.equal(Sessions.hhmm(t18), '18:00');
  assert.equal(Sessions.parseDay('not a date'), null);
});

function campaign() {
  return { id: 'c1', game: 'lol', tracks: ['competitive', 'community'], status: 'open', apps: {}, sessions: {}, teams: {}, counters: { session: 0, team: 0 } };
}
const app = (uid, extra = {}) => ({ uid, name: uid, track: 'competitive', primary: 'mid', secondary: null, status: 'reviewed', current: { text: 'Gold 1', score: 1300 }, account: {}, ...extra });

test('stage and counts follow the invitation', () => {
  const c = campaign();
  c.apps.a = app('a', { status: 'submitted' });
  c.apps.b = app('b', { track: 'both' });
  c.apps.d = app('d', { track: 'community', direct: true });
  const s = Sessions.newSession(c, { start: Date.now() + 86_400_000, end: Date.now() + 90_000_000, plan: [], by: 'm' });
  assert.equal(S.stage(c, c.apps.a).id, 'review');
  s.invites.b = { status: 'pending' };
  assert.equal(S.stage(c, c.apps.b).id, 'invited');
  s.invites.b.status = 'confirmed';
  assert.equal(S.stage(c, c.apps.b).id, 'confirmed');
  assert.equal(S.stage(c, c.apps.d).id, 'direct');
  const n = S.counts(c);
  assert.equal(n.total, 3);
  assert.equal(n.review, 1);
  assert.equal(n.confirmed, 1);
  assert.equal(n.direct, 1);
});

test('lobby warnings: a player twice and a player in another running game are blocking; off-role is not', () => {
  const c = campaign();
  for (const u of ['a', 'b', 'x']) c.apps[u] = app(u);
  const s = Sessions.newSession(c, { start: Date.now(), end: Date.now() + 1, plan: [], by: 'm' });
  s.status = 'live';
  s.checkedIn = { a: 1, b: 1, x: 1 };
  const g1 = Lobby.newGame(c, s, 'm');
  const g2 = Lobby.newGame(c, s, 'm');
  g1.teams = [{ top: 'a' }, { top: 'a' }];
  assert.ok(Lobby.warnings(c, s, g1).some((w) => w.level === 'block' && /two slots/.test(w.text)));
  g1.teams = [{ top: 'a' }, {}];
  g1.status = 'published';
  g2.teams = [{ mid: 'a', top: 'b' }, {}];
  assert.ok(Lobby.warnings(c, s, g2).some((w) => w.level === 'block' && /playing Game 01/.test(w.text)));
  assert.ok(Lobby.warnings(c, s, g2).some((w) => w.level === 'info' && /plays Top/.test(w.text)));
  g1.status = 'done';
  assert.ok(!Lobby.warnings(c, s, g2).some((w) => w.level === 'block')); // played before = free again (rotations)
});

test('team formation: nobody on two teams, competitive-only needs agreement for a community team', () => {
  const c = campaign();
  c.apps.a = app('a');
  c.apps.b = app('b', { track: 'community' });
  const t1 = Teams.newTeam(c, { name: 'Blue', track: 'competitive' });
  const t2 = Teams.newTeam(c, { name: 'Purple', track: 'community' });
  Teams.assign(c, 'a', t1.id);
  Teams.assign(c, 'a', t2.id);
  assert.equal(t1.members.length, 0);
  assert.equal(t2.members.length, 1);
  assert.ok(Teams.teamIssues(c, t2).some((x) => x.level === 'block' && /Competitive/.test(x.text)));
  t2.members[0].agreed = true;
  assert.ok(!Teams.teamIssues(c, t2).some((x) => x.level === 'block'));
  assert.ok(Teams.allIssues(c).some((x) => x.level === 'block' && /Blue: No players/.test(x.text)));
  t1.name = 'purple';
  assert.ok(Teams.allIssues(c).some((x) => /Two teams are called/.test(x.text)));
});

test('team channel names follow the pattern and are safe', () => {
  const c = campaign();
  assert.equal(Teams.channelName('G', c, { name: 'NTNUI Blåbær #1!' }), 'lol-ntnui-blåbær-1');
  assert.equal(Teams.channelName('G', { ...c, test: true }, { name: 'X' }), 'test-lol-x');
});

test('a big announcement is split so every message stays within Discord\'s 4000 characters and 40 components', () => {
  const c = campaign();
  c.name = 'Spring 2027';
  for (let t = 0; t < 12; t++) {
    const team = Teams.newTeam(c, { name: `Team Number ${t} With A Long Name`, track: t % 2 ? 'community' : 'competitive' });
    for (let k = 0; k < 7; k++) {
      const uid = `3${String(t).padStart(2, '0')}${String(k).padStart(15, '0')}`;
      c.apps[uid] = app(uid, { name: `A Rather Long Player Name ${t}-${k}` });
      team.members.push({ uid, role: 'mid', captain: k === 0, sub: k > 4 });
    }
  }
  const msgs = Teams.announcementMessages('G', c);
  assert.ok(msgs.length > 1);
  const textOf = (comp) => (comp.content ?? '').length + (comp.components ?? []).reduce((n, x) => n + textOf(x), 0);
  const countOf = (cs) => cs.reduce((n, x) => n + 1 + countOf(x.components ?? []), 0);
  for (const m of msgs) {
    const json = m.components.map((x) => x.toJSON());
    assert.ok(json.reduce((n, x) => n + textOf(x), 0) <= 4000);
    assert.ok(countOf(json) <= 40);
    assert.ok(m.allowedMentions.users.length <= 100);
  }
  const all = JSON.stringify(msgs.map((m) => m.components.map((x) => x.toJSON())));
  for (let t = 0; t < 12; t++) assert.ok(all.includes(`Team Number ${t} With A Long Name`));
});
