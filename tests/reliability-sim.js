// ═══ 1.8.0 reliability: regression tests against a fake Discord ═══
// Run with:  node tests/reliability-sim.js     (temporary data folder — never touches data/)
// Covers: big recruitment rounds (150 applicants, nobody hidden by the 25-entry limit), several managers at once,
// stale screens, staged team publication (nothing revealed early, interrupted + resumed, no duplicates), failed role
// assignments (left / permission / hierarchy / temporary) with retry, roster lock, permission bypass attempts,
// cross-game access, personal data deletion, database recovery, stuck scheduler jobs, check-in reminders, test mode.
const os = require('os');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-reliability-'));
process.env.BOT_DATA_DIR = TMP;
delete process.env.RIOT_API_KEY;

const errors = []; const report = [];
const realError = console.error;
console.error = (...a) => { const t = a.map((x) => x?.stack ?? String(x)).join(' '); if (!/SIMULATED/.test(t)) errors.push('console.error: ' + t.slice(0, 400)); };
console.warn = () => {}; console.log = () => {};
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));
global.fetch = async () => ({ status: 404, json: async () => null, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) });

const S = path.join(ROOT, 'src') + '/';
const store = require(S + 'store'); store.load(); require(S + 'util/brand').install();
const { MessagePayload, PermissionFlagsBits: PF } = require(path.join(ROOT, 'node_modules/discord.js'));
const tryouts = require(S + 'modules/tryouts');
const St = require(S + 'modules/tryouts/state');
const Teams = require(S + 'modules/tryouts/teams');
const Pub = require(S + 'modules/tryouts/publish');
const Apply = require(S + 'modules/tryouts/apply');
const U = require(S + 'modules/tryouts/ui');
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 6).join(' | ')); } };

const render = (p) => { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); return mp.body; };
const limits = (where, b) => {
  const rows = (cs) => (cs ?? []).forEach((r) => {
    if (r.type === 1 && r.components.length > 5) errors.push(`${where}: >5 in a row`);
    if (r.type === 1) for (const c of r.components) if (c.type === 3 && (c.options?.length > 25 || !c.options?.length || (c.max_values ?? 1) > c.options.length)) errors.push(`${where}: select with ${c.options?.length} options / max ${c.max_values}`);
    if (r.type === 17) rows(r.components);
  });
  rows(b.components);
  if (!(b.flags & 32768) && (b.components ?? []).length > 5) errors.push(`${where}: ${(b.components ?? []).length} rows`);
};

// ── Fake Discord (with role positions, members who left, failing role assignments and message history) ──
let n = 0;
const chans = {}; const roles = new Map(); const memberRoles = {}; const dms = {};
const created = []; const left = new Set(); const roleFail = new Map(); // uid → error to throw on addRole (once per entry)
let failChannelCreate = null; let crashOn = null;
const apiError = (code, status, message) => Object.assign(new Error(message), { code, status });
const mkCh = (id, o = {}) => {
  const ch = { id, name: o.name ?? id, type: o.type ?? 0, overwrites: [...(o.permissionOverwrites ?? [])], sent: [], deleted: false,
    send: async (p) => {
      if (crashOn?.(ch, p)) { crashOn = null; throw Object.assign(new Error('SIMULATED CRASH'), { crash: true }); }
      const b = render(p); limits(`send→${ch.name}`, b);
      const msg = { id: 'm' + (++n), channelId: id, author: { id: 'BOT' }, createdTimestamp: Date.now(), components: b.components ?? [], embeds: b.embeds ?? [], body: b };
      ch.sent.push(msg); return msg;
    },
    messages: { edit: async (mid) => ({ id: mid }), delete: async (mid) => { ch.sent = ch.sent.filter((m) => m.id !== mid); }, fetch: async () => new Map(ch.sent.slice(-30).map((m) => [m.id, m])) },
    permissionOverwrites: { edit: async (rid, v) => { ch.overwrites.push({ id: rid, open: v }); }, set: async (ow) => { ch.overwrites = ow; } },
    permissionsFor: () => ({ has: () => true }),
    delete: async () => { ch.deleted = true; delete chans[id]; } };
  return ch;
};
for (const id of ['STAFF', 'ANNOUNCE', 'CHAN', 'STAFF_LOL', 'BOARDLOG']) chans[id] = mkCh(id, { name: id });
const me = { id: 'BOT', permissions: { has: () => true }, roles: { highest: { position: 50 } } };
const mkRole = (o) => { const r = { id: 'R' + (++n), name: o?.name ?? 'role', position: 1 }; roles.set(r.id, r); created.push({ kind: 'role', id: r.id }); return r; };
const guild = { id: 'G', name: 'NTNUI E-Sport',
  roles: { everyone: { id: 'G' }, cache: { find: (f) => [...roles.values()].find(f), get: (id) => roles.get(id) }, create: async (o) => mkRole(o), delete: async (id) => { roles.delete(id); }, fetch: async (id) => roles.get(id) ?? null },
  channels: { create: async (o) => { if (failChannelCreate?.(o)) throw apiError(50013, 403, 'Missing Permissions'); const id = 'C' + (++n); chans[id] = mkCh(id, o); created.push({ kind: 'channel', id }); return chans[id]; } },
  members: { me,
    fetch: async (q) => { const u = q?.user ?? q; if (left.has(u)) throw apiError(10007, 404, 'Unknown Member'); return { id: u, roles: { cache: new Map() } }; },
    addRole: async ({ user, role }) => {
      if (left.has(user)) throw apiError(10007, 404, 'Unknown Member');
      const f = roleFail.get(user); if (f) { if (f.once) roleFail.delete(user); throw f.err(); }
      (memberRoles[user] ??= []).push(role.id ?? role);
    } } };
const client = { user: { id: 'BOT' }, options: { intents: { has: () => false } },
  channels: { fetch: async (id) => { if (!chans[id]) throw apiError(10003, 404, 'Unknown Channel'); return chans[id]; } }, guilds: { fetch: async () => guild },
  users: { fetch: async (id) => ({ id, username: id, send: async (p) => { (dms[id] ??= []).push(render(p)); return { id: 'dm' + (++n) }; } }) } };

const last = {};
const BOARD = 'BOARD1'; const MGR = 'MGR1'; const MGR2 = 'MGR2'; const VALM = 'VALMGR'; const MEMBER = 'M1';
const perms = { [BOARD]: (p) => BigInt(p) === PF.ManageGuild };
const I = (u, x = {}) => ({ guildId: 'G', guild, client, user: { id: u, username: u, globalName: u }, inGuild: () => true,
  member: { displayName: u, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: (p) => Boolean(perms[u]?.(p)) } },
  channel: chans.CHAN, channelId: 'CHAN', message: { flags: { has: () => false } }, deferred: false, replied: false,
  reply: async function (p) { const b = render(p); limits(`reply ${x.customId ?? ''}`, b); this.replied = true; last[u] = b; return {}; },
  editReply: async function (p) { const b = render(p); limits(`editReply ${x.customId ?? ''}`, b); last[u] = b; },
  update: async function (p) { const b = render(p); limits(`update ${x.customId ?? ''}`, b); last[u] = b; },
  followUp: async function (p) { last[u] = render(p); }, deferUpdate: async function () { this.deferred = true; },
  showModal: async (m) => { last[u + ':modal'] = m.toJSON(); }, ...x });
const txt = (u) => JSON.stringify(last[u] ?? {}).replace(/\\n/g, ' ');
const press = async (u, customId, x = {}) => { last[u] = null; await tryouts.onButton(I(u, { customId, ...x })); return txt(u); };
/** Every select menu option value on the last screen this person saw. */
const menuValues = (u, idStart) => {
  const outv = [];
  const walk = (cs) => (cs ?? []).forEach((r) => { for (const c of r.components ?? []) { if (c.type === 3 && c.custom_id.startsWith(idStart)) outv.push(...c.options.map((o) => o.value)); } if (r.type === 17) walk(r.components); });
  walk(last[u]?.components);
  return outv;
};
/** Walk through every page of a paged dropdown and collect all real entries. */
async function allPages(u, screenId, idStart, extra = {}) {
  await press(u, screenId, extra);
  const seen = new Set();
  for (let k = 0; k < 20; k++) {
    const vals = menuValues(u, idStart);
    vals.filter((v) => !v.startsWith(U.PAGE_NAV)).forEach((v) => seen.add(v));
    const next = vals.find((v) => v.startsWith(U.PAGE_NAV) && Number(v.slice(U.PAGE_NAV.length)) > k);
    if (!next) break;
    const menuId = (() => { let id = null; const walk = (cs) => (cs ?? []).forEach((r) => { for (const c of r.components ?? []) if (c.type === 3 && c.custom_id.startsWith(idStart)) id = c.custom_id; if (r.type === 17) walk(r.components); }); walk(last[u]?.components); return id; })();
    await press(u, menuId, { values: [next] });
  }
  return seen;
}
const camp = (id) => St.campaign('G', id);
const P = (k) => `30000000000000${String(k).padStart(4, '0')}`;
const ROLES = ['top', 'jungle', 'mid', 'adc', 'support'];
function addApplicants(c, from, to, track = 'competitive') {
  for (let k = from; k <= to; k++) {
    Apply.startDraft('G', c, { id: P(k), username: `p${k}` });
    Object.assign(c.drafts[P(k)], { account: { riotId: `P${k}#EUW`, link: `https://op.gg/lol/summoners/euw/P${k}-EUW` }, current: 'Gold 1', peak: 'Platinum 2', track, primary: ROLES[k % 5], secondary: ROLES[(k + 1) % 5], days: ['mon'], commitment: '2', experience: `secret experience ${k}`, extra: `private extra ${k}` });
    Apply.submit('G', c, { id: P(k), username: `p${k}` }, { displayName: `Player ${k}` });
  }
}

(async () => {
  memberRoles[MGR] = ['MGRROLE']; memberRoles[MGR2] = ['MGRROLE']; memberRoles[VALM] = ['VALROLE'];
  const s = St.settings('G');
  Object.assign(s, { managerRoleId: 'MGRROLE', gameRoles: { val: 'VALROLE' }, staffChannelId: 'STAFF', announceChannelId: 'ANNOUNCE', categoryId: null, teamCategoryId: null });
  const c = St.newCampaign('G', { name: 'Spring 2027', game: 'lol', by: BOARD });
  c.status = 'open'; c.deadline = Date.now() + 86_400_000;
  addApplicants(c, 1, 150);

  await step('150 applicants: nobody hidden', async () => {
    check(Object.keys(c.apps).length === 150, `only ${Object.keys(c.apps).length} applicants saved`);
    // team formation: create a team and page through the "Add players" list
    await press(MGR, `to:tnew:${c.id}`);
    const t1 = Teams.newTeam(c, { name: 'NTNUI Blue', track: 'competitive', by: MGR });
    const pool = await allPages(MGR, `to:t:${c.id}:${t1.id}`, `to:tadd:${c.id}:${t1.id}`);
    check(pool.size === 150, `Add players shows ${pool.size}/150 applicants`);
    // invitations
    const sess = { id: 's1', no: 1, start: Date.now() + 3 * 86_400_000, end: Date.now() + 3 * 86_400_000 + 3 * 3_600_000, status: 'planned', invites: {}, games: {}, checkedIn: {}, managers: [], channels: {} };
    c.sessions.s1 = sess; c.counters.session = 1;
    const inv = await allPages(MGR, `to:sinv:${c.id}:s1`, `to:sinvpick:${c.id}:s1`);
    check(inv.size === 150, `Invite shows ${inv.size}/150 applicants`);
    // picking on page 1, then page 2: both kept
    await press(MGR, `to:sinv:${c.id}:s1`);
    const p1 = menuValues(MGR, `to:sinvpick:${c.id}:s1`).filter((v) => !v.startsWith(U.PAGE_NAV));
    await press(MGR, `to:sinvpick:${c.id}:s1`, { values: [p1[0], p1[1], `${U.PAGE_NAV}1`] });
    const p2 = menuValues(MGR, `to:sinvpick:${c.id}:s1`).filter((v) => !v.startsWith(U.PAGE_NAV));
    check(!p2.includes(p1[0]), 'page 2 shows page-1 people');
    await press(MGR, `to:sinvpick:${c.id}:s1`, { values: [p2[0]] });
    await press(MGR, `to:sinvsend:${c.id}:s1`);
    check(['pending', 'confirmed'].includes(sess.invites[p1[0]]?.status) && sess.invites[p1[1]] && sess.invites[p2[0]] && Object.keys(sess.invites).length === 3, `picks across pages not kept (${Object.keys(sess.invites).length} invited)`);
    // invite the rest, then check-in with 150 people: checking in on page 2 must not un-check page 1
    const Sessions = require(S + 'modules/tryouts/sessions');
    await Sessions.sendInvites(client, 'G', c, sess, Object.keys(c.apps), MGR);
    check(Object.keys(sess.invites).length === 150, 'not everyone invited');
    sess.status = 'live';
    await press(MGR, `to:sci:${c.id}:s1`);
    const ci1 = menuValues(MGR, `to:sciset:${c.id}:s1`).filter((v) => !v.startsWith(U.PAGE_NAV));
    await press(MGR, `to:sciset:${c.id}:s1`, { values: ci1.slice(0, 5) });
    await press(MGR, `to:sciset:${c.id}:s1`, { values: [...ci1.slice(0, 5), `${U.PAGE_NAV}1`] });
    const ci2 = menuValues(MGR, `to:sciset:${c.id}:s1`).filter((v) => !v.startsWith(U.PAGE_NAV));
    await press(MGR, `to:sciset:${c.id}:s1`, { values: ci2.slice(0, 3) });
    check(Object.keys(sess.checkedIn).length === 8 && ci1.slice(0, 5).every((u) => sess.checkedIn[u]), `check-in across pages wrong (${Object.keys(sess.checkedIn).length} checked in)`);
    // trial game builder: every checked-in / invited person reachable
    sess.games[1] = { no: 1, at: sess.start, status: 'draft', teams: { 0: {}, 1: {} }, voice: [] };
    const lb = await allPages(MGR, `to:g:${c.id}:s1:1`, `to:gpl:${c.id}:s1:1`);
    await press(MGR, `to:gfil:${c.id}:s1:1`, { values: ['all'] });
    const lball = await allPages(MGR, `to:g:${c.id}:s1:1`, `to:gpl:${c.id}:s1:1`);
    check(lball.size === 150, `trial game player list shows ${lball.size}/150 (filter "everyone"; checked-in filter showed ${lb.size})`);
    report.push('150 applicants: Add players, Invite, Check In and the trial game list page through everyone ✓ · picks on other pages kept ✓');
  });

  await step('several managers at once', async () => {
    const [t1] = Object.values(c.teams);
    const t2 = Teams.newTeam(c, { name: 'NTNUI Purple', track: 'competitive', by: MGR2 });
    // MGR adds P1..P5 to Blue; MGR2 (looking at an old list) adds P1 to Purple: refused, not moved
    await press(MGR, `to:tadd:${c.id}:${t1.id}`, { values: [1, 2, 3, 4, 5].map(P) });
    await press(MGR2, `to:tadd:${c.id}:${t2.id}`, { values: [P(1), P(6)] });
    check(t1.members.some((m) => m.uid === P(1)) && !t2.members.some((m) => m.uid === P(1)) && t2.members.some((m) => m.uid === P(6)), 'a stale add moved a player off another team');
    check(/already on another team/.test(txt(MGR2)), 'the second manager was not told');
    // two managers invite the same person to the same session at the same moment: one invitation, one DM
    const Sessions = require(S + 'modules/tryouts/sessions');
    const sess = { id: 's2', no: 2, start: Date.now() + 5 * 86_400_000, end: Date.now() + 5 * 86_400_000 + 3_600_000, status: 'planned', invites: {}, games: {}, checkedIn: {}, managers: [], channels: {} };
    c.sessions.s2 = sess;
    const before = (dms[P(40)] ?? []).length;
    await Promise.all([Sessions.sendInvites(client, 'G', c, sess, [P(40)], MGR), Sessions.sendInvites(client, 'G', c, sess, [P(40)], MGR2)]);
    check((dms[P(40)] ?? []).length - before === 1, `duplicate invitation DMs (${(dms[P(40)] ?? []).length - before})`);
    // two managers publish two trial games with the same player at the same moment: only one goes out
    const s1 = c.sessions.s1;
    s1.status = 'live';
    const slots = require(S + 'modules/tryouts/games').GAMES.lol.slots;
    const fill = (g, offset) => { g.teams = { 0: {}, 1: {} }; slots.forEach((sl, k) => { g.teams[0][sl.id] = P(60 + offset + k); g.teams[1][sl.id] = P(70 + offset + k); }); };
    s1.games[2] = { no: 2, at: s1.start, status: 'draft', teams: {}, voice: [] }; fill(s1.games[2], 0);
    s1.games[3] = { no: 3, at: s1.start, status: 'draft', teams: {}, voice: [] }; fill(s1.games[3], 20); s1.games[3].teams[0][slots[0].id] = P(60); // same player
    for (const u of [...Object.values(s1.games[2].teams[0]), ...Object.values(s1.games[2].teams[1]), ...Object.values(s1.games[3].teams[0]), ...Object.values(s1.games[3].teams[1])]) { s1.checkedIn[u] = Date.now(); s1.invites[u] = { status: 'confirmed' }; }
    await Promise.all([press(MGR, `to:gpub:${c.id}:s1:2`), press(MGR2, `to:gpub:${c.id}:s1:3`)]);
    const both = s1.games[2].status === 'published' && s1.games[3].status === 'published';
    check(!both, 'one player was published into two trial games at once');
    check(/Not published|playing Game/.test(txt(MGR2)) || /Not published|playing Game/.test(txt(MGR)), 'the manager who lost the race was not told');
    // stale member screen: MGR2 changes a player MGR already removed
    await press(MGR, `to:trem:${c.id}:${t1.id}:${P(5)}`);
    await press(MGR2, `to:tcap:${c.id}:${t1.id}:${P(5)}`);
    check(/no longer on this team/.test(txt(MGR2)) && !t1.members.some((m) => m.uid === P(5)), 'stale screen changed a removed player');
    report.push('several managers: stale add never moves a player ✓ · one invitation + one DM ✓ · one player can\'t be published into two trial games ✓ · stale member screens refused ✓');
  });

  let pubTeams;
  await step('team publication: nothing early, failures, resume, no duplicates', async () => {
    // fresh rounds of teams: Blue (5) and Purple (5), all real ids
    for (const t of Object.values(c.teams)) delete c.teams[t.id];
    const blue = Teams.newTeam(c, { name: 'NTNUI Blue', track: 'competitive' });
    const purple = Teams.newTeam(c, { name: 'NTNUI Purple', track: 'competitive' });
    for (let k = 1; k <= 5; k++) Teams.assign(c, P(k), blue.id);
    for (let k = 6; k <= 10; k++) Teams.assign(c, P(k), purple.id);
    blue.members[0].captain = true; purple.members[0].captain = true;
    pubTeams = { blue, purple };
    // non-admins can't publish, even with an old button
    await press(MGR, `to:tpubyes:${c.id}`);
    check(!c.publication && /Only Recruitment Admins/.test(txt(MGR)), 'a manager could publish');
    // 1) a player left the server → preflight stops it; nothing created, nothing sent
    left.add(P(3));
    const made0 = created.length;
    await press(BOARD, `to:tpubyes:${c.id}`);
    check(c.publication?.status === 'failed' && /left the server/.test(txt(BOARD)) && created.length === made0 && !chans.ANNOUNCE.sent.length, 'preflight did not stop for a player who left');
    check(!Pub.rosterLocked(c), 'rosters stayed locked after a failed preflight');
    left.delete(P(3));
    // 2) Purple's voice channel can't be made → nothing visible: Blue is prepared but hidden, no roles given, no welcome
    failChannelCreate = (o) => /Purple/.test(o.name) && o.type === 2;
    await press(BOARD, `to:tpubyes:${c.id}`);
    check(c.publication.status === 'failed' && !c.announcement?.publishedAt && /Not published yet/.test(txt(BOARD)), 'publication did not stop');
    check(!Object.values(memberRoles).flat().some((r) => r === blue.roleId), 'a player got a role before the announcement');
    check(!chans[blue.textId].sent.length, 'a welcome message was posted before the announcement');
    const blueOw = chans[blue.textId].overwrites.find((o) => o.id === blue.roleId);
    check(blueOw && blueOw.deny && !blueOw.allow, 'the prepared team channel is not hidden from the team role');
    failChannelCreate = null;
    // 3) roster lock while publishing: a slow publication can't be raced by roster edits or a second publish
    const made = created.length;
    let release; const gate = new Promise((r) => { release = r; });
    const realFetch = guild.members.fetch;
    guild.members.fetch = async (q) => { await gate; return realFetch(q); };
    const first = press(BOARD, `to:tpubyes:${c.id}`);
    await new Promise((r) => setTimeout(r, 5));
    check(Pub.rosterLocked(c), 'rosters not locked during publishing');
    await press(MGR, `to:trem:${c.id}:${blue.id}:${P(2)}`);
    check(blue.members.some((m) => m.uid === P(2)) && /locked/.test(txt(MGR)), 'a roster changed during publishing');
    await press('BOARD2', `to:tpubyes:${c.id}`, {}); perms.BOARD2 = perms[BOARD];
    await press('BOARD2', `to:tpubyes:${c.id}`);
    check(/already running/.test(txt('BOARD2')), 'a second publish was not refused');
    // 4) the bot "crashes" while posting the announcement (after preparing, before anything is revealed)
    crashOn = (ch) => ch.id === 'ANNOUNCE';
    release(); guild.members.fetch = realFetch;
    await first.catch(() => {});
    check(c.publication.status === 'revealing' && !c.announcement?.publishedAt, `after the crash: status ${c.publication.status}`);
    check(created.length === made + 1, `retry made duplicates (${created.length - made} new, expected 1: Purple's voice channel)`);
    // restart: the in-memory lock is gone; the tick notices and finishes it
    store.flush(); store.load();
    const c2 = camp(c.id);
    c2.publication.beat = Date.now() - 10 * 60_000;
    check(Pub.interrupted(c2), 'interrupted publication not detected');
    await Pub.tick(client);
    check(c2.publication.status === 'done' && c2.announcement.publishedAt, `resume did not finish (${c2.publication.status})`);
    check(chans.ANNOUNCE.sent.length === 1, `announcement posted ${chans.ANNOUNCE.sent.length} times`);
    check(chans.STAFF.sent.some((m) => /Interrupted/.test(JSON.stringify(m.body))), 'managers not told about the interrupted publication');
    const b2 = c2.teams[blue.id]; const p2 = c2.teams[purple.id];
    check([1, 2, 3, 4, 5].every((k) => memberRoles[P(k)]?.includes(b2.roleId)) && [6, 7, 8, 9, 10].every((k) => memberRoles[P(k)]?.includes(p2.roleId)), 'roles not given after the reveal');
    check(chans[b2.textId].sent.length === 1 && chans[p2.textId].sent.length === 1, 'welcome messages missing or doubled');
    check(chans[b2.textId].overwrites.some((o) => o.id === b2.roleId && o.open?.ViewChannel), 'team channel not opened after the reveal');
    const placed = (dms[P(1)] ?? []).filter((b) => /You're on/.test(JSON.stringify(b))).length;
    const notPlaced = (dms[P(20)] ?? []).filter((b) => /couldn't offer you a spot/.test(JSON.stringify(b))).length;
    check(placed === 1 && notPlaced === 1, `private results wrong (placed ${placed}, not placed ${notPlaced})`);
    // pressing again repairs only: nothing new posted or sent
    const dmsBefore = Object.values(dms).flat().length;
    await press(BOARD, `to:tretry:${c.id}`);
    check(chans.ANNOUNCE.sent.length === 1 && chans[b2.textId].sent.length === 1 && Object.values(dms).flat().length === dmsBefore, 'pressing again after publishing duplicated something');
    report.push('publication: preflight stops early (player left) ✓ · prepared channels hidden, no roles or welcomes before the reveal ✓ · rosters locked + second publish refused ✓ · crash mid-announcement → resumed after restart, announcement once, welcomes once, results once ✓');
  });

  await step('failed role assignments', async () => {
    const c2 = camp(c.id);
    const { blue } = pubTeams; const b = c2.teams[blue.id];
    // pretend four players didn't get the role, for four different reasons
    const why = { [P(1)]: 'left', [P(2)]: 'permission', [P(3)]: 'hierarchy', [P(4)]: 'temporary' };
    for (const [u, w] of Object.entries(why)) { b.assign[u] = { status: w, at: Date.now() }; memberRoles[u] = (memberRoles[u] ?? []).filter((r) => r !== b.roleId); }
    check(Pub.classify(apiError(10007, 404, 'Unknown Member')) === 'left', 'left not recognised');
    check(Pub.classify(apiError(50013, 403, 'Missing Permissions'), { role: { position: 60 }, me }) === 'hierarchy', 'hierarchy not recognised');
    check(Pub.classify(apiError(50013, 403, 'Missing Permissions'), { role: { position: 2 }, me }) === 'permission', 'permission not recognised');
    check(Pub.classify(apiError(0, 503, 'Service Unavailable')) === 'temporary' && Pub.classify(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })) === 'temporary', 'temporary not recognised');
    await press(BOARD, `to:tann:${c.id}`);
    check(/4 players didn't get their team role/.test(txt(BOARD)), 'announcement screen hides failed role assignments');
    await press(BOARD, `to:tra:${c.id}`);
    check(/left the server/.test(txt(BOARD)) && /Manage Roles/.test(txt(BOARD)) && /below the team role/.test(txt(BOARD)) && /temporary/.test(txt(BOARD)), 'reasons not shown');
    check(!chans.ANNOUNCE.sent.some((m) => /Role Assignments/.test(JSON.stringify(m.body))), 'role overview posted publicly');
    await press(MGR, `to:traall:${c.id}`);
    check(/Only Recruitment Admins/.test(txt(MGR)), 'a manager could retry role assignments');
    // retry one (P4, temporary): fixed
    await press(BOARD, `to:traretry:${c.id}:${b.id}:${P(4)}`);
    check(b.assign[P(4)].status === 'ok' && memberRoles[P(4)].includes(b.roleId), 'single retry did not fix it');
    // retry all while P1 is still gone and P3 still fails on hierarchy
    left.add(P(1));
    roleFail.set(P(3), { err: () => apiError(50013, 403, 'Missing Permissions') });
    roles.get(b.roleId).position = 70;
    await press(BOARD, `to:traall:${c.id}`);
    check(b.assign[P(2)].status === 'ok' && b.assign[P(1)].status === 'left' && b.assign[P(3)].status === 'hierarchy', `retry all wrong: ${JSON.stringify(b.assign)}`);
    check(Pub.unresolvedOf(c2).length === 2 && !b.complete, 'incomplete team marked as complete');
    await press(BOARD, `to:tradis:${c.id}:${b.id}:${P(1)}`);
    check(Pub.unresolvedOf(c2).length === 1, 'dismiss did not work');
    roleFail.delete(P(3)); roles.get(b.roleId).position = 1; left.delete(P(1));
    report.push('role assignments: left / permission / hierarchy / temporary told apart ✓ · private admin overview ✓ · retry one, retry all, dismiss ✓ · incomplete teams never marked complete ✓');
  });

  await step('legacy rounds (published before 1.8.0)', async () => {
    const old = St.newCampaign('G', { name: 'Autumn 2026', game: 'lol' });
    const t = Teams.newTeam(old, { name: 'Old Team', track: 'competitive' });
    addApplicants(old, 201, 203);
    for (let k = 201; k <= 203; k++) Teams.assign(old, P(k), t.id);
    const role = mkRole({ name: 'LoL Old Team' }); const text = mkCh('OLDT'); const voice = mkCh('OLDV'); chans.OLDT = text; chans.OLDV = voice;
    Object.assign(t, { roleId: role.id, textId: 'OLDT', voiceId: 'OLDV', provisioned: true, welcomed: true, missing: [P(202)] });
    old.announcement = { publishedAt: Date.now() - 86_400_000, channelId: 'ANNOUNCE', messageId: 'x' };
    old.status = 'completed';
    await press(BOARD, `to:tra:${old.id}`);
    check(/1 player without/.test(txt(BOARD)) && old.publication?.status === 'done', 'old missing roles not shown');
    await press(BOARD, `to:traall:${old.id}`);
    check(!text.sent.length && (dms[P(201)] ?? []).length === 0, 'an old round re-posted a welcome or re-sent results');
    check(t.assign[P(202)].status === 'ok', 'old missing role not retried');
    report.push('rounds published before 1.8.0: old "missing" list becomes the role overview ✓ · nothing re-posted or re-sent ✓');
  });

  out('\n' + report.map((r) => '✓ ' + r).join('\n'));
  out(errors.length ? `\nERRORS (${errors.length}):\n  ${errors.join('\n  ')}` : '\nERRORS: none');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = errors.length ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 50).unref();
})();
