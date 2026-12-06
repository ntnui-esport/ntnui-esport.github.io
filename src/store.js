// ─── The bot's database: one JSON file (data/db.json) ───────────────────────
// Everything the bot remembers lives here. This file makes sure that data is never lost:
//
//  • Safe writes: a save goes to a temporary file first, is flushed to disk (fsync), and only
//    then replaces db.json in one step. A crash or power cut mid-save leaves the old file intact.
//  • Saves are bundled (many changes in the same moment = one write) and written in the
//    background, so clicks stay fast. On shutdown the last changes are written straight away.
//  • Automatic backups in data/backups/ (compressed): one per hour (the last 48 are kept) and
//    one per day (the last 30 are kept), plus a copy before every migration or restore.
//    db.backup.json next to db.json is a quick copy that is at most ~10 minutes old.
//  • Integrity check when loading: if db.json is broken, the newest good backup is used and the
//    broken file is kept (renamed) so nothing is thrown away.
//  • Schema versions: db.meta.schemaVersion says which layout the file has. Upgrades
//    (migrations) run once at start-up, after a backup.
//  • Restore: staff pick a backup in Discord (Backups → Restore); it's put back the next time
//    the bot starts, after a safety copy of the current data. See docs/BACKUPS.md.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// BOT_DATA_DIR lets the tests use their own throwaway folder, never the real data
const DATA_DIR = process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');
const BAK = path.join(DATA_DIR, 'db.backup.json'); // last good copy, refreshed every 10 minutes
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const RESTORE_MARKER = path.join(DATA_DIR, 'RESTORE_ON_START');

const SCHEMA_VERSION = 2;
const KEEP = { hourly: 48, daily: 30, safety: 20 };

let db = { guilds: {} };
const info = { loadedFrom: null, lastSaveAt: null, lastSaveError: null, lastSaveMs: null, lastBackupAt: null, problems: [], restored: null, migrated: [] };

function defaults() {
  return {
    twitch: { channelId: null, roleId: null, streamers: {}, live: {} },
    tickets: { categoryId: null, staffRoleId: null, adminRoleId: null, memberRoleId: null, logChannelId: null, counter: 0, open: {} },
    rolePanels: {},
    events: {},
    volleyball: {},
    aktiv: { settings: {}, shifts: {} },
    inhouse: { staffRoleId: null, games: {}, players: {}, stats: {}, queues: {}, ready: {}, matches: {}, counter: 0 },
  };
}

// ── Integrity check ─────────────────────────────────────────
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/**
 * Look the data over. Returns { fatal, problems }: fatal = the file can't be used at all
 * (then a backup is loaded instead); problems = small things worth a warning.
 */
function check(data) {
  const problems = [];
  if (!isObj(data) || !isObj(data.guilds)) return { fatal: 'no "guilds" section', problems };
  for (const [gid, g] of Object.entries(data.guilds)) {
    if (!isObj(g)) { problems.push(`server ${gid}: not an object`); continue; }
    const ih = g.inhouse;
    if (ih === undefined) continue;
    if (!isObj(ih)) { problems.push(`server ${gid}: inhouse section broken`); continue; }
    for (const k of ['players', 'stats', 'matches', 'queues', 'ready']) if (ih[k] !== undefined && !isObj(ih[k])) problems.push(`server ${gid}: inhouse.${k} is not an object`);
    for (const [uid, p] of Object.entries(ih.players ?? {})) {
      if (p?.sp !== undefined && (typeof p.sp !== 'number' || !Number.isFinite(p.sp) || p.sp < 0)) problems.push(`server ${gid}: player ${uid} has an invalid Studiepoeng balance (${p.sp})`);
    }
    for (const [game, q] of Object.entries(ih.queues ?? {})) {
      if (!Array.isArray(q)) { problems.push(`server ${gid}: ${game} queue is not a list`); continue; }
      const ids = q.map((e) => e?.userId);
      if (new Set(ids).size !== ids.length) problems.push(`server ${gid}: someone is in the ${game} queue twice`);
    }
    if (typeof ih.counter === 'number') {
      const top = Math.max(0, ...Object.keys(ih.matches ?? {}).map(Number).filter(Number.isFinite));
      if (top > ih.counter) problems.push(`server ${gid}: match counter (${ih.counter}) is behind match #${top}`);
    }
  }
  return { fatal: null, problems };
}

/** Repair the small problems check() finds, without losing anything. */
function repair(data) {
  for (const g of Object.values(data.guilds)) {
    const ih = g?.inhouse;
    if (!isObj(ih)) continue;
    for (const [uid, p] of Object.entries(ih.players ?? {})) {
      if (p?.sp !== undefined && (typeof p.sp !== 'number' || !Number.isFinite(p.sp) || p.sp < 0)) {
        const fixed = Math.max(0, Math.round(Number(p.sp) || 0));
        console.warn(`[store] player ${uid}: Studiepoeng ${p.sp} → ${fixed}`);
        p.sp = fixed;
      }
    }
    for (const [game, q] of Object.entries(ih.queues ?? {})) {
      if (!Array.isArray(q)) { ih.queues[game] = []; continue; }
      const seen = new Set();
      ih.queues[game] = q.filter((e) => e?.userId && !seen.has(e.userId) && seen.add(e.userId));
    }
    if (typeof ih.counter === 'number') {
      const top = Math.max(0, ...Object.keys(ih.matches ?? {}).map(Number).filter(Number.isFinite));
      if (top > ih.counter) ih.counter = top; // never hand out a match number twice
    }
  }
}

// ── Migrations (schema versions) ────────────────────────────
// Each step upgrades the file by one version. Never remove or change an old step.
const MIGRATIONS = [
  // v1 → v2: add the meta section (schema version, when it was created). No data changes.
  { to: 2, run: (data) => { data.meta = { ...(data.meta ?? {}), createdAt: data.meta?.createdAt ?? Date.now() }; } },
];
function migrate(data) {
  const from = data.meta?.schemaVersion ?? 1;
  if (from > SCHEMA_VERSION) {
    console.warn(`[store] db.json is from a NEWER bot version (schema ${from}, this bot knows ${SCHEMA_VERSION}). Loading it as-is — update the bot.`);
    return [];
  }
  const done = [];
  for (const step of MIGRATIONS) {
    if (step.to <= (data.meta?.schemaVersion ?? 1)) continue;
    if (!done.length && Object.keys(data.guilds).length) snapshotSync(data, 'safety', `pre-migration-v${from}`); // nothing to back up on a fresh install
    step.run(data);
    data.meta = { ...(data.meta ?? {}), schemaVersion: step.to };
    done.push(step.to);
  }
  data.meta = { ...(data.meta ?? {}), schemaVersion: Math.max(data.meta?.schemaVersion ?? 1, SCHEMA_VERSION) };
  if (done.length) console.log(`[store] upgraded the data to schema v${SCHEMA_VERSION} (backup taken first)`);
  return done;
}

// ── Reading files ───────────────────────────────────────────
function readAny(file) {
  const raw = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  return JSON.parse(text);
}
/** Parse + check a file. Returns the data or null. */
function tryRead(file) {
  try {
    const data = readAny(file);
    return check(data).fatal ? null : data;
  } catch { return null; }
}

// ── Backups ─────────────────────────────────────────────────
const stamp = (t = new Date()) => t.toISOString().replace(/[:T]/g, '-').replace(/\..+$/, ''); // 2026-12-06-19-01-36 (UTC)
function listBackups() {
  const out = [];
  for (const kind of ['hourly', 'daily', 'safety']) {
    const dir = path.join(BACKUP_DIR, kind);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/\.json(\.gz)?$/.test(name)) continue;
      const st = fs.statSync(path.join(dir, name));
      out.push({ kind, name, id: `${kind}/${name}`, file: path.join(dir, name), size: st.size, at: st.mtimeMs });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
function prune(kind) {
  const dir = path.join(BACKUP_DIR, kind);
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter((n) => /\.json(\.gz)?$/.test(n)).sort(); // names sort by time
  for (const n of files.slice(0, Math.max(0, files.length - KEEP[kind]))) fs.rmSync(path.join(dir, n), { force: true });
}
function writeAtomicSync(file, buf) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${++seq}`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
/** A compressed copy of the data right now (kind: hourly / daily / safety). Returns the backup's id. */
function snapshotSync(data, kind, label) {
  try {
    const name = `db-${stamp()}${label ? `-${label.replace(/[^\w-]/g, '')}` : ''}.json.gz`;
    writeAtomicSync(path.join(BACKUP_DIR, kind, name), zlib.gzipSync(JSON.stringify(data)));
    prune(kind);
    info.lastBackupAt = Date.now();
    return `${kind}/${name}`;
  } catch (err) {
    console.error('[store] could not write a backup', err.message);
    return null;
  }
}
/** Staff "make a backup now": also returns its id. */
function snapshot(label = 'manual') { flush(); return snapshotSync(db, 'safety', label); }

let lastHourly = 0;
let lastDaily = null;
function hourKey(t = new Date()) { return t.toISOString().slice(0, 13); }
function rotatingBackups(text) {
  const now = new Date();
  const hour = hourKey(now);
  const day = hour.slice(0, 10);
  const jobs = [];
  if (lastHourly !== hour) { lastHourly = hour; jobs.push('hourly'); }
  if (lastDaily !== day) {
    lastDaily = day;
    const dir = path.join(BACKUP_DIR, 'daily');
    if (!fs.existsSync(dir) || !fs.readdirSync(dir).some((n) => n.startsWith(`db-${day}`))) jobs.push('daily');
  }
  if (!jobs.length) return;
  zlib.gzip(text, (err, gz) => { // compressing happens off the main thread
    if (err) return console.error('[store] backup compression failed', err.message);
    for (const kind of jobs) {
      try {
        writeAtomicSync(path.join(BACKUP_DIR, kind, `db-${stamp(now)}.json.gz`), gz);
        prune(kind);
        info.lastBackupAt = Date.now();
      } catch (e) { console.error(`[store] ${kind} backup failed`, e.message); }
    }
  });
}

// ── Restore (on the next start) ─────────────────────────────
/** Ask for a backup to be put back the next time the bot starts. */
function requestRestore(id) {
  const b = listBackups().find((x) => x.id === id);
  if (!b) return { error: 'That backup doesn\'t exist anymore.' };
  if (!tryRead(b.file)) return { error: 'That backup is damaged or unreadable — pick another one.' };
  fs.writeFileSync(RESTORE_MARKER, JSON.stringify({ id, at: Date.now() }));
  return { ok: true, backup: b };
}
function cancelRestore() { fs.rmSync(RESTORE_MARKER, { force: true }); }
function pendingRestore() {
  try { return JSON.parse(fs.readFileSync(RESTORE_MARKER, 'utf8')); } catch { return null; }
}
function restoreIfAsked() {
  const want = pendingRestore();
  if (!want) return false;
  fs.rmSync(RESTORE_MARKER, { force: true });
  const b = listBackups().find((x) => x.id === want.id);
  const data = b && tryRead(b.file);
  if (!data) { console.error(`[store] the restore of ${want.id} was cancelled: the backup is missing or damaged. Nothing was changed.`); return false; }
  if (fs.existsSync(FILE)) {
    const current = tryRead(FILE);
    if (current) snapshotSync(current, 'safety', 'before-restore');
    else fs.copyFileSync(FILE, `${FILE}.before-restore-${Date.now()}`);
  }
  db = data;
  writeAtomicSync(FILE, Buffer.from(JSON.stringify(db)));
  info.restored = { id: want.id, at: Date.now() };
  console.warn(`[store] ♻️ restored the backup ${want.id} (the data from just before is in backups/safety, "before-restore").`);
  return true;
}

// ── Load ────────────────────────────────────────────────────
function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  restoreIfAsked();
  let data = null;
  if (fs.existsSync(FILE)) {
    try {
      data = readAny(FILE);
      const c = check(data);
      if (c.fatal) throw new Error(c.fatal);
      info.loadedFrom = 'db.json';
    } catch (err) {
      const broken = `${FILE}.corrupt-${Date.now()}`;
      fs.renameSync(FILE, broken);
      console.error(`[store] db.json was unreadable — moved it to ${broken}.`, err);
      data = null;
    }
  }
  if (!data) data = fallback(fs.existsSync(FILE) || fs.existsSync(BAK) || listBackups().length);
  if (!data) data = { guilds: {} };
  const { problems } = check(data);
  if (problems.length) {
    console.warn(`[store] integrity check found ${problems.length} small problem(s) — fixing them:\n  ${problems.slice(0, 10).join('\n  ')}`);
    repair(data);
  }
  info.problems = problems;
  info.migrated = migrate(data);
  db = data;
  if (info.migrated.length) flush();
}
/** db.json is missing or broken: newest usable copy (quick backup, then the backup folders). */
function fallback(hadData) {
  const candidates = [{ file: BAK, id: 'db.backup.json' }, ...listBackups().map((b) => ({ file: b.file, id: b.id }))];
  for (const c of candidates) {
    if (!fs.existsSync(c.file)) continue;
    const data = tryRead(c.file);
    if (data) {
      console.warn(`[store] restored data from the backup ${c.id}.`);
      info.loadedFrom = c.id;
      return data;
    }
  }
  if (hadData) console.error('[store] no usable backup either — starting fresh.');
  return null;
}

// ── Save ────────────────────────────────────────────────────
// Saves are bundled: many changes in the same moment become one write (keeps clicks fast).
let pending = null;
let lastQuickBackup = 0;
let seq = 0; // every write gets a number, so an older background write never replaces a newer one
let committed = 0;
let writing = null;
let again = false;
function save() {
  if (pending) return;
  pending = setTimeout(() => { pending = null; writeInBackground(); }, 400);
  pending.unref?.();
}
function stampMeta() {
  db.meta = { ...(db.meta ?? {}), schemaVersion: Math.max(db.meta?.schemaVersion ?? 1, SCHEMA_VERSION), savedAt: Date.now() };
}
function quickBackup() {
  if (Date.now() - lastQuickBackup > 10 * 60_000 && fs.existsSync(FILE)) {
    try { fs.copyFileSync(FILE, BAK); lastQuickBackup = Date.now(); } catch (err) { console.error('[store] quick backup failed', err.message); }
  }
}
function writeInBackground() {
  if (writing) { again = true; return; } // one write at a time; the newest data goes in the next one
  const t0 = Date.now();
  stampMeta();
  const text = JSON.stringify(db);
  const my = ++seq;
  const tmp = `${FILE}.tmp-${process.pid}-${my}`;
  writing = (async () => {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    const fh = await fs.promises.open(tmp, 'w');
    try { await fh.writeFile(text); await fh.sync(); } finally { await fh.close(); }
    if (my < committed) { await fs.promises.rm(tmp, { force: true }); return; } // a newer save already landed
    quickBackup();
    fs.renameSync(tmp, FILE); // sync on purpose: the "newer save?" check and the swap happen in one go
    committed = my;
    info.lastSaveAt = Date.now(); info.lastSaveMs = Date.now() - t0; info.lastSaveError = null;
    rotatingBackups(text);
  })().catch((err) => {
    info.lastSaveError = { at: Date.now(), message: err.message };
    console.error('[store] could not save', err);
    fs.promises.rm(tmp, { force: true }).catch(() => {});
    save(); // try again shortly
  }).finally(() => {
    writing = null;
    if (again) { again = false; writeInBackground(); }
  });
}
/** Write to disk right now, synchronously (shutdown, backups, tests). */
function flush() {
  if (pending) { clearTimeout(pending); pending = null; }
  try {
    stampMeta();
    const text = JSON.stringify(db);
    const my = ++seq;
    quickBackup();
    writeAtomicSync(FILE, Buffer.from(text));
    committed = my;
    info.lastSaveAt = Date.now(); info.lastSaveError = null;
  } catch (err) {
    info.lastSaveError = { at: Date.now(), message: err.message };
    console.error('[store] could not save', err);
  }
}
process.once('exit', flush); // last changes are written even when the bot is stopped

/** Get (and lazily create) the saved data for one server. */
function guild(id) {
  const d = defaults();
  const g = (db.guilds[id] ??= d);
  for (const [key, value] of Object.entries(d)) {
    g[key] ??= value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k2, v2] of Object.entries(value)) g[key][k2] ??= v2;
    }
  }
  return g;
}

function guildIds() {
  return Object.keys(db.guilds);
}

/** For staff diagnostics: how the database and its backups are doing. */
function status() {
  const size = fs.existsSync(FILE) ? fs.statSync(FILE).size : 0;
  const backups = listBackups();
  return {
    schemaVersion: db.meta?.schemaVersion ?? 1, size, ...info,
    backups: { count: backups.length, newest: backups[0] ?? null, bytes: backups.reduce((n, b) => n + b.size, 0) },
    pendingRestore: pendingRestore(),
  };
}

module.exports = {
  FILE, DATA_DIR, BACKUP_DIR, SCHEMA_VERSION,
  load, save, flush, guild, guildIds,
  check, status, listBackups, snapshot, requestRestore, cancelRestore, pendingRestore,
  _readAny: readAny, _migrations: MIGRATIONS,
};
