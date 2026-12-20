// Team Recruitment: test mode, so Tryout Managers can try everything safely.
//
// A test round is a normal recruitment round with `test: true`:
//   • it never shows on the public panel (managers open it with "Preview Public Panel" and can apply themselves)
//   • it is filled with fake applicants (IDs 91000000000000xx): they never get DMs, are never pinged or moved,
//     and answer invitations by themselves (most confirm, some ask for another time, some don't answer)
//   • it is SILENT for real people too (a manager applying to try it out): no DMs, pings, team roles or voice moves,
//     because the round itself is marked test (not because of the IDs). "Real Discord interactions" in Test Tools is
//     the explicit opt-in to see exactly what applicants get; it is recorded (who, when) and only affects this round
//   • it never shows on the website or its API (only managers can preview it, after signing in)
//   • session, team voice and team channels it creates are named "test-…" and recorded
//   • the joint announcement goes to the managers' channel, never the public announcement channel
//   • 🧹 Clean Up deletes every channel and role the test made, and the whole test round. Nothing else is touched.
// Real inhouse data is never read or written by a test round (trial games never touch inhouses anyway).

const { ButtonStyle, ChannelType } = require('discord.js');
const store = require('../../store');
const { GAMES } = require('./games');
const S = require('./state');
const U = require('./ui');

const Manage = () => require('./manage');
const Sessions = () => require('./sessions');

const FIRST = ['Maja', 'Emil', 'Sofie', 'Jonas', 'Ingrid', 'Henrik', 'Nora', 'Sander', 'Thea', 'Magnus', 'Ida', 'Oskar', 'Live', 'Elias', 'Selma', 'Tobias', 'Frida', 'Mathias', 'Hedda', 'Kasper', 'Ylva', 'Aksel', 'Tiril', 'Johannes', 'Vilde', 'Isak', 'Mia', 'Filip', 'Sara', 'Lukas', 'Ella', 'Adrian', 'Astrid', 'Even', 'Julie', 'Marius', 'Signe', 'Petter', 'Hanna', 'Viktor'];
const TIERS = {
  lol: ['Silver 2', 'Gold 4', 'Gold 1', 'Platinum 3', 'Platinum 1', 'Emerald 4', 'Emerald 2', 'Diamond 4', 'Diamond 2', 'Master 120 LP'],
  val: ['Silver 2', 'Gold 1', 'Gold 3', 'Platinum 2', 'Diamond 1', 'Diamond 3', 'Ascendant 1', 'Ascendant 3', 'Immortal 1', 'Immortal 2'],
  ow: ['Silver 3', 'Gold 2', 'Gold 1', 'Platinum 4', 'Platinum 1', 'Diamond 3', 'Diamond 1', 'Master 4', 'Master 2', 'Grandmaster 5'],
  deadlock: ['Seeker 3', 'Alchemist 2', 'Arcanist 4', 'Ritualist 1', 'Emissary 5', 'Archon 2', 'Archon 6', 'Oracle 3', 'Phantom 1', 'Ascendant 2'],
  cs2: ['FACEIT 3', 'FACEIT 4', 'Premier 9 800', 'FACEIT 5', 'FACEIT 6 / Premier 13 200', 'FACEIT 7', 'Premier 16 400', 'FACEIT 8', 'FACEIT 9 / Premier 21 000', 'FACEIT 10'],
};

/** A small, repeatable "random" number from a text, so test data looks the same every time. */
const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return Math.abs(h); };

function fakeAccount(game, name, n) {
  const tag = `${name}${n}`;
  if (game === 'lol') return { riotId: `${tag}#EUW`, link: `https://op.gg/lol/summoners/euw/${tag}-EUW`, region: 'euw' };
  if (game === 'val') return { riotId: `${tag}#NTNU`, link: `https://tracker.gg/valorant/profile/riot/${tag}%23NTNU/overview`, agents: ['Jett, Raze', 'Omen, Viper', 'Sova, Fade', 'Killjoy, Cypher'][n % 4] };
  if (game === 'ow') return { battletag: `${tag}#${11000 + n}`, link: `https://tracker.gg/overwatch/profile/battlenet/${tag}%23${11000 + n}/overview` };
  if (game === 'cs2') return { steam: `https://steamcommunity.com/id/${tag.toLowerCase()}`, faceit: n % 3 ? `https://www.faceit.com/en/players/${tag}` : '' };
  return { steam: `https://steamcommunity.com/id/${tag.toLowerCase()}`, tracker: '', heroes: ['Haze, Wraith', 'Abrams, Dynamo', 'Kelvin, Ivy', 'Seven, Infernus'][n % 4] };
}

/** Add n fake applicants to a test round. */
function addFakes(c, count) {
  const g = GAMES[c.game];
  const start = Object.keys(c.apps).filter(S.isFake).length;
  const tracks = c.tracks.length > 1 ? ['competitive', 'competitive', 'both', 'community'] : [c.tracks[0]];
  for (let k = start; k < start + count && k < 9999; k++) {
    const uid = S.fakeId(k + 1);
    const name = `${FIRST[k % FIRST.length]}${k >= FIRST.length ? ` ${Math.floor(k / FIRST.length) + 1}` : ''}`;
    const tiers = TIERS[c.game];
    const ci = hash(uid) % tiers.length;
    const pi = Math.min(tiers.length - 1, ci + (hash(`${uid}p`) % 3));
    const roles = g.roles.map((r) => r.id);
    const primary = roles[k % roles.length];
    const secondary = hash(`${uid}s`) % 4 === 0 ? null : roles[(k + 1 + (hash(uid) % (roles.length - 1))) % roles.length];
    const now = Date.now() - (count - (k - start)) * 600_000;
    c.apps[uid] = {
      uid, name, username: name.toLowerCase().replace(/\s/g, ''), game: c.game, campaignId: c.id, fake: true,
      account: fakeAccount(c.game, name.replace(/\s/g, ''), k + 1),
      current: { ...g.rank(tiers[ci]), source: 'self' }, peak: { ...g.rank(tiers[pi]), source: 'self' },
      track: tracks[hash(`${uid}t`) % tracks.length], primary, secondary: secondary === primary ? null : secondary,
      experience: hash(`${uid}e`) % 3 === 0 ? 'Played in a uni team last year' : null,
      days: ['mon', 'tue', 'wed', 'thu', 'sun'].filter((x, j) => (hash(uid) >> j) % 2 === 0).concat(['wed']).filter((x, j, a) => a.indexOf(x) === j),
      commitment: ['1', '2', '3', 'flex'][hash(`${uid}c`) % 4], sessionAvail: [], extra: null,
      status: hash(`${uid}r`) % 3 === 0 ? 'submitted' : 'reviewed', submittedAt: now, updatedAt: now, notes: [], updates: [],
    };
  }
  store.save();
}

async function createTestRound(i, game, size = 30) {
  const c = S.newCampaign(i.guildId, {
    name: `Test Round ${new Date().toISOString().slice(0, 10)}`, game, test: true, by: i.user.id,
    deadline: Date.now() + 14 * 86_400_000, announceAt: Date.now() + 21 * 86_400_000,
    requirements: 'NTNUI membership and the NTNUI E-Sport kontingent.', contact: 'This is a test round: nothing here is real.',
  });
  c.status = 'open';
  c.testOwner = i.user.id;
  addFakes(c, Math.max(4, Math.min(60, size)));
  store.save();
  return c;
}

/** Fake applicants answer invitations by themselves: most confirm, some ask for another time, some stay silent. */
function autoAnswer(c, s, uid) {
  const v = s.invites[uid];
  const a = c.apps[uid];
  if (!v || !a || !S.isFake(uid)) return;
  const roll = hash(`${uid}:${s.id}`) % 20;
  if (roll < 14) { v.status = 'confirmed'; v.respondedAt = Date.now(); }
  else if (roll < 17) { v.status = 'reschedule'; v.respondedAt = Date.now(); v.note = ['I have an exam that day', 'Work shift, any other evening works', 'Travelling that weekend'][roll - 14]; }
  // else: no answer (pending)
}

function toolsScreen(i, c, top) {
  const fakes = Object.keys(c.apps).filter(S.isFake).length;
  const made = [...Object.values(c.sessions).flatMap((s) => [s.channels?.textId, s.channels?.waitingId, ...Object.values(s.games).flatMap((g) => g.voice ?? [])]), ...Object.values(c.teams).flatMap((t) => [['category', t.categoryId], ['text', t.textId], ['voice', t.voiceId]].filter(([k, id]) => id && !t.linked?.[k]).map(([, id]) => id))].filter(Boolean).length;
  const roles = Object.values(c.teams).filter((t) => t.roleId && !t.linked?.role).length;
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`🧪 **${fakes} fake applicants** · ${Object.keys(c.apps).length - fakes} real (you, if you applied) · ${made} test channels · ${roles} test roles`,
    c.testReal ? `📣 **Real Discord interactions: ON** (turned on by <@${c.testReal.by}> ${U.ts(c.testReal.at, 'R')}). Real people in this test round get DMs, pings, test roles and voice moves, like applicants would. Fakes never do.` : '🔇 **Real Discord interactions: OFF.** Nobody real gets DMs, pings, roles or voice moves from this round. Turn it on to see exactly what applicants get.', '',
    '**Try it like this:**',
    '1. **Preview Public Panel** → Apply (as yourself) → My Application',
    '2. **Applications**: filter, open someone, mark reviewed, add an observation',
    '3. **Quick Session** below: a session in 1 hour with the reviewed fakes invited (they answer by themselves)',
    '4. Open the session → **Start Session** → **Check In** → **New Game**: fill the slots, Publish, Move, Mark Completed. Make a few games and look at **Rotation**',
    '5. **Team Formation**: build teams, then **Review & Announce** → Publish (test: posted in the managers\' channel)',
    '6. **Clean Up** removes every test channel, role and the round itself.',
    '', '-# Fake applicants never get DMs and are never pinged or moved. Test rounds never appear on the website or in its API.');
  return U.screen(U.note(`🧪 Test Tools · ${GAMES[c.game].name}`, lines, 'quiet'), [
    U.buttons([[`to:tqs:${c.id}`, 'Quick Session', '⚡', ButtonStyle.Primary], [`to:tadd10:${c.id}`, 'Add 10 Fake Applicants', '➕', ButtonStyle.Secondary], [`to:tcin:${c.id}`, 'Check In All Fakes', '☑️', ButtonStyle.Secondary], [`to:preview:${c.id}`, 'Preview Public Panel', '👁️', ButtonStyle.Secondary]]),
    U.buttons([[`to:treal:${c.id}`, c.testReal ? 'Turn Off Real Interactions' : 'Turn On Real Interactions', c.testReal ? '🔇' : '📣', ButtonStyle.Secondary], [`to:tclean:${c.id}`, 'Clean Up Test Round', '🧹', ButtonStyle.Danger], [`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

/** Delete everything a test round made, then the round. Only touches ids the round itself recorded. */
async function cleanUp(client, gid, c) {
  if (!c?.test || S.campaign(gid, c.id) !== c) throw new Error('clean-up only works on test rounds'); // never a real round
  const ids = new Set();
  for (const s of Object.values(c.sessions)) {
    for (const id of [s.channels?.textId, s.channels?.waitingId]) if (id) ids.add(id);
    for (const g of Object.values(s.games)) for (const id of g.voice ?? []) if (id) ids.add(id);
  }
  // team channels/roles: only what this round made itself; a linked (existing, real) category, channel or role is never touched
  const keep = new Set(Object.values(c.teams).flatMap((t) => [['category', t.categoryId], ['text', t.textId], ['voice', t.voiceId], ['role', t.roleId]].filter(([k, id]) => id && t.linked?.[k]).map(([, id]) => id)));
  for (const t of Object.values(c.teams)) for (const [k, id] of [['text', t.textId], ['voice', t.voiceId], ['category', t.categoryId]]) if (id && !t.linked?.[k]) ids.add(id);
  for (const x of c.testArtifacts ?? []) if (x.kind === 'channel') ids.add(x.id);
  for (const id of keep) ids.delete(id);
  const roles = new Set([...Object.values(c.teams).filter((t) => !t.linked?.role).map((t) => t.roleId), ...(c.testArtifacts ?? []).filter((x) => x.kind === 'role').map((x) => x.id)].filter((id) => id && !keep.has(id)));
  let gone = 0;
  const chans = [];
  for (const id of ids) { const ch = await Sessions().fetchCh(client, id); if (ch?.delete) chans.push(ch); }
  chans.sort((a, b) => (a.type === ChannelType.GuildCategory) - (b.type === ChannelType.GuildCategory)); // channels first, their categories last
  for (const ch of chans) await ch.delete().then(() => gone++).catch(() => {});
  const guild = await client.guilds.fetch(gid).catch(() => null);
  for (const id of roles) { await guild?.roles?.delete?.(id).then(() => gone++).catch(() => {}); }
  if (c.announcement?.channelId) {
    const ch = await Sessions().fetchCh(client, c.announcement.channelId);
    for (const id of c.announcement.messageIds ?? [c.announcement.messageId]) if (id) await ch?.messages?.delete(id).catch(() => {});
  }
  delete S.rec(gid).campaigns[c.id];
  store.save();
  return gone;
}

async function onButton(i, parts) {
  const [, action, cid] = parts;
  const r = Manage().guard(i, cid);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (!c.test) return U.say(i, '⚠️ Hold up', 'Test tools only work on test rounds.', 'bad');
  if (action === 'test') return U.show(i, toolsScreen(i, c));
  if (action === 'treal') {
    c.testReal = c.testReal ? null : { by: i.user.id, at: Date.now() };
    S.history(c, i.user.id, `${c.testReal ? 'turned on' : 'turned off'} real Discord interactions for this test round`);
    store.save();
    return U.show(i, toolsScreen(i, c, c.testReal ? '📣 Real Discord interactions are ON for this test round: real people in it get DMs, pings, test roles and voice moves.' : '🔇 Real Discord interactions are OFF: this test round is silent again.'));
  }
  if (action === 'tadd10') { addFakes(c, 10); return U.show(i, toolsScreen(i, c, '➕ 10 more fake applicants.')); }
  if (action === 'tqs') {
    const start = Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000;
    const s = Sessions().newSession(c, { start, end: start + 4 * 3_600_000, plan: [0, 1, 2, 3].map((k) => start + k * 3_600_000), notes: 'Test session: join the waiting room when you are ready.', by: i.user.id });
    const who = S.activeApps(c).filter((a) => S.isFake(a.uid) && S.wantsCompetitive(a)).map((a) => a.uid);
    for (const a of S.activeApps(c)) if (who.includes(a.uid)) a.sessionAvail = [...new Set([...(a.sessionAvail ?? []), s.id])];
    await i.deferUpdate?.().catch(() => {});
    const out = await Sessions().sendInvites(i.client, i.guildId, c, s, who, i.user.id);
    return U.show(i, Sessions().sessionScreen(i, c, s, `⚡ Test Session #${s.no} created and ${who.length} fake applicants invited (${out.test} answered by themselves). Press **Start Session** to open the test channels.`));
  }
  if (action === 'tcin') {
    let n = 0;
    for (const s of Object.values(c.sessions)) {
      if (s.status !== 'live') continue;
      for (const [u, v] of Object.entries(s.invites)) if (S.isFake(u) && v.status === 'confirmed' && !s.checkedIn[u]) { s.checkedIn[u] = Date.now(); n++; }
    }
    store.save();
    return U.show(i, toolsScreen(i, c, n ? `☑️ Checked in ${n} fake players in live sessions.` : '⚠️ No live session with confirmed fakes. Start a session first.'));
  }
  if (action === 'tclean') return U.say(i, '🧹 Clean Up This Test Round?', 'Deletes every channel and role this test round made, its announcement message, and the round with all its fake applicants. Nothing else is touched.', 'warn',
    [U.buttons([[`to:tcleanyes:${c.id}`, 'Clean Up', '🧹', ButtonStyle.Danger], [`to:test:${c.id}`, 'Cancel', null, ButtonStyle.Secondary]])]);
  if (action === 'tcleanyes') {
    await i.deferUpdate?.().catch(() => {});
    const n = await cleanUp(i.client, i.guildId, c);
    return U.show(i, Manage().roundsScreen(i, `🧹 Test round removed (${n} test channel${n === 1 ? '' : 's'} and roles deleted).`));
  }
  return null;
}

module.exports = { createTestRound, addFakes, autoAnswer, toolsScreen, cleanUp, onButton };
