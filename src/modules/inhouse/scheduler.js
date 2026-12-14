// The 30-second inhouse tick: ready-check expiry, schedules, cleanup, nightly backup, weekly MVP, stale matches, archiving.

const { EmbedBuilder } = require('discord.js');
const store = require('../../store');
const { colors, inhouse: settings } = require('../../config');
const { GAMES } = require('./games');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');
const { job, background } = require('../../util/safe');
const Core = require('./core');
const Leaderboard = require('./leaderboard');
const Lobby = require('./lobby');
const Matches = require('./matches');
const Members = require('./members');
const Panel = require('./panel');
const Queue = require('./queue');
const Results = require('./results');
const Riot = require('./riot');

// ── Scheduler ───────────────────────────────────────────────
// Every 30 s, per server, a list of small jobs. Each job is isolated: if one fails (or Discord is
// unhappy about one message), it's logged and the others still run.
async function tick(client, ctx) {
  for (const gid of store.guildIds()) {
    if (ctx && !ctx.alive()) return; // the scheduler stopped this run (it took too long): the next run starts fresh
    await job(`inhouse tick ${gid}`, () => tickGuild(client, gid, ctx));
  }
}

async function tickGuild(client, gid, ctx) {
  const now = Date.now();
  const data = Core.ih(gid);
  let changed = false;
  const run = async (name, fn) => { if (ctx && !ctx.alive()) return; if (await job(`inhouse:${name}`, fn)) changed = true; };

  await run('ready checks', async () => {
    let c = false;
    for (const [pid, rc] of Object.entries(data.ready)) {
      if (!rc.game) { delete data.ready[pid]; c = true; continue; } // old format
      if (now >= rc.expiresAt + 1000) await Queue.expireReady(client, gid, pid);
    }
    return c;
  });
  background('inhouse:left sweep', Members.leftSweep(client, gid));
  await run('queue banner', () => { // 🎞️ next champion on the League queue banner (once a minute, only while the queue is open)
    const lc = data.games?.lol;
    if (!lc?.open || !lc.panelMessageId) return;
    const gif = Panel.gifFor(gid, 'lol');
    if (gif && gif.key !== lc.gifKey) { console.log(`[inhouse] League queue banner → ${gif.name}`); background('inhouse:banner swap', Panel.refreshPanel(client, gid, 'lol')); }
  });
  await run('vote panels', () => {
    let c = false;
    for (const m of Object.values(data.matches)) {
      if (m.status !== 'live' || m.voteShown || !Lobby.voteOpen(m) || !m.lobbyMessageId) continue;
      m.voteShown = true; c = true;
      background('inhouse:lobby vote', client.channels.fetch(m.channels?.lobby).then((ch) => ch?.messages.edit(m.lobbyMessageId, { ...Lobby.lobbyPayload(gid, m), allowedMentions: { parse: [] } })));
      if (!m.vote?.messageId) background('inhouse:vote panel', Lobby.postVotePanel(client, gid, m));
    }
    return c;
  });
  await run('captains', () => require('./captains').tick(client, gid));
  await run('draft', () => require('./draft').tick(client, gid));
  background('inhouse:season', require('./season').tick(client, gid));
  await run('schedules', () => Queue.runSchedules(client, gid));
  await run('cleanup', () => Core.runCleanup(client, gid));
  for (const game of Object.keys(GAMES)) await run(`session ${game}`, () => Queue.sessionTick(client, gid, game, now));
  await run('duo invites', () => {
    let c = false;
    for (const [tok, inv] of Object.entries(data.duoInvites ?? {})) if (now > inv.expires) { delete data.duoInvites[tok]; c = true; }
    return c;
  });
  if (Object.values(data.matches).some((m) => m.status === 'live')) background('inhouse:ongoing', Lobby.refreshOngoing(client, gid)); // ⏱️ live timers
  // 🎉 Riot rank refresh runs on its own, so a slow Riot never holds up queues, matches or backups
  if (!Riot.riotBusy.has(gid)) {
    Riot.riotBusy.add(gid);
    job('inhouse:riot', () => Riot.riotTick(client, gid)).finally(() => Riot.riotBusy.delete(gid));
  }
  // Nightly backup + weekly MVP (Europe/Oslo time)
  const local = DateTime.now().setZone(TZ);
  await run('nightly backup', () => {
    const day = local.toISODate();
    if (local.hour < (settings.backupHour ?? 4) || data.lastBackupDay === day || !(data.backupChannelId || data.logChannelId)) return false;
    data.lastBackupDay = day;
    background('inhouse:nightly backup', Core.postBackup(client, gid));
    return true;
  });
  await run('weekly MVP', async () => {
    const week = `${local.weekYear}-W${local.weekNumber}`;
    if (local.weekday !== (settings.mvpWeekday ?? 1) || local.hour < (settings.mvpHour ?? 12) || data.lastMvpWeek === week) return false;
    data.lastMvpWeek = week;
    for (const game of Object.keys(GAMES)) {
      const cfgM = Core.gameCfg(gid, game);
      const chId = cfgM.historyChannelId ?? cfgM.leaderboardChannelId;
      const msg = chId && Leaderboard.weeklyMvpMessage(gid, game, Date.now() - 7 * 86_400_000);
      if (!msg) continue;
      const ch = await client.channels.fetch(chId).catch(() => null);
      await ch?.send(msg).catch(() => {});
    }
    return true;
  });
  // Per match: one broken match never stops the others
  for (const m of Object.values(data.matches)) await run(`match #${m.id}`, () => matchJobs(client, gid, data, m, now));
  if (changed) store.save();
}

async function matchJobs(client, gid, data, m, now) {
  let c = false;
  if (m.deleteAt && now >= m.deleteAt) { await Matches.cleanupMatch(client, gid, m); c = true; }
  if (m.mvp && !m.mvp.decided && now >= m.mvp.closesAt) { await Results.decideMvp(client, gid, m); c = true; }
  if (m.status === 'live' && !m.staleWarned && now - m.createdAt > 3 * 3_600_000) {
    m.staleWarned = true;
    c = true;
    Core.log(client, gid, `⏰ ${Core.gTag(m.game)} match **#${m.id}** has been live for 3 hours without a result. It's cancelled automatically after 5 hours — vote or use \`/inhouse result\`.`);
    const lob = await client.channels.fetch(m.channels.lobby).catch(() => null);
    await lob?.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription('⏰ This match has been running for 3 hours. Finished? Press **🗳️ Vote for the winner**. Without a result it\'s cancelled automatically after 5 hours.')] }).catch(() => {});
  }
  if (m.status === 'live' && now - m.createdAt > 5 * 3_600_000) { await Results.cancelMatch(client, gid, m, null); c = true; }
  // Keep db.json lean: after 30 days a finished match moves to the compact archive (its history is never thrown away)
  if (m.status !== 'live' && !m.deleteAt && now - (m.endedAt ?? m.createdAt) > 30 * 86_400_000) {
    if (!m.test) (data.matchArchive ??= {})[m.id] = Core.archiveRecord(m);
    delete data.matches[m.id];
    c = true;
  }
  return c;
}

Object.assign(module.exports, {
  tick, tickGuild, matchJobs,
});
