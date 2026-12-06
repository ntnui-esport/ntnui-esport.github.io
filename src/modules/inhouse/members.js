// Members who leave the server: hidden from boards/history (data kept) and restored if they come back.

const store = require('../../store');
const { GAMES } = require('./games');
const Core = require('./core');
const Leaderboard = require('./leaderboard');
const Panel = require('./panel');
const Queue = require('./queue');
const Results = require('./results');

// ── 👋 Members who leave the server ─────────────────────────
// Hidden from leaderboards and match-history posts (their own data is kept, so they come back if they rejoin).
const hasLeft = (gid, userId) => !!Core.ih(gid).left?.[userId];
const isPlayer = (gid, userId) => {
  const data = Core.ih(gid);
  return !!data.players[userId] || Object.keys(GAMES).some((g) => Core.statsOf(gid, g)[userId]);
};

async function rerenderHistoryOf(client, gid, userId) {
  const mine = Object.values(Core.ih(gid).matches).filter((m) => m.historyMsg && m.teams?.some((t) => t.some((p) => p.userId === userId)));
  for (const m of mine) await Results.refreshHistory(client, gid, m).catch(() => {}); // one at a time — Discord rate limits
}

async function memberLeft(client, gid, userId) {
  const data = Core.ih(gid);
  if (hasLeft(gid, userId) || !isPlayer(gid, userId)) return;
  (data.left ??= {})[userId] = Date.now();
  for (const g of Object.keys(GAMES)) {
    data.queues[g] = Core.queueOf(gid, g).filter((e) => e.userId !== userId);
    if (data.duos?.[g]) data.duos[g] = data.duos[g].filter((d) => d.a !== userId && d.b !== userId);
  }
  for (const [t, inv] of Object.entries(data.duoInvites ?? {})) if (inv.a === userId || inv.b === userId) delete data.duoInvites[t];
  store.save();
  const pend = Core.pendingOf(gid, userId);
  if (pend) await Queue.failReadyCheck(client, gid, pend[0], [userId], 'left the server').catch(() => {});
  const live = Core.liveMatchOf(gid, userId);
  Core.log(client, gid, `👋 <@${userId}> left the server — hidden from the leaderboards and match history (their stats are kept and come back if they rejoin).${live ? ` ⚠️ They're in live match **#${live.id}** — use **Request a sub** or \`/inhouse sub\`.` : ''}`);
  for (const g of Object.keys(GAMES)) {
    Panel.refreshPanel(client, gid, g).catch(() => {});
    if (Core.gameCfg(gid, g).leaderboardChannelId) Leaderboard.refreshLeaderboard(client, gid, g).catch(() => {});
  }
  rerenderHistoryOf(client, gid, userId).catch(() => {});
}

async function memberRejoined(client, gid, userId) {
  const data = Core.ih(gid);
  if (!hasLeft(gid, userId)) return;
  delete data.left[userId];
  store.save();
  Core.log(client, gid, `👋 <@${userId}> rejoined — back on the leaderboards with their old stats.`);
  for (const g of Object.keys(GAMES)) if (Core.gameCfg(gid, g).leaderboardChannelId) Leaderboard.refreshLeaderboard(client, gid, g).catch(() => {});
  rerenderHistoryOf(client, gid, userId).catch(() => {});
}

/** Backup for when the bot was offline (or runs without the Server Members intent): check every player once a day. */
async function leftSweep(client, gid) {
  const data = Core.ih(gid);
  if (Date.now() - (data.leftSweepAt ?? 0) < 24 * 3_600_000) return;
  data.leftSweepAt = Date.now();
  store.save();
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return;
  const ids = new Set(Object.keys(data.players));
  for (const g of Object.keys(GAMES)) for (const u of Object.keys(Core.statsOf(gid, g))) ids.add(u);
  for (const u of ids) {
    if (!/^\d{15,21}$/.test(u) || Core.isDummy(u)) continue; // old-bot records without a Discord ID
    try {
      await guild.members.fetch(u);
      if (hasLeft(gid, u)) await memberRejoined(client, gid, u);
    } catch (err) {
      if (err?.code === 10007) await memberLeft(client, gid, u); // "Unknown Member" = not in the server
    }
  }
}

Object.assign(module.exports, {
  hasLeft, isPlayer, rerenderHistoryOf, memberLeft, memberRejoined, leftSweep,
});
