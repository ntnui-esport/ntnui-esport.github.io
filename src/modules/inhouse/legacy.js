// Records from the old inhouse bot (src/content/legacy-*.js, not in the public repo) merged into stats and history.

const store = require('../../store');
const Core = require('./core');

// ── Records from the old inhouse bot ────────────────────────
// Legacy records live under "riot:<riot id>" keys until someone registers with that Riot ID.
// Old records live outside the public repo (privacy). Missing files → nothing to import (tests, fresh installs).
const optionalContent = (name) => { try { return require(`../../content/${name}`); } catch (err) { if (err.code !== 'MODULE_NOT_FOUND') throw err; return []; } };
const LEGACY = { lol: optionalContent('legacy-lol'), ow: optionalContent('legacy-ow'), val: optionalContent('legacy-val') };
const LEGACY_MATCHES = optionalContent('legacy-matches');
const LEGACY_STREAKS_VERSION = 2; // bump when old-bot streak data is updated
// Old records keyed by Discord username (Overwatch) vs. Riot ID (League)
const legacyKey = (r) => `riot:${r.discord ? `@${r.discord.toLowerCase()}` : r.riotId.toLowerCase()}`;
const isLegacyKey = (k) => k.startsWith('riot:');

function importLegacy(gid) {
  const data = Core.ih(gid);
  data.legacyImported ??= {};
  let changed = false;
  for (const [game, rows] of Object.entries(LEGACY)) {
    if (data.legacyImported[game]) continue;
    const stats = Core.statsOf(gid, game);
    for (const r of rows) {
      stats[legacyKey(r)] = { w: r.w, l: r.l, streak: r.streak ?? 0, best: r.best ?? 0, worstLoss: r.worstLoss ?? 0, legacy: true, riotId: r.riotId, discord: r.discord, aliases: r.aliases ?? [] };
    }
    data.legacyImported[game] = Date.now();
    data.legacyStreaks = { ...(data.legacyStreaks ?? {}), [game]: LEGACY_STREAKS_VERSION };
    changed = true;
  }
  // Servers that imported before streaks existed: add the old bot's streaks now
  for (const [game, rows] of Object.entries(LEGACY)) {
    data.legacyStreaks ??= {};
    if ((data.legacyStreaks[game] === true ? 1 : data.legacyStreaks[game] ?? 0) >= LEGACY_STREAKS_VERSION) continue;
    const stats = Core.statsOf(gid, game);
    for (const r of rows) {
      if (r.streak === undefined) continue;
      const ids = [r.riotId, ...(r.aliases ?? [])].map((x) => x.toLowerCase());
      const key = legacyKey(r);
      if (stats[key]) Object.assign(stats[key], { streak: r.streak, best: r.best, worstLoss: r.worstLoss });
      // Already merged onto a Discord account
      for (const [userId, p] of Object.entries(data.players)) {
        const s = stats[userId];
        if (!s || !ids.includes(String(p[game]?.riotId ?? '').toLowerCase())) continue;
        const fresh = s.w - (s.legacyW ?? 0) + s.l - (s.legacyL ?? 0) === 0; // no new games yet
        if (fresh) s.streak = r.streak;
        s.best = Math.max(s.best ?? 0, r.best ?? 0);
        s.worstLoss = Math.max(s.worstLoss ?? 0, r.worstLoss ?? 0);
      }
    }
    data.legacyStreaks[game] = LEGACY_STREAKS_VERSION;
    changed = true;
  }
  // Anyone already registered gets their old record straight away
  for (const userId of Object.keys(data.players)) {
    for (const game of Object.keys(LEGACY)) if (mergeLegacy(gid, userId, game)) changed = true;
  }
  if (changed) store.save();
}

/** Moves an old-bot record onto a registered player's Discord account. Returns true if something was merged. */
function mergeLegacy(gid, userId, game) {
  const prof = Core.profileOf(gid, userId, game);
  if (!prof) return false;
  const stats = Core.statsOf(gid, game);
  const id = String(prof.riotId ?? '').toLowerCase();
  const uname = String(Core.ih(gid).players[userId]?.username ?? '').toLowerCase();
  const key = Object.keys(stats).find((k) => isLegacyKey(k) && (
    (stats[k].discord ? uname && stats[k].discord.toLowerCase() === uname
      : id && (k === `riot:${id}` || (stats[k].aliases ?? []).some((a) => a.toLowerCase() === id)))));
  if (!key) return false;
  const old = stats[key];
  const s = (stats[userId] ??= { w: 0, l: 0, streak: 0 });
  if (s.w + s.l === 0) s.streak = old.streak ?? 0; // carry the old streak if they haven't played here yet
  s.best = Math.max(s.best ?? 0, old.best ?? 0);
  s.worstLoss = Math.max(s.worstLoss ?? 0, old.worstLoss ?? 0);
  s.w += old.w;
  s.l += old.l;
  s.legacyW = (s.legacyW ?? 0) + old.w;
  s.legacyL = (s.legacyL ?? 0) + old.l;
  s.legacyKey = key; // remembered so old match history can be linked to this account
  delete stats[key];
  return true;
}

Object.assign(module.exports, {
  optionalContent, LEGACY, LEGACY_MATCHES, LEGACY_STREAKS_VERSION, legacyKey, isLegacyKey, importLegacy, mergeLegacy,
});
