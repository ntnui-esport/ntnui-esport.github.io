// Leaderboards (score, ranking, posting/refreshing), the season Hall of Fame and the weekly MVP post.

const {
  EmbedBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ThumbnailBuilder,
} = require('discord.js');
const store = require('../../store');
const { inhouse: settings } = require('../../config');
const { GAMES, profileUrl, accountName } = require('./games');
const { BANNER } = require('../../util/brand');
const Core = require('./core');
const Legacy = require('./legacy');
const Members = require('./members');

// ── Leaderboard ─────────────────────────────────────────────
/** Leaderboard score: wins − losses, plus a bonus per game played (playing a lot counts too). */
function scoreOf(w, l) {
  const bonus = (w + l) * (settings.activityBonus ?? 0);
  const cap = settings.activityCap;
  return (w - l) + (cap == null ? bonus : Math.min(cap, bonus));
}
const pts = (x) => (Math.round(x * 100) / 100).toFixed(2).replace(/\.?0+$/, '').replace(/^-?$/, '0');
const scoreRule = () => `wins − losses + ${settings.activityBonus ?? 0} per game${settings.activityCap != null ? ` (max +${settings.activityCap})` : ''}`;

function leaderboardEntries(gid, game) {
  return Object.entries(Core.statsOf(gid, game))
    .map(([userId, s]) => ({ userId, ...s, games: s.w + s.l, net: s.w - s.l, wr: s.w + s.l ? s.w / (s.w + s.l) : 0 }))
    .filter((e) => e.games > 0 && !Members.hasLeft(gid, e.userId))
    .map((e) => ({ ...e, score: scoreOf(e.w, e.l), ranked: e.games >= (settings.minRankedGames ?? 10) }))
    // Highest score first; ties → more games, then better win rate
    .sort((a, b) => (b.score - a.score) || (b.games - a.games) || (b.wr - a.wr));
}

function leaderboardEmbed(gid, game, limit = 25) {
  const def = GAMES[game];
  const rows = leaderboardEntries(gid, game).slice(0, limit);
  const medal = (n) => ['🥇', '🥈', '🥉'][n] ?? `\`${String(n + 1).padStart(2, ' ')}.\``;
  const streak = (s) => (s >= 3 ? ` • 🔥${s}` : s <= -3 ? ` • 🧊${-s}` : '');
  const who = (e) => {
    if (!Legacy.isLegacyKey(e.userId)) return `<@${e.userId}>`;
    const [name, tag] = e.riotId.split('#');
    return game === 'lol' && tag ? `[${e.riotId}](https://op.gg/lol/summoners/euw/${encodeURIComponent(name)}-${encodeURIComponent(tag)})` : `**${e.riotId}**`;
  };
  const all = leaderboardEntries(gid, game);
  const lines = rows.map((e, n) =>
    `${medal(n)} ${who(e)} — **${pts(e.score)} pts** • ${e.w}W ${e.l}L • ${Math.round(e.wr * 100)}%${streak(e.streak ?? 0)}`);
  if (all.length > rows.length) lines.push(`\n-# Showing the top ${rows.length} of ${all.length} players • /stats for your own record`);
  return new EmbedBuilder()
    .setColor(def.color)
    .setTitle(`🏆 ${def.name} Inhouse Leaderboard`)
    .setDescription(lines.join('\n') || '*No games played yet — get in the queue!*')
    .setFooter({ text: `Score = ${scoreRule()} • Updates after every match` })
    .setTimestamp();
}

// The posted leaderboard: a Components V2 panel with a podium, the ranking and highlights.
const wrBar = (wr, size = 10) => '▰'.repeat(Math.round(wr * size)) + '▱'.repeat(size - Math.round(wr * size));
const signed = (n) => (n > 0 ? `+${n}` : String(n));

// Leaderboard names: Riot ID / BattleTag text instead of @mentions (mentions show as "@unknown-user"
// when someone's Discord app hasn't loaded that member yet).
function boardName(gid, game, e) {
  const prof = Legacy.isLegacyKey(e.userId) ? null : Core.profileOf(gid, e.userId, game);
  const full = prof ? accountName(game, prof) : e.riotId ?? Core.ih(gid).players[e.userId]?.username ?? null;
  if (!full) return { full: `<@${e.userId}>`, short: `<@${e.userId}>`, url: null, mention: true };
  const short = full.split('#')[0] || full;
  let url = prof ? profileUrl(game, prof) : null;
  if (!url && game === 'lol') { const [n, tag] = full.split('#'); if (tag) url = `https://op.gg/lol/summoners/euw/${encodeURIComponent(n)}-${encodeURIComponent(tag)}`; }
  return { full, short, url };
}

async function leaderboardMessage(client, gid, game, limit = 50) {
  const def = GAMES[game];
  const all = leaderboardEntries(gid, game);
  const minGames = settings.minRankedGames ?? 10;
  // Early on (nobody has the minimum games yet) the provisional players ARE the board, marked as such
  const early = !all.some((e) => e.ranked) && all.length > 0;
  const rows = (early ? all : all.filter((e) => e.ranked)).slice(0, limit);
  const provisional = early ? [] : all.filter((e) => !e.ranked);
  const name = (e, link = true) => {
    const b = boardName(gid, game, e);
    if (b.mention) return b.full;
    return link && b.url ? `[${b.full}](${b.url})` : `**${b.full}**`;
  };
  const streak = (st) => (st >= 3 ? ` · 🔥 ${st} win streak` : st <= -3 ? ` · 🧊 ${-st} loss streak` : '');
  const sep = (big = false) => new SeparatorBuilder().setDivider(true).setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);

  const c = new ContainerBuilder().setAccentColor(def.color)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BANNER)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## ${def.logo} ${def.name} Leaderboard\n-# Score = ${scoreRule()} • ${minGames}+ games to be ranked • updated <t:${Math.floor(Date.now() / 1000)}:R>`));

  if (!rows.length) {
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent('### No games played yet\nJump into the queue and claim the first spot! 🎮'));
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  }
  if (early) {
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# 🌱 **Early days:** nobody has played ${minGames} games yet, so these are the provisional standings. Players become officially ranked at ${minGames} games.`));
  }

  // 🥇🥈🥉 podium
  c.addSeparatorComponents(sep());
  const medals = ['🥇', '🥈', '🥉'];
  for (const [n, e] of rows.slice(0, 3).entries()) {
    const text = `### ${medals[n]} ${name(e)}\n` +
      `**${pts(e.score)} pts** · ${e.w}W ${e.l}L · ${Math.round(e.wr * 100)}%${streak(e.streak ?? 0)}\n` +
      `\`${wrBar(e.wr)}\``;
    let avatar = null;
    if (n === 0 && !Legacy.isLegacyKey(e.userId)) avatar = (await client?.users.fetch(e.userId).catch(() => null))?.displayAvatarURL({ size: 128 }) ?? null;
    if (avatar) {
      c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)));
    } else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }

  // 4–25
  if (rows.length > 3) {
    const lines = rows.slice(3).map((e, n) => {
      const rank = String(n + 4).padStart(2, '0');
      const b = boardName(gid, game, e);
      const who = b.mention ? b.full : `**${b.short}**`;
      const st = e.streak ?? 0;
      return `\`${rank}\` ${who} · **${pts(e.score)}** · ${e.w}W ${e.l}L · ${Math.round(e.wr * 100)}%${st >= 3 ? ' 🔥' : st <= -3 ? ' 🧊' : ''}`;
    });
    // Discord allows 4,000 characters per message, so trim the tail if names are very long
    while (lines.join('\n').length > 2500) lines.pop();
    rows.length = 3 + lines.length;
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(`### 📊 Rankings\n${lines.join('\n')}`));
  }

  // 🌱 Players under the minimum
  if (provisional.length) {
    const short = (e) => boardName(gid, game, e).short;
    let names = provisional.map((e) => `${short(e)} (${e.w}-${e.l})`);
    let more = 0;
    while (names.join(', ').length > 500) { names.pop(); more++; }
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# 🌱 **Provisional** (under ${minGames} games): ${names.join(', ')}${more ? ` +${more} more` : ''}`));
  }

  // Highlights
  const matches = Math.round(all.reduce((sum, e) => sum + e.w, 0) / def.teamSize);
  const mostGames = all.slice().sort((a, b) => b.games - a.games)[0];
  const winner = all.slice().sort((a, b) => b.w - a.w || a.l - b.l)[0];
  const clown = all.slice().sort((a, b) => b.l - a.l || a.w - b.w)[0];
  const star = all.filter((e) => e.mvps).sort((a, b) => b.mvps - a.mvps || b.score - a.score)[0];
  const cold = all.filter((e) => (e.streak ?? 0) <= -2).sort((a, b) => a.streak - b.streak)[0];
  const hot = all.filter((e) => (e.streak ?? 0) >= 2).sort((a, b) => b.streak - a.streak)[0];
  const sharp = all.filter((e) => e.games >= minGames).sort((a, b) => b.wr - a.wr || b.games - a.games)[0];
  const facts = [
    `🎮 **${matches}** matches · **${all.length}** players`,
    winner?.w ? `👑 Most wins: ${name(winner, false)} (${winner.w})` : null,
    mostGames ? `🏃 Most games: ${name(mostGames, false)} (${mostGames.games})` : null,
    hot ? `🔥 Hottest streak: ${name(hot, false)} (${hot.streak} wins)` : null,
    cold ? `🧊 Longest loss streak: ${name(cold, false)} (${-cold.streak} losses)` : null,
    star ? `🏅 Most MVPs: ${name(star, false)} (${star.mvps})` : null,
    clown?.l ? `🤡 Most losses: ${name(clown, false)} (${clown.l})` : null,
    sharp ? `🎯 Best win rate (${minGames}+ games): ${name(sharp, false)} (${Math.round(sharp.wr * 100)}%)` : null,
  ].filter(Boolean);
  c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `### ✨ Highlights\n${facts.join('\n')}` +
    (all.filter((e) => e.ranked).length > rows.length ? `\n\n-# Showing the top ${rows.length} of ${all.filter((e) => e.ranked).length} ranked players • use /stats to see your own record` : '\n\n-# Use /stats or /profile to see your own record')));

  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

function refreshLeaderboard(client, gid, game) { return Core.serial(`lb:${gid}:${game}`, () => refreshLeaderboardNow(client, gid, game)); }
async function refreshLeaderboardNow(client, gid, game) {
  const cfg = Core.gameCfg(gid, game);
  if (!cfg.leaderboardChannelId) return;
  const ch = await client.channels.fetch(cfg.leaderboardChannelId).catch(() => null);
  if (!ch) return;
  const payload = await leaderboardMessage(client, gid, game);
  let lastErr = null;
  const edited = cfg.leaderboardMessageId ? await ch.messages.edit(cfg.leaderboardMessageId, payload).catch((err) => { lastErr = err; return null; }) : null;
  if (edited) return;
  const Dc = require('../../util/dc');
  if (lastErr && (Dc.isTransient(lastErr) || Dc.isDenied(lastErr))) return; // 2.0: a hiccup never posts a second leaderboard
  // Old-style (or deleted) leaderboard → replace it
  if (cfg.leaderboardMessageId) await ch.messages.delete(cfg.leaderboardMessageId).catch(() => {});
  const msg = await ch.send(payload).catch(() => null);
  if (msg) { cfg.leaderboardMessageId = msg.id; store.save(); }
}

// ── Season recap: Hall of Fame ──────────────────────────────
function hallOfFame(gid, game, seasonName) {
  const def = GAMES[game];
  const all = leaderboardEntries(gid, game);
  if (!all.length) return null;
  const ranked = all.filter((e) => e.ranked);
  const top = (ranked.length ? ranked : all).slice(0, 10);
  const who = (e) => (Legacy.isLegacyKey(e.userId) ? `**${e.riotId}**` : `<@${e.userId}>`);
  const by = (f) => all.slice().sort(f)[0];
  const mostWins = by((a, b) => b.w - a.w || a.l - b.l);
  const mostGames = by((a, b) => b.games - a.games);
  const bestStreak = by((a, b) => (b.best ?? 0) - (a.best ?? 0));
  const worstStreak = by((a, b) => (b.worstLoss ?? 0) - (a.worstLoss ?? 0));
  const clown = by((a, b) => b.l - a.l || a.w - b.w);
  const sharp = all.filter((e) => e.games >= 10).sort((a, b) => b.wr - a.wr)[0];
  const medals = ['🥇', '🥈', '🥉'];
  const lines = top.map((e, n) => `${medals[n] ?? `\`${String(n + 1).padStart(2, '0')}\``} ${who(e)} · **${pts(e.score)} pts** · ${e.w}W ${e.l}L · ${Math.round(e.wr * 100)}%`);
  const champ = top[0];
  const matches = Math.round(all.reduce((sum, e) => sum + e.w, 0) / def.teamSize);
  const facts = [
    `🎮 **${matches}** matches · **${all.length}** players`,
    `👑 Most wins: ${who(mostWins)} (${mostWins.w})`,
    `🏃 Most games: ${who(mostGames)} (${mostGames.games})`,
    bestStreak?.best ? `🔥 Longest win streak: ${who(bestStreak)} (${bestStreak.best})` : null,
    worstStreak?.worstLoss ? `🧊 Longest loss streak: ${who(worstStreak)} (${worstStreak.worstLoss})` : null,
    all.some((e) => e.mvps) ? (() => { const s2 = all.filter((e) => e.mvps).sort((a, b) => b.mvps - a.mvps)[0]; return `🏅 Most MVPs: ${who(s2)} (${s2.mvps})`; })() : null,
    clown?.l ? `🤡 Most losses: ${who(clown)} (${clown.l})` : null,
    sharp ? `🎯 Best win rate (10+ games): ${who(sharp)} (${Math.round(sharp.wr * 100)}%)` : null,
  ].filter(Boolean);
  const c = new ContainerBuilder().setAccentColor(0xf5c542)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BANNER)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `# 🏛️ Hall of Fame\n## ${def.logo} ${def.name} — ${seasonName}\n🏆 **Season champion:** ${who(champ)} with **${pts(champ.score)} pts** (${champ.w}W ${champ.l}L)`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### 📜 Final standings\n${lines.join('\n')}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ✨ Season awards\n${facts.join('\n')}\n\n-# GG to everyone who played! A fresh leaderboard starts now. 🎉`));
  const slim = (e) => ({ userId: e.userId, riotId: e.riotId ?? null, w: e.w, l: e.l, net: e.net, score: e.score });
  return {
    message: { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } },
    archive: { name: seasonName, endedAt: Date.now(), matches, players: all.length, standings: top.map(slim), champion: slim(champ) },
  };
}

// ── Weekly MVP (posted automatically once a week) ───────────
function weeklyMvpMessage(gid, game, since) {
  const def = GAMES[game];
  const done = Object.values(Core.ih(gid).matches).filter((m) => m.game === game && m.status === 'done' && !m.test && m.endedAt >= since);
  if (!done.length) return null;
  const rec = {};
  for (const m of done) {
    m.teams.forEach((team, t) => {
      for (const p of team) {
        const r = (rec[p.userId] ??= { userId: p.userId, w: 0, l: 0, seq: [] });
        if (m.winner === t + 1) r.w++; else r.l++;
        r.seq.push({ at: m.endedAt, won: m.winner === t + 1 });
      }
    });
  }
  const list = Object.values(rec).map((r) => {
    let best = 0; let cur = 0;
    for (const x of r.seq.sort((a, b) => a.at - b.at)) { cur = x.won ? cur + 1 : 0; best = Math.max(best, cur); }
    return { ...r, net: r.w - r.l, games: r.w + r.l, best };
  });
  const mvp = list.slice().sort((a, b) => b.net - a.net || b.games - a.games)[0];
  const grinder = list.slice().sort((a, b) => b.games - a.games || b.net - a.net)[0];
  const streaker = list.slice().sort((a, b) => b.best - a.best || b.net - a.net)[0];
  const top3 = list.slice().sort((a, b) => b.net - a.net || b.games - a.games).slice(0, 3);
  const e = new EmbedBuilder().setColor(0xf5c542)
    .setTitle(`🌟 Weekly MVP — ${def.name}`)
    .setDescription(
      `## <@${mvp.userId}>\n**${signed(mvp.net)}** net this week · ${mvp.w}W ${mvp.l}L\n\n` +
      `### This week's top 3\n${top3.map((r, n) => `${['🥇', '🥈', '🥉'][n]} <@${r.userId}> · **${signed(r.net)}** · ${r.w}W ${r.l}L`).join('\n')}\n\n` +
      `🏃 Most games: <@${grinder.userId}> (${grinder.games})\n` +
      (streaker.best >= 2 ? `🔥 Longest streak: <@${streaker.userId}> (${streaker.best} wins in a row)\n` : '') +
      `🎮 **${done.length}** match${done.length > 1 ? 'es' : ''} played this week`)
    .setFooter({ text: 'Weekly MVP = best net wins over the last 7 days' });
  return { embeds: [e], allowedMentions: { parse: [] } };
}

Object.assign(module.exports, {
  scoreOf, pts, scoreRule, leaderboardEntries, leaderboardEmbed, wrBar, signed, boardName, leaderboardMessage, refreshLeaderboard, refreshLeaderboardNow, hallOfFame, weeklyMvpMessage,
});
