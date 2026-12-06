// Previous seasons and all-time stats, built from what End Season and leaderboard resets keep:
//   • d.seasonStats[n] = { name, startedAt, endedAt, stats: { lol: {uid: {...}}, val: …, ow: … } }   (End Season)
//   • d.statResets[]   = { game, name, at, stats: { uid: {...} } }                                   (one game's reset)
// Every finished game is in exactly one of those snapshots or in the current stats, so adding them up gives the
// all-time record without counting anything twice. Nothing here changes data.

const { EmbedBuilder } = require('discord.js');
const { inhouse: settings } = require('../../config');
const { GAMES } = require('./games');
const Core = require('./core');
const Leaderboard = require('./leaderboard');
const Members = require('./members');
const ui = require('../../util/ui');

/** Every saved period for one game, oldest first: [{ key, name, at, stats }]. */
function periods(gid, game) {
  const d = Core.ih(gid);
  const out = [];
  for (const [n, s] of Object.entries(d.seasonStats ?? {})) {
    if (s?.stats?.[game] && Object.keys(s.stats[game]).length) out.push({ key: `s${n}`, season: Number(n), name: s.name ?? `Season ${n}`, at: s.endedAt ?? 0, stats: s.stats[game] });
  }
  for (const [k, r] of (d.statResets ?? []).entries()) {
    if (r?.game === game && r.stats && Object.keys(r.stats).length) out.push({ key: `r${k}`, name: r.name ?? 'Earlier leaderboard', at: r.at ?? 0, stats: r.stats });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** One player's ranking in a saved period (null if they weren't ranked). */
function rankIn(stats, uid) {
  const min = settings.minRankedGames ?? 10;
  const ranked = Object.entries(stats)
    .map(([u, s]) => ({ u, w: s.w ?? 0, l: s.l ?? 0 }))
    .filter((e) => e.w + e.l >= min)
    .map((e) => ({ ...e, score: Leaderboard.scoreOf(e.w, e.l), games: e.w + e.l, wr: e.w / (e.w + e.l) }))
    .sort((a, b) => (b.score - a.score) || (b.games - a.games) || (b.wr - a.wr));
  const k = ranked.findIndex((e) => e.u === uid);
  return k >= 0 ? { pos: k + 1, of: ranked.length } : null;
}

/** A player's earlier seasons in one game, oldest first. */
function pastOf(gid, game, uid) {
  return periods(gid, game).filter((p) => p.stats[uid] && (p.stats[uid].w || p.stats[uid].l))
    .map((p) => ({ name: p.name, at: p.at, w: p.stats[uid].w ?? 0, l: p.stats[uid].l ?? 0, mvps: p.stats[uid].mvps ?? 0, best: p.stats[uid].best ?? 0, rank: rankIn(p.stats, uid) }));
}

/** All-time record in one game: every earlier season + this one. */
function lifetime(gid, game, uid) {
  const past = pastOf(gid, game, uid);
  const now = Core.statsOf(gid, game)[uid];
  const all = [...past, ...(now && (now.w || now.l) ? [{ w: now.w ?? 0, l: now.l ?? 0, mvps: now.mvps ?? 0, best: now.best ?? 0 }] : [])];
  const sum = (k) => all.reduce((t, x) => t + (x[k] ?? 0), 0);
  return { w: sum('w'), l: sum('l'), mvps: sum('mvps'), best: Math.max(0, ...all.map((x) => x.best ?? 0)), seasons: all.length, past };
}

/** All-time leaderboard entries for one game (same score rule as the live board). */
function lifetimeEntries(gid, game) {
  const ids = new Set([...periods(gid, game).flatMap((p) => Object.keys(p.stats)), ...Object.keys(Core.statsOf(gid, game))]);
  const min = settings.minRankedGames ?? 10;
  return [...ids].filter((u) => !Members.hasLeft(gid, u) && !Core.isDummy(u))
    .map((u) => ({ userId: u, ...lifetime(gid, game, u) }))
    .filter((e) => e.w + e.l > 0)
    .map((e) => ({ ...e, games: e.w + e.l, wr: e.w / (e.w + e.l), score: Leaderboard.scoreOf(e.w, e.l), ranked: e.w + e.l >= min }))
    .sort((a, b) => (b.ranked - a.ranked) || (b.score - a.score) || (b.games - a.games) || (b.wr - a.wr));
}

/** A saved period's leaderboard entries. */
function periodEntries(gid, p) {
  const min = settings.minRankedGames ?? 10;
  return Object.entries(p.stats).map(([u, s]) => ({ userId: u, w: s.w ?? 0, l: s.l ?? 0, mvps: s.mvps ?? 0, best: s.best ?? 0 }))
    .filter((e) => e.w + e.l > 0 && !Core.isDummy(e.userId))
    .map((e) => ({ ...e, games: e.w + e.l, wr: e.w / (e.w + e.l), score: Leaderboard.scoreOf(e.w, e.l), ranked: e.w + e.l >= min }))
    .sort((a, b) => (b.ranked - a.ranked) || (b.score - a.score) || (b.games - a.games) || (b.wr - a.wr));
}

const medal = (n) => ['🥇', '🥈', '🥉'][n] ?? `\`${String(n + 1).padStart(2, ' ')}.\``;
const who = (e) => (/^\d{15,21}$/.test(e.userId) ? `<@${e.userId}>` : `**${e.userId}**`);

/** /leaderboard season:… — an earlier season ("1", "2", …) or "all" for all time. Returns { embeds } or { error }. */
function boardFor(gid, game, which) {
  const def = GAMES[game];
  let rows; let title; let sub;
  if (String(which).toLowerCase() === 'all') {
    rows = lifetimeEntries(gid, game);
    title = `📚 ${def.name} · All-Time Leaderboard`;
    const n = periods(gid, game).length;
    sub = `Every inhouse game since the start${n ? `: ${n} earlier season${n === 1 ? '' : 's'} + this one` : ''}.`;
  } else {
    const list = periods(gid, game);
    const p = list.find((x) => String(x.season) === String(which)) ?? list.find((x) => x.name.toLowerCase() === String(which).toLowerCase());
    if (!p) {
      return { error: list.length ? `No saved season "${which}" for ${def.name}. Saved: ${list.map((x) => x.season ?? x.name).join(', ')}, or **all** for all time.` : `There are no earlier ${def.name} seasons saved yet. Try **all** for all time.` };
    }
    rows = periodEntries(gid, p);
    title = `🏛️ ${def.name} · ${p.name}`;
    sub = `Final standings${p.at ? `, saved ${ui.ts(p.at, 'D')}` : ''}.`;
  }
  const top = rows.slice(0, 20);
  const lines = top.map((e, n) => `${e.ranked ? medal(n) : '🌱'} ${who(e)} — **${Leaderboard.pts(e.score)} pts** • ${e.w}W ${e.l}L • ${Math.round(e.wr * 100)}%${e.mvps ? ` • 🏅${e.mvps}` : ''}`);
  return {
    embeds: [new EmbedBuilder().setColor(def.color).setTitle(title)
      .setDescription(ui.fit([sub, '', ...(lines.length ? lines : ['No games recorded.']), rows.length > top.length ? `\n-# Top ${top.length} of ${rows.length} · 🌱 = fewer than ${settings.minRankedGames ?? 10} games` : ''].join('\n'), 4096))],
  };
}

module.exports = { periods, rankIn, pastOf, lifetime, lifetimeEntries, periodEntries, boardFor };
