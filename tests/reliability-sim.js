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
const store = require(S + 'store'); store.load(); { const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id} (Discord would refuse the message)`); }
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
  { const ids = new Set(); const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk);
    if (x.custom_id && x.type !== undefined && x.type !== 4) { if (ids.has(x.custom_id)) errors.push(`${where}: two components share the id ${x.custom_id}`); ids.add(x.custom_id); }
    if (x.type === 2 && (x.label ?? '').length > 80) errors.push(`${where}: button label longer than 80`);
    if (x.type >= 3 && x.type <= 8 && x.type !== 4) { // select menus: Discord's limits
      const opts = x.options ?? []; const vals = new Set();
      if (x.type === 3 && (opts.length > 25 || opts.length < 1)) errors.push(`${where}: select ${x.custom_id} has ${opts.length} options`);
      for (const o of opts) { if (vals.has(o.value)) errors.push(`${where}: select ${x.custom_id} repeats the value ${o.value}`); vals.add(o.value);
        if (!o.label || o.label.length > 100) errors.push(`${where}: select option label empty or > 100`); if ((o.description ?? '').length > 100) errors.push(`${where}: option description > 100`); if (String(o.value).length > 100) errors.push(`${where}: option value > 100`); }
      if ((x.placeholder ?? '').length > 150) errors.push(`${where}: placeholder > 150`);
      if (x.max_values != null && x.type === 3 && x.max_values > opts.length) errors.push(`${where}: select ${x.custom_id} max_values ${x.max_values} > ${opts.length} options`);
      if (x.min_values != null && x.max_values != null && x.min_values > x.max_values) errors.push(`${where}: min_values > max_values`);
    }
    if (x.type === 2 && x.style === 5 && !/^https?:\/\//.test(x.url ?? '')) errors.push(`${where}: link button without a valid url`);
    if (x.type === 2 && !x.label && !x.emoji) errors.push(`${where}: button with neither label nor emoji`);
    for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v); }; walk(b.components); }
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

  await step('permission bypass attempts (old buttons, other games, members)', async () => {
    const c2 = camp(c.id);
    const uid = P(30);
    const a = c2.apps[uid];
    const bad = [];
    // a plain member pressing manager buttons with ids copied from an old message
    for (const id of [`to:a:${c.id}:${uid}`, `to:arec:${c.id}:${uid}`, `to:tadd:${c.id}:t1`, `to:sinvsend:${c.id}:s1`, `to:gpub:${c.id}:s1:2`, `to:tpubyes:${c.id}`, `to:cpurgeyes:${c.id}`, `to:aforgetyes:${c.id}:${uid}`, `to:traall:${c.id}`, `to:setv:announceChannelId`]) {
      const t = await press(MEMBER, id, { values: ['ANNOUNCE'] });
      if (!/Hold up|Only/.test(t)) bad.push(`member: ${id}`);
    }
    // a Valorant-only manager on the League round
    for (const id of [`to:a:${c.id}:${uid}`, `to:apps:${c.id}`, `to:tf:${c.id}`, `to:sinvs:${c.id}:s1`, `to:g:${c.id}:s1:1`, `to:ahist:${c.id}:${uid}`]) {
      const t = await press(VALM, id);
      if (!/Only Tryout Managers for League/.test(t) || t.includes(a.account?.riotId ?? 'xx') || t.includes('secret experience')) bad.push(`val manager: ${id}`);
    }
    // a League manager (not admin) can't publish, purge, forget or change setup
    for (const id of [`to:tpubyes:${c.id}`, `to:aforgetyes:${c.id}:${uid}`, `to:setv:announceChannelId`, `to:traretry:${c.id}:t1:${uid}`]) {
      const before = JSON.stringify(St.settings('G')) + (c2.apps[uid] ? 1 : 0);
      const t = await press(MGR, id, { values: ['STAFF'] });
      if (!/Only Recruitment Admins|Only/.test(t) || before !== JSON.stringify(St.settings('G')) + (c2.apps[uid] ? 1 : 0)) bad.push(`manager: ${id}`);
    }
    // an applicant can only see their own application
    await press(P(31), `to:mine:${c.id}`);
    check(!txt(P(31)).includes('Player 30') && !txt(P(31)).includes('secret experience 30'), 'an applicant saw someone else\'s application');
    check(!bad.length, `permission bypasses: ${bad.join(', ')}`);
    // test mode tools on a real round
    const t = await press(MGR, `to:tadd10:${c.id}`);
    check(/only work on test rounds/.test(t) && !Object.keys(c2.apps).some(St.isFake), 'test tools touched a real round');
    // former staff: the role is gone → access is gone on the very next click
    memberRoles.EXMGR = ['MGRROLE'];
    check(/Tryouts|Round|Dashboard|Spring/.test(await press('EXMGR', `to:dash:${c.id}`)), 'manager could not open the round');
    memberRoles.EXMGR = [];
    check(/Hold up|Only/.test(await press('EXMGR', `to:a:${c.id}:${uid}`)), 'former manager kept access');
    report.push('permissions: members, other-game managers and managers pressing old admin buttons are refused server-side ✓ · applicants only see their own ✓ · test tools refuse real rounds ✓ · former staff lose access on the next click ✓');
  });

  await step('per-game managers\' channel', async () => {
    const v = St.newCampaign('G', { name: 'Valorant Spring', game: 'val' });
    await press(BOARD, 'to:setgame:gamechannel', { values: ['lol'] });
    await press(BOARD, 'to:setv:gamechannel:lol', { values: ['STAFF_LOL'] });
    check(St.managersChannel('G', camp(c.id)) === 'STAFF_LOL' && St.managersChannel('G', v) === 'STAFF', 'per-game channel not used');
    await press(MGR, 'to:setv:gamechannel:lol', { values: ['STAFF'] });
    check(St.managersChannel('G', camp(c.id)) === 'STAFF_LOL', 'a non-admin changed the setup');
    const before = chans.STAFF.sent.length;
    await Apply.logToManagers(client, 'G', camp(c.id), U.note('📝 New Application', 'x'), [], { uid: P(50) });
    check(chans.STAFF.sent.length === before && chans.STAFF_LOL.sent.length === 1, 'League application posted in the shared channel');
    report.push('managers\' channel per game: League posts stay out of the shared channel ✓ · only admins set it ✓');
  });

  await step('personal data: forget one applicant, purge a round, retention, nightly backup', async () => {
    const Privacy = require(S + 'modules/tryouts/privacy');
    const c2 = camp(c.id);
    // one person asks to be forgotten (not on a team): gone everywhere, including drafts and staff posts
    const u = P(50);
    c2.apps[u].notes = [{ at: Date.now(), by: MGR, text: 'private observation about 50' }];
    c2.sessions.s1.invites[u] = { status: 'reschedule', note: 'exam that day', canAttend: ['s2'] };
    St.history(c2, MGR, `reviewed ${c2.apps[u].name}`);
    await press(MGR, `to:aforgetyes:${c.id}:${u}`);
    check(c2.apps[u], 'a manager could delete someone\'s data');
    await press(BOARD, `to:aforget:${c.id}:${u}`); check(/every\*\* recruitment round/.test(txt(BOARD)), 'no confirmation before deleting');
    await press(BOARD, `to:aforgetyes:${c.id}:${u}`);
    const all = JSON.stringify(store.guild('G').recruitment);
    check(!c2.apps[u] && !all.includes('private observation about 50') && !all.includes('exam that day') && !all.includes('Player 50') && !all.includes(u), 'forgotten applicant still in the data: ' + ['private observation about 50', 'exam that day', 'Player 50', u].filter((x) => all.includes(x)).join(',') + ' ' + all.slice(Math.max(0, all.indexOf(u) - 150), all.indexOf(u) + 50));
    check(!chans.STAFF_LOL.sent.length, 'their post in the managers\' channel was not deleted');
    // a placed player asks: the roster keeps id + name only
    const placed = P(6);
    await press(BOARD, `to:aforgetyes:${c.id}:${placed}`);
    check(c2.apps[placed]?.purged && St.teamOf(c2, placed) && !c2.apps[placed].account?.riotId && !c2.apps[placed].experience, 'placed player not reduced to id + name');
    // purge a whole archived round: drafts, notes, history, invites notes, but rosters + numbers kept
    c2.drafts[P(140)] = { account: { riotId: 'Draft#EUW' }, startedAt: Date.now() };
    c2.status = 'archived'; c2.archivedAt = Date.now();
    await press(BOARD, `to:cpurgeyes:${c.id}`);
    const after = JSON.stringify(c2);
    check(!after.includes('secret experience') && !after.includes('private extra') && !after.includes('Draft#EUW') && !after.includes('op.gg') && c2.log.length === 1, 'purge left personal data behind');
    check(c2.stats?.applications >= 148 && Object.values(c2.teams).every((t) => t.members.length) && c2.purged, 'purge lost rosters or the anonymous numbers');
    // retention: off by default (nothing deleted on its own), on → deletes old drafts of closed rounds
    const r2 = St.newCampaign('G', { name: 'Old round', game: 'cs2' });
    r2.status = 'closed';
    r2.drafts = { [P(160)]: { account: {}, startedAt: Date.now() - 40 * 86_400_000 } };
    await Privacy.tick(client);
    check(r2.drafts[P(160)], 'retention deleted something while it was off');
    St.settings('G').retention = { draftDays: 30, purgeDays: null };
    await Privacy.tick(client);
    check(!r2.drafts[P(160)], 'retention did not delete an old unfinished application');
    // the nightly Discord backup leaves applications and check-in notes out
    const red = Privacy.redactForSharing({ guilds: { G: { recruitment: { campaigns: { x: { apps: { 1: { uid: '1', name: 'A', track: 'both', account: { riotId: 'Secret#1' }, notes: [{ text: 'obs' }] } }, drafts: { 2: {} }, sessions: {} } } }, checkin: { runs: { k1: { teams: { a: { players: { 1: { name: 'A', answer: 'leave', note: 'personal reason' } } } } } } }, inhouse: { matches: { 1: { id: 1 } } } } } });
    const rj = JSON.stringify(red);
    check(!rj.includes('Secret#1') && !rj.includes('obs') && !rj.includes('personal reason') && rj.includes('"leave"') && red.guilds.G.inhouse.matches[1], 'nightly backup copy not redacted correctly');
    report.push('personal data: forget one applicant (everywhere, staff posts too) ✓ · placed players keep id + name only ✓ · purge removes drafts, notes, history, invite notes, keeps rosters + numbers ✓ · retention off by default, works when on ✓ · Discord backup copy redacted ✓');
  });

  await step('Team Check-In: interrupted reminders, no response ≠ leaving, note privacy', async () => {
    const CS = require(S + 'modules/checkin/state');
    const Send = require(S + 'modules/checkin/send');
    const R = require(S + 'modules/checkin/render');
    chans.TEAMA = mkCh('TEAMA'); chans.TEAMB = mkCh('TEAMB');
    const x = CS.newRun('G', { name: 'Spring 2027', deadline: Date.now() + 70 * 3_600_000, by: BOARD });
    x.createdAt = Date.now() - 5 * 86_400_000;
    const team = (key, ch, ids) => ({ key, roleId: key, name: `Team ${key}`, game: 'lol', channelId: ch, messageId: 'msg' + key, players: Object.fromEntries(ids.map((u) => [u, { name: u, answer: null, note: null, gone: false }])) });
    x.teams.A = team('A', 'TEAMA', [P(301), P(302)]);
    x.teams.B = team('B', 'TEAMB', [P(303), P(304)]);
    x.teams.A.players[P(302)].answer = 'stay';
    x.teams.B.players[P(303)].answer = 'leave'; x.teams.B.players[P(303)].note = 'moving abroad';
    const count = (u) => (dms[u] ?? []).length;
    // the reminder run is stopped after the first team (bot restarting / scheduler timeout)
    let alive = true;
    const ctx = { alive: () => alive, signal: { aborted: false } };
    const origSend = chans.TEAMA.send;
    chans.TEAMA.send = async (p) => { alive = false; return origSend(p); };
    await Send.tick(client, ctx);
    check(x.reminders['72h'] === 'sending', `interrupted reminder not marked (${x.reminders['72h']})`);
    const a1 = count(P(301)); const b1 = count(P(304));
    // after the "restart": the rest goes out, nobody gets it twice
    store.flush(); store.load();
    const x2 = CS.run('G', x.id);
    await Send.tick(client, { alive: () => true });
    await Send.tick(client, { alive: () => true });
    check(count(P(301)) === a1 && count(P(304)) === b1 + 1, `reminders after the restart wrong (A ${count(P(301)) - a1} more, B ${count(P(304)) - b1} more)`);
    check(typeof x2.reminders['72h'] === 'number', 'reminder not marked done');
    check(chans.TEAMA.sent.length === 1 && chans.TEAMB.sent.length === 1, `team chat reminders: A ${chans.TEAMA.sent.length}, B ${chans.TEAMB.sent.length}`);
    // the team chat message never shows who wrote a note to the board; the board overview does (text only privately)
    const teamMsg = JSON.stringify(R.teamMessage(x2, x2.teams.B));
    check(!teamMsg.includes(`<@${P(303)}> 📝`) && !teamMsg.includes('moving abroad'), 'team chat shows a note');
    check(!JSON.stringify(R.overviewMessages(x2)).includes('moving abroad'), 'posted overview shows a note text');
    // closed: no answer = "No response", counted apart from leaving
    x2.deadline = Date.now() - 1000;
    await Send.tick(client, { alive: () => true });
    check(x2.status === 'closed', 'check-in did not close');
    const after = JSON.stringify(R.teamMessage(x2, x2.teams.B));
    const n = CS.countTeam(x2.teams.B);
    check(/No response/.test(after) && n.leave === 1 && n.none === 1, 'missing answers counted as leaving');
    check(!Object.values(memberRoles).flat().includes('A'), 'a team role was touched');
    // delete notes (board, closed only)
    await require(S + 'modules/checkin').onButton(I(BOARD, { customId: `ci:notesdelyes:${x2.id}` }));
    check(!x2.teams.B.players[P(303)].note && x2.teams.B.players[P(303)].answer === 'leave', 'notes not deleted or answers lost');
    report.push('Team Check-In: reminders interrupted half-way finish after a restart without repeats ✓ · notes never in team chat or the posted overview ✓ · after the deadline "No response" stays apart from "Leaving" ✓ · roles untouched ✓ · delete notes keeps answers ✓');
  });

  await step('Inhouse and Studiepoeng untouched by all of the above', async () => {
    const ih = JSON.stringify(store.guild('G').inhouse);
    check(!/tryout|recruit|checkin/i.test(ih), 'recruitment or check-in data inside inhouse data');
    report.push('inhouse data untouched ✓ (full inhouse + Studiepoeng regression suite: tests/simulate.js)');
  });

  out('\n' + report.map((r) => '✓ ' + r).join('\n'));
  out(errors.length ? `\nERRORS (${errors.length}):\n  ${errors.join('\n  ')}` : '\nERRORS: none');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exitCode = errors.length ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 50).unref();
})();
