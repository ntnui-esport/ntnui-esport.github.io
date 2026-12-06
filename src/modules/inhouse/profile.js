// Player-facing cards: /stats, match history, /profile, teammate variety (duo detection) and NTNUI Wrapped.

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, SectionBuilder, ThumbnailBuilder,
} = require('discord.js');
const { keepCase } = require('../../util/brand');
const { colors, inhouse: settings } = require('../../config');
const { GAMES, rankText, profileUrl, accountName } = require('./games');
const { hasAsset } = require('../../util/brand');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');
const Core = require('./core');
const Economy = require('./economy');
const Leaderboard = require('./leaderboard');
const Legacy = require('./legacy');
const Results = require('./results');
const Riot = require('./riot');

// ── Stats card ──────────────────────────────────────────────
function statsGames(gid, userId) {
  const list = Object.keys(GAMES).filter((g) => Core.profileOf(gid, userId, g) || Core.statsOf(gid, g)[userId]);
  return list.length ? list : ['lol'];
}

function statsEmbed(gid, user, game) {
  const def = GAMES[game];
  const prof = Core.profileOf(gid, user.id, game);
  const s = Core.statsOf(gid, game)[user.id] ?? { w: 0, l: 0, streak: 0 };
  const played = s.w + s.l;
  const wr = played ? Math.round((s.w / played) * 100) : 0;
  const net = s.w - s.l;
  const lb = Leaderboard.leaderboardEntries(gid, game).filter((e) => e.ranked);
  const pos = lb.findIndex((e) => e.userId === user.id);
  const needed = Math.max(0, (settings.minRankedGames ?? 10) - (s.w + s.l));
  const player = Core.ih(gid).players[user.id] ?? {};
  const url = profileUrl(game, prof);
  const streak = s.streak > 0 ? `${s.streak}W` : s.streak < 0 ? `${-s.streak}L` : '—';
  const t = (ms, style) => `<t:${Math.floor(ms / 1000)}:${style}>`;

  const lines = ['### 📈 General Statistics'];
  lines.push(`• **Account:** ${prof ? `[${accountName(game, prof)}](${url})` : '*not registered*'}`);
  if (typeof player.sp === 'number') lines.push(`• ${Economy.SP} **Studiepoeng:** ${Economy.spNum(player.sp)}`);
  lines.push(`• **Leaderboard:** ${pos >= 0 ? `**#${pos + 1}** of ${lb.length}` : needed && s.w + s.l ? `🌱 Provisional — **${needed}** more game${needed > 1 ? 's' : ''} to get ranked` : 'Unranked — play a match!'}`);
  if (prof) lines.push(`• **Peak rank (this season):** ${rankText(game, prof)}`);
  const nowRank = game === 'lol' ? Riot.liveText(prof?.live) : null;
  if (nowRank) lines.push(`• **Now (Solo/Duo):** ${nowRank}${prof.live.wins != null ? ` · ${prof.live.wins}W ${prof.live.losses}L` : ''} · checked <t:${Math.floor(prof.live.at / 1000)}:R>`);
  if (prof?.roles?.length) lines.push(`• **Roles:** ${prof.roles.map((r) => Core.roleLabel(game, r)).join(', ')}`);
  lines.push(`• **Score:** ${Leaderboard.pts(Leaderboard.scoreOf(s.w, s.l))} pts • **W/L:** ${s.w}W ${s.l}L (${wr}%) • **Net:** ${net > 0 ? '+' : ''}${net}`);
  lines.push(`• 🎮 **Games played:** ${played}${s.mvps ? ` • 🏅 **MVPs:** ${s.mvps}` : ''}`);
  if (s.legacyW || s.legacyL) lines.push(`• 📦 Includes **${s.legacyW ?? 0}W ${s.legacyL ?? 0}L** from the old inhouse bot`);

  lines.push('### 🏅 Match Records');
  lines.push(`• 🏆 Best win streak: **${s.best ?? 0}**`);
  lines.push(`• 😭 Worst loss streak: **${s.worstLoss ?? 0}**`);
  lines.push(`• ${s.streak > 0 ? '🔥' : s.streak < 0 ? '🧊' : '➖'} Current streak: **${streak}**`);
  const roleCounts = Object.entries(s.roles ?? {}).sort((a, b) => b[1] - a[1]);
  if (roleCounts.length) lines.push(`• 🎭 Most played: **${Core.roleLabel(game, roleCounts[0][0])}** (${roleCounts[0][1]})`);
  if (s.first) lines.push(`• 🏁 First match: ${t(s.first, 'D')}${s.last ? ` • Last: ${t(s.last, 'R')}` : ''}`);
  if (player.noShows) lines.push(`• ⚠️ Missed ready checks: **${player.noShows}**`);

  // 📚 Earlier seasons and the all-time record (from what End Season / leaderboard resets kept)
  const life = require('./history').lifetime(gid, game, user.id);
  if (life.past.length) {
    lines.push('### 📚 All Time');
    const lp = life.w + life.l;
    lines.push(`• **${life.w}W ${life.l}L** (${lp ? Math.round((life.w / lp) * 100) : 0}%) over **${life.seasons}** season${life.seasons === 1 ? '' : 's'}${life.mvps ? ` • 🏅 ${life.mvps} MVPs` : ''} • best streak **${life.best}**`);
    for (const p of life.past.slice(-4).reverse()) lines.push(`• ${p.name}: ${p.w}W ${p.l}L${p.rank ? ` · finished **#${p.rank.pos}** of ${p.rank.of}` : ''}`);
  }

  if (s.recent?.length) {
    lines.push('### 🕹️ Recent Matches');
    for (const r of s.recent.slice(0, 5)) {
      lines.push(`${r.won ? '✅' : '❌'} **#${r.id}**${r.role ? ` • ${Core.roleLabel(game, r.role)}` : ''}${r.map ? ` • ${r.map}` : ''} • ${t(r.at, 'R')}`);
    }
  }
  if (player.banned) lines.push('\n⛔ **Banned from inhouses**');

  return new EmbedBuilder()
    .setColor(def.color)
    .setAuthor({ name: `${user.displayName ?? user.globalName ?? user.username}'s Stats`, iconURL: user.displayAvatarURL?.() ?? undefined })
    .setTitle(`${def.logo} ${def.name} Inhouse`)
    .setThumbnail(user.displayAvatarURL?.({ size: 256 }) ?? null)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Tap a game below to switch • /stats @someone to check anyone' });
}

function statsMessage(gid, user, game) {
  const g = GAMES[game] ? game : statsGames(gid, user.id)[0];
  const e = statsEmbed(gid, user, g);
  const row = new ActionRowBuilder().addComponents(Object.values(GAMES).map((d) =>
    new ButtonBuilder().setCustomId(`ih:stats:${user.id}:${d.key}`).setLabel(d.name).setEmoji(d.logo)
      .setStyle(ButtonStyle.Primary).setDisabled(d.key === g)));
  return { embeds: [e], components: [row] };
}

// ── Match history (old bot + new bot) for /profile ──────────
/** Old-record keys that belong to this Discord user in this game (Riot ID / username / server nickname). */
function legacyKeysOf(gid, userId, game, displayName = null) {
  const keys = new Set();
  const p = Core.ih(gid).players[userId];
  const rows = Legacy.LEGACY[game] ?? [];
  if (game === 'lol') {
    const id = String(p?.lol?.riotId ?? '').toLowerCase();
    if (id) {
      for (const r of rows) {
        if (r.riotId.toLowerCase() === id || (r.aliases ?? []).some((a) => a.toLowerCase() === id)) {
          keys.add(Legacy.legacyKey(r));
          for (const a of r.aliases ?? []) keys.add(`riot:${a.toLowerCase()}`);
        }
      }
    }
  } else if (p?.username) {
    for (const r of rows) if (r.discord && r.discord.toLowerCase() === p.username.toLowerCase()) keys.add(Legacy.legacyKey(r));
  }
  const s = Core.statsOf(gid, game)[userId];
  if (s?.legacyKey) keys.add(s.legacyKey);
  // People without an old record: match the Discord name used in the old match posts
  for (const n of [displayName, p?.username]) if (n) keys.add(`name:${n}`);
  return keys;
}

/** Every game this player played (old + new bot), oldest first: { at, won, role, mates[] } */
function playerHistory(gid, userId, game, displayName = null) {
  const data = Core.ih(gid);
  const mine = legacyKeysOf(gid, userId, game, displayName);
  // Link old-record keys to Discord accounts that have registered since
  const keyToUser = new Map();
  for (const uid of Object.keys(data.players)) {
    if (uid === userId || Core.isDummy(uid)) continue;
    for (const k of legacyKeysOf(gid, uid, game)) if (!k.startsWith('name:')) keyToUser.set(k, uid);
  }
  const list = [];
  for (const g of Legacy.LEGACY_MATCHES[game] ?? []) {
    const inW = g.w.find((k) => mine.has(k));
    const inL = inW ? null : g.l.find((k) => mine.has(k));
    const me = inW ?? inL;
    if (!me) continue;
    const team = inW ? g.w : g.l;
    const other = inW ? g.l : g.w;
    list.push({ at: g.at, won: !!inW, role: g.roles?.[me] ?? null, mates: team.filter((k) => k !== me).map((k) => keyToUser.get(k) ?? k), opps: other.map((k) => keyToUser.get(k) ?? k) });
  }
  for (const m of Core.allMatches(gid)) {
    if (m.game !== game || m.status !== 'done' || m.test || !Results.inMatch(m, userId)) continue;
    const t = m.teams.findIndex((team) => team.some((p) => p.userId === userId));
    list.push({
      at: m.endedAt, won: m.winner === t + 1, role: m.teams[t].find((p) => p.userId === userId)?.role ?? null,
      mates: m.teams[t].map((p) => p.userId).filter((u) => u !== userId && !Core.isDummy(u)),
      opps: m.teams[1 - t].map((p) => p.userId).filter((u) => !Core.isDummy(u)),
      mins: Math.round((m.endedAt - m.createdAt) / 60000),
      mvp: (m.mvp?.winners ?? []).includes(userId),
    });
  }
  return list.sort((a, b) => a.at - b.at);
}

/** How to show a teammate: @mention if they're on Discord/registered, otherwise their old name. */
function mateName(game, k) {
  if (/^\d{15,20}$/.test(k)) return `<@${k}>`;
  if (k.startsWith('name:')) return `**${k.slice(5)}**`;
  const r = (Legacy.LEGACY[game] ?? []).find((x) => Legacy.legacyKey(x) === k);
  return `**${r ? (r.riotId.split('#')[0] || r.riotId) : k.replace(/^riot:@?/, '').split('#')[0]}**`;
}

// ── /profile: one card across all games ─────────────────────
function profileMessage(gid, user, displayName) {
  const data = Core.ih(gid);
  const name = displayName ?? user.globalName ?? user.username;
  const bar = (wr) => '▰'.repeat(Math.round(wr * 10)) + '▱'.repeat(10 - Math.round(wr * 10));
  const games = [];
  let totW = 0; let totL = 0; let totMvp = 0;

  for (const g of Object.keys(GAMES)) {
    const def = GAMES[g];
    const prof = Core.profileOf(gid, user.id, g);
    const s = Core.statsOf(gid, g)[user.id];
    if (!prof && !s) continue;
    const w = s?.w ?? 0; const l = s?.l ?? 0; const played = w + l;
    totW += w; totL += l; totMvp += s?.mvps ?? 0;

    // Old-bot + new-bot games → form, main role, best duo
    const hist = playerHistory(gid, user.id, g, displayName);
    const form = hist.slice(-5).map((x) => (x.won ? '🟩' : '🟥')).join('');
    const roleCount = {};
    const duo = {};
    for (const x of hist) {
      if (x.role) roleCount[x.role] = (roleCount[x.role] ?? 0) + 1;
      if (x.won) for (const k of x.mates) duo[k] = (duo[k] ?? 0) + 1;
    }
    const mainRole = Object.entries(roleCount).sort((a, b) => b[1] - a[1])[0]?.[0];
    const bestDuo = Object.entries(duo).sort((a, b) => b[1] - a[1])[0];

    const ranked = Leaderboard.leaderboardEntries(gid, g).filter((x) => x.ranked);
    const pos = ranked.findIndex((x) => x.userId === user.id);
    const toGo = Math.max(0, (settings.minRankedGames ?? 10) - played);
    const lines = [`### ${def.name}`];
    const nowRank = g === 'lol' ? Riot.liveText(prof?.live) : null;
    lines.push(prof ? `[${accountName(g, prof)}](${profileUrl(g, prof)}) · **${nowRank ? `Peak ${rankText(g, prof)}` : rankText(g, prof)}**${nowRank ? ` · now ${nowRank}` : ''}` : '*Not registered*');
    const life = require('./history').lifetime(gid, g, user.id);
    if (played) {
      lines.push(pos >= 0
        ? `🏆 **#${pos + 1}** of ${ranked.length} · **${Leaderboard.pts(Leaderboard.scoreOf(w, l))} pts**`
        : `🌱 Provisional · **${toGo}** more game${toGo === 1 ? '' : 's'} to get ranked`);
      lines.push(`\`${bar(w / played)}\` **${Math.round((w / played) * 100)}%** · ${w}W ${l}L`);
      const extras = [];
      if (s.streak >= 2) extras.push(`🔥 ${s.streak} win streak`);
      else if (s.streak <= -2) extras.push(`🧊 ${-s.streak} loss streak`);
      if (s.best) extras.push(`best streak ${s.best}`);
      if (s.mvps) extras.push(`🏅 ${s.mvps} MVP${s.mvps > 1 ? 's' : ''}`);
      if (extras.length) lines.push(extras.join(' · '));
      const more = [];
      if (form) more.push(`Form ${form}`);
      if (mainRole) more.push(`Main ${Core.roleLabel(g, mainRole)}`);
      if (bestDuo && bestDuo[1] >= 2) more.push(`🤝 Best duo ${mateName(g, bestDuo[0])} (${bestDuo[1]} wins together)`);
      if (more.length) lines.push(`-# ${more.join(' · ')}`);
      if (life.past.length) lines.push(`-# 📚 All time: ${life.w}W ${life.l}L over ${life.seasons} seasons${life.past.some((p) => p.rank) ? ` · best finish #${Math.min(...life.past.filter((p) => p.rank).map((p) => p.rank.pos))}` : ''}`);
    } else if (life.past.length) {
      lines.push(`📚 No games yet this season · all time **${life.w}W ${life.l}L** over ${life.seasons} season${life.seasons === 1 ? '' : 's'}`);
    } else if (hist.length) {
      // Played with the old bot, but has no old record on the leaderboard
      const hw = hist.filter((x) => x.won).length;
      const more = [`Form ${form}`];
      if (mainRole) more.push(`Main ${Core.roleLabel(g, mainRole)}`);
      if (bestDuo && bestDuo[1] >= 2) more.push(`🤝 Best duo ${mateName(g, bestDuo[0])} (${bestDuo[1]} wins together)`);
      lines.push(`📜 ${hist.length} old-bot game${hist.length > 1 ? 's' : ''} found (${hw}W ${hist.length - hw}L) — not counted on the leaderboard`, `-# ${more.join(' · ')}`);
    } else lines.push('-# No games yet — jump into the queue!');
    games.push({ g, text: lines.join('\n') });
  }

  const c = new ContainerBuilder().setAccentColor(colors.primary);
  const total = totW + totL;
  const head = `## ${keepCase(name)}\n-# NTNUI E-Sport inhouse profile\n` +
    (total ? `🎮 **${total}** games · **${totW}W ${totL}L** (${Math.round((totW / total) * 100)}%)${totMvp ? ` · 🏅 **${totMvp}** MVP${totMvp > 1 ? 's' : ''}` : ''}` : '🎮 No inhouse games yet') +
    (typeof data.players[user.id]?.sp === 'number' ? `\n${Economy.SP} **${Economy.spNum(data.players[user.id].sp)}** Studiepoeng` : '') +
    (data.players[user.id]?.shop?.title ? `\n🏷️ *${data.players[user.id].shop.title}*` : '');
  const avatar = user.displayAvatarURL?.({ size: 256 });
  if (avatar) c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(head)).setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)));
  else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));

  if (!games.length) {
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent('Not registered for any inhouse yet. Find the registration panel and press your game! 📝'));
  }
  for (const x of games) {
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    if (hasAsset(`logo-${x.g}.png`)) {
      c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(x.text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(`attachment://logo-${x.g}.png`)));
    } else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`${GAMES[x.g].logo} ${x.text.replace(/^### /, '### ')}`));
  }
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# /stats for the full card per game · /leaderboard for the rankings'));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

// ── Teammate variety ("duo" detection) ──────────────────────
/** How often each pair of players was on the same team in this game's recent matches. */
function teammateCounts(gid, game) {
  const recent = Core.allMatches(gid).filter((m) => m.game === game && m.status === 'done' && !m.test)
    .sort((a, b) => b.endedAt - a.endedAt).slice(0, settings.duoLookbackMatches ?? 20);
  // Recent games count more: last game 1, the one before 0.85, then 0.72, …
  const decay = settings.duoRecency ?? 0.85;
  const counts = new Map();
  recent.forEach((m, age) => {
    const w = decay ** age;
    for (const team of m.teams) {
      const ids = team.map((p) => p.userId).sort();
      for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) {
        const k = `${ids[x]}|${ids[y]}`;
        counts.set(k, (counts.get(k) ?? 0) + w);
      }
    }
  });
  return counts;
}
function duoCost(gid, game) {
  const counts = teammateCounts(gid, game);
  if (!counts.size) return undefined;
  const per = settings.duoPenalty ?? 35;
  const teamCost = (t) => {
    const ids = t.map((p) => p.userId).sort();
    let c = 0;
    for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) c += Math.min(5, counts.get(`${ids[x]}|${ids[y]}`) ?? 0);
    return c * per;
  };
  return (A, B) => teamCost(A) + teamCost(B);
}

// ── 🎁 NTNUI Wrapped ────────────────────────────────────────
function semesterOf(ms = Date.now()) {
  const d = DateTime.fromMillis(ms).setZone(TZ);
  return d.month >= 8
    ? { name: `Autumn ${d.year}`, start: DateTime.fromObject({ year: d.year, month: 8, day: 1 }, { zone: TZ }).toMillis() }
    : { name: `Spring ${d.year}`, start: DateTime.fromObject({ year: d.year, month: 1, day: 1 }, { zone: TZ }).toMillis() };
}
function wrappedMessage(gid, user, displayName) {
  const sem = semesterOf();
  const name = displayName ?? user.globalName ?? user.username;
  const all = [];
  for (const g of Object.keys(GAMES)) for (const x of playerHistory(gid, user.id, g, displayName)) if (x.at >= sem.start) all.push({ ...x, game: g });
  all.sort((a, b) => a.at - b.at);
  const c = new ContainerBuilder().setAccentColor(0xe0409a);
  const head = `# 🎁 NTNUI Wrapped\n## ${keepCase(name)}'s ${sem.name}`;
  const avatar = user.displayAvatarURL?.({ size: 256 });
  if (avatar) c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(head)).setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)));
  else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  if (!all.length) {
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(`No inhouse games this semester yet — your ${sem.name} story starts in the queue! 🎮` +
      (typeof Core.ih(gid).players[user.id]?.sp === 'number' ? `\n\n### ${Economy.SP} ${Economy.spNum(Core.ih(gid).players[user.id].sp)} Studiepoeng\n-# Bet on matches with 🔮 in #ongoing-matches` : '')));
    return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  }
  const w = all.filter((x) => x.won).length;
  const l = all.length - w;
  const perGame = Object.keys(GAMES).map((g) => [g, all.filter((x) => x.game === g).length]).filter(([, n]) => n);
  const tally = (pick) => { const t = {}; for (const x of all) for (const k of pick(x)) t[k] = (t[k] ?? 0) + 1; return Object.entries(t).sort((a, b) => b[1] - a[1]); };
  const duo = tally((x) => (x.won ? x.mates.map((k) => `${x.game}|${k}`) : []))[0];
  const rivals = {};
  for (const x of all) for (const k of x.opps ?? []) { const r = (rivals[`${x.game}|${k}`] ??= { n: 0, w: 0 }); r.n++; if (x.won) r.w++; }
  const rival = Object.entries(rivals).sort((a, b) => b[1].n - a[1].n || a[1].w - b[1].w)[0];
  const months = tally((x) => [DateTime.fromMillis(x.at).setZone(TZ).toFormat('LLLL')])[0];
  const role = tally((x) => (x.role ? [`${x.game}|${x.role}`] : []))[0];
  const mvps = all.filter((x) => x.mvp).length;
  let best = 0; let cur = 0;
  for (const x of all) { cur = x.won ? cur + 1 : 0; best = Math.max(best, cur); }
  const hours = Math.round((all.reduce((sum, x) => sum + (x.mins ?? 35), 0) / 60) * 10) / 10;
  const show = (key) => { const [g, k] = key.split('|'); return mateName(g, k); };
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : (w.endsWith('s') ? 'es' : 's')}`;
  const blocks = [
    `### 🎮 ${pl(all.length, 'game')} played\n-# ${perGame.map(([g, n]) => `${GAMES[g].logo} ${n}`).join(' · ')} · about **${hours} hours** of inhouses`,
    `### 🏆 ${pl(w, 'win')} · ${pl(l, 'loss')}\n-# ${Math.round((w / all.length) * 100)}% win rate${best >= 2 ? ` · longest win streak **${best}** 🔥` : ''}`,
    duo && duo[1] >= 2 ? `### 🤝 Best duo: ${show(duo[0])}\n-# ${duo[1]} wins together` : null,
    rival && rival[1].n >= 2 ? `### ⚔️ Biggest rival: ${show(rival[0])}\n-# Faced ${rival[1].n} times · you went ${rival[1].w}–${rival[1].n - rival[1].w}` : null,
    mvps ? `### 🏅 ${mvps} MVP${mvps > 1 ? 's' : ''}\n-# Voted best player of the match by your teammates` : null,
    (() => {
      const p = Core.ih(gid).players[user.id];
      if (typeof p?.sp !== 'number') return null;
      const st = p.spStats ?? {};
      const bits = [st.betWon ? `+${Economy.spNum(st.betWon)} from predictions` : null, st.bounty ? `+${Economy.spNum(st.bounty)} from bounties` : null, st.bestWin ? `best bet **+${Economy.spNum(st.bestWin)}**` : null].filter(Boolean);
      return `### ${Economy.SP} ${Economy.spNum(p.sp)} Studiepoeng\n-# ${bits.length ? bits.join(' · ') : 'Bet on a match with 🔮 to grow your stack'}`;
    })(),
    months ? `### 📅 Most active month: ${months[0]}\n-# ${pl(months[1], 'game')}` : null,
    role ? `### 🎯 Favourite role: ${Core.roleLabel(role[0].split('|')[0], role[0].split('|')[1])}\n-# ${pl(role[1], 'game')}${perGame.length > 1 ? ` in ${GAMES[role[0].split('|')[0]].name}` : ''}` : null,
  ].filter(Boolean);
  for (const b of blocks) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(b));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# 💜 Get yours with /wrapped'));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

Object.assign(module.exports, {
  statsGames, statsEmbed, statsMessage, legacyKeysOf, playerHistory, mateName, profileMessage, teammateCounts, duoCost, semesterOf, wrappedMessage,
});
