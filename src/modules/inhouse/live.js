// Changing a live match: sub requests, subs, swaps and rebalancing.

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, OverwriteType } = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { GAMES, rating } = require('./games');
const Core = require('./core');
const Lobby = require('./lobby');
const Panel = require('./panel');
const Queue = require('./queue');
const Results = require('./results');

// ── 🆘 Request a sub ────────────────────────────────────────
/** Swap a player out for someone new. Returns { error } or { t, role }. Shared by /inhouse sub and the sub button. */
async function doSub(client, gid, m, outId, inId, note, opts = {}) {
  const data = Core.ih(gid);
  const mdef = GAMES[m.game];
  const t = m.teams.findIndex((team) => team.some((p) => p.userId === outId));
  if (t < 0) return { error: `<@${outId}> isn't in match #${m.id}.` };
  if (Results.inMatch(m, inId)) return { error: `<@${inId}> is already in this match.` };
  const prof = Core.profileOf(gid, inId, m.game);
  if (!prof) return { error: `<@${inId}> isn't registered for ${mdef.name}.` };
  if (data.players[inId]?.banned) return { error: `<@${inId}> is banned from inhouses.` };
  if (Core.liveMatchOf(gid, inId)) return { error: `<@${inId}> is already playing another match.` };
  const pend = Core.pendingOf(gid, inId);
  if (pend) await Queue.failReadyCheck(client, gid, pend[0], [inId], 'was subbed into a match');
  for (const g of Object.keys(GAMES)) data.queues[g] = Core.queueOf(gid, g).filter((e) => e.userId !== inId);
  const slot = m.teams[t].find((p) => p.userId === outId);
  Object.assign(slot, { userId: inId, rating: rating(m.game, prof, slot.role ?? undefined), filled: false, sub: true });
  recalcMatch(m);
  const role = slot.role ? ` as ${Core.roleLabel(m.game, slot.role)}` : '';
  store.save();
  // The sub itself is done now. Posting the updates can't turn it into an error for the player.
  const announce = async () => {
    try {
      await announceMatchChange(client, gid, m, `🔄 **Sub:** <@${outId}> ➜ <@${inId}> (${Results.sideName(t + 1)}${role})${note ? ` — ${note}` : ''}`, [inId], [outId]);
      for (const g of Object.keys(GAMES)) await Panel.refreshPanel(client, gid, g);
    } catch (err) { console.error('[inhouse] sub announce', err); }
  };
  if (!opts.quiet) await announce();
  return { t, role, announce };
}

function subRequestMessage(gid, m, state = 'open', volunteer = null) {
  const def = GAMES[m.game];
  const out = m.subReq.outId;
  const t = m.teams.findIndex((team) => team.some((p) => p.userId === out));
  const slot = t >= 0 ? m.teams[t].find((p) => p.userId === out) : null;
  const avg = Math.round(m.totals[Math.max(0, t)] / def.teamSize);
  const e = new EmbedBuilder()
    .setColor(state === 'open' ? colors.warning : state === 'filled' ? colors.success : colors.muted)
    .setTitle(state === 'open' ? `🆘 Sub needed — ${def.name} Match #${m.id}` : state === 'filled' ? `✅ Sub found — Match #${m.id}` : `Sub request closed — Match #${m.id}`)
    .setDescription(state === 'open'
      ? `A player isn't showing up. Can you jump in?\n\n**Team:** ${Results.teamLabel(m, t + 1)}${slot?.role ? `\n**Role:** ${Core.roleLabel(m.game, slot.role)}` : ''}\n**Team's average rating:** ${avg}\n\nPress **🙋 I can sub** — the first registered player gets the spot and is added to the match straight away.`
      : state === 'filled' ? `<@${volunteer}> is subbing in. Thank you! 💜` : 'The match has ended or the request was cancelled.');
  const components = state === 'open' ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ih:subvol:${m.id}`).setLabel('I can sub').setEmoji('🙋').setStyle(ButtonStyle.Success))] : [];
  return { embeds: [e], components };
}

/** Close an open sub request message (match over / filled). */
async function closeSubRequest(client, gid, m) {
  if (!m.subReq) return;
  const req = m.subReq;
  m.subReq = null;
  store.save();
  // Gone from the queue channel as soon as it's done
  const ch = await client.channels.fetch(req.channelId).catch(() => null);
  await ch?.messages.delete(req.messageId).catch(() => {});
}

// ── Fixing a live match: sub, swap, rebalance ───────────────
/** After a sub/swap/rebalance: a captain who's still on that team stays captain, otherwise the best candidate
 *  (real people first, "never" skipped, "want" first, then who captained least recently — see captains.js). */
function pickCaptains(teams, current = [], gid = null, game = null) {
  if (gid && game) return require('./captains').keepOrPick(gid, game, teams, current);
  return teams.map((t, k) => {
    const real = t.filter((p) => !Core.isDummy(p.userId));
    const options = real.length ? real : t;
    return options.some((p) => p.userId === current[k]) ? current[k] : options[Math.floor(Math.random() * options.length)].userId;
  });
}
/** Test matches with dummies: if all real players landed on one team, move one real player across
 *  (swapped with a dummy, same role if possible) so both teams get a real captain. */
function splitRealPlayers(teams) {
  const real = teams.map((t) => t.filter((p) => !Core.isDummy(p.userId)));
  const full = real.findIndex((r) => r.length >= 2);
  const empty = real.findIndex((r) => r.length === 0);
  if (full < 0 || empty < 0) return false;
  const mover = real[full][real[full].length - 1];
  const dummies = teams[empty].filter((p) => Core.isDummy(p.userId));
  const swap = dummies.find((p) => p.role === mover.role) ?? dummies[0];
  if (!swap) return false;
  teams[full][teams[full].indexOf(mover)] = swap;
  teams[empty][teams[empty].indexOf(swap)] = mover;
  return true;
}
function recalcMatch(m) {
  m.totals = m.teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0));
  if (m.mm) m.mm.changes = (m.mm.changes ?? 0) + 1; // teams changed after matchmaking (sub / swap / rebalance)
  m.captains = pickCaptains(m.teams, m.captains, m.gid, m.game);
  m.lobby.hostId = m.captains[0];
  m.reports = { 1: null, 2: null };
}

/** Give the current players access to the right channels, and take it away from anyone removed. */
async function syncMatchAccess(client, gid, m, removed = []) {
  // Team roles: just move the roles around (the channels are set up for the roles already)
  if (m.roleIds?.length === 2) {
    const guild = await client.guilds.fetch(gid).catch(() => null);
    if (!guild) return;
    for (const [t, team] of m.teams.entries()) {
      for (const p of team) {
        if (Core.isDummy(p.userId)) continue;
        const mem = await guild.members.fetch(p.userId).catch(() => null);
        if (!mem) continue;
        if (!mem.roles.cache.has(m.roleIds[t])) await mem.roles.add(m.roleIds[t]).catch(() => {});
        if (mem.roles.cache.has(m.roleIds[1 - t])) await mem.roles.remove(m.roleIds[1 - t]).catch(() => {});
      }
    }
    for (const u of removed.filter((x) => !Core.isDummy(x))) {
      const mem = await guild.members.fetch(u).catch(() => null);
      await mem?.roles.remove(m.roleIds).catch(() => {});
    }
    return;
  }
  // Older matches / no Manage Roles: per-person permissions

  const textAllow = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, EmbedLinks: true, AttachFiles: true };
  const voiceAllow = { ViewChannel: true, Connect: true, Speak: true, UseVAD: true, Stream: true };
  const member = { type: OverwriteType.Member };
  const fetch = (id) => (id ? client.channels.fetch(id).catch(() => null) : null);
  const everyone = m.teams.flat().map((p) => p.userId).filter((u) => !Core.isDummy(u));
  removed = removed.filter((u) => !Core.isDummy(u));
  const lobby = await fetch(m.channels.lobby);
  for (const u of removed) await lobby?.permissionOverwrites.delete(u).catch(() => {});
  for (const u of everyone) await lobby?.permissionOverwrites.edit(u, textAllow, member).catch(() => {});
  for (const t of [0, 1]) {
    const [text, voice] = [await fetch(m.channels.text?.[t]), await fetch(m.channels.voice?.[t])];
    const mine = m.teams[t].map((p) => p.userId);
    for (const u of [...everyone, ...removed]) {
      if (mine.includes(u)) {
        await text?.permissionOverwrites.edit(u, textAllow, member).catch(() => {});
        await voice?.permissionOverwrites.edit(u, voiceAllow, member).catch(() => {});
      } else {
        await text?.permissionOverwrites.delete(u).catch(() => {});
        await voice?.permissionOverwrites.delete(u).catch(() => {});
      }
    }
  }
}

/** Move everyone who's in a match voice channel into the right one; removed players go to the waiting room. */
async function fixVoice(client, gid, m, removed = []) {
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild || !m.channels.voice) return;
  const waiting = Core.gameCfg(gid, m.game).waitingVoiceId;
  for (const [t, team] of m.teams.entries()) {
    for (const p of team) {
      const mem = await guild.members.fetch(p.userId).catch(() => null);
      const at = mem?.voice?.channelId;
      if (at && (m.channels.voice.includes(at) || at === waiting) && at !== m.channels.voice[t]) await mem.voice.setChannel(m.channels.voice[t]).catch(() => {});
    }
  }
  for (const u of removed) {
    const mem = await guild.members.fetch(u).catch(() => null);
    if (m.channels.voice.includes(mem?.voice?.channelId)) await mem.voice.setChannel(waiting ?? null).catch(() => {});
  }
}

async function announceMatchChange(client, gid, m, note, pingIds = [], removed = []) {
  if (m.vote) m.vote.votes = {};
  Core.log(client, gid, `🛠️ ${Core.gTag(m.game)} match **#${m.id}**: ${note}`);
  store.save();
  await Results.refreshVote(client, m);
  Lobby.refreshOngoing(client, gid).catch(() => {});
  await syncMatchAccess(client, gid, m, removed);
  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
  await lobby?.send({
    content: pingIds.map((u) => `<@${u}>`).join(' ') || undefined,
    allowedMentions: { users: pingIds },
    embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🔄 Teams updated').setDescription(`${note}\n\nThe team list above has been updated. Any votes so far were reset.`)],
  }).catch(() => {});
  for (const [t, cid] of (m.channels.text ?? []).entries()) { // only matches made before the shared-lobby update
    const ch = await client.channels.fetch(cid).catch(() => null);
    await ch?.send(Results.teamMessage(gid, m, t, true)).catch(() => {});
  }
  await fixVoice(client, gid, m, removed);
}

Object.assign(module.exports, {
  doSub, subRequestMessage, closeSubRequest, pickCaptains, splitRealPlayers, recalcMatch, syncMatchAccess, fixVoice, announceMatchChange,
});
