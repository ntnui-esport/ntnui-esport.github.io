// ═══ Team Check-In: the whole flow against a fake Discord ═══
// Run with:  node tests/checkin-sim.js     (temporary data folder — never touches data/)
// Covers: permissions, the start wizard (known teams pre-picked, game guess + fix, deadline, DMs, overview channel),
// asking (team chats + DMs, closed DMs), answering in the team chat and in DMs, notes, people not on the team,
// players on two teams, the live overview (all five games, limits, splitting), the board setting an answer,
// reminders (manual + automatic, only to those without an answer), team member changes, closing at the deadline,
// reopening, the spreadsheet export, test mode (no DMs or pings to fake players, clean-up) and the Board Panel row.
const os = require('os');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-checkin-'));
process.env.BOT_DATA_DIR = TMP;

const errors = []; const report = [];
console.error = (...a) => errors.push(a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 600));
console.warn = () => {};
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));

const S = path.join(ROOT, 'src') + '/';
const store = require(S + 'store'); store.load(); { const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id} (Discord would refuse the message)`); }
const { MessagePayload, PermissionFlagsBits: PF } = require(path.join(ROOT, 'node_modules/discord.js'));
const checkin = require(S + 'modules/checkin');
const St = require(S + 'modules/checkin/state');
const Send = require(S + 'modules/checkin/send');
const R = require(S + 'modules/checkin/render');
const board = require(S + 'modules/board');
const modules = require(S + 'modules');
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 5).join(' | ')); } };

// ── Render like Discord and check its limits ──
const render = (p) => { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); return mp.body; };
const count = (cs) => (cs ?? []).reduce((n, c) => n + 1 + count(c.components) + (c.accessory ? 1 : 0) , 0);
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
  if (b.flags & 32768) { if (count(b.components) > 40) errors.push(`${where}: ${count(b.components)} components`); }
  const total = (b.embeds ?? []).reduce((n, e) => n + (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.fields ?? []).reduce((m, f) => m + f.name.length + f.value.length, 0), 0);
  if (total > 6000) errors.push(`${where}: ${total} characters in embeds`);
  if ((b.embeds ?? []).length > 10) errors.push(`${where}: ${(b.embeds ?? []).length} embeds`);
  for (const e of b.embeds ?? []) {
    if ((e.description ?? '').length > 4096) errors.push(`${where}: description too long`);
    if ((e.title ?? '').length > 256) errors.push(`${where}: title too long`);
    if ((e.fields ?? []).length > 25) errors.push(`${where}: too many fields`);
    for (const f of e.fields ?? []) if (f.value.length > 1024 || !f.value.length || f.name.length > 256) errors.push(`${where}: field "${f.name}" ${f.value.length} chars`);
  }
  const rows = (cs) => (cs ?? []).forEach((r) => {
    if (r.type === 1 && r.components.length > 5) errors.push(`${where}: >5 in a row`);
    if (r.type === 1) for (const c of r.components) {
      if (c.type === 3 && (c.options?.length > 25 || !c.options?.length)) errors.push(`${where}: select with ${c.options?.length} options`);
      if ((c.custom_id ?? '').length > 100) errors.push(`${where}: custom id too long ${c.custom_id}`);
      if ((c.label ?? '').length > 80) errors.push(`${where}: label too long ${c.label}`);
      if (c.type === 2 && c.style !== 5 && !c.custom_id) errors.push(`${where}: button without id`);
    }
    if (r.type === 17) rows(r.components);
    if (r.type === 9 && r.accessory?.custom_id?.length > 100) errors.push(`${where}: custom id too long`);
  });
  rows(b.components);
  if (!(b.flags & 32768) && (b.components ?? []).length > 5) errors.push(`${where}: ${(b.components ?? []).length} rows`);
  // every custom id must have an owner
  const ids = JSON.stringify(b).match(/"custom_id":"[^"]+"/g) ?? [];
  for (const m of ids) { const id = m.slice(13, -1); const prefix = id.split(':')[0]; if (!modules.some((x) => x.prefix === prefix)) errors.push(`${where}: no module for ${id}`); }
};
const modalLimits = (m) => {
  const j = m.toJSON();
  if (j.components.length > 5) errors.push(`modal ${j.custom_id}: ${j.components.length} fields`);
  if (j.title.length > 45) errors.push(`modal ${j.custom_id}: title too long`);
  for (const c of j.components) if ((c.label ?? '').length > 45) errors.push(`modal ${j.custom_id}: label too long "${c.label}"`);
  return j;
};

// ── Fake Discord ──
let n = 0;
const chans = {}; const roles = new Map(); const memberRoles = {}; const dms = {}; const closedDms = new Set(); const deleted = [];
const mkCh = (id) => {
  const ch = { id, guildId: 'G', name: id, sent: [], edits: [], toString: () => `<#${id}>`,
    send: async (p) => { const b = render(p); limits(`send→${id}`, b); ch.sent.push(b); return { id: 'm' + (++n), channelId: id }; },
    messages: { edit: async (mid, p) => { const b = render(p); limits(`edit→${id}`, b); ch.edits.push({ mid, b }); return { id: mid }; }, delete: async (mid) => { deleted.push(mid); } } };
  return ch;
};
for (const id of ['BOARDCH', 'LOLCH', 'VALCH', 'CSCH', 'TESTCH', 'OTHERCH']) chans[id] = mkCh(id);
const names = {};
const member = (u) => ({ id: u, displayName: names[u] ?? u, user: { id: u, username: u, bot: u === 'BOTUSER' }, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: () => false } });
const mkRole = (id, name) => { roles.set(id, { id, name, get members() { return new Map(Object.keys(memberRoles).filter((u) => memberRoles[u].includes(id)).map((u) => [u, member(u)])); } }); };
const guild = { id: 'G', name: 'NTNUI E-Sport',
  roles: { cache: { get: (id) => roles.get(id) }, fetch: async (id) => roles.get(id) ?? null },
  members: { fetch: async (u) => member(u) } };
const users = {};
// like production: the bot runs with the Server Members intent (1.8.0 only takes people off a team when it has it)
const client = { user: { id: 'BOT' }, options: { intents: { has: (bit) => bit === require(path.join(ROOT, 'node_modules/discord.js')).GatewayIntentBits.GuildMembers } }, channels: { fetch: async (id) => { if (!chans[id]) throw new Error('Unknown Channel'); return chans[id]; } }, guilds: { fetch: async () => guild },
  users: { fetch: async (id) => (users[id] ??= { id, send: async (p) => { if (closedDms.has(id)) throw new Error('Cannot send messages to this user'); const b = render(p); limits('DM→' + id, b); (dms[id] ??= []).push(b); return { id: 'dm' + (++n) }; } }) } };

const last = {};
const BOARD = 'BOARD1'; const MEMBER = 'M1';
const perms = { [BOARD]: (p) => BigInt(p) === PF.ManageGuild };
const I = (u, x = {}) => ({ guildId: x.dm ? null : 'G', guild, client, user: { id: u, username: u, globalName: u }, inGuild: () => !x.dm,
  member: x.dm ? null : { displayName: names[u] ?? u, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])) }, permissions: { has: (p) => Boolean(perms[u]?.(p)) } },
  channel: chans.BOARDCH, channelId: 'BOARDCH', message: { flags: { has: () => true } }, deferred: false, replied: false,
  isButton: () => true, isFromMessage: () => true,
  reply: async function (p) { const b = render(p); limits(`reply ${x.customId ?? ''}`, b); this.replied = true; last[u] = b; return {}; },
  editReply: async function (p) { const b = render(p); limits(`editReply ${x.customId ?? ''}`, b); last[u] = b; },
  update: async function (p) { const b = render(p); limits(`update ${x.customId ?? ''}`, b); last[u] = b; },
  deferUpdate: async function () { this.deferred = true; },
  showModal: async (m) => { last[u + ':modal'] = modalLimits(m); }, ...x });
const txt = (u) => JSON.stringify(last[u] ?? {}).replace(/\\n/g, ' ');
const press = async (u, customId, x = {}) => { last[u] = null; await checkin.onButton(I(u, { customId, ...x })); return txt(u); };
const submitModal = async (u, customId, map, x = {}) => {
  last[u] = null;
  const fields = { getTextInputValue: (k) => { if (!(k in map)) throw new Error('no ' + k); return map[k]; } };
  await checkin.onModal(I(u, { customId, fields, ...x }));
  return txt(u);
};
const g = () => store.guild('G');
const idsIn = (u, prefix) => (txt(u).match(new RegExp(`${prefix}[^"]*`, 'g')) ?? []);

(async () => {
  // Teams: two League teams, one Valorant, one CS2 (known from Tryouts), one Overwatch and one Deadlock picked by hand
  mkRole('RLOL1', 'LoL Academy'); mkRole('RLOL2', 'NTNUI League Black'); mkRole('RVAL', 'Valorant Purple'); mkRole('RCS', 'CS2 Main'); mkRole('ROW', 'Overwatch Casual'); mkRole('RDL', 'Deadlock Squad'); mkRole('RX', 'Rocket Crew');
  const P = (k) => `30000000000000${String(k).padStart(4, '0')}`;
  const put = (role, from, to) => { for (let k = from; k <= to; k++) { (memberRoles[P(k)] ??= []).push(role); names[P(k)] = `Player${k}`; } };
  put('RLOL1', 1, 6); put('RLOL2', 7, 11); put('RVAL', 12, 16); put('RCS', 17, 21); put('ROW', 22, 26); put('RDL', 27, 32);
  memberRoles[P(1)].push('RVAL'); // P1 is on two teams
  memberRoles.BOTUSER = ['RLOL1']; // bots are never asked
  closedDms.add(P(3));
  g().aktiv = { settings: {}, shifts: {}, teams: {}, archive: [], teamRoles: { RLOL1: { channelId: 'LOLCH' }, RLOL2: { channelId: 'LOLCH' }, RVAL: { channelId: 'VALCH' } } };
  g().recruitment = { settings: {}, campaigns: { c1: { id: 'c1', game: 'cs2', teams: { t1: { roleId: 'RCS', textId: 'CSCH' } } }, c2: { id: 'c2', game: 'lol', test: true, teams: { t1: { roleId: 'RFAKE', textId: 'X' } } } } };
  g().board = { warnings: {}, panelChannelId: 'BOARDCH' };

  await step('permissions + panel', async () => {
    check(/Only the board/.test(await press(MEMBER, 'ci:home')), 'a member could open Team Check-In');
    check(/Only the board/.test(await press(MEMBER, 'ci:new')), 'a member could start a check-in');
    check(/Team Check-In/.test(await press(BOARD, 'ci:home')), 'board could not open the home screen');
    const bp = render(board.panelMessage('G'));
    limits('board panel', bp);
    check(/ci:home/.test(JSON.stringify(bp)), 'Board Panel has no Team Check-In row');
    report.push('permissions: board only ✓ · Board Panel row (within Discord\'s 40-component limit) ✓');
  });

  let tok;
  await step('start wizard', async () => {
    await press(BOARD, 'ci:new');
    tok = idsIn(BOARD, 'ci:wroles:')[0]?.split(':')[2];
    const t = txt(BOARD);
    check(tok, 'no role picker');
    check(/RLOL1/.test(t) && /RVAL/.test(t) && /RCS/.test(t) && !/RFAKE/.test(t), 'known teams not pre-picked (or test teams were)');
    await press(BOARD, `ci:wroles:${tok}`, { values: ['RLOL1', 'RLOL2', 'RVAL', 'RCS', 'ROW', 'RDL', 'RX'] });
    await press(BOARD, `ci:wnext:${tok}`);
    let s = txt(BOARD);
    check(/Step 2 of 2/.test(s) && /33 players|32 players/.test(s), `check screen wrong: ${s.slice(0, 300)}`);
    check(/no team chat, DMs only/.test(s), 'teams without chat not flagged');
    check(/Nobody has/.test(s), 'empty role not flagged');
    check(/BOARDCH/.test(s), 'overview channel not defaulted to the board channel');
    const d = require(S + 'modules/checkin/manage')._drafts.get(tok);
    check(d.games.RLOL1 === 'lol' && d.games.RLOL2 === 'lol' && d.games.RVAL === 'val' && d.games.RCS === 'cs2' && d.games.ROW === 'ow' && d.games.RDL === 'deadlock' && d.games.RX === 'other', `games guessed wrong ${JSON.stringify(d.games)}`);
    await press(BOARD, `ci:wfix:${tok}`, { values: ['RX'] });
    check(/Which Game/.test(txt(BOARD)), 'fix game screen missing');
    await press(BOARD, `ci:wgame:${tok}:RX:other`);
    await press(BOARD, `ci:wroles:${tok}`, { values: ['RLOL1', 'RLOL2', 'RVAL', 'RCS', 'ROW', 'RDL'] }); // drop the empty team
    await press(BOARD, `ci:wnext:${tok}`);
    await press(BOARD, `ci:wedit:${tok}`); check(last[`${BOARD}:modal`]?.custom_id === `ci:m:wedit:${tok}`, 'edit form missing');
    s = await submitModal(BOARD, `ci:m:wedit:${tok}`, { name: 'Spring 2027', when: 'banana', intro: 'Tryouts for new players start in January.' });
    check(/couldn't read that deadline/.test(s), 'bad deadline accepted');
    s = await submitModal(BOARD, `ci:m:wedit:${tok}`, { name: 'Spring 2027', when: '5', intro: 'Tryouts for new players start in January.' });
    check(/Spring 2027/.test(s) && /Tryouts for new players/.test(s), 'name / message not saved');
    await press(BOARD, `ci:wdm:${tok}`); check(/DMs: Off/.test(txt(BOARD)), 'DM toggle failed'); await press(BOARD, `ci:wdm:${tok}`);
    await press(BOARD, `ci:wov:${tok}`, { values: ['BOARDCH'] });
    check(/Step 2 of 2/.test(txt(BOARD)), 'overview channel pick failed');
    report.push('wizard: known teams pre-picked (aktivHverdag + Tryouts, not test teams) ✓ · games guessed for all five + fix ✓ · empty roles and missing chats flagged ✓ · name, deadline, message, DMs, overview channel ✓');
  });

  let x;
  await step('start: team chats, DMs, overview', async () => {
    const s = await press(BOARD, `ci:wgo:${tok}`);
    x = St.current('G');
    check(x && x.name === 'Spring 2027' && Object.keys(x.teams).length === 6, 'check-in not created');
    check(/check-in started/.test(s), 'no start summary');
    check(/DMs closed/.test(s), 'closed DMs not reported');
    check(!x.teams.RLOL1.players.BOTUSER, 'a bot was added as a player');
    check(chans.LOLCH.sent.length === 2 && chans.VALCH.sent.length === 1 && chans.CSCH.sent.length === 1, 'team chat messages missing');
    const lolMsg = chans.LOLCH.sent[0];
    check(JSON.stringify(lolMsg.allowed_mentions) === JSON.stringify({ roles: ['RLOL1'] }), `team message pings wrong: ${JSON.stringify(lolMsg.allowed_mentions)}`);
    check(/Are You Staying/.test(JSON.stringify(lolMsg)) && /ci:ans:/.test(JSON.stringify(lolMsg)), 'team message has no buttons');
    check(dms[P(1)]?.length === 2, `the player on two teams should get two DMs (got ${dms[P(1)]?.length})`);
    check(dms[P(22)]?.length === 1 && dms[P(28)]?.length === 1, 'teams without a chat got no DMs');
    check(!dms[P(3)] && x.teams.RLOL1.players[P(3)].dm === 'failed', 'closed DM not recorded');
    check(chans.BOARDCH.sent.length >= 1 && /Team Check-In · Spring 2027/.test(JSON.stringify(chans.BOARDCH.sent[0])), 'overview not posted');
    check(/Overwatch/.test(JSON.stringify(chans.BOARDCH.sent)) && /Deadlock/.test(JSON.stringify(chans.BOARDCH.sent)), 'overview misses games');
    check(/Running now/.test(await press(BOARD, 'ci:home')), 'home does not show the running check-in');
    check(/Already Running|already running/.test(await press(BOARD, 'ci:new')), 'could start a second check-in');
    report.push('start: question in every team chat (pings only that team role) ✓ · DMs to everyone, one per team ✓ · closed DMs and teams without chat handled ✓ · overview posted with all five games ✓ · one check-in at a time ✓');
  });

  await step('answers', async () => {
    let s = await press(P(1), `ci:ans:${x.id}:RLOL1:stay`);
    check(x.teams.RLOL1.players[P(1)].answer === 'stay' && /staying/.test(s), 'team chat answer failed');
    s = await press(P(12), `ci:ans:${x.id}:RLOL1:stay`);
    check(/Not Your Team/.test(s) && !x.teams.RLOL1.players[P(12)], 'someone from another team could answer');
    // someone who got the role after the start can answer
    memberRoles[P(40)] = ['RLOL2']; names[P(40)] = 'Latecomer';
    await press(P(40), `ci:ans:${x.id}:RLOL2:unsure`);
    check(x.teams.RLOL2.players[P(40)]?.answer === 'unsure', 'a new team member could not answer');
    // change of mind
    await press(P(2), `ci:ans:${x.id}:RLOL1:stay`); await press(P(2), `ci:ans:${x.id}:RLOL1:leave`);
    check(x.teams.RLOL1.players[P(2)].answer === 'leave', 'changing an answer failed');
    await press(P(2), `ci:note:${x.id}:RLOL1`); check(last[`${P(2)}:modal`]?.custom_id === `ci:m:note:${x.id}:RLOL1`, 'note form missing');
    await submitModal(P(2), `ci:m:note:${x.id}:RLOL1`, { note: 'Exchange semester in Spain' });
    check(x.teams.RLOL1.players[P(2)].note === 'Exchange semester in Spain', 'note not saved');
    // from the DM (P1's Valorant team)
    s = await press(P(1), `ci:dmans:G:${x.id}:RVAL:leave`, { dm: true });
    check(x.teams.RVAL.players[P(1)].answer === 'leave' && x.teams.RLOL1.players[P(1)].answer === 'stay', 'two teams got mixed up');
    check(/Your answer/.test(s) && /Leaving/.test(s), 'DM did not update with the answer');
    await press(P(13), `ci:dmnote:G:${x.id}:RVAL`, { dm: true });
    await submitModal(P(13), `ci:dmnm:G:${x.id}:RVAL`, { note: 'Want a casual team' }, { dm: true });
    check(x.teams.RVAL.players[P(13)].note === 'Want a casual team', 'DM note not saved');
    s = await press(P(12), `ci:dmans:G:${x.id}:RLOL1:stay`, { dm: true });
    check(/not on/.test(s), 'DM answer for a team you are not on was accepted');
    for (let k = 22; k <= 24; k++) await press(P(k), `ci:dmans:G:${x.id}:ROW:stay`, { dm: true });
    await Send.flushRefreshes();
    const lastEdit = chans.LOLCH.edits.at(-1)?.b;
    check(lastEdit && /Staying/.test(JSON.stringify(lastEdit)) && /Player1/.test(JSON.stringify(lastEdit)) === false, 'team message not refreshed');
    const ov = JSON.stringify(chans.BOARDCH.edits.filter((e) => /Team Check-In ·/.test(JSON.stringify(e.b))).at(-1)?.b ?? {});
    check(/📝/.test(ov) && !/Exchange semester/.test(ov), 'posted overview shows note text (should only mark it)');
    check(/✅ \*\*4\*\* staying · ❌ \*\*2\*\* leaving · ❔ \*\*1\*\* not sure/.test(ov), `overview counts wrong: ${ov.slice(0, 300)}`);
    report.push('answers: team chat + DM, change of mind, notes (private) ✓ · other teams can\'t answer ✓ · new team members can ✓ · two teams answered separately ✓ · team message + overview refresh ✓');
  });

  await step('board screens', async () => {
    let s = await press(BOARD, `ci:run:${x.id}`);
    check(/Spring 2027/.test(s) && /ci:remind/.test(s), 'check-in screen wrong');
    s = await press(BOARD, `ci:ov:${x.id}`);
    check(/Exchange semester in Spain/.test(s), 'private overview has no notes');
    s = await press(BOARD, `ci:ovpick:${x.id}`, { values: ['val'] });
    check(/Valorant/.test(s) && !/Overwatch Casual/.test(s), 'game filter failed');
    // set someone's answer
    await press(BOARD, `ci:setu:${x.id}`, { values: [P(5)] });
    await press(BOARD, `ci:seta:${x.id}:RLOL1:${P(5)}:unsure`);
    check(x.teams.RLOL1.players[P(5)].answer === 'unsure' && x.teams.RLOL1.players[P(5)].by === BOARD, 'board could not set an answer');
    await press(BOARD, `ci:setu:${x.id}`, { values: [P(99)] });
    check(/isn't on any team/.test(txt(BOARD)), 'unknown player not handled');
    await press(BOARD, `ci:setadd:${x.id}:${P(99)}`, { values: ['ROW'] });
    check(x.teams.ROW.players[P(99)], 'could not add someone to a team');
    // export
    await press(BOARD, `ci:csv:${x.id}`);
    const file = last[BOARD];
    check(file && /Spring 2027/.test(JSON.stringify(file)), 'export reply missing');
    const csv = R.csv(x).attachment.toString('utf8');
    check(/Game,Team,Player/.test(csv) && /Exchange semester in Spain/.test(csv) && csv.split('\r\n').length > 30, 'spreadsheet content wrong');
    report.push('board: check-in screen, private overview with notes, per-game filter ✓ · set / add someone\'s answer ✓ · spreadsheet export ✓');
  });

  await step('reminders + member changes', async () => {
    const before = dms[P(4)]?.length ?? 0;
    const stayedBefore = dms[P(1)]?.length;
    await press(BOARD, `ci:remind:${x.id}`);
    check(/Reminded/.test(txt(BOARD)), 'manual reminder failed');
    check((dms[P(4)]?.length ?? 0) === before + 1, 'someone without an answer got no reminder');
    check(dms[P(1)].length === stayedBefore, 'someone who answered was reminded');
    const ping = chans.LOLCH.sent.find((b) => /⏰/.test(b.content ?? ''));
    check(ping && ping.allowed_mentions.users.includes(P(4)) && !ping.allowed_mentions.users.includes(P(1)), 'team chat reminder pings wrong people');
    check(/Remind Again/.test(await press(BOARD, `ci:remind:${x.id}`)), 'no warning before a second reminder within an hour');
    // automatic reminders: 3 days before the deadline
    x.createdAt = Date.now() - 4 * 86_400_000; x.deadline = Date.now() + 71 * 3_600_000;
    const b2 = dms[P(4)].length;
    await Send.tick(client);
    check(x.reminders['72h'] && dms[P(4)].length === b2 + 1, 'automatic reminder not sent');
    await Send.tick(client);
    check(dms[P(4)].length === b2 + 1, 'automatic reminder sent twice');
    // someone leaves a team role, someone joins
    memberRoles[P(6)] = []; memberRoles[P(41)] = ['RCS']; names[P(41)] = 'NewCS';
    await press(BOARD, `ci:sync:${x.id}`);
    check(x.teams.RLOL1.players[P(6)].gone && x.teams.RCS.players[P(41)] && dms[P(41)]?.length === 1, 'member changes not picked up');
    check(/New on a team/.test(txt(BOARD)) && /No longer/.test(txt(BOARD)), 'member changes not reported');
    report.push('reminders: only to those without an answer (DM + one team chat ping) ✓ · warning before reminding twice ✓ · automatic 3-day reminder once ✓ · team member changes ✓');
  });

  await step('deadline, close, reopen', async () => {
    x.deadline = Date.now() - 1000;
    await Send.tick(client);
    check(x.status === 'closed', 'not closed at the deadline');
    const lol = JSON.stringify(chans.LOLCH.edits.at(-1).b);
    check(/closed/.test(lol) && /"disabled":true/.test(lol), 'team message not closed');
    let s = await press(P(4), `ci:ans:${x.id}:RLOL1:stay`);
    check(/Closed/.test(s) && !x.teams.RLOL1.players[P(4)].answer, 'answer accepted after closing');
    s = await submitModal(BOARD, `ci:m:dl:${x.id}`, { when: '3' });
    check(x.status === 'open' && x.deadline > Date.now() && /Now closes/.test(s), 'reopen failed');
    await press(BOARD, `ci:closeyes:${x.id}`);
    check(x.status === 'closed' && /Final count/.test(txt(BOARD)), 'close now failed');
    check(/Earlier Check-Ins/.test(await press(BOARD, 'ci:home')), 'earlier check-ins not offered');
    s = await press(BOARD, 'ci:pastpick', { values: [x.id] });
    check(/Spring 2027/.test(s), 'earlier check-in did not open');
    report.push('deadline: closes by itself, buttons off, no late answers ✓ · reopen with a new deadline ✓ · close now ✓ · earlier check-ins ✓');
  });

  await step('big club: overview splits over several messages', async () => {
    const y = St.newRun('G', { name: 'Big', deadline: Date.now() + 86_400_000, overviewChannelId: 'OTHERCH', test: true });
    for (let t = 0; t < 30; t++) {
      const players = {};
      for (let k = 0; k < 9; k++) players[`4000000000000${String(t * 10 + k).padStart(5, '0')}`] = { name: `P${t}-${k}`, answer: ['stay', 'leave', 'unsure', null][k % 4], note: k % 3 ? null : 'x'.repeat(250) };
      y.teams[`T${t}`] = { key: `T${t}`, roleId: `RR${t}`, name: `Team number ${t} with a long name`, game: ['lol', 'val', 'cs2', 'ow', 'deadlock'][t % 5], channelId: null, players };
    }
    await Send.refreshOverviewNow(client, 'G', y);
    check(y.overview.messageIds.length >= 2, 'big overview not split');
    const ov = render(require(S + 'modules/checkin/manage').overviewScreen(I(BOARD), y));
    limits('big private overview', ov);
    const ov2 = render(require(S + 'modules/checkin/manage').overviewScreen(I(BOARD), y, 'lol'));
    limits('big private overview (lol)', ov2);
    delete St.rec('G').runs[y.id];
    report.push('limits: a 30-team overview splits into several messages; private overview stays within Discord limits ✓');
  });

  await step('test mode', async () => {
    const dmsBefore = Object.keys(dms).length;
    const sentBefore = chans.TESTCH.sent.length;
    await press(BOARD, 'ci:test');
    check(/Test Mode/.test(txt(BOARD)), 'test mode screen missing');
    let s = await press(BOARD, 'ci:testch', { values: ['TESTCH'] });
    const t = St.currentTest('G');
    check(t && Object.keys(t.teams).length === 5 && /Test check-in started/.test(s), 'test check-in not created');
    check(Object.values(t.teams).map((z) => z.game).sort().join() === 'cs2,deadlock,lol,ow,val', 'test teams miss a game');
    check(chans.TESTCH.sent.length === sentBefore + 2, `test should post 1 team message + overview (posted ${chans.TESTCH.sent.length - sentBefore})`);
    check(chans.TESTCH.sent.every((b) => !(b.allowed_mentions?.roles ?? []).length && !(b.allowed_mentions?.users ?? []).length), 'test mode pinged someone');
    check(Object.keys(dms).length === dmsBefore + 1 && dms[BOARD]?.length === 1, 'fake players got DMs (or the tester got none)');
    s = await press(BOARD, `ci:tsim:${t.id}`);
    check(/fake player/.test(s) && St.countRun(t).none < St.countRun(t).total, 'simulate answers did nothing');
    await press(BOARD, `ci:dmans:G:${t.id}:test-lol:stay`, { dm: true });
    check(t.teams['test-lol'].players[BOARD].answer === 'stay', 'tester could not answer');
    await press(BOARD, `ci:trem:${t.id}`);
    check(Object.keys(dms).length === dmsBefore + 1, 'a reminder DMed a fake player');
    check(St.current('G') === null, 'a test check-in counts as the real one');
    await press(BOARD, `ci:tend:${t.id}`); check(t.status === 'closed', 'jump to deadline failed');
    s = await press(BOARD, `ci:tcleanyes:${t.id}`);
    check(!St.currentTest('G') && /Test removed/.test(s) && deleted.length >= 2, 'clean-up failed');
    check(St.run('G', x.id), 'clean-up touched the real check-in');
    s = await press(BOARD, `ci:tsim:${x.id}`); check(/only work on test/.test(s), 'test tools worked on a real check-in');
    report.push('test mode: 5 fake teams (all games), tester on one ✓ · no DMs or pings to fakes ✓ · simulate, reminder, deadline ✓ · clean-up removes only the test ✓');
  });

  await step('restart + delete', async () => {
    store.flush();
    const raw = JSON.parse(fs.readFileSync(path.join(TMP, 'db.json'), 'utf8'));
    check(raw.guilds.G.checkin.runs[x.id].teams.RLOL1.players[P(2)].note === 'Exchange semester in Spain', 'answers not saved to disk');
    await press(BOARD, `ci:delyes:${x.id}`);
    check(!St.run('G', x.id), 'delete failed');
    report.push('data: answers saved to disk ✓ · delete ✓');
  });

  await new Promise((r) => setTimeout(r, 1800));
  await Send.flushRefreshes();
  out(report.join('\n'));
  out('ERRORS:', errors.length ? '\n' + [...new Set(errors)].join('\n') : 'none');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { out('CRASH', e.stack); process.exit(1); });
