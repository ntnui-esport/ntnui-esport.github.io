// Tiny JSON-file database. Everything the bot needs to remember lives in data/db.json.
const fs = require('fs');
const path = require('path');

// BOT_DATA_DIR lets the test (tests/simulate.js) use its own throwaway folder, never the real data
const DATA_DIR = process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');
const BAK = path.join(DATA_DIR, 'db.backup.json'); // last good copy, refreshed every 10 minutes

let db = { guilds: {} };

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

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) { if (fs.existsSync(BAK)) restoreFrom(BAK); return; }
  try {
    db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!db.guilds) db.guilds = {};
  } catch (err) {
    const broken = `${FILE}.corrupt-${Date.now()}`;
    fs.renameSync(FILE, broken);
    console.error(`[store] db.json was unreadable — moved it to ${broken}.`, err);
    if (!restoreFrom(BAK)) { console.error('[store] no usable backup either — starting fresh.'); db = { guilds: {} }; }
  }
}
/** Load the last good copy (kept next to db.json). */
function restoreFrom(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || !data.guilds) return false;
    db = data;
    console.warn(`[store] restored data from the backup ${path.basename(file)} (at most ~10 minutes old).`);
    return true;
  } catch { return false; }
}

// Saves are bundled: many changes in the same moment become one write (keeps clicks fast).
let pending = null;
let lastBackup = 0;
function save() {
  if (pending) return;
  pending = setTimeout(flush, 400);
  pending.unref?.();
}
/** Write to disk right now (also used on shutdown). */
function flush() {
  if (pending) { clearTimeout(pending); pending = null; }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db));
    if (Date.now() - lastBackup > 10 * 60_000 && fs.existsSync(FILE)) { fs.copyFileSync(FILE, BAK); lastBackup = Date.now(); }
    fs.renameSync(tmp, FILE);
  } catch (err) { console.error('[store] could not save', err); }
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

module.exports = {
  FILE, load, save, flush, guild, guildIds };
