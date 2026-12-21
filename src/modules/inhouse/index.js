// ─── Inhouse queues (League of Legends, Overwatch, Valorant) ─────────────────
// • Players register once per game with their account + PEAK rank (📝 registration panel → pop-up form).
// • Queue panel with role buttons; inhouse staff can open/close/clear it.
// • When 10 players are in, everyone gets a ready check.
// • Teams are balanced on declared rank — same total AND same spread, role by role.
// • The bot creates a lobby channel + team voice channels, posts the op.gg / tracker links,
//   the draft (LoL) or the map veto (OW/Val) and who hosts the lobby.
// • Players vote on the result; the leaderboard (score = net wins + activity bonus) updates automatically.
//
// This file is only the entry point: start-up (init), routing of commands / buttons / forms, and the
// public API other modules use (module.exports and module.exports._). The features live in the files
// next to it — see docs/ARCHITECTURE.md for the map.

const { MessageFlags } = require('discord.js');
const store = require('../../store');
const MAPS = require('./maps');
const { inhouse: settings } = require('../../config');
const { fail } = require('../../util/embeds');
const { GAMES, accountName } = require('./games');
const { hasAsset } = require('../../util/brand');
const { syncEmojis, emoji } = require('../../util/emojis');
const Buttons = require('./buttons');
const Commands = require('./commands');
const Core = require('./core');
const Duo = require('./duo');
const Economy = require('./economy');
const Leaderboard = require('./leaderboard');
const Legacy = require('./legacy');
const Live = require('./live');
const Lobby = require('./lobby');
const Matches = require('./matches');
const Members = require('./members');
const Panel = require('./panel');
const Profile = require('./profile');
const Queue = require('./queue');
const Registration = require('./registration');
const Results = require('./results');
const Riot = require('./riot');
const Scheduler = require('./scheduler');
const Staff = require('./staff');

function init(client) {
  Core.setClient(client);
  for (const g of Object.keys(GAMES)) if (GAMES[g].hasMaps) MAPS.warm(g).catch(() => {});
  client.on('guildMemberRemove', (mem) => { Members.memberLeft(client, mem.guild.id, mem.id).catch((err) => console.error('[inhouse] member left', err)); });
  client.on('guildMemberAdd', (mem) => { Members.memberRejoined(client, mem.guild.id, mem.id).catch((err) => console.error('[inhouse] member rejoined', err)); });
  (async () => {
    for (const gid of store.guildIds()) {
      const data = Core.ih(gid);
      if (!Object.values(data.games ?? {}).some((g) => g?.queueChannelId)) continue;
      // Remember Discord usernames so old Overwatch records can be matched to registered players
      for (const [userId, p] of Object.entries(data.players)) {
        if (!p.username) p.username = (await client.users.fetch(userId).catch(() => null))?.username;
      }
      Legacy.importLegacy(gid);
      // ⭐ Everyone already registered gets their 500 Studiepoeng too
      let wallets = 0;
      for (const uid of Object.keys(data.players)) if (Economy.ensureWallet(gid, uid)) wallets++;
      if (wallets) { store.save(); console.log(`[inhouse] gave ${wallets} registered players their starting Studiepoeng`); }
      for (const game of Object.keys(GAMES)) if (data.games[game]?.leaderboardChannelId) Leaderboard.refreshLeaderboard(client, gid, game).catch(() => {});
      Lobby.refreshOngoing(client, gid).catch(() => {});
    }
  })().catch((err) => console.error('[inhouse] start-up', err));
  // League role icons → custom emojis on buttons, the queue list, lobbies and stats
  // Official Overwatch role icons are downloaded once (if missing), then all emojis are synced
  require('./roleicons').prepare().catch(() => {}).then(() => syncEmojis(client)).then(() => {
    // Role icons for every game: assets/emojis/<game>_<role>.png (e.g. lol_top.png, ow_tank.png, ow_fill.png)
    for (const g of Object.values(GAMES)) {
      for (const r of g.roles ?? []) r.emoji = emoji(`${g.key}_${r.id}`, r.emoji);
      if (g.fill) g.fill.emoji = emoji(`${g.key}_fill`, g.fill.emoji);
    }
    for (const g of Object.values(GAMES)) g.logo = emoji(`game_${g.key}`, g.emoji);
    for (const gid of store.guildIds()) {
      for (const game of Object.keys(GAMES)) {
        Panel.refreshPanel(client, gid, game).catch(() => {});
        if (Core.gameCfg(gid, game).leaderboardChannelId) Leaderboard.refreshLeaderboard(client, gid, game).catch(() => {});
      }
      Lobby.refreshOngoing(client, gid).catch(() => {});
    }
  }).catch((err) => console.error('[inhouse] emoji sync', err));
  // Re-arm ready checks that were running when the bot restarted
  for (const gid of store.guildIds()) {
    for (const [pid, rc] of Object.entries(Core.ih(gid).ready)) {
      if (!rc.game) continue;
      const left = Math.max(0, rc.expiresAt - Date.now());
      Core.readyTimers.set(pid, setTimeout(() => Queue.expireReady(client, gid, pid).catch((err) => console.error('[inhouse] ready check', err)), left + 500));
    }
  }
}

// ── Routing ─────────────────────────────────────────────────
async function onCommand(i) {
  if (i.commandName === 'stats') {
    const user = i.options.getUser('user') ?? i.user;
    return i.reply(Profile.statsMessage(i.guildId, user, Profile.statsGames(i.guildId, user.id)[0]));
  }
  if (i.commandName === 'studiepoeng') return Economy.onStudiepoeng(i);
  if (['settings', 'wrapped', 'duo', 'inhousesettings'].includes(i.commandName)) return Commands.onExtraCommand(i);
  if (i.commandName === 'profile') {
    const user = i.options.getUser('user') ?? i.user;
    const member = i.options.getMember?.('user') ?? (user.id === i.user.id ? i.member : null);
    return i.reply(Profile.profileMessage(i.guildId, user, member?.displayName));
  }
  if (i.commandName === 'win') {
    const data = Core.ih(i.guildId);
    const live = Object.values(data.matches).filter((m) => m.status === 'live');
    const num = i.options.getInteger('match');
    const m = (num && data.matches[num])
      || live.find((x) => [x.channels.lobby, ...(x.channels.text ?? []), ...(x.channels.voice ?? [])].includes(i.channelId))
      || live.find((x) => Results.inMatch(x, i.user.id));
    if (!m) return fail(i, 'I couldn\'t find your match. Use `/win` inside your match channel, or add the match number.');
    return Results.startVote(i, m);
  }
  if (i.commandName === 'leaderboard') {
    const season = i.options.getString?.('season')?.trim();
    if (season) { // 📚 an earlier season or all time
      const r = require('./history').boardFor(i.guildId, i.options.getString('game', true), season);
      if (r.error) return fail(i, r.error);
      return i.reply({ ...r, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    const lb = await Leaderboard.leaderboardMessage(i.client, i.guildId, i.options.getString('game', true));
    return i.reply({ ...lb, flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
  }
  return Staff.onStaff(i);
}

async function onModal(i) {
  const [, action, arg] = i.customId.split(':');
  if (action === 'reg' && GAMES[arg]) return Registration.onRegisterModal(i, arg);
  if (action === 'bet') return Economy.onBetModal(i, arg, i.customId.split(':')[3]);
  if (action === 'reportform') {
    const m = Core.ih(i.guildId).matches[arg];
    const tickets = require('../tickets');
    const type = require('../../config').tickets.types.find((t) => t.id === 'report');
    const who = i.fields.getSelectedUsers('who') ?? new Map();
    if (!who.size) return fail(i, 'Pick at least one player to report.');
    const evidence = i.fields.getTextInputValue('evidence')?.trim();
    if (!i.fields.getTextInputValue('what')?.trim()) return fail(i, 'Tell us what happened, so the board can help.');
    const answers = [
      { q: 'Reported player(s)', a: [...who.values()].map((u) => `<@${u.id}> (${u.tag})`).join('\n') },
      { q: 'Match', a: m ? `${GAMES[m.game].logo} ${GAMES[m.game].name} — match #${m.id}${m.map ? ` (${MAPS.mapLabel(m.map)})` : ''}` : `#${arg}` },
      { q: 'What happened?', a: i.fields.getTextInputValue('what').trim() },
    ];
    if (evidence) answers.push({ q: 'Clips / screenshots', a: evidence });
    return tickets.openTicket(i, type, answers);
  }
}

module.exports = {
  mvpDmMessage: Results.mvpDmMessage, castMvpVote: Results.castMvpVote,
  bountyPoster: Lobby.bountyPoster,
  __deleteLater: Core.deleteLater,
  memberLeft: Members.memberLeft, memberRejoined: Members.memberRejoined, leftSweep: Members.leftSweep, hasLeft: Members.hasLeft,
  name: 'inhouse',
  commands: [Commands.statsCommand, Commands.leaderboardCommand, Commands.profileCommand, Commands.winCommand, Staff.staffCommand, Commands.settingsCommand, Commands.wrappedCommand, Commands.duoCommand, Commands.inhouseSettingsCommand, Economy.studiepoengCommand],
  commandNames: ['stats', 'leaderboard', 'profile', 'win', 'inhouse', 'settings', 'wrapped', 'duo', 'inhousesettings', 'studiepoeng'],
  prefix: 'ih',
  onCommand, onButton: Buttons.onButton, onModal, tick: Scheduler.tick, init,
  // exported for tests
  panelPayload: Panel.panelPayload, riotTick: Riot.riotTick, playerHistory: Profile.playerHistory, wrappedMessage: Profile.wrappedMessage, predictionBoard: Economy.predictionBoard, postRecap: Queue.postRecap, sessionTick: Queue.sessionTick, duoRules: Duo.duoRules, askConfirm: Core.askConfirm, refreshOngoing: Lobby.refreshOngoing, matchEmbeds: Lobby.matchEmbeds, lobbyPayload: Lobby.lobbyPayload, doSub: Live.doSub, decideMvp: Results.decideMvp, leaderboardMessage: Leaderboard.leaderboardMessage, historyMessage: Results.historyMessage, voteMessage: Results.voteMessage, registrationLog: Registration.registrationLog, rankCheck: Registration.rankCheck, hallOfFame: Leaderboard.hallOfFame, weeklyMvpMessage: Leaderboard.weeklyMvpMessage, vetoMessage: Lobby.vetoMessage, profileMessage: Profile.profileMessage, duoCost: Profile.duoCost, teammateCounts: Profile.teammateCounts, postBackup: Core.postBackup, leaderboardEntries: Leaderboard.leaderboardEntries, ongoingMessage: Lobby.ongoingMessage, castVote: Results.castVote, startVote: Results.startVote, importLegacy: Legacy.importLegacy, mergeLegacy: Legacy.mergeLegacy, parseRankText: Registration.parseRankText, panelMessage: Panel.panelMessage, leaderboardEmbed: Leaderboard.leaderboardEmbed, matchEmbed: Lobby.matchEmbed, parseOpgg: Registration.parseOpgg, parseValTracker: Registration.parseValTracker, parseOwLink: Registration.parseOwLink, parseOwRank: Registration.parseOwRank, registrationModal: Registration.registrationModal, registrationPanel: Registration.registrationPanel, onRegisterModal: Registration.onRegisterModal, statsMessage: Profile.statsMessage, finalizeMatch: Results.finalizeMatch, createMatch: Matches.createMatch, sessionStarts: Queue.sessionStarts, runSchedules: Queue.runSchedules,
};

// Internals shared with the Studiepoeng market (shop.js) and End Season (season.js)
module.exports._ = { lobbyPayload: Lobby.lobbyPayload, afterCaptains: Lobby.afterCaptains, bountyCards: Lobby.bountyCards, refreshVeto: Lobby.refreshVeto, splitRealPlayers: Live.splitRealPlayers,
  ih: Core.ih, allMatches: Core.allMatches, archiveRecord: Core.archiveRecord, store, settings, GAMES, SP: Economy.SP, sp: Economy.sp, spNum: Economy.spNum, addSP: Economy.addSP, ledgerOf: Economy.ledgerOf, spLedger: Economy.ledger, balanceOf: Economy.balanceOf, ensureWallet: Economy.ensureWallet, isStaff: Core.isStaff, log: Core.log, audit: Core.audit, gameCfg: Core.gameCfg, statsOf: Core.statsOf, profileOf: Core.profileOf,
  accountName, hasLeft: Members.hasLeft, isDummy: Core.isDummy, wantsDm: Core.wantsDm, leaderboardEntries: Leaderboard.leaderboardEntries, wrappedMessage: Profile.wrappedMessage, hallOfFame: Leaderboard.hallOfFame, refreshLeaderboard: Leaderboard.refreshLeaderboard, refreshPanel: Panel.refreshPanel,
  postBackup: Core.postBackup, deleteLater: Core.deleteLater, spStats: Economy.spStats, richest: Economy.richest, hasAsset,
};