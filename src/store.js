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
const info = { loadedFrom: null, lastSaveAt: null, lastSaveError: null, lastSaveMs: null, lastBackupAt: null, problems: [], restored: null, migrated: [], recovery: null, backupCheck: null, failingSince: null };
// Recovery state: the data couldn't be loaded and there is no usable backup. The bot then must NOT carry on with an
// empty database (that would quietly replace everyone's data). Nothing is written to disk while this is set; the bot
// starts in maintenance mode and tells staff what to do (docs/BACKUPS.md → "Recovery mode").
const readOnly = () => Boolean(info.recovery);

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
  for (const [gid, g] of Object.entries(data.guilds)) if (isObj(g)) problems.push(...checkRecruitment(gid, g), ...checkCheckin(gid, g));
  return { fatal: null, problems };
}

/** Highest number in ids like "c12" / "t3" / "k7". */
const topId = (obj, prefix) => Math.max(0, ...Object.keys(obj ?? {}).filter((k) => k.startsWith(prefix)).map((k) => Number(k.slice(prefix.length))).filter(Number.isFinite));
const PUB_STATES = new Set(['preflight', 'preparing', 'ready', 'revealing', 'done', 'failed']);
/** Team Recruitment: counters, ids, players on two teams, broken records. Only reports; repair() fixes counters only. */
function checkRecruitment(gid, g) {
  const out = [];
  const r = g.recruitment;
  if (r === undefined) return out;
  if (!isObj(r)) return [`server ${gid}: recruitment section broken`];
  if (r.campaigns !== undefined && !isObj(r.campaigns)) return [`server ${gid}: recruitment rounds are not an object`];
  if (typeof r.counter === 'number' && topId(r.campaigns, 'c') > r.counter) out.push(`server ${gid}: recruitment round counter is behind (duplicate ids possible)`);
  for (const [cid, c] of Object.entries(r.campaigns ?? {})) {
    if (!isObj(c)) { out.push(`server ${gid}: recruitment round ${cid} is broken`); continue; }
    if (c.id !== cid) out.push(`server ${gid}: recruitment round ${cid} has the id "${c.id}"`);
    for (const k of ['apps', 'teams', 'sessions']) if (c[k] !== undefined && !isObj(c[k])) out.push(`server ${gid}: round ${cid}: ${k} is broken`);
    if ((c.counters?.team ?? 0) < topId(c.teams, 't')) out.push(`server ${gid}: round ${cid}: team counter is behind (duplicate ids possible)`);
    if ((c.counters?.session ?? 0) < topId(c.sessions, 's')) out.push(`server ${gid}: round ${cid}: session counter is behind (duplicate ids possible)`);
    const seen = new Map();
    for (const t of Object.values(c.teams ?? {})) {
      if (!Array.isArray(t?.members)) { out.push(`server ${gid}: round ${cid}: team ${t?.id} has no member list`); continue; }
      for (const m of t.members) {
        if (seen.has(m?.uid)) out.push(`server ${gid}: round ${cid}: a player is on two teams (${seen.get(m.uid)} and ${t.name})`);
        seen.set(m?.uid, t.name);
      }
    }
    if (c.publication && !PUB_STATES.has(c.publication.status)) out.push(`server ${gid}: round ${cid}: unknown publication state "${c.publication.status}"`);
  }
  return out;
}
/** Team Check-In: counters, one open real check-in, broken records. */
function checkCheckin(gid, g) {
  const out = [];
  const k = g.checkin;
  if (k === undefined) return out;
  if (!isObj(k) || (k.runs !== undefined && !isObj(k.runs))) return [`server ${gid}: check-in section broken`];
  if (typeof k.counter === 'number' && topId(k.runs, 'k') > k.counter) out.push(`server ${gid}: check-in counter is behind (duplicate ids possible)`);
  const open = Object.values(k.runs ?? {}).filter((x) => isObj(x) && !x.test && x.status === 'open');
  if (open.length > 1) out.push(`server ${gid}: ${open.length} real check-ins are open at once`);
  for (const [rid, x] of Object.entries(k.runs ?? {})) {
    if (!isObj(x) || !isObj(x.teams ?? {})) { out.push(`server ${gid}: check-in ${rid} is broken`); continue; }
    for (const t of Object.values(x.teams)) if (!isObj(t?.players)) out.push(`server ${gid}: check-in ${rid}: team ${t?.name ?? '?'} has no player list`);
    if (typeof x.deadline !== 'number') out.push(`server ${gid}: check-in ${rid} has no deadline`);
  }
  return out;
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
  // Recruitment + Check-In: only counters move forward (so no id is ever handed out twice). Records are never
  // deleted or rewritten automatically: anything else check() finds is reported for a person to look at.
  for (const g of Object.values(data.guilds)) {
    const r = g?.recruitment;
    if (isObj(r) && isObj(r.campaigns)) {
      if (typeof r.counter === 'number') r.counter = Math.max(r.counter, topId(r.campaigns, 'c'));
      for (const c of Object.values(r.campaigns)) {
        if (!isObj(c)) continue;
        c.counters = { session: 0, team: 0, ...(isObj(c.counters) ? c.counters : {}) };
        c.counters.team = Math.max(c.counters.team, topId(c.teams, 't'));
        c.counters.session = Math.max(c.counters.session, topId(c.sessions, 's'));
      }
    }
    const k = g?.checkin;
    if (isObj(k) && isObj(k.runs) && typeof k.counter === 'number') k.counter = Math.max(k.counter, topId(k.runs, 'k'));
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
    if (!done.length && Object.keys(data.guilds).length) {
      const id = snapshotSync(data, 'safety', `pre-migration-v${from}`); // nothing to back up on a fresh install
      if (!id) throw new Error('could not take the backup before upgrading the data, so the upgrade was not started');
    }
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
    if (!verifyBackup(path.join(BACKUP_DIR, kind, name))) return null;
    prune(kind);
    info.lastBackupAt = Date.now();
    return `${kind}/${name}`;
  } catch (err) {
    console.error('[store] could not write a backup', err.message);
    return null;
  }
}
/** Read a backup back and check it. A backup that can't be read is worse than none: it is flagged right away. */
function verifyBackup(file) {
  const ok = Boolean(tryRead(file));
  info.backupCheck = { at: Date.now(), ok, file: path.relative(BACKUP_DIR, file) };
  if (!ok) console.error(`[store] ⚠️ the backup ${path.relative(BACKUP_DIR, file)} can't be read back (disk problem?)`);
  return ok;
}
/** Check the newest backup of each kind (for the health screen). */
function verifyBackups() {
  const out = {};
  for (const b of listBackups()) if (!out[b.kind]) out[b.kind] = { id: b.id, at: b.at, ok: Boolean(tryRead(b.file)) };
  return out;
}
/** Staff "make a backup now": also returns its id. */
function snapshot(label = 'manual') { if (readOnly()) return null; flush(); return snapshotSync(db, 'safety', label); }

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
        const file = path.join(BACKUP_DIR, kind, `db-${stamp(now)}.json.gz`);
        writeAtomicSync(file, gz);
        verifyBackup(file);
        prune(kind);
        info.lastBackupAt = Date.now();
      } catch (e) { console.error(`[store] ${kind} backup failed`, e.message); info.backupCheck = { at: Date.now(), ok: false, file: kind, error: e.message }; }
    }
  });
}

// ── Restore (on the next start) ─────────────────────────────
/** Ask for a backup to be put back the next time the bot starts. */
function requestRestore(id) {
  const b = listBackups().find((x) => x.id === id);
  if (!b) return { error: 'That backup doesn\'t exist anymore.' };
  const data = tryRead(b.file);
  if (!data) return { error: 'That backup is damaged or unreadable — pick another one.' };
  if ((data.meta?.schemaVersion ?? 1) > SCHEMA_VERSION) return { error: 'That backup is from a newer bot version. Update the bot first.' };
  fs.writeFileSync(RESTORE_MARKER, JSON.stringify({ id, at: Date.now() }));
  // a Discord nightly backup (1.8.0+) leaves recruitment applications and check-in notes out: say so
  return { ok: true, backup: b, redacted: Boolean(data.meta?.redacted) };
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
  info.recovery = null;
  let data = null;
  let brokenFile = null;
  cleanTempFiles();
  if (fs.existsSync(FILE)) {
    try {
      data = readAny(FILE);
      const c = check(data);
      if (c.fatal) throw new Error(c.fatal);
      info.loadedFrom = 'db.json';
    } catch (err) {
      brokenFile = `${FILE}.corrupt-${Date.now()}`;
      fs.renameSync(FILE, brokenFile); // kept, never deleted: it may still be repaired by hand
      console.error(`[store] db.json was unreadable — moved it to ${brokenFile}. (${err.message})`);
      data = null;
    }
  }
  const hadData = Boolean(brokenFile) || fs.existsSync(BAK) || listBackups().length > 0;
  if (!data) data = fallback(hadData);
  if (!data && hadData) {
    // There WAS data, but nothing readable is left. Never start empty and overwrite it: recovery state.
    enterRecovery(`db.json ${brokenFile ? `was unreadable (kept as ${path.basename(brokenFile)})` : 'is missing'} and no backup could be read`);
    db = { guilds: {} };
    return;
  }
  if (!data) data = { guilds: {} }; // a brand-new install
  const { problems } = check(data);
  if (problems.length) {
    console.warn(`[store] integrity check found ${problems.length} problem(s) (counters are fixed, records are never deleted):\n  ${problems.slice(0, 10).join('\n  ')}`);
    repair(data);
  }
  info.problems = problems;
  const original = JSON.stringify(data);
  try { info.migrated = migrate(data); } catch (err) {
    console.error('[store] upgrading the data failed:', err.message);
    enterRecovery(`the data upgrade to schema v${SCHEMA_VERSION} failed (${err.message}). db.json was not changed`);
    db = JSON.parse(original);
    return;
  }
  db = data;
  if (info.migrated.length) flush();
}
function enterRecovery(reason) {
  info.recovery = { reason, at: Date.now() };
  console.error(`\n[store] ⛔ RECOVERY MODE: ${reason}.\n[store] The bot will NOT run with empty data. Nothing is written to disk until this is fixed.\n[store] Fix: put a good backup in data/db.json (from data/backups/, or a nightly backup file from Discord), then restart. See docs/BACKUPS.md → "Recovery mode".\n`);
}
/** Leftover half-written files from a crash mid-save (the real db.json is never touched by those). */
function cleanTempFiles() {
  try {
    for (const n of fs.readdirSync(DATA_DIR)) if (/^db\.json\.tmp-/.test(n)) fs.rmSync(path.join(DATA_DIR, n), { force: true });
  } catch { /* folder not there yet */ }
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
  if (hadData) console.error('[store] no usable backup either.');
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
// 2.2: anyone can be told that the data changed (the manager dashboard's live updates). Every save() or flush() counts
// as a change; listeners must be quick (they only wake waiting web requests) and never throw into the caller.
let changes = 0;
const listeners = new Set();
function changed() {
  changes++;
  for (const fn of listeners) { try { fn(changes); } catch { /* a listener never breaks a save */ } }
}
/** Call fn(changeNumber) after every change. Returns a function that stops it. */
function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const changeCount = () => changes;
function save() {
  changed();
  if (readOnly() || pending) return;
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
    info.lastSaveAt = Date.now(); info.lastSaveMs = Date.now() - t0; info.lastSaveError = null; info.failingSince = null;
    rotatingBackups(text);
  })().catch((err) => {
    info.lastSaveError = { at: Date.now(), message: err.message };
    info.failingSince ??= Date.now();
    console.error('[store] could not save:', err.message);
    fs.promises.rm(tmp, { force: true }).catch(() => {});
    save(); // try again shortly
  }).finally(() => {
    writing = null;
    if (again) { again = false; writeInBackground(); }
  });
}
/**
 * Write to disk right now, synchronously (shutdown, backups, tests). Returns true when the data is safely on disk,
 * false when it couldn't be written (the error is logged and shown in Bot Health; a background retry is queued).
 * Code that is about to do something irreversible must use persist() instead, which throws.
 */
function flush() {
  changed();
  if (pending) { clearTimeout(pending); pending = null; }
  if (readOnly()) return false;
  try {
    if (failNextWrites > 0) { failNextWrites--; throw new Error('simulated write failure (tests)'); }
    stampMeta();
    const text = JSON.stringify(db);
    const my = ++seq;
    quickBackup();
    writeAtomicSync(FILE, Buffer.from(text));
    committed = my;
    info.lastSaveAt = Date.now(); info.lastSaveError = null; info.failingSince = null;
    return true;
  } catch (err) {
    info.lastSaveError = { at: Date.now(), message: err.message };
    info.failingSince ??= Date.now();
    console.error('[store] could not save', err);
    save(); // keep trying in the background
    return false;
  }
}
/** Thrown by persist() when the data could not be written to disk. */
class PersistError extends Error {
  constructor(message) { super(message); this.name = 'PersistError'; this.code = 'PERSIST_FAILED'; }
}
/**
 * A checkpoint: write to disk now and THROW when that fails. Use it before anything that can't be taken back
 * (a Discord announcement, roles, an applicant being told "submitted"), so a failed save stops the action instead
 * of silently carrying on with changes that only exist in memory.
 */
function persist(what = 'the change') {
  if (readOnly()) throw new PersistError(`the bot is in recovery mode, so ${what} can't be saved`);
  if (!flush()) throw new PersistError(`${what} couldn't be saved to disk (${info.lastSaveError?.message ?? 'unknown error'})`);
  return true;
}
let failNextWrites = 0;
/** Tests only: make the next n writes fail, to check that callers handle a failed save. */
function _failWrites(n = 1) { failNextWrites = n; }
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
  load, save, flush, persist, PersistError, guild, guildIds, readOnly, _failWrites, onChange, changeCount,
  check, repair, status, listBackups, snapshot, requestRestore, cancelRestore, pendingRestore, verifyBackups,
  _readAny: readAny, _migrations: MIGRATIONS,
};
