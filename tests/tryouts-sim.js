// ═══ Team Recruitment & Tryouts: the whole flow against a fake Discord ═══
// Run with:  node tests/tryouts-sim.js     (temporary data folder — never touches data/)
// Covers: applications (all games), editing, duplicates, inhouse profile reuse, permissions (admin / manager / per-game
// manager / member), sessions, invitations, failed DMs, confirm + another time (DM and My Application), reminders,
// check-in, session channels, the lobby builder (slots, swaps, duplicates, copy, publish, voice moves, completion),
// rotation, isolation from inhouse stats, observations, team formation, direct Community placement, the joint
// announcement, team roles + channels (idempotent, failure + retry), restart recovery, concurrent clicks, test mode.
const os = require('os');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-tryouts-'));
process.env.BOT_DATA_DIR = TMP;
delete process.env.RIOT_API_KEY;

const errors = []; const report = [];
console.error = (...a) => errors.push(a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 600));
console.warn = () => {};
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));
global.fetch = async () => ({ status: 404, json: async () => null, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) });

const S = path.join(ROOT, 'src') + '/';
const store = require(S + 'store'); store.load(); { const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id} (Discord would refuse the message)`); }
const { MessagePayload, PermissionFlagsBits: PF } = require(path.join(ROOT, 'node_modules/discord.js'));
const tryouts = require(S + 'modules/tryouts');
const St = require(S + 'modules/tryouts/state');
const Lobby = require(S + 'modules/tryouts/lobby');
const Teams = require(S + 'modules/tryouts/teams');
const Apply = require(S + 'modules/tryouts/apply');
const panels = require(S + 'modules/panels');
const board = require(S + 'modules/board');
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 5).join(' | ')); } };

// ── Render like Discord and check its limits ──
const MODALS = new Map(); // every form opened (for the crawler)
const SEEN = new Map(); // every button / menu shown during the run (for the crawler at the end)
const collect = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(collect); if (x.custom_id && x.type !== 4 && !x.disabled && !SEEN.has(x.custom_id)) SEEN.set(x.custom_id, x); for (const v of Object.values(x)) if (v && typeof v === 'object') collect(v); };
const render = (p) => { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); collect(mp.body.components); return mp.body; };
const count = (cs) => (cs ?? []).reduce((n, c) => n + 1 + count(c.components) + (c.accessory ? 1 : 0), 0);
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
  if (b.embeds?.length) errors.push(`${where}: too big for the Components V2 layout (${JSON.stringify(b.embeds).length} chars), falls back to an embed`);
  if (b.flags & 32768) { if (count(b.components) > 40) errors.push(`${where}: ${count(b.components)} components`); if (b.embeds?.length || b.content) errors.push(`${where}: V2 message with embeds/content`); }
  for (const e of b.embeds ?? []) {
    if ((e.description ?? '').length > 4096) errors.push(`${where}: description too long`);
    if ((e.title ?? '').length > 256) errors.push(`${where}: title too long`);
    if ((e.fields ?? []).length > 25) errors.push(`${where}: too many fields`);
    for (const f of e.fields ?? []) if (f.value.length > 1024 || !f.value.length) errors.push(`${where}: field "${f.name}" ${f.value.length} chars`);
  }
  const rows = (cs) => (cs ?? []).forEach((r) => { if (r.type === 1 && r.components.length > 5) errors.push(`${where}: >5 in a row`); if (r.type === 1) for (const c of r.components) { if (c.type === 3 && (c.options?.length > 25 || !c.options?.length)) errors.push(`${where}: select with ${c.options?.length} options`); if ((c.custom_id ?? '').length > 100) errors.push(`${where}: custom id too long ${c.custom_id}`); } if (r.type === 17) rows(r.components); });
  rows(b.components);
  if (!(b.flags & 32768) && (b.components ?? []).length > 5) errors.push(`${where}: ${(b.components ?? []).length} rows`);
};
const modalLimits = (m) => {
  const j = m.toJSON();
  if (j.components.length > 5) errors.push(`modal ${j.custom_id}: ${j.components.length} fields`);
  if (j.title.length > 45) errors.push(`modal ${j.custom_id}: title too long`);
  for (const c of j.components) if ((c.label ?? '').length > 45) errors.push(`modal ${j.custom_id}: label too long "${c.label}"`);
  if (!MODALS.has(j.custom_id)) MODALS.set(j.custom_id, j);
  return j;
};

// ── Fake Discord ──
let n = 0;
const chans = {}; const roles = new Map(); const memberRoles = {}; const voiceOf = {}; const dms = {}; const closedDms = new Set();
const created = []; let failCreate = null;
const mkCh = (id, o = {}) => {
  const ch = { id, name: o.name ?? id, type: o.type ?? 0, parentId: o.parent ?? null, overwrites: o.permissionOverwrites ?? [], sent: [], edits: [], deleted: false, toString: () => `<#${id}>`,
    members: new Map(),
    send: async (p) => { const b = render(p); limits(`send→${ch.name}`, b); ch.sent.push(b); return { id: 'm' + (++n), channelId: id, pin: async () => {} }; },
    messages: { edit: async (mid, p) => { const b = render(p); limits(`edit→${ch.name}`, b); ch.edits.push({ mid, b }); return { id: mid }; }, delete: async () => {}, fetch: async () => null },
    permissionOverwrites: { edit: async (u, v) => { ch.overwrites.push({ id: u, allow: v }); }, set: async (ow) => { ch.overwrites = ow; }, delete: async () => {} },
    setParent: async (p) => { ch.parentId = p; },
    delete: async () => { ch.deleted = true; delete chans[id]; } };
  return ch;
};
for (const id of ['PANEL', 'STAFF', 'ANNOUNCE', 'CHAN']) chans[id] = mkCh(id, { name: id });
const mkRole = (o) => { const r = { id: 'R' + (++n), name: o?.name ?? 'role' }; roles.set(r.id, r); created.push({ kind: 'role', id: r.id, name: r.name }); return r; };
const member = (u) => ({ id: u, displayName: u, user: { id: u, username: u }, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) },
  voice: { get channelId() { return voiceOf[u] ?? null; }, setChannel: async (c) => { if (!chans[c?.id ?? c]) throw new Error('Unknown Channel'); voiceOf[u] = c?.id ?? c; } }, permissions: { has: () => false } });
const events = new Map(); let eventsNoPerm = false;
const guild = { id: 'G', name: 'NTNUI E-Sport',
  scheduledEvents: {
    create: async (o) => { if (eventsNoPerm) { const e = new Error('Missing Permissions'); e.code = 50013; throw e; } const ev = { id: 'EV' + (++n), ...o }; events.set(ev.id, ev); return ev; },
    edit: async (id, o) => { const ev = events.get(id); if (!ev) { const e = new Error('Unknown Guild Scheduled Event'); e.code = 10070; throw e; } Object.assign(ev, o); return ev; },
    fetch: async (id) => { const ev = events.get(id); if (!ev) { const e = new Error('Unknown Guild Scheduled Event'); e.code = 10070; throw e; } return ev; },
    delete: async (id) => { if (!events.has(id)) { const e = new Error('Unknown Guild Scheduled Event'); e.code = 10070; throw e; } events.delete(id); },
  },
  roles: { everyone: { id: 'G' }, cache: { find: (f) => [...roles.values()].find(f), get: (id) => roles.get(id) }, create: async (o) => mkRole(o), delete: async (id) => { roles.delete(id); }, fetch: async (id) => roles.get(id) ?? null },
  channels: { create: async (o) => { if (failCreate && failCreate(o)) { const e = new Error('Missing Permissions'); e.code = 50013; throw e; } const id = 'C' + (++n); chans[id] = mkCh(id, o); created.push({ kind: 'channel', id, name: o.name }); return chans[id]; } },
  members: { fetch: async (u) => member(u), addRole: async ({ user, role }) => { (memberRoles[user] ??= []).push(role.id ?? role); } } };
const users = {};
const client = { user: { id: 'BOT' }, channels: { fetch: async (id) => { if (!chans[id]) throw new Error('Unknown Channel'); return chans[id]; } }, guilds: { fetch: async () => guild },
  users: { fetch: async (id) => (users[id] ??= { id, username: id, send: async (p) => { if (closedDms.has(id)) throw new Error('Cannot send messages to this user'); const b = render(p); limits('DM→' + id, b); (dms[id] ??= []).push(b); return { id: 'dm' + (++n) }; } }) } };

const last = {};
const BOARD = 'BOARD1'; const MGR = 'MGR1'; const CSM = 'CSMGR'; const MEMBER = 'M1';
const perms = { [BOARD]: (p) => BigInt(p) === PF.ManageGuild };
const I = (u, x = {}) => ({ guildId: 'G', guild, client, user: { id: u, username: u, globalName: u }, inGuild: () => true,
  member: { displayName: u, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: (p) => Boolean(perms[u]?.(p)) } },
  channel: chans.CHAN, channelId: 'CHAN', message: { flags: { has: () => false } }, deferred: false, replied: false,
  reply: async function (p) { const b = render(p); limits(`reply ${x.customId ?? ''}`, b); this.replied = true; last[u] = b; return {}; },
  editReply: async function (p) { const b = render(p); limits(`editReply ${x.customId ?? ''}`, b); last[u] = b; },
  update: async function (p) { const b = render(p); limits(`update ${x.customId ?? ''}`, b); last[u] = b; },
  followUp: async function (p) { const b = render(p); limits(`followUp ${x.customId ?? ''}`, b); last[u] = b; }, deferUpdate: async function () { this.deferred = true; },
  showModal: async (m) => { last[u + ':modal'] = modalLimits(m); }, ...x });
const txt = (u) => JSON.stringify(last[u] ?? {}).replace(/\\n/g, ' ');
const press = async (u, customId, x = {}) => { last[u] = null; await tryouts.onButton(I(u, { customId, ...x })); return txt(u); };
const submitModal = async (u, customId, map, selects = {}, x = {}) => {
  last[u] = null;
  const fields = { getTextInputValue: (k) => { if (!(k in map)) throw new Error('no ' + k); return map[k]; }, getStringSelectValues: (k) => selects[k] ?? [] };
  await tryouts.onModal(I(u, { customId, fields, ...x }));
  return txt(u);
};
const modalOf = (u) => last[u + ':modal'];
const g = () => store.guild('G');
const camp = (id) => St.campaign('G', id);

(async () => {
  memberRoles[MGR] = ['MGRROLE']; memberRoles[CSM] = ['CSROLE'];
  const P = (k) => `20000000000000${String(k).padStart(4, '0')}`;

  await step('setup + permissions', async () => {
    check(/Only Tryout Managers/.test(await press(MEMBER, 'to:rounds')), 'a member could open the Tryouts Panel screens');
    check(/Only Recruitment Admins/.test(await press(MGR, 'to:setup')) || /Only Tryout Managers/.test(txt(MGR)), 'a non-admin could open Setup');
    await press(BOARD, 'to:setup'); check(/Tryouts Setup/.test(txt(BOARD)), 'board could not open Setup');
    await press(BOARD, 'to:setv:managerRoleId', { values: ['MGRROLE'] });
    await press(BOARD, 'to:setv:gamerole:cs2', { values: ['CSROLE'] });
    await press(BOARD, 'to:setv:staffChannelId', { values: ['STAFF'] });
    await press(BOARD, 'to:setv:announceChannelId', { values: ['ANNOUNCE'] });
    await press(BOARD, 'to:setv:categoryId', { values: ['CATS'] });
    await press(BOARD, 'to:setv:teamCategoryId', { values: ['CATT'] }); check(!St.settings('G').teamCategoryId, 'the old shared team category setting can still be set');
    check(St.settings('G').managerRoleId === 'MGRROLE' && St.settings('G').gameRoles.cs2 === 'CSROLE', 'setup values not saved');
    check(St.isManager(I(MGR)) && St.isManager(I(CSM), 'cs2') && !St.isManager(I(CSM), 'lol') && !St.isManager(I(MEMBER)), 'manager checks wrong');
    // the posted panels
    const pj = JSON.stringify(render(panels.entryMessage('G', 'tryouts')));
    check(/to:dash/.test(pj) && /to:setup/.test(pj), 'Tryouts Panel buttons missing');
    limits('tryouts panel', render(panels.entryMessage('G', 'tryouts')));
    check(/pn:hub:tryouts/.test(JSON.stringify(board.panelMessage('G'))), 'Board Panel has no Tryouts shortcut');
    check(board.canPanel(I(MGR), 'tryouts') && !board.canPanel(I(MEMBER), 'tryouts'), 'panel access for tryouts wrong');
    report.push('setup: roles, channels, categories ✓ · admin / manager / per-game manager / member checks ✓ · panels ✓');
  });

  let c;
  await step('create + open a round', async () => {
    await press(MGR, 'to:new'); modalOf(MGR);
    await submitModal(MGR, 'to:m:new', { name: 'Spring 2027', tryout: '16.12.2099 14:00', deadline: '01.12.2099 23:59', announce: '10.12.2099 18:00' }, { game: ['lol'] });
    c = St.campaigns('G')[0];
    check(c && c.game === 'lol' && c.status === 'draft', 'round not created');
    // the tryout day set on the round: shown everywhere and in the server's Events before any session exists
    const Ev0 = require('../src/modules/tryouts/events');
    await new Promise((r) => setImmediate(r));
    check(c.tryoutAt && events.size === 1 && [...events.values()][0].name === '🎮 League of Legends Tryouts' && +[...events.values()][0].scheduledStartTime === c.tryoutAt, `round tryout time made no server event (${events.size})`);
    check(/planned start time/.test([...events.values()][0].description), 'round-only event should say planned start time');
    check(Buffer.isBuffer([...events.values()][0].image) && [...events.values()][0].image.length > 10000, 'tryout event has no cover picture');
    check(['lol', 'val', 'cs2', 'ow', 'deadlock'].every((k) => Ev0.coverOf(k)), 'a game has no event cover');
    check(/Tryout:/.test(txt(MGR)), 'Round Settings does not show the tryout time');
    await press(MGR, `to:dash:${c.id}`); check(!/No tryout day and start time/.test(txt(MGR)), 'dashboard asks for a tryout time that is set');
    const pubR = require('../src/modules/tryouts/web/views').publicRound({ ...c, status: 'open' });
    check(pubR.sessions.length === 1 && pubR.sessions[0].start === c.tryoutAt && pubR.tryoutAt === c.tryoutAt, 'website does not show the round tryout time');
    await press(MGR, `to:snew:${c.id}`); check(/16\.12\.2099/.test(JSON.stringify(modalOf(MGR))) && /14:00/.test(JSON.stringify(modalOf(MGR))), 'new session form not prefilled from the round tryout time');
    const keep = c.tryoutAt; c.tryoutAt = null; await Ev0.syncCampaign(client, 'G', c);
    check(events.size === 0, 'event stayed after the round tryout time was removed');
    await press(MGR, `to:dash:${c.id}`); check(/No tryout day and start time/.test(txt(MGR)), 'dashboard does not ask for the tryout time');
    void keep;
    await press(CSM, `to:dash:${c.id}`); check(/Only Tryout Managers for League/.test(txt(CSM)), 'a CS2 manager could open the League round');
    await press(MGR, `to:copen:${c.id}`); check(c.status === 'open', 'applications not opened');
    await press(BOARD, 'to:postpanel', { values: ['PANEL'] });
    check(chans.PANEL.sent.length === 1 && /Apply/.test(JSON.stringify(chans.PANEL.sent[0])), 'public panel not posted');
    await press(BOARD, 'to:postpanel', { values: ['PANEL'] }); check(chans.PANEL.sent.length === 1, 'posting again made a second panel');
    check(!/TEST/.test(JSON.stringify(Apply.panelMessage('G'))), 'public panel shows something it should not');
    { const pm = JSON.stringify(Apply.panelMessage('G')); check(pm.includes(`to:apply:${c.id}`) && /Apply: LoL/.test(pm) && (pm.match(/Requirements:/g) ?? []).length === 1, 'public panel has no per-game Apply button / repeats shared texts'); }
    check(/(recruitment-banner|banner-recruitment)\.jpg/.test(JSON.stringify(Apply.panelMessage('G'))), 'public panel does not use the recruitment banner');
    report.push('rounds: create, open, per-game access ✓ · public panel posted once, refresh in place ✓');
  });

  await step('applications', async () => {
    // an inhouse-registered player gets their details filled in
    g().inhouse.players[P(2)] = { lol: { riotId: 'Known#EUW', link: 'https://op.gg/lol/summoners/euw/Known-EUW', tier: 'DIAMOND', div: 2, lp: 10, roles: ['mid', 'top'] } };
    g().inhouse.stats = { lol: { [P(2)]: { w: 5, l: 3 } } };
    await press(P(2), 'to:apply'); // like the inhouse registration: the first form opens straight away
    const m1 = modalOf(P(2));
    check(/1\/3/.test(JSON.stringify(m1)), 'apply did not open the first form');
    check(JSON.stringify(m1).includes('Known#EUW'), 'step 1 not prefilled from the inhouse profile');
    // P1: wrong link, then right
    await press(P(1), 'to:apply');
    check(/Player Information/.test(JSON.stringify(modalOf(P(1)))), 'application form did not open');
    let t = await submitModal(P(1), `to:m:step:${c.id}:1`, { riotId: 'Maja#EUW', link: 'not a link', current: 'Emerald 2', peak: 'Diamond 4' });
    check(/OP.GG profile link/.test(t), 'bad op.gg link accepted');
    t = await submitModal(P(1), `to:m:step:${c.id}:1`, { riotId: 'Maja#EUW', link: 'https://op.gg/lol/summoners/euw/Maja-EUW', current: 'Emerald 2', peak: 'banana' });
    check(/couldn't read your season peak/.test(t) && /Fix Player Information/.test(t), 'unreadable peak accepted');
    t = await submitModal(P(1), `to:m:step:${c.id}:1`, { riotId: 'Maja#EUW', link: 'https://op.gg/lol/summoners/euw/Maja-EUW', current: 'Emerald 2', peak: 'Diamond 4' });
    check(/Step 1 of 3 saved/.test(t) && t.includes(`to:step:${c.id}:2`), 'no Continue button to the next form');
    await press(P(1), `to:step:${c.id}:2`); check(/2\/3/.test(JSON.stringify(modalOf(P(1)))), 'Continue did not open step 2');
    await submitModal(P(1), `to:m:step:${c.id}:2`, { experience: '' }, { track: ['competitive'], primary: ['jungle'], secondary: ['none'] });
    await press(P(1), `to:submit:${c.id}`); check(/finish all three/.test(txt(P(1))), 'submitted without availability');
    await submitModal(P(1), `to:m:step:${c.id}:3`, { extra: '' }, { days: ['mon', 'wed'], commitment: ['2'], sessions: [] });
    await press(P(1), `to:submit:${c.id}`);
    check(c.apps[P(1)]?.status === 'submitted' && c.apps[P(1)].current.text === 'Emerald 2' && c.apps[P(1)].current.source === 'self', 'application not saved');
    check(/Application submitted/.test(txt(P(1))), 'no confirmation after submit');
    check(chans.STAFF.sent.some((b) => /New Application/.test(JSON.stringify(b))), 'managers were not told about the new application');
    // duplicate: Apply again shows My Application, no second application
    await press(P(1), 'to:apply'); check(/already applied/.test(txt(P(1))) && Object.keys(c.apps).length === 1, 'duplicate application possible');
    // edit
    await press(P(1), `to:edit:${c.id}`); check(/Edit Application/.test(txt(P(1))), 'edit did not open');
    await submitModal(P(1), `to:m:step:${c.id}:2`, { experience: 'Uni league 2026' }, { track: ['both'], primary: ['jungle'], secondary: ['top'] });
    await press(P(1), `to:submit:${c.id}`);
    check(c.apps[P(1)].track === 'both' && c.apps[P(1)].secondary === 'top' && Object.keys(c.apps).length === 1, 'edit not saved or duplicated');
    // P2 finishes with the inhouse peak (cached source)
    await submitModal(P(2), `to:m:step:${c.id}:1`, { riotId: 'Known#EUW', link: 'https://op.gg/lol/summoners/euw/Known-EUW', current: 'Diamond 3', peak: 'Diamond 2 (10 LP)' });
    await submitModal(P(2), `to:m:step:${c.id}:2`, { experience: '' }, { track: ['competitive'], primary: ['mid'], secondary: ['top'] });
    await submitModal(P(2), `to:m:step:${c.id}:3`, { extra: '' }, { days: ['wed'], commitment: ['3'] });
    await press(P(2), `to:submit:${c.id}`);
    check(c.apps[P(2)]?.peak?.source === 'inhouse' && c.apps[P(2)].current.source === 'self', `rank sources not kept apart (${c.apps[P(2)]?.peak?.source})`);
    // eight more applicants straight into the data (same shape as the form makes)
    const roles = ['top', 'jungle', 'mid', 'adc', 'support'];
    for (let k = 3; k <= 12; k++) {
      Apply.startDraft('G', c, { id: P(k), username: `p${k}` });
      Object.assign(c.drafts[P(k)], { account: { riotId: `P${k}#EUW`, link: `https://op.gg/lol/summoners/euw/P${k}-EUW` }, current: ['Gold 1', 'Platinum 2', 'Emerald 4', 'Diamond 1'][k % 4], peak: 'Diamond 3', track: k === 12 ? 'competitive' : k > 9 ? 'community' : 'competitive', primary: roles[k % 5], secondary: roles[(k + 1) % 5], days: ['wed'], commitment: '2', done: [1, 2, 3] });
      Apply.submit('G', c, { id: P(k), username: `p${k}` }, { displayName: `Player ${k}` });
    }
    // My Application
    await press(P(1), `to:mine:${c.id}`); check(/My Application/.test(txt(P(1))) && /Awaiting review/.test(txt(P(1))), 'My Application wrong');
    check(!/OP.GG/.test(JSON.stringify(chans.PANEL.sent)), 'private details leaked to the public panel');
    report.push(`applications: 3 steps + review ✓ · bad links / ranks refused ✓ · progress saved ✓ · no duplicates ✓ · edit ✓ · inhouse profile reused (cached vs self-reported) ✓ · ${Object.keys(c.apps).length} applicants`);
  });

  await step('other games validate', async () => {
    const { GAMES } = require(S + 'modules/tryouts/games');
    const v = (k, a) => GAMES[k].validate(a);
    check(!v('val', { riotId: 'Ana#NTNU', link: 'https://tracker.gg/valorant/profile/riot/Ana%23NTNU/overview' }), 'valid Valorant refused');
    check(v('val', { riotId: 'Ana', link: 'https://op.gg/x' }), 'bad Valorant accepted');
    check(!v('cs2', { steam: 'https://steamcommunity.com/id/ana', faceit: '' }), 'CS2 without FACEIT (Premier only) refused');
    check(v('cs2', { steam: 'nope' }), 'CS2 without Steam accepted');
    check(!v('ow', { battletag: 'Ana#1234' }), 'valid BattleTag refused');
    check(!v('deadlock', { steam: 'https://steamcommunity.com/profiles/7656119' }), 'valid Deadlock refused');
    check(GAMES.cs2.rank('Premier 18 500')?.score > 0 && GAMES.cs2.rank('FACEIT 8')?.text === 'FACEIT 8', 'CS2 ranks not read');
    check(GAMES.deadlock.rank('Oracle 4')?.text === 'Oracle 4' && GAMES.ow.rank('GM 5')?.text === 'Grandmaster 5', 'Deadlock/OW ranks not read');
    for (const k of Object.keys(GAMES)) {
      const dr = { account: {}, done: [] };
      const fake = { id: 'x', game: k, tracks: ['competitive', 'community'], sessions: {} };
      for (const n of [1, 2, 3]) modalLimits(Apply.stepModal(fake, dr, n));
      modalLimits(Apply.stepModal(fake, dr, 3, { avail: true }));
    }
    report.push('games: League, Valorant, CS2 (Premier-only works), Overwatch, Deadlock forms within Discord limits ✓');
  });

  await step('review + browse', async () => {
    await press(MGR, `to:dash:${c.id}`); check(/awaiting review/.test(txt(MGR)), 'dashboard counts missing');
    // stage dashboard: applications are open → the green button reviews, and the attention item jumps to the filtered list
    const Mg = require('../src/modules/tryouts/manage');
    check(Mg.stageOf(c) === 'open' && /Review Applications/.test(txt(MGR)) && txt(MGR).includes(`to:af:${c.id}:st.review`), 'open-stage dashboard has no review shortcut');
    await press(MGR, `to:af:${c.id}:st.review`); check(/Showing:.*Awaiting review/.test(txt(MGR)), 'shortcut did not open the filtered applications');
    await press(MGR, `to:tools:${c.id}`); check(/All Tools/.test(txt(MGR)) && /Placement/.test(txt(MGR)), 'All Tools did not open');
    // a brand-new round is in the set-up stage and asks for a tryout session first
    const fresh = St.newCampaign('G', { name: 'Stage Test', game: 'lol', tracks: ['competitive'], by: BOARD, test: true });
    check(Mg.stageOf(fresh) === 'setup', `new round not in set-up stage (${Mg.stageOf(fresh)})`);
    await press(BOARD, `to:dash:${fresh.id}`); check(/Create Tryout Session/.test(txt(BOARD)), 'set-up dashboard does not ask for a session first');
    delete St.rec('G').campaigns[fresh.id];
    await press(MGR, `to:apps:${c.id}`); check(/Applications/.test(txt(MGR)), 'applications list did not open');
    await press(MGR, `to:afilter:${c.id}`, { values: ['track:community'] });
    check(/Player 10/.test(txt(MGR)) && !/Player 3/.test(txt(MGR)), 'track filter wrong');
    await press(MGR, `to:afilter:${c.id}`, { values: ['role:jungle', 'rank:2000'] });
    await press(MGR, `to:asort:${c.id}`); await press(MGR, `to:apage:${c.id}:1`); await press(MGR, `to:aclear:${c.id}`);
    for (let k = 1; k <= 12; k++) await press(MGR, `to:arev:${c.id}:${P(k)}`);
    check(Object.values(c.apps).every((a) => a.status === 'reviewed'), 'mark reviewed failed');
    await press(MGR, `to:a:${c.id}:${P(2)}`); check(/inhouses/.test(txt(MGR)) && /from inhouse profile/.test(txt(MGR)), 'applicant profile misses inhouse link or rank source');
    await press(MGR, `to:adir:${c.id}:${P(3)}`); check(!c.apps[P(3)].direct && /only applied for Competitive/.test(txt(MGR)), 'competitive-only marked as direct Community');
    await press(MGR, `to:adir:${c.id}:${P(10)}`); check(c.apps[P(10)].direct, 'direct Community mark failed');
    check(!(dms[P(10)] ?? []).length, 'direct Community candidate was notified');
    await press(MGR, `to:arec:${c.id}:${P(1)}`, { values: ['competitive'] }); check(c.apps[P(1)].rec === 'competitive', 'recommendation not saved');
    await press(MGR, `to:anote:${c.id}:${P(1)}`); modalOf(MGR);
    await submitModal(MGR, `to:m:note:${c.id}:${P(1)}`, { text: 'Strong early pathing' });
    check(c.apps[P(1)].notes.length === 1 && c.apps[P(1)].notes[0].by === MGR, 'observation not saved');
    await press(P(1), `to:mine:${c.id}`); check(!/Strong early pathing|Consider for Competitive/.test(txt(P(1))), 'applicant can see private notes');
    await press(MEMBER, `to:a:${c.id}:${P(1)}`); check(/Only Tryout Managers/.test(txt(MEMBER)), 'member could open a staff profile');
    report.push('review: dashboard ✓ · filters, sort, pages ✓ · reviewed / recommendation / observation private ✓ · competitive-only never direct Community ✓');
  });

  let s1; let s2;
  await step('sessions + invitations', async () => {
    const day = new Date(Date.now() + 3 * 86_400_000);
    const dd = `${String(day.getDate()).padStart(2, '0')}.${String(day.getMonth() + 1).padStart(2, '0')}.${day.getFullYear()}`;
    await press(MGR, `to:snew:${c.id}`); modalOf(MGR);
    await submitModal(MGR, `to:m:snew:${c.id}`, { day: dd, from: '18:00', to: '22:00', plan: '', notes: 'Be in the waiting room at 17:50' });
    s1 = Object.values(c.sessions)[0];
    check(s1 && s1.plan.length === 4 && s1.no === '01', 'session not created with 4 planned games');
    await submitModal(MGR, `to:m:snew:${c.id}`, { day: dd, from: '25:00', to: '22:00', plan: '', notes: '' });
    check(Object.keys(c.sessions).length === 1, 'invalid session time accepted');
    await submitModal(MGR, `to:m:snew:${c.id}`, { day: dd, from: '19:00', to: '23:00', plan: '19:00, 20:30', notes: '' });
    s2 = Object.values(c.sessions)[1];
    // each tryout day gets ONE matching server event (both sessions are on the same day), kept in sync
    const Ev = require('../src/modules/tryouts/events');
    await new Promise((r) => setImmediate(r));
    await Ev.tick(client);
    const dayEv = () => c.dayEvents?.[Ev.dayKey(s1.start)];
    check(events.size === 1 && dayEv()?.eventId && events.get(dayEv().eventId).name === '🎮 League of Legends Tryouts', `tryout day has no single server event (${events.size})`);
    check(+events.get(dayEv().eventId).scheduledStartTime === Math.min(s1.start, s2.start) && +events.get(dayEv().eventId).scheduledEndTime === Math.max(s1.end, s2.end), 'tryout day event does not span the sessions');
    await Ev.tick(client); check(events.size === 1, 'syncing again made duplicate events');
    events.delete(dayEv().eventId); await Ev.tick(client); check(events.size === 1 && events.has(dayEv().eventId), 'an event deleted by hand was not made again');
    const oldStart = s1.start; s1.start -= 3_600_000; await Ev.syncCampaign(client, 'G', c);
    check(+events.get(dayEv().eventId).scheduledStartTime === s1.start, 'moving a session did not move the day event'); s1.start = oldStart; await Ev.syncCampaign(client, 'G', c);
    s2.openEnd = true; s1.openEnd = true; await Ev.syncCampaign(client, 'G', c);
    check(/planned start time/.test(events.get(dayEv().eventId).description), 'start-time-only day event wrong'); s1.openEnd = false; s2.openEnd = false; await Ev.syncCampaign(client, 'G', c);
    eventsNoPerm = true; const tmpC = { ...c, id: 'tmp', dayEvents: {} }; await Ev.syncCampaign(client, 'G', tmpC);
    check(/Manage Events/.test(Object.values(tmpC.dayEvents)[0]?.error ?? ''), 'missing Manage Events permission not reported'); eventsNoPerm = false;
    s1.status = 'cancelled'; s2.status = 'cancelled'; await Ev.syncCampaign(client, 'G', c);
    check(events.size === 0 && !Object.keys(c.dayEvents).length, 'a tryout day with no sessions left kept its event');
    s1.status = 'planned'; s2.status = 'planned'; await Ev.syncCampaign(client, 'G', c); check(events.size === 1, 'event not back after sessions returned');
    closedDms.add(P(2));
    await press(MGR, `to:sinv:${c.id}:${s1.id}`);
    const picks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12].map(P);
    await press(MGR, `to:sinvpick:${c.id}:${s1.id}`, { values: picks });
    await press(MGR, `to:sinvsend:${c.id}:${s1.id}`);
    check(Object.keys(s1.invites).length === 11, 'not everyone invited (no 10-player limit allowed)');
    check(s1.invites[P(2)].dm === 'failed' && s1.invites[P(1)].dm === 'sent', 'DM delivery not recorded');
    check(/You're Invited/.test(JSON.stringify(dms[P(1)]?.[0])), 'invitation DM wrong');
    // P1 confirms from the DM (no server context)
    await tryouts.onButton(I(P(1), { customId: `to:dmconf:G:${c.id}:${s1.id}`, guildId: null, inGuild: () => false, member: null }));
    check(s1.invites[P(1)].status === 'confirmed', 'confirm from DM failed');
    // P2 (DMs closed) answers in My Application
    await press(P(2), `to:mine:${c.id}`); check(/Confirm Session/.test(txt(P(2))), 'invitation not visible in My Application when the DM failed');
    await press(P(2), `to:resched:${c.id}:${s1.id}`); modalOf(P(2));
    await submitModal(P(2), `to:m:rs:${c.id}:${s1.id}`, { note: 'Exam that day' }, { can: [s2.id] });
    check(s1.invites[P(2)].status === 'reschedule' && c.apps[P(2)].sessionAvail.includes(s2.id), 'another-time request not saved');
    await press(MGR, `to:rs:${c.id}`); check(/Exam that day/.test(txt(MGR)), 'rescheduling list missing the request');
    await press(MGR, `to:rspick:${c.id}`, { values: [P(2)] });
    await press(MGR, `to:ainvgo:${c.id}:${P(2)}`, { values: [s2.id] });
    check(s2.invites[P(2)]?.status === 'pending' && s1.invites[P(2)].status === 'replaced', 'replacement invitation not sent');
    // everyone else confirms through My Application
    for (const k of [3, 4, 5, 6, 7, 8, 9, 11, 12]) await press(P(k), `to:conf:${c.id}:${s1.id}`);
    check(Object.values(s1.invites).filter((v) => v.status === 'confirmed').length === 10, 'confirmations not counted');
    await press(MGR, `to:dash:${c.id}`); check(/10 confirmed/.test(txt(MGR)), 'dashboard does not show confirmations');
    // reminders: once, never twice
    s1.start = Date.now() + 30 * 60_000;
    const before = (dms[P(1)] ?? []).length;
    await tryouts.tick(client); await tryouts.tick(client);
    check((dms[P(1)] ?? []).length === before + 1, `reminder sent ${(dms[P(1)] ?? []).length - before} times`);
    report.push('sessions: create, planned games, 11 invited in one batch ✓ · failed DM recorded + My Application fallback ✓ · confirm (DM + panel) ✓ · another time → replacement invitation ✓ · reminder once ✓ · one server event per tryout day, synced, recreated ✓');
  });

  const statsBefore = JSON.stringify({ stats: g().inhouse.stats, players: g().inhouse.players, matches: g().inhouse.matches, queues: g().inhouse.queues, ledger: g().inhouse.spLedger ?? null });
  let game1;
  await step('tryout day', async () => {
    await press(MGR, `to:gnew:${c.id}:${s1.id}`); check(/Start the session first|draft/.test(txt(MGR)), 'game before start');
    await press(MGR, `to:sstart:${c.id}:${s1.id}`);
    await press(MGR, `to:dash:${c.id}`);
    check(require('../src/modules/tryouts/manage').stageOf(c) === 'tryouts' && /Resume Session #/.test(txt(MGR)) && /Check In Players/.test(txt(MGR)) && /New Trial Game/.test(txt(MGR)), 'tryout-day dashboard actions missing');
    check(s1.status === 'live' && chans[s1.channels.textId] && chans[s1.channels.waitingId], 'session channels not created');
    const tch = chans[s1.channels.textId];
    check(tch.overwrites.some((o) => o.id === 'G' && o.deny) && tch.overwrites.some((o) => o.id === 'MGRROLE') && tch.overwrites.some((o) => o.id === P(1)), 'session channel permissions wrong');
    check(!tch.overwrites.some((o) => o.id === P(10)), 'an uninvited applicant got session access');
    // check in (P9 missing)
    await press(MGR, `to:sci:${c.id}:${s1.id}`);
    await press(MGR, `to:sciset:${c.id}:${s1.id}`, { values: [1, 3, 4, 5, 6, 7, 8, 11, 12].map(P) });
    check(Object.keys(s1.checkedIn).length === 9, 'check-in failed');
    await press(MGR, `to:s:${c.id}:${s1.id}`); check(/Absent \(1\)/.test(txt(MGR)), 'absent players not shown');
    // game 1
    if (Object.keys(s1.games).length === 0) await press(MGR, `to:gnew:${c.id}:${s1.id}`);
    game1 = Object.values(s1.games)[0];
    const put = async (slot, k) => { await press(MGR, `to:gslot:${c.id}:${s1.id}:${game1.no}`, { values: [slot] }); await press(MGR, `to:gpl:${c.id}:${s1.id}:${game1.no}`, { values: [P(k)] }); };
    await put('0:top', 3); await put('0:jungle', 1); await put('0:mid', 4); await put('0:adc', 5); await put('0:support', 6);
    await put('1:top', 7); await put('1:jungle', 8); await put('1:mid', 11); await put('1:adc', 12);
    // P1 again in red support → swap (never twice)
    await put('1:support', 1);
    check(Lobby.playersOf(game1).filter((u) => u === P(1)).length === 1 && game1.teams[1].support === P(1) && !game1.teams[0].jungle, 'assigning someone twice was not a move');
    await put('0:jungle', 9); // not checked in → warning only
    check(Lobby.warnings(c, s1, game1).some((w) => /isn't checked in/.test(w.text)), 'not-checked-in warning missing');
    check(!Lobby.warnings(c, s1, game1).some((w) => w.level === 'block'), 'unexpected blocking warning');
    // concurrent clicks from two managers on the same slot never duplicate
    const a = I(MGR, { customId: `to:gpl:${c.id}:${s1.id}:${game1.no}`, values: [P(3)] });
    const b = I(BOARD, { customId: `to:gpl:${c.id}:${s1.id}:${game1.no}`, values: [P(3)] });
    await tryouts.onButton(I(BOARD, { customId: `to:gslot:${c.id}:${s1.id}:${game1.no}`, values: ['1:top'] }));
    await Promise.all([tryouts.onButton(a), tryouts.onButton(b)]);
    check(Lobby.playersOf(game1).filter((u) => u === P(3)).length === 1, 'two managers at once made a duplicate');
    await press(MGR, `to:gpub:${c.id}:${s1.id}:${game1.no}`);
    check(game1.status === 'published' && game1.voice.every((id) => chans[id]), 'publish failed');
    const card = tch.sent.at(-1);
    check(/Game 01/.test(JSON.stringify(card)) && /multisearch/.test(JSON.stringify(card)), 'game card or Multi OP.GG missing');
    const pinged = card.allowed_mentions?.users ?? [];
    check(pinged.length === Lobby.playersOf(game1).length && !pinged.includes(P(10)), 'game card pinged the wrong people');
    check(!/Strong early pathing|Consider for/.test(JSON.stringify(card)), 'private notes on a public game card');
    const blueVc = chans[game1.voice[0]];
    check(blueVc.overwrites.some((o) => o.id === Object.values(game1.teams[0]).find(Boolean)) && !blueVc.overwrites.some((o) => o.id === Object.values(game1.teams[1]).find(Boolean)), 'team voice permissions wrong');
    // P5 is playing game 1 → can't be in game 2 at the same time
    await press(MGR, `to:gnew:${c.id}:${s1.id}`);
    const game2 = Object.values(s1.games)[1];
    await press(MGR, `to:gcopy:${c.id}:${s1.id}:${game2.no}`);
    check(Lobby.warnings(c, s1, game2).some((w) => w.level === 'block' && /playing Game 01/.test(w.text)), 'player in a running game not flagged');
    await press(MGR, `to:gpub:${c.id}:${s1.id}:${game2.no}`); check(game2.status === 'draft', 'published a game with players from a running game');
    // voice moves: in the waiting room → team channels → back
    for (const u of Lobby.playersOf(game1)) voiceOf[u] = s1.channels.waitingId;
    delete voiceOf[P(9)];
    await press(MGR, `to:gmove:${c.id}:${s1.id}:${game1.no}`);
    const blueOne = Object.values(game1.teams[0]).find((u) => u && u !== P(9)); const redOne = Object.values(game1.teams[1]).find((u) => u && u !== P(9));
    check(voiceOf[blueOne] === game1.voice[0] && voiceOf[redOne] === game1.voice[1], 'players not moved to team voice');
    check(/Not in a voice channel: .*Player 9/.test(txt(MGR)), 'not-in-voice player not reported');
    // a team channel deleted by hand → Update Card makes it again (restart / deleted channel recovery)
    await chans[game1.voice[1]].delete();
    await press(MGR, `to:gpub:${c.id}:${s1.id}:${game1.no}`);
    check(chans[game1.voice[1]], 'deleted team voice channel not recreated');
    await press(MGR, `to:gdone:${c.id}:${s1.id}:${game1.no}`);
    check(game1.status === 'done' && voiceOf[blueOne] === s1.channels.waitingId && game1.voice.every((x) => !x), 'completing did not return players / remove channels');
    // game 2 now fine; make it different and complete it
    await press(MGR, `to:gclrt:${c.id}:${s1.id}:${game2.no}:1`);
    await press(MGR, `to:gpub:${c.id}:${s1.id}:${game2.no}`); check(game2.status === 'published', 'game 2 not published');
    await press(MGR, `to:gtime:${c.id}:${s1.id}:${game2.no}`); modalOf(MGR);
    await submitModal(MGR, `to:m:gtime:${c.id}:${s1.id}:${game2.no}`, { at: '21:15' });
    await press(MGR, `to:gdone:${c.id}:${s1.id}:${game2.no}`);
    // observations from a game
    await press(MGR, `to:gnote:${c.id}:${s1.id}:${game1.no}`, { values: [P(4)] });
    await submitModal(MGR, `to:m:note:${c.id}:${P(4)}:${s1.id}:${game1.no}`, { text: 'Good wave management' });
    check(c.apps[P(4)].notes[0]?.where === 'Session #01 · Game 01', 'game observation without its game');
    // rotation
    await press(MGR, `to:rot:${c.id}:${s1.id}`);
    check(/Player Rotation/.test(txt(MGR)) && /2 played/.test(txt(MGR)), 'rotation overview wrong');
    await press(MGR, `to:ahist:${c.id}:${P(4)}`); check(/Played with/.test(txt(MGR)), 'teammate history missing');
    // restart: forget every on-screen selection, the data must still drive the builder
    store.flush(); store.load(); c = camp(c.id); s1 = c.sessions[s1.id];
    await press(MGR, `to:g:${c.id}:${s1.id}:${game1.no}`); check(/Game 01/.test(txt(MGR)), 'builder broken after a restart');
    await press(MGR, `to:send:${c.id}:${s1.id}`); await press(MGR, `to:sendyes:${c.id}:${s1.id}`);
    await new Promise((r) => setImmediate(r)); await require('../src/modules/tryouts/events').tick(client);
    check(events.size === 1, 'the tryout day event went away while a session that day is still planned');
    check(s1.status === 'ended' && !Object.keys(s1.channels).length, 'session did not end / channels kept');
    report.push('tryout day: channels + permissions ✓ · check-in, missing ✓ · slots, swap, copy, clear ✓ · two managers at once ✓ · busy-player block ✓ · card + Multi OP.GG, only players pinged, no notes ✓ · voice moves + report ✓ · deleted channel recreated ✓ · complete → back to waiting room ✓ · rotation + teammates ✓ · restart ✓ · end session cleans up ✓');
  });

  await step('isolation from inhouses', async () => {
    const after = JSON.stringify({ stats: g().inhouse.stats, players: g().inhouse.players, matches: g().inhouse.matches, queues: g().inhouse.queues, ledger: g().inhouse.spLedger ?? null });
    check(after === statsBefore, 'trial games changed inhouse data');
    check(!JSON.stringify(g().inhouse).includes('trial'), 'trial data inside inhouse data');
    report.push('isolation: inhouse stats, players, matches, queues and Studiepoeng untouched ✓');
  });

  await step('team formation + announcement', async () => {
    await press(MGR, `to:tf:${c.id}`); check(/Team Formation/.test(txt(MGR)), 'team formation did not open');
    await press(MGR, `to:tnew:${c.id}`); modalOf(MGR);
    await submitModal(MGR, `to:m:tnew:${c.id}`, { name: 'NTNUI Blue' }, { track: ['competitive'] });
    await submitModal(MGR, `to:m:tnew:${c.id}`, { name: 'NTNUI Purple' }, { track: ['community'] });
    await submitModal(MGR, `to:m:tnew:${c.id}`, { name: 'ntnui blue' }, { track: ['community'] });
    check(Object.keys(c.teams).length === 2, 'duplicate team name allowed');
    const [blue, purple] = Object.values(c.teams);
    await press(MGR, `to:tadd:${c.id}:${blue.id}`, { values: [1, 3, 4, 5, 6].map(P) });
    await press(MGR, `to:tadd:${c.id}:${purple.id}`, { values: [10, 11, 7].map(P) }); // P7 applied competitive only
    check(Teams.teamIssues(c, purple).some((x) => x.level === 'block' && /only applied for Competitive/.test(x.text)), 'competitive-only on a community team not blocked');
    await press(MGR, `to:tagree:${c.id}:${purple.id}:${P(7)}`);
    check(!Teams.teamIssues(c, purple).some((x) => x.level === 'block'), 'agreement not accepted');
    // never on two teams. 1.8.0: an "add" from an outdated list no longer silently moves someone off another team
    // (another manager may have just placed them); it's refused with a message, and Move does it on purpose.
    await press(MGR, `to:tadd:${c.id}:${purple.id}`, { values: [P(3)] });
    check(blue.members.some((m) => m.uid === P(3)) && !purple.members.some((m) => m.uid === P(3)) && /already on another team/.test(txt(MGR)), 'adding someone already on a team moved them silently');
    await press(MGR, `to:tmove:${c.id}:${blue.id}:${P(3)}`, { values: [purple.id] });
    check(!blue.members.some((m) => m.uid === P(3)) && purple.members.some((m) => m.uid === P(3)), 'move failed');
    await press(MGR, `to:tmove:${c.id}:${purple.id}:${P(3)}`, { values: [blue.id] });
    check(blue.members.some((m) => m.uid === P(3)) && !purple.members.some((m) => m.uid === P(3)), 'move failed');
    await press(MGR, `to:tcap:${c.id}:${blue.id}:${P(1)}`); await press(MGR, `to:trole:${c.id}:${blue.id}:${P(3)}`, { values: ['top'] });
    await press(MGR, `to:tsub:${c.id}:${purple.id}:${P(11)}`);
    check(blue.members.find((m) => m.uid === P(1)).captain && purple.members.find((m) => m.uid === P(11)).sub, 'captain / substitute not saved');
    const quiet = [1, 3, 4, 5, 6, 7, 10, 11].every((k) => !(dms[P(k)] ?? []).some((b) => /team/i.test(JSON.stringify(b)) && !/Tryouts|Invited|Reminder|Session/.test(JSON.stringify(b))));
    check(quiet, 'someone was told about a draft roster');
    check(Teams.teamIssues(c, purple).some((x) => x.level === 'warn' && /starting players/.test(x.text)), 'small team not warned about');
    // publishing: managers can't, admins can
    await press(MGR, `to:tpubask:${c.id}`); check(/Only Recruitment Admins/.test(txt(MGR)), 'a manager could publish');
    await press(BOARD, `to:tprev:${c.id}`); check(/PREVIEW/.test(txt(BOARD)) && (last[BOARD].flags & 64), 'preview not private');
    await press(BOARD, `to:tdmprev:${c.id}`); check(/Placed on a team/.test(txt(BOARD)) && /Not placed this round/.test(txt(BOARD)) && (last[BOARD].flags & 64), 'player message preview missing or not private');
    await press(BOARD, `to:ttext:${c.id}`); modalOf(BOARD);
    await submitModal(BOARD, `to:m:ttext:${c.id}`, { intro: 'Thank you all! Here are the teams.', outro: 'Check your team channels.' });
    // the first try fails for Purple's voice channel → nothing announced, no duplicates on retry
    failCreate = (o) => /Purple/.test(o.name) && o.type === 2;
    await press(BOARD, `to:tpubyes:${c.id}`);
    check(!c.announcement.publishedAt && /Not published yet/.test(txt(BOARD)) && !chans.ANNOUNCE.sent.length, 'announced although a team failed');
    check(blue.provisioned && !purple.provisioned && purple.error, 'failure not recorded per team');
    const chansBefore = created.filter((x) => x.kind === 'channel').length;
    const rolesBefore = created.filter((x) => x.kind === 'role').length;
    failCreate = null;
    await press(BOARD, `to:tpubyes:${c.id}`);
    check(c.announcement.publishedAt && c.status === 'completed', 'publish after retry failed');
    check(created.filter((x) => x.kind === 'channel').length === chansBefore + 1 && created.filter((x) => x.kind === 'role').length === rolesBefore, 'retry created duplicate channels or roles');
    check(chans.ANNOUNCE.sent.length === 1 && /Meet the League of Legends Teams/.test(JSON.stringify(chans.ANNOUNCE.sent[0])), 'announcement not posted');
    check(memberRoles[P(1)]?.includes(blue.roleId) && memberRoles[P(10)]?.includes(purple.roleId), 'team roles not given');
    check(chans[blue.textId].sent.some((b) => /Welcome to NTNUI Blue/.test(JSON.stringify(b))), 'welcome message missing');
    check(chans[blue.textId].name === 'lol-ntnui-blue', `team channel naming wrong: ${chans[blue.textId].name}`);
    // every team: its own private category named after it, chat + voice inside, opened to the team at the announcement
    for (const tm of [blue, purple]) {
      const cat = chans[tm.categoryId];
      check(cat && cat.type === 4 && cat.name === tm.name, `${tm.name}: no own category (${cat?.name})`);
      check(chans[tm.textId].parentId === tm.categoryId && chans[tm.voiceId].parentId === tm.categoryId, `${tm.name}: channels not inside its category`);
      check(cat.overwrites.some((o) => o.id === 'G' && (o.deny ?? []).length) && cat.overwrites.some((o) => o.id === tm.roleId && o.allow?.ViewChannel), `${tm.name}: category not private / not opened to the team`);
    }
    check(blue.categoryId !== purple.categoryId, 'two teams share a category');
    check(created.filter((x) => x.kind === 'channel' && x.name === 'NTNUI Purple').length === 1, 'retry made a second category');
    check(/You're on/.test(JSON.stringify(dms[P(1)]?.at(-1))) && /couldn't offer you a spot/.test(JSON.stringify(dms[P(8)]?.at(-1))), 'private result messages wrong');
    check(!/P8|Player 8/.test(JSON.stringify(chans.ANNOUNCE.sent[0])), 'an unplaced applicant was named publicly');
    await press(P(8), `to:mine:${c.id}`); check(/Not placed this round/.test(txt(P(8))), 'My Application does not show the result');
    await press(P(1), `to:mine:${c.id}`); check(/NTNUI Blue/.test(txt(P(1))), 'My Application does not show the team');
    // a team announced by an older version (shared category, no own category): a deleted channel comes back next to
    // its sibling, nothing is moved and no category is made
    const legacyCat = blue.categoryId; delete blue.categoryId; chans[blue.textId].parentId = 'OLDSHARED';
    const vOld = blue.voiceId; delete chans[vOld];
    const catsBefore = created.filter((x) => x.kind === 'channel' && x.name === 'NTNUI Blue').length;
    await press(BOARD, `to:tretry:${c.id}`);
    check(blue.voiceId !== vOld && chans[blue.voiceId]?.parentId === 'OLDSHARED' && !blue.categoryId && created.filter((x) => x.kind === 'channel' && x.name === 'NTNUI Blue').length === catsBefore, 'an old-style team was moved or given a new category');
    blue.categoryId = legacyCat; chans[blue.textId].parentId = legacyCat;
    const chansAfterLegacy = created.filter((x) => x.kind === 'channel').length;
    // publishing again does nothing new
    await press(BOARD, `to:tretry:${c.id}`);
    check(chans.ANNOUNCE.sent.length === 1 && created.filter((x) => x.kind === 'channel').length === chansAfterLegacy, 'retry after publishing duplicated something');
    // shared category for team voice channels: voice moves there, everyone can see it, only the team can join; chat stays private
    chans.VOICECAT = mkCh('VOICECAT', { name: 'Team Voice', type: 4 });
    await press(BOARD, 'to:setv:teamVoiceCategoryId', { values: ['VOICECAT'] });
    check(St.settings('G').teamVoiceCategoryId === 'VOICECAT', 'voice category setting not saved');
    await press(BOARD, `to:tretry:${c.id}`);
    for (const tm of [blue, purple]) {
      const v = chans[tm.voiceId];
      check(v.parentId === 'VOICECAT' && chans[tm.textId].parentId === tm.categoryId, `${tm.name}: voice not in the shared category, or chat moved`);
      check(v.overwrites.some((o) => o.id === 'G' && o.allow?.ViewChannel === true && o.allow?.Connect === false), `${tm.name}: voice not visible-but-locked for everyone`);
      check(v.overwrites.some((o) => o.id === tm.roleId && o.allow?.Connect), `${tm.name}: team can't join its voice`);
      check(!chans[tm.textId].overwrites.some((o) => o.id === 'G' && o.allow?.ViewChannel), `${tm.name}: team chat became public`);
    }
    check(chans.ANNOUNCE.sent.length === 1 && created.filter((x) => x.kind === 'channel').length === chansAfterLegacy, 'moving voice channels made new channels');
    // removing the setting puts them back in each team's own category, private again
    await press(BOARD, 'to:setv:teamVoiceCategoryId', { values: [] });
    await press(BOARD, `to:tretry:${c.id}`);
    check(!St.settings('G').teamVoiceCategoryId && chans[blue.voiceId].parentId === blue.categoryId && chans[blue.voiceId].overwrites.at(-1)?.allow?.ViewChannel === false, 'voice channel not moved back / not private again');
    check(/Teams announced/.test(JSON.stringify(Apply.panelMessage('G'))), 'public panel not completed');
    check(require('../src/modules/tryouts/manage').stageOf(c) === 'published', 'published round not in the published stage');
    await press(BOARD, `to:dash:${c.id}`); check(/View Final Teams|Fix Team Roles/.test(txt(BOARD)) && /Archive Round/.test(txt(BOARD)), 'published dashboard actions missing');
    // 🎮 Games: every running round side by side + one game in depth; the panel status lists every round
    await press(BOARD, 'to:games'); check(/Games Overview/.test(txt(BOARD)), 'games overview did not open');
    await press(BOARD, 'to:gamepick', { values: [c.id] });
    check(/In Depth/.test(txt(BOARD)) && /Main roles/i.test(txt(BOARD)) && /Ranks/.test(txt(BOARD)), 'game in depth did not open');
    await press(MGR, `to:game:${c.id}`); check(/In Depth/.test(txt(MGR)), 'manager could not open the game in depth');

    report.push('teams: drafts private ✓ · no player on two teams ✓ · competitive-only blocked until agreed ✓ · captains, subs, roles ✓ · only admins publish ✓ · failed onboarding → no announcement, retry without duplicates ✓ · roles, channels, welcome, announcement, private results ✓ · shared voice category: visible to all, team-only to join ✓');
  });

  await step('test mode', async () => {
    const dmsBefore = JSON.stringify(Object.keys(dms));
    await press(MGR, 'to:newtest'); modalOf(MGR);
    await submitModal(MGR, 'to:m:newtest', {}, { game: ['val'], size: ['20'] });
    const t = St.campaigns('G').find((x) => x.test);
    check(t && Object.keys(t.apps).length === 20 && Object.keys(t.apps).every(St.isFake), 'test round not filled with fake applicants');
    check(!JSON.stringify(Apply.panelMessage('G')).includes(t.name), 'test round on the public panel');
    await press(MGR, `to:test:${t.id}`); check(/Test Tools/.test(txt(MGR)), 'test tools did not open');
    await press(MGR, `to:tqs:${t.id}`);
    const ts = Object.values(t.sessions)[0];
    await require('../src/modules/tryouts/events').tick(client); check(!Object.keys(t.dayEvents ?? {}).length, 'a test round got a server event');
    check(ts && Object.values(ts.invites).some((v) => v.status === 'confirmed') && Object.values(ts.invites).every((v) => v.dm === 'test'), 'quick session / auto answers wrong');
    // the manager applies to the test round themselves from the preview
    await press(MGR, `to:preview:${t.id}`); check(last[MGR].flags & 32768, 'preview is not the real panel layout');
    await press(MGR, `to:apply:${t.id}`); check(/application/i.test(JSON.stringify(modalOf(MGR))), 'manager could not apply to the test round');
    await press(MEMBER, `to:apply:${t.id}`); check(/test round/.test(txt(MEMBER)), 'a member could open a test round');
    await press(MGR, `to:sstart:${t.id}:${ts.id}`);
    await press(MGR, `to:tcin:${t.id}`);
    await press(MGR, `to:gnew:${t.id}:${ts.id}`);
    const tg = Object.values(ts.games)[0];
    const fakes = Object.keys(ts.checkedIn);
    const slots = require(S + 'modules/tryouts/games').GAMES.val.slots;
    for (let k = 0; k < 10 && k < fakes.length; k++) { await press(MGR, `to:gslot:${t.id}:${ts.id}:${tg.no}`, { values: [`${k < 5 ? 0 : 1}:${slots[k % 5].id}`] }); await press(MGR, `to:gpl:${t.id}:${ts.id}:${tg.no}`, { values: [fakes[k]] }); }
    await press(MGR, `to:gpub:${t.id}:${ts.id}:${tg.no}`);
    const card = chans[ts.channels.textId].sent.at(-1);
    check(tg.status === 'published' && !(card.allowed_mentions?.users ?? []).length, 'fake players were pinged');
    await press(MGR, `to:gmove:${t.id}:${ts.id}:${tg.no}`); check(/test players skipped/.test(txt(MGR)), 'fake players were moved');
    await press(MGR, `to:gdone:${t.id}:${ts.id}:${tg.no}`);
    await press(MGR, `to:tnew:${t.id}`);
    await submitModal(MGR, `to:m:tnew:${t.id}`, { name: 'Test Team' }, { track: ['competitive'] });
    const tt = Object.values(t.teams)[0];
    await press(MGR, `to:tadd:${t.id}:${tt.id}`, { values: fakes.slice(0, 5) });
    // link the club's existing team category + chat + role: reused, never duplicated, never deleted
    chans.EXCAT = mkCh('EXCAT', { name: 'VALORANT MAIN', type: 4 }); chans.EXTXT = mkCh('EXTXT', { name: 'val-main', type: 0, parent: 'EXCAT' });
    roles.set('EXROLE', { id: 'EXROLE', name: 'Valorant Main' }); roles.set('ADMINR', { id: 'ADMINR', name: 'Admins', permissions: { has: (p) => p === PF.Administrator } });
    await press(MGR, `to:tlinkset:${t.id}:${tt.id}:category`, { values: ['EXCAT'] }); check(!tt.linked?.category, 'a manager (not admin) could link');
    await press(BOARD, `to:tlinkset:${t.id}:${tt.id}:category`, { values: ['EXTXT'] }); check(!tt.linked?.category && /isn't a category/.test(txt(BOARD)), 'a text channel was accepted as a category');
    await press(BOARD, `to:tlinkset:${t.id}:${tt.id}:role`, { values: ['ADMINR'] }); check(!tt.linked?.role, 'an admin role was accepted as a team role');
    await press(BOARD, `to:tlinkset:${t.id}:${tt.id}:role`, { values: ['MGRROLE'] }); check(!tt.linked?.role, 'a staff role was accepted as a team role');
    await press(BOARD, `to:tlinkset:${t.id}:${tt.id}:category`, { values: ['EXCAT'] });
    await press(BOARD, `to:tlinkset:${t.id}:${tt.id}:text`, { values: ['EXTXT'] });
    await press(BOARD, `to:tlinkset:${t.id}:${tt.id}:role`, { values: ['EXROLE'] });
    check(tt.linked.category && tt.linked.text && tt.linked.role && tt.categoryId === 'EXCAT' && /Linked/.test(txt(BOARD)), 'linking failed');
    const exOverwrites = chans.EXCAT.overwrites.length;
    await press(BOARD, `to:tpubyes:${t.id}`);
    check(tt.categoryId === 'EXCAT' && tt.textId === 'EXTXT' && tt.roleId === 'EXROLE', 'linked items were replaced');
    check(chans[tt.voiceId]?.parentId === 'EXCAT', 'the missing voice channel was not made inside the linked category');
    check(!created.some((x) => x.kind === 'channel' && /Test Team/.test(x.name) && chans[x.id]?.type === 4), 'a new category was made although one was linked');
    check(!chans.EXCAT.overwrites.some((o) => o.id === 'G' && (o.deny ?? []).length) && chans.EXCAT.overwrites.length >= exOverwrites, 'existing access to the linked category was taken away');
    check(t.announcement.publishedAt && chans.STAFF.sent.some((b) => /TEST/.test(JSON.stringify(b)) && /Meet the Valorant Teams/.test(JSON.stringify(b))), 'test announcement not in the managers\' channel');
    check(chans.ANNOUNCE.sent.length === 1, 'test announcement went to the public channel');
    check(JSON.stringify(Object.keys(dms)) === dmsBefore, 'a fake applicant got a DM');
    const madeIds = [ts.channels.textId, ts.channels.waitingId, tt.textId, tt.voiceId].filter(Boolean);
    const roleId = tt.roleId;
    check(madeIds.every((id) => chans[id]) && chans[tt.voiceId].name.startsWith('🔊 Test'), 'test channels not marked');
    await press(MGR, `to:tcleanyes:${t.id}`);
    check(!St.campaign('G', t.id) && madeIds.filter((id) => id !== 'EXTXT').every((id) => !chans[id]), 'clean-up left something behind');
    check(chans.EXCAT && chans.EXTXT && roles.has('EXROLE') && roleId === 'EXROLE', 'clean-up deleted a linked (real) category, channel or role');
    check(camp(c.id) && chans[camp(c.id).teams.t1.textId], 'clean-up touched the real round');
    report.push('test mode: fake applicants, quick session, auto answers ✓ · never on the public panel, no DMs, no pings, no moves ✓ · announcement only in the managers\' channel ✓ · clean-up removes everything it made and nothing else ✓');
  });

  await step('archive + data retention', async () => {
    await press(MGR, `to:carch:${c.id}`); check(c.status !== 'archived', 'a manager could archive');
    await press(BOARD, `to:carch:${c.id}`); check(camp(c.id).status === 'archived', 'archive failed');
    await press(BOARD, `to:cpurgeyes:${c.id}`);
    const cc = camp(c.id);
    check(cc.purged && !cc.apps[P(1)].notes && !cc.apps[P(1)].account.riotId && cc.teams.t1.members.length, 'personal data not removed or rosters lost');
    await press(BOARD, `to:ccopy:${c.id}`);
    check(St.campaigns('G').some((x) => x.id !== c.id && x.requirements === cc.requirements && !Object.keys(x.apps).length), 'copy as template failed');
    report.push('records: archive (admins) ✓ · delete personal data keeps rosters ✓ · copy as a new round ✓');
  });

  // ── Crawler: every button and menu shown above, pressed by a member, a manager of another game, a manager and an admin.
  // Nothing may crash and every click must be answered (otherwise Discord shows "This interaction failed").
  await step('crawl', async () => {
    const modulesAll = require(S + 'modules');
    let pressed = 0; const crashed = []; const silent = [];
    for (const who of [MEMBER, CSM, MGR, BOARD]) {
      const done = new Set();
      for (let round = 0; round < (who === BOARD ? 2 : 1); round++) {
        for (const [id, c] of [...SEEN]) {
          if (done.has(id) || c.style === 5) continue;
          done.add(id);
          const m = modulesAll.find((x) => x.prefix === id.split(':')[0]);
          if (!m) { errors.push(`crawl: ${id} belongs to no module`); continue; }
          const extra = { customId: id, isButton: () => c.type === 2, isAnySelectMenu: () => c.type !== 2, isModalSubmit: () => false, isStringSelectMenu: () => c.type === 3, isUserSelectMenu: () => c.type === 5, isRoleSelectMenu: () => c.type === 6, isChannelSelectMenu: () => c.type === 8 };
          if (c.type === 3) extra.values = [c.options?.find((o) => !o.default)?.value ?? c.options?.[0]?.value].filter(Boolean);
          if (c.type === 5) { extra.values = [P(3)]; extra.users = new Map([[P(3), { id: P(3), bot: false, username: P(3) }]]); extra.users.first = () => extra.users.values().next().value; }
          if (c.type === 6 || c.type === 8) { extra.values = ['X1']; }
          const it = I(who, extra);
          let answered = false;
          for (const k of ['reply', 'update', 'deferReply', 'deferUpdate', 'showModal', 'editReply']) { const f = it[k] ?? (async function () { this.deferred = true; }); it[k] = async function (...a) { answered = true; return f.apply(this, a); }; }
          const n0 = errors.length;
          let bad = false;
          try { await Promise.race([m.onButton(it), new Promise((_, rej) => setTimeout(() => rej(new Error('took longer than 4 s')), 4000))]); } catch (e) { bad = true; crashed.push(`${id} (as ${who}): ${String(e?.message ?? e).split('\n')[0]}`); }
          pressed++;
          if (!answered && !bad) silent.push(`${id} (as ${who})`);
          for (const e of errors.splice(n0)) errors.push(`crawl ${id} (as ${who}): ${e}`);
        }
      }
    }
    for (const x of crashed) errors.push(`crawl: pressing ${x}`);
    for (const x of silent) errors.push(`crawl: ${x} gave no answer (Discord would say "This interaction failed")`);
    report.push(`crawler: ${pressed} presses by a member, another game's manager, a manager and an admin · ${crashed.length} crashed · ${silent.length} unanswered`);
  });
  await step('crawl-forms', async () => {
    const modulesAll = require(S + 'modules');
    let sent = 0; const crashed = []; const silent = [];
    const inputs = (j) => { const out = []; const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk); if (x.custom_id && [3, 4, 5].includes(x.type)) out.push(x); for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v); }; walk(j.components); return out; };
    for (const who of [MEMBER, MGR, BOARD]) for (const [id, j] of [...MODALS]) {
      const m = modulesAll.find((x) => x.prefix === id.split(':')[0]);
      if (!m?.onModal) continue;
      for (const kind of ['nonsense', 'empty', 'long']) {
        const vals = {}; const sel = {};
        for (const x of inputs(j)) {
          if (x.type === 4) vals[x.custom_id] = kind === 'empty' ? '' : kind === 'long' ? '=1+1 '.repeat(Math.ceil((x.max_length ?? 4000) / 5)).slice(0, x.max_length ?? 4000) : 'zz?! -5';
          else sel[x.custom_id] = kind === 'empty' ? [] : [x.options?.[0]?.value].filter(Boolean);
        }
        const flds = { getTextInputValue: (k) => { if (!(k in vals)) throw new Error(`no field ${k}`); return vals[k]; }, getStringSelectValues: (k) => sel[k] ?? [], getSelectedUsers: () => null, getUploadedFiles: () => null };
        const it = I(who, { customId: id, fields: flds, isModalSubmit: () => true, isButton: () => false, isAnySelectMenu: () => false });
        let answered = false;
        for (const k of ['reply', 'update', 'deferReply', 'deferUpdate', 'showModal', 'editReply']) { const f = it[k] ?? (async function () { this.deferred = true; }); it[k] = async function (...a) { answered = true; return f.apply(this, a); }; }
        const n0 = errors.length; let bad = false;
        try { await Promise.race([m.onModal(it), new Promise((_, rej) => setTimeout(() => rej(new Error('took longer than 4 s')), 4000))]); } catch (e) { bad = true; crashed.push(`${id} (${kind}, as ${who}): ${String(e?.message ?? e).split('\n')[0]}`); }
        sent++;
        if (!answered && !bad) silent.push(`${id} (${kind}, as ${who})`);
        for (const e of errors.splice(n0)) errors.push(`crawl form ${id} (${kind}, as ${who}): ${e}`);
      }
    }
    for (const x of crashed) errors.push(`crawl: form ${x}`);
    for (const x of silent) errors.push(`crawl: form ${x} gave no answer`);
    report.push(`forms: ${MODALS.size} forms sent back ${sent} times (nonsense, empty, over-long; member, manager, admin) · ${crashed.length} crashed · ${silent.length} unanswered`);
  });

  await new Promise((r) => setTimeout(r, 2200)); // let bundled panel refreshes run (they must not error either)
  out(report.join('\n'));
  out('ERRORS:', errors.length ? '\n' + [...new Set(errors)].join('\n') : 'none');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { out('CRASH', e.stack); process.exit(1); });
