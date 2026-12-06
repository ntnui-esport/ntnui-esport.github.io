// Match lobby presentation: lobby cards, #ongoing-matches, spectating, result buttons, map veto (Discord), bounty cards.

const {
  ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits: P, MessageFlags, OverwriteType, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ThumbnailBuilder,
} = require('discord.js');
const store = require('../../store');
const MAPS = require('./maps');
const { colors, inhouse: settings } = require('../../config');
const { GAMES, rankText, profileUrl, accountName, isUnranked, lolLive, lolShort } = require('./games');
const { BANNER, LIVE_BANNER, hasAsset } = require('../../util/brand');
const Core = require('./core');
const Economy = require('./economy');
const Results = require('./results');

// ── Captain map veto (Overwatch / Valorant) ─────────────────
function vetoMessage(m) {
  const v = m.veto;
  const def = GAMES[m.game];
  const left = v.pool.filter((x) => !v.banned.includes(x));
  const bansNeeded = Math.max(1, v.pool.length - 1);
  const done = !!m.map || m.status !== 'live';
  const captain = m.captains[v.turn % 2];
  const dot = (k) => (k % 2 === 0 ? '🔵' : '🔴');
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const text = (t) => new TextDisplayBuilder().setContent(t);
  const bans = v.banned.map((x, k) => `${dot(k)} ~~${MAPS.mapParts(x).name}~~`).join(' · ');
  const c = new ContainerBuilder();

  // 🏁 Decided: big reveal with the map picture
  if (done) {
    c.setAccentColor(m.map ? colors.success : colors.muted);
    if (!m.map) {
      c.addTextDisplayComponents(text(`-# ${def.logo} MAP VETO · MATCH #${m.id}\n### Veto closed\nThe match ended before a map was picked.`));
      return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
    }
    const { mode, name } = MAPS.mapParts(m.map);
    const info = MAPS.mapInfo(m.game, m.map);
    c.addTextDisplayComponents(text(`-# ${def.logo} MAP VETO · MATCH #${m.id}\n# 🗺️ ${name.toUpperCase()}\n` +
      `${mode ? `${MAPS.modeEmoji(mode)} **${mode}** · ` : ''}${info.location ? `📍 ${info.location} · ` : ''}The captains have spoken. Good luck! 🍀`));
    if (info.image) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(info.image).setDescription(name)));
    if (bans) c.addSeparatorComponents(sep()).addTextDisplayComponents(text(`-# ❌ Banned: ${bans}`));
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  }

  // ⚔️ In progress
  const blue = v.turn % 2 === 0;
  c.setAccentColor(blue ? 0x3b82f6 : 0xef4444);
  const bar = '▰'.repeat(v.banned.length) + '▱'.repeat(Math.max(0, bansNeeded - v.banned.length));
  c.addTextDisplayComponents(text(`-# ${def.logo} MAP VETO · MATCH #${m.id}\n` +
    `## ${blue ? '🔵' : '🔴'} <@${captain}>, ban a map!\n` +
    `\`${bar}\` **${v.banned.length}/${bansNeeded}** bans · **${left.length}** maps left · last one standing is played`));
  c.addSeparatorComponents(sep());
  // Remaining maps with their pictures (compact list if there are many)
  if (left.length <= 7) {
    for (const x of left) {
      const { mode, name } = MAPS.mapParts(x);
      const info = MAPS.mapInfo(m.game, x);
      const t = text(`### ${name}\n-# ${mode ? `${MAPS.modeEmoji(mode)} ${mode}` : '🗺️ Standard'}${info.location ? ` · 📍 ${info.location}` : ''}`);
      if (info.image) c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(t).setThumbnailAccessory(new ThumbnailBuilder().setURL(info.image).setDescription(name)));
      else c.addTextDisplayComponents(t);
    }
  } else {
    c.addTextDisplayComponents(text(left.map((x) => `🗺️ **${MAPS.mapLabel(x)}**`).join('\n')));
  }
  if (bans) c.addSeparatorComponents(sep()).addTextDisplayComponents(text(`-# ❌ Banned: ${bans}`));
  // One red ban button per map (5 per row)
  for (let k = 0; k < left.length; k += 5) {
    c.addActionRowComponents(new ActionRowBuilder().addComponents(left.slice(k, k + 5).map((x) =>
      new ButtonBuilder().setCustomId(`ih:vetoban:${m.id}:${v.pool.indexOf(x)}`).setLabel(MAPS.mapParts(x).name.slice(0, 80)).setEmoji('🚫').setStyle(ButtonStyle.Danger))));
  }
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [captain] } };
}

// ── Matches ─────────────────────────────────────────────────
function teamLines(gid, game, team) {
  return team.map((p) => {
    const prof = Core.profileOf(gid, p.userId, game);
    const url = profileUrl(game, prof);
    const acc = prof ? accountName(game, prof) : '?';
    const role = p.role ? `${Core.roleLabel(game, p.role)}${p.filled ? ' *(fill)*' : ''} — ` : '';
    return `${role}<@${p.userId}>\n└ ${url ? `[${acc}](${url})` : acc} • ${rankText(game, prof, p.role ?? undefined)}`;
  }).join('\n');
}

/** op.gg multi-search for a whole team (League only). */
function multiOpgg(gid, game, team) {
  if (game !== 'lol') return null;
  const ids = team.map((p) => Core.profileOf(gid, p.userId, game)?.riotId).filter(Boolean);
  if (!ids.length) return null;
  return `https://op.gg/lol/multisearch/euw?summoners=${encodeURIComponent(ids.join(','))}`;
}

/** Team roster, with the team's multi-op.gg link on top (League). */
function teamBlock(gid, game, team, label = 'Multi-op.gg') {
  const multi = multiOpgg(gid, game, team);
  const head = multi ? `🔍 [${label}](${multi})\n` : '';
  return (head + teamLines(gid, game, team)).slice(0, 1024);
}

/** Kept for older code paths: the first card of the lobby post. */
function matchEmbed(gid, m) { return matchEmbeds(gid, m)[0]; }

// ── Match lobby post: 3 separate cards (info · teams side by side · scouting) ──
const PLAIN = { url: 'attachment://plain' }; // tells the branding to leave this embed as it is (no logo squeezing the columns)

function playerLine(gid, game, p, captain = false) {
  const prof = Core.profileOf(gid, p.userId, game);
  const url = profileUrl(game, prof);
  const acc = prof ? accountName(game, prof) : '?';
  const role = p.role ? `${Core.roleDef(game, p.role)?.emoji ?? ''} ` : '';
  const fill = p.filled ? ' *(fill)*' : '';
  const sub = p.sub ? ' *(sub)*' : '';
  let rk = rankText(game, prof, p.role ?? undefined);
  if (game === 'lol' && prof && !isUnranked(prof)) { const live = lolLive(prof); rk = `Peak ${lolShort(prof)}${live ? ` · Now ${lolShort(live)}` : ''}`; }
  const tier = !prof ? null : game === 'ow' ? (prof.ranks?.[p.role]?.tier ?? Object.values(prof.ranks ?? {})[0]?.tier) : (isUnranked(prof) ? null : prof.tier);
  const emblem = tier ? require('./rankicons').rankEmoji(game, tier) : '';
  return `${role}<@${p.userId}>${captain ? ' 👑' : ''}${fill}${sub}\n└ ${url ? `[${acc}](${url})` : acc} · ${emblem ? `${emblem} ` : ''}${rk}`;
}

function matchEmbeds(gid, m) {
  const def = GAMES[m.game];
  const avg = m.totals.map((t) => Math.round(t / def.teamSize));
  const diffPct = Math.abs(m.totals[0] - m.totals[1]) / Math.max(1, (m.totals[0] + m.totals[1]) / 2) * 100;
  const color = m.status === 'done' ? colors.success : m.status === 'cancelled' ? colors.muted : def.color;

  // 1) Info
  const info = [];
  const share = avg[0] / Math.max(1, avg[0] + avg[1]);
  const blueCells = Math.max(1, Math.min(9, 5 + Math.round((share - 0.5) * 40))); // each square ≈ 2.5% of the split
  const meter = '🟦'.repeat(blueCells) + '🟥'.repeat(10 - blueCells);
  const fav = avg[0] >= avg[1] ? 'Blue' : 'Red';
  const verdict = diffPct < 2 ? 'Dead even' : diffPct < 5 ? 'Close match' : diffPct < 10 ? `Slight edge to ${fav}` : `${fav} is favoured`;
  info.push(`🏠 **Lobby Host** · <@${m.lobby.hostId}>\n-# Makes the in-game lobby and invites everyone`);
  info.push(m.captainPick ? '👑 **Captains** · being picked below ⬇️' : `👑 **Captains** · 🔵 <@${m.captains[0]}>  ⚔️  🔴 <@${m.captains[1]}>`);
  info.push(`⚖️ **Balance** · 🔵 ${avg[0]} ${meter} ${avg[1]} 🔴\n-# ${verdict} — ${diffPct.toFixed(1)}% difference in average rating`);
  for (const d of m.duos ?? []) info.push(`👯 **Duo** · <@${d.a}> & <@${d.b}>`);
  if (m.runbackOf) info.push(`🔁 **Runback** of Match #${m.runbackOf} — sides swapped`);
  if (m.subReq && m.status === 'live') info.push(`🆘 **Sub requested** for <@${m.subReq.outId}> — waiting for a volunteer`);
  const infoE = new EmbedBuilder().setColor(color).setThumbnail('attachment://plain-logo')
    .setTitle(`${m.test ? '🧪 TEST · ' : ''}${def.logo} ${def.name} Inhouse — Match #${m.id}`)
    .setDescription(info.join('\n\n'));
  const out = [infoE];

  // 2) Draft (League) or Map (Overwatch / Valorant) — its own card
  if (m.game === 'lol') { // the in-Discord draft has its own board below; this card is only for the drafter.lol fallback
    if (m.draftLink || (!m.draft && !m.captainPick && !m.captainsSet)) {
      out.push(new EmbedBuilder().setColor(color).setThumbnail(PLAIN.url).setTitle('🎯 Draft')
        .setDescription(`**[Open drafter.lol](${def.drafter})**\n<@${m.captains[0]}> (Blue) creates the draft and posts the **Red** link in this channel for <@${m.captains[1]}>.`));
    }
  } else if (def.hasMaps) {
    if (m.map) {
      const { mode, name } = MAPS.mapParts(m.map);
      const info = MAPS.mapInfo(m.game, m.map);
      const card = new EmbedBuilder().setColor(color).setThumbnail(PLAIN.url).setTitle(`🗺️ ${name}`)
        .setDescription([
          mode ? `${MAPS.modeEmoji(mode)} **${mode}**` : null,
          info.location ? `📍 ${info.location}` : null,
          m.mapSides ? `🔵 Blue ${m.mapSides[1] === 'attack' ? 'attacks' : 'defends'} first · 🔴 Red ${m.mapSides[2] === 'attack' ? 'attacks' : 'defends'} first` : null,
          `-# ${m.veto ? '⚔️ Picked by captain veto' : '🎲 Picked at random from the map pool'}`,
        ].filter(Boolean).join('\n'));
      if (info.image) card.setImage(info.image);
      out.push(card);
    } else {
      out.push(new EmbedBuilder().setColor(color).setThumbnail(PLAIN.url).setTitle('🗺️ Map veto in progress')
        .setDescription('The captains are banning maps below — the last one standing is played.'));
    }
  }

  // 3) Teams, side by side
  const card = m.status === 'live' ? require('./teamcard').urlFor(gid, m) : null;
  if (card) out.push(new EmbedBuilder().setColor(color).setImage(card));
  out.push(new EmbedBuilder().setColor(color).setThumbnail(PLAIN.url)
    .addFields([0, 1].map((t) => {
      const link = '';
      const lines = m.teams[t].map((p) => playerLine(gid, m.game, p, !m.captainPick && m.captains[t] === p.userId)).join('\n\n');
      return {
        name: `${t ? '🔴 RED' : '🔵 BLUE'} ${m.game === 'lol' ? 'SIDE' : 'TEAM'} · ⌀ ${avg[t]}${m.status === 'done' && m.winner === t + 1 ? ' · 🏆 WINNERS' : ''}`,
        value: (lines.slice(0, 1024 - link.length) + link) || '—',
        inline: true,
      };
    })));
  const last = out[out.length - 1];
  if (m.status === 'live') {
    last.setFooter({ text: voteOpen(m)
      ? `Game over? Vote for the winner in the 🗳️ panel below (or /win) — ${Results.votesNeeded(m)} votes decide it · Someone missing? 🆘 Request a sub`
      : `🗳️ The winner vote appears here ${settings.voteDelayMinutes ?? 10} minutes into the match · Someone missing? 🆘 Request a sub` });
  }
  if (m.status === 'done') last.setFooter({ text: `🏆 ${Results.sideName(m.winner)} won` });
  if (m.status === 'cancelled') last.setFooter({ text: '❌ Match cancelled — no stats recorded' });
  return out;
}

/** The full lobby message (cards + buttons). Sent as classic embeds so the teams can sit side by side. */
const lobbyPayload = (gid, m) => (m.lobbyV2 || !m.lobbyMessageId ? lobbyV2(gid, m) : { embeds: matchEmbeds(gid, m), components: resultButtons(m, gid), keepEmbeds: true });

/** The tidy lobby message: a short header, one big team picture, a one-line footer and the buttons. */
function lobbyV2(gid, m) {
  const def = GAMES[m.game];
  const avg = m.totals.map((t) => Math.round(t / def.teamSize));
  const diffPct = Math.abs(m.totals[0] - m.totals[1]) / Math.max(1, (m.totals[0] + m.totals[1]) / 2) * 100;
  const color = m.status === 'done' ? colors.success : m.status === 'cancelled' ? colors.muted : def.color;
  const fav = avg[0] >= avg[1] ? 'Blue' : 'Red';
  const verdict = diffPct < 2 ? 'Dead even' : diffPct < 5 ? 'Close match' : diffPct < 10 ? `Slight edge to ${fav}` : `${fav} is favoured`;
  const c = new ContainerBuilder().setAccentColor(color);
  const head = [`## ${m.test ? '🧪 TEST · ' : ''}${def.logo} ${def.name} Inhouse — Match #${m.id}`,
    `🏠 Host <@${m.lobby.hostId}>  ·  ⚖️ **${verdict}** · ${avg[0]} vs ${avg[1]} (${diffPct.toFixed(1)}%)`];
  if (m.status === 'done') head.push(`🏆 **${Results.sideName(m.winner)} won**`);
  if (m.status === 'cancelled') head.push('❌ **Match cancelled** — no stats recorded');
  const extra = [];
  if (m.captainPick && m.status === 'live') extra.push('👑 Captains are being picked below');
  for (const d of m.duos ?? []) extra.push(`👯 Duo · <@${d.a}> & <@${d.b}>`);
  if (m.runbackOf) extra.push(`🔁 Runback of Match #${m.runbackOf} — sides swapped`);
  if (m.subReq && m.status === 'live') extra.push(`🆘 Sub requested for <@${m.subReq.outId}> — waiting for a volunteer`);
  if (m.game === 'lol' && (m.draftLink || (!m.draft && !m.captainPick && !m.captainsSet)) && m.status === 'live')
    extra.push(`🎯 **[Open drafter.lol](${def.drafter})** — <@${m.captains[0]}> (Blue) makes the draft and posts the Red link here`);
  if (def.hasMaps && m.status === 'live') {
    if (m.map) {
      const { mode, name } = MAPS.mapParts(m.map);
      const sides = m.mapSides ? ` · 🔵 Blue ${m.mapSides[1] === 'attack' ? 'attacks' : 'defends'} first, 🔴 Red ${m.mapSides[2] === 'attack' ? 'attacks' : 'defends'}` : '';
      extra.push(`🗺️ **${name}**${mode ? ` · ${MAPS.modeEmoji(mode)} ${mode}` : ''} · ${m.veto ? 'picked by captain veto' : 'random from the map pool'}${sides}`);
    }
    else extra.push('🗺️ Map veto in progress below');
  }
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent([...head, ...extra.map((x) => `-# ${x}`)].join('\n')));
  const card = m.status !== 'cancelled' ? require('./teamcard').urlFor(gid, m) : null;
  if (card) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(card).setDescription(`Teams for match #${m.id}`)));
  else {
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    for (const t of [0, 1]) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${t ? '🔴 RED' : '🔵 BLUE'} ${m.game === 'lol' ? 'SIDE' : 'TEAM'} · ⌀ ${avg[t]}${m.status === 'done' && m.winner === t + 1 ? ' · 🏆' : ''}**\n` +
      m.teams[t].map((p) => playerLine(gid, m.game, p, !m.captainPick && m.captains[t] === p.userId)).join('\n').slice(0, 1800)));
  }
  if (def.hasMaps && m.map && m.status === 'live') { const img = MAPS.mapInfo(m.game, m.map).image; if (img) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(img))); }
  if (m.status === 'live') c.addTextDisplayComponents(new TextDisplayBuilder().setContent(voteOpen(m)
    ? `-# 🗳️ Winner vote is open below — ${Results.votesNeeded(m)} votes decide it · missing someone? 🆘 Request a sub`
    : `-# 🗳️ Winner vote opens ${settings.voteDelayMinutes ?? 10} min into the match · missing someone? 🆘 Request a sub`));
  return { components: [c, ...resultButtons(m, gid)], flags: MessageFlags.IsComponentsV2 };
}

/** 📋 Riot IDs / BattleTags for the lobby host — only the person who pressed sees it. */
function idsMessage(gid, m) {
  const word = m.game === 'ow' ? 'BattleTags' : 'Riot IDs';
  const c = new ContainerBuilder().setAccentColor(GAMES[m.game].color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 📋 ${word} · Match #${m.id}\n-# Copy these to invite everyone to the in-game lobby.`));
  for (const t of [0, 1]) {
    const lines = m.teams[t].map((p) => { const prof = Core.profileOf(gid, p.userId, m.game); return prof ? accountName(m.game, prof) ?? '?' : '?'; });
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${t ? '🔴 Red' : '🔵 Blue'}**\n\`\`\`\n${lines.join('\n')}\n\`\`\``));
  }
  return { components: [c], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

// ── "Ongoing matches" channel in each match category ────────
function ongoingMessage(gid, categoryId) {
  const data = Core.ih(gid);
  const games = Object.values(GAMES).filter((d) => Core.gameCfg(gid, d.key).categoryId === categoryId);
  const live = Object.values(data.matches).filter((m) => m.status === 'live' && games.some((d) => d.key === m.game))
    .sort((a, b) => a.createdAt - b.createdAt);
  const spectate = data.allowSpectators !== false;
  const c = new ContainerBuilder().setAccentColor(colors.danger)
    // Falls back to the normal banner if assets/match-live.png wasn't uploaded
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(hasAsset('match-live.png') ? LIVE_BANNER : BANNER)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## ⚔️ Ongoing Matches\n**${games.map((d) => d.name).join(', ') || 'Inhouse'}** matches in progress are shown in this channel.\n` +
      (spectate
        ? '👀 Want to watch? Press **Spectate Blue** or **Spectate Red** below to get into that team\'s voice. Spectators are **muted**, so the players can focus.'
        : '🔒 Spectating is **turned off** — team voice channels are private to the players.') +
      '\n-# Staff can turn spectating on or off with `/inhouse spectators`'))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  const shown = live.slice(0, 6); // Discord allows 40 parts per message; 6 matches with buttons fit comfortably
  if (!shown.length) c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# No matches being played right now. Join the queue and start one!'));
  for (const m of shown) {
    const d = GAMES[m.game];
    const team = (t) => m.teams[t].map((p) => `<@${p.userId}>`).join(' ');
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### ${m.test ? '🧪 ' : ''}${d.logo} ${d.short} Match #${m.id} · ⏱️ ${clock(Date.now() - m.createdAt)} in game\n` +
      `${m.map ? `🗺️ ${MAPS.mapLabel(m.map)} · ` : ''}📋 <#${m.channels.lobby}>\n${Results.teamLabel(m, 1)}: ${team(0)}\n${Results.teamLabel(m, 2)}: ${team(1)}\n` +
      (() => {
        const pot = Economy.betPot(m); const nb = Object.keys(m.bets ?? {}).length;
        return `-# 🔮 ${nb} bet${nb === 1 ? '' : 's'}${nb ? ` · pot 🔵 ${Economy.SP} ${Economy.spNum(pot[1])} vs 🔴 ${Economy.SP} ${Economy.spNum(pot[2])}` : ''} · ${Economy.predictionOpen(m) ? `betting closes <t:${Math.floor((m.createdAt + (settings.predictionMinutes ?? 8) * 60_000) / 1000)}:R>` : 'betting closed'}`;
      })()));
    const row = new ActionRowBuilder();
    if (spectate && m.channels.voice?.length === 2) {
      row.addComponents(
        new ButtonBuilder().setCustomId(`ih:spectate:${m.id}:0`).setLabel('Spectate Blue').setEmoji('🔵').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ih:spectate:${m.id}:1`).setLabel('Spectate Red').setEmoji('🔴').setStyle(ButtonStyle.Danger),
      );
    }
    if (Economy.predictionOpen(m)) {
      row.addComponents(
        new ButtonBuilder().setCustomId(`ih:predict:${m.id}:1`).setLabel('Bet on Blue').setEmoji('⭐').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`ih:predict:${m.id}:2`).setLabel('Bet on Red').setEmoji('⭐').setStyle(ButtonStyle.Secondary),
      );
    }
    if (row.components.length) c.addActionRowComponents(row);
  }
  if (live.length > shown.length) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# …and ${live.length - shown.length} more match${live.length - shown.length > 1 ? 'es' : ''}`));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600); const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0'); const ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`; };
function refreshOngoing(client, gid) { return Core.serial(`ongoing:${gid}`, () => refreshOngoingNow(client, gid)); }
async function refreshOngoingNow(client, gid) {
  const data = Core.ih(gid);
  data.ongoing ??= {};
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return;
  const categories = [...new Set(Object.keys(GAMES).map((g) => Core.gameCfg(gid, g).categoryId).filter(Boolean))];
  for (const cat of categories) {
    const slot = (data.ongoing[cat] ??= {});
    let ch = slot.channelId ? await client.channels.fetch(slot.channelId).catch(() => null) : null;
    if (!ch) {
      ch = await guild.channels.create({
        name: 'ongoing-matches', type: ChannelType.GuildText, parent: cat, position: 0,
        topic: 'Inhouse matches being played right now',
        permissionOverwrites: [
          { id: guild.roles.everyone.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages, P.AddReactions, P.CreatePublicThreads] },
          { id: client.user.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageChannels] },
        ],
      }).catch((err) => { console.error('[inhouse] could not create ongoing-matches channel', err.message); return null; });
      if (!ch) continue;
      slot.channelId = ch.id;
      slot.messageId = null;
      store.save();
    }
    const payload = ongoingMessage(gid, cat);
    const edited = slot.messageId ? await ch.messages.edit(slot.messageId, payload).catch(() => null) : null;
    if (edited) continue;
    const msg = await ch.send(payload).catch((err) => { console.error('[inhouse] could not post in ongoing-matches:', err.message); return null; });
    if (msg) { slot.messageId = msg.id; store.save(); }
  }
}

/** Voice permissions for people who aren't in the match. */
function spectatorOverwrite(gid, guild) {
  // Nobody outside the team can join. With spectating on, the channel is visible and the
  // 👀 Spectate buttons in #ongoing-matches give a muted pass; with it off, it's hidden.
  return Core.ih(gid).allowSpectators !== false
    ? { id: guild.roles.everyone.id, type: OverwriteType.Role, allow: [P.ViewChannel], deny: [P.Connect, P.Speak, P.Stream, P.SendMessages] }
    : { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel, P.Connect] };
}

const voteOpensAt = (m) => (m.createdAt ?? 0) + (settings.voteDelayMinutes ?? 10) * 60_000; // test matches too — staff can open it early (⚙️ Staff Settings)
const voteOpen = (m) => Date.now() >= voteOpensAt(m);
function resultButtons(m, gid = m.gid) {
  const done = m.status !== 'live';
  const rows = [new ActionRowBuilder().addComponents(
    m.subReq && !done
      ? new ButtonBuilder().setCustomId(`ih:subcancel:${m.id}`).setLabel('Cancel sub request').setEmoji('↩️').setStyle(ButtonStyle.Secondary)
      : new ButtonBuilder().setCustomId(`ih:subreq:${m.id}`).setLabel('Request a sub').setEmoji('🆘').setStyle(ButtonStyle.Secondary).setDisabled(done),
    new ButtonBuilder().setCustomId(`ih:ids:${m.id}`).setLabel(m.game === 'ow' ? 'BattleTags' : 'Riot IDs').setEmoji('📋').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`ih:staffset:${m.id}`).setLabel('Staff Settings').setEmoji('⚙️').setStyle(ButtonStyle.Secondary).setDisabled(done),
    Results.reportButton(m.id).setStyle(ButtonStyle.Secondary),
  )];
  if (m.game === 'lol') { // 🔎 both teams' op.gg multi-search, right on the lobby
    const links = [0, 1].map((t) => multiOpgg(gid, m.game, m.teams[t]));
    const btns = [0, 1].filter((t) => links[t]).map((t) => new ButtonBuilder().setStyle(ButtonStyle.Link)
      .setURL(links[t]).setLabel(`${t ? 'RED' : 'BLUE'} TEAM OP.GG`).setEmoji(t ? '🔴' : '🔵'));
    if (btns.length) rows.push(new ActionRowBuilder().addComponents(btns));
  }
  return rows;
}


/** ⚙️ Staff Settings on a live match (cancel, change captain, open the vote early). */
function staffSettings(m) {
  return {
    flags: MessageFlags.Ephemeral,
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`⚙️ Staff Settings — Match #${m.id}`)
      .setDescription(`👑 Captains: 🔵 <@${m.captains[0]}> · 🔴 <@${m.captains[1]}>\n🗳️ Winner vote: ${m.vote?.messageId ? 'open' : voteOpen(m) ? 'opening now' : `opens <t:${Math.floor(voteOpensAt(m) / 1000)}:R>`}\n-# Subs, swaps and rebalancing: \`/inhouse sub\`, \`swap\`, \`rebalance\` · set a result: \`/inhouse result\``)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`cp:chg:${m.id}`).setLabel('Change Captain').setEmoji('👑').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`ih:votenow:${m.id}`).setLabel('Open Winner Vote Now').setEmoji('🗳️').setStyle(ButtonStyle.Primary).setDisabled(!!m.vote?.messageId),
      new ButtonBuilder().setCustomId(`ih:cancel:${m.id}`).setLabel('Cancel Match').setEmoji('❌').setStyle(ButtonStyle.Danger),
    )],
    allowedMentions: { parse: [] },
  };
}

/** 🗳️ The winner-vote panel, posted by itself once the match has run for 10 minutes. */
async function postVotePanel(client, gid, m, byUser = null) {
  if (m.status !== 'live' || m.vote?.messageId) return null;
  const lobby = await client.channels.fetch(m.channels?.lobby).catch(() => null);
  if (!lobby) return null;
  m.vote = { votes: m.vote?.votes ?? {}, startedBy: byUser, channelId: lobby.id };
  const msg = await lobby.send({ ...Results.voteMessage(m), content: byUser ? `🗳️ <@${byUser}> opened the winner vote.` : '🗳️ **Game over?** Vote for the winner here when it ends.', allowedMentions: { parse: [] } }).catch(() => null);
  if (!msg) { delete m.vote.channelId; return null; }
  m.vote.messageId = msg.id;
  store.save();
  return msg;
}

/** A random set of maps for the captains to veto from. */
function vetoPool(gid, game) {
  const pool = Core.mapsOf(gid, game).slice();
  for (let k = pool.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [pool[k], pool[j]] = [pool[j], pool[k]]; }
  return { pool: pool.slice(0, Math.max(1, Math.min(settings.vetoPoolSize ?? 7, pool.length))), banned: [], turn: 0 };
}

function pickMap(gid, game) {
  const cfg = Core.gameCfg(gid, game);
  const pool = Core.mapsOf(gid, game);
  if (!pool.length) return null;
  const recent = cfg.recentMaps ?? [];
  const fresh = pool.filter((x) => !recent.includes(x));
  const options = fresh.length ? fresh : pool;
  const map = options[Math.floor(Math.random() * options.length)];
  cfg.recentMaps = [...recent, map].slice(-Math.min(settings.avoidRecentMaps, Math.max(pool.length - 1, 0)));
  return map;
}

/** 💰 Bounties for the draft website: name, picture, side, streak, reward. */
async function bountyCards(client, gid, m) {
  const out = [];
  for (const b of m.bounties ?? []) {
    const t = m.teams.findIndex((team) => team.some((p) => p.userId === b.userId));
    let name = `Dummy ${Number(String(b.userId).slice(-2))}`; let avatar = 'https://cdn.discordapp.com/embed/avatars/0.png';
    if (!Core.isDummy(b.userId)) {
      const mem = await client?.guilds?.cache?.get(gid)?.members.fetch(b.userId).catch(() => null);
      const user = mem?.user ?? await client?.users?.fetch(b.userId).catch(() => null);
      name = mem?.displayName ?? user?.globalName ?? user?.username ?? 'Player';
      avatar = (mem ?? user)?.displayAvatarURL?.({ size: 256, extension: 'png' }) ?? avatar;
    }
    out.push({ name, avatar, team: t + 1, streak: b.streak >= Economy.BOUNTY_AT() ? b.streak : 0, reward: Economy.spNum(Economy.bountyValue(b)) });
  }
  return out;
}

/** 💰 "WANTED" poster: one row per player on a win streak, with their profile picture. */
async function bountyPoster(client, gid, m) {
  const c = new ContainerBuilder().setAccentColor(0xf5a524)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 💰 WANTED\n-# ${m.bounties.length > 1 ? 'These players are' : 'This player is'} on a win streak. Beat their team to collect the bounty!`));
  for (const b of m.bounties) {
    const t = m.teams.findIndex((team) => team.some((p) => p.userId === b.userId));
    const prof = Core.profileOf(gid, b.userId, m.game);
    const text = `### ${Core.isDummy(b.userId) ? `🤖 Dummy` : `<@${b.userId}>`}\n` +
      `${prof ? `-# ${accountName(m.game, prof)}\n` : ''}` +
      `${b.streak >= Economy.BOUNTY_AT() ? `🔥 **${b.streak}-win streak**` : '🎯 **Someone put a price on their head**'} · ${t >= 0 ? Results.teamLabel(m, t + 1) : ''}\n` +
      `${Economy.SP} Worth **${Economy.spNum(Economy.bountyValue(b))}** Studiepoeng — split between the team that beats them`;
    const user = Core.isDummy(b.userId) ? null : await client.users.fetch(b.userId).catch(() => null);
    const avatar = user?.displayAvatarURL?.({ size: 256, extension: 'png' }) ?? null;
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    if (avatar) {
      c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar).setDescription('Wanted')));
    } else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** Once both captains are known: Overwatch/Valorant map veto, League draft. */
async function afterCaptains(client, gid, m, lobby) {
  if (m.status !== 'live') return;
  if (m.veto && !m.veto.messageId && !m.veto.web && !m.map && m.game === 'val' && require('./mapveto').useWeb(gid)) {
    await require('./mapveto').start(client, gid, m, lobby).catch((err) => console.error('[mapveto] start', err));
  }
  if (m.veto && !m.veto.messageId && !m.veto.web && !m.map) {
    const vm = await lobby.send(vetoMessage(m)).catch(() => null);
    if (vm) { m.veto.messageId = vm.id; m.veto.channelId = lobby.id; }
    store.save();
    Results.autoVeto(client, gid, m);
  }
  if (m.game === 'lol' && !m.draft) {
    const started = await require('./draft').start(client, gid, m, lobby).catch((err) => { console.error('[draft] start', err); return false; });
    if (!started) { m.draftLink = true; store.save(); await lobby.messages.edit(m.lobbyMessageId, { ...lobbyPayload(gid, m), allowedMentions: { parse: [] } }).catch(() => {}); }
  }
  if (m.bounties?.length && !m.bountyPosted) { // 💰 WANTED goes under the draft / map veto
    m.bountyPosted = true; store.save();
    await lobby.send(await bountyPoster(client, gid, m)).catch(() => {});
  }
}
async function refreshVeto(client, gid, m) {
  if (!m.veto?.messageId) return;
  const ch = await client.channels.fetch(m.veto.channelId).catch(() => null);
  await ch?.messages.edit(m.veto.messageId, vetoMessage(m)).catch(() => {});
}

Object.assign(module.exports, {
  vetoMessage, teamLines, multiOpgg, teamBlock, matchEmbed, PLAIN, playerLine, matchEmbeds, lobbyPayload, lobbyV2, idsMessage, ongoingMessage, clock, refreshOngoing, refreshOngoingNow, spectatorOverwrite, voteOpensAt, voteOpen, resultButtons, staffSettings, postVotePanel, vetoPool, pickMap, bountyCards, bountyPoster, afterCaptains, refreshVeto,
});
