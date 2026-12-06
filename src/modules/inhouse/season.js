// ─── 🏁 End Season ──────────────────────────────────────────
// One button in the board panel:
//   1. backup, 2. season recap + Hall of Fame per game in general, 3. 🏆 champion roles (top 3 per game),
//   4. Wrapped DMs, 5. archive + fresh leaderboards, 6. Studiepoeng → 20% kept + 500.
// The hidden skill rating is kept (people don't get worse because a season ended).
// Undo is possible for 24 hours; market items (colors, titles, flair) are removed when that window closes.

const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
} = require('discord.js');

const I = () => require('./index')._;
const UNDO_MS = 24 * 3_600_000;
const KEEP = () => I().settings.seasonKeepPercent ?? 20;
const FRESH = () => I().settings.seasonFreshSP ?? 500;

const seasonNo = (gid) => I().ih(gid).seasonNumber ?? 1;
const seasonName = (gid) => `Season ${seasonNo(gid)}`;

async function generalChannel(client, gid) {
  const d = I().ih(gid);
  const id = d.generalChannelId ?? Object.values(d.games ?? {}).map((g) => g?.announceChannelId).find(Boolean) ?? d.recapChannelId;
  return id ? client.channels.fetch(id).catch(() => null) : null;
}

/** Numbers for the overall recap (all games, this season only). */
function seasonFacts(gid) {
  const d = I().ih(gid);
  const since = d.seasonStartedAt ?? 0;
  const ms = I().allMatches(gid).filter((m) => m.status === 'done' && !m.test && !m.casual && (m.endedAt ?? 0) >= since); // includes the archive (matches older than 30 days)
  const players = new Set(ms.flatMap((m) => m.teams.flat().map((p) => p.userId)).filter((u) => !I().isDummy(u)));
  const minutes = ms.reduce((t, m) => t + Math.max(0, ((m.endedAt ?? 0) - (m.createdAt ?? 0)) / 60000), 0);
  const count = (arr) => Object.entries(arr.reduce((o, k) => { if (k) o[k] = (o[k] ?? 0) + 1; return o; }, {})).sort((a, b) => b[1] - a[1])[0];
  const topMap = count(ms.map((m) => m.map));
  const topRole = count(ms.flatMap((m) => m.teams.flat().map((p) => p.role)).filter((r) => r && r !== 'fill' && r !== 'any'));
  const bounty = ms.flatMap((m) => (m.bountyClaims ?? []).map((b) => ({ ...b, game: m.game }))).sort((a, b) => (b.worth ?? 0) - (a.worth ?? 0))[0];
  const pred = {};
  for (const m of ms) for (const [u, t] of Object.entries(m.predictions ?? {})) { const p = (pred[u] ??= { c: 0, t: 0 }); p.t++; if (t === m.winner) p.c++; }
  const oracle = Object.entries(pred).filter(([, p]) => p.t >= 3).sort((a, b) => b[1].c / b[1].t - a[1].c / a[1].t || b[1].c - a[1].c)[0];
  const rich = I().richest(gid, 1)[0];
  const bestBet = ms.flatMap((m) => m.betResult?.results ?? []).sort((a, b) => b.profit - a.profit)[0];
  return { ms, players, hours: Math.round(minutes / 60), topMap, topRole, bounty, oracle, rich, bestBet };
}

function recapMessage(gid, f) {
  const { SP, spNum, GAMES } = I();
  const perGame = Object.keys(GAMES).map((g) => [g, f.ms.filter((m) => m.game === g).length]).filter(([, n]) => n);
  const roleName = (id) => { for (const g of Object.values(GAMES)) { const r = g.roles?.find((x) => x.id === id); if (r) return `${r.emoji} ${r.label}`; } return id; };
  const lines = [
    `🎮 **${f.ms.length}** matches · 👥 **${f.players.size}** players · ⏱️ about **${f.hours}** hours of inhouses`,
    perGame.length ? perGame.map(([g, n]) => `${GAMES[g].logo} ${GAMES[g].short ?? GAMES[g].name}: **${n}**`).join(' · ') : null,
    '',
    f.bounty ? `💰 **Biggest bounty:** ${SP} ${spNum(f.bounty.worth ?? 0)} collected on <@${f.bounty.userId}>` : null,
    f.oracle ? `🔮 **The Oracle:** <@${f.oracle[0]}> called ${f.oracle[1].c} of ${f.oracle[1].t} matches right` : null,
    f.bestBet?.profit > 0 ? `🎰 **Best bet:** <@${f.bestBet.u}> won **+${spNum(f.bestBet.profit)}** in one match` : null,
    f.rich ? `${SP} **Richest player:** <@${f.rich[0]}> with **${spNum(f.rich[1].sp)}** Studiepoeng` : null,
    f.topMap ? `🗺️ **Most played map:** ${f.topMap[0].replace(/^[^:]+:\s*/, '')} (${f.topMap[1]}×)` : null,
    f.topRole ? `🎭 **Most popular role:** ${roleName(f.topRole[0])}` : null,
  ].filter((l) => l !== null);
  const c = new ContainerBuilder().setAccentColor(0xf5c542)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://ntnui-banner.jpg')))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 🏁 ${seasonName(gid)} Recap\n${lines.join('\n')}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### 🌱 A New Season Starts Now\n• Leaderboards are fresh — the old ones are saved in the Hall of Fame below\n• Everyone keeps **${KEEP()}%** of their Studiepoeng **+ ${spNum(FRESH())}**\n• Your personal season Wrapped is in your DMs 🎁\n\n-# Thank you for an amazing season, GG everyone! 💜`));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

const isRealId = (u) => /^\d{15,21}$/.test(u) && !I().isDummy(u);

/** End the season. Returns a short summary for the board member who pressed it. */
async function endSeason(client, gid, byUserId) {
  const x = I();
  const d = x.ih(gid);
  const live = Object.values(d.matches).filter((m) => m.status === 'live' && !m.test);
  if (live.length) return { error: `There ${live.length > 1 ? `are ${live.length} matches` : 'is a match'} still live. Finish or cancel ${live.length > 1 ? 'them' : 'it'} first.` };
  if (d.lastSeasonEnd && !d.lastSeasonEnd.final) return { error: 'The last season ended less than 24 hours ago. Wait until it can no longer be undone, or undo it first.' };
  const name = seasonName(gid);
  const guild = await client.guilds.fetch(gid).catch(() => null);

  // 1. Backup + snapshot for undo
  await x.postBackup(client, gid, `Backup before ending ${name}`).catch(() => {});
  const snapshot = JSON.parse(JSON.stringify({
    stats: d.stats, seasons: d.seasons ?? {}, seasonNumber: d.seasonNumber ?? 1, seasonStartedAt: d.seasonStartedAt ?? null,
    wallets: Object.fromEntries(Object.entries(d.players).filter(([, p]) => typeof p.sp === 'number').map(([u, p]) => [u, { sp: p.sp, spStats: p.spStats ?? null }])),
  }));

  // 2. Recap + Hall of Fame per game, in general
  const facts = seasonFacts(gid);
  const gen = await generalChannel(client, gid);
  const posted = [];
  const recapMsg = await gen?.send(recapMessage(gid, facts)).catch(() => null);
  if (recapMsg) posted.push([recapMsg.channelId, recapMsg.id]);
  const champions = {};
  for (const game of Object.keys(x.GAMES)) {
    const hof = x.hallOfFame(gid, game, name);
    if (!hof) continue;
    ((d.seasons ??= {})[game] ??= []).push(hof.archive);
    const m = await gen?.send(hof.message).catch(() => null);
    if (m) posted.push([m.channelId, m.id]);
    const ranked = x.leaderboardEntries(gid, game).filter((e) => e.ranked && isRealId(e.userId));
    champions[game] = ranked.slice(0, 3).map((e) => e.userId);
  }

  // 3. 🏆 Champion roles (top 3 ranked per game, permanent)
  const roleIds = [];
  for (const [game, ids] of Object.entries(champions)) {
    if (!ids.length || !guild) continue;
    const role = await guild.roles.create({ name: `🏆 ${name} Champion · ${x.GAMES[game].name}`.slice(0, 100), color: 0xf5c542, reason: `${name} ended`, permissions: [] }).catch(() => null);
    if (!role) continue;
    roleIds.push(role.id);
    for (const u of ids) { const mem = await guild.members.fetch(u).catch(() => null); await mem?.roles.add(role).catch(() => {}); }
  }

  // 4. Wrapped DMs — built now (before the reset, so they show this season), sent slowly in the background
  const players = [...facts.players].filter((u) => isRealId(u) && x.wantsDm(gid, u));
  const wrapped = [];
  for (const u of players) {
    const user = await client.users.fetch(u).catch(() => null);
    if (user) wrapped.push([user, x.wrappedMessage(gid, user, user.displayName ?? user.username)]);
  }
  (async () => {
    for (const [user, msg] of wrapped) { await user.send(msg).catch(() => {}); await new Promise((r) => setTimeout(r, 400)); }
  })().catch(() => {});

  // 5. Fresh leaderboards (hidden rating kept) + 6. Studiepoeng: keep 20% + 500
  // 📚 The full season stats of every player are kept for good (lifetime stats and old seasons are built from them)
  (d.seasonStats ??= {})[seasonNo(gid)] = { name, startedAt: d.seasonStartedAt ?? null, endedAt: Date.now(), stats: JSON.parse(JSON.stringify(d.stats)) };
  for (const game of Object.keys(x.GAMES)) d.stats[game] = {};
  for (const [u, p] of Object.entries(d.players)) {
    if (typeof p.sp !== 'number') continue;
    const before = p.sp;
    p.sp = Math.round(p.sp * (KEEP() / 100)) + FRESH();
    p.spStats = { betWon: 0, betLost: 0, bounty: 0, bestWin: 0 };
    if (p.sp !== before) x.spLedger(gid, u, p.sp - before, p.sp, `${name} ended: keep ${KEEP()}% + ${FRESH()}`, `season:${seasonNo(gid)}`);
  }
  d.seasonNumber = seasonNo(gid) + 1;
  d.seasonStartedAt = Date.now();
  d.lastSeasonEnd = { name, at: Date.now(), by: byUserId, undoUntil: Date.now() + UNDO_MS, snapshot, roleIds, posted, champions };
  x.store.save();
  for (const game of Object.keys(x.GAMES)) x.refreshLeaderboard(client, gid, game).catch(() => {});
  x.audit(gid, byUserId, 'season ended', { after: name }); x.store.save();
  x.log(client, gid, `🏁 <@${byUserId}> ended **${name}** — recap posted, ${roleIds.length} champion role(s) given, leaderboards reset. Can be undone until <t:${Math.floor(d.lastSeasonEnd.undoUntil / 1000)}:f>.`);
  return { name, matches: facts.ms.length, players: facts.players.size, roles: roleIds.length, dms: players.length, recapUrl: recapMsg?.url ?? null, undoUntil: d.lastSeasonEnd.undoUntil };
}

/** Undo the last End Season (within 24 hours). */
async function undoSeason(client, gid, byUserId) {
  const x = I();
  const d = x.ih(gid);
  const last = d.lastSeasonEnd;
  if (!last || last.final) return { error: 'There is no season end to undo (it can only be undone within 24 hours).' };
  const s = last.snapshot;
  d.stats = s.stats;
  d.seasons = s.seasons;
  d.seasonNumber = s.seasonNumber;
  d.seasonStartedAt = s.seasonStartedAt ?? undefined;
  for (const [u, w] of Object.entries(s.wallets)) {
    const p = d.players[u];
    if (!p) continue;
    const before = typeof p.sp === 'number' ? p.sp : 0;
    p.sp = w.sp; if (w.spStats) p.spStats = w.spStats;
    if (p.sp !== before) x.spLedger(gid, u, p.sp - before, p.sp, `${last.name} end undone`, `season:${s.seasonNumber}`);
  }
  if (d.seasonStats) delete d.seasonStats[s.seasonNumber];
  const guild = await client.guilds.fetch(gid).catch(() => null);
  for (const id of last.roleIds ?? []) await guild?.roles.delete(id, 'Season end undone').catch(() => {});
  for (const [ch, msg] of last.posted ?? []) { const c = await client.channels.fetch(ch).catch(() => null); await c?.messages.delete(msg).catch(() => {}); }
  delete d.lastSeasonEnd;
  x.store.save();
  for (const game of Object.keys(x.GAMES)) x.refreshLeaderboard(client, gid, game).catch(() => {});
  x.audit(gid, byUserId, 'season end undone', { before: last.name }); x.store.save();
  x.log(client, gid, `↩️ <@${byUserId}> **undid** the end of ${last.name} — stats, Studiepoeng and leaderboards are back.`);
  return { name: last.name };
}

/** Runs every tick: once the undo window is over, clear market items and drop the snapshot. */
async function tick(client, gid) {
  const d = I().ih(gid);
  const last = d.lastSeasonEnd;
  if (!last || last.final || Date.now() < last.undoUntil) return;
  last.final = true;
  delete last.snapshot;
  I().store.save();
  await require('./shop').clearSeasonItems(client, gid).catch((err) => console.error('[season] clearing items', err));
}

function status(gid) {
  const d = I().ih(gid);
  return { name: seasonName(gid), startedAt: d.seasonStartedAt ?? null, canUndo: !!(d.lastSeasonEnd && !d.lastSeasonEnd.final), lastEnd: d.lastSeasonEnd ?? null };
}

module.exports = { endSeason, undoSeason, tick, status, seasonFacts, recapMessage, seasonName };
