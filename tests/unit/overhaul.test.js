// 2.0 polish: regression tests for the shared helpers and the new recruitment tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const os = require('os');
const fs = require('fs');

process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-overhaul-unit-'));
const SRC = path.join(__dirname, '..', '..', 'src');
const csv = require(path.join(SRC, 'util', 'csv'));
const { withLock, busy } = require(path.join(SRC, 'util', 'lock'));
const Dc = require(path.join(SRC, 'util', 'dc'));
const Panels = require(path.join(SRC, 'modules', 'panels'));
const S = require(path.join(SRC, 'modules', 'tryouts', 'state'));
const Manage = require(path.join(SRC, 'modules', 'tryouts', 'manage'));
const Export = require(path.join(SRC, 'modules', 'tryouts', 'export'));
const brand = require(path.join(SRC, 'util', 'brand'));

test('CSV cells: formula injection blocked, quotes and commas escaped, BOM + CRLF', () => {
  assert.equal(csv.cell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csv.cell('+47 123'), "'+47 123");
  assert.equal(csv.cell('-1'), "'-1");
  assert.equal(csv.cell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csv.cell('\tcmd'), "'\tcmd");
  assert.equal(csv.cell(-1), '-1', 'real numbers stay numbers');
  assert.equal(csv.cell('Ås, Øya'), '"Ås, Øya"');
  assert.equal(csv.cell(null), '');
  const out = csv.toCsv([['a', 'b'], ['1', '2']]);
  assert.ok(out.startsWith('\uFEFF'));
  assert.ok(out.includes('a,b\r\n1,2\r\n'));
  assert.equal(csv.fileName('LoL Spring 2027 / Applicants!'), 'lol-spring-2027-applicants');
});

test('locks run one job at a time per key, and a failing job never blocks the next', async () => {
  const order = [];
  const slow = (n, ms) => withLock('k', async () => { order.push(`start${n}`); await new Promise((r) => setTimeout(r, ms)); order.push(`end${n}`); return n; });
  const [a, b] = await Promise.all([slow(1, 30), slow(2, 1)]);
  assert.deepEqual(order, ['start1', 'end1', 'start2', 'end2']);
  assert.equal(a + b, 3);
  await assert.rejects(withLock('k', async () => { throw new Error('boom'); }));
  assert.equal(await withLock('k', async () => 'ok'), 'ok');
  await new Promise((r) => setImmediate(r));
  assert.equal(busy('k'), false);
});

test('Discord errors are classified (deleted vs no permission vs temporary)', () => {
  assert.equal(Dc.kind({ code: 10008 }), 'gone');
  assert.equal(Dc.kind({ code: 10003 }), 'gone');
  assert.equal(Dc.kind({ code: 50013 }), 'denied');
  assert.equal(Dc.kind({ code: 50001 }), 'denied');
  assert.equal(Dc.kind({ status: 503 }), 'temporary');
  assert.equal(Dc.kind({ status: 429 }), 'temporary');
  assert.equal(Dc.kind({ code: 'ECONNRESET' }), 'temporary');
  assert.equal(Dc.isExpired({ code: 10062 }), true);
});

// A tiny fake channel for placeMessage
function fakeChannel(id, { editError = null, sendError = null } = {}) {
  const ch = { id, guildId: 'G', sent: [], edited: [], deleted: [] };
  ch.send = async (p) => { if (sendError) throw sendError; const m = { id: `m${ch.sent.length + 1}`, pin: async () => {} }; ch.sent.push(p); return m; };
  ch.messages = {
    edit: async (mid, p) => { if (editError) throw editError; ch.edited.push(mid); return { id: mid }; },
    delete: async (mid) => { ch.deleted.push(mid); },
  };
  return ch;
}

test('placeMessage: two quick clicks post ONE panel (the second refreshes it)', async () => {
  const ch = fakeChannel('C1');
  let stored = null;
  const click = async () => { const res = await Panels.placeMessage(null, () => stored, ch, { content: 'x' }, { lockKey: 'panel:G:test' }); if (!res.failed) stored = { channelId: ch.id, messageId: res.message.id }; return res; };
  const [r1, r2] = await Promise.all([click(), click()]);
  assert.equal(ch.sent.length, 1, 'only one message was posted');
  assert.deepEqual([r1.how, r2.how].sort(), ['posted', 'refreshed']);
});

test('placeMessage: a temporary Discord failure changes nothing (no duplicate panel)', async () => {
  const ch = fakeChannel('C2', { editError: { status: 503 } });
  const res = await Panels.placeMessage(null, { channelId: 'C2', messageId: 'old' }, ch, { content: 'x' });
  assert.equal(res.failed, true);
  assert.equal(res.reason, 'temporary');
  assert.equal(ch.sent.length, 0);
  assert.match(Panels.placeText(res, '#panels'), /no second panel/);
});

test('placeMessage: missing permission is reported, deleted message is reposted', async () => {
  const denied = fakeChannel('C3', { editError: { code: 50013 } });
  const r1 = await Panels.placeMessage(null, { channelId: 'C3', messageId: 'old' }, denied, { content: 'x' });
  assert.equal(r1.reason, 'denied');
  assert.equal(denied.sent.length, 0);
  assert.match(Panels.placeText(r1, '#x'), /not allowed/);
  const gone = fakeChannel('C4', { editError: { code: 10008 } });
  const r2 = await Panels.placeMessage(null, { channelId: 'C4', messageId: 'old' }, gone, { content: 'x' });
  assert.equal(r2.how, 'reposted');
  assert.equal(gone.sent.length, 1);
});

function round() {
  const c = S.newCampaign('G', { name: 'Unit Round', game: 'lol', test: true });
  const app = (uid, extra = {}) => ({ uid, name: `Player ${uid}`, username: `user_${uid}`, status: 'submitted', track: 'competitive', primary: 'mid', secondary: 'top',
    account: { riotId: `P${uid}#EUW`, link: `https://op.gg/lol/summoners/euw/P${uid}-EUW` }, days: ['sat'], at: Date.now(), ...extra });
  for (let k = 0; k < 40; k++) c.apps[`u${k}`] = app(`u${k}`);
  c.apps.evil = app('evil', { name: '=cmd|"/c calc"!A1', notes: [{ at: Date.now(), text: 'private note' }] });
  c.apps.u1.status = 'reviewed';
  return c;
}

test('filters: every option is offered (no silent cut at 25), grouped by type', () => {
  const c = round();
  for (let k = 0; k < 20; k++) c.sessions[`s${k}`] = { id: `s${k}`, no: k + 1, start: Date.now() + k * 3_600_000, status: 'planned', invites: {} };
  const all = Manage.filterOptions(c);
  assert.ok(all.length > 25, `expected more than 25 options, got ${all.length}`);
  for (const g of Object.keys(Manage.FILTER_GROUPS)) assert.ok(Array.isArray(Manage.filterOptions(c, g)), `group ${g} has its own option list`);
});

test('search finds applicants by name, Discord username and game account', () => {
  const c = round();
  assert.equal(Manage.matchesSearch(c, c.apps.u7, 'player u7'), true);
  assert.equal(Manage.matchesSearch(c, c.apps.u7, 'user_u7'), true);
  assert.equal(Manage.matchesSearch(c, c.apps.u7, 'pu7#euw'), true);
  assert.equal(Manage.matchesSearch(c, c.apps.u7, 'nobody'), false);
});

test('bulk "mark reviewed" only touches applicants still awaiting review', () => {
  const c = round();
  const plan = Manage.bulkPlan(c, 'review', Object.values(c.apps));
  assert.equal(plan.go.length, 40);
  assert.equal(plan.skip, 1);
});

test('export: formula-safe, and internal observations only when asked for', () => {
  const c = round();
  const normal = Export.rows(c, Object.values(c.apps));
  assert.ok(!normal[0].some((h) => /internal/i.test(h)), 'normal export has no internal columns');
  const text = csv.toCsv(normal);
  assert.ok(text.includes(`"'=cmd|""/c calc""!A1"`), 'the dangerous name is neutralised');
  const internal = Export.rows(c, Object.values(c.apps), { internal: true });
  assert.ok(internal[0].some((h) => /Observations \(internal\)/.test(h)));
  assert.ok(!text.includes('private note'), 'observations never leak into the normal export');
  assert.ok(csv.toCsv(internal).includes('private note'));
});

test('optional banners fall back gracefully when the file is missing', () => {
  for (const k of brand.BANNER_KINDS) assert.ok(brand.bannerFor(k) === null || typeof brand.bannerFor(k) === 'string' || typeof brand.bannerFor(k) === 'object', k);
  assert.ok(Array.isArray(brand.BANNER_KINDS) && brand.BANNER_KINDS.includes('board'));
});

test('a message with two buttons sharing an id is repaired instead of refused by Discord', () => {
  const seen = [];
  const keep = brand.onDuplicate; brand.onDuplicate = (id) => seen.push(id);
  const comps = [{ type: 1, components: [{ type: 2, custom_id: 'a' }, { type: 2, custom_id: 'b' }] }, { type: 1, components: [{ type: 2, custom_id: 'a' }] }, { type: 1, components: [{ type: 2, custom_id: 'c' }] }];
  brand.dedupeIds(comps);
  brand.onDuplicate = keep;
  assert.deepEqual(seen, ['a']);
  assert.equal(comps.length, 2, 'the emptied row is removed');
  assert.deepEqual(comps.flatMap((r) => r.components.map((c) => c.custom_id)), ['a', 'b', 'c']);
});

test('2.1: a duplicate section accessory is dropped (never renamed to an id nobody handles) and recorded for Bot Health', () => {
  const keep = brand.onDuplicate; brand.onDuplicate = () => {};
  const comps = [{ type: 17, components: [
    { type: 9, components: [{ type: 10, content: 'one' }], accessory: { type: 2, custom_id: 'x:open' } },
    { type: 9, components: [{ type: 10, content: 'two' }], accessory: { type: 2, custom_id: 'x:open' } },
  ] }];
  brand.dedupeIds(comps);
  brand.onDuplicate = keep;
  const ids = JSON.stringify(comps).match(/"custom_id":"[^"]+"/g);
  assert.deepEqual(ids, ['"custom_id":"x:open"']);
  assert.ok(JSON.stringify(comps).includes('"two"'), 'the text of the second section is kept');
  assert.ok(!JSON.stringify(comps).includes(':dup'));
  assert.ok(brand.duplicates().some((d) => d.id === 'x:open'));
});

test('Board Inbox never repeats a navigation button as a shortcut', () => {
  const store = require(path.join(SRC, 'store'));
  const Inbox = require(path.join(SRC, 'modules', 'inbox'));
  const g = store.guild('GI');
  g.board = { panelChannelId: 'C', panelMessageId: 'M', panelBroken: { at: Date.now(), reason: 'message deleted' } };
  g.tickets = { open: { T1: { userId: 'u', channelId: 'T1', openedAt: Date.now() - 5 * 86_400_000, claimedBy: 'x' } } };
  const msg = Inbox.inboxMessage({ guilds: { cache: new Map() }, channels: { cache: new Map() } }, 'GI');
  const ids = msg.components.flatMap((r) => r.toJSON().components.map((c) => c.custom_id).filter(Boolean));
  assert.equal(new Set(ids).size, ids.length, `duplicate ids: ${ids.join(', ')}`);
});
