// Ending a match: winner vote, finalising (stats, rating, rewards — exactly once), MVP vote, cancelling, history post.

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');
const store = require('../../store');
const MAPS = require('./maps');
const { colors, inhouse: settings } = require('../../config');
const { ok, fail } = require('../../util/embeds');
const { GAMES, accountName } = require('./games');
const Core = require('./core');
const Duo = require('./duo');
const Economy = require('./economy');
const Leaderboard = require('./leaderboard');
const Live = require('./live');
const Lobby = require('./lobby');
const Matches = require('./matches');
const Members = require('./members');

// ── 🏅 MVP vote (on the match-history post, open for 30 minutes) ──
const MVP_MINUTES = 30;
function mvpRow(gid, m) {
  if (!m.mvp || m.mvp.decided) return null;
  const opts = m.teams.flat().filter((p) => !Members.hasLeft(gid, p.userId)).map((p) => {
    const prof = Core.profileOf(gid, p.userId, m.game);
    const team = m.teams[0].includes(p) ? '🔵' : '🔴';
    return { label: `${prof ? accountName(m.game, prof) : 'Player'}${p.role ? ` · ${Core.roleDef(m.game, p.role)?.label ?? p.role}` : ''}`.slice(0, 100), value: p.userId, emoji: team };
  });
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:mvp:${m.id}`)
    .setPlaceholder('🏅 Vote for the MVP (players of this match only)').addOptions(opts.slice(0, 25)));
}

/** 🏅 The MVP vote sent to each player by DM when a match ends. */
function mvpDmMessage(gid, m, uid) {
  const def = GAMES[m.game];
  const voted = m.mvp?.votes?.[uid];
  const e = new EmbedBuilder().setColor(0xf5c542)
    .setTitle(`🏅 ${def.logo} Who Was the MVP of Match #${m.id}?`)
    .setDescription(`GG! **${teamLabel(m, m.winner)}** won${m.map ? ` on **${MAPS.mapLabel(m.map)}**` : ''}.\n\n` +
      (m.mvp?.decided
        ? (m.mvp.winners?.length ? `🏅 **MVP:** ${m.mvp.winners.map((u) => `<@${u}>`).join(' & ')} (${m.mvp.top} vote${m.mvp.top > 1 ? 's' : ''})` : 'Nobody got any MVP votes this time.')
        : voted ? `✅ You voted for <@${voted}>. You can change it until <t:${Math.floor(m.mvp.closesAt / 1000)}:t>.` : `Pick the player who made the biggest difference. Voting closes <t:${Math.floor(m.mvp.closesAt / 1000)}:R>.`))
    .setFooter({ text: 'Turn these DMs off with /settings' });
  if (m.mvp?.decided || !m.mvp) return { embeds: [e], components: [], keepEmbeds: true, allowedMentions: { parse: [] } };
  const opts = m.teams.flat().filter((p) => p.userId !== uid && !Members.hasLeft(gid, p.userId)).map((p) => {
    const prof = Core.profileOf(gid, p.userId, m.game);
    const name = Core.isDummy(p.userId) ? `Dummy ${Number(p.userId.slice(-2))}` : prof ? accountName(m.game, prof) : 'Player';
    return { label: `${name}${p.role ? ` · ${Core.roleDef(m.game, p.role)?.label ?? p.role}` : ''}`.slice(0, 100), value: p.userId, emoji: m.teams[0].includes(p) ? '🔵' : '🔴', default: voted === p.userId };
  });
  return { embeds: [e], keepEmbeds: true, allowedMentions: { parse: [] },
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:dmmvp:${gid}:${m.id}`).setPlaceholder('🏅 Vote for the MVP').addOptions(opts.slice(0, 25)))] };
}

async function sendMvpDms(client, gid, m) {
  if (!m.mvp || m.test) return;
  m.mvp.dms ??= {};
  for (const p of m.teams.flat()) {
    if (!Core.wantsDm(gid, p.userId)) continue;
    const user = await client.users.fetch(p.userId).catch(() => null);
    const msg = await user?.send(mvpDmMessage(gid, m, p.userId)).catch(() => null);
    if (msg) m.mvp.dms[p.userId] = { channelId: msg.channelId, messageId: msg.id };
  }
  store.save();
}

/** One MVP vote (from the match history dropdown or a DM). */
async function castMvpVote(i, gid, m, target, fromDm) {
  if (!m?.mvp || m.mvp.decided) return fail(i, 'MVP voting for this match is closed.');
  if (!inMatch(m, i.user.id)) return fail(i, 'Only players from this match can vote for its MVP.');
  if (target === i.user.id) return fail(i, 'Nice try — you can\'t vote for yourself. 😄');
  m.mvp.votes[i.user.id] = target;
  if (m.test) for (const p of m.teams.flat()) if (Core.isDummy(p.userId) && p.userId !== target) m.mvp.votes[p.userId] = target;
  store.save();
  const realPlayers = m.teams.flat().filter((p) => !Core.isDummy(p.userId)).length;
  const realVotes = Object.keys(m.mvp.votes).filter((u) => !Core.isDummy(u)).length;
  if (fromDm) await i.update(mvpDmMessage(gid, m, i.user.id)).catch(() => {});
  else await i.reply({ embeds: [new EmbedBuilder().setColor(0xf5c542).setDescription(`🏅 You voted for <@${target}>. You can change your vote until it closes.`)], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  // Everyone voted → close right away
  if (realVotes >= realPlayers) return decideMvp(i.client, gid, m);
  if (!fromDm) { const dm = m.mvp.dms?.[i.user.id]; if (dm) { const ch = await i.client.channels.fetch(dm.channelId).catch(() => null); await ch?.messages.edit(dm.messageId, mvpDmMessage(gid, m, i.user.id)).catch(() => {}); } }
  return refreshHistory(i.client, gid, m);
}

function mvpField(m) {
  if (!m.mvp) return null;
  const n = Object.keys(m.mvp.votes).length;
  if (m.mvp.decided) {
    return { name: '🏅 MVP', value: m.mvp.winners?.length ? `${m.mvp.winners.map((u) => `<@${u}>`).join(' & ')} — ${m.mvp.top} vote${m.mvp.top > 1 ? 's' : ''}` : 'Not enough votes this time.' };
  }
  return { name: '🏅 MVP vote', value: `${n}/${m.teams.flat().length} players voted · closes <t:${Math.floor(m.mvp.closesAt / 1000)}:R>` };
}

async function refreshHistory(client, gid, m) {
  if (!m.historyMsg) return;
  const ch = await client.channels.fetch(m.historyMsg.channelId).catch(() => null);
  const p = historyMessage(gid, m);
  if (m.test) p.embeds[0].setTitle(`🧪 TEST (not recorded) · ${p.embeds[0].data.title}`);
  await ch?.messages.edit(m.historyMsg.messageId, p).catch(() => {});
}

/** Count the MVP votes: most votes wins (ties share it). Needs 2+ votes (1 in test matches). */
async function decideMvp(client, gid, m) {
  if (!m.mvp || m.mvp.decided) return;
  const counts = {};
  for (const target of Object.values(m.mvp.votes)) counts[target] = (counts[target] ?? 0) + 1;
  const top = Math.max(0, ...Object.values(counts));
  // Most votes wins — 1 vote is enough; a tie means a shared MVP
  const winners = top >= 1 ? Object.keys(counts).filter((u) => counts[u] === top) : [];
  Object.assign(m.mvp, { decided: true, winners, top });
  if (!m.test) {
    const stats = Core.statsOf(gid, m.game);
    for (const u of winners) {
      if (Core.isDummy(u)) continue;
      if (stats[u] && !m.casual) stats[u].mvps = (stats[u].mvps ?? 0) + 1;
      Economy.addSP(gid, u, settings.mvpSP ?? 10, 'MVP', `match:${m.id}`); // ⭐ +10 for MVP
    }
  }
  store.save();
  // Update the vote DMs with the result
  for (const [u, dm] of Object.entries(m.mvp.dms ?? {})) {
    const ch = await client.channels.fetch(dm.channelId).catch(() => null);
    await ch?.messages.edit(dm.messageId, mvpDmMessage(gid, m, u)).catch(() => {});
  }
  if (winners.length) Core.log(client, gid, `🏅 ${Core.gTag(m.game)} match **#${m.id}** MVP: ${winners.map((u) => `<@${u}>`).join(' & ')} (${top} votes)`);
  await refreshHistory(client, gid, m);
  if (!m.test && winners.length) Leaderboard.refreshLeaderboard(client, gid, m.game).catch(() => {});
}

const reportButton = (id) => new ButtonBuilder().setCustomId(`ih:report:${id}`).setLabel('Report a player').setEmoji('🚩').setStyle(ButtonStyle.Danger);

function reportModal(m) {
  const def = GAMES[m.game];
  return new ModalBuilder().setCustomId(`ih:reportform:${m.id}`).setTitle(`Report — ${def.short} match #${m.id}`).addLabelComponents(
    new LabelBuilder().setLabel('Who are you reporting?').setDescription('Pick the player(s) from the match')
      .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('who').setMinValues(1).setMaxValues(5).setRequired(true)),
    new LabelBuilder().setLabel('What happened?').setDescription('Be as specific as you can — when, what was said or done')
      .setTextInputComponent(new TextInputBuilder().setCustomId('what').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)),
    new LabelBuilder().setLabel('Clips or screenshots (optional)').setDescription('Links, or upload them in the ticket afterwards')
      .setTextInputComponent(new TextInputBuilder().setCustomId('evidence').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(300)),
  );
}

function teamMessage(gid, m, t, updated = false) {
  const mine = m.teams[t].map((p) => p.userId);
  const { lobby, voice } = m.channels;
  return {
    content: mine.map((u) => `<@${u}>`).join(' '),
    allowedMentions: { users: mine },
    embeds: [new EmbedBuilder().setColor(t ? colors.danger : colors.primary)
      .setTitle(`${updated ? '🔄 Updated — ' : ''}${teamLabel(m, t + 1)} — Match #${m.id}`)
      .setDescription(
        `Your team chat. Hop into <#${voice[t]}>!\n` +
        `👑 Captain: <@${m.captains[t]}>\n` +
        (m.map ? `🗺️ Map: **${MAPS.mapLabel(m.map)}**\n` : '') +
        (m.game === 'lol' && m.draft ? `🎯 Draft: your captain drafts in <#${lobby}> — come watch and help!\n` : '') +
        (m.game === 'lol' && !m.draft ? `🎯 Draft: ${t === 0 ? 'your captain creates the draft and shares the **Red** link in' : 'the Blue captain posts your **Red** draft link in'} <#${lobby}>\n` : '') +
        `📋 Lobby, both teams and result buttons: <#${lobby}>`)
      .addFields(
        { name: '🫂 Your team', value: Lobby.teamBlock(gid, m.game, m.teams[t], 'Your team on multi-op.gg') },
        { name: '⚔️ Opponents', value: Lobby.teamBlock(gid, m.game, m.teams[t ? 0 : 1], 'Opponents on multi-op.gg') },
      )],
  };
}

// ── Winner vote ─────────────────────────────────────────────
const VOTES_NEEDED = 6;
// 6 votes for a full 5v5; smaller lobbies need a simple majority
function votesNeeded(m) { return Math.min(VOTES_NEEDED, Math.floor(m.teams.flat().length / 2) + 1); }
// Teams are called Blue (team 1) and Red (team 2) in every game
const sideName = (t) => (t === 1 ? 'Blue' : 'Red');
const teamLabel = (m, t) => (t === 1 ? `🔵 Blue${m.game === 'lol' ? ' side' : ' team'}` : `🔴 Red${m.game === 'lol' ? ' side' : ' team'}`);
const inMatch = (m, userId) => m.teams.some((t) => t.some((p) => p.userId === userId));

function voteMessage(m) {
  const need = votesNeeded(m);
  const votes = Object.entries(m.vote?.votes ?? {});
  const forTeam = (t) => votes.filter(([, v]) => v === t).map(([u]) => u);
  const bar = (n) => '▰'.repeat(Math.min(n, need)) + '▱'.repeat(Math.max(0, need - n));
  const done = m.status !== 'live';
  const e = new EmbedBuilder()
    .setColor(done ? (m.winner === 1 ? 0x3b82f6 : 0xef4444) : colors.warning)
    .setTitle(done && m.status === 'done' ? `🏆 ${teamLabel(m, m.winner)} won Match #${m.id}!` : done ? `❌ Match #${m.id} was cancelled` : `🗳️ Who won Match #${m.id}?`)
    .setDescription(done ? 'Voting is closed.' : `Players in this match: press the team that **won**. **${need} votes** for the same team decide the result.\n-# You can change your vote until it's decided. Staff can override with \`/inhouse result\`.`)
    .addFields([1, 2].map((t) => ({
      name: `${teamLabel(m, t)} — ${forTeam(t).length}/${need}`,
      value: `\`${bar(forTeam(t).length)}\`\n${forTeam(t).map((u) => `<@${u}>`).join(' ') || '-# no votes yet'}`,
      inline: true,
    })));
  const row = new ActionRowBuilder().addComponents([1, 2].map((t) => new ButtonBuilder()
    .setCustomId(`ih:vote:${m.id}:${t}`).setLabel(`${sideName(t)} won`)
    .setEmoji(t === 1 ? '🔵' : '🔴').setStyle(t === 1 ? ButtonStyle.Primary : ButtonStyle.Danger).setDisabled(done)));
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

async function refreshVote(client, m) {
  if (!m.vote?.messageId) return;
  const ch = await client.channels.fetch(m.vote.channelId).catch(() => null);
  await ch?.messages.edit(m.vote.messageId, voteMessage(m)).catch(() => {});
}

/** Lobby button or /win: post the vote in the match lobby (or point to the one that's already running). */
async function startVote(i, m) {
  const gid = i.guildId;
  if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
  if (!inMatch(m, i.user.id) && !Core.isStaff(i.member, gid)) return fail(i, 'Only players in this match (or inhouse staff) can start the vote.');
  if (!Lobby.voteOpen(m) && !Core.isStaff(i.member, gid)) return fail(i, `Voting for the winner opens <t:${Math.floor(Lobby.voteOpensAt(m) / 1000)}:R> — go win that game first! 🎮`);
  if (!i.deferred && !i.replied) await i.deferReply({ flags: MessageFlags.Ephemeral });
  const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
  if (!lobby) return fail(i, 'I can\'t find this match\'s lobby channel. Staff can use `/inhouse result`.');
  if (m.vote?.messageId) {
    const old = await lobby.messages.fetch(m.vote.messageId).catch(() => null);
    if (old) return ok(i, `A vote is already running: ${old.url}`, '🗳️ Vote in progress');
  }
  if (m.vote) delete m.vote.messageId;
  const msg = await Lobby.postVotePanel(i.client, gid, m, i.user.id);
  if (!msg) return fail(i, `I can't post in ${lobby}.`);
  Core.log(i.client, gid, `🗳️ <@${i.user.id}> started the winner vote for ${Core.gTag(m.game)} match **#${m.id}**`);
  return ok(i, `Vote started in ${lobby}. **${votesNeeded(m)} votes** for one team decide the result.`, '🗳️ Vote started');
}

async function castVote(i, m, team) {
  if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
  if (!inMatch(m, i.user.id)) return fail(i, 'Only players in this match can vote. Staff can use `/inhouse result` instead.');
  m.vote ??= { votes: {}, channelId: i.channelId, messageId: i.message.id };
  const before = m.vote.votes[i.user.id];
  m.vote.votes[i.user.id] = team;
  store.save();
  const count = Object.values(m.vote.votes).filter((v) => v === team).length;
  const myTeam = m.teams.findIndex((t) => t.some((p) => p.userId === i.user.id)) + 1;
  if (before !== team) Core.log(i.client, i.guildId, `🗳️ <@${i.user.id}> (${sideName(myTeam)}) voted **${teamLabel(m, team)}** in match **#${m.id}**${before ? ' (changed vote)' : ''} — ${count}/${votesNeeded(m)}`);
  if (count >= votesNeeded(m)) {
    await i.deferUpdate();
    return finalizeMatch(i.client, i.guildId, m, team, null);
  }
  if (m.test && before !== team) dummyVotes(i.client, i.guildId, m, team);
  return i.update(voteMessage(m));
}

/** One player's stats line gets this match's result (used when a match ends and when staff correct a result). */
function addResult(s, m, p, won) {
  if (won) { s.w++; s.streak = s.streak > 0 ? s.streak + 1 : 1; } else { s.l++; s.streak = s.streak < 0 ? s.streak - 1 : -1; }
  s.best = Math.max(s.best ?? 0, s.streak);
  s.worstLoss = Math.max(s.worstLoss ?? 0, -s.streak);
  s.first ??= m.endedAt;
  s.last = m.endedAt;
  if (p.role) { s.roles ??= {}; s.roles[p.role] = (s.roles[p.role] ?? 0) + 1; }
  s.recent = [{ id: m.id, won, role: p.role ?? null, map: m.map ?? null, at: m.endedAt }, ...(s.recent ?? [])].slice(0, 10);
}
/** How much each team's hidden rating moves for this winner (Elo-style). */
function learnDeltas(m, winner) {
  const avg = m.teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0) / Math.max(1, t.length));
  const expect1 = 1 / (1 + 10 ** ((avg[1] - avg[0]) / 400));
  return [0, 1].map((t) => Math.round((settings.learnK ?? 40) * ((winner === t + 1 ? 1 : 0) - (t === 0 ? expect1 : 1 - expect1))));
}
const clampLearned = (n) => { const limit = settings.learnCap ?? 600; return Math.max(-limit, Math.min(limit, n)); };

async function finalizeMatch(client, gid, m, winner, byUserId = null) {
  if (m.status !== 'live') return;
  m.status = 'done';
  require('./mapveto').ended(m); // stop the veto clock, tell open veto pages
  m.winner = winner;
  m.endedAt = Date.now();
  m.reportedBy = byUserId;
  if (m.test) return finalizeTestMatch(client, gid, m, winner, byUserId);
  // Everything below up to store.save() happens in one go (no waiting), so it's saved all together or not at
  // all: a crash can never pay out half a match. The status check above makes a second call do nothing.
  const stats0 = Core.statsOf(gid, m.game);
  m.settlement = { // what each player had before this result — lets staff correct a wrong result exactly
    at: Date.now(),
    stats: Object.fromEntries(m.teams.flat().map((p) => [p.userId, stats0[p.userId] ? JSON.parse(JSON.stringify(stats0[p.userId])) : null])),
    learned: Object.fromEntries(m.teams.flat().map((p) => [p.userId, Core.profileOf(gid, p.userId, m.game)?.learned ?? 0])),
    bestWin: Object.fromEntries(Object.keys(m.bets ?? {}).map((u) => [u, Core.ih(gid).players[u]?.spStats?.bestWin ?? 0])),
  };
  m.bountyClaims = (m.bounties ?? []).filter((b) => !m.teams[winner - 1].some((p) => p.userId === b.userId) && m.teams.flat().some((p) => p.userId === b.userId))
    .map((b) => ({ ...b, by: winner }));
  Economy.scorePredictions(gid, m);
  Economy.settleBets(gid, m); // ⭐ bets pay out
  Economy.payBounties(gid, m); // ⭐ bounty hunters get paid
  const stats = Core.statsOf(gid, m.game);
  if (!m.casual) { // 🌙 offseason games don't touch the leaderboard or the hidden rating
    m.teams.forEach((team, idx) => {
      for (const p of team) addResult((stats[p.userId] ??= { w: 0, l: 0, streak: 0 }), m, p, idx + 1 === winner);
    });
  }
  // Hidden rating learns from the result (Elo-style): beating a stronger team moves you more
  m.learnDelta = m.casual ? [0, 0] : learnDeltas(m, winner);
  m.teams.forEach((team, t) => {
    for (const p of team) {
      const prof = Core.profileOf(gid, p.userId, m.game);
      if (prof) prof.learned = clampLearned((prof.learned ?? 0) + m.learnDelta[t]);
    }
  });
  // ⭐ +20 Studiepoeng to everyone who played (here, together with the stats — not after the Discord posts)
  for (const p of m.teams.flat()) if (!Core.isDummy(p.userId)) Economy.addSP(gid, p.userId, settings.matchSP ?? 20, 'played a match', `match:${m.id}`);
  m.deleteAt = Date.now() + settings.deleteChannelsAfterMinutes * 60_000;
  store.save();
  Matches.scheduleCleanup(client, gid, m);

  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
  await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🏆 ${teamLabel(m, winner)} wins Match #${m.id}!`)
    .setDescription(`GG everyone! ${byUserId ? `Result set by <@${byUserId}>.` : `Decided by **${votesNeeded(m)} player votes**.`}` +
      (m.bountyClaims.length ? `\n💰 **Bounty claimed!** ${m.bountyClaims.map((b) => `<@${b.userId}>'s ${b.streak}-win streak is over (${teamLabel(m, b.by)} +${Economy.sp(b.share)} each)`).join(' · ')}` : '') +
      (m.betResult ? `\n🔮 ${Economy.sp(m.betResult.pot)} in bets paid out${m.betResult.results[0]?.profit > 0 ? ` · biggest win <@${m.betResult.results[0].u}> **+${Economy.spNum(m.betResult.results[0].profit)}**` : ''}` : '') +
      `\nThese channels close <t:${Math.floor(m.deleteAt / 1000)}:R>.\n\n🔁 **Runback?** If all ${m.teams.flat().length} players press the button, the same teams play again with sides swapped.`)],
    components: [Duo.runbackRow(m)], keepEmbeds: true, allowedMentions: { parse: [] } }).catch(() => {});
  Economy.refreshPredictionBoard(client, gid).catch(() => {});
  await refreshVote(client, m);
  Lobby.refreshOngoing(client, gid).catch(() => {});
  Core.log(client, gid, `🏆 ${Core.gTag(m.game)} match **#${m.id}**: **${teamLabel(m, winner)}** won — ${byUserId ? `set by <@${byUserId}>` : 'decided by player vote'} • ${Math.round((m.endedAt - m.createdAt) / 60000)} min • hidden rating ${m.learnDelta.map((d) => `${d > 0 ? '+' : ''}${d}`).join(' / ')}`);

  const cfg = Core.gameCfg(gid, m.game);
  await Leaderboard.refreshLeaderboard(client, gid, m.game);
  await Live.closeSubRequest(client, gid, m);
  const histCh = cfg.historyChannelId ? await client.channels.fetch(cfg.historyChannelId).catch(() => null) : null;
  m.mvp = histCh ? { votes: {}, closesAt: Date.now() + MVP_MINUTES * 60_000 } : null; // MVP votes live on the history post (and in DMs)
  const hm = await histCh?.send(historyMessage(gid, m)).catch(() => null);
  if (hm) m.historyMsg = { channelId: histCh.id, messageId: hm.id };
  else m.mvp = null;
  store.save();
  sendMvpDms(client, gid, m).catch((err) => console.error('[inhouse] MVP DMs', err));
  // 💀 Bounty claimed → crossed-out profile pictures in match history (or the lobby if there's none)
  if (m.bountyClaims?.length) {
    const where = histCh ?? lobby;
    await where?.send(await Economy.claimedPoster(client, gid, m)).catch((err) => console.error('[inhouse] claimed poster', err));
  }
}

async function finalizeTestMatch(client, gid, m, winner, byUserId) {
  m.learnDelta = [0, 0];
  Economy.refundBets(gid, m); // test matches never cost Studiepoeng
  m.deleteAt = Date.now() + settings.deleteChannelsAfterMinutes * 60_000;
  store.save();
  Matches.scheduleCleanup(client, gid, m);
  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
  await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🧪 Test result: ${teamLabel(m, winner)} wins Match #${m.id}`)
    .setDescription(`${byUserId ? `Set by <@${byUserId}>.` : `Decided by **${votesNeeded(m)} votes**.`} Nothing was recorded — no stats, no leaderboard, no rating changes.\nThe match-history post was sent to the staff log channel. These channels close <t:${Math.floor(m.deleteAt / 1000)}:R>.\n\n🔁 Try **Runback** — the dummies vote yes as soon as a real player does.`)],
    components: [Duo.runbackRow(m)], keepEmbeds: true }).catch(() => {});
  await refreshVote(client, m);
  Lobby.refreshOngoing(client, gid).catch(() => {});
  // Show what the real match-history post would look like — in the staff log, not the public channel
  await Live.closeSubRequest(client, gid, m);
  m.mvp = { votes: {}, closesAt: Date.now() + MVP_MINUTES * 60_000 };
  const preview = historyMessage(gid, m);
  preview.embeds[0].setTitle(`🧪 TEST (not recorded) · ${preview.embeds[0].data.title}`);
  const logId = Core.ih(gid).logChannelId;
  const ch = logId ? await client.channels.fetch(logId).catch(() => null) : lobby;
  const pm = await ch?.send(preview).catch(() => null);
  if (pm) m.historyMsg = { channelId: ch.id, messageId: pm.id }; else m.mvp = null;
  store.save();
  removeIdleDummies(gid);
}

/** Dummies that aren't queued, in a ready check or in a live match are deleted. */
function removeIdleDummies(gid) {
  const data = Core.ih(gid);
  const busy = new Set([
    ...Object.values(data.queues).flat().map((e) => e.userId),
    ...Object.values(data.ready).flatMap((rc) => rc.entries.map((e) => e.userId)),
    ...Object.values(data.matches).filter((m) => m.status === 'live').flatMap((m) => m.teams.flat().map((p) => p.userId)),
  ]);
  for (const id of Object.keys(data.players)) if (Core.isDummy(id) && !busy.has(id)) delete data.players[id];
  for (const g of Object.keys(data.stats)) for (const id of Object.keys(data.stats[g] ?? {})) if (Core.isDummy(id)) delete data.stats[g][id];
  store.save();
}

/** Dummy captains ban a random map after a short pause. */
function autoVeto(client, gid, m) {
  if (!m.test || !m.veto || m.map || m.status !== 'live') return;
  const captain = m.captains[m.veto.turn % 2];
  if (!Core.isDummy(captain)) return;
  setTimeout(async () => {
    try {
      if (m.map || m.status !== 'live' || m.captains[m.veto.turn % 2] !== captain) return;
      const left = m.veto.pool.filter((x) => !m.veto.banned.includes(x));
      m.veto.banned.push(left[Math.floor(Math.random() * left.length)]);
      m.veto.turn++;
      const rest = m.veto.pool.filter((x) => !m.veto.banned.includes(x));
      if (rest.length === 1) m.map = rest[0];
      store.save();
      const ch = await client.channels.fetch(m.veto.channelId ?? m.channels.lobby).catch(() => null);
      await ch?.messages.edit(m.veto.messageId, Lobby.vetoMessage(m)).catch(() => {});
      if (m.map) {
        await ch?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
        Lobby.refreshOngoing(client, gid).catch(() => {});
      } else autoVeto(client, gid, m);
    } catch (err) { console.error('[inhouse] test veto', err); }
  }, 1500);
}

/** In a test match, dummies follow the real player's vote one by one (so you can watch the counter). */
function dummyVotes(client, gid, m, team) {
  const dummies = m.teams.flat().map((p) => p.userId).filter((u) => Core.isDummy(u) && m.vote?.votes?.[u] !== team);
  dummies.forEach((u, k) => setTimeout(async () => {
    try {
      if (m.status !== 'live' || !m.vote) return;
      m.vote.votes[u] = team;
      store.save();
      const count = Object.values(m.vote.votes).filter((v) => v === team).length;
      if (count >= votesNeeded(m)) return finalizeMatch(client, gid, m, team, null);
      await refreshVote(client, m);
    } catch (err) { console.error('[inhouse] test vote', err); }
  }, 900 * (k + 1)));
}

// Match history post: team list, then a Victory / Defeat card (classic embed, like the old bot)
function historyMessage(gid, m) {
  const def = GAMES[m.game];
  const cfg = Core.gameCfg(gid, m.game);
  const stats = Core.statsOf(gid, m.game);
  // League: team 1 = blue side, team 2 = red side
  const side = (idx) => (idx === 0 ? { dot: '🔵', name: 'Blue Team' } : { dot: '🔴', name: 'Red Team' });
  const roleOrder = (def.roles ?? []).map((r) => r.id);
  const sorted = (team) => team.slice().sort((a, b) => (roleOrder.indexOf(a.role) + 1 || 99) - (roleOrder.indexOf(b.role) + 1 || 99));
  const line = (p) => {
    const r = (def.roles ?? []).find((x) => x.id === p.role);
    const s = stats[p.userId] ?? { w: 0, l: 0, streak: 0 };
    const st = s.streak >= 3 ? ` 🔥${s.streak}` : s.streak <= -3 ? ` 🧊${-s.streak}` : '';
    if (Members.hasLeft(gid, p.userId)) return `${r?.emoji ?? def.logo} 👻 *Former member*`;
    return `${r?.emoji ?? def.logo} <@${p.userId}> **(${s.w}W ${s.l}L)**${st}`;
  };
  const win = m.winner - 1;
  const lose = 1 - win;
  const mins = Math.round((m.endedAt - m.createdAt) / 60000);
  const content = [1, 0].map((idx) => `${side(idx).dot} ${side(idx).name}: ${m.teams[idx].map((p) => (Members.hasLeft(gid, p.userId) ? '👻 *Former member*' : `<@${p.userId}>`)).join(', ')}`).join('\n');
  const e = new EmbedBuilder()
    .setColor(win === 0 ? 0x3b82f6 : 0xef4444)
    .setTitle(`Game concluded!  (${def.name}${m.casual ? ' · Offseason' : ''})`)
    .setDescription(`Game **#${m.id}** was concluded${cfg.queueChannelId ? ` in <#${cfg.queueChannelId}>` : ''}!\n` +
      `-# ${side(win).dot} ${side(win).name} won${m.map ? ` • 🗺️ ${MAPS.mapLabel(m.map)}` : ''} • ⏱️ ${mins} min`)
    .addFields(
      { name: 'Victory', value: sorted(m.teams[win]).map(line).join('\n') || '—', inline: true },
      { name: 'Defeat', value: sorted(m.teams[lose]).map(line).join('\n') || '—', inline: true },
    )
    .setTimestamp(m.endedAt);
  const row = new ActionRowBuilder();
  if (cfg.leaderboardChannelId && cfg.leaderboardMessageId) {
    row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Leaderboard').setEmoji('🏆')
      .setURL(`https://discord.com/channels/${gid}/${cfg.leaderboardChannelId}/${cfg.leaderboardMessageId}`));
  }
  row.addComponents(reportButton(m.id));
  e.setThumbnail(Lobby.PLAIN.url);
  if (m.bountyClaims?.length) e.addFields({ name: '💰 Bounty claimed', value: m.bountyClaims.map((b) => `${teamLabel(m, b.by)} ended <@${b.userId}>'s **${b.streak}-win** streak${b.worth ? ` · ${Economy.sp(b.worth)} (+${Economy.spNum(b.share)} each)` : ''}`).join('\n') });
  const np = Object.keys(m.predictions ?? {}).length;
  if (np) e.addFields({ name: '🔮 Predictions', value: `${m.predRight ?? 0}/${np} spectators called it${m.betResult?.pot ? ` · ${Economy.sp(m.betResult.pot)} pot${m.betResult.results[0]?.profit > 0 ? ` · <@${m.betResult.results[0].u}> won **+${Economy.spNum(m.betResult.results[0].profit)}**` : ''}` : ''}` });
  const mf = mvpField(m);
  if (mf) e.addFields(mf);
  const fix = m.corrections?.at(-1);
  if (fix) e.addFields({ name: '🛠️ Result corrected by staff', value: `${teamLabel(m, fix.to)} won (first recorded as ${sideName(fix.from)}) · <t:${Math.floor(fix.at / 1000)}:R>${fix.reason ? `\n-# ${fix.reason.slice(0, 200)}` : ''}` });
  return { content, embeds: [e], components: [mvpRow(gid, m), row].filter(Boolean), keepEmbeds: true, allowedMentions: { parse: [] } };
}

async function cancelMatch(client, gid, m, byUserId) {
  if (m.status !== 'live') return;
  m.status = 'cancelled';
  require('./mapveto').ended(m);
  Economy.refundBets(gid, m); // everyone gets their bet back
  m.deleteAt = Date.now() + 15_000;
  store.save();
  Matches.scheduleCleanup(client, gid, m);
  if (m.test) removeIdleDummies(gid);
  await Live.closeSubRequest(client, gid, m);
  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
  const by = byUserId ? `by <@${byUserId}>` : 'automatically (no result after 5 hours)';
  await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`❌ Match cancelled ${by}. Channels close in a few seconds.`)] }).catch(() => {});
  Core.log(client, gid, `🚫 ${Core.gTag(m.game)} match **#${m.id}** cancelled ${by} (no stats recorded)`);
  await refreshVote(client, m);
  Lobby.refreshOngoing(client, gid).catch(() => {});
}

Object.assign(module.exports, {
  MVP_MINUTES, mvpRow, mvpDmMessage, sendMvpDms, castMvpVote, mvpField, refreshHistory, decideMvp, reportButton, reportModal, teamMessage, VOTES_NEEDED, votesNeeded, sideName, teamLabel, inMatch, voteMessage, refreshVote, startVote, castVote, finalizeMatch, finalizeTestMatch, removeIdleDummies, autoVeto, dummyVotes, historyMessage, cancelMatch, addResult, learnDeltas, clampLearned,
});
