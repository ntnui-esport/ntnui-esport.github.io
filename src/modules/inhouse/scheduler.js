// The 30-second inhouse tick: ready-check expiry, schedules, cleanup, nightly backup, weekly MVP, stale matches, archiving.

const { EmbedBuilder } = require('discord.js');
const store = require('../../store');
const { colors, inhouse: settings } = require('../../config');
const { GAMES } = require('./games');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');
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
async function tick(client) {
  for (const gid of store.guildIds()) {
    try { await tickGuild(client, gid); } catch (err) { console.error(`[inhouse tick ${gid}]`, err); }
  }
}

async function tickGuild(client, gid) {
  const now = Date.now();
  {
    const data = Core.ih(gid);
    let changed = false;
    for (const [pid, rc] of Object.entries(data.ready)) {
      if (!rc.game) { delete data.ready[pid]; changed = true; continue; } // old format
      if (now >= rc.expiresAt + 1000) await Queue.expireReady(client, gid, pid);
    }
    Members.leftSweep(client, gid).catch((err) => console.error('[inhouse] left sweep', err)); // runs in the background
    { // 🎞️ next champion on the League queue banner (once a minute, only while the queue is open)
      const lc = data.games?.lol;
      if (lc?.open && lc.panelMessageId) { const gif = Panel.gifFor(gid, 'lol'); if (gif && gif.key !== lc.gifKey) { console.log(`[inhouse] League queue banner → ${gif.name}`); Panel.refreshPanel(client, gid, 'lol').catch((err) => console.warn('[inhouse] banner swap', err.message)); } }
    }
    for (const m of Object.values(data.matches)) {
      if (m.status !== 'live' || m.voteShown || !Lobby.voteOpen(m) || !m.lobbyMessageId) continue;
      m.voteShown = true; changed = true;
      client.channels.fetch(m.channels?.lobby).then((ch) => ch?.messages.edit(m.lobbyMessageId, { ...Lobby.lobbyPayload(gid, m), allowedMentions: { parse: [] } })).catch(() => {});
      if (!m.vote?.messageId) Lobby.postVotePanel(client, gid, m).catch(() => {});
    }
    try { require('./captains').tick(client, gid); } catch (err) { console.error('[inhouse] captains', err); }
    try { require('./draft').tick(client, gid); } catch (err) { console.error('[inhouse] draft', err); }
    require('./season').tick(client, gid).catch((err) => console.error('[inhouse] season', err));
    await Queue.runSchedules(client, gid);
    if (await Core.runCleanup(client, gid)) changed = true;
    for (const game of Object.keys(GAMES)) if (await Queue.sessionTick(client, gid, game, now).catch((err) => { console.error('[inhouse] session', err); return false; })) changed = true;
    for (const [tok, inv] of Object.entries(data.duoInvites ?? {})) if (now > inv.expires) { delete data.duoInvites[tok]; changed = true; }
    if (Object.values(data.matches).some((m) => m.status === 'live')) Lobby.refreshOngoing(client, gid).catch(() => {}); // ⏱️ live timers
    // 🎉 Riot rank refresh runs on its own, so a slow Riot never holds up queues, matches or backups
    if (!Riot.riotBusy.has(gid)) {
      Riot.riotBusy.add(gid);
      Riot.riotTick(client, gid).catch((err) => console.error('[inhouse] riot', err.message)).finally(() => Riot.riotBusy.delete(gid));
    }
    // Nightly backup + weekly MVP (Europe/Oslo time)
    const local = DateTime.now().setZone(TZ);
    const day = local.toISODate();
    if (local.hour >= (settings.backupHour ?? 4) && data.lastBackupDay !== day && (data.backupChannelId || data.logChannelId)) {
      data.lastBackupDay = day;
      changed = true;
      Core.postBackup(client, gid).catch(() => {});
    }
    const week = `${local.weekYear}-W${local.weekNumber}`;
    if (local.weekday === (settings.mvpWeekday ?? 1) && local.hour >= (settings.mvpHour ?? 12) && data.lastMvpWeek !== week) {
      data.lastMvpWeek = week;
      changed = true;
      for (const game of Object.keys(GAMES)) {
        const cfgM = Core.gameCfg(gid, game);
        const chId = cfgM.historyChannelId ?? cfgM.leaderboardChannelId;
        const msg = chId && Leaderboard.weeklyMvpMessage(gid, game, Date.now() - 7 * 86_400_000);
        if (!msg) continue;
        const ch = await client.channels.fetch(chId).catch(() => null);
        await ch?.send(msg).catch(() => {});
      }
    }
    for (const m of Object.values(data.matches)) {
      if (m.deleteAt && now >= m.deleteAt) { await Matches.cleanupMatch(client, gid, m); changed = true; }
      if (m.mvp && !m.mvp.decided && now >= m.mvp.closesAt) { await Results.decideMvp(client, gid, m); changed = true; }
      if (m.status === 'live' && !m.staleWarned && now - m.createdAt > 3 * 3_600_000) {
        m.staleWarned = true;
        changed = true;
        Core.log(client, gid, `⏰ ${Core.gTag(m.game)} match **#${m.id}** has been live for 3 hours without a result. It's cancelled automatically after 5 hours — vote or use \`/inhouse result\`.`);
        const lob = await client.channels.fetch(m.channels.lobby).catch(() => null);
        await lob?.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription('⏰ This match has been running for 3 hours. Finished? Press **🗳️ Vote for the winner**. Without a result it\'s cancelled automatically after 5 hours.')] }).catch(() => {});
      }
      if (m.status === 'live' && now - m.createdAt > 5 * 3_600_000) { await Results.cancelMatch(client, gid, m, null); changed = true; }
      // Keep db.json lean: after 30 days a finished match moves to the compact archive (its history is never thrown away)
      if (m.status !== 'live' && !m.deleteAt && now - (m.endedAt ?? m.createdAt) > 30 * 86_400_000) {
        if (!m.test) (data.matchArchive ??= {})[m.id] = Core.archiveRecord(m);
        delete data.matches[m.id];
        changed = true;
      }
    }
    if (changed) store.save();
  }
}

Object.assign(module.exports, {
  tick, tickGuild,
});
