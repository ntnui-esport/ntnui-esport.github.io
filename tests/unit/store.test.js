// Database safety: safe writes, backups, corruption recovery, migrations and restore.
// Run: npm run test:unit   (uses a throwaway folder — never the real data/)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const SRC = path.join(__dirname, '..', '..', 'src');
/** A fresh copy of store.js working in its own empty folder. */
function freshStore(prepare) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-store-'));
  if (prepare) prepare(dir);
  process.env.BOT_DATA_DIR = dir;
  delete require.cache[require.resolve(path.join(SRC, 'store'))];
  const store = require(path.join(SRC, 'store'));
  return { store, dir, read: () => JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8')) };
}
const quiet = (fn) => { const w = console.warn; const e = console.error; const l = console.log; console.warn = () => {}; console.error = () => {}; console.log = () => {}; try { return fn(); } finally { console.warn = w; console.error = e; console.log = l; } };
const sample = (extra = {}) => ({ guilds: { G: { inhouse: { players: { u1: { sp: 500, lol: { tier: 'GOLD' } } }, stats: {}, queues: { lol: [] }, ready: {}, matches: {}, counter: 3, ...extra } } } });

test('saves safely and stamps the schema version', () => {
  const { store, dir, read } = freshStore();
  quiet(() => store.load());
  store.guild('G').inhouse.players.u1 = { sp: 123 };
  store.flush();
  const data = read();
  assert.equal(data.guilds.G.inhouse.players.u1.sp, 123);
  assert.equal(data.meta.schemaVersion, store.SCHEMA_VERSION);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), [], 'no temporary files left behind');
});

test('a v1 file (no meta) is upgraded once, with a backup taken first, and nothing else changes', () => {
  const { store, read } = freshStore((dir) => fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(sample())));
  quiet(() => store.load());
  const data = read();
  assert.equal(data.meta.schemaVersion, 2);
  assert.equal(data.guilds.G.inhouse.players.u1.sp, 500);
  const safety = store.listBackups().filter((b) => b.kind === 'safety' && b.name.includes('pre-migration'));
  assert.equal(safety.length, 1);
  assert.equal(store._readAny(safety[0].file).meta, undefined, 'the backup is the untouched old file');
});

test('a broken db.json is kept aside and the quick backup is loaded', () => {
  const { store, dir } = freshStore((d) => {
    fs.writeFileSync(path.join(d, 'db.json'), '{ broken');
    fs.writeFileSync(path.join(d, 'db.backup.json'), JSON.stringify(sample()));
  });
  quiet(() => store.load());
  assert.equal(store.guild('G').inhouse.players.u1.sp, 500);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('db.json.corrupt-')), 'the broken file is kept, not deleted');
});

test('with no quick backup either, the newest good backup from data/backups is used', () => {
  const { store } = freshStore((d) => {
    fs.writeFileSync(path.join(d, 'db.json'), '');
    const h = path.join(d, 'backups', 'hourly');
    fs.mkdirSync(h, { recursive: true });
    fs.writeFileSync(path.join(h, 'db-2026-12-01-10-00-00.json.gz'), zlib.gzipSync(JSON.stringify(sample({ counter: 7 }))));
    fs.writeFileSync(path.join(h, 'db-2026-12-02-10-00-00.json.gz'), Buffer.from('not gzip')); // damaged → skipped
    fs.utimesSync(path.join(h, 'db-2026-12-02-10-00-00.json.gz'), new Date(), new Date(Date.now() + 1000));
  });
  quiet(() => store.load());
  assert.equal(store.guild('G').inhouse.counter, 7);
});

test('the integrity check repairs small problems without losing data', () => {
  const bad = sample({ counter: 1, matches: { 5: { id: 5 } }, queues: { lol: [{ userId: 'a' }, { userId: 'a' }, { userId: 'b' }] } });
  bad.guilds.G.inhouse.players.u2 = { sp: -40 };
  bad.guilds.G.inhouse.players.u3 = { sp: 'NaN' };
  const { store } = freshStore((d) => fs.writeFileSync(path.join(d, 'db.json'), JSON.stringify(bad)));
  quiet(() => store.load());
  const ih = store.guild('G').inhouse;
  assert.equal(ih.counter, 5, 'match numbers are never handed out twice');
  assert.deepEqual(ih.queues.lol.map((e) => e.userId), ['a', 'b']);
  assert.equal(ih.players.u2.sp, 0);
  assert.equal(ih.players.u3.sp, 0);
  assert.equal(ih.players.u1.sp, 500);
  assert.ok(store.status().problems.length >= 3);
});

test('background saves write hourly and daily backups, and old ones are pruned', async () => {
  const { store, dir } = freshStore();
  quiet(() => store.load());
  const hourly = path.join(dir, 'backups', 'hourly');
  fs.mkdirSync(hourly, { recursive: true });
  for (let k = 0; k < 60; k++) fs.writeFileSync(path.join(hourly, `db-2020-01-01-${String(k).padStart(2, '0')}-00-00.json.gz`), zlib.gzipSync('{"guilds":{}}'));
  store.guild('G').inhouse.counter = 9;
  store.save();
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'db.json'), 'utf8')).guilds.G.inhouse.counter, 9);
  assert.ok(fs.readdirSync(path.join(dir, 'backups', 'daily')).length >= 1, 'daily backup written');
  const left = fs.readdirSync(hourly);
  assert.equal(left.length, 48, 'only the newest 48 hourly backups are kept');
  assert.ok(left.some((n) => !n.startsWith('db-2020')), 'the new hourly backup is among them');
});

test('an older background save never overwrites a newer immediate save', async () => {
  const { store, read } = freshStore();
  quiet(() => store.load());
  store.guild('G').inhouse.counter = 1;
  store.save();
  await new Promise((r) => setTimeout(r, 420)); // the background write has started
  store.guild('G').inhouse.counter = 2;
  store.flush(); // e.g. shutdown
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(read().guilds.G.inhouse.counter, 2);
});

test('restore: a chosen backup is put back on the next start, with a safety copy of the current data', () => {
  const { store, dir } = freshStore((d) => fs.writeFileSync(path.join(d, 'db.json'), JSON.stringify(sample({ counter: 3 }))));
  quiet(() => store.load());
  const id = store.snapshot('test');
  store.guild('G').inhouse.counter = 99;
  store.flush();
  assert.ok(store.requestRestore(id).ok);
  assert.ok(store.status().pendingRestore);
  // "restart"
  process.env.BOT_DATA_DIR = dir;
  delete require.cache[require.resolve(path.join(SRC, 'store'))];
  const again = require(path.join(SRC, 'store'));
  quiet(() => again.load());
  assert.equal(again.guild('G').inhouse.counter, 3);
  assert.equal(again.pendingRestore(), null);
  const before = again.listBackups().find((b) => b.name.includes('before-restore'));
  assert.ok(before, 'safety copy made');
  assert.equal(again._readAny(before.file).guilds.G.inhouse.counter, 99, 'the replaced data can be restored again (undo)');
});

test('restore refuses damaged backups and can be cancelled', () => {
  const { store, dir } = freshStore();
  quiet(() => store.load());
  const s = path.join(dir, 'backups', 'safety');
  fs.mkdirSync(s, { recursive: true });
  fs.writeFileSync(path.join(s, 'db-bad.json'), '{"nope":1}');
  assert.ok(store.requestRestore('safety/db-bad.json').error);
  assert.ok(store.requestRestore('safety/missing.json').error);
  const id = store.snapshot('x');
  store.requestRestore(id);
  store.cancelRestore();
  assert.equal(store.pendingRestore(), null);
});

test('a Discord backup (.json or .json.gz) dropped in backups/safety can be restored', () => {
  const { store, dir } = freshStore();
  quiet(() => store.load());
  const s = path.join(dir, 'backups', 'safety');
  fs.mkdirSync(s, { recursive: true });
  fs.writeFileSync(path.join(s, 'ntnui-bot-backup_2026-12-01_0400.json.gz'), zlib.gzipSync(JSON.stringify(sample({ counter: 42 }))));
  assert.ok(store.requestRestore('safety/ntnui-bot-backup_2026-12-01_0400.json.gz').ok);
  process.env.BOT_DATA_DIR = dir;
  delete require.cache[require.resolve(path.join(SRC, 'store'))];
  const again = require(path.join(SRC, 'store'));
  quiet(() => again.load());
  assert.equal(again.guild('G').inhouse.counter, 42);
});

// ── 1.8.0 ────────────────────────────────────────────────────
test('1.8.0: broken db.json and no usable backup → recovery mode, never an empty database written over it', () => {
  const { store, dir } = freshStore((d) => { fs.writeFileSync(path.join(d, 'db.json'), '{"guilds": {"G": {"inhouse": {'); });
  quiet(() => store.load());
  assert.ok(store.status().recovery, 'recovery mode not entered');
  assert.ok(store.readOnly());
  store.guild('G').inhouse.players.x = { sp: 1 };
  store.save(); store.flush();
  assert.ok(!fs.existsSync(path.join(dir, 'db.json')), 'an (empty) db.json was written in recovery mode');
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('db.json.corrupt-')), 'the broken file was not kept');
  assert.equal(store.snapshot('x'), null, 'a backup of empty data was taken');
});

test('1.8.0: a brand-new install (no files at all) still starts normally', () => {
  const { store, dir } = freshStore();
  quiet(() => store.load());
  assert.equal(store.status().recovery, null);
  store.guild('G'); store.flush();
  assert.ok(fs.existsSync(path.join(dir, 'db.json')));
});

test('1.8.0: recruitment and check-in integrity: counters move forward, records are never deleted', () => {
  const data = { guilds: { G: {
    recruitment: { counter: 1, campaigns: { c1: { id: 'c1', apps: {}, sessions: { s4: {} }, teams: { t2: { id: 't2', name: 'A', members: [{ uid: 'u1' }] }, t5: { id: 't5', name: 'B', members: [{ uid: 'u1' }] } }, counters: { team: 1, session: 0 } }, c3: { id: 'c3', apps: {}, teams: {}, sessions: {} } } },
    checkin: { counter: 0, runs: { k2: { id: 'k2', status: 'open', deadline: 1, teams: {} }, k3: { id: 'k3', status: 'open', deadline: 1, teams: {} } } },
  } } };
  const { store, read } = freshStore((d) => fs.writeFileSync(path.join(d, 'db.json'), JSON.stringify(data)));
  quiet(() => store.load());
  const p = store.status().problems.join(' | ');
  for (const want of ['round counter is behind', 'team counter is behind', 'session counter is behind', 'a player is on two teams', 'check-in counter is behind', '2 real check-ins are open']) assert.ok(p.includes(want), `not reported: ${want}`);
  store.flush();
  const g = read().guilds.G;
  assert.equal(g.recruitment.counter, 3);
  assert.equal(g.recruitment.campaigns.c1.counters.team, 5);
  assert.equal(g.recruitment.campaigns.c1.counters.session, 4);
  assert.equal(g.checkin.counter, 3);
  assert.equal(g.recruitment.campaigns.c1.teams.t5.members.length, 1, 'a record was changed by the repair');
  assert.equal(Object.keys(g.checkin.runs).length, 2);
});

test('1.8.0: backups are read back after writing; a damaged newest backup shows up as not ok', () => {
  const { store } = freshStore();
  quiet(() => store.load());
  store.guild('G').inhouse.players.u1 = { sp: 7 };
  const id = store.snapshot('check');
  assert.ok(id);
  assert.equal(store.status().backupCheck.ok, true);
  const b = store.listBackups().find((x) => x.id === id);
  fs.writeFileSync(b.file, 'not gzip');
  assert.equal(store.verifyBackups().safety.ok, false);
});

test('1.8.0: a failing data upgrade leaves db.json untouched and enters recovery mode', () => {
  const { store, dir } = freshStore((d) => fs.writeFileSync(path.join(d, 'db.json'), JSON.stringify(sample())));
  const before = fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
  store._migrations.push({ to: 99, run: () => { throw new Error('boom'); } });
  try {
    quiet(() => store.load());
    assert.ok(store.status().recovery && /upgrade/.test(store.status().recovery.reason));
    store.flush();
    assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), before, 'db.json changed after a failed upgrade');
  } finally { store._migrations.pop(); }
});
