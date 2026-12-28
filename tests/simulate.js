// ═══ Simulated night: runs every feature of the bot against a fake Discord and counts errors ═══
// Run with:  node tests/simulate.js        (uses a temporary data folder — never touches data/)
// Prints a short report and "ERRORS: none" when everything works.
const os = require('os');
const fs = require('fs');
const { DateTime } = require('luxon');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-sim-'));
process.env.BOT_DATA_DIR = TMP;
process.env.RIOT_API_KEY = 'RGAPI-test';
process.env.HTTP_BACKOFF_MS = '5'; // retries happen fast in tests

const errors = []; const warns = []; const report = []; const headings = new Set();
console.error = (...a) => errors.push(a.map((x) => x?.stack ?? String(x)).join(' ').slice(0, 500));
console.warn = (...a) => warns.push(a.join(' ').slice(0, 200));
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
process.on('unhandledRejection', (e) => errors.push('UNHANDLED ' + (e?.stack ?? e)));
process.on('uncaughtException', (e) => errors.push('UNCAUGHT ' + (e?.stack ?? e)));

// ── Fake internet (Riot, map pictures, avatars) ──
const { PNG } = require(path.join(ROOT, 'node_modules/pngjs'));
const avatar = (() => { const p = new PNG({ width: 128, height: 128 }); p.data.fill(200); return PNG.sync.write(p); })();
let net = 'ok';
let ntnuiDown = false; let ntnuiMembers = [];
const CHAMPS = [['Aatrox', 'Aatrox', ['Fighter'], ['TOP']], ['Ahri', 'Ahri', ['Mage'], ['MIDDLE']], ['Caitlyn', 'Caitlyn', ['Marksman'], ['BOTTOM']], ['JarvanIV', 'Jarvan IV', ['Tank'], ['JUNGLE']],
  ['Kaisa', "Kai'Sa", ['Marksman'], ['BOTTOM']], ['MonkeyKing', 'Wukong', ['Fighter'], ['TOP', 'JUNGLE']], ['Nautilus', 'Nautilus', ['Tank'], ['SUPPORT']], ['Leona', 'Leona', ['Tank', 'Support'], ['SUPPORT']],
  ['Graves', 'Graves', ['Marksman'], ['JUNGLE']], ['Orianna', 'Orianna', ['Mage'], ['MIDDLE']], ['Garen', 'Garen', ['Fighter'], ['TOP']], ['Lux', 'Lux', ['Mage', 'Support'], ['SUPPORT', 'MIDDLE']],
  ['Jinx', 'Jinx', ['Marksman'], ['BOTTOM']], ['LeeSin', 'Lee Sin', ['Fighter'], ['JUNGLE']], ['Syndra', 'Syndra', ['Mage'], ['MIDDLE']], ['Darius', 'Darius', ['Fighter'], ['TOP']],
  ['Thresh', 'Thresh', ['Support'], ['SUPPORT']], ['Ezreal', 'Ezreal', ['Marksman'], ['BOTTOM']], ['Viego', 'Viego', ['Assassin'], ['JUNGLE']], ['Zed', 'Zed', ['Assassin'], ['MIDDLE']],
  ['Ornn', 'Ornn', ['Tank'], ['TOP']], ['Rell', 'Rell', ['Tank'], ['SUPPORT']], ['Ashe', 'Ashe', ['Marksman'], ['BOTTOM']], ['Sejuani', 'Sejuani', ['Tank'], ['JUNGLE']], ['Viktor', 'Viktor', ['Mage'], ['MIDDLE']],
  ['Teemo', 'Teemo', ['Marksman'], null], ['Shen', 'Shen', ['Tank'], ['TOP']], ['Braum', 'Braum', ['Support'], ['SUPPORT']], ['Xayah', 'Xayah', ['Marksman'], ['BOTTOM']], ['Kayn', 'Kayn', ['Fighter'], ['JUNGLE']]];
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (String(url).startsWith('http://127.0.0.1:')) return realFetch(url, opts); // the bot's own draft website
  const j = (s, b) => ({ status: s, json: async () => b, text: async () => JSON.stringify(b), arrayBuffer: async () => avatar });
  if (net === 'down') return j(503, null);
  if (url.includes('avatars')) return j(200, null);
  if (net === '429' && url.includes('riotgames')) return j(429, null);
  if (url.includes('by-riot-id')) { const m = url.match(/by-riot-id\/([^/]+)\/([^/?]+)/); return j(200, { puuid: 'PU' + m[1], gameName: decodeURIComponent(m[1]), tagLine: decodeURIComponent(m[2]) }); }
  if (url.includes('entries/by-puuid')) return j(200, [{ queueType: 'RANKED_SOLO_5x5', tier: 'EMERALD', rank: 'I', leaguePoints: 30, wins: 30, losses: 25 }]);
  if (url.includes('ddragon') && url.endsWith('versions.json')) return j(200, ['99.1.1']);
  if (url.includes('ddragon') && url.endsWith('champion.json')) return j(200, { data: Object.fromEntries(CHAMPS.map(([id, name, tags]) => [id, { id, name, tags, image: { full: id + '.png' } }])) });
  if (url.includes('merakianalytics')) return j(200, Object.fromEntries(CHAMPS.filter((c) => c[3]).map(([id, name, , pos]) => [id, { name, positions: pos }])));
  if (url.includes('ddragon') && url.includes('/img/champion/')) { const k = CHAMPS.findIndex((c) => url.includes('/' + c[0] + '.png')); const p = new PNG({ width: 120, height: 120 }); for (let q = 0; q < p.data.length; q += 4) { p.data[q] = (k * 47) % 255; p.data[q + 1] = (k * 91) % 255; p.data[q + 2] = 160; p.data[q + 3] = 255; } return { status: 200, arrayBuffer: async () => PNG.sync.write(p) }; }
  if (url.includes('valorant-api.com')) return j(200, { data: ['Abyss', 'Ascent', 'Bind', 'Breeze', 'Corrode', 'Fracture', 'Haven', 'Icebox', 'Lotus', 'Pearl', 'Split', 'Summit', 'Sunset'].map((n) => ({ displayName: n, splash: `https://m/${n}.png`, tacticalDescription: 'x' })) });
  if (url.includes('overfast') && url.endsWith('/maps')) return j(200, [{ name: 'Nepal', screenshot: 'https://o/nepal.jpg', location: 'Nepal' }]);
  if (url.includes('overfast')) return j(200, { privacy: 'public', competitive: { pc: { tank: { division: 'gold', tier: 2 } } } });
  if (url.includes('ntnui.test')) { // NTNUI member list (automatic membership checks)
    if (ntnuiDown) return j(503, null);
    if (opts?.headers?.['API-KEY'] !== 'TESTKEY') return j(403, null);
    const all = ntnuiMembers; const p2 = url.includes('page=2');
    return j(200, { results: p2 ? all.slice(2) : all.slice(0, 2), next: p2 ? null : 'https://ntnui.test/members/?page=2' });
  }
  return j(404, null);
};

const S = path.join(ROOT, 'src') + '/';
const store = require(S + 'store'); store.load(); { const B = require(S + 'util/brand'); B.install(); B.onDuplicate = (id) => errors.push(`two buttons share the id ${id} (Discord would refuse the message)`); }
const { MessagePayload } = require(path.join(ROOT, 'node_modules/discord.js'));
const modules = require(S + 'modules');
const MAPS = require(S + 'modules/inhouse/maps');
const mod = (n) => modules.find((m) => m.name === n);
const ih = require(S + 'modules/inhouse'); const fb = mod('feedback'); const vb = mod('volleyball'); const shop = mod('shop'); const board = mod('board');
const step = async (name, fn) => { try { await fn(); } catch (e) { errors.push(`[${name}] ` + (e.stack ?? e).toString().split('\n').slice(0, 4).join(' | ')); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Render exactly like Discord would receive it, and check Discord's limits ──
const MODALS = new Map(); // every form the bot opened (for the crawler)
const SEEN = new Map(); // every button / menu the bot ever showed → its JSON (for the crawler at the end)
const collect = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(collect); if (x.custom_id && x.type !== 4 && !x.disabled && !SEEN.has(x.custom_id)) SEEN.set(x.custom_id, x); for (const v of Object.values(x)) if (v && typeof v === 'object') collect(v); };
const render = (p) => { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); collect(mp.body.components); return mp.body; };
const count = (cs) => (cs ?? []).reduce((n, c) => n + 1 + count(c.components) + (c.accessory ? 1 : 0), 0);
const collectHeadings = (b) => {
  for (const e of b.embeds ?? []) if (e.title) headings.add(e.title);
  const walk = (c) => { if (c?.content) for (const l of c.content.split('\n')) if (/^#{1,3} /.test(l)) headings.add(l); for (const k of ['components']) (c?.[k] ?? []).forEach(walk); if (c?.accessory) walk(c.accessory); };
  (b.components ?? []).forEach(walk);
};
const checkLimits = (where, body) => {
  collectHeadings(body);
  if (body.flags & 32768) { const c = count(body.components); if (c > 40) errors.push(`${where}: ${c} components (Discord max 40)`); if (body.embeds?.length || body.content) errors.push(`${where}: V2 message also has embeds/content`); }
  for (const e of body.embeds ?? []) {
    if ((e.description ?? '').length > 4096) errors.push(`${where}: embed description too long`);
    if ((e.title ?? '').length > 256) errors.push(`${where}: embed title too long`);
    for (const f of e.fields ?? []) if (f.value.length > 1024) errors.push(`${where}: field "${f.name}" too long`);
  }
  if ((body.content ?? '').length > 2000) errors.push(`${where}: content > 2000`);
  const rows = (cs) => (cs ?? []).forEach((r) => { if (r.type === 1 && r.components.length > 5) errors.push(`${where}: >5 buttons in a row`); if (r.type === 17) rows(r.components); });
  rows(body.components);
  // like Discord: every button/menu id in one message must be unique, ids ≤ 100 chars, labels ≤ 80 chars
  const ids = new Set();
  const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk);
    if (x.custom_id && x.type !== undefined && x.type !== 4) { if (ids.has(x.custom_id)) errors.push(`${where}: two components share the id ${x.custom_id} (Discord: Invalid Form Body)`); ids.add(x.custom_id); if (x.custom_id.length > 100) errors.push(`${where}: id longer than 100`); }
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
    for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v); };
  walk(body.components);
  if (JSON.stringify(body).includes('⁠')) errors.push(`${where}: invisible title marker left in the message`);
};

// ── Fake Discord ──
class Coll extends Map { first() { return this.values().next().value; } }
const coll = (arr) => new Coll(arr.map((x) => [x.id, x]));
let n = 0; const sent = {}; const edited = {}; const dms = {}; const roles = new Map();
const mkCh = (id) => ({ id, toString: () => `<#${id}>`, members: new Map(), parentId: 'CAT', type: 0, guild: null,
  threads: { create: async (o) => { const th = getCh('TH' + (++n)); Object.assign(th, { name: o.name, threadType: o.type, archived: false, setArchived: async () => {}, members: { add: async (u) => { (th.added ??= []).push(u); } } }); return th; } },
  send: async (p) => { const b = render(p); checkLimits('send→' + id, b); (sent[id] ??= []).push(b); return { id: 'm' + (++n), channelId: id, url: `https://discord.com/channels/G/${id}/m${n}`, delete: async () => {}, edit: async () => {}, pin: async () => {} }; },
  messages: { edit: async (mid, p) => { const b = render(p); checkLimits('edit→' + id, b); (edited[id] ??= []).push({ mid, body: JSON.stringify(b) }); return {}; }, fetch: async () => null, delete: async () => {} },
  permissionOverwrites: { edit: async () => {}, delete: async () => {}, set: async () => {}, cache: new Map() }, delete: async () => {}, setName: async () => {} });
const chans = {}; const getCh = (id) => (chans[id] ??= mkCh(id));
const gone = new Set();
const mkRole = (o) => { const r = { id: 'R' + (++n), name: o?.name ?? 'role', position: 1, setPosition: async () => r, delete: async () => roles.delete(r.id) }; roles.set(r.id, r); return r; };
const memberRoles = {};
const mem = (u) => ({ id: u, displayName: u, user: { id: u, username: u }, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])), add: async (r) => { (memberRoles[u] ??= []).push(r.id ?? r); }, remove: async () => {} }, voice: { channelId: null, setChannel: async () => {} }, permissions: { has: () => false } });
const guild = { id: 'G', name: 'NTNUI E-Sport',
  roles: { everyone: { id: 'E' }, cache: { find: (f) => [...roles.values()].find(f), get: (id) => roles.get(id), has: (id) => roles.has(id) }, create: async (o) => mkRole(o), delete: async (id) => roles.delete(id), fetch: async (id) => roles.get(id) ?? { id } },
  channels: { create: async () => getCh('c' + (++n)) },
  members: { me: { roles: { highest: { position: 50 } } }, addRole: async ({ user, role }) => { if (gone.has(user)) { const e = new Error('Unknown Member'); e.code = 10007; throw e; } (memberRoles[user] ??= []).push(role.id ?? role); }, fetch: async (u) => { if (gone.has(u)) { const e = new Error('Unknown Member'); e.code = 10007; throw e; } return mem(u); } } };
const users = {};
const client = { on: () => {}, user: { id: 'BOT' }, guildsCache: null, channels: { fetch: async (id) => getCh(id) }, guilds: { fetch: async () => guild },
  users: { fetch: async (id) => (users[id] ??= { id, username: id, displayName: id, displayAvatarURL: () => `https://cdn.discordapp.com/avatars/${id}/a.png`,
    send: async (p) => { const b = render(p); checkLimits('DM→' + id, b); (dms[id] ??= []).push(b); return { id: 'dm' + (++n), channelId: 'DM' + id }; } }) } };
const last = {};
const I = (u, extra = {}) => ({ guildId: 'G', guild, client, user: { id: u, username: u, displayName: u, displayAvatarURL: () => null }, inGuild: () => true,
  member: { displayName: u, roles: { cache: new Map(u === 'S' ? [['STAFF', 1]] : []) }, permissions: { has: () => u === 'S' } },
  channel: getCh('CHAN'), channelId: 'CHAN', message: { id: 'MSG', delete: async () => {}, flags: { has: () => true }, embeds: [] },
  deferred: false, replied: false,
  reply: async function (p) { const b = render(p); checkLimits('reply', b); this.replied = true; last[u] = JSON.stringify(b); return { id: 'r' }; },
  editReply: async function (p) { const b = render(p); checkLimits('editReply', b); last[u] = JSON.stringify(b); },
  update: async function (p) { const b = render(p); checkLimits('update', b); this.replied = true; last[u] = JSON.stringify(b); },
  followUp: async (p) => { const b = render(p); checkLimits('followUp', b); last[u] = JSON.stringify(b); }, deferUpdate: async function () { this.deferred = true; }, deferReply: async function () { this.deferred = true; },
  showModal: async (m) => { const j = m.toJSON(); last[u + ':modal'] = j; if (!MODALS.has(j.custom_id)) MODALS.set(j.custom_id, j); }, ...extra });
const fields = (map, selects = {}) => ({ getTextInputValue: (k) => { if (!(k in map)) throw new Error('no field ' + k); return map[k]; }, getStringSelectValues: (k) => selects[k] ?? [] });
const msgText = (u) => (last[u] ?? '').replace(/\\n/g, ' ');
const ID = (k) => '2000000000000000' + String(k).padStart(2, '0'); const P = [...Array(24).keys()].map(ID);
const lolRoles = ['top', 'jungle', 'mid', 'adc', 'support'];

(async () => {
  // ── 0. Commands are valid for Discord ──
  await step('commands', () => {
    const all = modules.flatMap((m) => m.commands.map((c) => c.toJSON()));
    const bad = (o, p) => {
      if (!/^[\w-]{1,32}$/.test(o.name) || o.name !== o.name.toLowerCase()) errors.push(`command name invalid: ${p}`);
      if (!o.description || o.description.length > 100) errors.push(`description length ${o.description?.length}: ${p}`);
      if ((o.options ?? []).length > 25) errors.push(`>25 options: ${p}`);
      let opt = false;
      for (const c of o.options ?? []) { if (c.type > 2) { if (!c.required) opt = true; else if (opt) errors.push(`required after optional: ${p}/${c.name}`); } bad(c, `${p}/${c.name}`); }
    };
    for (const c of all) bad(c, '/' + c.name);
    if (new Set(all.map((c) => c.name)).size !== all.length) errors.push('duplicate command names');
    const reg = all.filter((c) => board.MEMBER_COMMANDS.has(c.name));
    report.push(`commands: ${all.length} valid · ${reg.length} in the / menu (${reg.map((c) => '/' + c.name).join(' ')})`);
  });

  // ── 1. Setup ──
  const d = store.guild('G').inhouse; d.staffRoleId = 'STAFF'; d.logChannelId = 'LOG'; d.predBoard = { channelId: 'PRED' }; d.inhouseChatChannelId = 'IHCHAT';
  for (const g of ['lol', 'val', 'ow']) d.games[g] = { open: true, queueChannelId: 'Q' + g, panelMessageId: 'P' + g, categoryId: 'CAT', historyChannelId: 'H', leaderboardChannelId: 'LB', pingRoleId: 'PING', announceChannelId: 'GEN', mapMode: g === 'val' ? 'veto' : 'random' };
  await step('legacy', () => ih.importLegacy('G'));
  await step('init', () => ih.init(client));

  // ── 2. Board panel ──
  await step('panel-post', () => board.onCommand(I('S', { commandName: 'panel', channel: getCh('BOARD'), channelId: 'BOARD' })));
  await step('panel-sections', async () => { for (const s of board.SECTIONS) { await board.onButton(I('S', { customId: `bd:open:${s.id}` })); if (!last.S.includes(s.label.split(' ')[0])) errors.push(`section ${s.id} did not open`); } });
  await step('panel-layout', async () => {
    // every admin command action is reachable from exactly one section, and every section menu fits in 25
    const admin = [];
    for (const m of modules) for (const c of m.commands ?? []) { const j = c.toJSON(); if (!board.MEMBER_COMMANDS.has(j.name)) admin.push(...board.actionsFor(j.name).map((x) => x.key)); }
    const placed = board.SECTIONS.flatMap((sec) => sec.commands.flatMap((sp) => board.actionsFor(sp).map((x) => x.key)));
    for (const k of admin) { const n = placed.filter((x) => x === k).length; if (n !== 1) errors.push(`panel: "${k}" is in ${n} sections (should be 1)`); }
    for (const sec of board.SECTIONS) { const n = sec.commands.flatMap((sp) => board.actionsFor(sp)).length; if (n > 25) errors.push(`panel section ${sec.id} has ${n} actions (max 25)`); }
    const pj = JSON.stringify(board.panelMessage('G'));
    for (const id of ['inbox', 'dm', 'warn', 'lookup', 'vbcancel', 'announce']) if (!pj.includes(`"bd:${id}"`)) errors.push(`panel: quick action ${id} missing`);
    if (!/pn:hub:inhouse/.test(pj) || !/pn:hub:aktiv/.test(pj)) errors.push('board panel: shortcuts to the Inhouse / aktivHverdag panels missing');
    if (/bd:open:ih|bd:open:ak/.test(pj)) errors.push('board panel still shows inhouse / aktivHverdag screens itself');
    // quick actions
    { // a broken panel and an old open ticket give shortcuts that are also navigation buttons: never twice in one message
      const g = store.guild('G'); const bd = (g.board ??= {});
      const keep = { ...bd }; bd.panelChannelId ??= 'BOARDCH'; bd.panelMessageId ??= 'm0'; bd.panelBroken = { at: Date.now(), reason: 'message deleted' };
      (g.tickets ??= {}).open ??= {}; g.tickets.open.TKSIM = { userId: P[7], channelId: 'TKSIM', openedAt: Date.now() - 4 * 86_400_000, claimedBy: 'S' };
      await board.onButton(I('S', { customId: 'bd:inbox' }));
      g.board = keep; delete g.tickets.open.TKSIM;
    }
    await board.onButton(I('S', { customId: 'bd:inbox' })); if (!/Board Inbox/.test(msgText('S'))) errors.push('board inbox did not open: ' + msgText('S').slice(0, 100));
    await board.onButton(I('S', { customId: 'bd:lookuppick', users: coll([{ id: P[0], username: 'p0', createdTimestamp: Date.now() - 1e10, displayAvatarURL: () => null }]) }));
    if (!/Inhouses/.test(msgText('S'))) errors.push('member lookup did not show inhouse info: ' + msgText('S').slice(0, 150));
    last['S:modal'] = null;
    await board.onButton(I('S', { customId: 'bd:warnpick', users: coll([{ id: P[1], username: 'p1', bot: false }]) }));
    if (!/bd:dmform:[^"]*:warning/.test(JSON.stringify(last['S:modal'] ?? {}))) errors.push('Warn Someone did not open the warning form');
    await board.onButton(I('S', { customId: 'bd:announce' })); if (!/an:tpl/.test(last.S ?? '')) errors.push('Post an Announcement did not open the announcement builder: ' + msgText('S').slice(0, 100));
    await board.onButton(I(P[5], { customId: 'bd:inbox' })); if (!/Only the board/.test(last[P[5]] ?? '')) errors.push('a normal member could open the board inbox');
  });
  await step('panel-nonboard', async () => { await board.onButton(I(P[5], { customId: 'bd:open:members' })); if (!/Only the board/.test(last[P[5]])) errors.push('a normal member could open the board panel'); });
  // ── 2b. Feature panels + who can use what (board · inhouse-only staff · aktivHverdag organiser · regular member) ──
  await step('feature-panels', async () => {
    const { PermissionFlagsBits: PF } = require('discord.js');
    const pn = mod('panels'); const cc = mod('control');
    const as = {
      board: (x) => I('S', x),
      staff: (x) => I('ST', { member: { displayName: 'ST', roles: { cache: new Map([['STAFF', 1]]) }, permissions: { has: () => false } }, ...x }),
      org: (x) => I('OR', { member: { displayName: 'OR', roles: { cache: new Map() }, permissions: { has: (p) => BigInt(p) === PF.ManageEvents } }, ...x }),
      member: (x) => I(P[5], x),
    };
    const key = { board: 'S', staff: 'ST', org: 'OR', member: P[5] };
    const DENY = /Only (the board|inhouse staff|aktivHverdag organisers|\*\*inhouse staff\*\*|people with)|You don't have access|Staff Control Centre is for|menu expired|form expired|no longer exists/;
    const press = async (w, customId, x = {}, modal = false) => {
      last[key[w]] = '';
      const m = customId.startsWith('pn:') ? pn : customId.startsWith('cc:') ? cc : customId.startsWith('ih:') ? ih : board;
      await (modal ? m.onModal : m.onButton)(as[w]({ customId, ...x }));
      return !DENY.test(msgText(key[w]));
    };
    const expect = async (w, customId, allowed, x, modal) => { const got = await press(w, customId, x, modal); if (got !== allowed) errors.push(`access: ${w} ${allowed ? 'could not' : 'could'} use ${customId}${x?.values ? ' ' + x.values : ''} → ${msgText(key[w]).slice(0, 140)}`); };
    // every private screen
    for (const sec of board.SECTIONS) {
      await expect('board', `bd:open:${sec.id}`, true);
      await expect('staff', `bd:open:${sec.id}`, sec.access === 'inhouse');
      await expect('org', `bd:open:${sec.id}`, sec.access === 'aktiv');
      await expect('member', `bd:open:${sec.id}`, false);
    }
    // old Board Panel buttons still open the screen that replaced them
    await expect('staff', 'bd:open:ihgen', true); await expect('staff', 'bd:open:ihadv', true); await expect('org', 'bd:open:aktiv', true); await expect('member', 'bd:open:ihgen', false);
    // the hubs behind the Board Panel shortcuts
    await expect('staff', 'pn:hub:inhouse', true); await expect('org', 'pn:hub:inhouse', false); await expect('member', 'pn:hub:inhouse', false);
    await expect('org', 'pn:hub:aktiv', true); await expect('staff', 'pn:hub:aktiv', false); await expect('member', 'pn:hub:aktiv', false);
    // direct attempts at actions from another screen (crafted buttons)
    await expect('staff', 'bd:act:ihlive:0', false, { values: ['membership sync'] });
    await expect('staff', 'bd:act:members:0', false, { values: ['membership sync'] });
    await expect('org', 'bd:act:ihplayers:0', false, { values: ['studiepoeng give'] });
    await expect('org', 'bd:act:akshifts:0', false, { values: ['studiepoeng give'] });
    await expect('member', 'bd:act:akshifts:0', false, { values: ['aktivhverdag list'] });
    await expect('member', 'bd:act:ihqueue:0', false, { values: ['inhouse close'] });
    await expect('staff', 'bd:act:ihqueue:0', true, { values: ['inhouse close'] });
    if (!/bd:w:/.test(last.ST)) errors.push('inhouse staff could not start Close a Queue from the Inhouse panel');
    await expect('org', 'bd:act:akshifts:0', true, { values: ['aktivhverdag list'] });
    // someone else's step-by-step action can't be continued
    await board.onButton(as.board({ customId: 'bd:act:ihqueue:0', values: ['inhouse close'] }));
    const tok = (last.S.match(/bd:w:(\w+)/) ?? [])[1];
    await expect('staff', `bd:w:${tok}`, false, { values: ['val'] });
    await board.onButton(as.board({ customId: `bd:wc:${tok}` }));
    // board-only and sensitive buttons / forms
    await expect('staff', 'bd:boardrolepick', false, { roles: coll([{ id: 'X' }]) });
    await expect('staff', 'bd:inbox', false); await expect('org', 'bd:inbox', false);
    await expect('staff', 'bd:dmform:' + P[3] + ':warning', false, { fields: fields({ title: 't', text: 't' }) }, true);
    await expect('member', 'bd:seasonform', false, { fields: fields({ confirm: 'END' }) }, true);
    await expect('org', 'bd:season', false);
    await expect('staff', 'cc:recover', false); await expect('org', 'cc:audit', false); await expect('member', 'cc:live', false);
    await expect('staff', 'cc:audit', true);
    await expect('member', 'ih:manage:lol', false); await expect('org', 'ih:manage:lol', false); await expect('staff', 'ih:manage:lol', true);
    await expect('member', 'bk:list', false); await expect('staff', 'bk:list', false);
    await expect('staff', 'pn:post:aktiv', false); await expect('org', 'pn:post:inhouse', false); await expect('member', 'pn:sync', false);
    await expect('staff', 'pn:post:inhouse', true); await expect('org', 'pn:post:aktiv', true); await expect('org', 'pn:sync', true);
    // posting: once, refresh in place, move — never two panels, never any data changed
    const g = store.guild('G'); const snap = () => JSON.stringify([g.inhouse, g.aktiv, g.volleyball, g.board?.warnings]);
    const before = snap();
    await pn.onButton(as.staff({ customId: 'pn:postpick:inhouse', channels: coll([{ id: 'STAFFCH' }]) }));
    await pn.onButton(as.staff({ customId: 'pn:postpick:inhouse', channels: coll([{ id: 'STAFFCH' }]) }));
    if ((sent.STAFFCH ?? []).length !== 1) errors.push(`inhouse panel: posted ${(sent.STAFFCH ?? []).length} times in the same channel (should be 1, then refreshed)`);
    if (!(edited.STAFFCH ?? []).length) errors.push('inhouse panel: posting again did not refresh it in place');
    await pn.onButton(as.board({ customId: 'pn:postpick:inhouse', channels: coll([{ id: 'STAFF2' }]) }));
    if ((sent.STAFF2 ?? []).length !== 1 || g.panels.inhouse.channelId !== 'STAFF2') errors.push('inhouse panel: moving it to another channel did not work');
    await pn.onButton(as.org({ customId: 'pn:postpick:aktiv', channels: coll([{ id: 'AKCH' }]) }));
    if ((sent.AKCH ?? []).length !== 1) errors.push('aktivHverdag panel was not posted');
    const pj = JSON.stringify(sent.STAFF2[0]) + JSON.stringify(sent.AKCH[0]);
    for (const id of ['bd:open:ihlive', 'bd:open:ihqueue', 'bd:open:ihplayers', 'cc:open', 'bd:open:ihset', 'bd:open:ihsetup', 'bd:open:akteams', 'bd:open:akshifts', 'bd:open:akgames', 'pn:sync', 'bd:open:aksetup']) if (!pj.includes(`"${id}"`)) errors.push(`feature panels: button ${id} missing`);
    const nBoard = (sent.BOARD ?? []).length;
    await board.onCommand(I('S', { commandName: 'panel', channel: getCh('BOARD'), channelId: 'BOARD' }));
    if ((sent.BOARD ?? []).length !== nBoard) errors.push('/panel in the same channel posted a second Board Panel instead of refreshing it');
    await pn.refresh(client, 'G');
    if (snap() !== before) errors.push('posting or refreshing a panel changed feature data');
    // the Manage Queue workflow is reachable from the Queues screen
    await board.onButton(as.staff({ customId: 'bd:open:ihqueue' }));
    if (!/ih:manage:lol/.test(last.ST)) errors.push('Queues screen has no Manage Queue button');
    await board.onButton(as.board({ customId: 'bd:open:events' }));
    if (!/bd:vbcancel/.test(last.S)) errors.push('Events screen has no Cancel Next EVOLLEY button');
    report.push('feature panels: inhouse + aktivHverdag posted once, refreshed in place, moved ✓ · access checked for board, inhouse staff, organiser, member (screens, crafted buttons, forms) ✓');
  });
  // Generic step-by-step action: Set Up Anonymous Feedback (channel → channel → role → run)
  const wizard = async (key, picks, form) => {
    const a = board.findAction(key); if (!a) { errors.push('panel action missing: ' + key); return; }
    const sec = board.SECTIONS.find((x) => x.commands.some((sp) => board.actionsFor(sp).some((y) => y.key === key)));
    await board.onButton(I('S', { customId: `bd:act:${sec.id}:all`, values: [key] }));
    for (const pk of picks) {
      const tok = (last.S.match(/bd:w:(\w+)/) ?? [])[1];
      if (!tok) { errors.push(`${key}: no step shown (${msgText('S').slice(0, 120)})`); return; }
      if (pk === 'skip') await board.onButton(I('S', { customId: `bd:ws:${tok}` }));
      else await board.onButton(I('S', { customId: `bd:w:${tok}`, ...pk }));
    }
    if (form) {
      const tok = last['S:modal']?.custom_id?.split(':')[2];
      if (!tok) { errors.push(`${key}: no form shown`); return; }
      await board.onModal(I('S', { customId: `bd:wm:${tok}`, fields: fields(form) }));
    }
  };
  await step('panel-feedback-setup', () => wizard('feedback-setup', [{ channels: coll([{ id: 'FBSTAFF' }]) }, 'skip']));
  if (!store.guild('G').feedback?.channelId) errors.push('feedback setup through the panel did not save');
  await step('panel-sp-give', () => wizard('studiepoeng give', [{ users: coll([{ id: P[7], username: P[7], bot: false, toString: () => `<@${P[7]}>` }]), members: coll([mem(P[7])]) }], { amount: '250', reason: 'event prize' }));
  await step('panel-inhouse-close', () => wizard('inhouse close', [{ values: ['val'] }]));
  if (d.games.val.open !== false) errors.push('closing the Valorant queue through the panel did not work'); else report.push('board panel: step-by-step actions work (feedback setup, give Studiepoeng, close queue)');
  d.games.val.open = true;
  // EVOLLEY through the panel: Post At is in the first form, the rest on a second form ("More Options")
  await step('panel-evolley-post-at', async () => {
    await wizard('volleyball create', [{ channels: coll([{ id: 'VB' }]) }, { values: ['true'] }, 'skip'],
      { when: '2030-11-23 20:00', location: 'Øya treningssenter (Hall 1, basement)', post_at: '2030-11-20 20:00', title: 'Open Volleyball Training!' });
    const tok = (last.S.match(/bd:wmore:(\w+)/) ?? [])[1];
    if (!tok) { errors.push('panel EVOLLEY: no "More Options" step for the extra boxes'); return; }
    await board.onButton(I('S', { customId: `bd:wmore:${tok}` }));
    if (!/notes/.test(JSON.stringify(last['S:modal'] ?? {}))) errors.push('panel EVOLLEY: second form does not have Notes');
    await board.onModal(I('S', { customId: `bd:wm:${tok}`, fields: fields({ notes: 'Open practice for all levels!' }) }));
    const vb = Object.values(store.guild('G').volleyball ?? {}).find((g) => g.location?.startsWith('Øya')); if (vb) report.push('EVOLLEY saved: ' + JSON.stringify({ title: vb.title, notes: vb.notes, start: vb.start, postAt: vb.postAt, repeat: vb.repeat }));
    if (!vb) errors.push('panel EVOLLEY board was not created: ' + msgText('S').slice(0, 300) + ' | ' + JSON.stringify(Object.keys(store.guild('G').volleyball ?? {})));
    else if (!vb.scheduled || !vb.postAt) errors.push('panel EVOLLEY: Post At was ignored — the board was posted right away');
    else if (vb.notes !== 'Open practice for all levels!') errors.push('panel EVOLLEY: notes from the second form were lost');
    else report.push('board panel: EVOLLEY board with Post At + second form ✓');
    if (!vb) return;
    const vid = Object.entries(store.guild('G').volleyball).find(([, g]) => g === vb)[0];
    // ✏️ Edit: pick the board from a list (no typing IDs)
    await wizard('volleyball edit', [{ values: [vid] }, 'skip', 'skip'], { title: 'Saturday Volleyball' });
    if (!/Saturday|SATURDAY/.test(store.guild('G').volleyball[vid]?.title ?? '')) {
      const tok = (last.S.match(/bd:wdone:(\w+)/) ?? [])[1];
      if (tok) await board.onButton(I('S', { customId: `bd:wdone:${tok}` }));
    }
    if (!/saturday/i.test(store.guild('G').volleyball[vid]?.title ?? '')) errors.push('editing an EVOLLEY board picked from the list did not work: ' + msgText('S').slice(0, 200));
    // 🗑️ Delete a posted board: confirm → message gone, people told
    const posted = { title: 'TEST VB', location: 'Hall', start: Date.now() + 86_400_000, spots: 12, in: [P[0], P[1]], maybe: [P[2]], out: [], waitlist: [], channelId: 'VB', repeat: true, hostId: 'S' };
    store.guild('G').volleyball.VBMSG = posted;
    await wizard('volleyball delete', [{ values: ['VBMSG'] }, 'skip']);
    if (!/Delete TEST VB\?/i.test(msgText('S'))) errors.push('delete did not ask to confirm: ' + msgText('S').slice(0, 200));
    await mod('volleyball').onButton(I('S', { customId: 'vb:del:VBMSG:1' }));
    if (store.guild('G').volleyball.VBMSG) errors.push('EVOLLEY board was not deleted');
    if (!/won't happen/i.test(JSON.stringify(sent.VB ?? []))) errors.push('people who signed up were not told the deleted session won\'t happen');
    await wizard('volleyball delete', [{ values: [vid] }, { values: ['false'] }]);
    await mod('volleyball').onButton(I('S', { customId: `vb:del:${vid}:0` }));
    if (store.guild('G').volleyball[vid]) errors.push('scheduled EVOLLEY board was not deleted');
    else report.push('board panel: EVOLLEY edit (picked from a list) ✓ · delete with confirm ✓');
  });

  // ── 3. Registrations ──
  for (const [k, u] of P.entries()) {
    await step('reg-lol', () => ih.onModal(I(u, { customId: 'ih:reg:lol', fields: fields({ link: `https://op.gg/lol/summoners/euw/Player${k}-EUW`, rank: k % 9 === 0 ? 'Unranked' : `Diamond ${1 + (k % 4)} 20 LP` }, { main: [lolRoles[k % 5]], second: [lolRoles[(k + 1) % 5]] }) })));
    await step('reg-val', () => ih.onModal(I(u, { customId: 'ih:reg:val', fields: fields({ link: `https://tracker.gg/valorant/profile/riot/Player${k}%23EUW/overview`, rank: 'Platinum 2' }) })));
    await step('reg-ow', () => ih.onModal(I(u, { customId: 'ih:reg:ow', fields: fields({ link: `Player${k}#1234`, tank: 'Master 2', dps: 'Diamond 3', support: 'Grandmaster 4' }, { main: ['tank'] }) })));
  }
  report.push(`registered ${Object.values(d.players).filter((p) => p.lol).length} players, each with ⭐${d.players[P[0]].sp}`);

  // ── 4. Studiepoeng market ──
  await step('market-post', () => shop.postShop(client, 'G', getCh('SHOP')));
  const buy = (u, item) => shop.onButton(I(u, { customId: `sp:buy:${item}` }));
  await step('buy-color', async () => { d.players[P[1]].sp = 1000; await buy(P[1], 'color'); await shop.onButton(I(P[1], { customId: 'sp:color', values: ['Gold'] })); if (process.argv.includes('--debug')) out('DEBUG color reply:', msgText(P[1]).slice(0, 300)); });
  await step('buy-flair', async () => { await buy(P[2], 'flair'); await shop.onButton(I(P[2], { customId: 'sp:flair', values: ['🐐'] })); });
  await step('buy-title', async () => { await buy(P[3], 'title'); await shop.onModal(I(P[3], { customId: 'sp:title', fields: fields({ text: 'the jungle diff' }) })); });
  await step('buy-hype', async () => { await buy(P[0], 'hype'); if (d.players[P[0]].shop?.hype) errors.push('hype horn bought without confirming'); await buy(P[0], 'hype:yes'); });
  await step('buy-bounty', async () => { await buy(P[4], 'bounty'); await shop.onButton(I(P[4], { customId: 'sp:pick:bounty', values: [P[10]], users: coll([{ id: P[10], bot: false }]) })); await shop.onModal(I(P[4], { customId: `sp:amount:bounty:${P[10]}`, fields: fields({ amount: '150' }) })); const ann = JSON.stringify(sent.IHCHAT ?? []); if (!ann.includes('A Price on Their Head') || ann.includes(P[4])) errors.push('bounty not announced in inhouse chat (or buyer revealed)'); });
  await step('buy-gift', async () => { await shop.onModal(I(P[5], { customId: `sp:amount:gift:${P[6]}`, fields: fields({ amount: '150' }) })); await shop.onModal(I(P[5], { customId: `sp:amount:gift:${P[6]}`, fields: fields({ amount: '100' }) })); if (!/more today/.test(last[P[5]])) errors.push('gift daily limit not enforced'); });
  await step('shoutout', async () => {
    await shop.onModal(I(P[8], { customId: 'sp:shoutout', fields: fields({ text: 'GG everyone, see you friday!' }) }));
    const id = Object.keys(d.shop.shoutouts ?? {})[0];
    await shop.onButton(I('S', { customId: `sp:approve:${id}` }));
    const card = (sent.GEN ?? []).find((b) => JSON.stringify(b).includes('see you friday'));
    if (!card) errors.push('approved shoutout was not posted in general'); else if (!JSON.stringify(card).includes('avatars')) errors.push('shoutout card has no profile picture');
  });
  await step('broke', async () => { d.players[P[9]].sp = 50; await buy(P[9], 'hype'); if (!/costs/.test(last[P[9]])) errors.push('buying without enough Studiepoeng was not blocked'); d.players[P[9]].sp = 500; });
  await step('bounty-remove', async () => {
    const place = (u, t, amt) => shop.onModal(I(u, { customId: `sp:amount:bounty:${t}`, fields: fields({ amount: String(amt) }) }));
    const b5 = d.players[P[5]].sp, b6 = d.players[P[6]].sp;
    await place(P[5], P[21], 120); await place(P[6], P[21], 100);
    d.placedBounties[P[20]] = { amount: 200, by: [P[7], P[8]] }; // an older bounty (no per-buyer amounts)
    const b7 = d.players[P[7]].sp;
    await board.onButton(I('S', { customId: 'bd:bounties' }));
    if (!/Remove a Bounty/.test(last.S)) errors.push('Remove a Bounty list did not open');
    await board.onButton(I('S', { customId: 'bd:bountyrm', values: [P[21]] }));
    await board.onButton(I('S', { customId: 'bd:bountyrm', values: [P[20]] }));
    if (d.placedBounties[P[21]] || d.placedBounties[P[20]]) errors.push('bounty was not removed');
    if (d.players[P[5]].sp !== b5 || d.players[P[6]].sp !== b6) errors.push(`bounty refund wrong (${b5}→${d.players[P[5]].sp}, ${b6}→${d.players[P[6]].sp})`);
    if (d.players[P[7]].sp !== b7 + 100) errors.push('older bounty not refunded evenly');
    report.push('remove a bounty: removed, every buyer refunded exactly ✓');
  });
  const s = (u) => d.players[u].shop ?? {};
  report.push(`market: color ${s(P[1]).colorName ? 'yes' : 'NO'} · flair ${s(P[2]).flair ?? 'NO'} · title "${s(P[3]).title ?? 'NO'}" · hype ${s(P[0]).hype ? 'ready' : 'NO'} · bounty on P10 ⭐${d.placedBounties?.[P[10]]?.amount ?? 0} · gift ⭐${d.players[P[6]].sp - 500}`);

  // ── 5. A full night per game ──
  for (const g of ['lol', 'val', 'ow']) {
    const ids = g === 'val' ? P.slice(10, 20) : P.slice(0, 10);
    const role = (k) => (g === 'lol' ? lolRoles[k % 5] : g === 'ow' ? (k < 2 ? 'tank' : k < 6 ? 'dps' : 'support') : 'any');
    if (g === 'lol') d.stats.lol[ids[0]] = { ...(d.stats.lol[ids[0]] ?? {}), w: 6, l: 0, streak: 6 };
    if (g === 'lol') { // 🎛️ My Preferences: one wants to captain, one never
      const cpm = mod('captains');
      await step('prefs', async () => {
        await cpm.onButton(I(ids[0], { customId: 'cp:prefs' })); if (!/My Preferences/.test(last[ids[0]] ?? '')) errors.push('My Preferences did not open');
        await cpm.onButton(I(ids[0], { customId: 'cp:cap:want' })); await cpm.onButton(I(ids[1], { customId: 'cp:cap:never' }));
        await cpm.onButton(I(ids[2], { customId: 'cp:dm:off' })); if (!d.players[ids[2]].dmOff) errors.push('DMs Off button did not work'); await cpm.onButton(I(ids[2], { customId: 'cp:dm:on' }));
        if (d.players[ids[0]].captainPref !== 'want' || d.players[ids[1]].captainPref !== 'never') errors.push('captain preference not saved');
        checkLimits('prefs', render(cpm.prefsPayload('G', ids[0])));
      });
    }
    for (const [k, u] of ids.entries()) {
      if (k === 9) await step('panel-' + g, () => { const b = render(ih.panelMessage('G', g)); checkLimits('panel ' + g, b); const t = JSON.stringify(b); const texts = []; const walk = (c) => { if (c?.content) texts.push(...c.content.split('\n')); (c?.components ?? []).forEach(walk); }; b.components.forEach(walk); const lines = texts.filter((l) => l.includes('<@')); if (lines.some((l) => /Peak|Diamond|Platinum|Master|op\.gg/.test(l))) errors.push(`${g} queue still shows ranks: ${lines.find((l) => /Peak|Diamond|Platinum|Master|op\.gg/.test(l))}`); if (g === 'lol' && !t.includes('🐐')) errors.push('queue flair not shown'); });
      await step('join-' + g, () => ih.onButton(I(u, { customId: `ih:join:${g}:${role(k)}`, channel: getCh('Q' + g) })));
    }
    if (g === 'lol') { if (!(sent.Qlol ?? []).some((b) => JSON.stringify(b).includes('just joined'))) errors.push('hype horn did not fire'); }
    await step('tick', () => ih.tick(client));
    const rc = Object.entries(d.ready).find(([, r]) => r.game === g);
    if (!rc) { errors.push(`no ready check for ${g}`); continue; }
    const liveBefore = Object.values(d.matches).filter((x) => x.game === g).length;
    if (g === 'ow') { // the last player double-clicks Ready → exactly one match
      const ids10 = rc[1].entries.map((e) => e.userId);
      for (const u of ids10.slice(0, 9)) await step('ready-' + g, () => ih.onButton(I(u, { customId: 'ih:ready:' + rc[0], message: { id: rc[1].messageId } })));
      await step('ready-double', () => Promise.all([0, 1].map(() => ih.onButton(I(ids10[9], { customId: 'ih:ready:' + rc[0], message: { id: rc[1].messageId } })))));
    } else { // staff double-click Force start → exactly one match
      await step('force', () => Promise.all([0, 1].map(() => ih.onButton(I('S', { customId: 'ih:forcestart:' + rc[0], message: { id: rc[1].messageId } })))));
    }
    if (Object.values(d.matches).filter((x) => x.game === g).length !== liveBefore + 1) errors.push(`${g}: a double click on the ready check made ${Object.values(d.matches).filter((x) => x.game === g).length - liveBefore} matches`);
    const m = Object.values(d.matches).filter((x) => x.game === g && x.status === 'live').pop();
    if (!m) { errors.push('no match for ' + g); continue; }
    await step('captains-' + g, async () => {
      const cpm = mod('captains');
      const teamOf = (u) => m.teams.findIndex((t) => t.some((p) => p.userId === u));
      { const posts = (sent[m.channels.lobby] ?? []).map((b) => JSON.stringify(b)); const w = posts.findIndex((t) => t.includes('WANTED')); const c = posts.findIndex((t) => /Who.s Captain|TOURNAMENT DRAFT|Captains Picked/.test(t));
        if (w >= 0 && c >= 0 && w > c) errors.push('WANTED poster came after the captain card / draft'); }
      if (g === 'lol') {
        const wt = teamOf(ids[0]);
        if (m.captains[wt] !== ids[0] || !m.captainPick?.settled[wt]) errors.push('a player who wants to captain did not get it straight away');
      }
      if (d.players[ids[1]]?.captainPref === 'never' && m.captains.includes(ids[1]) && m.teams[teamOf(ids[1])].some((p) => p.userId !== ids[1] && d.players[p.userId]?.captainPref !== 'never')) errors.push(`${g}: a "never captain" player was made captain (pick ${JSON.stringify(m.captainPick)})`);
      if (m.captainPick) {
        if (m.veto?.messageId || m.draft) errors.push(`${g}: veto/draft started before captains were picked`);
        checkLimits('captain card', render(cpm.cardPayload(m)));
        const open = [0, 1].find((t) => !m.captainPick.settled[t]);
        if (open !== undefined) {
          const outsider = m.teams[1 - open][0].userId; const vol = m.teams[open].find((p) => d.players[p.userId]?.captainPref !== 'never').userId;
          await cpm.onButton(I(outsider, { customId: `cp:vol:${m.id}:${open}` })); if (m.captains[open] === outsider) errors.push('a player volunteered for the other team');
          await cpm.onButton(I(vol, { customId: `cp:vol:${m.id}:${open}` })); if (m.captains[open] !== vol) errors.push('volunteering as captain did not work');
        }
        if (m.captainPick) { m.captainPick.until = Date.now() - 2000; await ih.tick(client); await wait(100); }
        if (m.captainPick) errors.push(`${g}: captain pick never finished`);
      }
      if (!m.captainsSet) errors.push(`${g}: captains not marked as set`);
      if (m.veto && !m.veto.messageId) errors.push(`${g}: veto did not start after captains`);
      if (g === 'lol' && !m.draft) errors.push('draft did not start after captains');
      if (m.captains.some((u) => !d.players[u]?.lastCaptain)) errors.push('lastCaptain not recorded');
      // staff override
      await cpm.onButton(I(m.teams[0][0].userId, { customId: `cp:chg:${m.id}` })); if (!/Only staff/.test(last[m.teams[0][0].userId] ?? '')) errors.push('a non-staff member could change captains');
      await cpm.onButton(I('S', { customId: `cp:chg:${m.id}` })); if (!/New captain/.test(last.S ?? '')) errors.push('staff captain menu did not open');
      const newCap = m.teams[1].find((p) => p.userId !== m.captains[1]).userId;
      await cpm.onButton(I('S', { customId: `cp:set:${m.id}`, values: [`1:${newCap}`] })); if (m.captains[1] !== newCap) errors.push('staff could not change the captain');
    });
    if (m.veto) for (let k = 0; k < 12 && !m.map; k++) await step('vetoban', () => ih.onButton(I(m.captains[m.veto.turn % 2], { customId: `ih:vetoban:${m.id}:${m.veto.pool.indexOf(m.veto.pool.find((x) => !m.veto.banned.includes(x)))}` })));
    if (m.veto && !m.map) errors.push('veto never finished');
    if (g === 'lol') await step('draft', async () => {
      const dr = mod('draft'); const dd = m.draft;
      if (!dd?.boardId) { errors.push('League match did not start the Discord draft'); return; }
      if (JSON.stringify(render(ih.lobbyPayload('G', m))).includes('drafter.lol')) errors.push('lobby still shows the drafter.lol card');
      const B = (u, id) => dr.onButton(I(u, { customId: id }));
      const other = m.teams.flat().map((p) => p.userId).find((u) => !m.captains.includes(u));
      // ready check
      if (dd.phase !== 'ready') errors.push('draft did not wait for the ready check');
      checkLimits('draft board (ready)', render(await dr.boardPayload('G', m)));
      await B(other, `dr:ready:${m.id}:1`); if (dd.ready[1]) errors.push('a non-captain could ready up');
      await B(other, `dr:force:${m.id}`); if (dd.phase !== 'ready') errors.push('a non-staff member could force-start the draft');
      await B(m.captains[0], `dr:c:${m.id}:Ahri`); if (dd.hover) errors.push('could hover before the draft started');
      await B(m.captains[0], `dr:ready:${m.id}:1`); if (!dd.ready[1] || dd.phase !== 'ready') errors.push('Blue ready did not work');
      if (!/Captain Picker/.test(last[m.captains[0]] ?? '')) errors.push('Ready did not open the private captain picker');
      await B(m.captains[1], `dr:ready:${m.id}:2`);
      if (dd.phase !== 'live') { errors.push(`draft did not start after both readied (${dd.phase})`); return; }
      if (dd.pickerId) errors.push('a public picker message was still posted');
      await wait(30); if (!/Your Ban/i.test(last[m.captains[0]] ?? '')) errors.push('Blue captain picker did not update itself when the draft began');
      if (!/is banning/i.test(last[m.captains[1]] ?? '')) errors.push('Red captain picker does not say Blue is banning');
      await B(m.captains[1], `dr:c:${m.id}:Ahri`); if (dd.hover) errors.push('the captain whose turn it is NOT could hover');
      await B(m.captains[1], `dr:tab:${m.id}:support`); if (dd.view[2].tab !== 'support' || dd.view[1].tab === 'support') errors.push('captains do not have their own private tabs');
      const capOf = () => m.captains[dr.ORDER[dd.step][0] - 1];
      // browser: anyone, private
      await B(other, `dr:browse:${m.id}`);
      if (!/Champion Browser/.test(last[other] ?? '') || !/champions-/.test(last[other] ?? '')) errors.push('champion browser did not open as a private message');
      await B(other, `dr:bt:${m.id}:support`); if (!/Support/.test(last[other] ?? '')) errors.push('browser lane switch failed');
      // picker: captain only
      await B(other, `dr:c:${m.id}:Ahri`);
      if (dd.hover || !/Only the two captains|watch/.test(last[other] ?? '')) errors.push('a non-captain could act in the draft');
      await B(capOf(), `dr:tab:${m.id}:mid`); await B(capOf(), `dr:pg:${m.id}:1`);
      await B(capOf(), `dr:c:${m.id}:Ahri`);
      if (dd.hover?.id !== 'Ahri') errors.push('draft hover did not work');
      { const hp = await dr.boardImage(dd); if (hp) fs.writeFileSync(path.join(os.tmpdir(), 'draft-hover.png'), hp); if (!JSON.stringify(render(await dr.boardPayload('G', m))).includes('Hovering')) errors.push('board does not show the hover'); }
      last[other] = '';
      checkLimits('draft board', render(await dr.boardPayload('G', m))); checkLimits('draft picker', render(dr.pickerPayload('G', m, 1)));
      const pk = render(dr.pickerPayload('G', m, 1)); const cnt = (o) => (Array.isArray(o) ? o.reduce((a, x) => a + cnt(x), 0) : o && typeof o === 'object' ? (o.type ? 1 : 0) + cnt(o.components ?? []) + (o.accessory ? 1 : 0) : 0);
      if (cnt(pk.components) > 40) errors.push(`picker has ${cnt(pk.components)} components (max 40)`);
      await B(capOf(), `dr:lock:${m.id}`);
      if (dd.bans[1][0] !== 'Ahri') errors.push('draft lock-in did not ban');
      await wait(50); if (!/champions-/.test(last[other] ?? '')) errors.push('open champion browser did not update itself after a ban');
      if (!/Your Ban/i.test(last[m.captains[1]] ?? '')) errors.push('Red captain picker did not update itself when it became their turn');
      await B(capOf(), `dr:c:${m.id}:Ahri`); if (dd.hover) errors.push('an already-banned champion could be hovered');
      await B(capOf(), `dr:none:${m.id}`); if (dd.bans[2][0] !== null) errors.push('No Ban did not work');
      await dr.onModal(I(capOf(), { customId: `dr:typed:${m.id}`, fields: fields({ name: 'j4' }) }));
      if (dd.hover?.id !== 'JarvanIV') errors.push(`typing "j4" did not find Jarvan IV (${dd.hover?.id})`);
      await dr.onModal(I(other, { customId: `dr:typed:${m.id}`, fields: fields({ name: 'zed' }) })); if (dd.hover?.id !== 'JarvanIV') errors.push('a non-captain could type a champion');
      await B(capOf(), `dr:lock:${m.id}`);
      if (dr.findChampion('kaisa')?.id !== 'Kaisa' || dr.findChampion('cait')?.id !== 'Caitlyn' || dr.findChampion('wukong')?.id !== 'MonkeyKing' || dr.findChampion('syndar')?.id !== 'Syndra') errors.push('champion name search is off');
      await B(capOf(), `dr:c:${m.id}:Zed`); await dr._timeout(client, 'G', m);
      if (dd.bans[2][1] !== 'Zed') errors.push('timeout did not lock the hovered champion');
      // a double click on Lock In must not lock twice
      await B(capOf(), `dr:c:${m.id}:Garen`); await Promise.all([B(capOf(), `dr:lock:${m.id}`), B(capOf(), `dr:lock:${m.id}`)]);
      if (dd.step !== 5 || dd.bans[1].length !== 3) errors.push(`double Lock In counted twice (step ${dd.step})`);
      let midPng = null;
      while (dd.step < dr.ORDER.length) {
        const [team, kind] = dr.ORDER[dd.step];
        if (dd.step === 8) { await dr._timeout(client, 'G', m); continue; } // pick timeout, no hover → random for the needed lane
        if (dd.step === 17 && !dd.hover) { dd.hover = { id: dr._data().list.find((c) => !new Set([...dd.bans[1], ...dd.bans[2], ...dd.picks[1].map((x) => x.id), ...dd.picks[2].map((x) => x.id)]).has(c.id)).id }; const hp = await dr.boardImage(dd); if (hp) fs.writeFileSync(path.join(os.tmpdir(), 'draft-hover-pick.png'), hp); dd.hover = null; }
        if (dd.step === 13 && !midPng) { midPng = await dr.boardImage(dd); await B(other, `dr:bt:${m.id}:top`); const grid = await dr.gridImage(dd, 'top'); if (grid) fs.writeFileSync(path.join(os.tmpdir(), 'draft-grid.png'), grid); }
        const u = new Set([...dd.bans[1], ...dd.bans[2], ...dd.picks[1].map((x) => x.id), ...dd.picks[2].map((x) => x.id)]);
        const want = kind === 'pick' ? lolRoles.find((r) => !dd.picks[team].some((x) => x.role === r)) : null;
        const ch = dr._data().list.find((c) => !u.has(c.id) && (!want || c.roles.includes(want))) ?? dr._data().list.find((c) => !u.has(c.id));
        await B(capOf(), `dr:tab:${m.id}:${want ?? 'top'}`); await B(capOf(), `dr:c:${m.id}:${ch.id}`); await B(capOf(), `dr:lock:${m.id}`);
      }
      if (midPng) fs.writeFileSync(path.join(os.tmpdir(), 'draft-board-mid.png'), midPng);
      const all = [...dd.picks[1], ...dd.picks[2]].map((x) => x.id);
      if (dd.phase !== 'done' || all.length !== 10 || new Set(all).size !== 10 || all.includes(null)) errors.push(`draft did not finish cleanly (${all.join(',')})`);
      if (dd.pickerId) errors.push('picker message not removed after the draft');
      for (const t of [1, 2]) if (new Set(dd.picks[t].map((x) => x.role)).size !== 5) errors.push(`team ${t} draft roles are not one per lane: ${dd.picks[t].map((x) => x.role)}`);
      if (!m.draftResult?.picks[1]?.length) errors.push('draft result not saved');
      await B(m.captains[0], `dr:lock:${m.id}`); if (!/over/.test(last[m.captains[0]] ?? '')) errors.push('clicking a finished draft did not say it is over');
      const png = await dr.boardImage(dd); if (!png) errors.push('draft board image failed'); else fs.writeFileSync(path.join(os.tmpdir(), 'draft-board.png'), png);
      fs.writeFileSync(path.join(os.tmpdir(), 'draft-ready.png'), await dr.boardImage({ ...dd, phase: 'ready', bans: { 1: [], 2: [] }, picks: { 1: [], 2: [] } }));
      report.push(`lol draft: ready check ✓ · 20 turns · browser ✓ · 🔵 ${m.draftResult.picks[1].map((x) => x.name).join(', ')} · 🔴 ${m.draftResult.picks[2].map((x) => x.name).join(', ')}`);
    });
    await step('lobby-ranks', () => { const t = JSON.stringify(render(ih.lobbyPayload('G', m))); if (!/Diamond|Platinum|Master|Peak/.test(t)) errors.push(`${g} lobby lost the ranks`); });
    await step('bet', async () => { await ih.onModal(I(P[23], { customId: `ih:bet:${m.id}:1`, fields: fields({ amount: '100' }) })); await ih.onModal(I(P[22], { customId: `ih:bet:${m.id}:2`, fields: fields({ amount: '50' }) })); });
    const before = Object.fromEntries(m.teams.flat().map((p) => [p.userId, d.players[p.userId]?.sp]));
    const winner = m.teams.findIndex((t) => !t.some((p) => p.userId === ids[0])) + 1 || 1;
    await step('vote-delay', async () => {
      const u0 = m.teams[0][0].userId;
      if (m.vote?.messageId) errors.push('winner vote panel posted before 10 minutes');
      await ih.onButton(I(u0, { customId: 'ih:startvote:' + m.id })); if (!/opens/.test(last[u0] ?? '')) errors.push('vote could start before 10 minutes');
      if (g === 'lol' && (!/TEAM OP\.GG/.test(JSON.stringify(sent[m.channels.lobby] ?? [])) || /Scout the Teams/.test(JSON.stringify(sent[m.channels.lobby] ?? [])))) errors.push('League lobby should have the op.gg buttons on it (and no separate Scout panel)');
      { const txt = (sent[m.channels.lobby] ?? []).map((x) => JSON.stringify(x)); const w = txt.findIndex((x) => /WANTED/.test(x)); const dr = txt.findIndex((x) => /Draft on the Website|dr:/.test(x)); if (w >= 0 && dr >= 0 && w < dr) errors.push('WANTED was posted before the draft'); }
      if (/Captain \(staff\)|Cancel \(staff\)/.test(JSON.stringify(render(ih.lobbyPayload('G', m))))) errors.push('old Cancel/Captain staff buttons still on the lobby');
      if (g === 'lol' && /Open drafter\.lol|🎯 Draft"/.test(JSON.stringify(render(ih.lobbyPayload('G', m))))) errors.push('draft card still in the lobby');
      m.createdAt -= 11 * 60_000; await ih.tick(client);
      await wait(50);
      if (!m.voteShown || !m.vote?.messageId) errors.push('winner vote panel did not appear after 10 minutes');
      if (g === 'lol') fs.writeFileSync(path.join(os.tmpdir(), 'lobby.json'), JSON.stringify(render(ih.lobbyPayload('G', m)), null, 1));
    });
    await step('vote', async () => { await ih.onButton(I(m.teams[0][0].userId, { customId: 'ih:startvote:' + m.id })); for (const p of m.teams.flat()) await ih.onButton(I(p.userId, { customId: `ih:vote:${m.id}:${winner}`, message: { id: 'V' } })); });
    if (m.status !== 'done') { errors.push(`${g} match not finished (status ${m.status})`); continue; }
    await wait(150);
    const got20 = m.teams.flat().every((p) => d.players[p.userId].sp >= (before[p.userId] ?? 0) + 20 - 1000 && d.players[p.userId].sp - (before[p.userId] ?? 0) >= 20 || (m.bountyClaims ?? []).length);
    // MVP by DM: self-vote blocked, one vote is enough
    const voter = m.teams[0][1].userId; const target = m.teams[1][0].userId;
    const dmI = (u, v) => I(u, { guildId: null, guild: null, inGuild: () => false, customId: `ih:dmmvp:G:${m.id}`, values: [v] });
    const dmCount = m.teams.flat().filter((p) => (dms[p.userId] ?? []).some((b) => JSON.stringify(b).includes('MVP'))).length;
    await step('mvp-self', () => ih.onButton(dmI(voter, voter)));
    if (!/yourself/.test(last[voter])) errors.push('self MVP vote was not blocked');
    await step('mvp-dm', () => ih.onButton(dmI(voter, target)));
    m.mvp.closesAt = Date.now() - 1000;
    await step('mvp-close', () => ih.tick(client));
    const mvpOk = m.mvp?.decided && m.mvp.winners?.[0] === target;
    if (!mvpOk) errors.push(`${g}: a single MVP vote did not decide the MVP (${JSON.stringify(m.mvp?.winners)})`);
    report.push(`${g}: match #${m.id} done · map ${m.map ?? '—'} · MVP DMs ${dmCount}/10 · 1-vote MVP ${mvpOk ? '✓' : '✗'} · +20 each ${got20 ? '✓' : '✗'}${m.bountyClaims?.length ? ` · bounties claimed: ${m.bountyClaims.map((b) => '⭐' + b.worth).join(', ')}` : ''}`);
  }
  await step('draft-mode-switch', async () => {
    const bd = mod('board'); const dr = mod('draft');
    await bd.onButton(I('S', { customId: 'bd:draftmode' })); if (!/Website/.test(last.S ?? '') || !/drafter\.lol/.test(last.S ?? '')) errors.push('draft switch does not offer Website / In Discord / drafter.lol');
    await bd.onButton(I('S', { customId: 'bd:draftset:link' })); if (dr.draftMode('G') !== 'link') errors.push('board could not switch the draft to drafter.lol');
    await bd.onButton(I('S', { customId: 'bd:draftset:web' })); if (dr.draftMode('G') !== 'web') errors.push('board could not switch the draft to the website');
    await bd.onButton(I('S', { customId: 'bd:draftset:discord' })); if (dr.draftMode('G') !== 'discord') errors.push('board could not switch the draft back to Discord');
  });
  // Test match: 2 real people + 8 dummies → both teams get a real captain
  await step('dummy-captains', () => {
    const X = ih._; const dum = (k) => '9000000000000000' + String(k).padStart(2, '0');
    for (let run = 0; run < 20; run++) {
      const teams = [[P[0], P[1], dum(1), dum(2), dum(3)], [dum(4), dum(5), dum(6), dum(7), dum(8)]].map((t, ti) => t.map((u, k) => ({ userId: u, role: lolRoles[k], rating: 1000 + k })));
      if (!X.isDummy(dum(1))) { errors.push('dummy id format changed — update the test'); return; }
      X.splitRealPlayers(teams);
      const caps = mod('captains').plan('G', 'lol', teams).captains;
      if (caps.some((u) => X.isDummy(u))) { errors.push(`a dummy became captain with 2 real players present (${caps})`); return; }
    }
  });
  // MVP tie → shared
  await step('mvp-tie', async () => {
    const m = Object.values(d.matches).find((x) => x.game === 'ow' && x.status === 'done');
    m.mvp = { votes: { [m.teams[0][0].userId]: m.teams[1][0].userId, [m.teams[0][1].userId]: m.teams[1][1].userId }, closesAt: 0 };
    await ih.tick(client);
    if (m.mvp.winners?.length !== 2) errors.push('MVP tie was not shared');
  });
  if (!(sent.H ?? []).some((b) => JSON.stringify(b).includes('BOUNTY CLAIMED'))) errors.push('no bounty-claimed poster');

  // ── 6. Session close → recap goes to general ──
  await step('close', () => ih.onCommand(I('S', { commandName: 'inhouse', options: { getSubcommand: () => 'close', getSubcommandGroup: () => null, getString: (k) => ({ game: 'lol' })[k] ?? null, getBoolean: () => null, getInteger: () => null, getUser: () => null, getChannel: () => null, getRole: () => null } })));
  d.games.lol.autoOpened = true;
  await step('recap', () => ih.postRecap(client, 'G', 'lol', 0));
  const recap = (sent.GEN ?? []).find((b) => JSON.stringify(b).includes('Inhouse Recap'));
  if (!recap) errors.push('recap was not posted in general'); else report.push(`recap in general: "${recap.embeds?.[0]?.title ?? '(V2)'}"`);

  // ── 7. Message as the board + reply from a DM ──
  await step('board-dm', async () => {
    await board.onButton(I('S', { customId: 'bd:dmtpl:' + P[12], values: ['warning'] }));
    await board.onModal(I('S', { customId: `bd:dmform:${P[12]}:warning`, fields: fields({ title: 'please stop flaming', text: 'Keep it friendly in voice, thanks!' }) }));
    const dm = (dms[P[12]] ?? []).at(-1); const t = JSON.stringify(dm ?? {});
    if (!t.includes('Keep it friendly') || t.includes('"S"')) errors.push('board DM missing or reveals the sender');
    await board.onButton(I(P[12], { guildId: null, guild: null, customId: 'bd:dmreply:G' }));
    await board.onModal(I(P[12], { guildId: null, guild: null, customId: 'bd:dmreplyform:G', fields: fields({ text: 'Sorry, will do' }) }));
    if (!(sent.BOARD ?? []).some((b) => JSON.stringify(b).includes('Sorry, will do'))) errors.push('DM reply did not reach the board');
    await board.onButton(I('S', { customId: 'bd:warnuser', users: coll([{ id: P[12], username: 'p12' }]) }));
    if (!/Please Stop Flaming|please stop flaming/i.test(last.S)) errors.push('warning not listed');
  });
  report.push(`board DM: sent as the board, reply arrived, warnings logged (${store.guild('G').board.warnings[P[12]]?.length ?? 0})`);

  // ── 8. Feedback, EVOLLEY, members leaving ──
  await step('fb-send', () => fb.onModal(I(P[3], { customId: 'fb:send', fields: fields({ text: 'More OW nights please' }, { topic: ['idea'] }) })));
  if (JSON.stringify(sent.FBSTAFF ?? []).includes(P[3])) errors.push('feedback revealed the sender!');
  await step('fb-done', async () => {
    const gfb = store.guild('G').feedback; const n = Object.keys(gfb.items).pop();
    await fb.onButton(I(P[5], { customId: `fb:done:${n}` }));
    if (gfb.items[n].resolved) errors.push('a member could mark feedback as handled');
    await fb.onButton(I('S', { customId: `fb:done:${n}` }));
    if (!gfb.items[n].resolved) errors.push('feedback was not marked as handled');
    await fb.onButton(I('S', { customId: `fb:tell:${n}` }));
    if (!gfb.items[n].told) errors.push('sender was not told feedback was handled');
    if (JSON.stringify(sent.FBSTAFF ?? []).includes(P[3])) errors.push('feedback status revealed the sender!');
  });
  await step('vb-create', () => vb.onCommand(I('S', { commandName: 'volleyball', options: { getSubcommand: () => 'create', getString: (k) => ({ when: '2030-11-19 18:30', location: 'Gløshaugen', post_at: '2030-11-16 12:00' })[k] ?? null, getChannel: () => getCh('VB'), getInteger: () => null, getBoolean: (k) => (k === 'weekly' ? true : null), getRole: () => null } })));
  gone.add(P[4]); d.leftSweepAt = 0; await step('left', () => ih.leftSweep(client, 'G')); await wait(150);
  if (!ih.hasLeft('G', P[4])) errors.push('member who left was not detected');
  gone.delete(P[4]); d.leftSweepAt = 0; await step('rejoin', () => ih.leftSweep(client, 'G')); await wait(150);

  // ── 9. End Season → undo → end again → items cleared after 24h ──
  for (const u of P.slice(0, 5)) d.stats.lol[u] = { w: 8 + P.indexOf(u), l: 4, streak: 0, mvps: 1 }; // some ranked players → champion roles
  const spBefore = d.players[P[1]].sp;
  const endSeason = async () => { await board.onButton(I('S', { customId: 'bd:season' })); await board.onModal(I('S', { customId: 'bd:seasonform', fields: fields({ confirm: 'end' }) })); };
  await step('season-wrongword', () => board.onModal(I('S', { customId: 'bd:seasonform', fields: fields({ confirm: 'nope' }) })));
  if (d.lastSeasonEnd) errors.push('season ended without typing END');
  await step('season-end', endSeason); await wait(300);
  const ended = !!d.lastSeasonEnd && Object.keys(d.stats.lol ?? {}).length === 0;
  const spAfter = d.players[P[1]].sp;
  if (!ended) errors.push('season did not end');
  if (spAfter !== Math.round(spBefore * 0.2) + 500) errors.push(`Studiepoeng not 20%+500 (${spBefore} → ${spAfter})`);
  const recapPosted = (sent.GEN ?? []).some((b) => JSON.stringify(b).includes('Season 1 Recap'));
  const champRoles = [...roles.values()].filter((r) => r.name.startsWith('🏆')).length;
  if (!recapPosted) errors.push('season recap not posted in general');
  report.push(`End Season: recap ${recapPosted ? '✓' : '✗'} · ${champRoles} champion roles · ⭐ ${spBefore} → ${spAfter} · Wrapped DMs going out`);
  await step('season-undo', async () => { await board.onButton(I('S', { customId: 'bd:undo2' })); });
  if (d.players[P[1]].sp !== spBefore || d.lastSeasonEnd) errors.push('undo did not restore Studiepoeng / season');
  if ([...roles.values()].some((r) => r.name.startsWith('🏆'))) errors.push('undo did not remove champion roles');
  await step('season-end-again', endSeason); await wait(300);
  d.lastSeasonEnd.undoUntil = Date.now() - 1;
  await step('season-tick', () => ih.tick(client)); await wait(200);
  if (d.players[P[1]].shop?.colorName || d.players[P[2]].shop?.flair || d.players[P[3]].shop?.title) errors.push('market items were not removed after the season');
  report.push(`undo ${errors.some((e) => /undo/.test(e)) ? '✗' : '✓'} · items removed after 24h ${d.players[P[2]].shop?.flair ? '✗' : '✓'} · now ${d.seasonNumber ? `Season ${d.seasonNumber}` : '?'}`);

  // ── 10. Outside services failing + every card ──
  for (const mode of ['429', 'down', 'ok']) { net = mode; for (const p of Object.values(d.players)) if (p.lol?.live) p.lol.live.at = 0; await step('riot-' + mode, () => ih.tick(client)); }
  await step('renders', async () => {
    const user = (u) => ({ id: u, username: u, displayName: u, displayAvatarURL: () => null });
    for (const g of ['lol', 'val', 'ow']) {
      checkLimits('leaderboard ' + g, render(await ih.leaderboardMessage(client, 'G', g)));
      checkLimits('stats ' + g, render(ih.statsMessage('G', user(P[1]), g)));
    }
    checkLimits('profile', render(ih.profileMessage('G', user(P[3]), P[3])));
    checkLimits('wrapped', render(ih.wrappedMessage('G', user(P[1]), P[1])));
    checkLimits('prediction board', render(await ih.predictionBoard(client, 'G')));
    checkLimits('market', render(await shop.shopMessage(client, 'G')));
    checkLimits('board panel', render(board.panelMessage('G')));
  });
  // 🧪 Test Match from Manage Queue · ⚙️ Staff Settings · 🏅 rank emblems · 👯 new duo rules
  await step('test-match-staff-duo', async () => {
    const X = ih._; const d0 = X.ih('G');
    d0.players.S = { ...(d0.players.S ?? {}), lol: { ...d0.players[P[0]].lol, tier: 'GOLD', div: 2, lp: 10, unranked: false } };
    require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'rankicons.js'))._set(`lol:${String(d0.players.S.lol.tier).toLowerCase()}`, '<:rk_test:1>');
    await ih.onButton(I(P[6], { customId: 'ih:mtest:lol' })); if (!/Only \*\*inhouse staff/.test(last[P[6]] ?? '')) errors.push('a non-staff member could start a test match');
    const before = Object.keys(d0.matches).length;
    await ih.onButton(I('S', { customId: 'ih:mtest:lol' }));
    const tm = Object.values(d0.matches).find((x) => x.status === 'live' && x.test && x.teams.flat().some((p) => p.userId === 'S'));
    if (!tm || Object.keys(d0.matches).length !== before + 1) { errors.push('Test Match did not start: ' + (last.S ?? '').slice(0, 200)); return; }
    if (tm.teams.flat().length !== 10 || tm.teams.flat().filter((p) => X.isDummy(p.userId)).length !== 9) errors.push('test match is not you + 9 bots');
    const lob = JSON.stringify(render(ih.lobbyPayload('G', tm)));
    if (!lob.includes('<:rk_test:1>')) errors.push('rank emblem not shown next to the player: tier ' + d0.players.S.lol.tier + ' · ' + (lob.match(/<@S>[^"]{0,120}/) ?? [''])[0]);
    if (!lob.includes('ih:staffset')) errors.push('Staff Settings button missing');
    if (!lob.includes('ih:ids:')) errors.push('Riot IDs button missing');
    if (!(ih.lobbyPayload('G', tm).flags & 32768)) errors.push('lobby message is not the new tidy layout');
    if (/Captains\*\* ·/.test(lob)) errors.push('lobby still repeats the captains line');
    await ih.onButton(I(P[6], { customId: `ih:ids:${tm.id}` })); if (!/Riot IDs/.test(last[P[6]] ?? '')) errors.push('Riot IDs button did not show the list: ' + (last[P[6]] ?? '').slice(0, 120));
    await ih.onButton(I(P[6], { customId: `ih:staffset:${tm.id}` })); if (!/Staff Settings are for inhouse staff/.test(last[P[6]] ?? '')) errors.push('a non-staff member opened Staff Settings');
    await ih.onButton(I('S', { customId: `ih:staffset:${tm.id}` })); if (!/Change Captain/.test(last.S ?? '') || !/Cancel Match/.test(last.S ?? '')) errors.push('Staff Settings menu is missing buttons');
    delete tm.vote; await ih.onButton(I('S', { customId: `ih:votenow:${tm.id}` })); if (!tm.vote?.messageId) errors.push('Open Winner Vote Now did not post the vote panel');
    if (!/TEAM OP\.GG/.test(lob)) errors.push('op.gg buttons missing from the lobby');
    if (tm.vote?.messageId && Date.now() - tm.createdAt < 600_000 && !tm.vote.startedBy) errors.push('test match opened the winner vote before 10 minutes');
    { const png = await require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'teamcard.js')).render(client, 'G', tm); if (!png) errors.push('team card picture failed'); else fs.writeFileSync(path.join(os.tmpdir(), 'teamcard.png'), png); }
    await ih.onButton(I('S', { customId: 'ih:mtestclean:lol' })); if (tm.status === 'live') errors.push('Remove Test Bots did not cancel the test match');
    // duo rules: Master needs approval, Grandmaster+ can't
    const pr = (u) => d0.players[u].lol;
    Object.assign(pr(P[0]), { tier: 'MASTER', lp: 100 }); Object.assign(pr(P[1]), { tier: 'GOLD', div: 2 }); Object.assign(pr(P[2]), { tier: 'GRANDMASTER', lp: 500 });
    for (const u of [P[0], P[1], P[2]]) { const ds = d0.duos?.lol ?? []; d0.duos.lol = ds.filter((x) => x.a !== u && x.b !== u); }
    const inv = async (a, b) => { last[a] = ''; await ih.onButton(I(a, { customId: 'ih:duopick:lol', users: coll([{ id: b, bot: false }]), values: [b] })); };
const duoCmd = (u, partner) => I(u, { commandName: 'duo', channel: getCh('QLOL'), options: { getSubcommand: () => 'invite', getSubcommandGroup: () => null, getUser: (k) => (k === 'partner' ? { id: partner, bot: false } : null), getString: (k) => ({ game: 'lol', mode: 'same' })[k] ?? null, getBoolean: () => null, getInteger: () => null, getChannel: () => null, getRole: () => null, getMember: () => null } });
        await ih.onCommand(duoCmd(P[2], P[3]));
    if (!/can't duo/i.test(last[P[2]] ?? '')) errors.push('a Grandmaster player could send a duo invite: ' + (last[P[2]] ?? '').slice(0, 150));
    await ih.onCommand(duoCmd(P[0], P[1]));
    const tok = Object.entries(d0.duoInvites ?? {}).find(([, v]) => v.a === P[0] && v.b === P[1])?.[0];
    if (!tok) { errors.push('Master player could not send a duo invite: ' + (last[P[0]] ?? '').slice(0, 150)); return; }
    await ih.onButton(I(P[1], { customId: `ih:duoyes:${tok}` }));
    if (!d0.duoPending?.[tok]) errors.push('Master duo was not sent to staff for approval');
    if ((d0.duos.lol ?? []).some((x) => x.a === P[0])) errors.push('Master duo was locked in without staff approval');
    const th = Object.values(chans).find((c) => c.name === '🔒 Staff · Duo Approvals');
    if (!th || !/Duo Request/.test(JSON.stringify(sent[th.id] ?? []))) errors.push('duo request did not land in the private staff thread');
    if (th && th.threadType !== 12) errors.push('staff thread is not private');
    await ih.onButton(I(P[1], { customId: `ih:duook:${tok}` })); if (!d0.duoPending?.[tok]) errors.push('a player could approve their own duo');
    // staff can find it in ⚙️ Manage Queue → 👯 Duo Requests and approve it from there
    await ih.onButton(I('S', { customId: 'ih:manage:lol' }));
    if (!/Duo Requests \(1\)/.test(JSON.stringify(last.S ?? ''))) errors.push('Manage Queue does not show the waiting duo request');
    await ih.onButton(I('S', { customId: 'ih:mduos:lol' }));
    if (!JSON.stringify(last.S ?? '').includes(`ih:duook:${tok}`)) errors.push('Duo Requests list has no Approve button');
    await ih.onButton(I('S', { customId: `ih:duook:${tok}` }));
    if (!(d0.duos.lol ?? []).some((x) => x.a === P[0] && x.b === P[1] && x.approvedBy === 'S')) errors.push('staff approval did not create the duo');
    // ✂️ staff can split a duo from Manage Queue
    await ih.onButton(I('S', { customId: 'ih:msplit:lol' }));
    if (!/msplitdo/.test(last.S ?? '')) errors.push('Split a Duo did not list the duos: ' + (last.S ?? '').slice(0, 120));
    await ih.onButton(I('S', { customId: 'ih:msplitdo:lol', values: [`${P[0]}|${P[1]}`] }));
    if ((d0.duos.lol ?? []).some((x) => x.a === P[0] && x.b === P[1])) errors.push('staff Split a Duo did not end the duo');
    // 👯 a duo lasts one match: playing together uses it up
    d0.duos.lol = [...(d0.duos.lol ?? []), { a: P[3], b: P[4], since: Date.now() }];
    const ihx = require(path.join(__dirname, '..', 'src', 'modules', 'inhouse'));
    const dm = await ihx.createMatch(client, 'G', 'lol', P.slice(0, 10).map((u, k) => ({ userId: u, role: ['top', 'jungle', 'mid', 'adc', 'support'][k % 5], at: Date.now() })), null).catch((err) => { errors.push('duo match: ' + err.message); return null; });
    if (dm && !(dm.duos ?? []).some((x) => x.a === P[3])) errors.push('the duo was not put together in the match');
    if ((d0.duos.lol ?? []).some((x) => x.a === P[3] && x.b === P[4])) errors.push('the duo did not end after their match (should last one match)');
    if (dm) { dm.status = 'cancelled'; }
    report.push('test match (you + 9 bots) ✓ · staff settings ✓ · rank emblems ✓ · duo approval in staff thread ✓ · split a duo ✓ · duo lasts one match ✓');
  });
  // 🌐 Website draft: one link, pick a side, full draft over HTTP
  await step('web-draft', async () => {
    const port = 18000 + Math.floor(Math.random() * 2000);
    process.env.DRAFT_PORT = String(port); process.env.DRAFT_PUBLIC_URL = `http://127.0.0.1:${port}`; process.env.DRAFT_TUNNEL = 'off';
    const web = require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'draftweb.js'));
    const dr = mod('draft');
    web.start(client); await wait(200);
    if (!web.running()) { errors.push('draft website did not start'); return; }
    const base = `http://127.0.0.1:${port}`;
    const g = store.guild('G'); g.inhouse.draftMode = 'web';
    const teams = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]].map((t) => t.map((k, r) => ({ userId: P[k], role: lolRoles[r], rating: 1500 })));
    const m = { id: 'W1', game: 'lol', status: 'live', createdAt: Date.now(), captains: [P[0], P[5]], teams, totals: [7500, 7500], lobby: { hostId: P[0] }, channels: { lobby: 'LOBW', voice: [] }, lobbyMessageId: 'LOBMSG' };
    g.inhouse.matches.W1 = m;
    const ok = await dr.start(client, 'G', m, await client.channels.fetch('LOBW'));
    if (!ok || m.draft?.mode !== 'web' || !m.draft.key) { errors.push('League match did not start a website draft'); return; }
    const posted = JSON.stringify(sent.LOBW ?? []);
    if (!posted.includes(`/d/${m.draft.key}`)) errors.push('Discord lobby message has no link to the draft website');
    const get = async (u) => { const r = await fetch(base + u); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
    const post = async (b) => (await fetch(`${base}/api/d/${m.draft.key}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
    const page = await get(`/d/${m.draft.key}`); if (page.status !== 200 || !String(page.body).includes('Choose your side')) errors.push('draft page did not load');
    const ch = await get('/api/champions'); if (!(ch.body.list?.length > 10)) errors.push('champion list endpoint is empty');
    if ((await get('/api/d/nope/state')).status !== 404) errors.push('unknown draft link did not give 404');
    let st = (await get(`/api/d/${m.draft.key}/state?v=-1&c=spec1`)).body;
    if (st.phase !== 'ready' || st.you !== 0) errors.push('new website draft is not in the "choose your side" state');
    if (st.players) errors.push('the draft page shows player names before role selection');
    const meOf = (u) => new URL(web.personalUrl(m.draft.key, u)).searchParams.get('me');
    // real match: a seat needs a signed personal link from a player on that team
    if (!(await post({ action: 'join', team: 1 })).error) errors.push('draft: an anonymous visitor took a captain seat in a real match');
    if (!(await post({ action: 'join', team: 1, me: meOf(P[5]) })).error) errors.push('draft: a Red player could sit on Blue');
    if (!(await post({ action: 'join', team: 1, me: meOf(P[20]) })).error) errors.push('draft: someone outside the match took a seat');
    const blue = await post({ action: 'join', team: 1, me: meOf(P[0]) }); const tB = blue.token;
    if (!tB || blue.state.you !== 1) errors.push('joining as Blue captain failed');
    const steal = await post({ action: 'join', team: 1, me: meOf(P[1]) }); if (!steal.error) errors.push('a second person could take a taken Blue spot');
    const red = await post({ action: 'join', team: 2, me: meOf(P[5]) }); const tR = red.token;
    if (!tR || red.state.you !== 2) errors.push('joining as Red captain failed');
    await post({ action: 'ready', token: tB }); if (m.draft.phase !== 'ready') errors.push('draft started with only one captain ready');
    await post({ action: 'unready', token: tB }); if (m.draft.ready[1]) errors.push('Not ready anymore did not work');
    await post({ action: 'ready', token: tB });
    await post({ action: 'ready', token: tR }); if (m.draft.phase !== 'live') { errors.push('draft did not start when both captains were ready'); return; }
    if (!(m.draft.startsAt > Date.now())) errors.push('no 3-2-1 countdown before the first ban');
    const st0 = (await (await fetch(`${base}/api/d/${m.draft.key}/state`)).json());
    if (!st0.startsAt) errors.push('page is not told about the countdown');
    if (!(await post({ action: 'none', token: tB })).error) errors.push('a captain could act during the countdown');
    m.draft.startsAt = Date.now() - 1; // skip the countdown
    // live updates: a waiting spectator gets the hover immediately
    const v0 = m.draft.v;
    const t0 = Date.now(); const waiting = get(`/api/d/${m.draft.key}/state?v=${v0}&c=spec1`);
    await wait(150);
    if ((await post({ action: 'hover', token: tR, champ: 'Ahri' })).error === undefined) errors.push('Red could hover on Blue\'s turn');
    await post({ action: 'hover', token: tB, champ: 'Ahri' });
    const live = (await waiting).body; if (live.hover !== 'Ahri' || Date.now() - t0 > 3000) errors.push('spectator did not get the hover live');
    if (live.watching < 1) errors.push('spectator count is 0');
    await post({ action: 'lock', token: tB }); if (m.draft.bans[1][0] !== 'Ahri') errors.push('website lock-in did not ban');
    await post({ action: 'none', token: tR }); if (m.draft.bans[2][0] !== null) errors.push('website No Ban did not work');
    const dbl = await Promise.all([post({ action: 'hover', token: tB, champ: 'Zed' }).then(() => post({ action: 'lock', token: tB })), post({ action: 'lock', token: tB })]);
    if (m.draft.bans[1].length !== 2) errors.push(`double lock on the website counted wrong (${m.draft.bans[1].length})`);
    // takeover (captain's phone died): only someone on that team (proved by their personal link)
    if (!(await post({ action: 'takeover', team: 2 })).error) errors.push('an anonymous visitor could take over Red');
    if (!(await post({ action: 'takeover', team: 2, me: meOf(P[1]) })).error) errors.push('a Blue player could take over Red');
    if (!(await post({ action: 'takeover', team: 2, me: meOf(P[1]).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')) })).error) errors.push('a forged personal link was accepted');
    const stMe = (await get(`/api/d/${m.draft.key}/state?v=-1&me=${encodeURIComponent(meOf(P[5]))}`)).body;
    if (stMe.me?.team !== 2 || !stMe.me?.captain) errors.push('personal link: the Red captain is not recognised');
    await dr.onButton(I(P[6], { customId: 'dr:mylink:W1' }));
    if (!String(last[P[6]] ?? '').includes(`/d/${m.draft.key}?me=${P[6]}.`)) errors.push('🔑 My Draft Link did not give a Red player their personal link');
    await dr.onButton(I(P[12] ?? 'outsider1', { customId: 'dr:mylink:W1' }));
    if (String(last[P[12] ?? 'outsider1'] ?? '').includes('?me=')) errors.push('🔑 My Draft Link gave a non-player a personal link');
    const take = await post({ action: 'takeover', team: 2, me: meOf(P[6]) }); const tR2 = take.token;
    if (!tR2 || take.state.you !== 2) errors.push('taking over the Red spot failed');
    if (!(await post({ action: 'hover', token: tR, champ: 'Garen' })).error) errors.push('the old Red token still works after a takeover');
    let guard = 0;
    while (m.draft.phase === 'live' && guard++ < 40) {
      const turn = m.draft.step < 20 ? dr.ORDER[m.draft.step] : null; if (!turn) break;
      if (m.draft.step === 9) { await dr._timeout(client, 'G', m); continue; }
      const tok = turn[0] === 1 ? tB : tR2;
      const u = new Set([...m.draft.bans[1], ...m.draft.bans[2], ...m.draft.picks[1].map((x) => x.id), ...m.draft.picks[2].map((x) => x.id)]);
      const want = turn[1] === 'pick' ? lolRoles.find((r) => !m.draft.picks[turn[0]].some((x) => x.role === r)) : null;
      const c = dr._data().list.find((x) => !u.has(x.id) && (!want || x.roles.includes(want))) ?? dr._data().list.find((x) => !u.has(x.id));
      await post({ action: 'hover', token: tok, champ: c.id }); await post({ action: 'lock', token: tok, lane: want });
    }
    if (m.draft.phase !== 'done' || !m.draftResult?.picks[2]?.length) errors.push(`website draft did not finish (${m.draft.phase}, step ${m.draft.step})`);
    st = (await get(`/api/d/${m.draft.key}/state?v=-1`)).body; if (st.phase !== 'done') errors.push('page does not show the draft as done');
    if (!st.players?.[1]?.length) errors.push('the draft page does not show player names at role selection');
    // ✅ roles: each captain confirms who plays what (must be 5 different roles)
    if (!m.draft.confirm || m.draft.confirm[1] || m.draft.confirm[2]) errors.push('roles: captains were not asked to confirm roles');
    if (!(await post({ action: 'roles', token: tB, roles: ['top', 'top', 'mid', 'adc', 'support'] })).error) errors.push('roles: duplicate roles were accepted');
    if (!(await post({ action: 'roles', roles: ['top', 'jungle', 'mid', 'adc', 'support'] })).error) errors.push('roles: a spectator could confirm roles');
    const swapped = m.draft.picks[1].map((x) => x.role); [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    await post({ action: 'roles', token: tB, roles: swapped });
    if (!m.draft.confirm[1] || m.draftResult.picks[1][0].role !== swapped[0]) errors.push('roles: confirming roles did not update the result');
    if (!(await post({ action: 'roles', token: tB, roles: swapped })).error) errors.push('roles: could confirm twice');
    // ✏️ fix a mistake: Blue asks to change pick 1, Red answers
    const usedNow = dr._web.used(m.draft);
    const spare = dr._data().list.find((c) => !usedNow.has(c.id)).id;
    const before = m.draft.picks[1][0].id;
    if (!(await post({ action: 'fixask', kind: 'pick', index: 0, champ: spare })).error) errors.push('fix: a spectator could ask for a change');
    if (!(await post({ action: 'fixask', token: tB, kind: 'pick', index: 0, champ: m.draft.picks[2][0].id })).error) errors.push('fix: could change to a champion that is already taken');
    await post({ action: 'fixask', token: tB, kind: 'pick', index: 0, champ: spare });
    if (!m.draft.fix || m.draft.fix.to !== spare) errors.push('fix: request was not stored');
    if (!(await post({ action: 'fixanswer', token: tB, yes: true })).error) errors.push('fix: the asking captain could approve their own change');
    await post({ action: 'fixanswer', token: tR2, yes: false });
    if (m.draft.fix || m.draft.picks[1][0].id !== before) errors.push('fix: deny did not cancel the change');
    await post({ action: 'fixask', token: tB, kind: 'pick', index: 0, champ: spare });
    await post({ action: 'fixanswer', token: tR2, yes: true });
    if (m.draft.picks[1][0].id !== spare || m.draft.fix) errors.push('fix: allowed change was not applied');
    if (m.draftResult.picks[1][0].name !== dr._data().byId[spare].name) errors.push('fix: saved result not updated after the change');
    // restart → back to choosing sides, same link (only a captain may do it on a real match)
    if (!(await post({ action: 'restart' })).error || m.draft.phase !== 'done') errors.push('a spectator could restart a real match draft');
    await post({ action: 'restart', token: tB });
    if (m.draft.phase !== 'ready' || m.draft.seats[1] || m.draftResult) errors.push('Restart draft did not reset it');
    // test matches: a bot can play a side
    m.test = true; await post({ action: 'bot', team: 2 }); if (m.draft.seats[2] !== 'bot' || !m.draft.ready[2]) errors.push('bot could not take a side in a test match');
    checkLimits('web draft board', render(await dr.boardPayload('G', m)));
    // the panel switch has 3 options
    await board.onButton(I('S', { customId: 'bd:draftset:discord' })); if (dr.draftMode('G') !== 'discord') errors.push('board could not switch the draft back to Discord');
    web.stop(); delete g.inhouse.matches.W1; delete process.env.DRAFT_PORT; delete process.env.DRAFT_PUBLIC_URL;
    report.push('website draft: join Blue/Red ✓ · ready ✓ · names hidden until roles ✓ · live updates ✓ · takeover ✓ · 20 turns ✓ · restart ✓');
  });
  await step('queue-card', async () => {
    const lc = store.guild('G').inhouse.games.lol; const wasOpen = lc.open; lc.open = true;
    const t = JSON.stringify(render(ih.panelMessage('G', 'lol'))); if (process.argv.includes('--debug')) out('QC', t.slice(0, 1500));
    if (!/[🟪🟨🟩⬛]{10}/u.test(t)) errors.push('lol queue card: no progress bar');
    if (!/Top \d\/2/.test(t)) errors.push('lol queue card: role buttons have no counts');
    const cfg = store.guild('G').inhouse.games.lol; const was = cfg.open; cfg.open = false;
    const closed = JSON.stringify(render(ih.panelMessage('G', 'lol')));
    if (!/Closed/.test(closed) || /[🟪🟨🟩⬛]{10}/u.test(closed)) errors.push('closed queue card is wrong');
    cfg.open = was; lc.open = wasOpen;
  });
  await step('queue-gif', async () => {
    const qg = require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'queuegif.js'));
    const art = fs.readFileSync(path.join(__dirname, '..', 'assets', 'ntnui-banner.jpg')).toString('base64');
    qg._setSource(async () => art);
    const lc = store.guild('G').inhouse.games.lol; delete lc.gifKey; delete lc.gifAttachId;
    await ih.panelPayload(client, 'G', 'lol'); // starts making the GIF
    for (let k = 0; k < 60 && !qg.get(); k++) await wait(250);
    if (!qg.get()) { errors.push('queue gif: was not made'); return; }
    const first = await ih.panelPayload(client, 'G', 'lol');
    if (!first.files?.some((f) => f.name === 'queue-lol.png') || !JSON.stringify(render({ ...first, _gifKey: undefined })).includes('attachment://queue-lol.png')) errors.push('queue banner: first send does not upload the picture');
    lc.gifKey = qg.get().key; lc.gifAttachId = '123456789012345678';
    const later = await ih.panelPayload(client, 'G', 'lol');
    if (later.files?.length || !later.attachments?.some((x) => x.id === '123456789012345678')) errors.push('queue gif: later edits re-upload instead of keeping it');
    const val = await ih.panelPayload(client, 'G', 'val');
    if (val.files?.length || !JSON.stringify(render(val)).includes('ntnui-banner')) errors.push('queue gif: other games should keep the normal banner');
    // once a minute the tick swaps to the next champion
    const wasOpen = lc.open; lc.open = true; lc.gifKey = 'an-old-one';
    const logs = []; const ol = console.log; console.log = (...x) => logs.push(x.join(' '));
    try { await ih.tick(client); await wait(300); } finally { console.log = ol; }
    if (!logs.some((l) => l.includes('League queue banner →'))) errors.push('queue banner: the minute tick did not swap to the next champion');
    lc.open = wasOpen;
    delete lc.gifKey; delete lc.gifAttachId; qg._setSource(null);
  });
  // 🎯 Test Draft (Manage queue): a practice draft on the website, no match
  await step('test-draft', async () => {
    const web = require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'draftweb.js'));
    const dr = mod('draft');
    if (!web.running()) {
      const port = 18000 + Math.floor(Math.random() * 2000);
      process.env.DRAFT_PORT = String(port); process.env.DRAFT_PUBLIC_URL = `http://127.0.0.1:${port}`; process.env.DRAFT_TUNNEL = 'off';
      web.start(client); await wait(200);
    }
    if (!web.running()) { errors.push('test draft: website not running'); return; }
    const g = store.guild('G');
    const before = Object.keys(g.inhouse.matches).length;
    await ih.onButton(I('S', { customId: 'ih:mdraft:lol' }));
    const sb = Object.values(g.inhouse.sandbox ?? {})[0];
    if (!sb) { errors.push('test draft: no practice draft made'); return; }
    if (Object.keys(g.inhouse.matches).length !== before) errors.push('test draft: it created a real match');
    if (!JSON.stringify(last.S ?? '').includes(`/d/${sb.draft.key}`)) errors.push('test draft: reply has no link');
    await ih.onButton(I('S', { customId: 'ih:mdraft:lol' }));
    if (Object.keys(g.inhouse.sandbox).length !== 1) errors.push('test draft: pressing again made a second one instead of reusing');
    const post = async (b) => (await fetch(`${web.publicBase()}/api/d/${sb.draft.key}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
    const st = await (await fetch(`${web.publicBase()}/api/d/${sb.draft.key}/state`)).json();
    if (st.title !== 'Practice draft') errors.push('test draft: page is not labelled as a practice draft');
    const tB = (await post({ action: 'join', team: 1 })).token;
    await post({ action: 'bot', team: 2 });
    await post({ action: 'ready', token: tB });
    if (sb.draft.phase !== 'live') { errors.push('test draft: did not start with you + a bot'); return; }
    sb.draft.startsAt = Date.now() - 1;
    for (let k = 0; k < 25 && sb.draft.phase === 'live'; k++) await dr._web.serial(sb.id, () => dr._timeout(client, 'G', sb));
    if (sb.draft.phase !== 'done' || sb.draft.picks[1].length !== 5 || sb.draft.picks[2].length !== 5) errors.push('test draft: did not finish 5 v 5');
    if (JSON.stringify(sent).includes(`#${sb.id}`)) errors.push('test draft: something was posted about it in Discord');
    await post({ action: 'restart' });
    if (sb.draft.phase !== 'ready' || sb.draft.picks[1].length) errors.push('test draft: could not restart after it finished');
    for (let k = 0; k < 2; k++) await dr._web.serial(sb.id, async () => { sb.draft.phase = 'done'; });
    await ih.onButton(I('S', { customId: 'ih:mdraft:lol' }));
    if (sb.draft.phase !== 'ready') errors.push('test draft: pressing the button after a finished draft did not give a fresh one');
    const junk = await fetch(`${web.publicBase()}/card/NOPE123/__proto__.png`);
    if (junk.status !== 404 || store.guildIds().includes('NOPE123')) errors.push('website: a made-up card link created data or did not 404');
    sb.createdAt = Date.now() - 4 * 3600_000; dr.tick(client, 'G');
    if (Object.keys(g.inhouse.sandbox).length) errors.push('test draft: old practice draft was not cleaned up');
  });
  // 📊 Weekly board digest
  await step('web-veto', async () => {
    const web = require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'draftweb.js'));
    const MV = require(path.join(__dirname, '..', 'src', 'modules', 'inhouse', 'mapveto.js'));
    if (!web.running()) {
      const port = 18000 + Math.floor(Math.random() * 2000);
      process.env.DRAFT_PORT = String(port); process.env.DRAFT_PUBLIC_URL = `http://127.0.0.1:${port}`; process.env.DRAFT_TUNNEL = 'off';
      web.start(client); await wait(200);
    }
    if (!web.running()) { errors.push('veto: website not running'); return; }
    const base = web.publicBase();
    const g = store.guild('G'); g.inhouse.valVeto = 'web';
    if (!MV.useWeb('G')) errors.push('veto: website mode not active');
    const teams = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]].map((t) => t.map((k) => ({ userId: P[k], rating: 1500 })));
    const mk = (id, extra = {}) => ({ id, gid: 'G', game: 'val', status: 'live', createdAt: Date.now(), captains: [P[0], P[5]], teams, totals: [7500, 7500], lobby: { hostId: P[0] }, channels: { lobby: 'LOBV', voice: [] }, lobbyMessageId: 'LOBVMSG', veto: MV.pool('G'), ...extra });
    let m = mk('V1'); g.inhouse.matches.V1 = m;
    if (m.veto.pool.length < 4) { errors.push('veto: map pool too small to test'); return; }
    const pool0 = m.veto.pool.slice();
    await MV.start(client, 'G', m, await client.channels.fetch('LOBV'));
    const key = m.veto.web?.key;
    if (!key || !JSON.stringify(sent.LOBV ?? []).includes(`/v/${key}`)) { errors.push('veto: Discord card has no link to the veto website'); return; }
    const name = (x) => MAPS.mapParts(x).name;
    const get = async (u) => { const r = await fetch(base + u); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
    const post = async (b, k = key) => (await fetch(`${base}/api/v/${k}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json();
    const me = (uid) => new URL(web.personalVetoUrl(key, uid)).searchParams.get('me');
    const look = async (meP = '', tok = '') => (await get(`/api/v/${key}/state?v=-1&t=${encodeURIComponent(tok)}${meP ? `&me=${encodeURIComponent(meP)}` : ''}`)).body;
    const page = await get(`/v/${key}`); if (page.status !== 200 || !String(page.body).includes('Map Veto')) errors.push('veto page did not load');
    if ((await get('/api/v/nope/state')).status !== 404) errors.push('veto: unknown link did not give 404');
    const done = []; const ok = (label) => done.push(label);

    // 1 · the whole map pool is out before anyone readies up — and before the coin toss
    const s0 = await look();
    if (s0.phase !== 'ready' || s0.pool.map((x) => x.id).join() !== pool0.join() || s0.coin !== null) errors.push('veto: map pool not shown before ready-up (or the coin was visible)');
    const card0 = JSON.stringify(MV.cardPayload('G', m));
    if (!pool0.every((x) => card0.includes(name(x)))) errors.push('veto: the Discord card does not list the map pool');
    if (!card0.includes('mv:mylink:')) errors.push('veto: the Discord card has no 🔑 My Veto Link button');
    ok('pool before ready');

    // 2 · captain authentication (personal links, checked on the server)
    if (!(await post({ action: 'join', team: 1 })).error) errors.push('veto: took a real match seat without a personal link');
    if (!(await post({ action: 'join', team: 1, me: `${P[0]}.AAAAAAAAAAAAAAAAAAAAAA` })).error) errors.push('veto: a forged personal link was accepted');
    if (!(await post({ action: 'join', team: 1, me: new URL(web.personalUrl(key, P[0])).searchParams.get('me') })).error) errors.push('veto: a League draft link was accepted as a veto link');
    if (!(await post({ action: 'join', team: 1, me: me(P[5]) })).error) errors.push('veto: a Red player could sit on Blue');
    if (!(await post({ action: 'join', team: 1, me: me(P[20]) })).error) errors.push('veto: someone outside the match could take a seat');
    const sB = await look(me(P[0]));
    if (!sB.me?.captain || sB.me.team !== 1) errors.push('veto: the personal link did not identify the Blue captain');
    let tB = (await post({ action: 'join', team: 1, me: me(P[0]) })).token; const tR = (await post({ action: 'join', team: 2, me: me(P[5]) })).token;
    if (!tB || !tR) { errors.push('veto: captains could not take their seats'); return; }
    ok('auth');

    // 3 · takeovers: other team / spectators refused; a teammate may replace, the captain may reclaim
    if (!(await post({ action: 'takeover', team: 1, me: me(P[6]) })).error) errors.push('veto: a Red player took over Blue');
    if (!(await post({ action: 'takeover', team: 1 })).error) errors.push('veto: a spectator took over Blue');
    for (const a of [{ action: 'ready' }, { action: 'unready' }, { action: 'side', side: 'attack' }, { action: 'ban', map: pool0[0] }, { action: 'hover', map: pool0[0] }, { action: 'restart' }, { action: 'fixask' }, { action: 'bot', team: 1 }]) {
      if (!(await post(a)).error) errors.push(`veto: a spectator could ${a.action}`);
    }
    const tSub = (await post({ action: 'takeover', team: 1, me: me(P[1]) })).token;
    if (!tSub || m.veto.web.seats[1] !== tSub) errors.push('veto: a Blue teammate could not replace the Blue captain');
    if (!(await post({ action: 'ready', token: tB })).error) errors.push('veto: the replaced captain kept control');
    tB = (await post({ action: 'join', team: 1, me: me(P[0]) })).token; // the captain comes back on another device
    if (!tB || m.veto.web.seats[1] !== tB) errors.push('veto: the captain could not reclaim their seat');
    if (!(await post({ action: 'join', team: 1, me: me(P[2]) })).error) errors.push('veto: a teammate "joined" an occupied seat without taking over');
    ok('takeover');

    // 4 · ready / unready (no clock while teams plan)
    await post({ action: 'ready', token: tB }); await post({ action: 'unready', token: tB });
    if (m.veto.web.ready[1]) errors.push('veto: unready did not work');
    if (m.veto.web.endsAt) errors.push('veto: a timer runs while teams are planning');
    await post({ action: 'ready', token: tR }); if (m.veto.web.phase !== 'ready') errors.push('veto: started with one captain ready');
    if ((await look()).pool.map((x) => x.id).join() !== pool0.join()) errors.push('veto: the map pool changed before the coin toss');
    await Promise.all([post({ action: 'ready', token: tB }), post({ action: 'ready', token: tB }), post({ action: 'ready', token: tR })]); // double presses at once
    if (m.veto.web.phase !== 'coin' || ![1, 2].includes(m.veto.web.coin)) { errors.push('veto: no coin toss after both ready'); return; }
    ok('ready/unready');

    // 5 · coin toss and side pick
    if (!(await post({ action: 'side', token: tB, side: 'attack' })).error) errors.push('veto: a side was picked while the coin was in the air');
    if (!(await post({ action: 'unready', token: tB })).ok || m.veto.web.phase !== 'coin') errors.push('veto: un-ready after the toss changed the veto');
    await MV._.serial(m.id, () => MV._.timeout('G', m)); // the coin lands
    if (m.veto.web.phase !== 'side') { errors.push('veto: no side pick after the coin toss'); return; }
    const win = m.veto.web.coin; const lose = 3 - win; const tok = (t) => (t === 1 ? tB : tR);
    if (!(await post({ action: 'side', token: tok(lose), side: 'attack' })).error) errors.push('veto: the coin-toss loser could pick the side');
    if (!(await post({ action: 'side', token: tok(win), side: 'middle' })).error) errors.push('veto: a made-up side was accepted');
    await Promise.all([post({ action: 'side', token: tok(win), side: 'defense' }), post({ action: 'side', token: tok(win), side: 'attack' })]);
    const sides = m.veto.web.sides;
    if (!sides || !['attack', 'defense'].includes(sides[win]) || sides[lose] === sides[win]) errors.push('veto: sides not set from the winner\'s choice');
    if (m.veto.web.firstBan !== lose) errors.push('veto: the coin-toss loser should ban first');
    if (m.veto.web.phase !== 'ban') { errors.push('veto: no ban phase after the side pick'); return; }
    ok('coin + side');

    // 6 · turns: out of turn, bad maps, double clicks
    const free = () => m.veto.pool.filter((x) => !m.veto.banned.includes(x));
    if (!(await post({ action: 'ban', token: tok(win), map: free()[0] })).error) errors.push('veto: the winner could ban out of turn');
    if (!(await post({ action: 'hover', token: tok(win), map: free()[0] })).error) errors.push('veto: hover out of turn was accepted');
    if (!(await post({ action: 'ban', token: tok(lose), map: 'Dust II' })).error) errors.push('veto: a map outside the pool was banned');
    const [f0, f1] = free();
    const [r1, r2] = await Promise.all([post({ action: 'ban', token: tok(lose), map: f0, n: 0 }), post({ action: 'ban', token: tok(lose), map: f1, n: 0 })]);
    if (m.veto.banned.length !== 1 || !!r1.error === !!r2.error) errors.push('veto: a double click banned two maps');
    if (!(await post({ action: 'ban', token: tok(lose), map: f1 })).error) errors.push('veto: the same captain banned twice in a row');
    if (!(await post({ action: 'ban', token: tok(win), map: m.veto.banned[0] })).error) errors.push('veto: an already banned map was banned again');
    if (!(await post({ action: 'hover', token: tok(win), map: free()[0], n: 0 })).error) errors.push('veto: a stale hover (old turn) was accepted');
    ok('turns');

    // 7 · timeout: bans the hovered map for the team on turn, marked as timed out; a timer is armed
    if (!MV._.timers.has(m.id)) errors.push('veto: no turn timer armed during the ban phase');
    const tTurn = MV._.turnOf(m); const hov = free()[1];
    await post({ action: 'hover', token: tok(tTurn), map: hov });
    await MV._.serial(m.id, () => MV._.timeout('G', m));
    if (m.veto.banned[1] !== hov || m.veto.web.banBy[1] !== tTurn || m.veto.web.banAuto?.[1] !== true) errors.push('veto: timeout did not ban the hovered map for the right team');
    ok('timeout');

    // 8 · undo a ban: asked by the team that made it, approved by the other captain
    if (!(await post({ action: 'fixask', token: tok(3 - tTurn) })).error) errors.push('veto: a captain asked to undo the other team\'s ban');
    await post({ action: 'fixask', token: tok(tTurn) });
    if (!m.veto.web.fix) errors.push('veto: the undo request was not created');
    if (!(await post({ action: 'fixanswer', token: tok(tTurn), yes: true })).error) errors.push('veto: the asking captain approved their own undo');
    await post({ action: 'fixanswer', token: tok(3 - tTurn), yes: false });
    if (m.veto.banned.length !== 2) errors.push('veto: a denied undo still removed the ban');
    await post({ action: 'fixask', token: tok(tTurn) }); await post({ action: 'fixanswer', token: tok(3 - tTurn), yes: true });
    if (m.veto.banned.length !== 1 || MV._.turnOf(m) !== tTurn) errors.push('veto: an approved undo did not give the turn back');
    ok('undo');

    // 9 · bot restart in the middle of the veto: everything comes back from the saved data
    const before = { pool: m.veto.pool.join(), banned: m.veto.banned.join(), seats: JSON.stringify(m.veto.web.seats), turn: MV._.turnOf(m) };
    clearTimeout(MV._.timers.get(m.id)); MV._.timers.delete(m.id);
    m = JSON.parse(JSON.stringify(m)); g.inhouse.matches.V1 = m; // "loaded from disk"
    MV.init(client);
    const after = await look('', tok(before.turn));
    if (after.pool.map((x) => x.id).join() !== before.pool || after.banned.join() !== before.banned || after.you !== before.turn || after.turn !== before.turn) errors.push('veto: the veto was not restored after a bot restart');
    if (!MV._.timers.has(m.id) || !(m.veto.web.endsAt > Date.now())) errors.push('veto: the turn timer was not re-armed after a bot restart');
    ok('restart recovery');

    // 10 · alternating bans to the end
    let guard = 0;
    while (m.veto.web.phase === 'ban' && guard++ < 20) {
      const t = MV._.turnOf(m);
      await post({ action: 'hover', token: tok(t), map: free()[0] });
      const r = await post({ action: 'ban', token: tok(t), map: free()[0], n: m.veto.banned.length }); if (r.error) { errors.push('veto ban: ' + r.error); break; }
    }
    const by = m.veto.web.banBy;
    if (by[0] !== lose || by.some((t, k) => k && t === by[k - 1])) errors.push('veto: bans did not alternate starting with the coin-toss loser');
    if (m.veto.web.phase !== 'done' || !m.map || m.veto.banned.length !== m.veto.pool.length - 1 || free().length !== 1 || free()[0] !== m.map) errors.push('veto: did not finish with the one map left');
    if (m.veto.pool.join() !== pool0.join()) errors.push('veto: the map pool changed during the veto');
    ok('alternating bans');

    // 11 · the final map and sides reach Discord
    if (JSON.stringify(m.mapSides) !== JSON.stringify(sides)) errors.push('veto: sides not saved on the match');
    const st = await look();
    if (st.phase !== 'done' || st.map !== m.map) errors.push('veto: finished state not shown on the page');
    const lobbyEdit = (edited.LOBV ?? []).filter((e) => e.mid === 'LOBVMSG').pop();
    if (!lobbyEdit || !lobbyEdit.body.includes(name(m.map)) || !/attacks first|defends first/.test(lobbyEdit.body)) errors.push('veto: the lobby message was not updated with the map and sides');
    const card = JSON.stringify(MV.cardPayload('G', m)); if (!card.includes(name(m.map).toUpperCase()) || !/starts on/.test(card)) errors.push('veto: the Discord card does not show the map and sides');
    ok('lobby sync');

    // 12 · a misclick on the final ban can be undone (with the other captain's OK), which reopens the veto
    const lastBy = by[by.length - 1]; const finalMap = m.map; const edits0 = (edited.LOBV ?? []).length;
    await post({ action: 'fixask', token: tok(lastBy) }); await post({ action: 'fixanswer', token: tok(3 - lastBy), yes: true });
    if (m.veto.web.phase !== 'ban' || m.map || MV._.turnOf(m) !== lastBy) errors.push('veto: undoing the final ban did not reopen the veto');
    if ((edited.LOBV ?? []).length <= edits0) errors.push('veto: the lobby was not updated after the final ban was undone');
    const again = free().find((x) => x !== finalMap) ?? free()[0];
    await post({ action: 'ban', token: tok(lastBy), map: again });
    if (m.veto.web.phase !== 'done' || !m.map) errors.push('veto: could not finish again after an undo');
    ok('final undo');

    // 13 · a finished veto is locked: only staff can restart it (from Discord)
    if (!(await post({ action: 'takeover', team: 1, me: me(P[1]) })).error) errors.push('veto: a seat changed after the veto finished');
    if (!(await post({ action: 'restart', token: tB })).error) errors.push('veto: a captain restarted a finished real-match veto from the website');
    if (!(await post({ action: 'ban', token: tok(1), map: free()[0] })).error) errors.push('veto: a ban went through after the veto finished');
    await MV.onButton(I(P[0], { customId: `mv:new:${m.id}` }));
    if (!/only inhouse staff/i.test(msgText(P[0]))) errors.push('veto: a captain could restart a finished veto from Discord');
    await MV.onButton(I('S', { customId: `mv:new2:${m.id}` }));
    if (m.veto.web.phase !== 'ready' || m.veto.web.epoch !== 1 || m.veto.banned.length || m.map) errors.push('veto: a staff restart did not start over');
    if (!(edited.LOBV ?? []).slice(-1)[0]?.body || /attacks first|defends first/.test((edited.LOBV ?? []).filter((e) => e.mid === 'LOBVMSG').pop()?.body ?? '')) errors.push('veto: the lobby still shows the old map after a restart');
    await MV.onButton(I(P[0], { customId: `mv:mylink:${m.id}` }));
    if (!msgText(P[0]).includes(`/v/${key}?me=${P[0]}.`)) errors.push('veto: 🔑 My Veto Link did not give the captain their personal link');
    await MV.onButton(I(P[20], { customId: `mv:mylink:${m.id}` }));
    if (msgText(P[20]).includes('?me=')) errors.push('veto: someone outside the match got a personal veto link');
    ok('locked after finish');

    // 14 · the match ends: the page says so and nothing can change
    m.status = 'cancelled'; MV.ended(m);
    if ((await look()).phase !== 'over') errors.push('veto: a cancelled match still shows a running veto');
    if (!(await post({ action: 'join', team: 1, me: me(P[0]) })).error) errors.push('veto: a seat was taken after the match ended');
    if (!(await post({ action: 'restart', token: tB })).error) errors.push('veto: a veto was restarted after the match ended');
    if (MV._.timers.has(m.id)) errors.push('veto: the timer kept running after the match ended');
    ok('match end');

    // 15 · bots in a test match play it through
    const m2 = mk('V2', { test: true }); g.inhouse.matches.V2 = m2;
    await MV.start(client, 'G', m2, await client.channels.fetch('LOBV'));
    await post({ action: 'bot', team: 1 }, m2.veto.web.key); await post({ action: 'bot', team: 2 }, m2.veto.web.key);
    let gg = 0; while (m2.veto.web.phase !== 'done' && gg++ < 20) await MV._.serial(m2.id, () => MV._.timeout('G', m2));
    if (!m2.map) errors.push('veto: bots did not finish a test veto');
    // switch off → random map
    g.inhouse.valVeto = 'off'; if (MV.mode('G') !== 'off' || MV.useWeb('G')) errors.push('veto: turning it off did not stick');
    g.inhouse.valVeto = 'web';
    for (const x of [m, m2]) { x.status = 'cancelled'; MV.ended(x); }
    web.stop();
    report.push(`map veto: ${done.join(' · ')} ✓ · bots → ${m2.map ?? '?'}`);
  });
  await step('digest', async () => {
    const dgm = mod('digest'); const g = store.guild('G'); const now = Date.now();
    client.guilds.cache = new Map([['G', { id: 'G', memberCount: 2146 }]]);
    const iso = (ms) => DateTime.fromMillis(ms, { zone: 'Europe/Oslo' }).toISODate();
    g.aktiv ??= { shifts: {}, settings: {} }; g.aktiv.shifts ??= {};
    g.aktiv.shifts.T1 = { id: 'T1', roleId: 'VALTEAM', channelId: 'AKCH', messageId: 'AKMSG', date: iso(now + 3 * 86_400_000), time: null, joining: [P[0]], notJoining: [], finished: false };
    g.aktiv.shifts.T2 = { id: 'T2', roleId: 'LOLTEAM', channelId: 'AKCH', date: iso(now + 5 * 86_400_000), time: null, joining: [P[1], P[2]], notJoining: [], finished: false };
    g.tickets ??= {}; g.tickets.open ??= {}; g.tickets.open.TCH = { ownerId: P[3], typeId: 'help', number: 7, openedAt: now - 4 * 86_400_000, claimedBy: null };
    g.inhouse.shop ??= {}; (g.inhouse.shop.shoutouts ??= {}).SO1 = { userId: P[4], text: 'hi' };
    g.inhouse.matches.STUCK = { id: 'STUCK', game: 'lol', status: 'live', createdAt: now - 5 * 3_600_000, teams: [[], []] };
    g.volleyball ??= {}; g.volleyball.VBSOON = { title: 'OPEN VOLLEYBALL TRAINING!', location: 'Øya', start: now + 2 * 86_400_000, spots: 12, in: [P[0], P[1]], maybe: [], out: [], waitlist: [], channelId: 'VB' };
    const x = dgm.gather(client, 'G');
    const att = x.attention.join('\n');
    for (const [want, what] of [[/VALTEAM.*short/, 'short aktivHverdag team'], [/ticket/, 'waiting ticket'], [/shoutout/, 'shoutout to approve'], [/#STUCK/, 'stuck inhouse match'], [/only 2\/12/, 'EVOLLEY with few sign-ups']]) if (!want.test(att)) errors.push(`digest: "needs attention" is missing the ${what}`);
    if (/LOLTEAM/.test(att)) errors.push('digest: a covered aktivHverdag shift was flagged as short');
    if (!x.last.some((l) => /inhouse match/.test(l))) errors.push('digest: last week\'s inhouses are missing');
    if (!x.last.some((l) => /2,146 members/.test(l))) errors.push('digest: member count missing');
    if (!x.next.some((l) => /LOLTEAM/.test(l))) errors.push('digest: this week\'s aktivHverdag missing');
    const msg = render(dgm.digestMessage(client, 'G')); checkLimits('digest', msg);
    fs.writeFileSync(path.join(os.tmpdir(), 'digest.txt'), [...x.attention.map((l) => '! ' + l), '', ...x.last, '', ...x.next, '', ...x.health].join('\n'));
    // panel: board only, pick channel, preview
    await dgm.onButton(I(P[5], { customId: 'dg:menu' })); if (!/Only the board/.test(last[P[5]] ?? '')) errors.push('digest: a normal member could open the digest settings');
    await dgm.onButton(I('S', { customId: 'dg:menu' })); if (!/Weekly Board Digest/.test(last.S ?? '')) errors.push('digest: settings did not open');
    await dgm.onButton(I('S', { customId: 'dg:ch', channels: coll([{ id: 'BOARDCH' }]) })); if (g.digest.channelId !== 'BOARDCH') errors.push('digest: channel was not saved');
    await dgm.onButton(I('S', { customId: 'dg:now' })); if (!(sent.BOARDCH ?? []).length) errors.push('digest: Preview Now did not post');
    // schedule: posts once on the right day, not twice
    const before = (sent.BOARDCH ?? []).length; g.digest.lastWeek = null;
    const realNow = DateTime.now; DateTime.now = () => realNow().setZone('Europe/Oslo').set({ weekday: 1, hour: 9, minute: 5 });
    try { await dgm.tick(client); await dgm.tick(client); } finally { DateTime.now = realNow; }
    if ((sent.BOARDCH ?? []).length !== before + 1) errors.push(`digest: Monday schedule posted ${(sent.BOARDCH ?? []).length - before} times (should be 1)`);
    delete g.inhouse.matches.STUCK; delete g.tickets.open.TCH; delete g.inhouse.shop.shoutouts.SO1; delete g.volleyball.VBSOON; delete g.aktiv.shifts.T1; delete g.aktiv.shifts.T2;
    report.push(`digest: ${x.attention.length} attention items · ${x.last.length} last-week lines · ${x.next.length} this-week lines ✓`);
  });
  await step('aktivhverdag-semester', async () => {
    const ahm = modules.find((m) => m.name === 'aktivhverdag');
    const evs = []; const evLog = []; let evMode = 'ok';
    guild.scheduledEvents = {
      create: async (o) => { if (evMode === 'noperm') { const e = new Error('Missing Permissions'); e.code = 50013; throw e; } const ev = { id: 'EV' + (++n), ...o }; evs.push(ev); evLog.push(['create', o]); return ev; },
      edit: async (id, o) => { const ev = evs.find((x) => x.id === id); if (!ev) { const e = new Error('Unknown Guild Scheduled Event'); e.code = 10070; throw e; } Object.assign(ev, o); evLog.push(['edit', o]); return ev; },
      fetch: async (id) => { const ev = evs.find((x) => x.id === id); if (!ev) { const e = new Error('Unknown Guild Scheduled Event'); e.code = 10070; throw e; } return ev; },
      delete: async (id) => { const k = evs.findIndex((x) => x.id === id); if (k >= 0) evs.splice(k, 1); evLog.push(['delete', id]); },
    };
    client.guilds.cache = new Map([['G', guild]]);
    roles.set('VALTEAM', { id: 'VALTEAM', name: 'NTNUI Valorant Blue', toString: () => '<@&VALTEAM>' });
    const role = (id) => ({ id, toString: () => `<@&${id}>` });
    const akCmd = (sub, map = {}) => ahm.onCommand(I('S', { commandName: 'aktivhverdag', options: { getSubcommand: () => sub, getSubcommandGroup: () => null,
      getString: (k) => map[k] ?? null, getInteger: (k) => map[k] ?? null, getRole: (k) => map[k] ?? null, getChannel: (k) => map[k] ?? null, getBoolean: () => null } }));
    const teamMember = (u, extra = {}) => I(u, { member: { displayName: u, roles: { cache: new Map([['VALTEAM', 1]]) }, permissions: { has: () => false } }, ...extra });
    const tokenFrom = (u, kind) => (msgText(u).match(new RegExp(`ah:${kind}:([a-z0-9]+)`)) ?? [])[1];

    await akCmd('settings', { captain_role: role('CAPR'), approval_channel: getCh('APPR'), alert_channel: getCh('ALRT') });
    await akCmd('semester', { name: 'Spring 2027', start: 'week 4 2027', weeks: 14, skip: '31.03.2027' });
    const a = store.guild('G').aktiv;
    if (a.semester?.start !== '2027-01-27') errors.push(`aktivHverdag: "week 4 2027" should start Wed 27.01.2027, got ${a.semester?.start}`);
    if (ahm._.semesterDates(a.semester).length !== 13) errors.push('aktivHverdag: skipped date not removed from the semester');
    await akCmd('team', { action: 'add', team_role: role('VALTEAM'), channel: getCh('VALCH') });
    await akCmd('signup', { channel: getCh('AKPANEL') });
    if (!/Sign up my team/.test(JSON.stringify(sent.AKPANEL ?? []))) errors.push('aktivHverdag: sign-up panel not posted');

    // a member signs the team up
    await ahm.onButton(teamMember(P[5], { customId: 'ah:su' }));
    const tok = tokenFrom(P[5], 'sud');
    if (!tok) { errors.push('aktivHverdag: sign-up did not show the date picker: ' + msgText(P[5]).slice(0, 150)); return; }
    await ahm.onButton(teamMember(P[5], { customId: `ah:sud:${tok}`, values: ['2027-01-27', '2027-02-03'] }));
    if (!last[P[5] + ':modal']) errors.push('aktivHverdag: no game form after picking dates');
    await ahm.onModal(teamMember(P[5], { customId: `ah:sum:${tok}`, fields: fields({ game: 'Valorant', why: 'Two Immortal players' }) }));
    const t = a.teams.VALTEAM;
    if (t?.captainId !== P[5] || t.dates.length !== 2) errors.push('aktivHverdag: team sign-up not saved: ' + msgText(P[5]).slice(0, 200));
    if (!(memberRoles[P[5]] ?? []).includes('CAPR')) errors.push('aktivHverdag: captain role not given');
    if (!/ah:gok:VALTEAM/.test(JSON.stringify(sent.APPR ?? []))) errors.push('aktivHverdag: game not sent to the board for approval');
    if (Object.values(a.shifts).filter((x) => x.roleId === 'VALTEAM').length !== 2) errors.push('aktivHverdag: shifts not created for the chosen dates');

    // a teammate can't sign the team up again
    await ahm.onButton(teamMember(P[6], { customId: 'ah:su' }));
    if (!/already signed up/.test(msgText(P[6]))) errors.push('aktivHverdag: a second sign-up for the same team was not blocked');

    // board approves the game
    await ahm.onButton(I('S', { customId: `ah:gok:VALTEAM:${t.gameVer}`, message: { id: 'AP', embeds: [{ title: 'x', description: 'y' }] } }));
    if (t.gameStatus !== 'approved') errors.push('aktivHverdag: game approval did not stick');

    // a session coming up soon gets its Discord event in the website format
    const sh = Object.values(a.shifts).find((x) => x.roleId === 'VALTEAM');
    sh.date = DateTime.now().setZone('Europe/Oslo').plus({ days: 5 }).toISODate();
    await ahm.tick(client);
    const ev = evs.find((x) => x.id === sh.eventId);
    if (!ev) errors.push('aktivHverdag: no Discord event created for a session 5 days away');
    else {
      if (ev.name !== 'aktivHverdag – Valorant') errors.push(`aktivHverdag: event name wrong: ${ev.name}`);
      if (!/^Game: Valorant\nTeam: NTNUI Valorant Blue\nHosts: 1\/2 joining\n\n/.test(ev.description)) errors.push(`aktivHverdag: event description not in the website format: ${JSON.stringify(ev.description.slice(0, 90))}`);
      if (ev.entityType !== 3 || !/Loholt/.test(ev.entityMetadata?.location)) errors.push('aktivHverdag: event is not External at the default place');
      if (+ev.scheduledEndTime - +ev.scheduledStartTime !== 90 * 60_000) errors.push('aktivHverdag: event should last 1.5 hours');
    }
    if (ev && !Buffer.isBuffer(ev.image)) errors.push('aktivHverdag: event created without a cover picture');
    // board uploads a picture for the game → the event cover is replaced
    await akCmd('picture', { game: 'Valorant' });
    const ptok = (msgText('S').match(/ah:picg:([a-z0-9]+)/) ?? [])[1];
    if (!ptok) errors.push('aktivHverdag: picture action has no upload button');
    else {
      await ahm.onButton(I('S', { customId: `ah:picg:${ptok}` }));
      const mtok = (JSON.stringify(last['S:modal'] ?? {}).match(/ah:picm:([a-z0-9]+)/) ?? [])[1];
      if (!mtok) errors.push('aktivHverdag: picture button did not open an upload form');
      else {
        const realFetch2 = global.fetch;
        global.fetch = async (u, o) => (String(u).includes('cdn.test/pic') ? { status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => fs.readFileSync(path.join(__dirname, '..', 'assets', 'ntnui-logo.png')) } : realFetch2(u, o));
        const before = evLog.length;
        try { await ahm.onModal(I('S', { customId: `ah:picm:${mtok}`, fields: { getUploadedFiles: () => ({ first: () => ({ url: 'https://cdn.test/pic.png' }) }) } })); } finally { global.fetch = realFetch2; }
        if (!/Event Picture Saved/.test(msgText('S'))) errors.push('aktivHverdag: picture upload failed: ' + msgText('S').slice(0, 160));
        if (!evLog.slice(before).some((x) => x[0] === 'edit' && Buffer.isBuffer(x[1].image))) errors.push('aktivHverdag: new picture did not update the event cover');
      }
    }
    const far = Object.values(a.shifts).find((x) => x.roleId === 'VALTEAM' && x !== sh);
    if (far.eventId) errors.push('aktivHverdag: event created more than two weeks early');

    // joining updates "Hosts:"
    sh.messageId = 'AKSHIFT';
    await ahm.onButton(teamMember(P[6], { customId: 'ah:join', message: { id: 'AKSHIFT' } }));
    if (!/Hosts: 2\/2 joining/.test(evs.find((x) => x.id === sh.eventId)?.description ?? '')) errors.push('aktivHverdag: joining did not update the event\'s Hosts line');

    // deleted by hand → recreated
    evs.length = 0;
    await akCmd('syncevents');
    if (!evs.some((x) => x.id === sh.eventId)) errors.push('aktivHverdag: a hand-deleted event was not recreated');

    // missing permission → warning, no crash
    evs.length = 0; sh.eventId = null; evMode = 'noperm'; a.eventWarnAt = 0;
    await ahm.tick(client);
    if (!/Create aktivHverdag Events/.test(JSON.stringify(sent.ALRT ?? []))) errors.push('aktivHverdag: no warning when the bot lacks Manage Events');
    evMode = 'ok';

    // new semester resets everything (after confirming)
    await akCmd('semester', { name: 'Autumn 2027', start: '18.08.2027', weeks: 12 });
    const stok = tokenFrom('S', 'semok');
    if (!stok) errors.push('aktivHverdag: new semester did not ask for confirmation');
    else await ahm.onButton(I('S', { customId: `ah:semok:${stok}` }));
    if (Object.keys(a.teams).length || Object.values(a.shifts).some((x) => !x.finished) || a.semester?.name !== 'Autumn 2027' || a.archive.at(-1)?.name !== 'Spring 2027')
      errors.push('aktivHverdag: new semester did not reset teams/shifts or archive the old one');
    report.push(`aktivHverdag: semester · sign-up · captain · approval · events (${evLog.filter((x) => x[0] === 'create').length} created) · reset ✓`);
  });

  await step('support-panel', async () => {
    const tk = mod('tickets'); const g = store.guild('G'); const E = require(S + 'util/emojis'); const P2 = require(S + 'modules/panels');
    const keep = { fb: g.feedback, t: { ...g.tickets } };
    const panel = (o) => JSON.stringify(render(tk.panelMessage(guild, o)));
    // without a feedback channel the panel only has tickets; with one, both are in the same message
    g.feedback = {};
    if (/fb:open/.test(panel())) errors.push('support panel: feedback button shown before feedback is set up');
    g.feedback = { channelId: 'FBSTAFF', panel: { channelId: 'OLDFB', messageId: 'oldfbmsg' }, items: {}, next: 1, blocked: [], last: {} };
    for (const id of ['ticket:open:support', 'ticket:open:arkaden', 'ticket:open:verify', 'ticket:open:apply', 'fb:open']) if (!panel().includes(id)) errors.push(`support panel: ${id} is missing`);
    if (/ticket:open:report/.test(panel())) errors.push('support panel: the hidden report type is shown');
    for (const pic of ['banner-support', 'banner-feedback']) if (!panel().includes(pic)) errors.push(`support panel: picture ${pic} is missing`);

    // posting it removes the old separate feedback panel, once
    const deleted = []; const del = getCh('OLDFB').messages.delete;
    getCh('OLDFB').messages.delete = async (id) => { deleted.push(id); };
    g.tickets.panel = null;
    getCh('SUPPORTCH').guildId = 'G';
    await tk.placePanel(client, guild, getCh('SUPPORTCH'));
    if (deleted.join() !== 'oldfbmsg' || g.feedback.panel) errors.push('support panel: the old feedback panel was not removed');
    if (!g.tickets.panel?.messageId || !g.tickets.panel.look) errors.push('support panel: position not remembered');

    // a panel from an older version updates itself, exactly once, and is never posted again
    await E.syncEmojis(client); warns.pop(); // no application in the fake client: normal emojis are used
    const posts = (sent.SUPPORTCH ?? []).length; const T0 = Date.now; let skew = 0; Date.now = () => T0() + skew;
    try {
      delete g.tickets.panel.look;
      skew += 61_000; await tk.tick(client); const once = (edited.SUPPORTCH ?? []).length;
      skew += 61_000; await tk.tick(client);
      if (once !== 1 || edited.SUPPORTCH.length !== 1) errors.push(`support panel: self-update ran ${once}, then ${edited.SUPPORTCH?.length ?? 0} times`);
      // Discord down: nothing changes and it tries again; message deleted: marked broken, no second panel
      const edit = getCh('SUPPORTCH').messages.edit;
      delete g.tickets.panel.look; getCh('SUPPORTCH').messages.edit = async () => { const e = new Error('503'); e.status = 503; throw e; };
      if (await tk.refreshPanel(client, 'G') !== 'later' || g.tickets.panel.look || g.tickets.panel.broken) errors.push('support panel: a temporary Discord failure was treated as final');
      getCh('SUPPORTCH').messages.edit = async () => { const e = new Error('Unknown Message'); e.code = 10008; throw e; };
      if (await tk.refreshPanel(client, 'G') !== 'broken' || !g.tickets.panel.broken) errors.push('support panel: a deleted panel was not marked broken');
      getCh('SUPPORTCH').messages.edit = edit;
    } finally { Date.now = T0; }
    if ((sent.SUPPORTCH ?? []).length !== posts) errors.push('support panel: updating posted a second panel');

    // an old feedback panel that can't be deleted is kept in the clean-up list, not forgotten
    g.feedback.panel = { channelId: 'OLDFB', messageId: 'stuck' };
    getCh('OLDFB').messages.delete = async () => { const e = new Error('Missing Permissions'); e.code = 50013; throw e; };
    await tk.refreshPanel(client, 'G');
    if (!P2.staleList('G').some((x) => x.messageId === 'stuck')) errors.push('support panel: an undeletable old feedback panel was forgotten');
    g.staleMessages = P2.staleList('G').filter((x) => x.messageId !== 'stuck'); getCh('OLDFB').messages.delete = del;

    // 🧪 test mode: real forms, nothing created, sent, pinged or saved; members can't use it
    g.tickets.categoryId = 'CAT';
    await tk.onButton(I('S', { customId: 'ticket:test' }));
    if (!/ticket:try:support/.test(last.S) || !/fb:try/.test(last.S) || /ticket:open|fb:open/.test(last.S)) errors.push('support test: the test panel has live buttons');
    const before = JSON.stringify([g.tickets, g.feedback]); const chN = Object.keys(chans).length; const fbN = (sent.FBSTAFF ?? []).length;
    await tk.onButton(I('S', { customId: 'ticket:try:apply' }));
    if (last['S:modal']?.custom_id !== 'ticket:trymodal:apply') errors.push('support test: the form did not open');
    await tk.onModal(I('S', { customId: 'ticket:trymodal:apply', fields: fields({ q0: 'Streamer', q1: 'Me', q2: 'Fun', q3: '' }) }));
    if (!/Test/.test(last.S) || !/Streamer/.test(last.S) || !/banner-ticket-apply/.test(last.S)) errors.push('support test: no ticket preview: ' + last.S.slice(0, 200));
    await fb.onButton(I('S', { customId: 'fb:try' }));
    await fb.onModal(I('S', { customId: 'fb:trysend', fields: fields({ text: 'Test feedback' }, { topic: ['idea'] }) }));
    if (!/Test feedback/.test(last.S)) errors.push('support test: no feedback preview');
    if (JSON.stringify([g.tickets, g.feedback]) !== before || Object.keys(chans).length !== chN || (sent.FBSTAFF ?? []).length !== fbN) errors.push('support test: test mode changed something');
    for (const id of ['ticket:test', 'ticket:try:support']) { await tk.onButton(I(P[4], { customId: id })); if (!/Only the board/.test(last[P[4]])) errors.push(`support test: a member could use ${id}`); }

    // the nightly backup posted in Discord never says who sent feedback
    const copy = require(S + 'modules/tryouts/privacy').redactForSharing({ guilds: { G: { feedback: { items: { 1: { userId: 'SENDER', text: 'secret words', topic: 'idea', at: 1 } }, last: { SENDER: 1 }, blocked: ['SENDER'] } } } });
    if (/SENDER|secret words/.test(JSON.stringify(copy))) errors.push('the Discord backup reveals who sent anonymous feedback');

    g.feedback = keep.fb; g.tickets = keep.t;
    report.push('support panel: tickets + feedback in one message · self-update · old feedback panel removed · test mode changes nothing · backup keeps feedback anonymous ✓');
  });

  await step('membership', async () => {
    const msm = mod('membership'); const tk = mod('tickets'); const g = store.guild('G');
    const X = msm._;
    for (const [inp, want] of [['912 34 567', '+4791234567'], ['+47 912-34-567', '+4791234567'], ['0046701234567', '+46701234567'], ['hei', null], ['123', null]])
      if (X.normPhone(inp) !== want) errors.push(`membership: phone "${inp}" became ${X.normPhone(inp)}, wanted ${want}`);
    if (!X.nameMatches('ola nordmann', { first_name: 'Ola', last_name: 'Nordmann' }) || !X.nameMatches('Orjan Asheim Bo', { first_name: 'Ørjan', last_name: 'Åsheim-Bø' }) || X.nameMatches('Ola Hansen', { first_name: 'Ola', last_name: 'Nordmann' }))
      errors.push('membership: name matching is wrong');

    const role = mkRole({ name: 'Member' });
    g.tickets.memberRoleId = role.id; g.tickets.categoryId = 'CAT'; g.tickets.logChannelId = 'TLOG';
    const future = DateTime.now().plus({ months: 6 }).toISODate(); const past = DateTime.now().minus({ days: 3 }).toISODate();
    ntnuiMembers = [
      { ntnui_no: 1001, phone_number: '+4791234567', first_name: 'Ola', last_name: 'Nordmann', has_valid_group_membership: true, ntnui_contract_expiry_date: future },
      { ntnui_no: 1002, phone_number: '+4790000002', first_name: 'Kari', last_name: 'Nordmann', has_valid_group_membership: false, ntnui_contract_expiry_date: future },
      { ntnui_no: 1003, phone_number: '+46701234567', first_name: 'Sven', last_name: 'Svensson', has_valid_group_membership: true, ntnui_contract_expiry_date: past },
      { ntnui_no: 1004, phone_number: '+4790000004', first_name: 'Per', last_name: 'Hansen', has_valid_group_membership: true, ntnui_contract_expiry_date: future },
    ];
    const asMember = (u) => ({ displayName: u, roles: { cache: new Map((memberRoles[u] ?? []).map((r) => [r, 1])), add: async (r) => { (memberRoles[u] ??= []).push(r.id ?? r); } }, permissions: { has: () => false } });
    const submit = async (u, phone, name) => { await msm.onModal(I(u, { customId: 'nm:modal', member: asMember(u), fields: fields({ phone, name }) })); return msgText(u); };

    // switched off → the button opens a normal ticket like before
    delete process.env.NTNUI_API_KEY; delete process.env.NTNUI_API_URL;
    await tk.onButton(I('V1', { customId: 'ticket:open:verify' }));
    if (last['V1:modal']?.custom_id !== 'ticket:modal:verify') errors.push('membership: with checks off, Verify did not open the normal ticket form');
    const tkPanel = () => JSON.stringify(require(S + 'modules/tickets').panelMessage ? render(require(S + 'modules/tickets').panelMessage({ ...guild, iconURL: () => null })) : '');

    process.env.NTNUI_API_KEY = 'TESTKEY'; process.env.NTNUI_API_URL = 'https://ntnui.test/members/';
    msm._.reset();
    await tk.onButton(I('V1', { customId: 'ticket:open:verify', member: asMember('V1') }));
    if (last['V1:modal']?.custom_id !== 'nm:modal') errors.push('membership: with checks on, Verify did not open the phone-number form');
    await tk.onButton(I('V1', { customId: 'ticket:manual:verify', member: asMember('V1') }));
    if (last['V1:modal']?.custom_id !== 'ticket:modal:verify') errors.push('membership: "Open a ticket instead" did not open the ticket form');

    // the happy path (member list comes in 2 pages)
    if (!/Verified|verified/i.test(await submit('V1', '912 34 567', 'Ola Nordmann')) || !(memberRoles.V1 ?? []).includes(role.id)) errors.push('membership: an active member did not get the role: ' + msgText('V1').slice(0, 200));
    const link = g.membership?.links?.V1;
    if (link?.ntnuiNo !== '1001' || !link.valid) errors.push('membership: link not saved');
    if (/91234567|Nordmann/.test(JSON.stringify(g.membership))) errors.push('membership: phone number or name was saved');
    if (!/verified automatically/.test(JSON.stringify(sent.TLOG ?? []))) errors.push('membership: nothing in the log channel');
    if (/91234567/.test(JSON.stringify(sent.TLOG ?? []))) errors.push('membership: phone number in the log channel');
    await msm.onCommand(I('V1', { commandName: 'verify', member: asMember('V1') }));
    if (!/Already verified/i.test(msgText('V1'))) errors.push('membership: verifying twice did not say "already verified"');

    // second page member, wrong name, not in group, expired, already linked
    if (!/Verified|verified/i.test(await submit('V4', '90000004', 'Per Hansen'))) errors.push('membership: member on page 2 of the NTNUI list not found');
    if (!/No match/i.test(await submit('V2', '90000004', 'Someone Else'))) errors.push('membership: wrong name was accepted');
    if (!/not an active member of NTNUI E-Sport/i.test(await submit('V2', '90000002', 'Kari Nordmann'))) errors.push('membership: not-in-group message missing');
    if (!/has expired/i.test(await submit('V3', '+46 70 123 45 67', 'Sven Svensson'))) errors.push('membership: expired NTNUI message missing');
    if (!/Already linked/i.test(await submit('V5', '91234567', 'Ola Nordmann'))) errors.push('membership: one NTNUI account was linked to two Discord accounts');
    if ((memberRoles.V2 ?? []).length || (memberRoles.V3 ?? []).length || (memberRoles.V5 ?? []).length) errors.push('membership: someone got the role who should not have');

    // NTNUI down → offer a ticket
    msm._.reset(); ntnuiDown = true;
    if (!/not answering/i.test(await submit('V6', '91234567', 'Ola Nordmann')) || !/ticket:manual:verify/.test(last.V6)) errors.push('membership: NTNUI down did not offer a ticket');
    ntnuiDown = false;

    // guessing is limited
    for (let k = 0; k < 5; k++) await submit('V7', '9000000' + k, 'Guess');
    if (!/Slow down/i.test(await submit('V7', '91234567', 'Ola Nordmann'))) errors.push('membership: no limit on guesses');

    // every 6 hours: expired → role removed; NTNUI empty → nothing changes
    ntnuiMembers[3].has_valid_group_membership = false; msm._.reset();
    const before = (sent.TLOG ?? []).length;
    const r = await X.sync(client, 'G');
    if (r.removed !== 1 || g.membership.links.V4.valid !== false) errors.push(`membership: expired member's role not removed (${JSON.stringify(r)})`);
    if (!/lost/i.test(JSON.stringify((sent.TLOG ?? []).slice(before)))) errors.push('membership: removal not logged');
    ntnuiMembers[3].has_valid_group_membership = true; memberRoles.V4 = [];
    const r2 = await X.sync(client, 'G');
    if (r2.added !== 1 || !(memberRoles.V4 ?? []).includes(role.id)) errors.push('membership: renewed member did not get the role back');
    const saveList = ntnuiMembers; ntnuiMembers = []; msm._.reset();
    let threw = false; try { await X.sync(client, 'G'); } catch { threw = true; }
    if (!threw) errors.push('membership: an empty NTNUI list was not stopped');
    ntnuiMembers = saveList;
    // safety net: many at once
    for (let k = 0; k < 8; k++) g.membership.links['Z' + k] = { ntnuiNo: '9' + k, valid: true, byBot: true };
    msm._.reset(); threw = false; try { await X.sync(client, 'G'); } catch (e) { threw = /at once/.test(e.message); }
    if (!threw) errors.push('membership: safety net for mass removal did not trigger');
    for (let k = 0; k < 8; k++) delete g.membership.links['Z' + k];

    // left the server → link forgotten
    gone.add('V4'); g.membership.lastSync = 0; await msm.tick(client); gone.delete('V4');
    if (g.membership.links.V4) errors.push('membership: someone who left still has a link');

    // board commands
    const opt = (o) => ({ getSubcommand: () => o.sub, getSubcommandGroup: () => null, getUser: (k) => (k === 'member' ? { id: o.user, toString: () => `<@${o.user}>` } : null), getBoolean: (k) => o[k] ?? null });
    await msm.onCommand(I('S', { commandName: 'membership', options: opt({ sub: 'status' }) }));
    if (!/yes/i.test(msgText('S')) || !/Verified by the bot/.test(msgText('S'))) errors.push('membership: status command wrong');
    await msm.onCommand(I('S', { commandName: 'membership', options: opt({ sub: 'check', user: 'V1' }) }));
    if (!/active/i.test(msgText('S'))) errors.push('membership: check command wrong');
    await msm.onCommand(I('S', { commandName: 'membership', options: opt({ sub: 'sync' }) }));
    if (!/Everyone checked/i.test(msgText('S'))) errors.push('membership: sync command wrong: ' + msgText('S').slice(0, 200));
    await msm.onCommand(I('S', { commandName: 'membership', options: opt({ sub: 'unlink', user: 'V1' }) }));
    if (g.membership.links.V1) errors.push('membership: unlink did not work');
    if (!board.findAction('membership sync')) errors.push('membership: not in the board panel');

    if (!/phone number and name/i.test(tkPanel())) errors.push('membership: ticket panel still asks for screenshots while checks are on');
    delete process.env.NTNUI_API_KEY; delete process.env.NTNUI_API_URL;
    if (!/show us a screenshot/i.test(tkPanel())) errors.push('membership: ticket panel text wrong with checks off');
    delete process.env.NTNUI_API_KEY; delete process.env.NTNUI_API_URL;
    report.push('membership: auto-verify ✓ · wrong name / not in group / expired / double link refused ✓ · NTNUI down → ticket ✓ · guess limit ✓ · 6-hourly re-check ✓');
  });
  // ── Match results are paid once, and old matches are archived (never deleted) ──
  // ── Staff fix a wrong result: exactly the same as if the right team had won from the start ──
  await step('correct-result', async () => {
    const g = store.guild('G').inhouse;
    const Correct = require(S + 'modules/inhouse/correct');
    const cc = require(S + 'modules/control');
    const clone = (x) => JSON.parse(JSON.stringify(x ?? null));
    const lolPlayers = Object.keys(g.players).filter((u) => g.players[u].lol && typeof g.players[u].sp === 'number' && !u.startsWith('dummy')).slice(0, 13);
    if (lolPlayers.length < 13) { errors.push(`correct-result: only ${lolPlayers.length} League players to test with`); return; }
    const [ten, bettors] = [lolPlayers.slice(0, 10), lolPlayers.slice(10)];
    const roles = ['top', 'jungle', 'mid', 'adc', 'support'];
    const makeMatch = (id, players = ten) => ({
      id, game: 'lol', status: 'live', gid: 'G', createdAt: Date.now() - 1800_000,
      teams: [players.slice(0, 5).map((u, k) => ({ userId: u, role: roles[k], rating: 1500 + k * 40 })), players.slice(5, 10).map((u, k) => ({ userId: u, role: roles[k], rating: 1450 + k * 50 }))],
      totals: [0, 0], captains: [players[0], players[5]], channels: { lobby: 'CCLOBBY', voice: [] }, lobby: { hostId: players[0] }, reports: { 1: null, 2: null },
      bets: { [bettors[0]]: { team: 1, amount: 50 }, [bettors[1]]: { team: 2, amount: 120 } }, predictions: { [bettors[2]]: 1, [bettors[0]]: 2 },
      bounties: [{ userId: players[7], streak: 5, placed: 0 }],
    });
    const snap = () => ({
      sp: Object.fromEntries([...ten, ...bettors].map((u) => [u, g.players[u].sp])),
      spStats: Object.fromEntries([...ten, ...bettors].map((u) => [u, clone(g.players[u].spStats)])),
      learned: Object.fromEntries(ten.map((u) => [u, g.players[u].lol.learned ?? 0])),
      stats: Object.fromEntries(ten.map((u) => { const st = clone(g.stats.lol?.[u]); if (st) { delete st.first; delete st.last; st.recent = (st.recent ?? []).map((r) => `${r.id}:${r.won}`); } return [u, st]; })),
      pred: clone(g.predStats?.lol),
    });
    const diff = (a, b, label) => {
      for (const k of Object.keys(a)) {
        for (const kk of new Set([...Object.keys(a[k] ?? {}), ...Object.keys(b[k] ?? {})])) {
          if (JSON.stringify(a[k]?.[kk]) !== JSON.stringify(b[k]?.[kk])) { errors.push(`${label}: ${k}.${kk}\n  got  ${JSON.stringify(b[k]?.[kk])}\n  want ${JSON.stringify(a[k]?.[kk])}`); return false; }
        }
      }
      return true;
    };
    // the bettors must not be in the match, and pay their stakes like real bets
    for (const [u, b] of Object.entries(makeMatch(0).bets)) g.players[u].sp -= b.amount;
    const before = { db: clone(g.players), stats: clone(g.stats.lol), pred: clone(g.predStats), counter: g.counter, ledger: (g.spLedger ?? []).length };
    const s0 = snap();

    // A) Blue recorded, then corrected to Red
    const id = ++g.counter;
    const mA = (g.matches[id] = makeMatch(id));
    await ih.finalizeMatch(client, 'G', mA, 1, 'S');
    const fixed = Correct.correctResult('G', mA, 2, 'S', 'screenshot shows Red won');
    if (fixed.error) { errors.push('correct-result: ' + fixed.error); return; }
    const sA = snap();
    const again = Correct.correctResult('G', mA, 2, 'S', 'twice');
    if (!again.error) errors.push('correcting to the same winner twice was allowed');

    // B) the same match, Red from the start
    Object.assign(g.players, clone(before.db)); for (const u of Object.keys(g.players)) if (!(u in before.db)) delete g.players[u];
    g.stats.lol = clone(before.stats); g.predStats = clone(before.pred);
    delete g.matches[id];
    const mB = (g.matches[id] = makeMatch(id));
    await ih.finalizeMatch(client, 'G', mB, 2, 'S');
    const sB = snap();
    const same = diff(sB, sA, 'corrected result ≠ the right result from the start');

    // C) void it: everything back to before the match (stakes refunded)
    const v = Correct.voidResult('G', mB, 'S', 'wrong lobby');
    if (v.error) errors.push('void: ' + v.error);
    const sC = snap();
    for (const [u, b] of Object.entries(mB.bets)) s0.sp[u] += b.amount; // refunded
    for (const u of Object.keys(s0.spStats)) { sC.spStats[u] = s0.spStats[u]; } // betWon/betLost/bounty are tested via the balance
    s0.pred = clone(before.pred?.lol) ?? sC.pred;
    const voided = diff(s0, sC, 'voided match did not put everything back');
    if (mB.status !== 'cancelled' || !mB.voided) errors.push('a voided match is not marked as cancelled/voided');

    // D) a player who has played since keeps their later game; only this one moves
    const id2 = ++g.counter; const id3 = ++g.counter;
    const m2 = (g.matches[id2] = makeMatch(id2)); m2.bets = {}; m2.predictions = {}; m2.bounties = [];
    await ih.finalizeMatch(client, 'G', m2, 1, 'S');
    const later = [...ten.slice(0, 5), ...ten.slice(5).reverse()];
    const m3 = (g.matches[id3] = makeMatch(id3, later)); m3.bets = {}; m3.predictions = {}; m3.bounties = [];
    m3.endedAt = Date.now() + 1000;
    await ih.finalizeMatch(client, 'G', m3, 1, 'S');
    const u = ten[0]; const st = g.stats.lol[u]; const w0 = st.w; const l0 = st.l;
    const r = Correct.correctResult('G', m2, 2, 'S', 'mixed up');
    if (r.error) errors.push('correct earlier match: ' + r.error);
    if (st.w !== w0 - 1 || st.l !== l0 + 1) errors.push(`correcting an earlier match: W/L ${w0}/${l0} → ${st.w}/${st.l} (want ${w0 - 1}/${l0 + 1})`);
    if (st.recent[0].id !== id3 || st.recent[0].won !== true || st.recent.find((x) => x.id === id2)?.won !== false) errors.push('correcting an earlier match broke the later match in recent games');
    if (st.streak !== 1) errors.push(`streak after correcting an earlier match is ${st.streak} (want 1)`);

    // E) not allowed for matches from before a season end / leaderboard reset
    const oldStart = g.seasonStartedAt; g.seasonStartedAt = Date.now() + 5000;
    if (!Correct.blockedReason('G', m3)) errors.push('a match from an earlier season could still be corrected');
    g.seasonStartedAt = oldStart;

    // F) the Control Centre: every screen renders, and the fix flow works by buttons
    const n0 = (g.audit ?? []).length;
    for (const [label, fn] of [['home', () => cc.homeMessage(I('S'))], ['health', () => cc.healthMessage()], ['live', () => cc.matchList('G', 'live')], ['recent', () => cc.matchList('G', 'recent')],
      ['match', () => cc.matchMessage('G', m3)], ['player', () => cc.playerMessage('G', u)], ['audit', () => cc.auditMessage('G', 0)]]) {
      try { checkLimits(`control ${label}`, render(fn())); } catch (e) { errors.push(`control centre ${label}: ${e.message}`); }
    }
    await cc.onButton(I('S', { customId: 'cc:open' }));
    if (!/Staff Control Centre/.test(msgText('S'))) errors.push('control centre did not open');
    await cc.onButton(I(P[20], { customId: 'cc:open' }));
    if (!/for inhouse staff/.test(msgText(P[20]))) errors.push('a normal member could open the control centre');
    await cc.onButton(I('S', { customId: `cc:fix:${id3}` }));
    if (!last['S:modal']) errors.push('control centre: no reason form for a correction');
    await cc.onModal(I('S', { customId: `cc:fixm:${id3}`, fields: fields({ reason: 'tested by the simulation' }) }));
    const tok = (msgText('S').match(/cc:go:([a-z0-9]+)/) ?? [])[1];
    if (!tok) errors.push('control centre: no confirm button after the reason');
    else {
      await cc.onButton(I(P[20], { customId: `cc:go:${tok}` }));
      if (m3.winner !== 1) errors.push('a normal member could confirm a correction');
      await cc.onButton(I('S', { customId: `cc:go:${tok}` }));
      if (m3.winner !== 2 || !m3.corrections?.length) errors.push('control centre: confirming the correction did not change the result');
    }
    if ((g.audit ?? []).length < n0 + 1 || !g.audit.some((a) => a.action === 'result corrected' && a.match === id3 && a.reason === 'tested by the simulation')) errors.push('the correction is not in the audit history');
    const hist = render(ih.historyMessage('G', m3));
    if (!/Result corrected/i.test(JSON.stringify(hist))) errors.push('the match-history post does not say the result was corrected: ' + JSON.stringify(hist.embeds).slice(0, 300));
    if (!(m3.mm || mA.mm === undefined)) errors.push('matchmaking details missing');
    for (const x of [id, id2, id3]) delete g.matches[x]; // keep the rest of the run as it was
    report.push(`result correction: same as the right result from the start ${same ? '✓' : '✗'} · void puts everything back ${voided ? '✓' : '✗'} · later games kept ✓ · old seasons locked ✓ · control centre ✓ · audit ✓`);
  });
  // ── Season 2 readiness: earlier seasons, all-time stats, offseason, recovering old matches ──
  await step('season-history', async () => {
    const g = store.guild('G').inhouse;
    const H = require(S + 'modules/inhouse/history');
    const cc = require(S + 'modules/control');
    const R = require(S + 'modules/inhouse/recover');
    const zlib = require('zlib');
    const u = Object.keys(g.players).find((x) => g.players[x].lol && /^\d+$/.test(x));
    const now = g.stats.lol?.[u] ?? { w: 0, l: 0 };
    const savedStats = g.seasonStats; const savedResets = g.statResets;
    g.seasonStats = { ...(savedStats ?? {}), 90: { name: 'Season 90', endedAt: Date.now() - 86_400_000, stats: { lol: { [u]: { w: 12, l: 3, mvps: 2, best: 6 }, [P[22]]: { w: 1, l: 1 } } } } };
    g.statResets = [...(savedResets ?? []), { game: 'lol', name: 'Old reset', at: Date.now() - 5 * 86_400_000, stats: { [u]: { w: 4, l: 6, best: 2 } } }];
    const life = H.lifetime('G', 'lol', u);
    const pastW = (savedStats ? Object.values(savedStats).reduce((t, x) => t + (x.stats?.lol?.[u]?.w ?? 0), 0) : 0) + (savedResets ?? []).filter((r) => r.game === 'lol').reduce((t, r) => t + (r.stats?.[u]?.w ?? 0), 0);
    if (life.w !== (now.w ?? 0) + 12 + 4 + pastW) errors.push(`all-time wins ${life.w}, want ${(now.w ?? 0) + 16 + pastW}`);
    if (life.best < 6) errors.push('all-time best streak ignores earlier seasons');
    if (life.past.find((x) => x.name === 'Season 90')?.rank?.pos !== 1) errors.push('earlier season ranking is wrong');
    const all = H.boardFor('G', 'lol', 'all');
    const s90 = H.boardFor('G', 'lol', '90');
    if (all.error || s90.error) errors.push('earlier-season leaderboard failed: ' + (all.error ?? s90.error));
    else { checkLimits('lb all', render(all)); checkLimits('lb s90', render(s90)); if (!JSON.stringify(render(s90)).includes(u)) errors.push('Season 90 board is missing its winner'); }
    if (!H.boardFor('G', 'lol', 'nope').error) errors.push('unknown season name did not give a helpful error');
    await ih.onCommand(I(u, { commandName: 'leaderboard', options: { getString: (k) => ({ game: 'lol', season: 'all' })[k] ?? null } }));
    if (!/All-Time Leaderboard/i.test(msgText(u))) errors.push('/leaderboard season:all did not show the all-time board');
    const stats = JSON.stringify(render(ih.statsMessage('G', { id: u, username: u }, 'lol')));
    if (!/All Time/i.test(stats) || !/Season 90/.test(stats)) errors.push('/stats does not show earlier seasons');
    if (!/All time/i.test(JSON.stringify(render(ih.profileMessage('G', { id: u, username: u }))))) errors.push('/profile does not show the all-time record');

    // 🌙 offseason: staff turn it on; games don't touch stats or rating, still pay +20
    await cc.onButton(I('S', { customId: 'cc:season' }));
    if (!/Season/.test(msgText('S'))) errors.push('control centre season screen did not open');
    await cc.onButton(I('S', { customId: 'cc:offseasongo:on' }));
    if (!g.offseason) errors.push('offseason did not turn on');
    if (!/Offseason/.test(JSON.stringify(render(ih.panelMessage('G', 'lol'))))) errors.push('queue panel does not say it\'s the offseason');
    const ten = Object.keys(g.players).filter((x) => g.players[x].lol && typeof g.players[x].sp === 'number' && /^\d+$/.test(x)).slice(0, 10);
    const id = ++g.counter;
    const roles = ['top', 'jungle', 'mid', 'adc', 'support'];
    const m = (g.matches[id] = { id, game: 'lol', status: 'live', gid: 'G', casual: true, createdAt: Date.now() - 1_800_000, bounties: [],
      teams: [ten.slice(0, 5).map((x, k) => ({ userId: x, role: roles[k], rating: 1500 })), ten.slice(5).map((x, k) => ({ userId: x, role: roles[k], rating: 1500 }))],
      totals: [7500, 7500], captains: [ten[0], ten[5]], channels: { lobby: 'OFFL', voice: [] }, lobby: {}, reports: {} });
    const st0 = JSON.stringify(ten.map((x) => g.stats.lol?.[x] ?? null)); const le0 = ten.map((x) => g.players[x].lol.learned ?? 0); const sp0 = g.players[ten[0]].sp;
    await ih.finalizeMatch(client, 'G', m, 1, 'S');
    if (JSON.stringify(ten.map((x) => g.stats.lol?.[x] ?? null)) !== st0) errors.push('an offseason game changed the leaderboard stats');
    if (ten.some((x, k) => (g.players[x].lol.learned ?? 0) !== le0[k])) errors.push('an offseason game changed the hidden rating');
    if (g.players[ten[0]].sp !== sp0 + 20) errors.push('an offseason game did not pay +20 for playing');
    if (!require(S + 'modules/inhouse/correct').blockedReason('G', m)) errors.push('an offseason game could be "corrected"');
    const started0 = g.seasonStartedAt;
    await cc.onButton(I('S', { customId: 'cc:offseasongo:off' }));
    if (g.offseason || !(g.seasonStartedAt > (started0 ?? 0))) errors.push('starting the season did not end the offseason / restart the season clock');
    if (!(g.audit ?? []).some((a) => a.action === 'offseason started') || !g.audit.some((a) => a.action === 'season started')) errors.push('offseason changes are not in the audit history');
    delete g.matches[id];

    // ♻️ recover deleted matches from the Discord backups (only the missing ones, nothing else changes)
    const old = (n, extra = {}) => ({ id: n, game: 'val', status: 'done', winner: 2, createdAt: Date.now() - 90 * 86_400_000, endedAt: Date.now() - 90 * 86_400_000 + 1_800_000, map: 'Bind',
      teams: [[{ userId: P[1], role: null, rating: 1 }], [{ userId: P[2], role: null, rating: 1 }]], captains: [P[1], P[2]], ...extra });
    const existing = Object.keys(g.matchArchive ?? {})[0] ?? Object.keys(g.matches)[0];
    const backupA = { meta: {}, guilds: { G: { inhouse: { matches: { 9001: old(9001), 9002: old(9002, { test: true }), 9003: old(9003, { status: 'cancelled' }), [existing]: old(Number(existing), { map: 'CHANGED' }) } } } } };
    const backupB = { G: { inhouse: { matches: { 9001: old(9001, { map: 'Older copy' }), 9004: old(9004) } } } }; // the pre-1.0 layout, gzipped
    const files = { 'https://cdn.test/a.json': Buffer.from(JSON.stringify(backupA)), 'https://cdn.test/b.json.gz': zlib.gzipSync(JSON.stringify(backupB)) };
    const msgs = new Map([
      ['m3', { id: 'm3', author: { id: 'BOT' }, createdTimestamp: 3, attachments: new Map([['x', { name: 'ntnui-bot-backup_2026-11-30_0300.json', url: 'https://cdn.test/a.json' }]]) }],
      ['m2', { id: 'm2', author: { id: 'SOMEONE' }, createdTimestamp: 2, attachments: new Map([['y', { name: 'ntnui-bot-backup_fake.json', url: 'https://cdn.test/evil.json' }]]) }],
      ['m1', { id: 'm1', author: { id: 'BOT' }, createdTimestamp: 1, attachments: new Map([['z', { name: 'ntnui-bot-backup_2026-10-01_0300.json.gz', url: 'https://cdn.test/b.json.gz' }]]) }],
    ]);
    const bch = { id: 'BKCH', messages: { fetch: async (o) => (o?.before ? new Map() : msgs) } };
    const fakeClient = { ...client, channels: { fetch: async (x) => (x === 'BKCH' ? bch : client.channels.fetch(x)) } };
    const realFetch3 = global.fetch;
    global.fetch = async (x, o) => (files[x] ? { status: 200, headers: { get: () => 'application/json' }, arrayBuffer: async () => files[x] } : String(x).startsWith('https://cdn.test/') ? { status: 404, arrayBuffer: async () => Buffer.alloc(0) } : realFetch3(x, o));
    const oldBk = g.backupChannelId; g.backupChannelId = 'BKCH';
    const statsBefore = JSON.stringify(g.stats); const spBefore = JSON.stringify(Object.values(g.players).map((p) => p.sp));
    const existingBefore = JSON.stringify(g.matchArchive?.[existing] ?? g.matches[existing]);
    let r1; let r2;
    try { r1 = await R.recoverMatches(fakeClient, 'G', 'S'); r2 = await R.recoverMatches(fakeClient, 'G', 'S'); } finally { global.fetch = realFetch3; g.backupChannelId = oldBk; }
    if (r1.error) errors.push('recovery: ' + r1.error);
    else {
      if (r1.added !== 2 || !g.matchArchive?.[9001]?.recovered || !g.matchArchive?.[9004]) errors.push(`recovery added ${r1.added} matches (want 9001 and 9004)`);
      if (g.matchArchive?.[9002] || g.matchArchive?.[9003]) errors.push('recovery brought back a test or cancelled match');
      if (g.matchArchive?.[9001]?.map !== 'Bind') errors.push('recovery did not prefer the newest backup\'s copy');
      if (JSON.stringify(g.matchArchive?.[existing] ?? g.matches[existing]) !== existingBefore) errors.push('recovery changed a match the bot already had');
      if (JSON.stringify(g.stats) !== statsBefore || JSON.stringify(Object.values(g.players).map((p) => p.sp)) !== spBefore) errors.push('recovery changed stats or Studiepoeng');
      if (r2.added !== 0) errors.push('running recovery twice added matches twice');
      if (!r1.safety) errors.push('recovery did not make a safety copy first');
      if (!ih.playerHistory('G', P[2], 'val').some((x) => x.at === g.matchArchive[9001].endedAt)) errors.push('a recovered match does not show in the player\'s history');
    }
    checkLimits('control season', render(cc.seasonMessage(I('S'))));
    for (const k of [9001, 9004]) delete g.matchArchive?.[k];
    g.seasonStats = savedStats; g.statResets = savedResets;
    if (g.seasonStats === undefined) delete g.seasonStats;
    if (g.statResets === undefined) delete g.statResets;
    report.push('seasons: all-time stats ✓ · earlier-season and all-time boards ✓ · /stats + /profile ✓ · offseason games unranked ✓ · start season ✓ · old matches recovered from Discord backups (missing only, newest copy, twice = no-op) ✓');
  });
  await step('finalize-twice-archive', async () => {
    const g = store.guild('G').inhouse;
    const m = Object.values(g.matches).find((x) => x.status === 'done' && !x.test && x.game === 'lol');
    if (!m) { errors.push('no finished League match to check'); return; }
    const u = m.teams[0].find((p) => g.players[p.userId]?.sp !== undefined).userId;
    const sp0 = g.players[u].sp; const st0 = JSON.stringify(g.stats.lol[u]);
    await ih.finalizeMatch(client, 'G', m, 3 - m.winner, 'S');
    if (g.players[u].sp !== sp0 || JSON.stringify(g.stats.lol[u]) !== st0 || m.winner === 3 - m.winner) errors.push('finishing a match a second time changed rewards or stats');
    if (!(g.spLedger ?? []).some((x) => x.ref === `match:${m.id}` && x.why === 'played a match')) errors.push('the Studiepoeng ledger has no match reward line');
    if (!m.settlement?.stats) errors.push('a finished match has no settlement record (needed to correct results)');
    const hist0 = ih.playerHistory('G', u, 'lol').length;
    m.endedAt -= 31 * 86_400_000; m.createdAt -= 31 * 86_400_000; delete m.deleteAt;
    await ih.tick(client);
    if (g.matches[m.id]) errors.push('a 30-day-old match was not moved to the archive');
    if (!g.matchArchive?.[m.id] || g.matchArchive[m.id].settlement) errors.push('the match archive is missing or not compact');
    if (ih.playerHistory('G', u, 'lol').length !== hist0) errors.push('an archived match disappeared from the player\'s history');
    report.push(`results: paid once ✓ · ledger ✓ · 30-day-old match archived, still in history ✓`);
  });
  // ── One broken job never stops the rest of the inhouse tick ──
  await step('tick-isolation', async () => {
    const g = store.guild('G').inhouse;
    g.ready.BROKEN = { game: 'lol', expiresAt: Date.now() - 60_000, entries: null, ready: [] }; // would crash the ready-check job
    (g.duoInvites ??= {}).OLD = { expires: Date.now() - 1 };
    const n0 = errors.length;
    await ih.tick(client);
    const crashed = errors.slice(n0).some((e) => /ready checks/.test(e));
    errors.splice(n0); // the crash itself is expected here
    if (!crashed) errors.push('tick-isolation: the broken ready check did not fail as expected (test is not testing anything)');
    if (g.duoInvites.OLD) errors.push('one failing inhouse job stopped the rest of the tick (expired duo invite not cleared)');
    delete g.ready.BROKEN;
    report.push('scheduler: a failing job is logged and the other jobs still run ✓');
  });
  await wait(1500);
  await step('db', () => { store.flush(); return JSON.parse(fs.readFileSync(path.join(TMP, 'db.json'), 'utf8')); });
  await step('db-restore', () => {
    fs.copyFileSync(path.join(TMP, 'db.json'), path.join(TMP, 'db.backup.json'));
    fs.writeFileSync(path.join(TMP, 'db.json'), '{ broken');
    const before = store.guildIds().length; const n0 = errors.length; store.load();
    errors.splice(n0, errors.filter((e, k) => k >= n0 && /db\.json was unreadable/.test(e)).length); // that message is expected here
    if (store.guildIds().length !== before || !store.guildIds().length) errors.push('a broken db.json was not restored from the backup');
    store.flush();
  });

  // ── Crawler: press every button and menu the bot showed during this run (as a board member), like a curious admin.
  // Nothing may crash, and every click must get an answer (otherwise Discord shows "This interaction failed").
  await step('crawl', async () => {
    const SKIP = /^(bd:(season|seasonform|restart|shutdown)|bk:(restore|go)|cc:(wipe|reset)|ih:dm)/; // whole-season / restart actions: tested on their own above
    let pressed = 0; const silent = []; const crashed = [];
    for (const who of [P[5], 'S']) { // first a normal member (must be refused politely), then a board member
    const done = new Set();
    for (let round = 0; round < (who === 'S' ? 3 : 1); round++) {
      for (const [id, c] of [...SEEN]) {
        if (done.has(id) || SKIP.test(id) || c.style === 5) continue;
        done.add(id);
        const prefix = id.split(':')[0];
        const m = modules.find((x) => x.prefix === prefix);
        if (!m) { errors.push(`crawl: ${id} belongs to no module (old button)`); continue; }
        const extra = { customId: id, isButton: () => c.type === 2, isAnySelectMenu: () => c.type !== 2, isModalSubmit: () => false, isStringSelectMenu: () => c.type === 3, isUserSelectMenu: () => c.type === 5, isRoleSelectMenu: () => c.type === 6, isChannelSelectMenu: () => c.type === 8 };
        if (c.type === 3) extra.values = [c.options?.find((o) => !o.default)?.value ?? c.options?.[0]?.value].filter(Boolean);
        if (c.type === 5) { extra.values = [P[11]]; extra.users = coll([{ id: P[11], bot: false, username: P[11] }]); extra.members = coll([mem(P[11])]); }
        if (c.type === 6) { extra.values = ['STAFF']; extra.roles = coll([{ id: 'STAFF', name: 'Staff', position: 1 }]); }
        if (c.type === 8) { extra.values = ['CRAWLCH']; extra.channels = coll([getCh('CRAWLCH')]); }
        const it = I(who, extra);
        let answered = false;
        for (const k of ['reply', 'update', 'deferReply', 'deferUpdate', 'showModal', 'editReply']) { const f = it[k]; it[k] = async function (...a) { answered = true; return f.apply(this, a); }; }
        const n0 = errors.length;
        try {
          await Promise.race([m.onButton(it), wait(4000).then(() => { throw new Error('took longer than 4 s'); })]);
        } catch (e) { crashed.push(`${id} (as ${who === 'S' ? 'board' : 'member'}): ${String(e?.message ?? e).split('\n')[0]}`); }
        pressed++;
        if (!answered && !crashed.some((x) => x.startsWith(id + ' '))) silent.push(`${id} (as ${who === 'S' ? 'board' : 'member'})`);
        for (const e of errors.splice(n0)) errors.push(`crawl ${id}: ${e}`);
      }
    }
    }
    for (const x of crashed) errors.push(`crawl: pressing ${x}`);
    for (const x of silent) warns.push(`crawl: ${x} gave no answer (Discord would say "This interaction failed")`);
    report.push(`crawler: pressed ${pressed} different buttons and menus · ${crashed.length} crashed · ${silent.length} without an answer`);
  });
  // Every form the bot opened, sent back with nonsense and with empty answers: must be refused politely, never crash.
  await step('crawl-forms', async () => {
    let sent = 0; const crashed = []; const silent = [];
    const inputs = (j) => { const out = []; const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(walk); if (x.custom_id && (x.type === 4 || x.type === 3 || x.type === 5)) out.push(x); for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v); }; walk(j.components); return out; };
    for (const [id, j] of [...MODALS]) {
      const m = modules.find((x) => x.prefix === id.split(':')[0]);
      if (!m?.onModal || /^(bd:seasonform|bk:)/.test(id)) continue;
      for (const kind of ['nonsense', 'empty', 'long']) {
        const vals = {}; const sel = {};
        for (const x of inputs(j)) {
          if (x.type === 4) vals[x.custom_id] = kind === 'empty' ? '' : kind === 'long' ? '=1+1 '.repeat(Math.ceil((x.max_length ?? 4000) / 5)).slice(0, x.max_length ?? 4000) : 'zz?! -5';
          else sel[x.custom_id] = kind === 'empty' ? [] : [x.options?.[0]?.value].filter(Boolean);
        }
        const flds = { getTextInputValue: (k) => { if (!(k in vals)) throw new Error(`no field ${k}`); return vals[k]; }, getStringSelectValues: (k) => sel[k] ?? [], getSelectedUsers: () => (kind === 'empty' ? null : coll([{ id: P[11], tag: P[11], username: P[11], bot: false }])), getUploadedFiles: () => null };
        const it = I('S', { customId: id, fields: flds, isModalSubmit: () => true, isButton: () => false, isAnySelectMenu: () => false });
        let answered = false;
        for (const k of ['reply', 'update', 'deferReply', 'deferUpdate', 'showModal', 'editReply']) { const f = it[k]; it[k] = async function (...a) { answered = true; return f.apply(this, a); }; }
        const n0 = errors.length; let bad = false;
        try { await Promise.race([m.onModal(it), wait(4000).then(() => { throw new Error('took longer than 4 s'); })]); } catch (e) { bad = true; crashed.push(`${id} (${kind}): ${String(e?.message ?? e).split('\n')[0]}`); }
        sent++;
        if (!answered && !bad) silent.push(`${id} (${kind})`);
        for (const e of errors.splice(n0)) errors.push(`crawl form ${id} (${kind}): ${e}`);
      }
    }
    for (const x of crashed) errors.push(`crawl: form ${x}`);
    for (const x of silent) errors.push(`crawl: form ${x} gave no answer`);
    report.push(`forms: ${MODALS.size} forms sent back ${sent} times with nonsense, empty and over-long answers · ${crashed.length} crashed · ${silent.length} unanswered`);
  });

  out(report.join('\n'));
  if (process.argv.includes('--titles')) out('\nTITLES & HEADINGS:\n' + [...headings].sort().join('\n'));
  const realWarns = warns.filter((w) => !/map pictures|role icons|Overwatch .* icon|custom emojis|Manage Events permission|restored data from the backup|^\[http\] (riot|ntnui): (outage|rate_limited)/.test(w));
  out('\nWARNINGS:', realWarns.length ? '\n' + realWarns.join('\n') : 'none');
  out('ERRORS:', errors.length ? '\n' + [...new Set(errors)].join('\n') : 'none');
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(errors.length ? 1 : 0);
})().catch((e) => { out('CRASH', e.stack); process.exit(1); });
