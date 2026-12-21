// ═══ 2.1 stability regressions: concurrency, partial failures, failed saves and restarts, against a fake Discord ═══
// Run with:  node tests/stability-sim.js     (temporary data folder — never touches data/)
//
// Checks STATE and SIDE EFFECTS, not just that something answered:
//   • recruitment at scale (160 applicants, two managers): stale / reused bulk confirmations, an updated preview when
//     something changed, two managers inviting overlapping people at once, cancelling or moving a session half-way
//     through the invitation DMs, a failed disk write before invitations, restart recovery of queued DMs, no silently
//     cut lists (dropdowns, previews, status), the new manager tools (shortlist, compare, evaluation, handover,
//     attendance, before-announcing checklist) and their permissions
//   • announcements: double clicks, duplicate scheduling, failed save before posting, ambiguous Discord answers,
//     restart while posting, editing and cancelling scheduled posts
//   • tickets: failed history fetch, long conversations (pagination), missing log channel, failed save, closed DMs,
//     failed channel deletion and restart recovery of the deletion
//   • panels: simultaneous posting, old copies that can't be removed, restart while posting (journal recovery)
//   • membership sync: failed member look-ups, missing role, safety net
const os = require('os');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-stability-'));
process.env.BOT_DATA_DIR = TMP;
delete process.env.RIOT_API_KEY;

const errors = [];
const expectedErrors = []; // console.error lines that a test provoked on purpose
console.error = (...a) => { const t = a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 600); if (/simulated write failure|could not save|\[store\]/.test(t)) expectedErrors.push(t); else errors.push(t); };
console.warn = () => {};
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));
let ntnuiMembers = [];
global.fetch = async (url) => {
  const j = (s, b) => ({ status: s, json: async () => b, text: async () => JSON.stringify(b), headers: { get: () => null } });
  if (String(url).includes('ntnui.test')) return j(200, { results: ntnuiMembers, next: null });
  return j(404, null);
};

const S = path.join(ROOT, 'src') + '/';
const store = require(S + 'store'); store.load();
{ const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id}`); }
const TU = require(S + 'modules/tryouts/ui');
TU.onOverflow = (id, n) => errors.push(`dropdown ${id} got ${n} options and silently cut them to 25`);
const { MessagePayload, PermissionFlagsBits: PF, Collection } = require(path.join(ROOT, 'node_modules/discord.js'));
const tryouts = require(S + 'modules/tryouts');
const St = require(S + 'modules/tryouts/state');
const Sessions = require(S + 'modules/tryouts/sessions');
const Manage = require(S + 'modules/tryouts/manage');
const Insights = require(S + 'modules/tryouts/insights');
const announce = require(S + 'modules/announce');
const tickets = require(S + 'modules/tickets');
const panels = require(S + 'modules/panels');
const membership = require(S + 'modules/membership');
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const passed = [];
const step = async (name, fn) => { const before = errors.length; try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 5).join(' | ')); } if (errors.length === before) passed.push(name); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── rendering + Discord limits ──
const render = (p) => { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); return mp.body; };
const limits = (where, b) => {
  const ids = new Set();
  const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk);
    if (x.custom_id && x.type !== undefined && x.type !== 4) { if (ids.has(x.custom_id)) errors.push(`${where}: two components share ${x.custom_id}`); ids.add(x.custom_id); }
    if (x.type === 3 && ((x.options ?? []).length > 25 || !(x.options ?? []).length)) errors.push(`${where}: select ${x.custom_id} has ${(x.options ?? []).length} options`);
    for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v); };
  walk(b.components);
  for (const e of b.embeds ?? []) {
    if ((e.description ?? '').length > 4096) errors.push(`${where}: description too long`);
    for (const f of e.fields ?? []) if (f.value.length > 1024 || !f.value.length) errors.push(`${where}: field "${f.name}" ${f.value.length} chars`);
  }
  if (!(b.flags & 32768) && (b.components ?? []).length > 5) errors.push(`${where}: ${(b.components ?? []).length} rows`);
};

// ── fake Discord ──
let n = 0;
const chans = {};
let dmDelay = 0; const dmLog = {}; const closedDms = new Set();
const mkMsg = (ch, b, extra = {}) => ({ id: `m${++n}`, channelId: ch.id, createdTimestamp: Date.now(), author: { id: 'BOT', tag: 'bot#0' }, content: b?.content ?? '', embeds: b?.embeds ?? [], components: b?.components ?? [], attachments: new Collection(), pin: async () => {}, edit: async () => {}, ...extra });
const mkCh = (id, o = {}) => {
  const ch = { id, name: o.name ?? id, guildId: 'G', sent: [], msgs: new Map(), deleted: false, failSend: null, failDelete: null, failEdit: null, failFetch: null, toString: () => `<#${id}>`,
    send: async (p) => { if (ch.failSend) { const f = ch.failSend; const e = f(p); if (e) throw e; } const b = render(p); limits(`send→${ch.name}`, b); const m = mkMsg(ch, b); if (p?.files?.length) m.attachments.set('a', { url: 'https://cdn/x.txt' }); ch.sent.push(b); ch.msgs.set(m.id, m); return m; },
    messages: {
      edit: async (mid, p) => { if (ch.failEdit) throw ch.failEdit; if (!ch.msgs.has(mid)) { const e = new Error('Unknown Message'); e.code = 10008; throw e; } const b = render(p); limits(`edit→${ch.name}`, b); Object.assign(ch.msgs.get(mid), { components: b.components }); return ch.msgs.get(mid); },
      delete: async (mid) => { if (ch.failDelete) throw ch.failDelete; if (!ch.msgs.has(mid)) { const e = new Error('Unknown Message'); e.code = 10008; throw e; } ch.msgs.delete(mid); },
      fetch: async (q) => {
        if (typeof q === 'string') { if (!ch.msgs.has(q)) { const e = new Error('Unknown Message'); e.code = 10008; throw e; } return ch.msgs.get(q); }
        if (ch.failFetch && ch.failFetch(q)) throw new Error('Service Unavailable');
        const all = [...ch.msgs.values()].sort((a, b) => b.createdTimestamp - a.createdTimestamp || Number(b.id.slice(1)) - Number(a.id.slice(1)));
        const from = q?.before ? all.findIndex((m) => m.id === q.before) + 1 : 0;
        return new Collection(all.slice(from, from + (q?.limit ?? 50)).map((m) => [m.id, m]));
      },
    },
    permissionOverwrites: { edit: async () => {} }, setName: async () => {},
    delete: async () => { if (ch.failDelete) throw ch.failDelete; ch.deleted = true; delete chans[id]; } };
  ch.client = null;
  return ch;
};
for (const id of ['PANEL', 'PANEL2', 'STAFF', 'ANN', 'LOG', 'TICKET', 'CHAN']) chans[id] = mkCh(id, { name: id });
const roles = new Map([['MEMBERROLE', { id: 'MEMBERROLE', name: 'Member', toString: () => '<@&MEMBERROLE>' }]]);
const memberRoles = {}; const lookupFails = new Set(); const gone = new Set();
const guild = { id: 'G', name: 'NTNUI E-Sport', roles: { everyone: { id: 'G' }, cache: { get: (id) => roles.get(id), find: (f) => [...roles.values()].find(f) } },
  members: { fetch: async (u) => {
    if (gone.has(u)) { const e = new Error('Unknown Member'); e.code = 10007; throw e; }
    if (lookupFails.has(u)) throw new Error('Service Unavailable');
    return { id: u, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])), add: async (r) => { (memberRoles[u] ??= []).push(r.id); }, remove: async (r) => { memberRoles[u] = (memberRoles[u] ?? []).filter((x) => x !== r.id); } } };
  } } };
const client = { user: { id: 'BOT' }, guilds: { fetch: async () => guild },
  channels: { fetch: async (id) => { if (!chans[id]) { const e = new Error('Unknown Channel'); e.code = 10003; throw e; } return chans[id]; } },
  users: { fetch: async (id) => ({ id, username: id, tag: `${id}#0`, send: async (p) => { if (dmDelay) await wait(dmDelay); if (closedDms.has(id)) throw new Error('Cannot send messages to this user'); render(p); (dmLog[id] ??= []).push(p); return { id: `dm${++n}` }; } }) } };
for (const ch of Object.values(chans)) ch.client = client;

const last = {};
const MGR_A = 'MGRA00000000000001'; const MGR_B = 'MGRB00000000000002'; const BOARD = 'BOARD0000000000003'; const MEMBER = 'MEMB00000000000004';
memberRoles[MGR_A] = ['MGRROLE']; memberRoles[MGR_B] = ['MGRROLE'];
const I = (u, x = {}) => {
  const i = { guildId: 'G', guild, client, user: { id: u, username: u, tag: `${u}#0`, toString: () => `<@${u}>` }, inGuild: () => true,
    member: { roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: (p) => u === BOARD && (BigInt(p) === PF.ManageGuild || BigInt(p) === PF.Administrator) } },
    memberPermissions: { has: () => u === BOARD }, channel: chans.CHAN, channelId: 'CHAN', message: { flags: { has: (f) => f === 64 } }, deferred: false, replied: false,
    isButton: () => true, isAnySelectMenu: () => Boolean(x.values), isModalSubmit: () => false, isChatInputCommand: () => false, isFromMessage: () => true,
    reply: async function (p) { const b = render(p); limits(`reply ${x.customId ?? ''}`, b); this.replied = true; last[u] = b; return {}; },
    editReply: async function (p) { const b = render(p); limits(`editReply ${x.customId ?? ''}`, b); last[u] = b; },
    update: async function (p) { const b = render(p); limits(`update ${x.customId ?? ''}`, b); this.replied = true; last[u] = b; },
    followUp: async function (p) { const b = render(p); last[u] = b; return { id: 'f' }; },
    deferUpdate: async function () { this.deferred = true; }, deferReply: async function () { this.deferred = true; },
    showModal: async (m) => { last[`${u}:modal`] = m.toJSON(); }, ...x };
  return i;
};
const txt = (u) => JSON.stringify(last[u] ?? {}).replace(/\\n/g, ' ');
const press = async (u, customId, x = {}) => { last[u] = null; await tryouts.onButton(I(u, { customId, ...x })); return txt(u); };
const submit = async (u, customId, map) => { last[u] = null; await tryouts.onModal(I(u, { customId, isModalSubmit: () => true, fields: { getTextInputValue: (k) => map[k] ?? '', getStringSelectValues: () => [] } })); return txt(u); };
const ids = (u) => (JSON.stringify(last[u] ?? {}).match(/"custom_id":"([^"]+)"/g) ?? []).map((s) => s.slice(13, -1));
const idLike = (u, re) => ids(u).find((x) => re.test(x));

(async () => {
  const g = store.guild('G');
  g.recruitment = { settings: { managerRoleId: 'MGRROLE', staffChannelId: 'STAFF', announceChannelId: 'ANN', reminders: [] }, campaigns: {}, counter: 0 };
  const uidOf = (k) => `3000000000000${String(k).padStart(5, '0')}`;
  let c; let s1; let s2;

  // ═══ 1 · Recruitment at scale ═══
  await step('setup: a real (non-test) round with 160 applicants and two sessions', async () => {
    c = St.newCampaign('G', { name: 'Spring 2027', game: 'lol', by: MGR_A, deadline: Date.now() + 7 * 86_400_000 });
    c.status = 'open';
    require(S + 'modules/tryouts/testmode').addFakes(c, 160);
    let k = 0;
    for (const [old, a] of Object.entries(c.apps)) { const uid = uidOf(++k); delete c.apps[old]; c.apps[uid] = { ...a, uid, fake: false, status: 'submitted', name: `Player ${String(k).padStart(3, '0')}` }; }
    s1 = Sessions.newSession(c, { start: Date.now() + 3 * 86_400_000, end: Date.now() + 3 * 86_400_000 + 3 * 3_600_000, plan: [], by: MGR_A });
    s2 = Sessions.newSession(c, { start: Date.now() + 4 * 86_400_000, end: Date.now() + 4 * 86_400_000 + 3 * 3_600_000, plan: [], by: MGR_A });
    store.flush();
    check(Object.keys(c.apps).length === 160, 'not 160 applicants');
  });

  await step('permissions: a member and the wrong role cannot use any manager tool', async () => {
    for (const id of [`to:abulk:${c.id}`, `to:cmp:${c.id}`, `to:ho:${c.id}`, `to:rep:${c.id}`, `to:cl:${c.id}`, `to:slt:${c.id}:${uidOf(1)}`, `to:abulkgo:${c.id}:x`]) {
      const t = await press(MEMBER, id);
      check(/Only Tryout Managers|Hold up/.test(t), `a member could open ${id}: ${t.slice(0, 120)}`);
    }
    check(!c.apps[uidOf(1)].shortlist, 'a member shortlisted someone');
  });

  await step('long lists: 160 applicants never silently cut (dropdowns page, previews say "… and N more")', async () => {
    await press(MGR_A, `to:apps:${c.id}`);
    await press(MGR_A, `to:abulk:${c.id}`);
    await press(MGR_A, `to:abulkprep:${c.id}:review`);
    check(/and \*\*\d+ more\*\*/.test(txt(MGR_A)), 'the bulk preview of 160 names does not say how many more there are');
    check(/Mark 160 Reviewed/.test(txt(MGR_A)), 'the bulk preview does not count all 160');
    await press(MGR_A, `to:abulk:${c.id}`);
  });

  await step('bulk: an OLD confirmation button can never run a NEWER preview; each button works once', async () => {
    await press(MGR_A, `to:abulkprep:${c.id}:review`);
    const first = idLike(MGR_A, /^to:abulkgo:/);
    await press(MGR_A, `to:abulkprep:${c.id}:review`); // a newer preview (e.g. in another window)
    const second = idLike(MGR_A, /^to:abulkgo:/);
    check(first && second && first !== second, 'two previews got the same confirmation id');
    const t = await press(MGR_A, first);
    check(/no longer valid/.test(t), `an old confirmation was accepted: ${t.slice(0, 160)}`);
    check(Object.values(c.apps).every((a) => a.status === 'submitted'), 'the old confirmation changed something');
    const t2 = await press(MGR_A, second);
    check(/160 marked as reviewed/.test(t2), `the current confirmation did not work: ${t2.slice(0, 160)}`);
    const t3 = await press(MGR_A, second);
    check(/no longer valid/.test(t3), 'a confirmation button worked twice');
    const t4 = await press(MGR_B, second);
    check(/no longer valid/.test(t4), 'another manager could use someone else\'s confirmation');
    check(store.status().lastSaveError === null, 'save error after bulk review');
  });

  await step('bulk: something changed since the preview → nothing happens, an updated preview is shown', async () => {
    await press(MGR_A, `to:abulk:${c.id}`);
    await press(MGR_A, `to:abulkinv:${c.id}`, { values: [s1.id] });
    const go = idLike(MGR_A, /^to:abulkgo:/);
    check(/Send 160 Invitations/.test(txt(MGR_A)), `invite preview count wrong: ${txt(MGR_A).slice(0, 200)}`);
    // meanwhile: manager B invites one of them to session 2, and one applicant withdraws
    await Sessions.sendInvites(client, 'G', c, s2, [uidOf(5)], MGR_B);
    c.apps[uidOf(6)].status = 'withdrawn';
    const before = Object.keys(s1.invites).length;
    const t = await press(MGR_A, go);
    check(/Something changed since that preview/.test(t), `a changed preview ran anyway: ${t.slice(0, 200)}`);
    check(Object.keys(s1.invites).length === before, 'invitations were sent from an out-of-date preview');
    check(/Send 159 Invitations/.test(t), `updated preview count wrong (expected 159): ${t.slice(0, 300)}`);
    check(/will be replaced/.test(t), 'the updated preview does not warn that one invitation will be replaced');
    const go2 = idLike(MGR_A, /^to:abulkgo:/);
    check(go2 && go2 !== go, 'the updated preview reused the old action id');
    const t2 = await press(MGR_A, go2);
    check(Object.keys(s1.invites).length === 159, `expected 159 invited to session 1, got ${Object.keys(s1.invites).length}`);
    check(/159 delivered by DM/.test(t2) && /1 earlier invitation replaced/.test(t2), `result counts wrong: ${t2.slice(0, 300)}`);
    check(s2.invites[uidOf(5)].status === 'replaced', 'the session 2 invitation was not marked replaced');
    check(!s1.invites[uidOf(6)], 'a withdrawn applicant was invited');
    check((dmLog[uidOf(7)] ?? []).length === 1, 'someone did not get exactly one invitation DM');
    check(Object.values(s1.invites).every((v) => v.dm === 'sent'), 'not every delivered invitation is marked sent');
  });

  await step('two managers invite overlapping people at the same moment: nobody is invited twice', async () => {
    const s3 = Sessions.newSession(c, { start: Date.now() + 5 * 86_400_000, end: Date.now() + 5 * 86_400_000 + 3_600_000, plan: [], by: MGR_A });
    const A = Array.from({ length: 40 }, (_, k) => uidOf(10 + k));
    const B = Array.from({ length: 40 }, (_, k) => uidOf(30 + k)); // 20 overlap
    for (const u of [...A, ...B]) dmLog[u] = [];
    dmDelay = 2;
    const [ra, rb] = await Promise.all([Sessions.sendInvites(client, 'G', c, s3, A, MGR_A), Sessions.sendInvites(client, 'G', c, s3, B, MGR_B)]);
    dmDelay = 0;
    check(ra.delivered + rb.delivered === 60, `expected 60 deliveries in total, got ${ra.delivered + rb.delivered}`);
    check(ra.already + rb.already === 20, `expected 20 "already invited", got ${ra.already + rb.already}`);
    check([...new Set([...A, ...B])].every((u) => dmLog[u].length === 1), 'someone got two invitation DMs');
    c._s3 = s3.id;
  });

  await step('cancelling the session half-way through the DMs stops the rest (no DM, no "cancelled" DM for the unsent)', async () => {
    const s4 = Sessions.newSession(c, { start: Date.now() + 6 * 86_400_000, end: Date.now() + 6 * 86_400_000 + 3_600_000, plan: [], by: MGR_A });
    const who = Array.from({ length: 60 }, (_, k) => uidOf(80 + k));
    for (const u of who) dmLog[u] = [];
    dmDelay = 5;
    const run = Sessions.sendInvites(client, 'G', c, s4, who, MGR_A);
    await wait(40);
    const sentSoFar = who.filter((u) => dmLog[u].length).length;
    await press(MGR_B, `to:scancelyes:${c.id}:${s4.id}`);
    const res = await run;
    dmDelay = 0;
    check(s4.status === 'cancelled', 'the session was not cancelled');
    check(res.stopped && /cancelled/.test(res.stopped), `the run did not report that it stopped: ${JSON.stringify(res).slice(0, 200)}`);
    check(res.delivered + res.skipped === 60, `delivered + skipped should be 60, got ${res.delivered} + ${res.skipped}`);
    check(res.delivered < 60 && res.delivered >= sentSoFar, `the run kept sending after the cancellation (${res.delivered})`);
    const unsent = who.filter((u) => !dmLog[u].some((p) => JSON.stringify(p).includes('Invited')));
    check(unsent.every((u) => dmLog[u].length === 0), 'someone who never got the invitation got a "cancelled" DM');
    check(Object.values(s4.invites).every((v) => v.status === 'cancelled'), 'an invitation of the cancelled session is still open');
    check(/stopped part-way/i.test(Sessions.inviteResultText(res, s4)), 'the result text does not say it stopped');
  });

  await step('moving the session half-way through the DMs stops the rest (they get the new time instead)', async () => {
    const s5 = Sessions.newSession(c, { start: Date.now() + 8 * 86_400_000, end: Date.now() + 8 * 86_400_000 + 3_600_000, plan: [], by: MGR_A });
    const who = Array.from({ length: 30 }, (_, k) => uidOf(141 + (k % 19)));
    dmDelay = 5;
    const run = Sessions.sendInvites(client, 'G', c, s5, [...new Set(who)], MGR_A);
    await wait(20);
    s5.ver = (s5.ver ?? 0) + 1; // what Edit Details does when the time changes
    const res = await run;
    dmDelay = 0;
    check(res.stopped && /moved/.test(res.stopped), `moving the session did not stop the run: ${JSON.stringify(res).slice(0, 200)}`);
  });

  await step('a failed disk write before invitations: nothing is recorded and nobody gets a DM', async () => {
    const s6 = Sessions.newSession(c, { start: Date.now() + 9 * 86_400_000, end: Date.now() + 9 * 86_400_000 + 3_600_000, plan: [], by: MGR_A });
    const who = [uidOf(150), uidOf(151)];
    for (const u of who) dmLog[u] = [];
    const wasStatus = s2.invites[uidOf(5)]?.status;
    store._failWrites(1);
    const res = await Sessions.sendInvites(client, 'G', c, s6, [...who, uidOf(5)], MGR_A);
    check(res.error && /Nothing was sent/.test(res.error), `no error for a failed save: ${JSON.stringify(res).slice(0, 160)}`);
    check(!Object.keys(s6.invites).length, 'invitations stayed in memory after a failed save');
    check(who.every((u) => !dmLog[u].length), 'a DM went out although the save failed');
    check(s2.invites[uidOf(5)]?.status === wasStatus, 'an earlier invitation stayed "replaced" after the rollback');
    store.flush();
  });

  await step('restart recovery: invitations whose DM never went out are reported, never sent twice', async () => {
    const s7 = Sessions.newSession(c, { start: Date.now() + 10 * 86_400_000, end: Date.now() + 10 * 86_400_000 + 3_600_000, plan: [], by: MGR_A });
    s7.invites[uidOf(152)] = { status: 'pending', dm: 'queued', sentAt: Date.now(), reminded: {} };
    s7.invites[uidOf(153)] = { status: 'pending', dm: 'sending', sentAt: Date.now(), reminded: {} };
    dmLog[uidOf(152)] = []; dmLog[uidOf(153)] = [];
    await Sessions.tick(client);
    check(s7.invites[uidOf(152)].dm === 'failed' && s7.invites[uidOf(153)].dm === 'unknown', `queued DMs not recovered: ${s7.invites[uidOf(152)].dm}/${s7.invites[uidOf(153)].dm}`);
    check(!dmLog[uidOf(152)].length && !dmLog[uidOf(153)].length, 'a queued DM was sent again after a restart');
  });

  await step('invitation status, another-time requests and session menus show everyone (counts + paging)', async () => {
    let k = 0;
    for (const v of Object.values(s1.invites)) if (++k <= 30) { v.status = 'reschedule'; v.note = 'exam'; }
    await press(MGR_A, `to:sinvs:${c.id}:${s1.id}`);
    check(/159 invited/.test(txt(MGR_A)) && /more\*\* not shown here/.test(txt(MGR_A)), `invitation status hides people without saying so: ${txt(MGR_A).slice(0, 300)}`);
    await press(MGR_A, `to:rs:${c.id}`);
    check(/30 waiting for another time/.test(txt(MGR_A)), 'another-time screen does not count everyone');
    for (let x = 0; x < 30; x++) Sessions.newSession(c, { start: Date.now() + (12 + x) * 86_400_000, end: Date.now() + (12 + x) * 86_400_000 + 3_600_000, plan: [], by: MGR_A });
    await press(MGR_A, `to:sess:${c.id}`);
    check(/page 1\/2/.test(txt(MGR_A)), 'the session menu with 40 sessions has no pages');
    await press(MGR_A, `to:ainv:${c.id}:${uidOf(160)}`);
    await press(MGR_A, `to:abulk:${c.id}`);
  });

  await step('manager tools: shortlist, evaluation (optional, free text), compare, handover, attendance, checklist', async () => {
    const u = uidOf(20);
    await press(MGR_A, `to:slt:${c.id}:${u}`);
    check(c.apps[u].shortlist?.by === MGR_A, 'shortlist not saved');
    await press(MGR_A, `to:evl:${c.id}:${u}`);
    check(last[`${MGR_A}:modal`]?.components?.length === 5, 'the evaluation form does not have the 5 criteria fields');
    await submit(MGR_A, `to:m:evl:${c.id}:${u}`, { mech: 'clean mechanics', comm: 'calls objectives' });
    const ev = (c.apps[u].notes ?? []).find((x) => x.kind === 'eval');
    check(ev && ev.fields.mech === 'clean mechanics' && !('know' in ev.fields), 'evaluation not saved as written');
    check(!/score|\/10|points/i.test(JSON.stringify(ev)), 'an evaluation contains a number score');
    const notesBefore = c.apps[u].notes.length;
    await submit(MGR_A, `to:m:evl:${c.id}:${u}`, {});
    check(c.apps[u].notes.length === notesBefore, 'an empty evaluation was saved');
    await press(MGR_A, `to:cmp:${c.id}`);
    await press(MGR_A, `to:cmprole:${c.id}`, { values: ['jungle'] });
    await press(MGR_A, `to:cmppick:${c.id}`, { values: [uidOf(20), uidOf(21), uidOf(22)] });
    check(/Player 022/.test(txt(MGR_A)) && /Trial games/.test(txt(MGR_A)), 'compare shows no columns');
    await press(MGR_A, `to:honew:${c.id}`);
    await submit(MGR_A, `to:m:ho:${c.id}`, { text: 'Invited the Tuesday group; waiting on 3 answers.' });
    check(c.handover?.length === 1 && c.handover[0].by === MGR_A, 'handover note not saved');
    await press(MGR_B, `to:dash:${c.id}`);
    check(/Latest handover note/.test(txt(MGR_B)), 'the other manager does not see the handover note on the dashboard');
    await press(MGR_A, `to:rep:${c.id}`);
    check(/Attendance/.test(txt(MGR_A)), 'attendance report did not open');
    await press(MGR_A, `to:cl:${c.id}`);
    check(/Before Announcing/.test(txt(MGR_A)) && /not ended yet/.test(txt(MGR_A)), 'checklist does not list open sessions');
    await press(MGR_A, `to:af:${c.id}:st:short`);
    await press(MGR_A, `to:tools:${c.id}`);
    check(Object.values(c.apps).every((a) => !a.autoRejected && !a.score), 'something scored or rejected applicants automatically');
  });

  await step('conflict warnings: overlapping sessions in another game\'s round', async () => {
    const v = St.newCampaign('G', { name: 'VAL Spring', game: 'val', by: MGR_A });
    v.status = 'open';
    const u = uidOf(99);
    v.apps[u] = { ...c.apps[u], game: 'val', primary: 'duelist', secondary: null, status: 'reviewed' };
    const mine = Sessions.newSession(c, { start: Date.now() + 40 * 86_400_000, end: Date.now() + 40 * 86_400_000 + 3 * 3_600_000, plan: [], by: MGR_A });
    for (const x of Object.values(c.sessions)) if (x.invites?.[u] && ['pending', 'confirmed'].includes(x.invites[u].status)) x.invites[u].status = 'replaced';
    mine.invites[u] = { status: 'pending', dm: 'sent', sentAt: Date.now(), reminded: {} };
    const vs = Sessions.newSession(v, { start: mine.start + 3_600_000, end: mine.end + 3_600_000, plan: [], by: MGR_A });
    vs.invites[u] = { status: 'confirmed', dm: 'sent', sentAt: Date.now(), reminded: {} };
    const list = Insights.conflictsOf('G', c, u, mine);
    check(list.length === 1 && list[0].c.id === v.id, 'an overlapping session in another game was not found');
    await press(MGR_A, `to:a:${c.id}:${u}`);
    check(/Clash/.test(txt(MGR_A)), 'the applicant screen does not warn about the clash');
  });

  // ═══ 2 · Announcements ═══
  const A = require(S + 'modules/announce');
  const draftFor = (u, at = null) => { const d = { token: `t${++n}`, born: Date.now(), by: u, gid: 'G', at, title: `News ${n}`, body: 'Hello', image: null, channelId: 'ANN', roleId: null }; A._.drafts.set(d.token, d); return d; };
  const annPress = async (u, customId, x = {}) => { last[u] = null; await A.onButton(I(u, { customId, ...x })); return txt(u); };

  await step('announcements: a double click on Post Now posts once', async () => {
    const d = draftFor(BOARD);
    const before = chans.ANN.sent.length;
    chans.ANN.failSend = () => null;
    const slowSend = chans.ANN.send; chans.ANN.send = async (p) => { await wait(20); return slowSend(p); };
    await Promise.all([annPress(BOARD, `an:send:${d.token}`), annPress(BOARD, `an:send:${d.token}`)]);
    chans.ANN.send = slowSend;
    check(chans.ANN.sent.length === before + 1, `Post Now posted ${chans.ANN.sent.length - before} times`);
  });

  await step('announcements: two Schedule clicks at once create one scheduled post', async () => {
    const d = draftFor(BOARD, Date.now() + 3_600_000);
    const fetchCh = client.channels.fetch; client.channels.fetch = async (id) => { await wait(15); return fetchCh(id); };
    await Promise.all([annPress(BOARD, `an:sched:${d.token}`), annPress(BOARD, `an:sched:${d.token}`)]);
    client.channels.fetch = fetchCh;
    const n2 = g.board.scheduledPosts.filter((x) => x.title === d.title).length;
    check(n2 === 1, `${n2} scheduled copies`);
  });

  await step('announcements: a failed save before posting means nothing is posted (it waits)', async () => {
    const x = g.board.scheduledPosts.find((y) => y.status === 'scheduled');
    x.at = Date.now() - 1000;
    const before = chans.ANN.sent.length;
    store._failWrites(1);
    await A.tick(client);
    check(chans.ANN.sent.length === before, 'posted although the "sending" mark could not be saved');
    check(x.status === 'scheduled', `status after a failed save: ${x.status}`);
    store.flush();
    await A.tick(client);
    check(chans.ANN.sent.length === before + 1 && x.status === 'sent', 'not posted once saving worked again');
  });

  await step('announcements: an ambiguous Discord answer is checked in the channel, never re-sent blindly', async () => {
    g.board.scheduledPosts.push({ id: 'amb1', status: 'scheduled', at: Date.now() - 1000, channelId: 'ANN', title: 'Ambiguous One', body: 'x', by: BOARD });
    const real = chans.ANN.send;
    chans.ANN.send = async (p) => { await real(p); const e = new Error('Request timed out'); e.name = 'AbortError'; throw e; }; // it DID go out
    await A.tick(client);
    const x = g.board.scheduledPosts.find((y) => y.id === 'amb1');
    check(x.status === 'sent', `posted-but-timed-out was not recognised as sent: ${x.status}`);
    g.board.scheduledPosts.push({ id: 'amb2', status: 'scheduled', at: Date.now() - 1000, channelId: 'ANN', title: 'Ambiguous Two', body: 'x', by: BOARD });
    chans.ANN.send = async () => { const e = new Error('Service Unavailable'); e.status = 503; throw e; }; // it did NOT go out
    await A.tick(client);
    const y = g.board.scheduledPosts.find((z) => z.id === 'amb2');
    check(y.status === 'unknown', `an unclear failure became ${y.status}`);
    const sends = chans.ANN.sent.length;
    chans.ANN.send = real;
    await A.tick(client);
    check(chans.ANN.sent.length === sends, 'an unclear post was sent again automatically');
  });

  await step('announcements: restart while posting → checked in the channel, not posted twice', async () => {
    g.board.scheduledPosts.push({ id: 'rs1', status: 'sending', sendingAt: Date.now() - 5000, at: Date.now() - 5000, channelId: 'ANN', title: 'Half Sent', body: 'x', by: BOARD });
    const before = chans.ANN.sent.length;
    await A.tick(client);
    check(g.board.scheduledPosts.find((y) => y.id === 'rs1').status === 'unknown' && chans.ANN.sent.length === before, 'restart while posting led to a second post');
  });

  await step('announcements: edit a scheduled post (replaces it), cancel one, refuse to edit one that went out', async () => {
    g.board.scheduledPosts.push({ id: 'ed1', status: 'scheduled', at: Date.now() + 7_200_000, channelId: 'ANN', title: 'Edit Me', body: 'old', by: BOARD });
    await annPress(BOARD, 'an:iedit:ed1');
    const tok = Object.entries(Object.fromEntries(A._.drafts)).find(([, d]) => d.replaces === 'ed1')?.[0];
    check(tok, 'Edit did not open a draft for the scheduled post');
    A._.drafts.get(tok).body = 'new';
    await annPress(BOARD, `an:sched:${tok}`);
    const copies = g.board.scheduledPosts.filter((x) => x.title === 'Edit Me' && x.status === 'scheduled');
    check(copies.length === 1 && copies[0].body === 'new', `editing left ${copies.length} copies`);
    await annPress(BOARD, `an:icancel:${copies[0].id}`);
    check(!g.board.scheduledPosts.some((x) => x.title === 'Edit Me'), 'cancel did not remove it');
    g.board.scheduledPosts.push({ id: 'ed2', status: 'scheduled', at: Date.now() + 7_200_000, channelId: 'ANN', title: 'Too Late', body: 'old', by: BOARD });
    await annPress(BOARD, 'an:iedit:ed2');
    const tok2 = [...A._.drafts.entries()].find(([, d]) => d.replaces === 'ed2')?.[0];
    g.board.scheduledPosts.find((x) => x.id === 'ed2').status = 'sent'; // it went out while the form was open
    const before = chans.ANN.sent.length;
    const t = await annPress(BOARD, `an:send:${tok2}`);
    check(chans.ANN.sent.length === before && /NOT posted/.test(t), 'an edit of an already-sent post was posted as a duplicate');
    const t2 = await annPress(MEMBER, 'an:list');
    check(!/Scheduled Announcements/.test(t2), 'a member opened the scheduled list');
  });

  // ═══ 3 · Tickets ═══
  const T = tickets;
  const ticketCh = () => { const ch = mkCh(`TK${++n}`, { name: `ticket-${n}` }); ch.client = client; chans[ch.id] = ch; return ch; };
  const fill = (ch, k) => { for (let x = 0; x < k; x++) { const m = mkMsg(ch, { content: `msg ${x}` }, { createdTimestamp: Date.now() - (k - x) * 1000, author: { id: 'U', tag: 'u#0' } }); ch.msgs.set(m.id, m); } };
  const openTicket = (ch) => { g.tickets.open[ch.id] = { number: ++n, ownerId: MEMBER, typeId: 'general', openedAt: Date.now() - 3_600_000, answers: [{ q: 'What?', a: 'Help' }] }; };
  const closeI = (ch) => I(BOARD, { channel: ch, channelId: ch.id, guild: { ...guild, name: 'NTNUI' } });

  await step('tickets: transcripts page through long conversations', async () => {
    const ch = ticketCh(); fill(ch, 250);
    const tr = await T.buildTranscript(ch, { pause: 1 });
    check(tr.complete && tr.count === 250, `transcript of 250 messages: complete=${tr.complete} count=${tr.count}`);
  });

  await step('tickets: a failed history fetch is never mistaken for the start; nothing is deleted', async () => {
    g.tickets.logChannelId = 'LOG';
    const ch = ticketCh(); fill(ch, 150); openTicket(ch);
    ch.failFetch = (q) => Boolean(q?.before); // the second page always fails
    const tr = await T.buildTranscript(ch, { pause: 1 });
    check(!tr.complete && tr.count === 100, `incomplete transcript not detected (${tr.complete}, ${tr.count})`);
    const logBefore = chans.LOG.sent.length;
    const real = T.buildTranscript;
    await T.onButton(Object.assign(closeI(ch), { customId: 'ticket:confirmclose' }));
    await wait(10);
    check(!ch.deleted && g.tickets.open[ch.id], 'a ticket with an incomplete transcript was closed or deleted');
    check(chans.LOG.sent.length === logBefore, 'an incomplete transcript was logged as if complete');
    check(/Ticket Not Closed/.test(JSON.stringify(ch.sent.at(-1))), 'staff were not told why the ticket stayed open');
    void real;
  });

  await step('tickets: no log channel → kept; archive keeps the channel and closes the ticket', async () => {
    const keep = g.tickets.logChannelId; g.tickets.logChannelId = null;
    const ch = ticketCh(); fill(ch, 5); openTicket(ch);
    await T.onButton(Object.assign(closeI(ch), { customId: 'ticket:confirmclose' }));
    check(!ch.deleted && g.tickets.open[ch.id], 'a ticket was deleted without anywhere to save the transcript');
    await T.onButton(Object.assign(closeI(ch), { customId: 'ticket:archive' }));
    check(!g.tickets.open[ch.id] && g.tickets.archived?.[ch.id] && !ch.deleted, 'archive did not close the ticket while keeping the channel');
    g.tickets.logChannelId = keep;
  });

  await step('tickets: a failed save at close keeps the channel and the ticket open', async () => {
    const ch = ticketCh(); fill(ch, 5); openTicket(ch);
    store._failWrites(1);
    await T.onButton(Object.assign(closeI(ch), { customId: 'ticket:confirmclose' }));
    await wait(10);
    check(!ch.deleted && g.tickets.open[ch.id], 'a ticket was deleted although closing it could not be saved');
    store.flush();
  });

  await step('tickets: a good close saves the transcript, notes closed DMs, deletes after; failed deletion is retried after a restart', async () => {
    const ch = ticketCh(); fill(ch, 12); openTicket(ch);
    closedDms.add(MEMBER);
    ch.failDelete = Object.assign(new Error('Missing Permissions'), { code: 50013 });
    const logBefore = chans.LOG.sent.length;
    await T.onButton(Object.assign(closeI(ch), { customId: 'ticket:confirmclose' }));
    check(chans.LOG.sent.length === logBefore + 1, 'the transcript was not saved in the log channel');
    check(!g.tickets.open[ch.id] && g.tickets.closing?.[ch.id], 'the closed state was not saved before the deletion');
    await T.finishDelete(client, 'G', ch.id);
    check(!ch.deleted && g.tickets.closing[ch.id]?.tries === 1 && /Manage Channels/.test(g.tickets.closing[ch.id].problem), 'a failed deletion was not kept for a retry');
    ch.failDelete = null;
    g.tickets.closing[ch.id].at = Date.now() - 1; // as after a restart: the tick picks it up
    await T.tick(client);
    check(ch.deleted && !g.tickets.closing[ch.id], 'the deletion was not retried by the tick');
    closedDms.delete(MEMBER);
  });

  // ═══ 4 · Panels ═══
  await step('panels: two posts at once never leave two panels; the id is remembered inside the lock', async () => {
    g.panels = {};
    await Promise.all([panels.post(client, 'G', 'tryouts', chans.PANEL), panels.post(client, 'G', 'tryouts', chans.PANEL)]);
    const mine = [...chans.PANEL.msgs.values()];
    check(mine.length === 1, `${mine.length} panels after two simultaneous posts`);
    check(g.panels.tryouts?.messageId === mine[0]?.id, 'the remembered panel is not the one in the channel');
    check(!Object.keys(g.panelJournal ?? {}).length, 'the journal was not cleared after a successful post');
  });

  await step('panels: an old copy that can\'t be removed is tracked and removed later', async () => {
    chans.PANEL.failDelete = Object.assign(new Error('Missing Permissions'), { code: 50013 });
    const res = await panels.post(client, 'G', 'tryouts', chans.PANEL2);
    check(res.how === 'moved' && res.oldRemoved === false, `move result: ${JSON.stringify({ how: res.how, oldRemoved: res.oldRemoved })}`);
    check((g.staleMessages ?? []).length === 1, 'the copy that could not be removed was not tracked');
    chans.PANEL.failDelete = null;
    const r = await panels.removeStale(client, 'G');
    check(r.removed === 1 && !g.staleMessages.length && !chans.PANEL.msgs.size, 'Remove Old Copies did not remove it');
  });

  await step('panels: restart while posting → the extra copy is removed, never a third panel', async () => {
    // the bot posted a new panel in PANEL2 but died before remembering it: journal + an orphan copy
    const payload = panels.entryMessage('G', 'tryouts');
    g.panelJournal = { 'panel:G:tryouts': { channelId: 'PANEL2', startedAt: Date.now() - 2000, sig: panels.signature(payload), keepId: null } };
    const orphan = await chans.PANEL2.send(payload);
    const keepId = g.panels.tryouts.messageId;
    await panels.recoverJournal(client, 'G');
    check(!chans.PANEL2.msgs.has(orphan.id) && chans.PANEL2.msgs.has(keepId), 'journal recovery did not remove the orphan copy (or removed the real one)');
    check(!Object.keys(g.panelJournal).length, 'journal not cleared after recovery');
    // the remembered one was deleted meanwhile: recovery adopts the orphan instead of posting a new one
    chans.PANEL2.msgs.delete(keepId);
    g.panelJournal = { 'panel:G:tryouts': { channelId: 'PANEL2', startedAt: Date.now() - 2000, sig: panels.signature(payload), keepId: null } };
    const orphan2 = await chans.PANEL2.send(payload);
    await panels.recoverJournal(client, 'G');
    check(g.panels.tryouts.messageId === orphan2.id, 'recovery did not adopt the only remaining copy');
  });

  await step('panels: a failed save before posting posts nothing', async () => {
    chans.PANEL.msgs.clear();
    g.panels.inhouse = null;
    store._failWrites(1);
    const res = await panels.post(client, 'G', 'inhouse', chans.PANEL);
    check(res.failed && res.reason === 'save' && !chans.PANEL.msgs.size, 'posted although the journal could not be saved');
    store.flush();
  });

  // ═══ 5 · Membership sync ═══
  await step('membership: failed look-ups, a missing role and failed role changes are reported separately', async () => {
    process.env.NTNUI_API_KEY = 'K'; process.env.NTNUI_API_URL = 'https://ntnui.test/members/';
    membership._.reset();
    const future = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    ntnuiMembers = Array.from({ length: 10 }, (_, k) => ({ ntnui_no: 5000 + k, phone_number: `+479000000${k}`, first_name: 'A', last_name: 'B', has_valid_group_membership: true, ntnui_contract_expiry_date: future }));
    g.membership = { links: {}, autoRemove: true, lastSync: 0 };
    for (let k = 0; k < 10; k++) g.membership.links[`U${k}`] = { ntnuiNo: String(5000 + k), valid: true, linkedAt: Date.now() };
    g.tickets.memberRoleId = 'MEMBERROLE';
    lookupFails.add('U1'); lookupFails.add('U2');
    const r = await membership._.sync(client, 'G', { force: true });
    check(r.checked === 8 && r.lookupFailed.length === 2 && r.total === 10, `look-up failures counted as checked: ${JSON.stringify({ checked: r.checked, lf: r.lookupFailed.length })}`);
    check(g.membership.lastResult.complete === false && /couldn't be looked up/.test(g.membership.lastError.text), 'an incomplete check was reported as a success');
    lookupFails.clear();
    g.tickets.memberRoleId = 'NOPE';
    const r2 = await membership._.sync(client, 'G', { force: true });
    check(r2.missingRole && g.membership.lastError.kind === 'config' && r2.added === 0, 'a missing role was not reported');
    g.tickets.memberRoleId = 'MEMBERROLE';
    const r3 = await membership._.sync(client, 'G', { force: true });
    check(r3.checked === 10 && g.membership.lastResult.complete && !g.membership.lastError, 'a full check was not reported as complete');
    // safety net: 8 of 10 would lose the role at once → nothing changes
    ntnuiMembers = ntnuiMembers.map((m, k) => (k < 8 ? { ...m, has_valid_group_membership: false } : m));
    membership._.reset();
    let threw = null;
    try { await membership._.sync(client, 'G'); } catch (e) { threw = e; }
    check(threw && /safety|at once/i.test(threw.message) && (memberRoles.U0 ?? []).includes('MEMBERROLE'), 'the mass-removal safety net did not stop the check');
  });

  // ═══ 6 · Restart recovery of the data file ═══
  await step('restart: everything saved survives a reload', async () => {
    store.flush();
    const disk = JSON.parse(fs.readFileSync(path.join(TMP, 'db.json'), 'utf8'));
    const dc = disk.guilds.G.recruitment.campaigns[c.id];
    check(Object.keys(dc.sessions[s1.id].invites).length === 159, 'invitations missing on disk');
    check(dc.handover?.length === 1 && dc.apps[uidOf(20)].shortlist, 'handover / shortlist missing on disk');
    check(disk.guilds.G.tickets.archived && Object.keys(disk.guilds.G.tickets.archived).length === 1, 'archived ticket missing on disk');
  });

  out(`stability: ${passed.length} scenarios passed${passed.length ? `\n  ✓ ${passed.join('\n  ✓ ')}` : ''}`);
  out(`(${expectedErrors.length} save failures were provoked on purpose)`);
  if (errors.length) { out(`ERRORS (${errors.length}):\n- ${errors.slice(0, 40).join('\n- ')}`); process.exitCode = 1; } else out('ERRORS: none');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit();
})();
