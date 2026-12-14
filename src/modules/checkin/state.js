// Team Check-In: the data, the team list, and the small calculations every screen shares.
//
// Data (store.guild(gid).checkin):
//   counter   check-in number
//   runs      { k1: Run, … }
//
// Run: { id, name, status ('open' · 'closed'), test, createdAt, createdBy, deadline, closedAt, dm, autoRemind, intro,
//   overview { channelId, messageIds[] }, reminders { '72h': at, '24h': at, manual: at }, testArtifacts [{ channelId, messageId }],
//   teams { key: Team } }
// Team: { key (the team role id, or "test-lol" in test mode), roleId, name, game, channelId, messageId,
//   players { userId: { name, answer ('stay' · 'leave' · 'unsure' · null), note, at, by, dm ('sent' · 'failed' · null), gone } } }
//
// A player can be on two teams (e.g. League and Valorant): they answer for each team on its own.
// Test check-ins (test: true) use fake players (IDs 92000000000000xx): they never get DMs and are never pinged.

const { ButtonStyle } = require('discord.js');
const { DateTime } = require('luxon');
const store = require('../../store');
const { TZ } = require('../../util/time');

const ANSWERS = {
  stay: { label: 'Staying', emoji: '✅', style: ButtonStyle.Success, word: 'staying' },
  leave: { label: 'Leaving', emoji: '❌', style: ButtonStyle.Danger, word: 'leaving' },
  unsure: { label: 'Not Sure Yet', emoji: '❔', style: ButtonStyle.Secondary, word: 'not sure yet' },
};
const WAITING = '⏳';

const GAMES = {
  lol: { name: 'League of Legends', short: 'LoL', emoji: '⚔️', color: 0x0bc4e3 },
  val: { name: 'Valorant', short: 'Valorant', emoji: '🎯', color: 0xff4655 },
  cs2: { name: 'Counter-Strike 2', short: 'CS2', emoji: '💣', color: 0xf0a020 },
  ow: { name: 'Overwatch', short: 'Overwatch', emoji: '🦾', color: 0xf99e1a },
  deadlock: { name: 'Deadlock', short: 'Deadlock', emoji: '🔮', color: 0x8b6f47 },
  other: { name: 'Other Teams', short: 'Other', emoji: '🎮', color: 0x9d4edd },
};
const GAME_ORDER = ['lol', 'val', 'cs2', 'ow', 'deadlock', 'other'];

/** Guess a team's game from its role name ("LoL Academy", "NTNUI Valorant Black", "CS2 Main" …). */
function guessGame(name) {
  const s = ` ${String(name ?? '').toLowerCase()} `;
  if (/league|\blol\b|lol[ -]/.test(s)) return 'lol';
  if (/valorant|\bval\b|\bvalo\b/.test(s)) return 'val';
  if (/cs2|cs ?go|counter.?strike|\bcs\b/.test(s)) return 'cs2';
  if (/overwatch|\bow2?\b/.test(s)) return 'ow';
  if (/deadlock|\bdl\b/.test(s)) return 'deadlock';
  return 'other';
}

const FAKE_PREFIX = '92000000000000';
const fakeId = (k) => `${FAKE_PREFIX}${String(k).padStart(4, '0')}`;
const isFake = (uid) => String(uid).startsWith(FAKE_PREFIX);

// ── Data ─────────────────────────────────────────────────────
function rec(gid) {
  const g = store.guild(gid);
  const r = (g.checkin ??= {});
  r.runs ??= {};
  r.counter ??= 0;
  return r;
}
const run = (gid, rid) => rec(gid).runs[rid] ?? null;
const runs = (gid) => Object.values(rec(gid).runs).sort((a, b) => b.createdAt - a.createdAt);
/** The open real check-in (there is only ever one). */
const current = (gid) => runs(gid).find((r) => !r.test && r.status === 'open') ?? null;
const currentTest = (gid) => runs(gid).find((r) => r.test) ?? null;

function newRun(gid, fields) {
  const r = rec(gid);
  const id = `k${++r.counter}`;
  const x = {
    id, name: fields.name, status: 'open', test: !!fields.test, createdAt: Date.now(), createdBy: fields.by ?? null,
    deadline: fields.deadline, closedAt: null, dm: fields.dm !== false, autoRemind: fields.autoRemind !== false, intro: fields.intro ?? '',
    overview: { channelId: fields.overviewChannelId ?? null, messageIds: [] }, reminders: {}, testArtifacts: [], teams: {},
  };
  r.runs[id] = x;
  store.save();
  return x;
}

/**
 * The teams the server already knows about, so the board doesn't have to pick them by hand:
 * the aktivHverdag team list (role → team chat) and the teams formed in Team Recruitment (role → team channel).
 * Returns { roleId: { channelId, game? } }.
 */
function knownTeams(gid) {
  const g = store.guild(gid);
  const out = {};
  for (const [roleId, t] of Object.entries(g.aktiv?.teamRoles ?? {})) out[roleId] = { channelId: t?.channelId ?? null };
  for (const c of Object.values(g.recruitment?.campaigns ?? {})) {
    if (c.test) continue;
    for (const t of Object.values(c.teams ?? {})) if (t.roleId) out[t.roleId] = { channelId: out[t.roleId]?.channelId ?? t.textId ?? null, game: c.game };
  }
  // teams used in the last check-in (they may have been picked by hand)
  const last = runs(gid).find((r) => !r.test);
  for (const t of Object.values(last?.teams ?? {})) if (t.roleId && !out[t.roleId]) out[t.roleId] = { channelId: t.channelId ?? null, game: t.game };
  return out;
}

// ── Counting ─────────────────────────────────────────────────
const activePlayers = (t) => Object.entries(t.players).filter(([, p]) => !p.gone);
function countTeam(t) {
  const n = { stay: 0, leave: 0, unsure: 0, none: 0, total: 0 };
  for (const [, p] of activePlayers(t)) { n.total++; n[p.answer ?? 'none']++; }
  return n;
}
function countRun(x, game = null) {
  const n = { stay: 0, leave: 0, unsure: 0, none: 0, total: 0, teams: 0 };
  for (const t of Object.values(x.teams)) {
    if (game && t.game !== game) continue;
    const c = countTeam(t);
    for (const k of ['stay', 'leave', 'unsure', 'none', 'total']) n[k] += c[k];
    n.teams++;
  }
  return n;
}
/** Teams grouped by game, in the club's usual order. */
function byGame(x) {
  const out = [];
  for (const game of GAME_ORDER) {
    const teams = Object.values(x.teams).filter((t) => (GAMES[t.game] ? t.game : 'other') === game).sort((a, b) => a.name.localeCompare(b.name));
    if (teams.length) out.push({ game, teams });
  }
  return out;
}
/** Every team this person is on in a check-in. */
const teamsOf = (x, uid) => Object.values(x.teams).filter((t) => t.players[uid] && !t.players[uid].gone);

// ── Names and dates ──────────────────────────────────────────
/** "Spring 2027" from July to December, "Autumn 2027" from January to June. */
function nextSemesterName(now = Date.now()) {
  const d = DateTime.fromMillis(now, { zone: TZ });
  return d.month >= 7 ? `Spring ${d.year + 1}` : `Autumn ${d.year}`;
}
/** The end of the day (23:59 Oslo time) `days` days from now. */
function endOfDayIn(days, now = Date.now()) {
  return DateTime.fromMillis(now, { zone: TZ }).plus({ days }).set({ hour: 23, minute: 59, second: 0, millisecond: 0 }).toMillis();
}
/** "7" (days), "17.12", "17.12.2026", "2026-12-17" → end of that day, or null. */
function parseDeadline(input, now = Date.now()) {
  const s = String(input ?? '').trim();
  if (/^\d{1,2}$/.test(s)) { const d = Number(s); return d >= 1 && d <= 60 ? endOfDayIn(d, now) : null; }
  for (const f of ['yyyy-MM-dd', 'dd.MM.yyyy', 'd.M.yyyy', 'dd/MM/yyyy', 'd/M/yyyy', 'dd.MM', 'd.M', 'dd/MM', 'd/M']) {
    let dt = DateTime.fromFormat(s, f, { zone: TZ });
    if (!dt.isValid) continue;
    dt = dt.set({ hour: 23, minute: 59 });
    if (!/y/.test(f) && dt.toMillis() < now) dt = dt.plus({ years: 1 });
    const ms = dt.toMillis();
    return ms > now && ms - now <= 120 * 86_400_000 ? ms : null;
  }
  return null;
}

/** How a player is shown: a mention for real people (no ping, the messages never allow it), the name for test players. */
const who = (uid, p) => (isFake(uid) ? (p?.name ?? 'Test player') : `<@${uid}>`);

module.exports = {
  ANSWERS, WAITING, GAMES, GAME_ORDER, guessGame, FAKE_PREFIX, fakeId, isFake,
  rec, run, runs, current, currentTest, newRun, knownTeams,
  activePlayers, countTeam, countRun, byGame, teamsOf, nextSemesterName, endOfDayIn, parseDeadline, who,
};
