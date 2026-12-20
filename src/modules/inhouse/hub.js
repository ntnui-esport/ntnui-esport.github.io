// ─── 🏠 My Inhouse (2.0) ─────────────────────────────────────
// One private screen per member that brings together what used to be spread over several buttons and commands:
// registrations and game accounts, where you are in a queue (and why you can't join one), your current match,
// leaderboard positions, your Studiepoeng with recent transactions, and shortcuts to stats, preferences and the market.
// Read-only: it never changes anything. Opened with the 🏠 My Inhouse button on the queue and registration panels.
// It never guesses queue times: it shows how many are waiting and when a queue opens, nothing more.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const ui = require('../../util/ui');
const Core = require('./core');
const { GAMES, rankText } = require('./games');

const safe = (fn, d = null) => { try { return fn(); } catch { return d; } };

function hubMessage(gid, user) {
  const data = Core.ih(gid);
  const uid = user.id;
  const player = data.players?.[uid];
  const lines = [];
  if (player?.banned) lines.push(`⛔ **You're banned from inhouses.**${player.banReason ? ` Reason: ${player.banReason}` : ''} Open a ticket if you think this is wrong.`, '');
  // current match first: it's what matters most when you have one
  const live = Object.values(data.matches ?? {}).find((m) => m.status === 'live' && (m.teams ?? []).some((t) => t.some((p) => p.userId === uid)));
  if (live) lines.push(`⚔️ **You're in match #${live.id}** (${GAMES[live.game]?.name ?? live.game})${live.channels?.lobby ? `: teams and links in <#${live.channels.lobby}>` : ''}.`, '');
  const LB = safe(() => require('./leaderboard'));
  for (const [k, def] of Object.entries(GAMES)) {
    const cfg = data.games?.[k];
    const prof = Core.profileOf(gid, uid, k);
    const q = Core.queueOf(gid, k);
    const pos = q.findIndex((e) => e.userId === uid);
    const bits = [];
    bits.push(prof ? `✅ ${safe(() => rankText(k, prof)) ?? 'registered'}` : '⚪ not registered');
    if (cfg?.queueChannelId) {
      if (pos >= 0) bits.push(`🟢 **in the queue** (#${pos + 1} of ${q.length}${q[pos].role ? `, ${q[pos].role}` : ''})`);
      else if (!cfg.open) { const next = safe(() => require('./queue').nextSessionText(cfg.schedule)); bits.push(`🔒 queue closed${next ? ` · ${next}` : ''}`); }
      else bits.push(`queue open · ${q.length} waiting${!prof ? ' · register to join' : player?.banned ? ' · you can\'t join (banned)' : live ? ' · you can\'t join while in a match' : ''}`);
    }
    const st = Core.statsOf(gid, k)[uid];
    if (st && st.w + st.l) {
      const list = safe(() => LB.leaderboardEntries(gid, k), []);
      const at = list.findIndex((e) => e.userId === uid);
      bits.push(`${st.w}W ${st.l}L${at >= 0 ? ` · #${at + 1} of ${list.length} on the leaderboard${list[at].ranked ? '' : ' (not ranked yet)'}` : ''}${st.streak ? ` · ${st.streak > 0 ? '🔥' : '🧊'} ${Math.abs(st.streak)}` : ''}`);
    }
    lines.push(`${def.logo ?? ''} **${def.name}**\n${bits.join(' · ')}`);
  }
  const bal = safe(() => require('./economy').balanceOf(gid, uid));
  if (bal !== null && bal !== undefined) {
    const recent = safe(() => require('./economy').ledgerOf(gid, uid, 3), []);
    lines.push('', `⭐ **${ui.num(bal)} Studiepoeng**${recent.length ? `\n-# Recent: ${recent.map((x) => `${x.n > 0 ? '+' : ''}${x.n} ${x.why ?? ''}`.trim()).join(' · ')}` : ''}`);
  }
  if (!Object.keys(GAMES).some((k) => Core.profileOf(gid, uid, k))) lines.push('', '👋 **New here?** Register a game below (takes a minute), then join the queue when it opens. In-houses are free for everyone in the Discord.');
  const shop = data.shop;
  const rows = [
    new ActionRowBuilder().addComponents(...Object.values(GAMES).slice(0, 4).map((g) => new ButtonBuilder().setCustomId(`ih:regbtn:${g.key}`).setLabel(Core.profileOf(gid, uid, g.key) ? `Update ${g.short ?? g.name}` : `Register ${g.short ?? g.name}`).setEmoji(g.logo).setStyle(Core.profileOf(gid, uid, g.key) ? ButtonStyle.Secondary : ButtonStyle.Success))),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ih:mystats').setLabel('My Stats & History').setEmoji('📊').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('cp:prefs').setLabel('My Preferences').setEmoji('🎛️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('ih:hub').setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
      ...(shop?.channelId && shop?.messageId ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${gid}/${shop.channelId}/${shop.messageId}`).setLabel('Studiepoeng Market').setEmoji('🛒')] : []),
      ...(live?.channels?.lobby ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${gid}/${live.channels.lobby}`).setLabel(`Match #${live.id}`).setEmoji('⚔️')] : [])),
  ];
  return { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '🏠 My Inhouse', lines, note: 'Only you can see this. Join or leave a queue with the buttons on the queue panel. /profile, /leaderboard and /studiepoeng show more.' })],
    components: rows };
}

module.exports = { hubMessage };
