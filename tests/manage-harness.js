// Shared by tests/manage-sim.js (API tests) and tests/manage-browser.js (the dashboard in a real browser).
// Starts the bot's recruitment + manager API on a local HTTP server with a FAKE Discord (no network, temporary data
// folder) and can fill a round with fictional applicants, sessions, trial games, notes and draft teams.
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const S = path.join(ROOT, 'src') + '/';

function setupEnv() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-manage-'));
  process.env.BOT_DATA_DIR = TMP;
  delete process.env.RIOT_API_KEY;
  Object.assign(process.env, {
    CLIENT_ID: '111111111111111111', DISCORD_CLIENT_SECRET: 'test-secret-not-real', RECRUIT_SESSION_SECRET: 'manage-sim',
    RECRUIT_SITE_URL: 'https://ntnuiesport.com/tryouts/', GUILD_ID: 'G',
  });
  global.fetch = async () => ({ status: 404, ok: false, json: async () => null, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) });
  return TMP;
}

/** Fake Discord: one guild, members with roles, channels that record messages, voice channels with members. */
function fakeDiscord() {
  const { MessagePayload } = require(path.join(ROOT, 'node_modules/discord.js'));
  const renderMsg = (p) => { try { const mp = new MessagePayload({ client: { options: { jsonTransformer: (x) => x } } }, p); mp.resolveBody(); return mp.body; } catch { return p; } };
  let n = 0;
  const D = { chans: {}, roles: {}, memberRoles: {}, members: new Set(), dms: {}, voiceOf: {}, ready: true, fetches: 0, failFetch: false, moves: [] };
  const mkCh = (id, o = {}) => {
    const ch = {
      id, name: o.name ?? id, type: o.type ?? 0, parentId: o.parent ?? null, parent: null, sent: [], members: new Map(), toString: () => `<#${id}>`,
      send: async (p) => { ch.sent.push(renderMsg(p)); return { id: `m${++n}`, pin: async () => {}, edit: async () => ({}), delete: async () => {} }; },
      messages: { edit: async () => ({}), delete: async () => {}, fetch: async () => ({ id: 'm', edit: async () => ({}), delete: async () => {} }) },
      permissionOverwrites: { edit: async () => {}, set: async () => {}, delete: async () => {}, cache: new Map() },
      edit: async () => ch, setName: async () => ch, setParent: async () => ch, delete: async () => { delete D.chans[id]; },
      permissionsFor: () => ({ has: () => true }),
    };
    D.chans[id] = ch;
    return ch;
  };
  for (const id of ['PANEL', 'STAFF', 'ANNOUNCE', 'CAT']) mkCh(id, { type: id === 'CAT' ? 4 : 0 });
  const memberObj = (u) => {
    const roles = new Map((D.memberRoles[u] ?? []).map((r) => [r, { id: r }]));
    return {
      id: u, user: { id: u, username: `user${u.slice(-4)}`, globalName: D.names?.[u] ?? null, bot: false }, displayName: D.names?.[u] ?? `Name ${u.slice(-4)}`,
      roles: { cache: roles, add: async (r) => { (D.memberRoles[u] ??= []).push(r?.id ?? r); }, remove: async () => {} },
      permissions: { has: () => false },
      voice: {
        get channelId() { return D.voiceOf[u] ?? null; },
        setChannel: async (to) => { const from = D.voiceOf[u]; if (from) D.chans[from]?.members.delete(u); D.voiceOf[u] = to; D.chans[to]?.members.set(u, memberObj(u)); D.moves.push([u, to]); },
      },
      send: async () => ({}),
    };
  };
  const unknownMember = () => { const e = new Error('Unknown Member'); e.code = 10007; return e; };
  const guild = {
    id: 'G', name: 'NTNUI E-Sport', ownerId: 'OWNER',
    roles: {
      everyone: { id: 'G' },
      cache: { get: (id) => D.roles[id] ?? null, find: () => null, values: () => Object.values(D.roles)[Symbol.iterator](), filter: () => [] },
      create: async (o) => { const id = `R${++n}`; D.roles[id] = { id, name: o.name, members: new Map(), managed: false, edit: async () => D.roles[id], delete: async () => {} }; return D.roles[id]; },
      fetch: async (id) => (id ? D.roles[id] ?? null : new Map(Object.entries(D.roles))), delete: async () => {},
    },
    channels: {
      cache: { get: (id) => D.chans[id] ?? null, values: () => Object.values(D.chans)[Symbol.iterator](), filter: (fn) => Object.values(D.chans).filter(fn), find: (fn) => Object.values(D.chans).find(fn) },
      create: async (o) => mkCh(`C${++n}`, { name: o.name, type: o.type, parent: o.parent?.id ?? o.parent }),
      fetch: async (id) => (id ? D.chans[id] ?? null : new Map(Object.entries(D.chans))),
    },
    members: {
      cache: { get: (u) => (D.members.has(u) ? memberObj(u) : null) },
      fetch: async (q) => {
        D.fetches++;
        if (D.failFetch) throw new Error('Discord is having trouble (simulated)');
        const u = typeof q === 'string' ? q : q?.user;
        if (!D.members.has(u)) throw unknownMember();
        return memberObj(u);
      },
      me: { permissions: { has: () => true } },
    },
    scheduledEvents: { create: async () => ({ id: `E${++n}` }), edit: async () => ({}), delete: async () => {}, fetch: async () => null },
  };
  D.users = {};
  D.client = {
    isReady: () => D.ready, user: { id: 'BOT' },
    channels: { fetch: async (id) => { if (!D.chans[id]) { const e = new Error('Unknown Channel'); e.code = 10003; throw e; } return D.chans[id]; }, cache: { get: (id) => D.chans[id] ?? null } },
    guilds: { cache: new Map([['G', guild]]), fetch: async () => guild },
    users: { fetch: async (id) => (D.users[id] ??= { id, username: id, send: async (p) => { (D.dms[id] ??= []).push(renderMsg(p)); return { id: `dm${++n}`, edit: async () => ({}) }; } }) },
  };
  D.guild = guild;
  D.mkCh = mkCh;
  D.join = (u, chId) => { const from = D.voiceOf[u]; if (from) D.chans[from]?.members.delete(u); D.voiceOf[u] = chId; D.chans[chId]?.members.set(u, memberObj(u)); };
  return D;
}

/** Start the API on 127.0.0.1 (random port). → { base, server, close() } */
async function startServer(client, { assets = true } = {}) {
  const Api = require(S + 'modules/tryouts/web/api');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (assets && url.pathname === '/logo.png') {
      const f = path.join(ROOT, 'assets', 'ntnui-logo.png');
      if (fs.existsSync(f)) { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(fs.readFileSync(f)); return; }
    }
    Api.handle(req, res, url, { client, ip: () => req.headers['x-test-ip'] || '10.0.0.1' }).then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.RECRUIT_PUBLIC_URL = base;
  return { base, server, close: () => new Promise((r) => server.close(r)) };
}

const IDS = { ADMIN: '50000000000000001', LOL: '50000000000000002', LOL2: '50000000000000003', VAL: '50000000000000004', APPLICANT: '50000000000000005', OUTSIDER: '50000000000000006' };

/** Roles: admin, all-games manager, LoL manager, Valorant manager, a plain member. */
function setupPeople(D) {
  const St = require(S + 'modules/tryouts/state');
  Object.assign(St.settings('G'), { adminRoleId: 'RADMIN', managerRoleId: 'RMGR', gameRoles: { lol: 'RLOL', val: 'RVAL' }, staffChannelId: 'STAFF', announceChannelId: 'ANNOUNCE', teamVoiceCategoryId: 'CAT' });
  D.names = { [IDS.ADMIN]: 'Kari (board)', [IDS.LOL]: 'Ola', [IDS.LOL2]: 'Siri', [IDS.VAL]: 'Per', [IDS.APPLICANT]: 'Applicant Anna' };
  D.memberRoles[IDS.ADMIN] = ['RADMIN'];
  D.memberRoles[IDS.LOL] = ['RLOL'];
  D.memberRoles[IDS.LOL2] = ['RLOL'];
  D.memberRoles[IDS.VAL] = ['RVAL'];
  D.memberRoles[IDS.APPLICANT] = [];
  for (const u of [IDS.ADMIN, IDS.LOL, IDS.LOL2, IDS.VAL, IDS.APPLICANT]) D.members.add(u);
  for (const [id, name, list] of [['RADMIN', 'Recruitment Admin', [IDS.ADMIN]], ['RLOL', 'LoL Tryout Manager', [IDS.LOL, IDS.LOL2]], ['RVAL', 'Valorant Tryout Manager', [IDS.VAL]], ['RMGR', 'Tryout Manager', []]]) {
    D.roles[id] = { id, name, managed: false, members: new Map(list.map((u) => [u, { displayName: D.names[u], user: { username: D.names[u], bot: false } }])) };
  }
}

/** A fictional round: 150 applicants, a live session with check-ins and trial games, a planned session, notes, draft teams. */
function seedDemo(D, { applicants = 150, game = 'lol', name = 'Spring 2027', live = true } = {}) {
  const store = require(S + 'store');
  const St = require(S + 'modules/tryouts/state');
  const Test = require(S + 'modules/tryouts/testmode');
  const Sessions = require(S + 'modules/tryouts/sessions');
  const Lobby = require(S + 'modules/tryouts/lobby');
  const Teams = require(S + 'modules/tryouts/teams');
  const { GAMES } = require(S + 'modules/tryouts/games');
  const c = St.newCampaign('G', { name, game, by: IDS.ADMIN, tracks: ['competitive', 'community'], requirements: 'NTNUI membership and the NTNUI E-Sport kontingent.' });
  c.status = 'closed';
  c.opensAt = Date.now() - 20 * 86_400_000; c.deadline = Date.now() - 2 * 86_400_000; c.announceAt = Date.now() + 10 * 86_400_000; c.tryoutAt = Date.now() - 3_600_000;
  Test.addFakes(c, applicants);
  const uids = Object.keys(c.apps);
  // a few updated after review, a few withdrawn, some recommendations and shortlist marks
  uids.slice(0, 5).forEach((u) => { const a = c.apps[u]; a.status = 'reviewed'; a.changed = { at: Date.now() - 3_600_000, fields: ['rank', 'availability'] }; });
  uids.slice(140, 143).forEach((u) => { c.apps[u].status = 'withdrawn'; c.apps[u].withdrawnAt = Date.now() - 86_400_000; });
  uids.slice(10, 40).forEach((u, k) => { const a = c.apps[u]; if (a.status === 'submitted') a.status = 'reviewed'; if (k % 3 === 0) a.rec = ['competitive', 'community', 'further', 'ready'][k % 4]; if (k % 5 === 0) a.shortlist = { by: IDS.LOL, at: Date.now() }; });
  const now = Date.now();
  const s1 = Sessions.newSession(c, { start: now - 50 * 60_000, end: now + 2 * 3_600_000, plan: [now - 40 * 60_000, now + 10 * 60_000, now + 60 * 60_000], notes: 'Join the waiting room 10 minutes early with the game updated. Bring a headset.', by: IDS.LOL });
  const s2 = Sessions.newSession(c, { start: now + 3 * 86_400_000, end: now + 3 * 86_400_000 + 3 * 3_600_000, plan: [], notes: null, by: IDS.LOL2 });
  s1.managers = [IDS.LOL, IDS.LOL2];
  const invitedTo1 = uids.filter((u) => c.apps[u].status === 'reviewed' && c.apps[u].track !== 'community').slice(0, 46);
  invitedTo1.forEach((u, k) => {
    const st = k < 36 ? 'confirmed' : k < 41 ? 'pending' : 'reschedule';
    s1.invites[u] = { status: st, sentAt: now - 4 * 86_400_000, respondedAt: st === 'pending' ? null : now - 3 * 86_400_000, dm: k % 13 === 7 ? 'failed' : 'sent', note: st === 'reschedule' ? 'I have an exam that day' : null };
    c.apps[u].sessionAvail = [s1.id];
  });
  const invitedTo2 = uids.filter((u) => c.apps[u].status === 'reviewed' && !s1.invites[u] && c.apps[u].track !== 'community').slice(0, 14);
  invitedTo2.forEach((u, k) => { s2.invites[u] = { status: k < 8 ? 'confirmed' : 'pending', sentAt: now - 86_400_000, dm: 'sent' }; c.apps[u].sessionAvail = [s2.id]; });
  const g = GAMES[game];
  const slots = g.slots.map((x) => x.id);
  if (live) {
    s1.status = 'live'; s1.startedAt = now - 50 * 60_000;
    const text = D.mkCh('SESSTEXT', { name: 'tryout-lol-01' }); const wait = D.mkCh('SESSWAIT', { name: 'Tryout waiting room', type: 2 });
    s1.channels = { textId: text.id, waitingId: wait.id };
    const confirmed = invitedTo1.slice(0, 36);
    confirmed.slice(0, 30).forEach((u, k) => { s1.checkedIn[u] = now - (45 - k) * 60_000; });
    // trial games: 1 completed, 2 running, 3 a draft
    const pick = (from, k) => from.slice(k * 10, k * 10 + 10);
    const mkGame = (players, status) => {
      const gm = Lobby.newGame(c, s1, IDS.LOL);
      gm.teams = [{}, {}];
      players.forEach((u, k) => { gm.teams[k < slots.length ? 0 : 1][slots[k % slots.length]] = u; });
      gm.status = status;
      if (status !== 'draft') { gm.publishedAt = now - 30 * 60_000; gm.voice = [D.mkCh(`V${gm.no}A`, { type: 2 }).id, D.mkCh(`V${gm.no}B`, { type: 2 }).id]; gm.messageId = 'm0'; }
      if (status === 'done') gm.doneAt = now - 12 * 60_000;
      return gm;
    };
    const ci = Object.keys(s1.checkedIn);
    mkGame(pick(ci, 0), 'done');
    const running = mkGame(pick(ci, 1), 'published');
    mkGame([...pick(ci, 0).slice(0, 4), ...pick(ci, 2).slice(0, 5)], 'draft');
    // who is in voice right now: the running game's players in their team channels, others in the waiting room
    for (const side of [0, 1]) for (const u of Object.values(running.teams[side])) D.join(u, running.voice[side]);
    for (const u of [...pick(ci, 0), ...pick(ci, 2)]) D.join(u, wait.id);
    D.join(confirmed[31], wait.id); D.join(confirmed[33], wait.id); // waiting, not checked in yet
  }
  // observations and evaluations
  const authors = [IDS.LOL, IDS.LOL2, IDS.ADMIN];
  const texts = ['Calm shot-caller, great comms in teamfights.', 'Mechanically sharp, a bit quiet early on.', 'Good map awareness; tilted after a bad trade but recovered.', 'Strong laning, roams well.', 'Very positive attitude, lifts the team.'];
  Object.keys(s1.checkedIn).slice(0, 18).forEach((u, k) => {
    const a = c.apps[u];
    a.notes = [{ id: `n${k}`, by: authors[k % 3], at: now - (40 - k) * 60_000, text: texts[k % texts.length], where: 'Session #01 · Game 01', ref: { sid: s1.id, gno: 1 }, tags: k % 2 ? ['Communication'] : ['Mechanics', 'Game sense'] }];
    if (k % 4 === 0) a.notes.push({ id: `e${k}`, kind: 'eval', by: authors[(k + 1) % 3], at: now - 20 * 60_000, fields: { mech: 'Clean mechanics', know: 'Knows matchups', comm: 'Clear calls', team: 'Plays for the team', adapt: 'Adapts quickly' }, labels: { mech: 'Mechanical skill', know: 'Game knowledge', comm: 'Communication', team: 'Teamwork', adapt: 'Adaptability & attitude' }, text: 'Evaluation', where: 'Session #01 · Game 01' });
  });
  // draft teams
  const ta = Teams.newTeam(c, { name: 'NTNUI Violet', track: 'competitive', by: IDS.ADMIN });
  const tb = Teams.newTeam(c, { name: 'NTNUI Orchid', track: 'competitive', by: IDS.ADMIN });
  const tc = Teams.newTeam(c, { name: 'NTNUI Lilac', track: 'community', by: IDS.LOL });
  const ci2 = Object.keys(s1.checkedIn);
  ci2.slice(0, 5).forEach((u) => Teams.assign(c, u, ta.id));
  ci2.slice(5, 9).forEach((u) => Teams.assign(c, u, tb.id));
  uids.filter((u) => c.apps[u].track !== 'competitive' && c.apps[u].status === 'reviewed').slice(0, 4).forEach((u) => Teams.assign(c, u, tc.id));
  if (ta.members[0]) ta.members[0].captain = true;
  c.handover = [{ at: now - 2 * 3_600_000, by: IDS.LOL2, text: 'Mid laners are thin this round: look at the Community applicants who play mid as a second role.' }];
  for (const [by, text] of [[IDS.LOL, 'created Session #01'], [IDS.LOL2, 'started Session #01'], [IDS.LOL, 'published Session #01 Game 02'], [IDS.ADMIN, 'created the draft team NTNUI Violet']]) St.history(c, by, text);
  store.save();
  return c;
}

module.exports = { setupEnv, fakeDiscord, startServer, setupPeople, seedDemo, IDS, ROOT, S };
