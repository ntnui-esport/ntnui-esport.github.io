// ─── 8. Inhouse queues (League of Legends, Overwatch, Valorant) ──────────────
// • Players register once per game with their account + PEAK rank (📝 registration panel → pop-up form).
// • Queue panel with role buttons; inhouse staff can open/close/clear it.
// • When 10 players are in, everyone gets a ready check.
// • Teams are balanced on declared rank — same total AND same spread, role by role.
// • The bot creates a lobby channel + a text & voice channel per team, posts all
//   op.gg / tracker links, the drafter (LoL) or the map (OW/Val) and who hosts the lobby.
// • Players vote on the result; the leaderboard (score = net wins + activity bonus) updates automatically.

const {
  SlashCommandBuilder, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  PermissionFlagsBits: P, MessageFlags, OverwriteType, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, UserSelectMenuBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder,
  SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ThumbnailBuilder,
} = require('discord.js');
const store = require('../../store');
const { keepCase } = require('../../util/brand');
const MAPS = require('./maps');
const { colors, inhouse: settings } = require('../../config');
const { ok, fail, chunk, respond } = require('../../util/embeds');
const { GAMES, LOL_TIERS, VAL_TIERS, OW_TIERS, rating, rankText, profileUrl, accountName, cap, owTrackerUrl, owRankRating, tierDiv, isUnranked, lolLive, lolShort } = require('./games');
const { lolCurrentRank, lolAccount, lolRankByPuuid, owCurrentRanks } = require('./rankcheck');
const { balance } = require('./balance');
const { BANNER, LIVE_BANNER, hasAsset } = require('../../util/brand');
const { syncEmojis, emoji } = require('../../util/emojis');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');

const QUEUE_SIZE = 10;

// ── Temporary messages (queue channel stays clean) ──
// Remembered in the data file, so they still get deleted if the bot restarts in between.
let CLIENT = null; // set in init — lets deleteLater delete right on time
function deleteLater(gid, channelId, messageId, ms) {
  if (!channelId || !messageId) return;
  const entry = { channelId, messageId, at: Date.now() + ms };
  (ih(gid).cleanup ??= []).push(entry);
  store.save();
  // On time (the 30-second tick is only the backup, e.g. after a restart)
  if (CLIENT) setTimeout(() => runCleanup(CLIENT, gid).then((ch) => ch && store.save()).catch(() => {}), ms + 250);
}
async function runCleanup(client, gid) {
  const data = ih(gid);
  if (!data.cleanup?.length) return false;
  const now = Date.now();
  const due = data.cleanup.filter((x) => x.at <= now);
  if (!due.length) return false;
  data.cleanup = data.cleanup.filter((x) => x.at > now);
  for (const x of due) {
    const ch = await client.channels.fetch(x.channelId).catch(() => null);
    await ch?.messages.delete(x.messageId).catch(() => {});
  }
  return true;
}

// ── Test mode: fake "dummy" players (IDs 900000000000000001–…099) ──
// Dummies never get stats, never touch the leaderboard, auto-ready, auto-vote and auto-ban maps.
const DUMMY_PREFIX = '9000000000000000';
const dummyId = (n) => `${DUMMY_PREFIX}${String(n).padStart(2, '0')}`;
const isDummy = (id) => typeof id === 'string' && id.length === 18 && id.startsWith(DUMMY_PREFIX);

// Runs updates of the same message one after another, so two updates at once can never
// post duplicate leaderboards or create two #ongoing-matches channels.
const locks = new Map();
function serial(key, fn) {
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, next);
  next.finally(() => { if (locks.get(key) === next) locks.delete(key); }).catch(() => {});
  return next;
}
const readyTimers = new Map();

// ── State helpers ───────────────────────────────────────────
const ih = (gid) => store.guild(gid).inhouse;
const gameCfg = (gid, game) => (ih(gid).games[game] ??= { open: true, maps: null, recentMaps: [] });
const queueOf = (gid, game) => (ih(gid).queues[game] ??= []);
const statsOf = (gid, game) => (ih(gid).stats[game] ??= {});
const profileOf = (gid, userId, game) => ih(gid).players[userId]?.[game] ?? null;
const mapsOf = (gid, game) => gameCfg(gid, game).maps ?? GAMES[game].defaultMaps ?? [];

function isStaff(member, gid) {
  if (!member) return false;
  if (member.permissions?.has?.(P.ManageGuild)) return true;
  const role = ih(gid).staffRoleId;
  const roles = member.roles?.cache ?? member.roles; // full member, or the raw role list Discord sometimes sends
  return Boolean(role && (roles?.has?.(role) || (Array.isArray(roles) && roles.includes(role))));
}

function liveMatchOf(gid, userId) {
  return Object.values(ih(gid).matches).find((m) => m.status === 'live' && m.teams.flat().some((p) => p.userId === userId));
}

function queuedGameOf(gid, userId) {
  return Object.keys(GAMES).find((g) => queueOf(gid, g).some((e) => e.userId === userId));
}

// Lobbies that are in their ready check (several can run at once)
const pendingOf = (gid, userId) => Object.entries(ih(gid).ready).find(([, rc]) => rc.entries?.some((e) => e.userId === userId));
const pendingFor = (gid, game) => Object.values(ih(gid).ready).filter((rc) => rc.game === game);
const liveFor = (gid, game) => Object.values(ih(gid).matches).filter((m) => m.status === 'live' && m.game === game);

// 📚 Finished matches: recent ones live in data.matches (with channels, votes, …); after 30 days a compact
// copy moves to data.matchArchive so profiles, Wrapped and season recaps keep the whole history.
function archiveRecord(m) {
  return {
    id: m.id, game: m.game, status: m.status, winner: m.winner ?? null, map: m.map ?? null, createdAt: m.createdAt, endedAt: m.endedAt ?? null,
    teams: (m.teams ?? []).map((t) => t.map((p) => ({ userId: p.userId, role: p.role ?? null, rating: p.rating ?? null, ...(p.filled ? { filled: true } : {}) }))),
    captains: m.captains ?? null,
    mvp: m.mvp?.winners?.length ? { winners: m.mvp.winners, decided: true } : null,
    bountyClaims: (m.bountyClaims ?? []).map((b) => ({ userId: b.userId, streak: b.streak, worth: b.worth, share: b.share, by: b.by })),
    predictions: m.predictions ?? undefined, betResult: m.betResult ?? undefined, learnDelta: m.learnDelta ?? undefined, runbackOf: m.runbackOf ?? undefined,
    archived: true,
  };
}
/** Every match the bot has, newest data first: live/recent ones plus the archive (no test matches in the archive). */
const allMatches = (gid) => { const d = ih(gid); return [...Object.values(d.matches), ...Object.values(d.matchArchive ?? {}).filter((a) => !d.matches[a.id])]; };
const roleDef = (game, roleId) => GAMES[game].roles.find((r) => r.id === roleId);
const roleLabel = (game, roleId) => {
  if (roleId === 'fill') return `${GAMES[game].fill.emoji} ${GAMES[game].fill.label}`;
  const r = roleDef(game, roleId);
  return r ? `${r.emoji} ${r.label}` : '';
};

// ── Queue panel ─────────────────────────────────────────────
// Queue panel in Discord's "Components V2" layout: one panel with a coloured
// side bar, the queue spots by role, a filling progress bar and the buttons all inside it.

function panelMessage(gid, game, media = null) {
  const def = GAMES[game];
  const cfg = gameCfg(gid, game);
  const q = queueOf(gid, game);
  const pending = pendingFor(gid, game).length;
  const live = liveFor(gid, game).length;
  const sep = (big = false) => new SeparatorBuilder().setDivider(true).setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);

  const nextMs = nextSessionMs(cfg.schedule);
  const nextT = nextMs ? Math.floor(nextMs / 1000) : null;
  const header = [
    `## ${def.name}`,
    cfg.open
      ? `🟢 **Open** · ${def.queueLabel} · ⚖️ teams balanced by rank`
      : `🔒 **Closed** · ${nextT ? `opens <t:${nextT}:R> (<t:${nextT}:f>)` : 'opens again before the next session'}`,
  ].join('\n');

  // One line per player, in the order they joined: who + what they queued as + rank
  // No ranks in the queue (people found it intimidating) — ranks and op.gg links show in the match lobby instead
  const line = (e) => {
    const role = e.role ? ` · ${e.role === 'fill' ? `${def.fill.emoji} \`${def.fill.label}\`` : `${roleDef(game, e.role).emoji} \`${roleDef(game, e.role).label}\``}` : '';
    const streak = statsOf(gid, game)[e.userId]?.streak ?? 0;
    const flame = streak >= (settings.bountyStreak ?? 4) ? ` 🔥${streak}` : '';
    const duoMark = duoOfUser(gid, game, e.userId) ? ' 👯' : '';
    const flair = ih(gid).players[e.userId]?.shop?.flair ? ` ${ih(gid).players[e.userId].shop.flair}` : ''; // ⭐ market item
    return `<@${e.userId}>${flair}${flame}${duoMark}${role}`;
  };
  // One line per player in the order they joined, a divider after every 5 (each group of 5 is one lobby's worth)
  const groups = [];
  for (let k = 0; k < q.length; k += 5) groups.push(q.slice(k, k + 5).map(line).join('\n'));
  const n0 = q.length;
  const block = n0 >= QUEUE_SIZE ? '🟩' : n0 >= QUEUE_SIZE - 2 ? '🟨' : '🟪';
  const bar = block.repeat(n0) + '⬛'.repeat(Math.max(0, QUEUE_SIZE - n0));
  const status = n0 >= QUEUE_SIZE ? 'full — ready check incoming!' : n0 === 0 ? 'be the first to join' : `${QUEUE_SIZE - n0} spot${QUEUE_SIZE - n0 === 1 ? '' : 's'} left`;

  const leftFor = (r) => r.perTeam * 2 - q.filter((e) => e.role === r.id).length;

  const info = [
    cfg.open ? [def.fillMinTier ? `${def.fill.label} is ${cap(def.fillMinTier)}+ only` : null,
      'when it fills, everyone gets a DM and a ready check'].filter(Boolean).join(' · ').replace(/^w/, 'W') : null,
    pending ? `⏳ ${pending} lobby${pending > 1 ? 'ies' : ''} in ready check` : null,
    live ? `⚔️ ${live} match${live > 1 ? 'es' : ''} live` : null,
    cfg.open && nextSessionText(cfg.schedule) ? `📅 ${nextSessionText(cfg.schedule)}` : null,
    def.hasMaps ? `🗺️ ${mapsOf(gid, game).map((x) => x.replace(/^[^:]+: /, '')).join(', ')}` : null,
  ].filter(Boolean).map((l) => `-# ${l}`).join('\n');

  const joinButtons = def.roles.length
    // A role is greyed out once all its spots are taken (e.g. 2 tops in League)
    ? [...def.roles.map((r) => { const full = leftFor(r) <= 0; const tot = r.perTeam * 2; return new ButtonBuilder().setCustomId(`ih:join:${game}:${r.id}`).setLabel(cfg.open ? `${r.label} ${tot - leftFor(r)}/${tot}` : r.label).setEmoji(r.emoji).setStyle(full ? ButtonStyle.Secondary : ButtonStyle.Primary).setDisabled(full); }),
      new ButtonBuilder().setCustomId(`ih:join:${game}:fill`).setLabel(def.fill.label).setEmoji(def.fill.emoji).setStyle(ButtonStyle.Primary)]
    : [new ButtonBuilder().setCustomId(`ih:join:${game}:any`).setLabel('Join Queue').setEmoji('➕').setStyle(ButtonStyle.Primary)];
  if (!cfg.open) joinButtons.forEach((btn) => btn.setDisabled(true));
  joinButtons.push(new ButtonBuilder().setCustomId(`ih:duobtn:${game}`).setLabel('Duo').setEmoji('👯').setStyle(ButtonStyle.Secondary));

  const n = q.length;
  const accent = !cfg.open ? colors.muted : n >= QUEUE_SIZE ? 0x22c55e : n >= QUEUE_SIZE - 2 ? 0xf2c94c : def.color; // grey → game colour → gold (almost full) → green (full)
  const container = new ContainerBuilder().setAccentColor(accent);
  if (hasAsset(`logo-${game}.png`)) {
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(`attachment://logo-${game}.png`)));
  } else container.addTextDisplayComponents(new TextDisplayBuilder().setContent(header));
  container.addSeparatorComponents(sep());
  if (cfg.open) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### 👥 Queue · ${n}/${QUEUE_SIZE}\n${bar}  **${status}**${groups.length ? `\n\n${groups[0]}` : ''}`.slice(0, 2000)));
    for (const g of groups.slice(1)) container.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(g.slice(0, 2000)));
  }
  else container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### 💤 Queue closed\n${nextT ? `Opens <t:${nextT}:F>, see you then!` : 'Staff open it again before the next session.'}`));
  // 🎞️ League: rotating champion art (a GIF Discord plays by itself) · other games: the NTNUI banner
  container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(media ?? BANNER)));
  const hype = cfg.open ? hypeLine(gid, game) : null;
  const foot = ((hype ? `${hype}\n` : '') + info).trim();
  if (foot) container.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(foot.slice(0, 1200)));
  container
    .addSeparatorComponents(sep())
    .addActionRowComponents(...chunk(joinButtons, 5).map((b) => new ActionRowBuilder().addComponents(b)))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:leave:${game}`).setLabel('Leave Queue').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('cp:prefs').setLabel('My Preferences').setEmoji('🎛️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`ih:manage:${game}`).setLabel('Manage Queue').setEmoji('⚙️').setStyle(ButtonStyle.Secondary),
    ));

  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** 🔥 One small line that makes the panel feel alive: hottest streak, bounties, last result. */
function hypeLine(gid, game) {
  const bits = [];
  const st = statsOf(gid, game);
  const hot = Object.entries(st).filter(([id, x]) => !isLegacyKey(id) && !isDummy(id) && !hasLeft(gid, id) && (x?.streak ?? 0) >= 3).sort((a, b) => b[1].streak - a[1].streak)[0];
  if (hot) bits.push(`🔥 <@${hot[0]}> is on a ${hot[1].streak}-win streak`);
  try { const b = require('./shop').placedBounties(gid).length; if (b) bits.push(`💰 ${b} bount${b === 1 ? 'y' : 'ies'} out`); } catch { /* market off */ }
  const last = Object.values(ih(gid).matches).filter((m) => m.game === game && m.status === 'done' && !m.test && m.winner).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
  if (last) bits.push(`last game: ${last.winner === 1 ? 'Blue' : 'Red'} won #${last.id}`);
  return bits.length ? `-# ${bits.join(' · ')}` : null;
}

// 🎞️ The League GIF is uploaded once and then kept on every edit (no re-upload → edits stay instant).
let panelClient = null;
function gifFor(gid, game) {
  if (game !== 'lol') return null;
  return require('./queuegif').get(() => { // a new GIF is ready (new day / first start): show it everywhere
    if (!panelClient) return;
    for (const g of store.guildIds()) if (store.guild(g).inhouse?.games?.lol?.panelMessageId) refreshPanel(panelClient, g, 'lol').catch(() => {});
  });
}
/** The queue panel, ready to send or edit. `upload` = attach the GIF even if one is already on the message. */
async function panelPayload(client, gid, game, upload = false) {
  if (client) panelClient = client;
  const cfg = gameCfg(gid, game);
  const gif = gifFor(gid, game);
  if (!gif) return panelMessage(gid, game);
  const { NAME } = require('./queuegif');
  const msg = panelMessage(gid, game, `attachment://${NAME}`);
  if (!upload && cfg.gifKey === gif.key && cfg.gifAttachId) return { ...msg, attachments: [{ id: cfg.gifAttachId }] };
  return { ...msg, files: [{ attachment: gif.buf, name: NAME }], _gifKey: gif.key };
}
/** Remember which uploaded file is the GIF, so later edits can keep it. */
function rememberGif(gid, game, payload, message) {
  if (!payload?._gifKey || !message?.attachments) return;
  const att = message.attachments.find?.((a) => a.name === require('./queuegif').NAME);
  if (!att) return;
  const cfg = gameCfg(gid, game);
  cfg.gifKey = payload._gifKey; cfg.gifAttachId = att.id; store.save();
}
const noMeta = (p) => { const { _gifKey, ...rest } = p; return rest; };

// ── Staff control panel (opened privately with ⚙️ Manage Queue) ──
/** Make test dummies (one per role in `roles`, null = no role) with random mid ranks. Returns their ids. */
function makeDummies(gid, game, roles) {
  const data = ih(gid);
  const busy = new Set([
    ...Object.values(data.queues ?? {}).flat().map((e) => e.userId),
    ...Object.values(data.ready ?? {}).flatMap((rc) => rc.entries.map((e) => e.userId)),
    ...Object.values(data.matches).filter((m) => m.status === 'live').flatMap((m) => m.teams.flat().map((p) => p.userId)),
  ]);
  const any = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const out = [];
  for (let n = 1; n <= 99 && out.length < roles.length; n++) {
    const id = dummyId(n);
    if (busy.has(id)) continue;
    const role = roles[out.length];
    let prof;
    if (game === 'lol') prof = { riotId: `Dummy${n}#TEST`, link: 'https://op.gg/lol', region: 'euw', tier: any(['GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND']), div: 1 + Math.floor(Math.random() * 4), lp: 0, roles: [role] };
    else if (game === 'val') prof = { riotId: `Dummy${n}#TEST`, link: 'https://tracker.gg/valorant', tier: any(['GOLD', 'PLATINUM', 'DIAMOND', 'ASCENDANT']), div: 1 + Math.floor(Math.random() * 3), roles: [] };
    else prof = { battletag: `Dummy${n}#1${String(n).padStart(4, '0')}`, link: 'https://tracker.gg/overwatch', ranks: { [role]: { tier: any(['GOLD', 'PLATINUM', 'DIAMOND', 'MASTER']), div: 1 + Math.floor(Math.random() * 5) } }, roles: [role] };
    data.players[id] = { ...(data.players[id] ?? {}), test: true, username: `dummy${n}`, [game]: { ...prof, adjust: 0, learned: 0, updatedAt: Date.now() } };
    out.push(id);
  }
  return out;
}

/** 🧪 Test Match (Manage Queue): a full match with you + 9 bots — skips the queue and ready check. */
async function quickTest(i, gid, game) {
  const def = GAMES[game];
  const data = ih(gid);
  const prof = profileOf(gid, i.user.id, game);
  if (!prof) return fail(i, `Register for ${def.name} first (📝 Register on the queue panel) — the test match uses your profile.`);
  if (!gameCfg(gid, game).queueChannelId) return fail(i, `Set up ${def.name} first with \`/inhouse setup\`.`);
  if (Object.values(data.matches).some((m) => m.status === 'live' && inMatch(m, i.user.id))) return fail(i, 'You\'re already in a live match — finish or cancel it first (⚙️ Staff Settings → Cancel Match).');
  await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  data.queues[game] = queueOf(gid, game).filter((e) => e.userId !== i.user.id);
  const slots = [];
  for (const r of def.roles) for (let n = 0; n < r.perTeam * 2; n++) slots.push(r.id);
  let myRole = null;
  if (slots.length) {
    myRole = (prof.roles ?? []).find((r) => slots.includes(r)) ?? (game === 'ow' ? Object.keys(prof.ranks ?? {}).find((r) => slots.includes(r)) : null) ?? slots[0];
    slots.splice(slots.indexOf(myRole), 1);
  }
  const dummies = makeDummies(gid, game, slots.length ? slots : Array(def.teamSize * 2 - 1).fill(null));
  const entries = [{ userId: i.user.id, role: myRole, joinedAt: Date.now() }, ...dummies.map((id) => ({ userId: id, role: data.players[id][game].roles?.[0] ?? null, joinedAt: Date.now() }))];
  store.save();
  log(i.client, gid, `🧪 <@${i.user.id}> started a ${gTag(game)} test match with ${dummies.length} bots`);
  const m = await createMatch(i.client, gid, game, entries, null).catch((err) => { console.error('[inhouse] test match', err); return null; });
  await refreshPanel(i.client, gid, game).catch(() => {});
  if (!m) return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('Couldn\'t start the test match — check the console for errors.')] }).catch(() => {});
  return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🧪 Test Match #${m.id} Started`)
    .setDescription(`You + ${dummies.length} bots${myRole ? ` · you're **${roleLabel(game, myRole)}**` : ''}. Head to <#${m.channels.lobby}>.\n-# Bots act on their own: captains, ${game === 'lol' ? 'the draft' : 'the map veto'}, and they follow your winner vote. Nothing counts for stats. Clean up with 🧹 Remove Test Bots.`)] }).catch(() => {});
}

/** 🧹 Remove all test bots + cancel test matches. */
async function cleanTests(client, gid, byUser) {
  const data = ih(gid);
  for (const g of Object.keys(GAMES)) data.queues[g] = queueOf(gid, g).filter((e) => !isDummy(e.userId));
  for (const [pid, rc] of Object.entries(data.ready)) {
    const dummies = rc.entries.filter((e) => isDummy(e.userId)).map((e) => e.userId);
    if (dummies.length) await failReadyCheck(client, gid, pid, dummies, 'were test dummies');
  }
  let cancelled = 0;
  for (const m of Object.values(data.matches).filter((x) => x.status === 'live' && x.test)) { await cancelMatch(client, gid, m, byUser); cancelled++; }
  removeIdleDummies(gid);
  for (const g of Object.keys(GAMES)) await refreshPanel(client, gid, g);
  log(client, gid, `🧪 <@${byUser}> removed all test dummies${cancelled ? ` and cancelled ${cancelled} test match(es)` : ''}`);
  return cancelled;
}

async function managePanel(i, gid, game) {
  const def = GAMES[game];
  const cfg = gameCfg(gid, game);
  const q = queueOf(gid, game);
  const pending = pendingFor(gid, game);
  const live = liveFor(gid, game);
  const lines = [
    `**Status:** ${cfg.open ? '🟢 Open' : '🔒 Closed'}`,
    `**In queue:** ${q.length} / ${QUEUE_SIZE}`,
    `**Ready checks running:** ${pending.length}`,
    `**Live matches:** ${live.length ? live.map((m) => `[#${m.id}](https://discord.com/channels/${gid}/${m.channels.lobby})`).join(', ') : 'none'}`,
  ];
  const next = nextSessionText(cfg.schedule);
  if (next) lines.push(`**Schedule:** ${next}`);
  if (q.length) lines.push('', '**Queue ranks** (only staff see these):', ...q.map((e) => {
    const prof = profileOf(gid, e.userId, game);
    let rk = rankText(game, prof, e.role && e.role !== 'fill' ? e.role : undefined);
    if (game === 'lol' && prof && !isUnranked(prof)) { const live = lolLive(prof); rk = `Peak ${lolShort(prof)}${live ? ` · Now ${lolShort(live)}` : ''}`; }
    return `<@${e.userId}> · ${rk}`;
  }));
  const e = new EmbedBuilder().setColor(def.color).setTitle(`⚙️ Manage ${def.name} queue`).setDescription(lines.join('\n'))
    .setFooter({ text: 'Only you can see this • sub/swap/rebalance a live match: /inhouse sub, swap, rebalance' });

  const rows = [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ih:mtoggle:${game}`).setLabel(cfg.open ? 'Close queue' : 'Open queue').setEmoji(cfg.open ? '🔒' : '🔓').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`ih:mopenping:${game}`).setLabel('Open & ping role').setEmoji('📣').setStyle(ButtonStyle.Primary).setDisabled(cfg.open),
    new ButtonBuilder().setCustomId(`ih:mclear:${game}`).setLabel('Clear queue').setEmoji('🧹').setStyle(ButtonStyle.Danger).setDisabled(!q.length),
    new ButtonBuilder().setCustomId(`ih:mrefresh:${game}`).setLabel('Refresh').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    (() => { const n = Object.values(ih(gid).duoPending ?? {}).filter((x) => x.game === game).length;
      return new ButtonBuilder().setCustomId(`ih:mduos:${game}`).setLabel(`Duo Requests${n ? ` (${n})` : ''}`).setEmoji('👯').setStyle(n ? ButtonStyle.Success : ButtonStyle.Secondary); })(),
  ), new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ih:mtest:${game}`).setLabel('Test Match (You + Bots)').setEmoji('🧪').setStyle(ButtonStyle.Success),
    ...(game === 'lol' ? [new ButtonBuilder().setCustomId(`ih:mdraft:${game}`).setLabel('Test Draft').setEmoji('🎯').setStyle(ButtonStyle.Success)] : []),
    new ButtonBuilder().setCustomId(`ih:mtestclean:${game}`).setLabel('Remove Test Bots').setEmoji('🧹').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`ih:msplit:${game}`).setLabel(`Split a Duo${duosOf(gid, game).length ? ` (${duosOf(gid, game).length})` : ''}`).setEmoji('✂️').setStyle(ButtonStyle.Secondary).setDisabled(!duosOf(gid, game).length),
  )];
  const everyone = [...q.map((x) => ({ ...x, where: 'queue' })), ...pending.flatMap((rc) => rc.entries.map((x) => ({ ...x, where: 'ready check' })))].slice(0, 25);
  if (everyone.length) {
    const members = await Promise.all(everyone.map((x) => i.guild.members.fetch(x.userId).catch(() => null)));
    const roleName = (r) => (r === 'fill' ? def.fill.label : roleDef(game, r)?.label ?? 'Player');
    const menu = new StringSelectMenuBuilder().setCustomId(`ih:mkick:${game}`).setPlaceholder('👢 Dequeue a player…')
      .addOptions(everyone.map((x, n) => ({
        label: (members[n]?.displayName ?? x.userId).slice(0, 100),
        value: x.userId,
        description: `${x.role ? roleName(x.role) : 'Player'} • ${rankText(game, profileOf(gid, x.userId, game), x.role && x.role !== 'fill' ? x.role : undefined)} • in ${x.where}`.slice(0, 100),
      })));
    rows.push(new ActionRowBuilder().addComponents(menu));
  }
  return { embeds: [e], components: rows };
}

/** Update the panel from a button click; old embed-style panels get replaced by the new layout. */
async function updatePanel(i, gid, game) {
  if (i.message?.flags?.has?.(MessageFlags.IsComponentsV2)) {
    const p = await panelPayload(i.client, gid, game);
    if (!p._gifKey) return i.update(p); // instant (the GIF is already on the message, or there is none)
  }
  await i.deferUpdate().catch(() => {});
  return refreshPanel(i.client, gid, game);
}

function refreshPanel(client, gid, game) { return serial(`panel:${gid}:${game}`, () => refreshPanelNow(client, gid, game)); }
async function refreshPanelNow(client, gid, game) {
  const cfg = gameCfg(gid, game);
  if (!cfg.queueChannelId || !cfg.panelMessageId) return;
  const ch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  if (!ch) return;
  let payload = await panelPayload(client, gid, game);
  let edited = await ch.messages.edit(cfg.panelMessageId, noMeta(payload)).catch(() => null);
  if (!edited && payload.attachments) { // the kept GIF is gone (message replaced?) → upload it again
    payload = await panelPayload(client, gid, game, true);
    edited = await ch.messages.edit(cfg.panelMessageId, noMeta(payload)).catch(() => null);
  }
  if (edited) { rememberGif(gid, game, payload, edited); return; }
  // Old-style panel (or deleted) → replace it with a new one
  await ch.messages.delete(cfg.panelMessageId).catch(() => {});
  payload = await panelPayload(client, gid, game, true);
  const msg = await ch.send(noMeta(payload)).catch(() => null);
  if (msg) { cfg.panelMessageId = msg.id; rememberGif(gid, game, payload, msg); store.save(); }
}

// ── Records from the old inhouse bot ────────────────────────
// Legacy records live under "riot:<riot id>" keys until someone registers with that Riot ID.
// Old records live outside the public repo (privacy). Missing files → nothing to import (tests, fresh installs).
const optionalContent = (name) => { try { return require(`../../content/${name}`); } catch (err) { if (err.code !== 'MODULE_NOT_FOUND') throw err; return []; } };
const LEGACY = { lol: optionalContent('legacy-lol'), ow: optionalContent('legacy-ow'), val: optionalContent('legacy-val') };
const LEGACY_MATCHES = optionalContent('legacy-matches');
const LEGACY_STREAKS_VERSION = 2; // bump when old-bot streak data is updated
// Old records keyed by Discord username (Overwatch) vs. Riot ID (League)
const legacyKey = (r) => `riot:${r.discord ? `@${r.discord.toLowerCase()}` : r.riotId.toLowerCase()}`;
const isLegacyKey = (k) => k.startsWith('riot:');

function importLegacy(gid) {
  const data = ih(gid);
  data.legacyImported ??= {};
  let changed = false;
  for (const [game, rows] of Object.entries(LEGACY)) {
    if (data.legacyImported[game]) continue;
    const stats = statsOf(gid, game);
    for (const r of rows) {
      stats[legacyKey(r)] = { w: r.w, l: r.l, streak: r.streak ?? 0, best: r.best ?? 0, worstLoss: r.worstLoss ?? 0, legacy: true, riotId: r.riotId, discord: r.discord, aliases: r.aliases ?? [] };
    }
    data.legacyImported[game] = Date.now();
    data.legacyStreaks = { ...(data.legacyStreaks ?? {}), [game]: LEGACY_STREAKS_VERSION };
    changed = true;
  }
  // Servers that imported before streaks existed: add the old bot's streaks now
  for (const [game, rows] of Object.entries(LEGACY)) {
    data.legacyStreaks ??= {};
    if ((data.legacyStreaks[game] === true ? 1 : data.legacyStreaks[game] ?? 0) >= LEGACY_STREAKS_VERSION) continue;
    const stats = statsOf(gid, game);
    for (const r of rows) {
      if (r.streak === undefined) continue;
      const ids = [r.riotId, ...(r.aliases ?? [])].map((x) => x.toLowerCase());
      const key = legacyKey(r);
      if (stats[key]) Object.assign(stats[key], { streak: r.streak, best: r.best, worstLoss: r.worstLoss });
      // Already merged onto a Discord account
      for (const [userId, p] of Object.entries(data.players)) {
        const s = stats[userId];
        if (!s || !ids.includes(String(p[game]?.riotId ?? '').toLowerCase())) continue;
        const fresh = s.w - (s.legacyW ?? 0) + s.l - (s.legacyL ?? 0) === 0; // no new games yet
        if (fresh) s.streak = r.streak;
        s.best = Math.max(s.best ?? 0, r.best ?? 0);
        s.worstLoss = Math.max(s.worstLoss ?? 0, r.worstLoss ?? 0);
      }
    }
    data.legacyStreaks[game] = LEGACY_STREAKS_VERSION;
    changed = true;
  }
  // Anyone already registered gets their old record straight away
  for (const userId of Object.keys(data.players)) {
    for (const game of Object.keys(LEGACY)) if (mergeLegacy(gid, userId, game)) changed = true;
  }
  if (changed) store.save();
}

/** Moves an old-bot record onto a registered player's Discord account. Returns true if something was merged. */
function mergeLegacy(gid, userId, game) {
  const prof = profileOf(gid, userId, game);
  if (!prof) return false;
  const stats = statsOf(gid, game);
  const id = String(prof.riotId ?? '').toLowerCase();
  const uname = String(ih(gid).players[userId]?.username ?? '').toLowerCase();
  const key = Object.keys(stats).find((k) => isLegacyKey(k) && (
    (stats[k].discord ? uname && stats[k].discord.toLowerCase() === uname
      : id && (k === `riot:${id}` || (stats[k].aliases ?? []).some((a) => a.toLowerCase() === id)))));
  if (!key) return false;
  const old = stats[key];
  const s = (stats[userId] ??= { w: 0, l: 0, streak: 0 });
  if (s.w + s.l === 0) s.streak = old.streak ?? 0; // carry the old streak if they haven't played here yet
  s.best = Math.max(s.best ?? 0, old.best ?? 0);
  s.worstLoss = Math.max(s.worstLoss ?? 0, old.worstLoss ?? 0);
  s.w += old.w;
  s.l += old.l;
  s.legacyW = (s.legacyW ?? 0) + old.w;
  s.legacyL = (s.legacyL ?? 0) + old.l;
  s.legacyKey = key; // remembered so old match history can be linked to this account
  delete stats[key];
  return true;
}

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
  return Object.entries(statsOf(gid, game))
    .map(([userId, s]) => ({ userId, ...s, games: s.w + s.l, net: s.w - s.l, wr: s.w + s.l ? s.w / (s.w + s.l) : 0 }))
    .filter((e) => e.games > 0 && !hasLeft(gid, e.userId))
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
    if (!isLegacyKey(e.userId)) return `<@${e.userId}>`;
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
  const prof = isLegacyKey(e.userId) ? null : profileOf(gid, e.userId, game);
  const full = prof ? accountName(game, prof) : e.riotId ?? ih(gid).players[e.userId]?.username ?? null;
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
    if (n === 0 && !isLegacyKey(e.userId)) avatar = (await client?.users.fetch(e.userId).catch(() => null))?.displayAvatarURL({ size: 128 }) ?? null;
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

function refreshLeaderboard(client, gid, game) { return serial(`lb:${gid}:${game}`, () => refreshLeaderboardNow(client, gid, game)); }
async function refreshLeaderboardNow(client, gid, game) {
  const cfg = gameCfg(gid, game);
  if (!cfg.leaderboardChannelId) return;
  const ch = await client.channels.fetch(cfg.leaderboardChannelId).catch(() => null);
  if (!ch) return;
  const payload = await leaderboardMessage(client, gid, game);
  const edited = cfg.leaderboardMessageId ? await ch.messages.edit(cfg.leaderboardMessageId, payload).catch(() => null) : null;
  if (edited) return;
  // Old-style (or deleted) leaderboard → replace it
  if (cfg.leaderboardMessageId) await ch.messages.delete(cfg.leaderboardMessageId).catch(() => {});
  const msg = await ch.send(payload).catch(() => null);
  if (msg) { cfg.leaderboardMessageId = msg.id; store.save(); }
}

// ── Registration ────────────────────────────────────────────
const gameChoice = (o) => o.setName('game').setDescription('Which game').setRequired(true)
  .addChoices({ name: 'League of Legends', value: 'lol' }, { name: 'Overwatch', value: 'ow' }, { name: 'Valorant', value: 'val' });
const tierChoices = (tiers) => tiers.map((t) => ({ name: cap(t), value: t }));

// Profile links are REQUIRED — the account name is read from the link.
const safeDecode = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
const RIOT_ID = /^[^#]{3,16}#[\p{L}\p{N}]{2,5}$/u;

/** EUW op.gg link → { riotId, link } or { error } */
function parseOpgg(input) {
  const s = String(input).trim();
  if (!/op\.gg/i.test(s)) return { error: 'Please paste your **op.gg link** (open op.gg, search your name on EUW, copy the address).' };
  const m = s.match(/summoners?\/([a-z0-9]+)\/([^/?#]+)/i);
  if (!m) return { error: 'That op.gg link doesn\'t look like a profile. It should look like `https://op.gg/lol/summoners/euw/Name-TAG`.' };
  if (m[1].toLowerCase() !== 'euw') return { error: `Inhouses are **EUW only** — that link is for **${m[1].toUpperCase()}**.` };
  const nameTag = safeDecode(m[2]).replace(/\+/g, ' ').trim();
  const dash = nameTag.lastIndexOf('-');
  const riotId = dash > 0 ? `${nameTag.slice(0, dash)}#${nameTag.slice(dash + 1)}` : '';
  if (!RIOT_ID.test(riotId)) return { error: 'I couldn\'t read your Riot ID from that link. It should end in `Name-TAG`.' };
  const [name, tag] = riotId.split('#');
  return { riotId, link: `https://op.gg/lol/summoners/euw/${encodeURIComponent(name)}-${encodeURIComponent(tag)}` };
}

/** tracker.gg Valorant link → { riotId, link } or { error } */
function parseValTracker(input) {
  const s = String(input).trim();
  const m = s.match(/tracker\.gg\/valorant\/profile\/riot\/([^/?]+)/i);
  if (!m) return { error: 'Please paste your **tracker.gg Valorant link**, e.g. `https://tracker.gg/valorant/profile/riot/Name%23TAG/overview`.' };
  const riotId = safeDecode(m[1]).trim().replace(/\s*#\s*/, '#');
  if (!RIOT_ID.test(riotId)) return { error: 'I couldn\'t read your Riot ID from that link.' };
  return { riotId, link: `https://tracker.gg/valorant/profile/riot/${encodeURIComponent(riotId)}/overview` };
}

/** tracker.gg Overwatch link (or just a BattleTag) → { battletag, link } or { error }. Old Overbuff links still work. */
function parseOwLink(input) {
  const s = String(input).trim();
  let tag = null;
  let m;
  if ((m = s.match(/tracker\.gg\/overwatch\/profile\/[a-z]+\/([^/?#\s]+)/i))) {
    tag = safeDecode(m[1]).replace(/-(\d{3,6})$/, '#$1');
  } else if ((m = s.match(/overbuff\.com\/players\/(?:[a-z]+\/)?([^/?#\s]+)/i))) {
    const raw = safeDecode(m[1]);
    const dash = raw.lastIndexOf('-');
    if (dash > 0) tag = `${raw.slice(0, dash)}#${raw.slice(dash + 1)}`;
  } else if (/^[^\s#/]{2,12}#\d{3,6}$/u.test(s)) {
    tag = s; // a plain BattleTag
  } else {
    return { error: 'Please paste your **tracker.gg Overwatch** profile link (`https://tracker.gg/overwatch/profile/battlenet/Name%2312345/overview`), or just your BattleTag like `Name#12345`.' };
  }
  if (!tag || !/^[^#]{2,12}#\d{3,6}$/u.test(tag)) return { error: 'I couldn\'t read your BattleTag from that. It should look like `Name#12345`.' };
  return { battletag: tag, link: owTrackerUrl(tag) };
}

// ── Admin log (staff-only channel: registrations, queue activity, matches, staff actions) ──
// Staff log lines are small embeds; the colour on the left shows what kind of event it is
const LOG_COLORS = [
  [/^(➕|🙋|✅|📈|👯)/u, 0x22c55e], // joins, subs in, rank ups, duos → green
  [/^(➖|👋|⏳|💤)/u, 0x6b7280], // leaves, timeouts → grey
  [/^(🏆|🏅|🏁|💰)/u, 0xf5b301], // results, MVPs → gold
  [/^(🔔|🎮|⚔️|🔁|🗺️)/u, 0x8b5cf6], // queue pops, matches, runbacks → purple
  [/^(🗳️|🔮)/u, 0x3b82f6], // votes, predictions → blue
  [/^(🆘|⚠️|⏰|🛠️)/u, 0xf97316], // sub requests, warnings, staff changes → orange
  [/^(❌|🚫|🚩)/u, 0xef4444], // cancels, bans, reports → red
];
const logColor = (text) => LOG_COLORS.find(([re]) => re.test(text.replace(/^<a?:\w+:\d+>\s*/, '')))?.[1] ?? colors.primary;

async function adminLog(client, gid, what) {
  const id = ih(gid).logChannelId;
  if (!id) return;
  const ch = await client.channels.fetch(id).catch(() => null);
  if (!ch) return;
  const payload = typeof what === 'string'
    ? { embeds: [new EmbedBuilder().setColor(logColor(what)).setDescription(`${what} · <t:${Math.floor(Date.now() / 1000)}:t>`.slice(0, 4000))], allowedMentions: { parse: [] }, keepEmbeds: true }
    : { embeds: [what.setTimestamp()], allowedMentions: { parse: [] }, keepEmbeds: true };
  await ch.send(payload).catch(() => {});
}
const log = (client, gid, what) => { adminLog(client, gid, what).catch(() => {}); };
const gTag = (game) => `${GAMES[game].logo} ${GAMES[game].short}`;
const roleTxt = (game, role) => (!role ? '' : role === 'fill' ? ` as ${GAMES[game].fill?.label ?? 'Fill'}` : ` as ${roleLabel(game, role)}`);

/** Admin log card for a new / updated registration, with what changed. */
function registrationLog(gid, user, game, prof, prev, merged) {
  const def = GAMES[game];
  const isNew = !prev || !Object.keys(prev).length;
  const fmtRoles = (p) => (p?.roles ?? []).map((r) => roleLabel(game, r)).join(', ') || '—';
  const ranks = game === 'ow'
    ? Object.keys(prof.ranks ?? {}).map((r) => `${ROLE_NAME(r)}: **${rankText(game, prof, r)}**`).join(' · ')
    : `**${rankText(game, prof)}**`;
  const lines = [
    `**Player:** <@${user.id}> (\`${user.username}\`)`,
    `**Account:** [${accountName(game, prof)}](${profileUrl(game, prof)})`,
    `**Peak rank:** ${ranks}`,
    def.roles.length ? `**Roles:** ${fmtRoles(prof)}` : null,
    `**Balance rating:** ${rating(game, prof)}${prof.adjust ? ` (incl. staff adjust ${prof.adjust > 0 ? '+' : ''}${prof.adjust})` : ''}${prof.learned ? ` (incl. learned ${prof.learned > 0 ? '+' : ''}${prof.learned})` : ''}`,
    merged ? '📦 Old-bot record was merged onto this account' : null,
  ].filter(Boolean);
  if (!isNew) {
    const changes = [];
    if (accountName(game, prev) !== accountName(game, prof)) changes.push(`Account: ${accountName(game, prev)} ➜ ${accountName(game, prof)}`);
    const before = game === 'ow' ? Object.keys(prev.ranks ?? {}).map((r) => `${ROLE_NAME(r)} ${rankText(game, prev, r)}`).join(', ') : rankText(game, prev);
    const after = game === 'ow' ? Object.keys(prof.ranks ?? {}).map((r) => `${ROLE_NAME(r)} ${rankText(game, prof, r)}`).join(', ') : rankText(game, prof);
    if (before !== after) changes.push(`Rank: ${before} ➜ ${after}`);
    if (fmtRoles(prev) !== fmtRoles(prof)) changes.push(`Roles: ${fmtRoles(prev)} ➜ ${fmtRoles(prof)}`);
    const dr = rating(game, prof) - rating(game, prev);
    if (dr) changes.push(`Rating: ${rating(game, prev)} ➜ ${rating(game, prof)} (${dr > 0 ? '+' : ''}${dr})`);
    lines.push('', `**Changed:** ${changes.length ? `\n${changes.map((c) => `• ${c}`).join('\n')}` : 'nothing'}`);
  }
  return new EmbedBuilder().setColor(isNew ? colors.success : colors.warning)
    .setTitle(`${def.logo} ${isNew ? 'New registration' : 'Registration updated'} — ${def.name}`)
    .setDescription(lines.join('\n'))
    .setThumbnail(user.displayAvatarURL({ size: 64 }));
}

/**
 * Compare a registration with the player's CURRENT rank (League via Riot API, Overwatch via OverFast).
 * Returns { text, flag } — flag = true when something looks off — or null when no check is possible.
 */
async function rankCheck(game, prof) {
  const fmt = (t, d, lp) => rankText(game === 'ow' ? 'lol' : game, { tier: t, div: d, lp }).replace(/ \(0 LP\)$/, '');
  if (game === 'lol') {
    const cur = await lolCurrentRank(prof.riotId, prof.puuid);
    if (cur.skipped) return null;
    if (cur.error) return { text: `⚪ ${cur.error}`, flag: false };
    if (cur.notFound) return { text: `⚠️ **${prof.riotId}** wasn't found on EUW. Wrong Riot ID, or not an EUW account?`, flag: true };
    if (cur.unranked) return { text: '⚪ Currently **unranked** in Solo/Duo — can\'t compare.', flag: false };
    const base = { ...prof, adjust: 0, learned: 0 };
    const claimed = rating('lol', base);
    if (isUnranked(prof)) {
      const nowR = rating('lol', { tier: cur.tier, div: cur.div, lp: cur.lp });
      const txt = `Current Solo/Duo: **${rankText('lol', { tier: cur.tier, div: cur.div, lp: cur.lp })}** · ${cur.wins}W ${cur.losses}L`;
      return nowR > claimed + 200
        ? { text: `🚩 ${txt}\nThey registered as **Unranked**, but they're ranked well above where Unranked players are balanced. Ask them to enter their real peak.`, flag: true }
        : { text: `✅ ${txt}\nRegistered as Unranked — close enough to how Unranked is balanced.`, flag: false };
    }
    const now = rating('lol', { tier: cur.tier, div: cur.div, lp: cur.lp });
    const nowTxt = `Current Solo/Duo: **${rankText('lol', { tier: cur.tier, div: cur.div, lp: cur.lp })}** · ${cur.wins}W ${cur.losses}L`;
    if (now > claimed + 50) return { text: `🚩 ${nowTxt}\nThat's **higher** than the peak they registered (${rankText('lol', prof)}). Possible sandbagging — ask them to update.`, flag: true };
    if (claimed - now >= 400) return { text: `⚠️ ${nowTxt}\nThat's **${Math.round((claimed - now) / 100)} divisions** below the peak they registered (${rankText('lol', prof)}). Could be a real drop — or an inflated peak.`, flag: true };
    return { text: `✅ ${nowTxt}\nFits the registered peak (${rankText('lol', prof)}).`, flag: false };
  }
  if (game === 'ow') {
    const cur = await owCurrentRanks(prof.battletag);
    if (cur.error) return { text: `⚪ ${cur.error}`, flag: false };
    if (cur.notFound) return { text: `⚠️ **${prof.battletag}** wasn't found. Wrong BattleTag?`, flag: true };
    if (cur.private) return { text: '⚪ Career profile is **private** — can\'t check. (In-game: Options → Social → Career Profile Visibility → Public)', flag: false };
    const out = [];
    let flag = false;
    for (const r of ['tank', 'dps', 'support']) {
      const mine = prof.ranks?.[r];
      const live = cur.ranks?.[r];
      if (!mine && !live) continue;
      const label = r === 'dps' ? 'DPS' : cap(r);
      if (!live) { out.push(`⚪ ${label}: registered ${tierDiv(mine)}, no current rank`); continue; }
      const liveTxt = `${cap(live.tier)} ${live.div}`;
      if (!mine) { out.push(`⚪ ${label}: currently ${liveTxt} (not registered)`); continue; }
      const d = owRankRating(live) - owRankRating(mine);
      if (d > 50) { flag = true; out.push(`🚩 ${label}: currently **${liveTxt}** — higher than registered peak ${tierDiv(mine)}`); }
      else if (d <= -500) { flag = true; out.push(`⚠️ ${label}: currently **${liveTxt}** — a tier+ below registered peak ${tierDiv(mine)}`); }
      else out.push(`✅ ${label}: currently ${liveTxt} (registered ${tierDiv(mine)})`);
    }
    return out.length ? { text: out.join('\n'), flag } : { text: '⚪ No competitive ranks visible this season.', flag: false };
  }
  return null; // Valorant: no rank data available to bots
}

// ── Registration: panel buttons → pop-up form ──────────────
const OW_ALIASES = {
  bronze: 'BRONZE', b: 'BRONZE', silver: 'SILVER', s: 'SILVER', gold: 'GOLD', g: 'GOLD',
  platinum: 'PLATINUM', plat: 'PLATINUM', p: 'PLATINUM', emerald: 'EMERALD', em: 'EMERALD', e: 'EMERALD',
  diamond: 'DIAMOND', dia: 'DIAMOND', d: 'DIAMOND', master: 'MASTER', masters: 'MASTER', m: 'MASTER',
  grandmaster: 'GRANDMASTER', gm: 'GRANDMASTER', champion: 'CHAMPION', champ: 'CHAMPION', c: 'CHAMPION',
};
const UNRANKED_WORDS = /^(unranked|unrank|unrated|none|no ?rank|ur|ikke ?rangert|-)$/i;
function parseOwRank(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[\s-]+/g, '');
  if (!t) return null;
  if (UNRANKED_WORDS.test(String(text).trim())) return { tier: 'UNRANKED', div: null };
  const m = t.match(/^([a-z]+)([1-5])$/);
  if (!m || !OW_ALIASES[m[1]]) return { error: true };
  return { tier: OW_ALIASES[m[1]], div: Number(m[2]) };
}
// Typed ranks: "Diamond 2 45 LP", "d2 45", "Master 250 LP", "gm 600", "Immortal 2", "Radiant 450 RR"
const TIER_ALIASES = {
  lol: { iron: 'IRON', i: 'IRON', bronze: 'BRONZE', b: 'BRONZE', silver: 'SILVER', s: 'SILVER', gold: 'GOLD', g: 'GOLD',
    platinum: 'PLATINUM', plat: 'PLATINUM', p: 'PLATINUM', emerald: 'EMERALD', em: 'EMERALD', e: 'EMERALD',
    diamond: 'DIAMOND', dia: 'DIAMOND', d: 'DIAMOND', master: 'MASTER', masters: 'MASTER', m: 'MASTER',
    grandmaster: 'GRANDMASTER', grandmasters: 'GRANDMASTER', gm: 'GRANDMASTER', challenger: 'CHALLENGER', chall: 'CHALLENGER', c: 'CHALLENGER' },
  val: { iron: 'IRON', i: 'IRON', bronze: 'BRONZE', b: 'BRONZE', silver: 'SILVER', s: 'SILVER', gold: 'GOLD', g: 'GOLD',
    platinum: 'PLATINUM', plat: 'PLATINUM', p: 'PLATINUM', diamond: 'DIAMOND', dia: 'DIAMOND', d: 'DIAMOND',
    ascendant: 'ASCENDANT', asc: 'ASCENDANT', a: 'ASCENDANT', immortal: 'IMMORTAL', imm: 'IMMORTAL', radiant: 'RADIANT', rad: 'RADIANT', r: 'RADIANT' },
};
function parseRankText(game, text) {
  if (UNRANKED_WORDS.test(String(text ?? '').trim())) return { tier: 'UNRANKED', div: null, lp: 0, rr: 0 };
  const t = String(text ?? '').toLowerCase().replace(/\b(lp|rr)\b/g, ' ').replace(/(\d)(lp|rr)/g, '$1').trim();
  const m = t.match(/^([a-z]+)\s*(\d+)?\s*(\d+)?$/);
  const tier = m && TIER_ALIASES[game][m[1]];
  if (!tier) return { error: true };
  const [a, b] = [m[2], m[3]].map((x) => (x == null ? null : Number(x)));
  if (game === 'lol') {
    if (LOL_TIERS.indexOf(tier) >= 7) return a == null ? { error: 'lp', tier } : { tier, div: null, lp: a };
    if (!a || a < 1 || a > 4) return { error: 'div', tier };
    return { tier, div: a, lp: Math.min(b ?? 0, 100) };
  }
  if (tier === 'RADIANT') return { tier, div: null, rr: a ?? 0 };
  if (!a || a < 1 || a > 3) return { error: 'div', tier };
  return { tier, div: a, rr: 0 };
}
const rankInputValue = (game, prof) => {
  if (!prof) return '';
  if (isUnranked(prof)) return 'Unranked';
  if (game === 'lol') return LOL_TIERS.indexOf(prof.tier) >= 7 ? `${cap(prof.tier)} ${prof.lp ?? 0} LP` : `${cap(prof.tier)} ${prof.div}${prof.lp ? ` ${prof.lp} LP` : ''}`;
  return prof.tier === 'RADIANT' ? `Radiant ${prof.rr ?? 0} RR` : `${cap(prof.tier)} ${prof.div}`;
};

const numbersIn = (text) => (String(text ?? '').match(/\d+/g) ?? []).map(Number);
const ROLE_NAME = (r) => (r === 'dps' ? 'DPS' : cap(r));

function textField(label, description, id, { value, placeholder, required = true, max = 200 } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(max);
  if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
  if (value != null && value !== '') input.setValue(String(value).slice(0, max));
  const l = new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(input);
  if (description) l.setDescription(description.slice(0, 100));
  return l;
}
function selectField(label, description, id, options, { selected = [], required = true } = {}) {
  const menu = new StringSelectMenuBuilder().setCustomId(id).setRequired(required).setMinValues(required ? 1 : 0).setMaxValues(1)
    .addOptions(options.map((o) => ({ ...o, default: selected.includes(o.value) })));
  const l = new LabelBuilder().setLabel(label.slice(0, 45)).setStringSelectMenuComponent(menu);
  if (description) l.setDescription(description.slice(0, 100));
  return l;
}
const tierOptions = (tiers) => tiers.map((t) => ({ label: cap(t), value: t }));

function registrationModal(game, prof) {
  const def = GAMES[game];
  const modal = new ModalBuilder().setCustomId(`ih:reg:${game}`).setTitle(`${def.name} registration`.slice(0, 45));
  if (game === 'lol') {
    const roleOpts = def.roles.map((r) => ({ label: r.label, value: r.id, emoji: r.emoji }));
    modal.addLabelComponents(
      textField('op.gg link (EUW only)', 'Search yourself on op.gg (EUW) and paste the address here', 'link', { value: prof?.link, placeholder: 'https://op.gg/lol/summoners/euw/Name-TAG' }),
      textField('Peak rank and LP this season', 'This season\'s peak (or last season\'s), e.g. "Diamond 2 45 LP". Never played ranked? "Unranked"', 'rank',
        { value: rankInputValue('lol', prof), placeholder: 'e.g. Diamond 2 45 LP', max: 30 }),
      selectField('Main role', null, 'main', roleOpts, { selected: [prof?.roles?.[0]] }),
      selectField('Secondary role', 'Optional', 'second', roleOpts, { selected: [prof?.roles?.[1]], required: false }),
    );
  } else if (game === 'val') {
    modal.addLabelComponents(
      textField('tracker.gg link', 'Search yourself on tracker.gg/valorant and paste the address here', 'link', { value: prof?.link, placeholder: 'https://tracker.gg/valorant/profile/riot/Name%23TAG/overview' }),
      textField('Peak rank this season', 'This season\'s peak (or last season\'s), e.g. "Immortal 2". Never played ranked? "Unranked"', 'rank',
        { value: rankInputValue('val', prof), placeholder: 'e.g. Ascendant 3', max: 30 }),
    );
  } else {
    const roleOpts = def.roles.map((r) => ({ label: r.label, value: r.id, emoji: r.emoji }));
    const rk = (r) => tierDiv(prof?.ranks?.[r]);
    modal.addLabelComponents(
      textField('tracker.gg link (or BattleTag)', 'Search yourself on tracker.gg/overwatch — or just type Name#12345. Profile must be public', 'link', { value: prof?.battletag ? owTrackerUrl(prof.battletag) : prof?.link, placeholder: 'https://tracker.gg/overwatch/profile/battlenet/Name%2312345/overview' }),
      selectField('Main role', null, 'main', roleOpts, { selected: [prof?.roles?.[0]] }),
      textField('Peak Tank rank this season', 'e.g. "Master 3" (or last season\'s peak). Never ranked: "Unranked". Empty = never tank', 'tank', { value: rk('tank'), placeholder: 'e.g. Diamond 2', required: false, max: 20 }),
      textField('Peak DPS rank this season', 'e.g. "GM 5" (or last season\'s peak). Never ranked: "Unranked". Empty = never DPS', 'dps', { value: rk('dps'), placeholder: 'e.g. Platinum 1', required: false, max: 20 }),
      textField('Peak Support rank this season', 'e.g. "Champion 4" (or last season\'s peak). Never ranked: "Unranked". Empty = never support', 'support', { value: rk('support'), placeholder: 'e.g. Master 4', required: false, max: 20 }),
    );
  }
  return modal;
}

async function onRegisterModal(i, game) {
  const gid = i.guildId;
  const players = ih(gid).players;
  const me = (players[i.user.id] ??= {});
  const prev = me[game] ?? {};
  if (queueOf(gid, game).some((e) => e.userId === i.user.id) || liveMatchOf(gid, i.user.id) || pendingOf(gid, i.user.id)) {
    return fail(i, 'You can\'t change your registration while you\'re in a queue, ready check or match.');
  }
  const f = i.fields;
  const pick = (id) => { try { return f.getStringSelectValues(id)?.[0] ?? null; } catch { return null; } };
  const text = (id) => { try { return f.getTextInputValue(id)?.trim() ?? ''; } catch { return ''; } };

  let profile;
  if (game === 'lol') {
    const id = parseOpgg(text('link'));
    if (id.error) return fail(i, id.error);
    const r = parseRankText('lol', text('rank'));
    if (r.error === true) return fail(i, `I couldn't read the rank "${text('rank')}". Write it like \`Diamond 2 45 LP\`, \`Emerald 4\`, \`Master 250 LP\` or \`Unranked\`.`);
    if (r.error === 'lp') return fail(i, `Please add your **LP** for ${cap(r.tier)}, e.g. \`${cap(r.tier)} 250 LP\` — it's used to balance Master+ players fairly.`);
    if (r.error === 'div') return fail(i, `Please add your **division** (1–4), e.g. \`${cap(r.tier)} 2\` or \`${cap(r.tier)} 2 45 LP\`.`);
    const { tier, div, lp } = r;
    const main = pick('main');
    const second = pick('second');
    // ✅ Does this Riot ID exist? (only with a Riot API key; if Riot is down, registration still goes through)
    let puuid = null;
    if (process.env.RIOT_API_KEY) {
      if (!i.deferred && !i.replied) await i.deferReply({ flags: MessageFlags.Ephemeral });
      const acc = await lolAccount(id.riotId).catch(() => ({}));
      if (acc.notFound) {
        return fail(i, `I couldn't find **${id.riotId}** on Riot's servers. Check the spelling and the **#tag** (the part after #) in your op.gg link — it has to match your Riot ID exactly.`, '❓ Riot ID not found');
      }
      if (acc.puuid) {
        puuid = acc.puuid;
        if (acc.gameName && acc.tagLine) { // correct capitalisation (Riot ID + op.gg link)
          id.riotId = `${acc.gameName}#${acc.tagLine}`;
          id.link = `https://op.gg/lol/summoners/euw/${encodeURIComponent(acc.gameName)}-${encodeURIComponent(acc.tagLine)}`;
        }
      }
    }
    profile = { riotId: id.riotId, link: id.link, region: 'euw', tier, div, lp, roles: [main, second].filter((r, n, a) => r && a.indexOf(r) === n) };
    if (puuid) profile.puuid = puuid;
  } else if (game === 'val') {
    const id = parseValTracker(text('link'));
    if (id.error) return fail(i, id.error);
    const r = parseRankText('val', text('rank'));
    if (r.error === true) return fail(i, `I couldn't read the rank "${text('rank')}". Write it like \`Immortal 2\`, \`Ascendant 3\`, \`Radiant 450 RR\` or \`Unranked\`.`);
    if (r.error === 'div') return fail(i, `Please add your **division** (1–3), e.g. \`${cap(r.tier)} 2\`.`);
    profile = { riotId: id.riotId, link: id.link, tier: r.tier, div: r.div, rr: r.rr, roles: [] };
  } else {
    const id = parseOwLink(text('link'));
    if (id.error) return fail(i, id.error);
    const ranks = {};
    for (const r of ['tank', 'dps', 'support']) {
      const parsed = parseOwRank(text(r));
      if (parsed?.error) return fail(i, `I couldn't read your **${ROLE_NAME(r)}** rank "${text(r)}". Write it like \`Master 3\`, \`GM 5\`, \`Plat 1\` or \`Unranked\`.`);
      if (parsed) ranks[r] = parsed;
    }
    const main = pick('main');
    if (!ranks[main]) return fail(i, `Please add your peak rank for your main role (**${ROLE_NAME(main)}**).`);
    const others = ['tank', 'dps', 'support'].filter((r) => r !== main && ranks[r]);
    profile = { battletag: id.battletag, link: id.link, ranks, roles: [main, ...others] };
  }

  profile.adjust = prev.adjust ?? 0;
  profile.learned = prev.learned ?? 0; // hidden rating from inhouse results carries over
  profile.updatedAt = Date.now();
  me[game] = profile;
  me.username = i.user.username;
  const welcomeSP = ensureWallet(gid, i.user.id); // ⭐ 500 Studiepoeng on the first registration
  const merged = mergeLegacy(gid, i.user.id, game);
  store.save();
  (async () => {
    const card = registrationLog(gid, i.user, game, profile, prev, merged);
    const check = await rankCheck(game, profile).catch(() => null);
    if (check) card.addFields({ name: '🔍 Rank check', value: check.text.slice(0, 1024) }).setColor(check.flag ? colors.danger : card.data.color);
    log(i.client, gid, card);
  })().catch((err) => console.error('[inhouse] registration log', err));
  if (merged) refreshLeaderboard(i.client, gid, game).catch(() => {});
  const e = statsEmbed(gid, i.user, game).setTitle(`✅ Registered for ${GAMES[game].name} inhouses!`);
  const roleId = gameCfg(gid, game).pingRoleId;
  if (roleId && !i.member.roles.cache.has(roleId)) {
    const role = i.guild.roles.cache.get(roleId);
    if (role?.editable && await i.member.roles.add(role, 'Registered for inhouses').then(() => true).catch(() => false)) {
      e.setDescription(`🎉 You've been given ${role} — you'll be pinged when the queue opens.\n\n${e.data.description}`);
    }
  }
  if (welcomeSP) e.setDescription(`${SP} **Welcome gift: ${spNum(START_SP())} Studiepoeng!** Bet them on matches with 🔮 in #ongoing-matches, and earn more by ending win streaks (💰 bounties).\n\n${e.data.description}`);
  if (welcomeSP) log(i.client, gid, `${SP} <@${i.user.id}> got their welcome ${sp(START_SP())} Studiepoeng`);
  return i.deferred ? i.editReply({ embeds: [e] }) : i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
}

function registrationPanel() {
  const e = new EmbedBuilder()
    .setColor(colors.primary)
    .setTitle('📝 Inhouse Registration')
    .setDescription(
      'Before you can join an inhouse queue, register your account **once per game**.\n' +
      'Click your game below — a form pops up where you fill in your details.\n\n' +
      '### What you need\n' +
      `${GAMES.lol.logo} **League of Legends** — your **EUW** [op.gg](https://op.gg/lol) link, this season's peak rank + LP and roles\n` +
      `${GAMES.val.logo} **Valorant** — your [tracker.gg](https://tracker.gg/valorant) link and this season's peak rank\n` +
      `${GAMES.ow.logo} **Overwatch** — your [tracker.gg](https://tracker.gg/overwatch) link or BattleTag (profile set to public) and this season's peak rank per role\n\n` +
      '### Why this season\'s peak?\n' +
      'Teams are balanced on everyone\'s **peak rank this season**, so please be honest — your profile link is shown to everyone in every match, and inhouse staff can adjust ratings.\n**No rank this season?** Use your peak from **last season** instead. **Never played ranked?** Just write `Unranked`.\n\n' +
      'Hit a new peak, or a new season started? Just click your game again to update. Registering also gives you the game\'s **inhouse role**. 📊 **My stats** shows your record.')
    .setImage(BANNER);
  const row = new ActionRowBuilder().addComponents(
    ...Object.values(GAMES).map((g) => new ButtonBuilder().setCustomId(`ih:regbtn:${g.key}`).setLabel(g.name).setEmoji(g.logo).setStyle(ButtonStyle.Primary)),
    new ButtonBuilder().setCustomId('ih:mystats').setLabel('My stats').setEmoji('📊').setStyle(ButtonStyle.Primary),
  );
  return { embeds: [e], components: [row] };
}

// ── Stats card ──────────────────────────────────────────────
function statsGames(gid, userId) {
  const list = Object.keys(GAMES).filter((g) => profileOf(gid, userId, g) || statsOf(gid, g)[userId]);
  return list.length ? list : ['lol'];
}

function statsEmbed(gid, user, game) {
  const def = GAMES[game];
  const prof = profileOf(gid, user.id, game);
  const s = statsOf(gid, game)[user.id] ?? { w: 0, l: 0, streak: 0 };
  const played = s.w + s.l;
  const wr = played ? Math.round((s.w / played) * 100) : 0;
  const net = s.w - s.l;
  const lb = leaderboardEntries(gid, game).filter((e) => e.ranked);
  const pos = lb.findIndex((e) => e.userId === user.id);
  const needed = Math.max(0, (settings.minRankedGames ?? 10) - (s.w + s.l));
  const player = ih(gid).players[user.id] ?? {};
  const url = profileUrl(game, prof);
  const streak = s.streak > 0 ? `${s.streak}W` : s.streak < 0 ? `${-s.streak}L` : '—';
  const t = (ms, style) => `<t:${Math.floor(ms / 1000)}:${style}>`;

  const lines = ['### 📈 General Statistics'];
  lines.push(`• **Account:** ${prof ? `[${accountName(game, prof)}](${url})` : '*not registered*'}`);
  if (typeof player.sp === 'number') lines.push(`• ${SP} **Studiepoeng:** ${spNum(player.sp)}`);
  lines.push(`• **Leaderboard:** ${pos >= 0 ? `**#${pos + 1}** of ${lb.length}` : needed && s.w + s.l ? `🌱 Provisional — **${needed}** more game${needed > 1 ? 's' : ''} to get ranked` : 'Unranked — play a match!'}`);
  if (prof) lines.push(`• **Peak rank (this season):** ${rankText(game, prof)}`);
  const nowRank = game === 'lol' ? liveText(prof?.live) : null;
  if (nowRank) lines.push(`• **Now (Solo/Duo):** ${nowRank}${prof.live.wins != null ? ` · ${prof.live.wins}W ${prof.live.losses}L` : ''} · checked <t:${Math.floor(prof.live.at / 1000)}:R>`);
  if (prof?.roles?.length) lines.push(`• **Roles:** ${prof.roles.map((r) => roleLabel(game, r)).join(', ')}`);
  lines.push(`• **Score:** ${pts(scoreOf(s.w, s.l))} pts • **W/L:** ${s.w}W ${s.l}L (${wr}%) • **Net:** ${net > 0 ? '+' : ''}${net}`);
  lines.push(`• 🎮 **Games played:** ${played}${s.mvps ? ` • 🏅 **MVPs:** ${s.mvps}` : ''}`);
  if (s.legacyW || s.legacyL) lines.push(`• 📦 Includes **${s.legacyW ?? 0}W ${s.legacyL ?? 0}L** from the old inhouse bot`);

  lines.push('### 🏅 Match Records');
  lines.push(`• 🏆 Best win streak: **${s.best ?? 0}**`);
  lines.push(`• 😭 Worst loss streak: **${s.worstLoss ?? 0}**`);
  lines.push(`• ${s.streak > 0 ? '🔥' : s.streak < 0 ? '🧊' : '➖'} Current streak: **${streak}**`);
  const roleCounts = Object.entries(s.roles ?? {}).sort((a, b) => b[1] - a[1]);
  if (roleCounts.length) lines.push(`• 🎭 Most played: **${roleLabel(game, roleCounts[0][0])}** (${roleCounts[0][1]})`);
  if (s.first) lines.push(`• 🏁 First match: ${t(s.first, 'D')}${s.last ? ` • Last: ${t(s.last, 'R')}` : ''}`);
  if (player.noShows) lines.push(`• ⚠️ Missed ready checks: **${player.noShows}**`);

  if (s.recent?.length) {
    lines.push('### 🕹️ Recent Matches');
    for (const r of s.recent.slice(0, 5)) {
      lines.push(`${r.won ? '✅' : '❌'} **#${r.id}**${r.role ? ` • ${roleLabel(game, r.role)}` : ''}${r.map ? ` • ${r.map}` : ''} • ${t(r.at, 'R')}`);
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

const statsCommand = new SlashCommandBuilder()
  .setName('stats').setDescription('Show inhouse stats')
  .addUserOption((o) => o.setName('user').setDescription('Whose stats (default: yours)'));

const settingsCommand = new SlashCommandBuilder()
  .setName('settings').setDescription('Your inhouse bot settings')
  .addStringOption((o) => o.setName('dms').setDescription('Get DMs from the bot (ready checks, cooldowns, "your team needs you")?')
    .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }));

const wrappedCommand = new SlashCommandBuilder()
  .setName('wrapped').setDescription('🎁 Your NTNUI inhouse semester, Spotify-Wrapped style')
  .addUserOption((o) => o.setName('user').setDescription('Whose Wrapped (default: yours)'));

const duoGame = (o) => o.setName('game').setDescription('Which game').setRequired(true)
  .addChoices(...Object.values(GAMES).map((g) => ({ name: g.name, value: g.key })));
const duoCommand = new SlashCommandBuilder()
  .setName('duo').setDescription('Duo queue: always get put on the same team as a friend')
  .addSubcommand((s) => s.setName('invite').setDescription('Invite a friend to duo (Grandmaster+ can\'t · Master needs staff approval)')
    .addStringOption(duoGame)
    .addUserOption((o) => o.setName('partner').setDescription('Your duo partner').setRequired(true)))
  .addSubcommand((s) => s.setName('leave').setDescription('Stop duo queueing').addStringOption(duoGame))
  .addSubcommand((s) => s.setName('status').setDescription('Show your duos'));

const inhouseSettingsCommand = new SlashCommandBuilder()
  .setName('inhousesettings').setDescription('More inhouse settings (staff)')
  .addSubcommand((s) => s.setName('predictions').setDescription('Channel for the 🔮 prediction leaderboard (LoL / Val / OW in one post)')
    .addChannelOption((o) => o.setName('channel').setDescription('Leave empty to turn the board off').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('recap').setDescription('Channel for the 🌙 tonight\'s recap (default: the results channel)')
    .addChannelOption((o) => o.setName('channel').setDescription('Leave empty to use each game\'s results channel').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('almostfull').setDescription('📣 "Queue is 8/10" ping on or off')
    .addBooleanOption((o) => o.setName('enabled').setDescription('On or off').setRequired(true)))
  .addSubcommand((s) => s.setName('rankups').setDescription('🎉 Channel for League rank-up celebrations (needs the Riot API key)')
    .addChannelOption((o) => o.setName('channel').setDescription('Leave empty to turn rank-up posts off').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('autoclose').setDescription('🏁 Close scheduled queues that are empty for 45 minutes')
    .addBooleanOption((o) => o.setName('enabled').setDescription('On or off').setRequired(true)));

async function onExtraCommand(i) {
  const gid = i.guildId;
  const data = ih(gid);
  if (i.commandName === 'settings') {
    const p = (data.players[i.user.id] ??= {});
    const v = i.options.getString('dms');
    if (v) { p.dmOff = v === 'off'; store.save(); }
    return ok(i, `**DMs from the bot:** ${p.dmOff ? '🔕 Off' : '🔔 On'}\n-# ${p.dmOff ? 'You won\'t get ready-check DMs — keep an eye on the queue channel when it pops!' : 'You\'ll get a DM when your queue pops and a few other important things.'}\n\nChange with \`/settings dms:On\` or \`/settings dms:Off\` — or press 🎛️ **My Preferences** on any queue (also for your 👑 captain preference).`, '⚙️ Your settings');
  }
  if (i.commandName === 'wrapped') {
    const user = i.options.getUser('user') ?? i.user;
    const member = i.options.getMember?.('user') ?? (user.id === i.user.id ? i.member : null);
    return i.reply(wrappedMessage(gid, user, member?.displayName));
  }
  if (i.commandName === 'duo') {
    const sub = i.options.getSubcommand();
    if (sub === 'status') {
      const mine = Object.keys(GAMES).flatMap((g) => duosOf(gid, g).filter((d) => d.a === i.user.id || d.b === i.user.id).map((d) => ({ ...d, g })));
      return ok(i, mine.length
        ? mine.map((d) => `${GAMES[d.g].logo} with <@${d.a === i.user.id ? d.b : d.a}> — 🤝 same team · ends <t:${Math.floor((d.since + DUO_HOURS * 3_600_000) / 1000)}:R>`).join('\n')
        : 'You\'re not in a duo. Use `/duo invite` to team up with a friend.', '👯 Your duos');
    }
    const game = i.options.getString('game', true);
    const def = GAMES[game];
    if (sub === 'leave') {
      const d = duoOfUser(gid, game, i.user.id);
      if (!d) return fail(i, `You're not in a ${def.name} duo.`);
      data.duos[game] = duosOf(gid, game).filter((x) => x !== d);
      store.save();
      log(i.client, gid, `👯 <@${d.a}> + <@${d.b}> split up (${gTag(game)})`);
      for (const g of Object.keys(GAMES)) refreshPanel(i.client, gid, g).catch(() => {});
      return ok(i, `Duo with <@${d.a === i.user.id ? d.b : d.a}> ended.`, '👯 Duo ended');
    }
    // invite
    return sendDuoInvite(i, game, i.options.getUser('partner', true));
  }
  if (i.commandName === 'inhousesettings') {
    if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can use this.');
    const sub = i.options.getSubcommand();
    if (sub === 'predictions') {
      const ch = i.options.getChannel('channel');
      if (!ch) { data.predBoard = null; store.save(); return ok(i, 'Prediction leaderboard turned off (predictions still work).', '🔮 Predictions'); }
      data.predBoard = { channelId: ch.id, messageId: null };
      store.save();
      await refreshPredictionBoard(i.client, gid);
      return ok(i, `The 🔮 prediction leaderboard (League, Valorant and Overwatch in one post) is in ${ch}. It updates after every match.`, '🔮 Predictions');
    }
    if (sub === 'recap') {
      const ch = i.options.getChannel('channel');
      data.recapChannelId = ch?.id ?? null;
      store.save();
      return ok(i, ch ? `🌙 Tonight's recap will be posted in ${ch} when a queue closes.` : '🌙 Tonight\'s recap will be posted in each game\'s results channel.', '🌙 Recap');
    }
    if (sub === 'almostfull') {
      data.almostFullOff = !i.options.getBoolean('enabled', true);
      store.save();
      return ok(i, data.almostFullOff ? '"Almost full" pings are **off**.' : `When a queue sits at **${settings.almostFullAt ?? 8}/10** for a minute, the inhouse role is pinged once in the announce channel (deleted when it pops).`, '📣 Almost full');
    }
    if (sub === 'rankups') {
      const ch = i.options.getChannel('channel');
      data.rankupChannelId = ch?.id ?? null;
      store.save();
      return ok(i, ch
        ? `🎉 When a registered League player reaches a **new tier** (e.g. Diamond ➜ Master), it's posted in ${ch}.\n-# Ranks are checked about every ${RIOT_RECHECK_HOURS} hours.${process.env.RIOT_API_KEY ? '' : '\n⚠️ Needs **RIOT_API_KEY** in bot.env.'}`
        : 'Rank-up posts are off. (Current ranks are still tracked for /profile.)', '🎉 Rank-ups');
    }
    if (sub === 'autoclose') {
      data.autoCloseOff = !i.options.getBoolean('enabled', true);
      store.save();
      return ok(i, data.autoCloseOff ? 'Auto-close is **off**.' : `Queues opened by the **schedule** close themselves after **${settings.autoCloseMinutes ?? 45} minutes** with nobody queuing or playing.`, '🏁 Auto-close');
    }
  }
}

const profileCommand = new SlashCommandBuilder()
  .setName('profile').setDescription('Your inhouse profile across League, Overwatch and Valorant')
  .addUserOption((o) => o.setName('user').setDescription('Whose profile (default: yours)'));

const winCommand = new SlashCommandBuilder()
  .setName('win').setDescription('Start the vote for who won your inhouse match')
  .addIntegerOption((o) => o.setName('match').setDescription('Match number (only needed outside the match channels)').setMinValue(1));

const leaderboardCommand = new SlashCommandBuilder()
  .setName('leaderboard').setDescription('Show an inhouse leaderboard')
  .addStringOption(gameChoice);

// ── Staff command ───────────────────────────────────────────
const matchOpt = (o) => o.setName('match').setDescription('Match number').setRequired(true).setMinValue(1);
const staffCommand = new SlashCommandBuilder()
  .setName('inhouse').setDescription('Inhouse staff tools')
  .addSubcommand((s) => s.setName('staffrole').setDescription('(Admin) Set which role is inhouse staff')
    .addRoleOption((o) => o.setName('role').setDescription('Inhouse staff role').setRequired(true)))
  .addSubcommand((s) => s.setName('setup').setDescription('Set the channels for a game and post its queue + leaderboard')
    .addStringOption(gameChoice)
    .addChannelOption((o) => o.setName('queue_channel').setDescription('Where the queue panel goes').setRequired(true).addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('leaderboard_channel').setDescription('Where the leaderboard goes').setRequired(true).addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('ongoing_category').setDescription('Category for live match channels, e.g. "LoL - Ongoing"').setRequired(true).addChannelTypes(ChannelType.GuildCategory))
    .addChannelOption((o) => o.setName('history_channel').setDescription('Where match results are posted').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('waiting_voice').setDescription('Waiting room — players here get moved into their team voice').addChannelTypes(ChannelType.GuildVoice))
    .addRoleOption((o) => o.setName('ping_role').setDescription('Inhouse role: given on registration + pinged when the queue opens'))
    .addChannelOption((o) => o.setName('announce_channel').setDescription('Where the "queue is open" ping goes, e.g. #general (default: the queue channel)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('registerpanel').setDescription('Post the registration panel (buttons + forms)')
    .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (default: here)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('open').setDescription('Open a queue').addStringOption(gameChoice)
    .addBooleanOption((o) => o.setName('ping').setDescription('Ping the inhouse role? (default yes)')))
  .addSubcommand((s) => s.setName('close').setDescription('Close (lock) a queue — it starts empty next time').addStringOption(gameChoice))
  .addSubcommand((s) => s.setName('schedule').setDescription('Open & close a queue automatically every week')
    .addStringOption(gameChoice)
    .addIntegerOption((o) => o.setName('day').setDescription('Day of the session')
      .addChoices(...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d, n) => ({ name: d, value: n + 1 }))))
    .addStringOption((o) => o.setName('time').setDescription('Session start, e.g. 19:00'))
    .addIntegerOption((o) => o.setName('every_weeks').setDescription('1 = every week, 2 = every other week').setMinValue(1).setMaxValue(4))
    .addStringOption((o) => o.setName('first_date').setDescription('For every-other-week: date of a session, e.g. 14.11.2026'))
    .addIntegerOption((o) => o.setName('open_minutes_before').setDescription('Open the queue this many minutes early (default 5)').setMinValue(0).setMaxValue(180))
    .addIntegerOption((o) => o.setName('close_after_hours').setDescription('Close the queue this many hours after start (default 4)').setMinValue(1).setMaxValue(12))
    .addBooleanOption((o) => o.setName('off').setDescription('Turn the schedule off')))
  .addSubcommand((s) => s.setName('clear').setDescription('Remove everyone from a queue').addStringOption(gameChoice))
  .addSubcommand((s) => s.setName('dequeue').setDescription('Remove a player from a queue or ready check')
    .addStringOption(gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('matches').setDescription('List live matches'))
  .addSubcommand((s) => s.setName('sub').setDescription('Replace a player in a live match (e.g. they readied up but can\'t play)')
    .addIntegerOption(matchOpt)
    .addUserOption((o) => o.setName('out').setDescription('Player to take out').setRequired(true))
    .addUserOption((o) => o.setName('in').setDescription('Registered player to bring in').setRequired(true)))
  .addSubcommand((s) => s.setName('swap').setDescription('Swap two players between the teams (same role)')
    .addIntegerOption(matchOpt)
    .addUserOption((o) => o.setName('player1').setDescription('A player on one team').setRequired(true))
    .addUserOption((o) => o.setName('player2').setDescription('A player on the other team').setRequired(true)))
  .addSubcommand((s) => s.setName('rebalance').setDescription('Re-make the teams of a live match from the same 10 players')
    .addIntegerOption(matchOpt))
  .addSubcommand((s) => s.setName('result').setDescription('Set the winner of a match')
    .addIntegerOption(matchOpt)
    .addIntegerOption((o) => o.setName('winner').setDescription('Winning team').setRequired(true).addChoices({ name: '🔵 Blue', value: 1 }, { name: '🔴 Red', value: 2 })))
  .addSubcommand((s) => s.setName('cancel').setDescription('Cancel a match (no stats are recorded)').addIntegerOption(matchOpt))
  .addSubcommand((s) => s.setName('adjust').setDescription('Fine-tune a player\'s balance rating (e.g. smurfs or outdated peaks)')
    .addStringOption(gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addIntegerOption((o) => o.setName('points').setDescription('+/- points. 100 ≈ one division. 0 = reset').setRequired(true).setMinValue(-3000).setMaxValue(3000)))
  .addSubcommand((s) => s.setName('unregister').setDescription('Delete someone\'s registration for a game')
    .addStringOption(gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('ban').setDescription('Ban someone from all inhouse queues')
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Why').setMaxLength(300)))
  .addSubcommand((s) => s.setName('unban').setDescription('Unban someone from inhouses')
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('maps').setDescription('View or edit the map pool (Overwatch / Valorant)')
    .addStringOption((o) => o.setName('game').setDescription('Which game').setRequired(true).addChoices({ name: 'Overwatch', value: 'ow' }, { name: 'Valorant', value: 'val' }))
    .addStringOption((o) => o.setName('action').setDescription('What to do').setRequired(true)
      .addChoices({ name: 'List', value: 'list' }, { name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }, { name: 'Reset to default', value: 'reset' },
        { name: 'How maps are chosen: random pick', value: 'mode-random' }, { name: 'How maps are chosen: captain veto', value: 'mode-veto' }))
    .addStringOption((o) => o.setName('map').setDescription('Map name (for Add/Remove). Overwatch: "Mode: Map", e.g. "Control: Busan"').setMaxLength(60)))
  .addSubcommand((s) => s.setName('logchannel').setDescription('Staff log: registrations, queue activity, matches, votes and staff actions')
    .addChannelOption((o) => o.setName('channel').setDescription('Staff-only text channel (leave empty to turn the log off)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('spectators').setDescription('Let non-players join team voice channels (muted) to spectate')
    .addBooleanOption((o) => o.setName('enabled').setDescription('On = anyone can listen in, Off = team voice is private').setRequired(true)))
  .addSubcommand((s) => s.setName('resetstats').setDescription('Reset a leaderboard (new season)')
    .addStringOption(gameChoice)
    .addBooleanOption((o) => o.setName('confirm').setDescription('Yes, I really want to wipe this leaderboard').setRequired(true))
    .addStringOption((o) => o.setName('season_name').setDescription('Name for the Hall of Fame post, e.g. "Autumn 2026"').setMaxLength(60)))
  .addSubcommand((s) => s.setName('test').setDescription('Test mode: fill the queue with dummy players so you can try a whole match alone')
    .addStringOption(gameChoice)
    .addStringOption((o) => o.setName('action').setDescription('What to do').setRequired(true)
      .addChoices({ name: 'Fill the queue with dummies (leaves 1 spot for you)', value: 'fill' }, { name: 'Remove all dummies + cancel test matches', value: 'clean' }))
    .addStringOption((o) => o.setName('my_role').setDescription('Role you\'ll join as (LoL / OW) — its spot is left open for you').setRequired(false)
      .addChoices({ name: 'Top', value: 'top' }, { name: 'Jungle', value: 'jungle' }, { name: 'Mid', value: 'mid' }, { name: 'ADC', value: 'adc' }, { name: 'Support', value: 'support' }, { name: 'Tank', value: 'tank' }, { name: 'DPS', value: 'dps' })))
  .addSubcommand((s) => s.setName('rankcheck').setDescription('Compare a player\'s registered peak with their current rank (LoL / OW)')
    .addStringOption(gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('backup').setDescription('Post a backup of all bot data now (and choose where nightly backups go)')
    .addChannelOption((o) => o.setName('channel').setDescription('Staff-only channel for backups (default: the inhouse log channel)').addChannelTypes(ChannelType.GuildText)));

async function onStaff(i) {
  const gid = i.guildId;
  const sub = i.options.getSubcommand();
  const data = ih(gid);

  if (sub === 'staffrole') {
    if (!i.member.permissions.has(P.ManageGuild)) return fail(i, 'Only admins (Manage Server) can set the inhouse staff role.');
    data.staffRoleId = i.options.getRole('role', true).id;
    store.save();
    return ok(i, `<@&${data.staffRoleId}> can now run everything inhouse: queues, matches, results, maps, bans and setup.`, '🛡️ Inhouse staff set');
  }
  if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can use this.');
  // 🔐 Dangerous actions need a second click
  if (!i.confirmed) {
    const g = i.options.getString('game');
    const gname = g ? GAMES[g]?.name : '';
    const who = i.options.getUser?.('user');
    const danger = {
      resetstats: ['Reset the leaderboard?', `This wipes the **${gname}** leaderboard for everyone (a Hall of Fame is posted first).`],
      unregister: ['Delete this registration?', `${who ?? 'This player'}'s **${gname}** registration will be deleted.`],
      clear: ['Clear the queue?', `Everyone in the **${gname}** queue will be removed.`],
      cancel: ['Cancel the match?', `Match **#${i.options.getInteger?.('match') ?? '?'}** will be cancelled — no stats recorded.`],
      ban: ['Ban from inhouses?', `${who ?? 'This player'} will be removed from queues and can't join inhouses until unbanned.`],
    }[sub] ?? (sub === 'test' && i.options.getString('action') === 'clean' ? ['Remove all dummies?', 'All test dummies are removed and test matches cancelled.'] : null);
    if (danger) return askConfirm(i, danger[0], danger[1], rerunStaff(i));
  }
  if (['setup', 'registerpanel', 'open', 'close', 'clear', 'dequeue', 'unregister', 'ban', 'unban', 'maps', 'resetstats', 'schedule', 'sub', 'swap', 'rebalance'].includes(sub) && !i.deferred) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const game = i.options.getString('game');
  const def = GAMES[game];

  if (sub === 'setup') {
    const cfg = gameCfg(gid, game);
    const queueCh = i.options.getChannel('queue_channel', true);
    const lbCh = i.options.getChannel('leaderboard_channel', true);
    cfg.categoryId = i.options.getChannel('ongoing_category', true).id;
    cfg.pingRoleId = i.options.getRole('ping_role')?.id ?? cfg.pingRoleId ?? null;
    cfg.historyChannelId = i.options.getChannel('history_channel')?.id ?? cfg.historyChannelId ?? null;
    cfg.waitingVoiceId = i.options.getChannel('waiting_voice')?.id ?? cfg.waitingVoiceId ?? null;
    cfg.announceChannelId = i.options.getChannel('announce_channel')?.id ?? cfg.announceChannelId ?? null;
    // Remove the old panel if it moved
    if (cfg.panelMessageId && cfg.queueChannelId) {
      const old = await i.client.channels.fetch(cfg.queueChannelId).catch(() => null);
      await old?.messages.delete(cfg.panelMessageId).catch(() => {});
    }
    cfg.queueChannelId = queueCh.id;
    const pp = await panelPayload(i.client, gid, game, true);
    const panel = await queueCh.send(noMeta(pp)).catch(() => null);
    if (panel) rememberGif(gid, game, pp, panel);
    if (!panel) return fail(i, `I can't post in ${queueCh}.`);
    cfg.panelMessageId = panel.id;
    if (cfg.leaderboardChannelId !== lbCh.id) cfg.leaderboardMessageId = null;
    cfg.leaderboardChannelId = lbCh.id;
    importLegacy(gid);
    store.save();
    await refreshLeaderboard(i.client, gid, game);
    await refreshOngoing(i.client, gid).catch(() => {});
    return ok(i,
      `**Queue:** ${queueCh}\n**Leaderboard:** ${lbCh}\n**Live match channels in:** <#${cfg.categoryId}>\n**Ping on open:** ${cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : '*nobody*'}\n` +
      `**Results:** ${cfg.historyChannelId ? `<#${cfg.historyChannelId}>` : '*not posted*'}\n**Waiting room:** ${cfg.waitingVoiceId ? `<#${cfg.waitingVoiceId}>` : '*none*'}\n` +
      `**"Queue open" ping in:** <#${cfg.announceChannelId ?? queueCh.id}> (removed again when the queue closes)` +
      (cfg.historyChannelId && Object.values(ih(gid).ongoing ?? {}).some((o) => o.channelId === cfg.historyChannelId)
        ? '\n\n⚠️ **Results are set to an ongoing-matches channel.** Run this again with `history_channel` set to your match-history channel.' : ''),
      `${def.logo} ${def.name} inhouse is set up`);
  }

  if (sub === 'open' || sub === 'close') {
    gameCfg(gid, game).open = sub === 'open';
    if (sub === 'close') { data.queues[game] = []; await clearOpenPing(i.client, gid, game); } // closing locks + empties the queue, and removes the ping
    store.save();
    await refreshPanel(i.client, gid, game);
    if (sub === 'open' && (i.options.getBoolean('ping') ?? true)) await announceOpen(i.client, gid, game);
    log(i.client, gid, `🛠️ <@${i.user.id}> ${sub === 'open' ? 'opened 🟢' : 'closed 🔒'} the ${gTag(game)} queue`);
    return ok(i, sub === 'open' ? `${def.name} queue is now **open 🟢**.` : `${def.name} queue is now **closed 🔒** — locked and emptied, ready for next time. Live matches keep going.`);
  }

  if (sub === 'registerpanel') {
    const ch = i.options.getChannel('channel') ?? i.channel;
    const msg = await ch.send(registrationPanel()).catch(() => null);
    if (!msg) return fail(i, `I can't post in ${ch}.`);
    data.registrationChannelId = ch.id;
    store.save();
    return ok(i, `Registration panel posted in ${ch}.`, '📝 Registration panel');
  }

  if (sub === 'schedule') {
    const cfg = gameCfg(gid, game);
    if (i.options.getBoolean('off')) {
      cfg.schedule = null;
      store.save();
      await refreshPanel(i.client, gid, game);
      return ok(i, `Automatic opening for ${def.name} is **off**.`, '📅 Schedule');
    }
    const day = i.options.getInteger('day');
    const time = i.options.getString('time');
    if (day || time) {
      if (!day || !time) return fail(i, 'Give both `day` and `time` (e.g. Friday, 19:00).');
      if (!/^([01]?\d|2[0-3])[:.][0-5]\d$/.test(time.trim())) return fail(i, 'Time should look like `19:00`.');
      const every = i.options.getInteger('every_weeks') ?? 1;
      const sch = { day, time: time.trim().replace('.', ':').padStart(5, '0'), every, openBefore: i.options.getInteger('open_minutes_before') ?? 5, closeAfter: i.options.getInteger('close_after_hours') ?? 4, anchor: null };
      if (every > 1) {
        const raw = i.options.getString('first_date');
        let d = null;
        if (raw) {
          for (const f of ['dd.MM.yyyy', 'd.M.yyyy', 'yyyy-MM-dd', 'dd/MM/yyyy']) { const x = DateTime.fromFormat(raw.trim(), f, { zone: TZ }); if (x.isValid) { d = x; break; } }
          if (!d) return fail(i, 'Couldn\'t read `first_date`. Use e.g. `14.11.2026`.');
          if (d.weekday !== day) return fail(i, `${d.toFormat('dd.MM.yyyy')} is a ${DAYS[d.weekday - 1]}, not a ${DAYS[day - 1]}.`);
        } else {
          d = DateTime.now().setZone(TZ).set({ weekday: day });
          if (d < DateTime.now().setZone(TZ).startOf('day')) d = d.plus({ weeks: 1 });
        }
        sch.anchor = d.toISODate();
      }
      cfg.schedule = sch;
      cfg.autoOpened = null;
      cfg.autoClosed = null;
      store.save();
      await refreshPanel(i.client, gid, game);
    }
    const sch = cfg.schedule;
    if (!sch) return ok(i, `No schedule for ${def.name}. Example:\n\`/inhouse schedule game:${def.name} day:Friday time:19:00\``, '📅 Schedule');
    return ok(i,
      `**${def.name}:** ${sch.every > 1 ? `every ${sch.every} weeks on` : 'every'} **${DAYS[sch.day - 1]} at ${sch.time}**\n` +
      `Opens **${sch.openBefore} min** before (pinging ${cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : '*nobody — set ping_role in /inhouse setup*'}), closes **${sch.closeAfter} h** after start.\n\n${nextSessionText(sch) ?? ''}`,
      '📅 Schedule');
  }

  if (sub === 'clear') {
    data.queues[game] = [];
    store.save();
    log(i.client, gid, `🛠️ <@${i.user.id}> cleared the ${gTag(game)} queue`);
    await refreshPanel(i.client, gid, game);
    return ok(i, `${def.name} queue cleared.`);
  }

  if (sub === 'dequeue') {
    const user = i.options.getUser('user', true);
    const q = queueOf(gid, game);
    const pend = pendingOf(gid, user.id);
    if (pend && pend[1].game === game) {
      await failReadyCheck(i.client, gid, pend[0], [user.id], 'was removed by staff');
      return ok(i, `${user} removed from the ready check.`);
    }
    if (!q.some((e) => e.userId === user.id)) return fail(i, `${user} isn't in the ${def.name} queue.`);
    data.queues[game] = q.filter((e) => e.userId !== user.id);
    store.save();
    log(i.client, gid, `🛠️ <@${i.user.id}> removed <@${user.id}> from the ${gTag(game)} queue`);
    await refreshPanel(i.client, gid, game);
    return ok(i, `${user} removed from the ${def.name} queue.`);
  }

  if (sub === 'matches') {
    const live = Object.values(data.matches).filter((m) => m.status === 'live');
    const lines = live.map((m) => `**#${m.id}** ${GAMES[m.game].logo} ${GAMES[m.game].name} — <#${m.channels.lobby}> • started <t:${Math.floor(m.createdAt / 1000)}:R>${m.map ? ` • ${MAPS.mapLabel(m.map)}` : ''}`);
    return ok(i, lines.join('\n') || '*No live matches.*', '⚔️ Live matches');
  }

  if (sub === 'sub' || sub === 'swap' || sub === 'rebalance') {
    const m = data.matches[i.options.getInteger('match', true)];
    if (!m || m.status !== 'live') return fail(i, 'No live match with that number. See `/inhouse matches`.');
    const mdef = GAMES[m.game];
    const teamOf = (u) => m.teams.findIndex((t) => t.some((p) => p.userId === u));

    if (sub === 'sub') {
      const out = i.options.getUser('out', true);
      const inn = i.options.getUser('in', true);
      if (teamOf(out.id) < 0) return fail(i, `${out} isn't in match #${m.id}.`);
      if (teamOf(inn.id) >= 0) return fail(i, `${inn} is already in this match — use \`/inhouse swap\` instead.`);
      const res = await doSub(i.client, gid, m, out.id, inn.id, `by <@${i.user.id}>`);
      if (res.error) return fail(i, res.error);
      if (m.subReq?.outId === out.id) await closeSubRequest(i.client, gid, m);
      return ok(i, `${inn} replaced ${out} in match #${m.id} (${sideName(res.t + 1)}${res.role}). Channels and teams are updated.`, '🔄 Player subbed');
    }

    if (sub === 'swap') {
      const a = i.options.getUser('player1', true);
      const b = i.options.getUser('player2', true);
      const [ta, tb] = [teamOf(a.id), teamOf(b.id)];
      if (ta < 0 || tb < 0) return fail(i, 'Both players must be in this match.');
      if (ta === tb) return fail(i, 'They\'re on the same team — pick one player from each team.');
      const ia = m.teams[ta].findIndex((p) => p.userId === a.id);
      const ib = m.teams[tb].findIndex((p) => p.userId === b.id);
      const [pa, pb] = [m.teams[ta][ia], m.teams[tb][ib]];
      if (mdef.roles.length && pa.role !== pb.role) {
        return fail(i, `They play different roles (${roleLabel(m.game, pa.role)} vs ${roleLabel(m.game, pb.role)}). Swap two players with the same role, or use \`/inhouse rebalance\`.`);
      }
      m.teams[ta][ia] = pb;
      m.teams[tb][ib] = pa;
      recalcMatch(m);
      await announceMatchChange(i.client, gid, m, `🔀 **Swap:** ${a} ➜ ${sideName(tb + 1)} • ${b} ➜ ${sideName(ta + 1)}`, [a.id, b.id]);
      return ok(i, `${a} and ${b} swapped teams in match #${m.id}.`, '🔀 Players swapped');
    }

    // rebalance: same 10 players, same queued roles, fresh teams
    const entries = m.teams.flat().map((p) => ({ userId: p.userId, role: mdef.roles.length ? (p.filled ? 'fill' : p.role) : null }));
    const profiles = Object.fromEntries(entries.map((e) => [e.userId, profileOf(gid, e.userId, m.game)]));
    const before = Math.abs(m.totals[0] - m.totals[1]);
    m.teams = balance(mdef, entries, profiles, { extraCost: duoCost(gid, m.game) }).teams;
    recalcMatch(m);
    const after = Math.abs(m.totals[0] - m.totals[1]);
    await announceMatchChange(i.client, gid, m, `⚖️ **Teams rebalanced** (rating gap ${before} ➜ ${after}).`, m.teams.flat().map((p) => p.userId));
    return ok(i, `Match #${m.id} rebalanced. Rating gap went from **${before}** to **${after}**. Players were moved to their new voice channels.`, '⚖️ Rebalanced');
  }

  if (sub === 'test') {
    const action = i.options.getString('action', true);
    if (action === 'clean') {
      const cancelled = await cleanTests(i.client, gid, i.user.id);
      return ok(i, `All dummies removed${cancelled ? ` and **${cancelled}** test match${cancelled > 1 ? 'es' : ''} cancelled` : ''}. Real players weren't touched.`, '🧪 Test mode');
    }
    const cfgT = gameCfg(gid, game);
    if (!cfgT.queueChannelId) return fail(i, `Set up ${def.name} first with \`/inhouse setup\`.`);
    if (!cfgT.open) return fail(i, `Open the ${def.name} queue first (\`/inhouse open ping:False\`), so you can join it. Tip: do this at a quiet time — dummies show in the public queue.`);
    const q = queueOf(gid, game);
    const myRole = i.options.getString('my_role');
    if (def.roles.length && myRole && !def.roles.some((r) => r.id === myRole)) return fail(i, `**${myRole}** isn't a ${def.name} role.`);
    const iAmIn = q.some((e) => e.userId === i.user.id);
    const want = QUEUE_SIZE - q.length - (iAmIn ? 0 : 1);
    if (want <= 0) return fail(i, 'The queue is already (almost) full.');
    // Open role slots, minus one spot of the tester's role
    const slots = [];
    if (def.roles.length) {
      for (const r of def.roles) for (let n = q.filter((e) => e.role === r.id).length; n < r.perTeam * 2; n++) slots.push(r.id);
      if (!iAmIn) {
        const keep = slots.indexOf(myRole ?? slots[0]);
        if (keep === -1) return fail(i, `There's no open **${roleLabel(game, myRole)}** spot left — pick another \`my_role\`.`);
        slots.splice(keep, 1);
      }
    }
    const added = [];
    for (const id of makeDummies(gid, game, def.roles.length ? slots.slice(0, want) : Array(want).fill(null))) {
      q.push({ userId: id, role: data.players[id][game].roles?.[0] ?? null, joinedAt: Date.now() });
      added.push(id);
    }
    data.queues[game] = q;
    store.save();
    log(i.client, gid, `🧪 <@${i.user.id}> added ${added.length} test dummies to the ${gTag(game)} queue`);
    await refreshPanel(i.client, gid, game);
    if (q.length >= QUEUE_SIZE) await popQueue(i.client, gid, game);
    return ok(i,
      `Added **${added.length} dummies** to the ${def.name} queue.\n\n` +
      (iAmIn ? 'You\'re already in, so the queue popped — press **Ready**!' : `**Now join the queue${def.roles.length ? ` as ${roleLabel(game, def.roles.find((r) => q.filter((x) => x.role === r.id).length < r.perTeam * 2)?.id)}` : ''}** to pop it.`) +
      '\n\n**What happens:** dummies are ready instantly → match channels are made (only you can see them) → dummy captains ban maps on their own → press 🗳️ **Vote for the winner** and vote; dummies follow your vote until 6. ' +
      'Nothing is recorded: no stats, no leaderboard, no rating changes. The history post goes to the staff log.\n-# Clean up any time with `/inhouse test action: Remove all dummies`.',
      '🧪 Test mode');
  }

  if (sub === 'rankcheck') {
    const user = i.options.getUser('user', true);
    const prof = profileOf(gid, user.id, game);
    if (!prof) return fail(i, `${user} isn't registered for ${def.name}.`);
    if (game === 'val') return fail(i, 'Valorant ranks can\'t be checked automatically — Riot doesn\'t share them with small bots. Check their tracker.gg link by hand.');
    if (game === 'lol' && !process.env.RIOT_API_KEY) return fail(i, 'League rank checks need a **RIOT_API_KEY** in `bot.env` (a free personal key from developer.riotgames.com).');
    if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
    const check = await rankCheck(game, prof).catch(() => null);
    return ok(i, `**${user}** · [${accountName(game, prof)}](${profileUrl(game, prof)})\nRegistered peak: **${rankText(game, prof)}**\n\n${check?.text ?? 'Couldn\'t check right now.'}`, '🔍 Rank check');
  }

  if (sub === 'backup') {
    const ch = i.options.getChannel('channel');
    if (ch) data.backupChannelId = ch.id;
    store.save();
    if (!data.backupChannelId && !data.logChannelId) return fail(i, 'Pick a `channel` for backups (or set up `/inhouse logchannel` first).');
    if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
    const local = store.snapshot(`manual-${i.user.username}`); // 💾 a copy on the server too
    const okSent = await postBackup(i.client, gid, `Manual backup by ${i.user.username}`);
    const more = { components: [require('../backups').controls()] };
    return okSent
      ? respond(i, `Backup posted in <#${data.backupChannelId ?? data.logChannelId}>${local ? ' and saved on the server' : ''}. A new one is posted there **every night at ${String(settings.backupHour ?? 4).padStart(2, '0')}:00**, and the server keeps its own hourly and daily copies.\n-# Keep that channel staff-only — it contains everyone's registrations.`, { title: '💾 Backup', color: colors.success, ...more })
      : respond(i, `I couldn't post the backup in Discord. Check that I can send messages and files in that channel.${local ? '\nA copy was saved on the server.' : ''}`, { title: '⚠️ Hold up', color: colors.danger, ...more });
  }

  if (sub === 'logchannel') {
    const ch = i.options.getChannel('channel');
    data.logChannelId = ch?.id ?? null;
    store.save();
    if (ch) log(i.client, gid, `📋 Inhouse log turned on by <@${i.user.id}>. Registrations, queue activity, ready checks, matches, votes and staff actions will show up here.`);
    return ok(i, ch ? `Inhouse activity will be logged in ${ch}.\n-# Make sure only staff can see that channel — it shows everyone's accounts and ranks.` : 'Inhouse log turned off.', '📋 Inhouse log');
  }

  if (sub === 'spectators') {
    data.allowSpectators = i.options.getBoolean('enabled', true);
    store.save();
    log(i.client, gid, `🛠️ <@${i.user.id}> turned spectating ${data.allowSpectators ? 'on 👀' : 'off 🔒'}`);
    // Apply to matches that are already running
    for (const m of Object.values(data.matches).filter((x) => x.status === 'live')) {
      for (const vid of m.channels.voice ?? []) {
        const vc = await i.client.channels.fetch(vid).catch(() => null);
        const o = spectatorOverwrite(gid, i.guild);
        if (vc) await vc.permissionOverwrites.set([...vc.permissionOverwrites.cache.filter((x) => x.id !== o.id).values(), o]).catch(() => {});
      }
    }
    await refreshOngoing(i.client, gid);
    return ok(i, data.allowSpectators
      ? 'Team voice channels are visible again, and **👀 Spectate Blue / Red** buttons are shown in #ongoing-matches (spectators are muted).'
      : 'Team voice channels are now **private** to the players.', data.allowSpectators ? '👀 Spectating on' : '🔒 Spectating off');
  }

  if (sub === 'result' || sub === 'cancel') {
    const m = data.matches[i.options.getInteger('match', true)];
    if (!m || m.status !== 'live') return fail(i, 'No live match with that number. See `/inhouse matches`.');
    if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (sub === 'result') {
      await finalizeMatch(i.client, gid, m, i.options.getInteger('winner', true), i.user.id);
      return ok(i, `Match #${m.id} recorded — ${sideName(m.winner)} wins.`);
    }
    await cancelMatch(i.client, gid, m, i.user.id);
    return ok(i, `Match #${m.id} cancelled. No stats recorded.`);
  }

  if (sub === 'adjust') {
    const user = i.options.getUser('user', true);
    const prof = profileOf(gid, user.id, game);
    if (!prof) return fail(i, `${user} isn't registered for ${def.name}.`);
    const oldAdjust = prof.adjust ?? 0;
    prof.adjust = i.options.getInteger('points', true);
    store.save();
    log(i.client, gid, `🛠️ <@${i.user.id}> set <@${user.id}>'s ${gTag(game)} rating adjustment ${oldAdjust} ➜ **${prof.adjust > 0 ? '+' : ''}${prof.adjust}**`);
    return ok(i, `${user}'s ${def.name} balance rating adjustment is now **${prof.adjust > 0 ? '+' : ''}${prof.adjust}** (100 ≈ one division).`, '⚖️ Rating adjusted');
  }

  if (sub === 'unregister') {
    const user = i.options.getUser('user', true);
    if (data.players[user.id]) delete data.players[user.id][game];
    data.queues[game] = queueOf(gid, game).filter((e) => e.userId !== user.id);
    const roleId = gameCfg(gid, game).pingRoleId;
    if (roleId) await (await i.guild.members.fetch(user.id).catch(() => null))?.roles.remove(roleId).catch(() => {});
    store.save();
    log(i.client, gid, `🛠️ <@${i.user.id}> deleted <@${user.id}>'s ${gTag(game)} registration`);
    await refreshPanel(i.client, gid, game);
    return ok(i, `${user}'s ${def.name} registration was deleted.`);
  }

  if (sub === 'ban' || sub === 'unban') {
    const user = i.options.getUser('user', true);
    const p = (data.players[user.id] ??= {});
    p.banned = sub === 'ban';
    p.banReason = sub === 'ban' ? i.options.getString('reason') ?? null : null;
    if (sub === 'unban') { p.cooldownUntil = null; p.missed = []; } // unban also lifts a no-show cooldown
    log(i.client, gid, `🛠️ <@${i.user.id}> ${sub === 'ban' ? '⛔ banned' : '✅ unbanned'} <@${user.id}>${p.banReason ? ` — ${p.banReason}` : ''}`);
    if (p.banned) {
      const pend = pendingOf(gid, user.id);
      if (pend) await failReadyCheck(i.client, gid, pend[0], [user.id], 'was removed by staff');
      for (const g of Object.keys(GAMES)) {
        data.queues[g] = queueOf(gid, g).filter((e) => e.userId !== user.id);
        await refreshPanel(i.client, gid, g);
      }
    }
    store.save();
    return ok(i, sub === 'ban' ? `${user} is banned from inhouses.${p.banReason ? `\n**Reason:** ${p.banReason}` : ''}` : `${user} can join inhouses again.`, sub === 'ban' ? '⛔ Inhouse ban' : '✅ Unbanned');
  }

  if (sub === 'maps') {
    const cfg = gameCfg(gid, game);
    const action = i.options.getString('action', true);
    const map = i.options.getString('map')?.trim();
    const pool = mapsOf(gid, game).slice();
    if (action === 'add') {
      if (!map) return fail(i, 'Add the `map` name.');
      if (!pool.some((x) => x.toLowerCase() === map.toLowerCase())) pool.push(map);
      cfg.maps = pool;
    } else if (action === 'remove') {
      if (!map) return fail(i, 'Add the `map` name.');
      const next = pool.filter((x) => x.toLowerCase() !== map.toLowerCase() && !x.toLowerCase().endsWith(`: ${map.toLowerCase()}`));
      if (next.length === pool.length) return fail(i, `**${map}** isn't in the pool.`);
      if (!next.length) return fail(i, 'The pool can\'t be empty.');
      cfg.maps = next;
    } else if (action === 'reset') cfg.maps = null;
    else if (action === 'mode-random' || action === 'mode-veto') {
      cfg.mapMode = action === 'mode-veto' ? 'veto' : 'random';
      store.save();
      log(i.client, gid, `🛠️ <@${i.user.id}> set ${gTag(game)} maps to **${cfg.mapMode === 'veto' ? 'captain veto' : 'random pick'}**`);
      return ok(i, cfg.mapMode === 'veto'
        ? `New ${def.name} matches start with a **captain veto**: ${Math.min(settings.vetoPoolSize ?? 7, mapsOf(gid, game).length)} random maps from the pool, captains take turns banning until one is left.`
        : `New ${def.name} matches get a **random map** from the pool (no repeats of the last ${settings.avoidRecentMaps} maps).`, '🗺️ Map selection');
    }
    store.save();
    await refreshPanel(i.client, gid, game);
    return ok(i, `${mapsOf(gid, game).map((x) => `• ${x}`).join('\n')}\n\n-# Chosen by: **${cfg.mapMode === 'veto' ? 'captain veto' : 'random pick'}**`, `🗺️ ${def.name} map pool (${mapsOf(gid, game).length})`);
  }

  if (sub === 'resetstats') {
    if (!i.options.getBoolean('confirm', true)) return fail(i, 'Set `confirm` to True to wipe the leaderboard.');
    const seasonName = i.options.getString('season_name')?.trim() || `Season ending ${DateTime.now().setZone(TZ).toFormat('d LLL yyyy')}`;
    const cfgR = gameCfg(gid, game);
    // 1) Hall of Fame post + archive, 2) wipe, 3) fresh leaderboard posted below the Hall of Fame
    const hof = hallOfFame(gid, game, seasonName);
    if (hof) {
      (data.seasons ??= {})[game] ??= [];
      data.seasons[game].push(hof.archive);
      const lbCh = cfgR.leaderboardChannelId ? await i.client.channels.fetch(cfgR.leaderboardChannelId).catch(() => null) : null;
      if (lbCh) {
        await lbCh.send(hof.message).catch(() => {});
        if (cfgR.leaderboardMessageId) await lbCh.messages.delete(cfgR.leaderboardMessageId).catch(() => {});
        cfgR.leaderboardMessageId = null;
      }
    }
    // The hidden learned rating is halved, not wiped — new peaks get entered for the new season anyway
    for (const p of Object.values(data.players)) if (p[game]?.learned) p[game].learned = Math.round(p[game].learned / 2);
    // 📚 Keep every player's full stats from before the reset (nothing is thrown away)
    (data.statResets ??= []).push({ game, name: seasonName, at: Date.now(), by: i.user.id, stats: JSON.parse(JSON.stringify(data.stats[game] ?? {})) });
    data.stats[game] = {};
    store.save();
    log(i.client, gid, `🛠️ <@${i.user.id}> **reset** the ${gTag(game)} leaderboard`);
    await refreshLeaderboard(i.client, gid, game);
    return ok(i, `${def.name} leaderboard has been reset${hof ? ' — the **Hall of Fame** was posted in the leaderboard channel' : ''}. New season, new glory! 🏆`);
  }
}

// ── Season recap: Hall of Fame ──────────────────────────────
function hallOfFame(gid, game, seasonName) {
  const def = GAMES[game];
  const all = leaderboardEntries(gid, game);
  if (!all.length) return null;
  const ranked = all.filter((e) => e.ranked);
  const top = (ranked.length ? ranked : all).slice(0, 10);
  const who = (e) => (isLegacyKey(e.userId) ? `**${e.riotId}**` : `<@${e.userId}>`);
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
  const done = Object.values(ih(gid).matches).filter((m) => m.game === game && m.status === 'done' && !m.test && m.endedAt >= since);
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

// ── Match history (old bot + new bot) for /profile ──────────
/** Old-record keys that belong to this Discord user in this game (Riot ID / username / server nickname). */
function legacyKeysOf(gid, userId, game, displayName = null) {
  const keys = new Set();
  const p = ih(gid).players[userId];
  const rows = LEGACY[game] ?? [];
  if (game === 'lol') {
    const id = String(p?.lol?.riotId ?? '').toLowerCase();
    if (id) {
      for (const r of rows) {
        if (r.riotId.toLowerCase() === id || (r.aliases ?? []).some((a) => a.toLowerCase() === id)) {
          keys.add(legacyKey(r));
          for (const a of r.aliases ?? []) keys.add(`riot:${a.toLowerCase()}`);
        }
      }
    }
  } else if (p?.username) {
    for (const r of rows) if (r.discord && r.discord.toLowerCase() === p.username.toLowerCase()) keys.add(legacyKey(r));
  }
  const s = statsOf(gid, game)[userId];
  if (s?.legacyKey) keys.add(s.legacyKey);
  // People without an old record: match the Discord name used in the old match posts
  for (const n of [displayName, p?.username]) if (n) keys.add(`name:${n}`);
  return keys;
}

/** Every game this player played (old + new bot), oldest first: { at, won, role, mates[] } */
function playerHistory(gid, userId, game, displayName = null) {
  const data = ih(gid);
  const mine = legacyKeysOf(gid, userId, game, displayName);
  // Link old-record keys to Discord accounts that have registered since
  const keyToUser = new Map();
  for (const uid of Object.keys(data.players)) {
    if (uid === userId || isDummy(uid)) continue;
    for (const k of legacyKeysOf(gid, uid, game)) if (!k.startsWith('name:')) keyToUser.set(k, uid);
  }
  const list = [];
  for (const g of LEGACY_MATCHES[game] ?? []) {
    const inW = g.w.find((k) => mine.has(k));
    const inL = inW ? null : g.l.find((k) => mine.has(k));
    const me = inW ?? inL;
    if (!me) continue;
    const team = inW ? g.w : g.l;
    const other = inW ? g.l : g.w;
    list.push({ at: g.at, won: !!inW, role: g.roles?.[me] ?? null, mates: team.filter((k) => k !== me).map((k) => keyToUser.get(k) ?? k), opps: other.map((k) => keyToUser.get(k) ?? k) });
  }
  for (const m of allMatches(gid)) {
    if (m.game !== game || m.status !== 'done' || m.test || !inMatch(m, userId)) continue;
    const t = m.teams.findIndex((team) => team.some((p) => p.userId === userId));
    list.push({
      at: m.endedAt, won: m.winner === t + 1, role: m.teams[t].find((p) => p.userId === userId)?.role ?? null,
      mates: m.teams[t].map((p) => p.userId).filter((u) => u !== userId && !isDummy(u)),
      opps: m.teams[1 - t].map((p) => p.userId).filter((u) => !isDummy(u)),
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
  const r = (LEGACY[game] ?? []).find((x) => legacyKey(x) === k);
  return `**${r ? (r.riotId.split('#')[0] || r.riotId) : k.replace(/^riot:@?/, '').split('#')[0]}**`;
}

// ── /profile: one card across all games ─────────────────────
function profileMessage(gid, user, displayName) {
  const data = ih(gid);
  const name = displayName ?? user.globalName ?? user.username;
  const bar = (wr) => '▰'.repeat(Math.round(wr * 10)) + '▱'.repeat(10 - Math.round(wr * 10));
  const games = [];
  let totW = 0; let totL = 0; let totMvp = 0;

  for (const g of Object.keys(GAMES)) {
    const def = GAMES[g];
    const prof = profileOf(gid, user.id, g);
    const s = statsOf(gid, g)[user.id];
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

    const ranked = leaderboardEntries(gid, g).filter((x) => x.ranked);
    const pos = ranked.findIndex((x) => x.userId === user.id);
    const toGo = Math.max(0, (settings.minRankedGames ?? 10) - played);
    const lines = [`### ${def.name}`];
    const nowRank = g === 'lol' ? liveText(prof?.live) : null;
    lines.push(prof ? `[${accountName(g, prof)}](${profileUrl(g, prof)}) · **${nowRank ? `Peak ${rankText(g, prof)}` : rankText(g, prof)}**${nowRank ? ` · now ${nowRank}` : ''}` : '*Not registered*');
    if (played) {
      lines.push(pos >= 0
        ? `🏆 **#${pos + 1}** of ${ranked.length} · **${pts(scoreOf(w, l))} pts**`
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
      if (mainRole) more.push(`Main ${roleLabel(g, mainRole)}`);
      if (bestDuo && bestDuo[1] >= 2) more.push(`🤝 Best duo ${mateName(g, bestDuo[0])} (${bestDuo[1]} wins together)`);
      if (more.length) lines.push(`-# ${more.join(' · ')}`);
    } else if (hist.length) {
      // Played with the old bot, but has no old record on the leaderboard
      const hw = hist.filter((x) => x.won).length;
      const more = [`Form ${form}`];
      if (mainRole) more.push(`Main ${roleLabel(g, mainRole)}`);
      if (bestDuo && bestDuo[1] >= 2) more.push(`🤝 Best duo ${mateName(g, bestDuo[0])} (${bestDuo[1]} wins together)`);
      lines.push(`📜 ${hist.length} old-bot game${hist.length > 1 ? 's' : ''} found (${hw}W ${hist.length - hw}L) — not counted on the leaderboard`, `-# ${more.join(' · ')}`);
    } else lines.push('-# No games yet — jump into the queue!');
    games.push({ g, text: lines.join('\n') });
  }

  const c = new ContainerBuilder().setAccentColor(colors.primary);
  const total = totW + totL;
  const head = `## ${keepCase(name)}\n-# NTNUI E-Sport inhouse profile\n` +
    (total ? `🎮 **${total}** games · **${totW}W ${totL}L** (${Math.round((totW / total) * 100)}%)${totMvp ? ` · 🏅 **${totMvp}** MVP${totMvp > 1 ? 's' : ''}` : ''}` : '🎮 No inhouse games yet') +
    (typeof data.players[user.id]?.sp === 'number' ? `\n${SP} **${spNum(data.players[user.id].sp)}** Studiepoeng` : '') +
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
  const recent = allMatches(gid).filter((m) => m.game === game && m.status === 'done' && !m.test)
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

// ── Backups ─────────────────────────────────────────────────
async function postBackup(client, gid, reason = 'Nightly backup') {
  const data = ih(gid);
  const id = data.backupChannelId ?? data.logChannelId;
  if (!id) return false;
  const ch = await client.channels.fetch(id).catch(() => null);
  if (!ch) return false;
  const path = require('path');
  const fs = require('fs');
  store.flush(); // the backup must include the latest changes
  const file = store.FILE;
  if (!fs.existsSync(file)) return false;
  const stamp = DateTime.now().setZone(TZ).toFormat('yyyy-LL-dd_HHmm');
  // Discord takes files up to 10 MB: a big database is sent compressed (.json.gz — the bot can restore both)
  let attachment = fs.readFileSync(file);
  let name = `ntnui-bot-backup_${stamp}.json`;
  if (attachment.length > 8 * 1024 * 1024) { attachment = require('zlib').gzipSync(attachment); name += '.gz'; }
  const sent = await ch.send({
    content: `💾 **${reason}** · <t:${Math.floor(Date.now() / 1000)}:f>\n-# To restore: see docs/BACKUPS.md, or Backups & Restore in the board panel (the server keeps its own copies too).`,
    files: [{ attachment, name }],
    allowedMentions: { parse: [] },
  }).catch((err) => { console.error('[inhouse] backup failed:', err.message); return null; });
  return !!sent;
}

// ════════════════════════════════════════════════════════════
// Extras: DM settings · confirmations · almost-full ping · auto-close & recap ·
// bounties · predictions · runback · duo queue · Wrapped
// ════════════════════════════════════════════════════════════

// ── 🔔 DM settings ──────────────────────────────────────────
const wantsDm = (gid, uid) => !isDummy(uid) && !ih(gid).players[uid]?.dmOff;

// ── 🔐 Two-step confirmations ───────────────────────────────
const confirmations = new Map();
async function askConfirm(i, title, text, run) {
  const token = Math.random().toString(36).slice(2, 10);
  confirmations.set(token, { userId: i.user.id, run });
  setTimeout(() => confirmations.delete(token), 65_000);
  const payload = {
    embeds: [new EmbedBuilder().setColor(colors.danger).setTitle(`⚠️ ${title}`).setDescription(`${text}\n\n-# Press **Confirm** within 60 seconds. This can't be undone.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:confirm:${token}`).setLabel('Confirm').setEmoji('✅').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ih:confirmno:${token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )],
    flags: MessageFlags.Ephemeral,
  };
  return i.deferred || i.replied ? i.editReply(payload) : i.reply(payload);
}
/** Runs a staff command again after the button press, using the original command's options. */
const rerunStaff = (orig) => async (bi) => {
  const proxy = Object.create(bi);
  proxy.options = orig.options;
  proxy.confirmed = true;
  await onStaff(proxy);
};

// ── 📣 "Almost full" ping ───────────────────────────────────
async function clearAlmostFull(client, gid, game, resetDone = true) {
  const st = gameCfg(gid, game).almostFull;
  if (!st) return;
  if (st.msg) {
    const ch = await client.channels.fetch(st.msg.channelId).catch(() => null);
    await ch?.messages.delete(st.msg.messageId).catch(() => {});
    st.msg = null;
  }
  st.since = null;
  if (resetDone) st.done = false;
}
function almostFullEmbed(gid, game, n) {
  const def = GAMES[game];
  const cfg = gameCfg(gid, game);
  return new EmbedBuilder().setColor(def.color)
    .setTitle(`${def.logo} ${def.name} queue is ${n}/${QUEUE_SIZE} — ${QUEUE_SIZE - n} more and it pops!`)
    .setDescription(`\`${'▰'.repeat(n)}${'▱'.repeat(QUEUE_SIZE - n)}\`\nJump in at <#${cfg.queueChannelId}> 🎮`);
}
async function almostFullTick(client, gid, game) {
  const cfg = gameCfg(gid, game);
  const st = (cfg.almostFull ??= {});
  const n = queueOf(gid, game).filter((e) => !isDummy(e.userId)).length; // dummies never trigger pings
  const at = settings.almostFullAt ?? 8;
  if (!cfg.open || ih(gid).almostFullOff) return clearAlmostFull(client, gid, game, true);
  if (n < at || n >= QUEUE_SIZE) { if (st.msg) await clearAlmostFull(client, gid, game, false); st.since = null; return; }
  st.since ??= Date.now();
  if (st.msg) {
    if (st.msg.count !== n) {
      const ch = await client.channels.fetch(st.msg.channelId).catch(() => null);
      await ch?.messages.edit(st.msg.messageId, { embeds: [almostFullEmbed(gid, game, n)] }).catch(() => {});
      st.msg.count = n;
    }
    return;
  }
  if (st.done || Date.now() - st.since < (settings.almostFullAfterSeconds ?? 60) * 1000) return;
  const ch = await client.channels.fetch(cfg.announceChannelId ?? cfg.queueChannelId).catch(() => null);
  if (!ch) return;
  const msg = await ch.send({
    content: cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : undefined,
    allowedMentions: { roles: cfg.pingRoleId ? [cfg.pingRoleId] : [] },
    embeds: [almostFullEmbed(gid, game, n)],
  }).catch(() => null);
  if (msg) { st.msg = { channelId: ch.id, messageId: msg.id, count: n }; st.done = true; store.save(); }
}

// ── 🏁 Open/close tracking, auto-close and 🌙 tonight's recap ──
async function sessionTick(client, gid, game, now) {
  const data = ih(gid);
  const cfg = gameCfg(gid, game);
  if (!cfg.queueChannelId) return false;
  let changed = false;
  // Auto-close a scheduled session that has gone quiet
  if (cfg.open && cfg.autoOpened && !data.autoCloseOff) {
    const busy = queueOf(gid, game).some((e) => !isDummy(e.userId))
      || Object.values(data.ready).some((rc) => rc.game === game)
      || Object.values(data.matches).some((m) => m.game === game && m.status === 'live');
    if (busy) cfg.emptySince = null;
    else {
      cfg.emptySince ??= now;
      if (now - cfg.emptySince >= (settings.autoCloseMinutes ?? 45) * 60_000) {
        cfg.open = false;
        data.queues[game] = [];
        await clearOpenPing(client, gid, game);
        log(client, gid, `🏁 ${gTag(game)} queue closed automatically — empty for ${settings.autoCloseMinutes ?? 45} minutes`);
        await refreshPanel(client, gid, game);
        changed = true;
      }
    }
  }
  // Opened / closed since the last check?
  if (cfg.open && !cfg.wasOpen) { cfg.wasOpen = true; cfg.openedAt = now; changed = true; }
  if (!cfg.open && cfg.wasOpen) {
    cfg.wasOpen = false;
    cfg.autoOpened = false;
    cfg.emptySince = null;
    await clearAlmostFull(client, gid, game, true);
    await postRecap(client, gid, game, cfg.openedAt ?? now - 6 * 3_600_000).catch((err) => console.error('[inhouse] recap', err));
    changed = true;
  }
  await almostFullTick(client, gid, game);
  return changed;
}

async function postRecap(client, gid, game, since) {
  const data = ih(gid);
  const def = GAMES[game];
  const cfg = gameCfg(gid, game);
  // Recaps go to general (the channel the "queue open" ping uses), not match history
  const chId = cfg.announceChannelId ?? data.recapChannelId ?? cfg.historyChannelId;
  if (!chId) return;
  const ms = Object.values(data.matches).filter((m) => m.game === game && m.status === 'done' && !m.test && m.endedAt >= since);
  if (!ms.length) return;
  const rec = {};
  const add = (u, won) => { if (isDummy(u)) return; const r = (rec[u] ??= { w: 0, l: 0, mvps: 0 }); if (won) r.w++; else r.l++; };
  for (const m of ms) m.teams.forEach((team, t) => team.forEach((p) => add(p.userId, m.winner === t + 1)));
  for (const m of ms) for (const u of m.mvp?.winners ?? []) if (rec[u]) rec[u].mvps++;
  const players = Object.entries(rec);
  const by = (f) => players.slice().sort(f)[0];
  const mvp = by((a, b) => b[1].mvps - a[1].mvps);
  const hot = by((a, b) => (b[1].w - b[1].l) - (a[1].w - a[1].l) || b[1].w - a[1].w);
  const grinder = by((a, b) => (b[1].w + b[1].l) - (a[1].w + a[1].l));
  const upset = ms.map((m) => {
    const win = m.totals[m.winner - 1]; const lose = m.totals[2 - m.winner];
    return { m, gap: lose > win ? ((lose - win) / ((lose + win) / 2)) * 100 : 0 };
  }).sort((a, b) => b.gap - a.gap)[0];
  const longest = ms.slice().sort((a, b) => (b.endedAt - b.createdAt) - (a.endedAt - a.createdAt))[0];
  const bounties = ms.flatMap((m) => m.bountyClaims ?? []);
  const predictors = {};
  for (const m of ms) for (const [u, t] of Object.entries(m.predictions ?? {})) { const p = (predictors[u] ??= { c: 0, t: 0 }); p.t++; if (t === m.winner) p.c++; }
  const bestPred = Object.entries(predictors).sort((a, b) => b[1].c - a[1].c || a[1].t - b[1].t)[0];
  const day = DateTime.fromMillis(since).setZone(TZ).toFormat('cccc');
  const lines = [
    mvp && mvp[1].mvps ? `🏅 **Most MVPs tonight:** <@${mvp[0]}> (${mvp[1].mvps})` : null,
    hot ? `🔥 **Hot hand:** <@${hot[0]}> went **${hot[1].w}–${hot[1].l}**` : null,
    upset?.gap >= 2 ? `😱 **Biggest upset:** ${sideName(upset.m.winner)} won Match #${upset.m.id} despite a ${upset.gap.toFixed(1)}% rating gap` : null,
    grinder ? `🏃 **Most games:** <@${grinder[0]}> (${grinder[1].w + grinder[1].l})` : null,
    `⏱️ **Longest game:** Match #${longest.id} · ${Math.round((longest.endedAt - longest.createdAt) / 60000)} min`,
    bounties.length ? `💰 **Bounties claimed:** ${bounties.map((b) => `<@${b.userId}>'s ${b.streak}-win streak`).join(', ')}` : null,
    bestPred && bestPred[1].c ? `🔮 **Best predictor:** <@${bestPred[0]}> (${bestPred[1].c}/${bestPred[1].t} correct)` : null,
    (() => {
      const wins = ms.flatMap((m) => m.betResult?.results ?? []).sort((a, b) => b.profit - a.profit)[0];
      return wins?.profit > 0 ? `⭐ **Biggest bet win:** <@${wins.u}> **+${spNum(wins.profit)}** Studiepoeng` : null;
    })(),
  ].filter(Boolean);
  const e = new EmbedBuilder().setColor(def.color ?? 0x5b3cc4)
    .setTitle(`🌙 ${day} ${def.logo} ${def.name} Inhouse Recap`)
    .setDescription(`**${ms.length}** match${ms.length > 1 ? 'es' : ''} · **${players.length}** players\n\n${lines.join('\n')}\n\n-# GG everyone — see you next time! 💜`);
  if (hasAsset(`logo-${game}.png`)) e.setThumbnail(`attachment://logo-${game}.png`);
  const ch = await client.channels.fetch(chId).catch(() => null);
  await ch?.send({ embeds: [e], allowedMentions: { parse: [] } }).catch(() => {});
}

// ── 💰 Bounties ─────────────────────────────────────────────
const BOUNTY_AT = () => settings.bountyStreak ?? 4;
function bountiesFor(gid, game, entries) {
  const stats = statsOf(gid, game);
  const placed = ih(gid).placedBounties ?? {}; // ⭐ bounties players put on someone with Studiepoeng
  return entries.filter((e) => !isDummy(e.userId) && ((stats[e.userId]?.streak ?? 0) >= BOUNTY_AT() || placed[e.userId]?.amount > 0))
    .map((e) => ({ userId: e.userId, streak: stats[e.userId]?.streak ?? 0, placed: placed[e.userId]?.amount ?? 0 }));
}
/** What a bounty pays: the streak part (from 4 wins) + whatever players put on their head. */
const bountyValue = (b) => ((b.streak ?? 0) >= BOUNTY_AT() ? bountyWorth(b.streak) : 0) + (b.placed ?? 0);

// ── ⭐ Studiepoeng (SP) — the inhouse currency ───────────────
// Everyone who registers gets 500. Spend them on 🔮 predictions (bets), earn them by
// predicting right or by ending someone's 💰 bounty streak.
const SP = '⭐';
const START_SP = () => settings.startStudiepoeng ?? 500;
const MIN_BET = () => settings.minBet ?? 10;
const spNum = (n) => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
const sp = (n) => `${SP} **${spNum(n)}**`;
const isRegistered = (gid, uid) => Object.keys(GAMES).some((g) => ih(gid).players[uid]?.[g]);
/** Make sure a registered player has a wallet (500 to start). Returns true if it was just created. */
function ensureWallet(gid, uid) {
  const p = ih(gid).players[uid];
  if (!p || typeof p.sp === 'number' || !isRegistered(gid, uid)) return false;
  p.sp = START_SP();
  p.spStats = { betWon: 0, betLost: 0, bounty: 0, bestWin: 0 };
  ledger(gid, uid, p.sp, p.sp, 'starting balance');
  return true;
}
const balanceOf = (gid, uid) => { ensureWallet(gid, uid); return ih(gid).players[uid]?.sp ?? null; };

// 📒 Studiepoeng ledger: every balance change is written down with a reason and, where it belongs to
// something, a reference (e.g. "match:12", "bounty:<user>", "market:color"). The newest 5000 are kept.
const LEDGER_MAX = 5000;
function ledger(gid, uid, n, bal, why, ref = null) {
  const L = (ih(gid).spLedger ??= []);
  L.push({ t: Date.now(), u: uid, n, bal, why, ...(ref ? { ref } : {}) });
  if (L.length > LEDGER_MAX) L.splice(0, L.length - LEDGER_MAX);
}
/**
 * Change someone's Studiepoeng. Balances never go below 0 (a payment that is too big is cut to what they have,
 * and the ledger shows what was really taken). Returns the new balance, or null if they have no wallet.
 */
function addSP(gid, uid, n, why = 'adjustment', ref = null) {
  ensureWallet(gid, uid);
  const p = ih(gid).players[uid];
  if (!p || typeof p.sp !== 'number' || !Number.isFinite(Number(n))) return null;
  const before = Number.isFinite(p.sp) ? p.sp : 0;
  p.sp = Math.max(0, before + Math.round(n));
  if (p.sp !== before) ledger(gid, uid, p.sp - before, p.sp, why, ref);
  return p.sp;
}
/** The ledger lines for one player (newest first). */
const ledgerOf = (gid, uid, limit = 20) => (ih(gid).spLedger ?? []).filter((x) => x.u === uid).slice(-limit).reverse();
const spStats = (gid, uid) => (ih(gid).players[uid].spStats ??= { betWon: 0, betLost: 0, bounty: 0, bestWin: 0 });

/** What a bounty is worth: 100 at 4 wins, ×1.5 for every extra win (rounded to 5). */
const bountyWorth = (streak) => Math.round(((settings.bountyBase ?? 100) * (settings.bountyGrowth ?? 1.5) ** Math.max(0, streak - BOUNTY_AT())) / 5) * 5;

function betPot(m) {
  const pot = { 1: 0, 2: 0 };
  for (const b of Object.values(m.bets ?? {})) pot[b.team] += b.amount;
  return pot;
}

/** Give every bet back (match cancelled / test match). */
function refundBets(gid, m) {
  for (const [u, b] of Object.entries(m.bets ?? {})) addSP(gid, u, b.amount, 'bet refunded', `match:${m.id}`);
  if (m.bets && Object.keys(m.bets).length) m.betsRefunded = true;
}

/** Pay out: winners get their bet back + a share of the losing side's pot (by how much they bet). */
function settleBets(gid, m) {
  const bets = Object.entries(m.bets ?? {});
  if (!bets.length) return;
  const pot = betPot(m);
  const W = pot[m.winner]; const L = pot[3 - m.winner];
  const results = [];
  for (const [u, b] of bets) {
    const st = spStats(gid, u);
    if (b.team === m.winner) {
      const profit = W ? Math.floor((L * b.amount) / W) : 0;
      addSP(gid, u, b.amount + profit, 'bet won', `match:${m.id}`);
      st.betWon += profit; st.bestWin = Math.max(st.bestWin ?? 0, profit);
      results.push({ u, profit });
    } else {
      st.betLost += b.amount;
      results.push({ u, profit: -b.amount });
    }
  }
  m.betResult = { pot: W + L, results: results.sort((a, b) => b.profit - a.profit) };
}

/** Bounties: the team that ends a streak shares its worth. */
function payBounties(gid, m) {
  for (const b of m.bountyClaims ?? []) {
    const pb = ih(gid).placedBounties?.[b.userId];
    b.placed = Math.min(b.placed ?? 0, pb?.amount ?? 0); // removed by the board during the match → not paid out
    b.worth = bountyValue(b);
    if (pb && b.placed) {
      // Take the collected part off what each buyer still has "in" the bounty (for fair refunds later)
      const left = Math.max(0, pb.amount - b.placed);
      if (pb.from && pb.amount > 0) for (const u of Object.keys(pb.from)) pb.from[u] = Math.floor(pb.from[u] * (left / pb.amount));
      pb.amount = left;
      if (!pb.amount) delete ih(gid).placedBounties[b.userId];
    }
    const hunters = m.teams[b.by - 1].map((p) => p.userId).filter((u) => !isDummy(u) && balanceOf(gid, u) !== null);
    b.share = hunters.length ? Math.floor(b.worth / hunters.length) : 0;
    for (const u of hunters) { addSP(gid, u, b.share, `bounty on <@${b.userId}>`, `match:${m.id}`); spStats(gid, u).bounty += b.share; }
    b.hunters = hunters;
  }
}

function betModal(gid, m, team, uid) {
  const bal = balanceOf(gid, uid) ?? 0;
  const old = m.bets?.[uid];
  const free = bal + (old?.amount ?? 0);
  return new ModalBuilder().setCustomId(`ih:bet:${m.id}:${team}`).setTitle(`🔮 Bet on ${sideName(team)} — Match #${m.id}`).addLabelComponents(
    new LabelBuilder().setLabel(`How many Studiepoeng? (you have ${spNum(free)})`)
      .setDescription(`Min ${MIN_BET()}. Win = your bet back + a share of the other side's bets. Type "all" to go all in.`)
      .setTextInputComponent(new TextInputBuilder().setCustomId('amount').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(9)
        .setPlaceholder(old ? `Now: ${spNum(old.amount)} on ${sideName(old.team)}` : `e.g. ${Math.min(free, 100)}`)));
}

async function onBetModal(i, matchId, team) {
  const gid = i.guildId;
  const m = ih(gid).matches[matchId];
  if (!m || m.status !== 'live') return fail(i, 'This match is over.');
  if (inMatch(m, i.user.id)) return fail(i, 'You\'re playing in this match — no betting on yourself! 😄');
  if (!predictionOpen(m)) return fail(i, 'Betting closed while you were typing. Catch the next one! 🔮');
  const bal = balanceOf(gid, i.user.id);
  if (bal === null) return fail(i, `Register for any inhouse first — you get ${sp(START_SP())} Studiepoeng to start with!`);
  const old = m.bets?.[i.user.id];
  const free = bal + (old?.amount ?? 0);
  const raw = i.fields.getTextInputValue('amount').trim().toLowerCase().replace(/[\s.,]/g, '');
  const amount = ['all', 'alt', 'allin', 'max'].includes(raw) ? free : Number(raw);
  if (!Number.isInteger(amount) || amount <= 0) return fail(i, 'Type a whole number, like `100` (or `all`).');
  if (amount < MIN_BET()) return fail(i, `The smallest bet is ${sp(MIN_BET())}.`);
  if (amount > free) return fail(i, `You only have ${sp(free)}.`);
  if (old) addSP(gid, i.user.id, old.amount, 'bet changed', `match:${m.id}`); // swap the old bet for the new one
  addSP(gid, i.user.id, -amount, 'bet placed', `match:${m.id}`);
  (m.bets ??= {})[i.user.id] = { team: Number(team), amount, at: Date.now() };
  (m.predictions ??= {})[i.user.id] = Number(team);
  store.save();
  refreshOngoing(i.client, gid).catch(() => {});
  log(i.client, gid, `🔮 <@${i.user.id}> bet ${sp(amount)} on **${teamLabel(m, Number(team))}** in ${gTag(m.game)} match **#${m.id}**`);
  const pot = betPot(m);
  return ok(i, `${old ? 'Changed to' : 'You bet'} ${sp(amount)} on **${teamLabel(m, Number(team))}** in Match #${m.id}.\n` +
    `Pot right now: 🔵 ${sp(pot[1])} vs 🔴 ${sp(pot[2])}\nYou have ${sp(balanceOf(gid, i.user.id))} left. You can change your bet until <t:${Math.floor((m.createdAt + (settings.predictionMinutes ?? 8) * 60_000) / 1000)}:t>.`, '🔮 Bet placed');
}

/** 💀 Bounty-claimed poster with crossed-out profile pictures (posted in match history). */
async function claimedPoster(client, gid, m) {
  const { crossedAvatar } = require('./claimed');
  const c = new ContainerBuilder().setAccentColor(0xef4444)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 💀 BOUNTY CLAIMED\n-# ${GAMES[m.game].logo} ${GAMES[m.game].name} · Match #${m.id}`));
  const files = [];
  for (const b of m.bountyClaims) {
    const user = await client.users.fetch(b.userId).catch(() => null);
    const pic = await crossedAvatar(user?.displayAvatarURL?.({ extension: 'png', size: 128, forceStatic: true }));
    const text = `### ~~<@${b.userId}>~~\n` +
      `${b.streak >= BOUNTY_AT() ? `🧊 Their **${b.streak}-win streak** is over` : '🎯 The price on their head was collected'}\n` +
      `${SP} **${spNum(b.worth)}** split between ${teamLabel(m, b.by)}${b.hunters?.length ? ` — **+${spNum(b.share)}** each` : ''}`;
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    if (pic) {
      const name = `claimed-${b.userId}.png`;
      files.push({ attachment: pic, name });
      c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(`attachment://${name}`).setDescription('Claimed')));
    } else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  }
  return { components: [c], files, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** ⭐ Richest players (shown under the prediction leaderboard and in /studiepoeng top). */
function richest(gid, n = 10) {
  return Object.entries(ih(gid).players).filter(([u, p]) => typeof p.sp === 'number' && !hasLeft(gid, u))
    .sort((a, b) => b[1].sp - a[1].sp).slice(0, n);
}
function richestEmbed(gid) {
  const medals = ['🥇', '🥈', '🥉'];
  const rows = richest(gid);
  return new EmbedBuilder().setColor(0xf5c542).setThumbnail('attachment://plain').setTitle(`${SP} Studiepoeng — richest players`)
    .setDescription(rows.length ? rows.map(([u, p], k) => `${medals[k] ?? `\`${String(k + 1).padStart(2, '0')}\``} <@${u}> — ${sp(p.sp)}`).join('\n') : '-# Nobody has Studiepoeng yet — register to get 500!');
}

const studiepoengCommand = new SlashCommandBuilder()
  .setName('studiepoeng').setDescription('⭐ Studiepoeng — the inhouse currency')
  .addSubcommand((s) => s.setName('balance').setDescription('How many Studiepoeng you (or someone) have')
    .addUserOption((o) => o.setName('user').setDescription('Whose balance (default: yours)')))
  .addSubcommand((s) => s.setName('top').setDescription('The richest players'))
  .addSubcommand((s) => s.setName('give').setDescription('Staff: give (or take, with a minus) Studiepoeng')
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addIntegerOption((o) => o.setName('amount').setDescription('How many (negative to take away)').setRequired(true).setMinValue(-100000).setMaxValue(100000))
    .addStringOption((o) => o.setName('reason').setDescription('Why (shown in the staff log)').setMaxLength(200)));

async function onStudiepoeng(i) {
  const gid = i.guildId;
  const sub = i.options.getSubcommand();
  if (sub === 'top') {
    return i.reply({ embeds: [richestEmbed(gid)], allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral });
  }
  if (sub === 'balance') {
    const user = i.options.getUser('user') ?? i.user;
    const bal = balanceOf(gid, user.id);
    store.save();
    if (bal === null) return fail(i, user.id === i.user.id ? `You don't have Studiepoeng yet — register for any inhouse and you get ${sp(START_SP())}!` : `${user} isn't registered for any inhouse yet.`);
    const st = spStats(gid, user.id);
    const rank = richest(gid, 9999).findIndex(([u]) => u === user.id);
    return i.reply({ embeds: [new EmbedBuilder().setColor(0xf5c542).setAuthor({ name: user.displayName ?? user.username, iconURL: user.displayAvatarURL?.() ?? undefined })
      .setTitle(`${SP} ${spNum(bal)} Studiepoeng`)
      .setDescription([
        rank >= 0 ? `🏦 **#${rank + 1}** richest player` : null,
        `🔮 Predictions: **+${spNum(st.betWon)}** won · **-${spNum(st.betLost)}** lost${st.bestWin ? ` · best win **+${spNum(st.bestWin)}**` : ''}`,
        `💰 Bounties collected: **+${spNum(st.bounty)}**`,
        '-# Bet on matches with 🔮 in #ongoing-matches · end win streaks for bounties',
      ].filter(Boolean).join('\n'))], allowedMentions: { parse: [] }, flags: MessageFlags.Ephemeral });
  }
  // give
  if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can give Studiepoeng.');
  const user = i.options.getUser('user', true);
  const amount = i.options.getInteger('amount', true);
  if (balanceOf(gid, user.id) === null) return fail(i, `${user} isn't registered for any inhouse, so they have no wallet yet.`);
  const reason = i.options.getString('reason');
  const now = addSP(gid, user.id, amount, `staff: <@${i.user.id}>${reason ? ` — ${reason.slice(0, 100)}` : ''}`, 'staff');
  store.save();
  log(i.client, gid, `🛠️ <@${i.user.id}> ${amount >= 0 ? 'gave' : 'took'} ${sp(Math.abs(amount))} ${amount >= 0 ? 'to' : 'from'} <@${user.id}> → now ${sp(now)}${reason ? ` — ${reason}` : ''}`);
  return ok(i, `${user} now has ${sp(now)}.`, `${SP} Studiepoeng ${amount >= 0 ? 'given' : 'taken'}`);
}

// ── 🔮 Spectator predictions ────────────────────────────────
const predictionOpen = (m) => m.status === 'live' && Date.now() < m.createdAt + (settings.predictionMinutes ?? 8) * 60_000;
function scorePredictions(gid, m) {
  if (m.test || !m.predictions) return;
  const data = ih(gid);
  const st = ((data.predStats ??= {})[m.game] ??= {});
  let right = 0;
  for (const [u, t] of Object.entries(m.predictions)) {
    const s = (st[u] ??= { c: 0, t: 0 });
    s.t++;
    if (t === m.winner) { s.c++; right++; }
  }
  m.predRight = right;
}
/** 🔮 Prediction leaderboard: one card per game (logo + the top predictor's picture) and the richest players. */
async function predictionBoard(client, gid) {
  const data = ih(gid);
  const medals = ['🥇', '🥈', '🥉'];
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const bar = (p) => '▰'.repeat(Math.round(p * 10)) + '▱'.repeat(10 - Math.round(p * 10));
  const pic = async (u) => {
    if (!/^\d{15,21}$/.test(u) || isDummy(u)) return null;
    const user = await client?.users?.fetch(u).catch(() => null);
    return user?.displayAvatarURL?.({ extension: 'png', size: 128 }) ?? null;
  };
  const withThumb = (c, text, url) => (url ? c.addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text)).setThumbnailAccessory(new ThumbnailBuilder().setURL(url))) : c.addTextDisplayComponents(new TextDisplayBuilder().setContent(text)));
  const out = [];
  out.push(new ContainerBuilder().setAccentColor(0x8b5cf6).addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `# 🔮 Prediction Leaderboard\nBet ${SP} Studiepoeng on the winner in #ongoing-matches during the **first ${settings.predictionMinutes ?? 8} minutes** of a match.\n-# Call it right → your bet back + a share of the other side's pot.`)));
  for (const def of Object.values(GAMES)) {
    const rows = Object.entries(data.predStats?.[def.key] ?? {}).filter(([, st]) => st.t > 0)
      .sort((a2, b2) => b2[1].c - a2[1].c || (b2[1].c / b2[1].t) - (a2[1].c / a2[1].t) || a2[1].t - b2[1].t).slice(0, 8);
    const c = new ContainerBuilder().setAccentColor(def.color);
    withThumb(c, `## ${def.logo} ${def.name}\n-# ${rows.length ? `${rows.length} predictor${rows.length > 1 ? 's' : ''} so far` : 'No predictions yet — be the first!'}`, hasAsset(`logo-${def.key}.png`) ? `attachment://logo-${def.key}.png` : null);
    if (rows.length) {
      const [u, st] = rows[0];
      c.addSeparatorComponents(sep());
      withThumb(c, `### 👑 <@${u}>\n**${st.c}/${st.t}** called right · **${Math.round((st.c / st.t) * 100)}%**\n\`${bar(st.c / st.t)}\``, await pic(u));
      if (rows.length > 1) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(rows.slice(1).map(([u2, s2], k) => `${medals[k + 1] ?? `\`${String(k + 2).padStart(2, '0')}\``} <@${u2}> · **${s2.c}/${s2.t}** · ${Math.round((s2.c / s2.t) * 100)}%`).join('\n')));
    }
    out.push(c);
  }
  const rich = richest(gid, 8);
  const rc = new ContainerBuilder().setAccentColor(0xf5c542);
  if (rich.length) {
    withThumb(rc, `## ${SP} Richest Players\n### 👑 <@${rich[0][0]}>\n**${spNum(rich[0][1].sp)}** Studiepoeng`, await pic(rich[0][0]));
    if (rich.length > 1) rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(rich.slice(1).map(([u, p2], k) => `${medals[k + 1] ?? `\`${String(k + 2).padStart(2, '0')}\``} <@${u}> · ${SP} ${spNum(p2.sp)}`).join('\n')));
  } else rc.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${SP} Richest Players\n-# Nobody has Studiepoeng yet — register for an inhouse to get 500!`));
  out.push(rc);
  return { components: out, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
function refreshPredictionBoard(client, gid) {
  return serial(`pred:${gid}`, async () => {
    const data = ih(gid);
    if (!data.predBoard?.channelId) return;
    const ch = await client.channels.fetch(data.predBoard.channelId).catch(() => null);
    if (!ch) return;
    const p = await predictionBoard(client, gid);
    const edited = data.predBoard.messageId ? await ch.messages.edit(data.predBoard.messageId, p).catch(() => null) : null;
    if (edited) return;
    // The old-style board can't be turned into the new layout by editing → post a new one and remove the old one
    const msg = await ch.send(p).catch((err) => { console.error('[inhouse] prediction board', err); return null; });
    if (msg) {
      if (data.predBoard.messageId) await ch.messages.delete(data.predBoard.messageId).catch(() => {});
      data.predBoard.messageId = msg.id; store.save();
    }
  });
}

// ── 👯 Duo queue ────────────────────────────────────────────
const DUO_HOURS = 12;
// Duo rules (all games): Grandmaster+ can't duo · Master needs staff approval · everyone below duos freely.
// Valorant has no Master/GM, so Immortal = needs approval and Radiant = can't duo.
const DUO_TIERS = { lol: ['MASTER', 'GRANDMASTER', LOL_TIERS], val: ['IMMORTAL', 'RADIANT', VAL_TIERS], ow: ['MASTER', 'GRANDMASTER', OW_TIERS] };
const duoRuleText = (game) => (game === 'val' ? 'Radiant can\'t duo · Immortal needs staff approval' : 'Grandmaster+ can\'t duo · Master needs staff approval');
/** 'ok' | 'approve' (needs staff) | 'blocked' */
function duoLevel(gid, uid, game) {
  const prof = profileOf(gid, uid, game);
  if (!prof) return 'ok';
  const [approveAt, blockAt, list] = DUO_TIERS[game];
  const tiers = game === 'ow' ? Object.values(prof.ranks ?? {}).map((r) => r.tier) : [prof.tier];
  const top = Math.max(-1, ...tiers.map((t) => list.indexOf(t)));
  return top >= list.indexOf(blockAt) ? 'blocked' : top >= list.indexOf(approveAt) ? 'approve' : 'ok';
}
const tooHighForDuo = (gid, uid, game) => duoLevel(gid, uid, game) === 'blocked';
const tierWord = (game, lvl) => (lvl === 'blocked' ? (game === 'val' ? 'Radiant' : 'Grandmaster or higher') : (game === 'val' ? 'Immortal' : 'Master'));

/** 🔒 A private thread in the queue channel that only staff can see — duo approvals go here. */
async function staffThread(client, gid, game) {
  const data = ih(gid);
  const cfg = gameCfg(gid, game);
  const known = (data.staffThreads ??= {})[game];
  if (known) {
    const th = await client.channels.fetch(known).catch(() => null);
    if (th) { if (th.archived) await th.setArchived(false).catch(() => {}); return th; }
  }
  const ch = cfg.queueChannelId ? await client.channels.fetch(cfg.queueChannelId).catch(() => null) : null;
  if (!ch?.threads?.create) return null;
  const th = await ch.threads.create({ name: '🔒 Staff · Duo Approvals', type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 10080, reason: 'Duo approvals (staff only)' }).catch((err) => { console.warn('[inhouse] staff thread', err.message); return null; });
  if (!th) return null;
  data.staffThreads[game] = th.id;
  store.save();
  const role = data.staffRoleId ? await ch.guild?.roles?.fetch(data.staffRoleId).catch(() => null) : null;
  try {
    if (role) {
      await ch.guild?.members?.fetch().catch(() => {});
      for (const mem of [...(role.members?.values?.() ?? [])].slice(0, 50)) await th.members.add(mem.id).catch(() => {});
    }
  } catch (err) { console.warn('[inhouse] adding staff to the duo thread', err.message); }
  await th.send({ embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🔒 Staff · Duo Approvals')
    .setDescription(`Only inhouse staff can see this thread.\nWhen a **${game === 'val' ? 'Immortal' : 'Master'}** player wants to duo, the request lands here — approve or deny it with the buttons.`)] }).catch(() => {});
  return th;
}
const duosOf = (gid, game) => ((ih(gid).duos ??= {})[game] ??= []).filter((d) => Date.now() - d.since < DUO_HOURS * 3_600_000);
const duoOfUser = (gid, game, uid) => duosOf(gid, game).find((d) => d.a === uid || d.b === uid);
/** Balance rule: duos stay on the same team (max one duo per team). */
function duoRules(gid, game, entries) {
  const ids = new Set(entries.map((e) => e.userId));
  const active = duosOf(gid, game).filter((d) => ids.has(d.a) && ids.has(d.b)).slice(0, 2);
  const cost = (A) => {
    const inA = new Set(A.map((p) => p.userId));
    let c = 0; let sameA = 0; let sameB = 0;
    for (const d of active) {
      const together = inA.has(d.a) === inA.has(d.b);
      if (d.mode === 'same') { if (!together) c += 100_000; else if (inA.has(d.a)) sameA++; else sameB++; }
      else if (together) c += 100_000;
    }
    if (sameA > 1 || sameB > 1) c += 100_000;
    return c;
  };
  return { active, cost };
}

// ── 🔁 Runback ──────────────────────────────────────────────
function runbackRow(m) {
  const real = m.teams.flat().length; // every player has to agree (10 in a 5v5)
  const n = (m.runback?.votes ?? []).length;
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ih:runback:${m.id}`)
    .setLabel(m.runbackDone ? 'Runback! New match starting…' : `Runback — same teams, sides swapped (${n}/${real})`)
    .setEmoji('🔁').setStyle(ButtonStyle.Success).setDisabled(!!m.runbackDone));
}
async function startRunback(client, gid, m) {
  const data = ih(gid);
  const ids = m.teams.flat().map((p) => p.userId);
  const busy = ids.filter((u) => !isDummy(u) && (liveMatchOf(gid, u) || pendingOf(gid, u)));
  const lobbyCh = await client.channels.fetch(m.channels.lobby).catch(() => null);
  if (busy.length) {
    m.runbackDone = false;
    m.runback = { votes: [], extended: m.runback?.extended };
    store.save();
    await lobbyCh?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`🔁 No runback — ${busy.map((u) => `<@${u}>`).join(', ')} already joined another ready check or match.`)], allowedMentions: { parse: [] } }).catch(() => {});
    return;
  }
  for (const g of Object.keys(GAMES)) data.queues[g] = queueOf(gid, g).filter((e) => !ids.includes(e.userId)); // they're playing again
  m.runbackDone = true;
  const entries = m.teams.flat().map((p) => ({ userId: p.userId, role: p.role ?? null }));
  const swapped = [m.teams[1], m.teams[0]].map((t) => t.map((p) => ({ ...p, sub: false })));
  const m2 = await createMatch(client, gid, m.game, entries, null, { fixedTeams: swapped, runbackOf: m.id });
  // Move everyone from the old team voice into the new one
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (guild && m2?.channels?.voice?.length === 2) {
    for (const [t, team] of m2.teams.entries()) {
      for (const p of team) {
        if (isDummy(p.userId)) continue;
        const mem = await guild.members.fetch(p.userId).catch(() => null);
        if (mem?.voice?.channelId && (m.channels.voice ?? []).includes(mem.voice.channelId)) await mem.voice.setChannel(m2.channels.voice[t]).catch(() => {});
      }
    }
  }
  m.deleteAt = Date.now() + 5_000;
  store.save();
  scheduleCleanup(client, gid, m);
  log(client, gid, `🔁 Match **#${m.id}** runback → match **#${m2?.id ?? '?'}** (sides swapped)`);
  await lobbyCh?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`🔁 **Runback!** Match #${m2?.id} is ready${m2?.channels?.lobby ? ` in <#${m2.channels.lobby}>` : ''} — same teams, sides swapped. This lobby closes now.`)], allowedMentions: { parse: [] } }).catch(() => {});
  for (const g of Object.keys(GAMES)) refreshPanel(client, gid, g).catch(() => {});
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
      (typeof ih(gid).players[user.id]?.sp === 'number' ? `\n\n### ${SP} ${spNum(ih(gid).players[user.id].sp)} Studiepoeng\n-# Bet on matches with 🔮 in #ongoing-matches` : '')));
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
      const p = ih(gid).players[user.id];
      if (typeof p?.sp !== 'number') return null;
      const st = p.spStats ?? {};
      const bits = [st.betWon ? `+${spNum(st.betWon)} from predictions` : null, st.bounty ? `+${spNum(st.bounty)} from bounties` : null, st.bestWin ? `best bet **+${spNum(st.bestWin)}**` : null].filter(Boolean);
      return `### ${SP} ${spNum(p.sp)} Studiepoeng\n-# ${bits.length ? bits.join(' · ') : 'Bet on a match with 🔮 to grow your stack'}`;
    })(),
    months ? `### 📅 Most active month: ${months[0]}\n-# ${pl(months[1], 'game')}` : null,
    role ? `### 🎯 Favourite role: ${roleLabel(role[0].split('|')[0], role[0].split('|')[1])}\n-# ${pl(role[1], 'game')}${perGame.length > 1 ? ` in ${GAMES[role[0].split('|')[0]].name}` : ''}` : null,
  ].filter(Boolean);
  for (const b of blocks) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(b));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent('-# 💜 Get yours with /wrapped'));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** Shared by /duo invite and the 👯 Duo button on the queue panel. */
async function sendDuoInvite(i, game, partner) {
  const mode = 'same';
  const gid = i.guildId;
  const data = ih(gid);
  const def = GAMES[game];
  if (!partner || partner.id === i.user.id || partner.bot) return fail(i, 'Pick a friend, not yourself. 😄');
  for (const u of [i.user.id, partner.id]) {
    if (!profileOf(gid, u, game)) return fail(i, `<@${u}> isn't registered for ${def.name} yet.`);
    if (tooHighForDuo(gid, u, game)) return fail(i, `<@${u}> is **${tierWord(game, 'blocked')}** — they can't duo, so balancing stays fair.`);
    if (duoOfUser(gid, game, u)) return fail(i, `<@${u}> is already in a ${def.name} duo. (\`/duo leave\` first)`);
  }
  const token = Math.random().toString(36).slice(2, 10);
  (data.duoInvites ??= {})[token] = { a: i.user.id, b: partner.id, game, mode, expires: Date.now() + 10 * 60_000 };
  store.save();
  const msg = await i.channel?.send({
    content: `<@${partner.id}>`,
    allowedMentions: { users: [partner.id] },
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`👯 Duo invite — ${def.name}`)
      .setDescription(`<@${i.user.id}> wants to duo with you — you'll be put **🤝 on the same team** for your next match.\n-# Expires <t:${Math.floor((Date.now() + 10 * 60_000) / 1000)}:R>`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:duoyes:${token}`).setLabel('Accept').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`ih:duono:${token}`).setLabel('Decline').setStyle(ButtonStyle.Secondary),
    )],
  }).catch(() => null);
  if (!msg) { delete data.duoInvites[token]; return fail(i, 'I can\'t post the invite in this channel — try `/duo invite` somewhere else.'); }
  deleteLater(gid, msg.channelId, msg.id, 10 * 60_000);
  const needsOk = [i.user.id, partner.id].some((u) => duoLevel(gid, u, game) === 'approve');
  return ok(i, `Invite sent to ${partner}. It expires in 10 minutes.${needsOk ? `\n⏳ Because one of you is **${tierWord(game, 'approve')}**, staff need to approve the duo after ${partner} accepts.` : ''}\n-# One duo per team · ${duoRuleText(game)}.`, '👯 Duo invite sent');
}

/** The private picker shown by the 👯 Duo button. */
function duoPicker(gid, uid, game) {
  const def = GAMES[game];
  const mine = duoOfUser(gid, game, uid);
  if (mine) {
    const other = mine.a === uid ? mine.b : mine.a;
    return {
      embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`👯 Your ${def.name} duo`)
        .setDescription(`You're duo'd with <@${other}> — **🤝 same team** in your next match together.\n-# You both still join the queue as normal. The duo ends after that match (or <t:${Math.floor((mine.since + DUO_HOURS * 3_600_000) / 1000)}:R> if you don't play).`)],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ih:duoleave:${game}`).setLabel('Leave duo').setEmoji('👋').setStyle(ButtonStyle.Danger))],
      flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    };
  }
  return {
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`👯 Duo queue — ${def.name}`)
      .setDescription(`Pick your friend — they get an invite to accept, and you'll always be put on the **same team**.\n\n-# ${duoRuleText(game)[0].toUpperCase() + duoRuleText(game).slice(1)} · one duo per team · lasts one match`)],
    components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`ih:duopick:${game}`).setPlaceholder('🤝 Who do you want on your team?'))],
    flags: MessageFlags.Ephemeral,
  };
}

// ── 🎉 Riot rank tracking (needs RIOT_API_KEY) ──────────────
// A few registered League players are checked every 30 s, so everyone is refreshed
// about every 6 hours without hitting Riot's rate limits. It:
//  • keeps their current Solo/Duo rank for /profile and /stats
//  • raises their registered peak automatically if they climb above it
//  • posts a 🎉 rank-up when they reach a new tier (if a rank-up channel is set)
const RIOT_BATCH = 8;
const RIOT_RECHECK_HOURS = 6;
const liveText = (live) => (!live ? null : live.tier ? rankText('lol', { tier: live.tier, div: live.div, lp: live.lp }) : live.unranked ? 'Unranked' : null);

const riotBusy = new Set(); // servers whose rank refresh is still running
async function riotTick(client, gid) {
  if (!process.env.RIOT_API_KEY) return false;
  const data = ih(gid);
  const now = Date.now();
  const due = Object.entries(data.players)
    .filter(([u, p]) => !isDummy(u) && p.lol?.riotId && now - (p.lol.live?.at ?? 0) > RIOT_RECHECK_HOURS * 3_600_000)
    .sort((a, b) => (a[1].lol.live?.at ?? 0) - (b[1].lol.live?.at ?? 0))
    .slice(0, RIOT_BATCH);
  if (!due.length) return false;
  for (const [uid, p] of due) {
    const prof = p.lol;
    if (!prof.puuid) {
      const acc = await lolAccount(prof.riotId, { background: true });
      if (acc.notFound) { prof.live = { missing: true, at: now }; continue; }
      if (!acc.puuid) break; // Riot is down or rate-limited → try again next time
      prof.puuid = acc.puuid;
    }
    const r = await lolRankByPuuid(prof.puuid, { background: true });
    if (r.error) break; // rate limit or outage → the rest wait for the next round
    const prev = prof.live;
    prof.live = r.tier ? { tier: r.tier, div: r.div, lp: r.lp, wins: r.wins, losses: r.losses, at: now }
      : r.unranked ? { unranked: true, at: now } : { missing: true, at: now };
    if (!r.tier) continue;
    const apex = LOL_TIERS.indexOf(r.tier) >= 7;
    // 📈 Climbed above the registered peak → the peak follows
    const peak = rating('lol', { ...prof, adjust: 0, learned: 0 });
    const now2 = rating('lol', { tier: r.tier, div: r.div, lp: r.lp });
    if (now2 > peak) {
      const before = rankText('lol', prof);
      Object.assign(prof, { tier: r.tier, div: apex ? null : r.div, lp: r.lp });
      log(client, gid, `📈 <@${uid}>'s League peak was raised automatically: ${before} ➜ **${rankText('lol', prof)}** (their current Solo/Duo rank)`);
    }
    // 🎉 New tier
    if (prev?.tier && LOL_TIERS.indexOf(r.tier) > LOL_TIERS.indexOf(prev.tier) && data.rankupChannelId) {
      const ch = await client.channels.fetch(data.rankupChannelId).catch(() => null);
      await ch?.send({
        embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle(`🎉 ${cap(r.tier)}!`)
          .setDescription(`<@${uid}> just climbed from **${cap(prev.tier)}** to **${rankText('lol', { tier: r.tier, div: r.div, lp: r.lp })}** in Solo/Duo! GG 🎉\n-# [${prof.riotId}](${profileUrl('lol', prof)})`)],
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
  }
  store.save();
  return true;
}

// ── Buttons ─────────────────────────────────────────────────
async function onButton(i) {
  const [, action, a, b] = i.customId.split(':');
  // 🏅 MVP vote from a DM (no server attached to the click → the server ID is in the button)
  if (action === 'dmmvp') return castMvpVote(i, a, ih(a).matches[b], i.values?.[0], true);
  const gid = i.guildId;
  const data = ih(gid);

  if (action === 'join') {
    const game = a;
    const role = b === 'any' ? null : b;
    const def = GAMES[game];
    const cfg = gameCfg(gid, game);
    const player = data.players[i.user.id] ?? {};
    const prof = player[game];
    if (prof && !prof.link) return fail(i, `Your registration is missing your profile link. Register again${ih(gid).registrationChannelId ? ` in <#${ih(gid).registrationChannelId}>` : ''} and add your ${game === 'lol' ? '**EUW op.gg**' : game === 'val' ? '**tracker.gg**' : '**tracker.gg**'} link.`, '🔗 Profile link needed');
    if (player.banned) return fail(i, `You're banned from inhouses.${player.banReason ? `\n**Reason:** ${player.banReason}` : ''}`);
    if (!prof) return fail(i, `You need to register first${ih(gid).registrationChannelId ? ` in <#${ih(gid).registrationChannelId}>` : ' — ask inhouse staff where the registration panel is'}.\n\nThis lets the bot balance teams fairly and show your profile link.`, '📝 Not registered');
    if (!cfg.open) return fail(i, 'The queue is closed right now.');
    if (player.cooldownUntil > Date.now()) return fail(i, `You missed several ready checks, so you can queue again <t:${Math.floor(player.cooldownUntil / 1000)}:R>.`, '⏳ Queue cooldown');
    if (pendingOf(gid, i.user.id)) return fail(i, 'You\'re in a ready check right now — press **Ready** on it!');
    if (liveMatchOf(gid, i.user.id)) return fail(i, 'You\'re already in a live match.');
    const other = queuedGameOf(gid, i.user.id);
    if (other && other !== game) return fail(i, `You're already in the ${GAMES[other].name} queue. Leave it first.`);

    const q = queueOf(gid, game).filter((e) => e.userId !== i.user.id); // switching roles is allowed
    if (role === 'fill' && def.fillMinTier) {
      const tiers = def.tiers;
      if (tiers.indexOf(prof.tier) < tiers.indexOf(def.fillMinTier)) return fail(i, `${def.fill.label} is only for ${cap(def.fillMinTier)}+ players. Please pick a specific role.`);
    }
    if (role && role !== 'fill') {
      const r = roleDef(game, role);
      if (q.filter((e) => e.role === role).length >= r.perTeam * 2) return fail(i, `${r.label} is full — pick another role${def.fill ? ` or ${def.fill.label}` : ''}.`);
    }
    if (q.length >= QUEUE_SIZE) return fail(i, 'The queue is full.');
    const switched = queueOf(gid, game).some((e) => e.userId === i.user.id);
    q.push({ userId: i.user.id, role, joinedAt: Date.now() });
    log(i.client, gid, `${switched ? '🔁' : '➕'} <@${i.user.id}> ${switched ? 'switched role in' : 'joined'} the ${gTag(game)} queue${roleTxt(game, role)} — **${q.length}/${QUEUE_SIZE}**`);
    data.queues[game] = q;
    // 📣 Hype horn (bought in the Studiepoeng market): one loud entrance, gone after a minute
    const me = data.players[i.user.id];
    if (!switched && me?.shop?.hype) {
      me.shop.hype = false;
      const hype = await i.channel?.send({ embeds: [new EmbedBuilder().setColor(0xf5c542)
        .setDescription(`## 📣 ${['MAKE SOME NOISE', 'HERE COMES TROUBLE', 'THE MAIN CHARACTER HAS ARRIVED', 'EVERYBODY CALM DOWN'][Math.floor(Math.random() * 4)]}\n<@${i.user.id}> just joined the ${GAMES[game].logo} queue!`)], allowedMentions: { parse: [] } }).catch(() => null);
      if (hype) deleteLater(gid, hype.channelId, hype.id, 60_000);
    }
    store.save();
    if (q.length >= QUEUE_SIZE) { // queue full → the ready check goes out first, the panel catches up in the background
      await i.deferUpdate().catch(() => {});
      return popQueue(i.client, gid, game);
    }
    await updatePanel(i, gid, game);
    return;
  }

  if (action === 'leave') {
    const game = a;
    const q = queueOf(gid, game);
    if (pendingOf(gid, i.user.id)) return fail(i, 'You\'re in a ready check — press **Decline** on it instead.');
    if (!q.some((e) => e.userId === i.user.id)) return fail(i, 'You\'re not in this queue.');
    data.queues[game] = q.filter((e) => e.userId !== i.user.id);
    store.save();
    log(i.client, gid, `➖ <@${i.user.id}> left the ${gTag(game)} queue — **${data.queues[game].length}/${QUEUE_SIZE}**`);
    return updatePanel(i, gid, game);
  }

  if (action === 'help' || action === 'regbtn') {
    const game = a;
    if (queueOf(gid, game).some((e) => e.userId === i.user.id) || liveMatchOf(gid, i.user.id) || pendingOf(gid, i.user.id)) {
      return fail(i, 'You can\'t change your registration while you\'re in a queue, ready check or match.');
    }
    return i.showModal(registrationModal(game, profileOf(gid, i.user.id, game)));
  }

  if (action === 'report') {
    const m = data.matches[a];
    if (!m) return fail(i, 'That match is too old to report from here — please open a ticket in the support channel instead.');
    return i.showModal(reportModal(m));
  }

  if (action === 'mystats') {
    const first = statsGames(gid, i.user.id)[0];
    return i.reply({ ...statsMessage(gid, i.user, first), flags: MessageFlags.Ephemeral });
  }

  if (action === 'stats') {
    const user = await i.client.users.fetch(a).catch(() => null);
    if (!user) return fail(i, 'Couldn\'t find that user.');
    return i.update(statsMessage(gid, user, b));
  }

  if (['manage', 'mtoggle', 'mopenping', 'mclear', 'mrefresh', 'mkick', 'mtest', 'mdraft', 'mtestclean', 'msplit', 'msplitdo', 'mduos'].includes(action)) {
    const game = a;
    if (!isStaff(i.member, gid)) return fail(i, 'Only **inhouse staff** can manage the queue.', '🔒 Staff only');
    if (action === 'manage') return i.reply({ ...(await managePanel(i, gid, game)), flags: MessageFlags.Ephemeral });
    // 👯 Duo requests waiting for staff (Master/Immortal players): approve or deny right here
    if (action === 'mduos') {
      const list = Object.entries(data.duoPending ?? {}).filter(([, x]) => x.game === game).sort((x, y) => (x[1].at ?? 0) - (y[1].at ?? 0));
      const thId = data.staffThreads?.[game];
      const link = thId ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${gid}/${thId}`).setLabel('Open the staff duo thread').setEmoji('🔒'))] : [];
      if (!list.length) return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.muted).setTitle(`👯 ${GAMES[game].name} Duo Requests`).setDescription('No duo requests are waiting right now. 🎉\n-# Requests only need staff when a Master/Immortal player wants to duo.')], components: link });
      const name = async (u) => (await i.guild.members.fetch(u).catch(() => null))?.displayName ?? 'Unknown';
      const shown = list.slice(0, link.length ? 4 : 5);
      const rows = await Promise.all(shown.map(async ([token, x]) => {
        const label = `${await name(x.a)} + ${await name(x.b)}`.slice(0, 60);
        return new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`ih:duook:${token}`).setLabel(`Approve ${label}`.slice(0, 80)).setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`ih:duodeny:${token}`).setLabel('Deny').setEmoji('✖️').setStyle(ButtonStyle.Danger));
      }));
      const lines = shown.map(([, x]) => `• <@${x.a}> · ${rankText(game, profileOf(gid, x.a, game))}\n  <@${x.b}> · ${rankText(game, profileOf(gid, x.b, game))} · <t:${Math.floor((x.at ?? Date.now()) / 1000)}:R>`);
      return i.reply({ flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
        embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`👯 ${GAMES[game].name} Duo Requests · ${list.length}`)
          .setDescription(`${lines.join('\n')}${list.length > shown.length ? `\n\n-# +${list.length - shown.length} more — handle these first, then open this again.` : ''}`)],
        components: [...rows, ...link] });
    }
    // ✂️ Staff split a duo
    if (action === 'msplit') {
      const list = duosOf(gid, game);
      if (!list.length) return fail(i, `There are no ${GAMES[game].name} duos right now.`);
      const names = async (u) => (await i.guild.members.fetch(u).catch(() => null))?.displayName ?? (isDummy(u) ? `Dummy ${Number(String(u).slice(-2))}` : 'Unknown');
      const options = await Promise.all(list.slice(0, 25).map(async (d) => ({ label: `${await names(d.a)} + ${await names(d.b)}`.slice(0, 100), value: `${d.a}|${d.b}`, emoji: '👯' })));
      return i.reply({ flags: MessageFlags.Ephemeral,
        embeds: [new EmbedBuilder().setColor(GAMES[game].color).setTitle(`✂️ Split a ${GAMES[game].name} Duo`).setDescription('Pick the duo to split. Both players are told, and they can still queue normally.')],
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:msplitdo:${game}`).setPlaceholder('Choose a duo').addOptions(options))] });
    }
    if (action === 'msplitdo') {
      const [ua, ub] = String(i.values?.[0] ?? '').split('|');
      const d = duosOf(gid, game).find((x) => x.a === ua && x.b === ub);
      if (!d) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('That duo already ended.')], components: [] });
      data.duos[game] = duosOf(gid, game).filter((x) => x !== d);
      store.save();
      log(i.client, gid, `✂️ <@${i.user.id}> split the duo <@${d.a}> + <@${d.b}> (${gTag(game)})`);
      refreshPanel(i.client, gid, game).catch(() => {});
      for (const u of [d.a, d.b]) {
        if (isDummy(u)) continue;
        const user = await i.client.users.fetch(u).catch(() => null);
        await user?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`✂️ Staff ended your ${GAMES[game].name} duo with <@${u === d.a ? d.b : d.a}>. You can still queue normally.`)] }).catch(() => {});
      }
      return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`✂️ Split <@${d.a}> + <@${d.b}>. They've been told.`)], components: [], allowedMentions: { parse: [] } });
    }
    if (action === 'mtest') return quickTest(i, gid, game);
    if (action === 'mdraft') { // 🎯 Practice the draft website: no match, no channels, nothing recorded
      await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const m = await require('./draft').sandbox(gid, i.user.id).catch((err) => { console.error('[inhouse] test draft', err); return null; });
      const url = m && require('./draftweb').urlFor(m.draft.key);
      if (!url) return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('The draft website isn\'t running right now, so there\'s nothing to open. Check the console, or switch the draft to the website in the Board Panel.')] }).catch(() => {});
      return i.editReply({
        embeds: [new EmbedBuilder().setColor(GAMES.lol.color).setTitle('🎯 Test Draft')
          .setDescription('A practice draft on the website, just for trying it out.\n\n• **Solo:** join one side and tap **Let a bot play** for the other.\n• **With someone:** send them the link — one of you takes Blue, the other Red.\n• **Both sides yourself:** open the link in two tabs.\n\n-# Nothing is recorded and no channels are made. The link works for 3 hours, and 🔄 Restart draft on the page starts over.')],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open Test Draft').setURL(url))],
      }).catch(() => {});
    }
    if (action === 'mtestclean') {
      await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const n = await cleanTests(i.client, gid, i.user.id);
      return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`🧹 Test bots removed${n ? ` and **${n}** test match${n > 1 ? 'es' : ''} cancelled` : ''}. Real players weren't touched.`)] }).catch(() => {});
    }
    await i.deferUpdate().catch(() => {}); // kicking from a ready check etc. can take a moment
    const cfg = gameCfg(gid, game);
    if (action === 'mtoggle') {
      cfg.open = !cfg.open;
      if (!cfg.open) { data.queues[game] = []; await clearOpenPing(i.client, gid, game); } // closing locks + empties the queue
    }
    if (action === 'mopenping') { cfg.open = true; await announceOpen(i.client, gid, game); }
    if (action === 'mclear') data.queues[game] = [];
    log(i.client, gid, `🛠️ <@${i.user.id}> ${{ mtoggle: cfg.open ? 'opened 🟢' : 'closed 🔒', mopenping: 'opened 🟢 (with ping)', mclear: 'cleared', mkick: `removed <@${i.values?.[0]}> from`, mrefresh: 'refreshed' }[action]} the ${gTag(game)} queue`);
    if (action === 'mkick') {
      const userId = i.values?.[0];
      const pend = pendingOf(gid, userId);
      if (pend) await failReadyCheck(i.client, gid, pend[0], [userId], 'was removed by staff');
      data.queues[game] = queueOf(gid, game).filter((e) => e.userId !== userId);
    }
    store.save();
    await i.editReply(await managePanel(i, gid, game)).catch(() => {});
    return refreshPanel(i.client, gid, game);
  }

  if (action === 'toggle' || action === 'clear') {
    const game = a;
    if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can do that.');
    if (action === 'toggle') {
      const cfg = gameCfg(gid, game);
      cfg.open = !cfg.open;
      if (!cfg.open) { data.queues[game] = []; await clearOpenPing(i.client, gid, game); }
    } else data.queues[game] = [];
    store.save();
    return updatePanel(i, gid, game);
  }

  if (action === 'forcestart') {
    const pid = a;
    const rc = data.ready[pid];
    if (!rc || rc.messageId !== i.message.id) return fail(i, 'This ready check is over.');
    if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can force-start. Everyone else: press **Ready**! 😄');
    const slow = rc.entries.map((e) => e.userId).filter((u) => !rc.ready.includes(u));
    rc.ready = rc.entries.map((e) => e.userId);
    clearPending(gid, pid); // before any waiting: a double click can never start two matches
    store.save();
    await i.update({ ...readyMessage(rc, pid), components: [] }).catch(() => {});
    log(i.client, gid, `⚡ <@${i.user.id}> force-started a ${gTag(rc.game)} match${slow.length ? ` (not ready yet: ${slow.map((u) => `<@${u}>`).join(', ')})` : ''}`);
    return createMatch(i.client, gid, rc.game, rc.entries, rc.messageId);
  }

  if (action === 'ready' || action === 'decline') {
    const pid = a;
    const rc = data.ready[pid];
    if (!rc || rc.messageId !== i.message.id) return fail(i, 'This ready check is over.');
    if (!rc.entries.some((e) => e.userId === i.user.id)) return fail(i, 'This ready check isn\'t for you.');
    if (action === 'decline') {
      await i.deferUpdate();
      return failReadyCheck(i.client, gid, pid, [i.user.id], 'declined');
    }
    if (!rc.ready.includes(i.user.id)) rc.ready.push(i.user.id);
    store.save();
    if (rc.ready.length < rc.entries.length) return i.update(readyMessage(rc, pid));
    clearPending(gid, pid); // before any waiting: the last two players clicking at once (or a double click) can never start two matches
    store.save();
    await i.update({ ...readyMessage(rc, pid), components: [] }).catch(() => {});
    return createMatch(i.client, gid, rc.game, rc.entries, rc.messageId);
  }

  if (action === 'confirm' || action === 'confirmno') {
    const c = confirmations.get(a);
    if (!c) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('⌛ This confirmation expired. Run the command again.')], components: [] });
    if (c.userId !== i.user.id) return fail(i, 'Only the person who ran the command can confirm it.');
    confirmations.delete(a);
    if (action === 'confirmno') return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('Cancelled — nothing was changed.')], components: [] });
    await i.deferUpdate();
    return c.run(i);
  }

  if (action === 'predict') {
    const m = data.matches[a];
    const team = Number(b);
    if (!m || m.status !== 'live') return fail(i, 'This match is over.');
    if (inMatch(m, i.user.id)) return fail(i, 'You\'re playing in this match — no betting on yourself! 😄');
    if (!predictionOpen(m)) return fail(i, `Betting closes ${settings.predictionMinutes ?? 8} minutes after a match starts. Catch the next one! 🔮`);
    const bal = balanceOf(gid, i.user.id);
    if (bal === null) return fail(i, `Register for any inhouse first — you get ${sp(START_SP())} Studiepoeng to bet with!`);
    store.save();
    if (bal + (m.bets?.[i.user.id]?.amount ?? 0) < MIN_BET()) return fail(i, `You're out of Studiepoeng (you have ${sp(bal)}). Win some back by claiming a 💰 bounty!`);
    return i.showModal(betModal(gid, m, team, i.user.id));
  }

  if (action === 'runback') {
    const m = data.matches[a];
    if (!m || m.status !== 'done' || m.runbackDone || !m.channels?.lobby) return fail(i, 'Runback isn\'t possible anymore for this match.');
    if (!inMatch(m, i.user.id)) return fail(i, 'Only the players from this match can vote for a runback.');
    m.runback ??= { votes: [] };
    if (!m.runback.votes.includes(i.user.id)) m.runback.votes.push(i.user.id);
    if (m.test) for (const p of m.teams.flat()) if (isDummy(p.userId) && !m.runback.votes.includes(p.userId)) m.runback.votes.push(p.userId);
    // Keep the channels around while people vote (2 minutes from the first vote)
    let embeds;
    if (!m.runback.extended) {
      m.runback.extended = true; m.deleteAt = Math.max(m.deleteAt ?? 0, Date.now() + 120_000); scheduleCleanup(i.client, gid, m);
      // Show the new closing time, so the old "closes X ago" doesn't confuse anyone
      const old = i.message?.embeds?.[0];
      if (old?.description) {
        const ts = `<t:${Math.floor(m.deleteAt / 1000)}:R>`;
        const desc = /<t:\d+:R>/.test(old.description) ? old.description.replace(/These channels close <t:\d+:R>\./, `⏳ Runback vote open — these channels close ${ts} unless all ${m.teams.flat().length} players agree.`) : old.description;
        embeds = [EmbedBuilder.from(old).setDescription(desc)];
      }
    }
    store.save();
    const everyone = m.teams.flat().map((p) => p.userId).every((u) => m.runback.votes.includes(u));
    if (!everyone) return i.update({ ...(embeds ? { embeds } : {}), components: [runbackRow(m)], keepEmbeds: true });
    m.runbackDone = true;
    await i.update({ components: [runbackRow(m)], keepEmbeds: true });
    return startRunback(i.client, gid, m);
  }

  if (action === 'duobtn') return i.reply(duoPicker(gid, i.user.id, a));
  if (action === 'duopick') {
    const partner = i.users?.first?.() ?? (i.values?.[0] ? await i.client.users.fetch(i.values[0]).catch(() => null) : null);
    return sendDuoInvite(i, a, partner);
  }
  if (action === 'duoleave') {
    const d = duoOfUser(gid, a, i.user.id);
    if (!d) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('You\'re not in a duo anymore.')], components: [] });
    data.duos[a] = duosOf(gid, a).filter((x) => x !== d);
    store.save();
    log(i.client, gid, `👯 <@${d.a}> + <@${d.b}> split up (${gTag(a)})`);
    for (const g of Object.keys(GAMES)) refreshPanel(i.client, gid, g).catch(() => {});
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`👋 Duo with <@${d.a === i.user.id ? d.b : d.a}> ended.`)], components: [], allowedMentions: { parse: [] } });
  }

  if (action === 'duook' || action === 'duodeny') {
    if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can approve duos.');
    const pend = data.duoPending?.[a];
    if (!pend) return i.update({ components: [] }).catch(() => fail(i, 'This request was already handled.'));
    delete data.duoPending[a];
    const def = GAMES[pend.game];
    const yes = action === 'duook' && !duoOfUser(gid, pend.game, pend.a) && !duoOfUser(gid, pend.game, pend.b);
    if (yes) {
      data.duos[pend.game] = duosOf(gid, pend.game);
      data.duos[pend.game].push({ a: pend.a, b: pend.b, mode: pend.mode, since: Date.now(), approvedBy: i.user.id });
    }
    store.save();
    await i.update({ embeds: [new EmbedBuilder().setColor(yes ? colors.success : colors.muted).setTitle(`👯 Duo ${yes ? 'Approved' : 'Denied'} — ${def.name}`)
      .setDescription(`<@${pend.a}> & <@${pend.b}> · ${yes ? '✅ approved' : '✖️ denied'} by <@${i.user.id}>`)], components: [], allowedMentions: { parse: [] } }).catch(() => {});
    log(i.client, gid, `👯 <@${i.user.id}> ${yes ? 'approved' : 'denied'} the ${gTag(pend.game)} duo <@${pend.a}> + <@${pend.b}>`);
    if (pend.inviteMessageId) {
      const ch = await i.client.channels.fetch(pend.inviteChannelId).catch(() => null);
      await ch?.messages.edit(pend.inviteMessageId, { embeds: [new EmbedBuilder().setColor(yes ? colors.success : colors.muted)
        .setTitle(yes ? `👯 Duo approved — ${def.name}` : `👯 Duo not approved — ${def.name}`)
        .setDescription(yes ? `<@${pend.a}> & <@${pend.b}> will be put on **the same team** in your next match together.` : `Staff didn't approve the duo for <@${pend.a}> & <@${pend.b}>. You can still queue normally.`)], components: [] }).catch(() => {});
      deleteLater(gid, pend.inviteChannelId, pend.inviteMessageId, 60_000);
    }
    for (const u of [pend.a, pend.b]) if (wantsDm(gid, u)) i.client.users.fetch(u).then((usr) => usr.send({ embeds: [new EmbedBuilder().setColor(yes ? colors.success : colors.muted).setDescription(yes ? `👯 Your ${def.name} duo with <@${u === pend.a ? pend.b : pend.a}> was **approved** by staff.` : `👯 Your ${def.name} duo request wasn't approved by staff. You can still queue normally.`)] })).catch(() => {});
    if (yes) for (const g of Object.keys(GAMES)) refreshPanel(i.client, gid, g).catch(() => {});
    return;
  }

  if (action === 'duoyes' || action === 'duono') {
    const inv = data.duoInvites?.[a];
    if (!inv) return fail(i, 'This duo invite expired.');
    if (i.user.id !== inv.b) return fail(i, `Only <@${inv.b}> can answer this invite.`);
    delete data.duoInvites[a];
    if (action === 'duono') {
      store.save();
      await i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`<@${inv.b}> declined the duo invite.`)], components: [] });
      if (i.message) deleteLater(gid, i.channelId, i.message.id, 30_000);
      return;
    }
    const def = GAMES[inv.game];
    for (const u of [inv.a, inv.b]) {
      if (!profileOf(gid, u, inv.game)) return fail(i, `<@${u}> isn't registered for ${def.name}.`);
      if (tooHighForDuo(gid, u, inv.game)) return fail(i, `<@${u}> is ${tierWord(inv.game, 'blocked')} — they can't duo.`);
      if (duoOfUser(gid, inv.game, u)) return fail(i, `<@${u}> is already in a ${def.name} duo.`);
    }
    // Master (Immortal) players: staff approve first
    if ([inv.a, inv.b].some((u) => duoLevel(gid, u, inv.game) === 'approve')) {
      const token = a;
      (data.duoPending ??= {})[token] = { ...inv, inviteChannelId: i.channelId, inviteMessageId: i.message?.id ?? null, at: Date.now() };
      store.save();
      const th = await staffThread(i.client, gid, inv.game);
      const rk = (u) => rankText(inv.game, profileOf(gid, u, inv.game));
      const req = { embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`👯 Duo Request — ${def.name}`)
        .setDescription(`<@${inv.a}> · ${rk(inv.a)}\n<@${inv.b}> · ${rk(inv.b)}\n\nOne of them is **${tierWord(inv.game, 'approve')}**, so this duo needs staff approval.`)],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`ih:duook:${token}`).setLabel('Approve').setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`ih:duodeny:${token}`).setLabel('Deny').setEmoji('✖️').setStyle(ButtonStyle.Danger))],
        ...(data.staffRoleId ? { content: `<@&${data.staffRoleId}> new duo request` } : {}),
        allowedMentions: { parse: [], roles: data.staffRoleId ? [data.staffRoleId] : [] } };
      const sent = th ? await th.send(req).catch(() => null) : null;
      if (!sent) log(i.client, gid, req.embeds[0].data.description ? `👯 Duo request needs approval (couldn't open the staff thread): <@${inv.a}> + <@${inv.b}> — use /duo or ask them to try again later` : '');
      return i.update({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`⏳ Duo waiting for staff — ${def.name}`)
        .setDescription(`<@${inv.a}> & <@${inv.b}> want to duo. Because one of you is **${tierWord(inv.game, 'approve')}**, inhouse staff need to approve it — you'll see the answer here.`)], components: [] });
    }
    data.duos[inv.game] = duosOf(gid, inv.game);
    data.duos[inv.game].push({ a: inv.a, b: inv.b, mode: inv.mode, since: Date.now() });
    store.save();
    log(i.client, gid, `👯 <@${inv.a}> + <@${inv.b}> are a ${gTag(inv.game)} duo`);
    for (const g of Object.keys(GAMES)) refreshPanel(i.client, gid, g).catch(() => {});
    await i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`👯 Duo locked in — ${def.name}`)
      .setDescription(`<@${inv.a}> & <@${inv.b}> will be put on **the same team** in your next match together.\nBoth of you still join the queue as normal. \`/duo leave\` to split up.`)], components: [] });
    if (i.channelId && i.message) deleteLater(gid, i.channelId, i.message.id, 60_000);
    return;
  }

  if (action === 'subreq' || action === 'subcancel') {
    const m = data.matches[a];
    if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
    if (!inMatch(m, i.user.id) && !isStaff(i.member, gid)) return fail(i, 'Only players in this match (or inhouse staff) can do that.');
    if (action === 'subcancel') {
      if (!m.subReq) return fail(i, 'There\'s no open sub request.');
      const who = m.subReq.outId;
      await closeSubRequest(i.client, gid, m);
      const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
      await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
      log(i.client, gid, `🆘 <@${i.user.id}> cancelled the sub request for <@${who}> in match **#${m.id}**`);
      return ok(i, `Sub request for <@${who}> cancelled.`, '🆘 Sub request');
    }
    if (m.subReq) return fail(i, `A sub is already requested for <@${m.subReq.outId}>. Press **Cancel sub request** first if that was a mistake.`);
    const opts = m.teams.flat().filter((p) => p.userId !== i.user.id).map((p) => {
      const prof = profileOf(gid, p.userId, m.game);
      const t = m.teams[0].includes(p) ? 1 : 2;
      return { label: `${prof ? accountName(m.game, prof) : 'Player'}${p.role ? ` · ${roleDef(m.game, p.role)?.label ?? p.role}` : ''}`.slice(0, 100), value: p.userId, emoji: t === 1 ? '🔵' : '🔴' };
    });
    return i.reply({
      embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🆘 Who isn\'t showing up?')
        .setDescription('Pick the missing player. A sub request is posted in the queue channel (pinging the inhouse role), and the first registered volunteer takes their spot.')],
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:subpick:${m.id}`).setPlaceholder('Missing player').addOptions(opts.slice(0, 25)))],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (action === 'subpick') {
    const m = data.matches[a];
    const outId = i.values?.[0];
    await i.deferUpdate().catch(() => {});
    i.update = (p) => i.editReply(p); // posting the request takes a moment
    if (!m || m.status !== 'live') return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('This match is already finished.')], components: [] });
    if (m.subReq) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`A sub is already requested for <@${m.subReq.outId}>.`)], components: [] });
    if (!inMatch(m, outId)) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('That player isn\'t in this match anymore.')], components: [] });
    const cfgS = gameCfg(gid, m.game);
    const ch = await i.client.channels.fetch(cfgS.queueChannelId).catch(() => null);
    if (!ch) return i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('I can\'t find the queue channel to post the request in.')], components: [] });
    m.subReq = { outId, by: i.user.id, channelId: ch.id, messageId: null };
    const ping = cfgS.pingRoleId && !m.test ? `<@&${cfgS.pingRoleId}>` : undefined;
    const msg = await ch.send({ content: ping, allowedMentions: { roles: ping ? [cfgS.pingRoleId] : [] }, ...subRequestMessage(gid, m) }).catch(() => null);
    if (!msg) { m.subReq = null; return i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription(`I can't post in ${ch}.`)], components: [] }); }
    m.subReq.messageId = msg.id;
    store.save();
    const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
    await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
    await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription(`🆘 <@${i.user.id}> asked for a sub for <@${outId}>. The request is up in ${ch}.\n-# Turned up after all? Press **Cancel sub request**.`)], allowedMentions: { parse: [] } }).catch(() => {});
    if (wantsDm(gid, outId)) {
      i.client.users.fetch(outId).then((u) => u.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`🆘 Your team is looking for you — Match #${m.id}`)
        .setDescription(`A sub was requested because you didn't show up. If you're there, hop into the voice channel and tell your team so they can cancel it in <#${m.channels.lobby}>.`)] })).catch(() => {});
    }
    log(i.client, gid, `🆘 <@${i.user.id}> requested a sub for <@${outId}> in ${gTag(m.game)} match **#${m.id}**`);
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`Sub request posted in ${ch}. You'll see it in the lobby when someone takes the spot.`)], components: [] });
  }

  if (action === 'subvol') {
    const m = data.matches[a];
    if (m?.status === 'live' && inMatch(m, i.user.id)) return ok(i, `You're in this match — head to <#${m.channels.lobby}> and the team voice. 😄`, '🙋 You\'re in');
    if (!m || m.status !== 'live' || !m.subReq) {
      await i.message?.delete?.().catch(() => {});
      return fail(i, 'This sub request is already closed.');
    }
    if (inMatch(m, i.user.id)) return ok(i, `You're already in this match — head to <#${m.channels.lobby}>. 😄`, '🙋 You\'re in');
    if (m.subReq.taking) return fail(i, `<@${m.subReq.taking}> just took this spot. Thanks anyway! 💜`, '🙋 Spot taken');
    m.subReq.taking = i.user.id; // lock straight away so two quick clicks can't both sub in
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const outId = m.subReq.outId;
    const res = await doSub(i.client, gid, m, outId, i.user.id, 'volunteered', { quiet: true });
    if (res.error) { if (m.subReq) m.subReq.taking = null; return fail(i, res.error); }
    await ok(i, `You're in for ${teamLabel(m, res.t + 1)}${res.role}! Head to <#${m.channels.lobby}> and the team voice. Thanks for helping out! 💜`, '🙋 You\'re subbing in').catch(() => {});
    await closeSubRequest(i.client, gid, m).catch(() => {});
    await res.announce();
    const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
    await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
    const mem = await i.guild.members.fetch(i.user.id).catch(() => null);
    if (mem?.voice?.channelId && m.channels.voice?.[res.t]) await mem.voice.setChannel(m.channels.voice[res.t]).catch(() => {});
    log(i.client, gid, `🙋 <@${i.user.id}> subbed in for <@${outId}> in match **#${m.id}** (${sideName(res.t + 1)}${res.role})`);
    return;
  }

  if (action === 'mvp') return castMvpVote(i, gid, data.matches[a], i.values?.[0], false);

  if (action === 'spectate') {
    const m = data.matches[a];
    const t = Number(b);
    if (!m || m.status !== 'live' || !m.channels.voice?.[t]) return fail(i, 'This match is over.');
    if (data.allowSpectators === false) return fail(i, 'Spectating is turned off right now.');
    if (inMatch(m, i.user.id)) return fail(i, 'You\'re playing in this match — join your own team\'s voice. 😄');
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const vc = await i.client.channels.fetch(m.channels.voice[t]).catch(() => null);
    if (!vc) return fail(i, 'Couldn\'t find that voice channel.');
    await vc.permissionOverwrites.edit(i.user.id, { ViewChannel: true, Connect: true, Speak: false, Stream: false, SendMessages: false }, { type: OverwriteType.Member, reason: 'Inhouse spectator' }).catch(() => {});
    // Only one side at a time
    const other = await i.client.channels.fetch(m.channels.voice[1 - t]).catch(() => null);
    if (other?.permissionOverwrites?.cache.get(i.user.id)) {
      const mem0 = await i.guild.members.fetch(i.user.id).catch(() => null);
      if (mem0?.voice?.channelId === other.id) await mem0.voice.setChannel(vc.id).catch(() => {});
      await other.permissionOverwrites.delete(i.user.id).catch(() => {});
    }
    (m.spectators ??= {})[i.user.id] = t;
    store.save();
    // Already in a voice channel? Move them straight in.
    const mem = await i.guild.members.fetch(i.user.id).catch(() => null);
    const moved = mem?.voice?.channelId ? await mem.voice.setChannel(vc.id).then(() => true).catch(() => false) : false;
    log(i.client, gid, `👀 <@${i.user.id}> is spectating ${teamLabel(m, t + 1)} in match **#${m.id}**`);
    return ok(i, moved
      ? `You're now spectating ${teamLabel(m, t + 1)} in ${vc} — you're muted. Enjoy! 🍿`
      : `You can now join ${vc} (click it). You'll be **muted** while spectating. 🍿`, `👀 Spectating Match #${m.id}`);
  }


  if (action === 'veto' || action === 'vetoban') {
    const m = data.matches[a];
    if (!m || m.status !== 'live' || !m.veto || m.map) return fail(i, 'The map is already decided.');
    const captain = m.captains[m.veto.turn % 2];
    if (i.user.id !== captain && !isStaff(i.member, gid)) return fail(i, `It's <@${captain}>'s turn to ban.`);
    const pick = action === 'vetoban' ? m.veto.pool[Number(b)] : i.values?.[0];
    if (!m.veto.pool.includes(pick) || m.veto.banned.includes(pick)) return fail(i, 'That map is already banned.');
    m.veto.banned.push(pick);
    m.veto.turn++;
    const left = m.veto.pool.filter((x) => !m.veto.banned.includes(x));
    if (left.length === 1) {
      m.map = left[0];
      const cfgV = gameCfg(gid, m.game);
      cfgV.recentMaps = [...(cfgV.recentMaps ?? []), m.map].slice(-(settings.avoidRecentMaps ?? 3));
      log(i.client, gid, `🗺️ ${gTag(m.game)} match **#${m.id}**: veto done — **${MAPS.mapLabel(m.map)}**`);
    }
    store.save();
    await i.update(vetoMessage(m));
    if (!m.map) autoVeto(i.client, gid, m);
    if (m.map) {
      const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
      await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
      refreshOngoing(i.client, gid).catch(() => {});
    }
    return;
  }

  if (action === 'cancel') {
    const m = data.matches[a];
    if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
    if (!isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can cancel a match.');
    await i.deferUpdate();
    return cancelMatch(i.client, gid, m, i.user.id);
  }
  // 'win' = buttons on lobbies made before the vote system
  if (action === 'startvote' || action === 'win') return startVote(i, data.matches[a]);
  if (action === 'staffset' || action === 'votenow') {
    const m = data.matches[a];
    if (!isStaff(i.member, gid)) return fail(i, 'Staff Settings are for inhouse staff. Need a sub? Press 🆘 **Request a sub**.');
    if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
    if (action === 'staffset') return i.reply(staffSettings(m));
    if (m.vote?.messageId) return fail(i, 'The winner vote is already open.');
    await i.deferUpdate().catch(() => {});
    const msg = await postVotePanel(i.client, gid, m, i.user.id);
    if (msg) log(i.client, gid, `🗳️ <@${i.user.id}> opened the winner vote early for ${gTag(m.game)} match **#${m.id}**`);
    return i.editReply(staffSettings(m)).catch(() => {});
  }
  if (action === 'vote') return castVote(i, data.matches[a], Number(b));
  if (action === 'ids') {
    const m = data.matches[a];
    if (!m) return fail(i, 'That match no longer exists.');
    return i.reply(idsMessage(gid, m));
  }
}

// ── Ready check (one per lobby — several can run at once) ───
function readyMessage(rc, pid) {
  const def = GAMES[rc.game];
  const lines = rc.entries.map((e) => `${rc.ready.includes(e.userId) ? '✅' : '⏳'} <@${e.userId}>`);
  return {
    embeds: [new EmbedBuilder().setColor(def.color)
      .setTitle(`${def.logo} ${def.name} — lobby found!`)
      .setDescription(`Press **Ready** <t:${Math.floor(rc.expiresAt / 1000)}:R> or you'll be removed.\n\n${lines.join('\n')}\n\n**${rc.ready.length} / ${rc.entries.length} ready**`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:ready:${pid}`).setLabel('Ready').setEmoji('✅').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`ih:decline:${pid}`).setLabel('Decline').setEmoji('✖️').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ih:forcestart:${pid}`).setLabel('Force start (staff)').setEmoji('⚡').setStyle(ButtonStyle.Secondary),
    )],
  };
}

/** The queue is full: send these 10 to a ready check and open a fresh queue right away. */
async function popQueue(client, gid, game) {
  const data = ih(gid);
  const q = queueOf(gid, game);
  if (q.length < QUEUE_SIZE) return;
  const entries = q.slice(0, QUEUE_SIZE);
  data.queues[game] = q.slice(QUEUE_SIZE);
  clearAlmostFull(client, gid, game, true).catch(() => {}); // tidy-up, nobody waits for it
  await startReadyCheck(client, gid, game, entries);
}

async function startReadyCheck(client, gid, game, entries) {
  const data = ih(gid);
  const cfg = gameCfg(gid, game);
  const pid = `${game}${Date.now().toString(36)}`;
  const t0 = Date.now();
  const rc = { game, entries, ready: entries.filter((e) => isDummy(e.userId)).map((e) => e.userId), expiresAt: Date.now() + settings.readySeconds * 1000, messageId: null };
  data.ready[pid] = rc;
  store.save();
  refreshPanel(client, gid, game).catch(() => {}); // the panel updates in the background — the ready check goes out right away
  const ch = client.channels.cache?.get?.(cfg.queueChannelId) ?? await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  const ids = entries.map((e) => e.userId);
  const msg = await ch?.send({ content: ids.map((u) => `<@${u}>`).join(' '), allowedMentions: { users: ids }, ...readyMessage(rc, pid) }).catch(() => null);
  if (!msg) { // couldn't post → put everyone back
    clearPending(gid, pid);
    data.queues[game] = [...entries, ...queueOf(gid, game)];
    store.save();
    return refreshPanel(client, gid, game);
  }
  rc.messageId = msg.id;
  store.save();
  console.log(`[inhouse] ${game} ready check posted in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (rc.ready.length >= rc.entries.length) { // only dummies → start right away
    clearPending(gid, pid);
    store.save();
    return createMatch(client, gid, game, entries, msg.id);
  }
  log(client, gid, `🔔 ${gTag(game)} queue popped — ready check for ${ids.map((u) => `<@${u}>`).join(' ')}`);
  dmPopped(client, game, ids, msg, rc.expiresAt, gid).catch(() => {}); // not awaited — don't slow down the ready check
  readyTimers.set(pid, setTimeout(() => expireReady(client, gid, pid).catch((err) => console.error('[inhouse] ready check', err)), settings.readySeconds * 1000 + 500));
}

async function dmPopped(client, game, ids, readyMsg, expiresAt, gid) {
  const def = GAMES[game];
  await Promise.all(ids.filter((u) => wantsDm(gid, u)).map(async (u) => {
    const user = await client.users.fetch(u).catch(() => null);
    await user?.send({
      embeds: [new EmbedBuilder().setColor(def.color)
        .setTitle(`${def.logo} Your ${def.name} inhouse is ready!`)
        .setDescription(`The queue just filled up. Press **✅ Ready** in <#${readyMsg.channelId}> <t:${Math.floor(expiresAt / 1000)}:R> — otherwise you'll be removed from the queue.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to the ready check').setEmoji('✅').setURL(readyMsg.url),
      )],
    }).catch(() => {}); // DMs closed — they still get pinged in the channel
  }));
}

function clearPending(gid, pid) {
  clearTimeout(readyTimers.get(pid));
  readyTimers.delete(pid);
  delete ih(gid).ready[pid];
}

async function expireReady(client, gid, pid) {
  const rc = ih(gid).ready[pid];
  if (!rc || Date.now() < rc.expiresAt) return;
  const missing = rc.entries.map((e) => e.userId).filter((u) => !rc.ready.includes(u));
  if (!missing.length) return;
  const now = Date.now();
  for (const u of missing) {
    const p = (ih(gid).players[u] ??= {});
    p.noShows = (p.noShows ?? 0) + 1;
    // Repeated no-shows in one evening → short queue cooldown
    p.missed = [...(p.missed ?? []).filter((t) => now - t < (settings.noShowWindowMinutes ?? 180) * 60_000), now];
    if (p.missed.length >= (settings.noShowLimit ?? 2)) {
      p.cooldownUntil = now + (settings.noShowCooldownMinutes ?? 10) * 60_000;
      p.missed = [];
      log(client, gid, `⏳ <@${u}> missed ${settings.noShowLimit ?? 2} ready checks — queue cooldown until <t:${Math.floor(p.cooldownUntil / 1000)}:t>`);
      if (wantsDm(gid, u)) client.users.fetch(u).then((usr) => usr.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('⏳ Short queue cooldown')
        .setDescription(`You missed **${settings.noShowLimit ?? 2} ready checks** in a row, so you can queue again <t:${Math.floor(p.cooldownUntil / 1000)}:R>.\nIf you need to leave, press **Decline** or **Leave Queue** instead — that never gives a cooldown. 💜`)] })).catch(() => {});
    }
  }
  await failReadyCheck(client, gid, pid, missing, 'did not ready up');
}

function fits(game, q, entry) {
  if (q.length >= QUEUE_SIZE) return false;
  if (!entry.role || entry.role === 'fill') return true;
  const r = roleDef(game, entry.role);
  return q.filter((e) => e.role === entry.role).length < r.perTeam * 2;
}

async function failReadyCheck(client, gid, pid, removeIds, why) {
  const data = ih(gid);
  const rc = data.ready[pid];
  if (!rc) return;
  const game = rc.game;
  clearPending(gid, pid);

  // Everyone who was ready goes back to the FRONT of the queue (if their role still has room).
  const q = queueOf(gid, game).slice();
  const back = rc.entries.filter((e) => !removeIds.includes(e.userId));
  const bumped = [];
  const front = [];
  for (const e of back) {
    if (fits(game, [...front, ...q], e)) front.push(e);
    else bumped.push(e.userId);
  }
  data.queues[game] = [...front, ...q];
  store.save();
  log(client, gid, `❌ ${gTag(game)} ready check failed — ${removeIds.map((u) => `<@${u}>`).join(', ')} ${why}. ${front.length} player(s) put back at the front${bumped.length ? `, ${bumped.length} bumped (role full)` : ''}.`);

  const cfg = gameCfg(gid, game);
  const ch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  await ch?.messages.edit(rc.messageId, {
    embeds: [new EmbedBuilder().setColor(colors.muted).setTitle('❌ Ready check failed')
      .setDescription(
        `${removeIds.map((u) => `<@${u}>`).join(', ')} ${why} and ${removeIds.length > 1 ? 'were' : 'was'} removed.\n` +
        'Everyone who was ready is back at the **front** of the queue. 🔁' +
        (bumped.length ? `\n${bumped.map((u) => `<@${u}>`).join(', ')}: your role filled up in the meantime — please join again.` : ''))],
    components: [],
  }).catch(() => {});
  deleteLater(gid, ch?.id, rc.messageId, 45_000); // "Ready check failed" disappears after 45 s
  if (queueOf(gid, game).length >= QUEUE_SIZE) await popQueue(client, gid, game);
  await refreshPanel(client, gid, game);
}

// ── Schedule (auto open / close) ────────────────────────────
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function sessionStarts(sch, now = Date.now()) {
  if (!sch) return [];
  const base = DateTime.fromMillis(now, { zone: TZ });
  const [h, mi] = sch.time.split(':').map(Number);
  const anchor = sch.anchor ? DateTime.fromISO(sch.anchor, { zone: TZ }).startOf('day') : null;
  const out = [];
  for (const k of [-1, 0, 1, 2]) {
    const d = base.plus({ weeks: k }).set({ weekday: sch.day, hour: h, minute: mi, second: 0, millisecond: 0 });
    if (sch.every > 1 && anchor) {
      const weeks = Math.round(d.startOf('day').diff(anchor, 'weeks').weeks);
      if (((weeks % sch.every) + sch.every) % sch.every !== 0) continue;
    }
    out.push(d.toMillis());
  }
  return out;
}

function nextSessionMs(sch) {
  if (!sch) return null;
  return sessionStarts(sch).find((t) => t > Date.now()) ?? null;
}
function nextSessionText(sch) {
  if (!sch) return null;
  const next = sessionStarts(sch).find((t) => t > Date.now() - (sch.closeAfter ?? 4) * 3_600_000);
  if (!next) return null;
  return `Next session: <t:${Math.floor(next / 1000)}:F> (<t:${Math.floor(next / 1000)}:R>)`;
}

async function announceOpen(client, gid, game, startMs) {
  const cfg = gameCfg(gid, game);
  const def = GAMES[game];
  await clearOpenPing(client, gid, game); // never two at once
  const chId = cfg.announceChannelId ?? cfg.queueChannelId;
  const ch = await client.channels.fetch(chId).catch(() => null);
  if (!ch) return;
  const elsewhere = chId !== cfg.queueChannelId;
  const msg = await ch.send({
    content: cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : undefined,
    allowedMentions: { roles: cfg.pingRoleId ? [cfg.pingRoleId] : [] },
    embeds: [new EmbedBuilder().setColor(def.color).setTitle(`🟢 ${def.name} inhouse queue is open!`)
      .setDescription(`${startMs ? `Games start <t:${Math.floor(startMs / 1000)}:t>. ` : ''}Pick your role on the queue panel ${elsewhere ? `in <#${cfg.queueChannelId}>` : 'above'}. Have fun! 🎮`)],
  }).catch(() => null);
  if (msg) { cfg.openPing = { channelId: ch.id, messageId: msg.id }; store.save(); }
}

/** Removes the "queue is open" ping (called whenever the queue closes). */
async function clearOpenPing(client, gid, game) {
  const cfg = gameCfg(gid, game);
  if (!cfg.openPing) return;
  const { channelId, messageId } = cfg.openPing;
  cfg.openPing = null;
  store.save();
  const ch = await client.channels.fetch(channelId).catch(() => null);
  await ch?.messages.delete(messageId).catch(() => {});
}

async function runSchedules(client, gid) {
  const now = Date.now();
  let changed = false;
  for (const game of Object.keys(GAMES)) {
    const cfg = gameCfg(gid, game);
    const sch = cfg.schedule;
    if (!sch || !cfg.queueChannelId) continue;
    for (const start of sessionStarts(sch, now)) {
      const key = String(start);
      const openAt = start - (sch.openBefore ?? 5) * 60_000;
      const closeAt = start + (sch.closeAfter ?? 4) * 3_600_000;
      if (now >= openAt && now < closeAt && cfg.autoOpened !== key) {
        cfg.autoOpened = key;
        changed = true;
        if (!cfg.open) {
          cfg.open = true;
          cfg.autoOpened = true;
          log(client, gid, `📅 ${gTag(game)} queue opened automatically (schedule)`);
          await refreshPanel(client, gid, game);
          await announceOpen(client, gid, game, start);
        }
      }
      if (now >= closeAt && now < closeAt + 3_600_000 && cfg.autoClosed !== key) {
        cfg.autoClosed = key;
        changed = true;
        if (cfg.open) {
          cfg.open = false;
          ih(gid).queues[game] = [];
          await clearOpenPing(client, gid, game);
          log(client, gid, `📅 ${gTag(game)} queue closed automatically (schedule)`);
          await refreshPanel(client, gid, game);
        }
      }
    }
  }
  if (changed) store.save();
}

// ── Matches ─────────────────────────────────────────────────
function teamLines(gid, game, team) {
  return team.map((p) => {
    const prof = profileOf(gid, p.userId, game);
    const url = profileUrl(game, prof);
    const acc = prof ? accountName(game, prof) : '?';
    const role = p.role ? `${roleLabel(game, p.role)}${p.filled ? ' *(fill)*' : ''} — ` : '';
    return `${role}<@${p.userId}>\n└ ${url ? `[${acc}](${url})` : acc} • ${rankText(game, prof, p.role ?? undefined)}`;
  }).join('\n');
}

/** op.gg multi-search for a whole team (League only). */
function multiOpgg(gid, game, team) {
  if (game !== 'lol') return null;
  const ids = team.map((p) => profileOf(gid, p.userId, game)?.riotId).filter(Boolean);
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
  const prof = profileOf(gid, p.userId, game);
  const url = profileUrl(game, prof);
  const acc = prof ? accountName(game, prof) : '?';
  const role = p.role ? `${roleDef(game, p.role)?.emoji ?? ''} ` : '';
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
      ? `Game over? Vote for the winner in the 🗳️ panel below (or /win) — ${votesNeeded(m)} votes decide it · Someone missing? 🆘 Request a sub`
      : `🗳️ The winner vote appears here ${settings.voteDelayMinutes ?? 10} minutes into the match · Someone missing? 🆘 Request a sub` });
  }
  if (m.status === 'done') last.setFooter({ text: `🏆 ${sideName(m.winner)} won` });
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
  if (m.status === 'done') head.push(`🏆 **${sideName(m.winner)} won**`);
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
    ? `-# 🗳️ Winner vote is open below — ${votesNeeded(m)} votes decide it · missing someone? 🆘 Request a sub`
    : `-# 🗳️ Winner vote opens ${settings.voteDelayMinutes ?? 10} min into the match · missing someone? 🆘 Request a sub`));
  return { components: [c, ...resultButtons(m, gid)], flags: MessageFlags.IsComponentsV2 };
}

/** 📋 Riot IDs / BattleTags for the lobby host — only the person who pressed sees it. */
function idsMessage(gid, m) {
  const word = m.game === 'ow' ? 'BattleTags' : 'Riot IDs';
  const c = new ContainerBuilder().setAccentColor(GAMES[m.game].color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 📋 ${word} · Match #${m.id}\n-# Copy these to invite everyone to the in-game lobby.`));
  for (const t of [0, 1]) {
    const lines = m.teams[t].map((p) => { const prof = profileOf(gid, p.userId, m.game); return prof ? accountName(m.game, prof) ?? '?' : '?'; });
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${t ? '🔴 Red' : '🔵 Blue'}**\n\`\`\`\n${lines.join('\n')}\n\`\`\``));
  }
  return { components: [c], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

// ── 🆘 Request a sub ────────────────────────────────────────
/** Swap a player out for someone new. Returns { error } or { t, role }. Shared by /inhouse sub and the sub button. */
async function doSub(client, gid, m, outId, inId, note, opts = {}) {
  const data = ih(gid);
  const mdef = GAMES[m.game];
  const t = m.teams.findIndex((team) => team.some((p) => p.userId === outId));
  if (t < 0) return { error: `<@${outId}> isn't in match #${m.id}.` };
  if (inMatch(m, inId)) return { error: `<@${inId}> is already in this match.` };
  const prof = profileOf(gid, inId, m.game);
  if (!prof) return { error: `<@${inId}> isn't registered for ${mdef.name}.` };
  if (data.players[inId]?.banned) return { error: `<@${inId}> is banned from inhouses.` };
  if (liveMatchOf(gid, inId)) return { error: `<@${inId}> is already playing another match.` };
  const pend = pendingOf(gid, inId);
  if (pend) await failReadyCheck(client, gid, pend[0], [inId], 'was subbed into a match');
  for (const g of Object.keys(GAMES)) data.queues[g] = queueOf(gid, g).filter((e) => e.userId !== inId);
  const slot = m.teams[t].find((p) => p.userId === outId);
  Object.assign(slot, { userId: inId, rating: rating(m.game, prof, slot.role ?? undefined), filled: false, sub: true });
  recalcMatch(m);
  const role = slot.role ? ` as ${roleLabel(m.game, slot.role)}` : '';
  store.save();
  // The sub itself is done now. Posting the updates can't turn it into an error for the player.
  const announce = async () => {
    try {
      await announceMatchChange(client, gid, m, `🔄 **Sub:** <@${outId}> ➜ <@${inId}> (${sideName(t + 1)}${role})${note ? ` — ${note}` : ''}`, [inId], [outId]);
      for (const g of Object.keys(GAMES)) await refreshPanel(client, gid, g);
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
      ? `A player isn't showing up. Can you jump in?\n\n**Team:** ${teamLabel(m, t + 1)}${slot?.role ? `\n**Role:** ${roleLabel(m.game, slot.role)}` : ''}\n**Team's average rating:** ${avg}\n\nPress **🙋 I can sub** — the first registered player gets the spot and is added to the match straight away.`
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

// ── 🏅 MVP vote (on the match-history post, open for 30 minutes) ──
const MVP_MINUTES = 30;
function mvpRow(gid, m) {
  if (!m.mvp || m.mvp.decided) return null;
  const opts = m.teams.flat().filter((p) => !hasLeft(gid, p.userId)).map((p) => {
    const prof = profileOf(gid, p.userId, m.game);
    const team = m.teams[0].includes(p) ? '🔵' : '🔴';
    return { label: `${prof ? accountName(m.game, prof) : 'Player'}${p.role ? ` · ${roleDef(m.game, p.role)?.label ?? p.role}` : ''}`.slice(0, 100), value: p.userId, emoji: team };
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
  const opts = m.teams.flat().filter((p) => p.userId !== uid && !hasLeft(gid, p.userId)).map((p) => {
    const prof = profileOf(gid, p.userId, m.game);
    const name = isDummy(p.userId) ? `Dummy ${Number(p.userId.slice(-2))}` : prof ? accountName(m.game, prof) : 'Player';
    return { label: `${name}${p.role ? ` · ${roleDef(m.game, p.role)?.label ?? p.role}` : ''}`.slice(0, 100), value: p.userId, emoji: m.teams[0].includes(p) ? '🔵' : '🔴', default: voted === p.userId };
  });
  return { embeds: [e], keepEmbeds: true, allowedMentions: { parse: [] },
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:dmmvp:${gid}:${m.id}`).setPlaceholder('🏅 Vote for the MVP').addOptions(opts.slice(0, 25)))] };
}

async function sendMvpDms(client, gid, m) {
  if (!m.mvp || m.test) return;
  m.mvp.dms ??= {};
  for (const p of m.teams.flat()) {
    if (!wantsDm(gid, p.userId)) continue;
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
  if (m.test) for (const p of m.teams.flat()) if (isDummy(p.userId) && p.userId !== target) m.mvp.votes[p.userId] = target;
  store.save();
  const realPlayers = m.teams.flat().filter((p) => !isDummy(p.userId)).length;
  const realVotes = Object.keys(m.mvp.votes).filter((u) => !isDummy(u)).length;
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
    const stats = statsOf(gid, m.game);
    for (const u of winners) {
      if (isDummy(u)) continue;
      if (stats[u]) stats[u].mvps = (stats[u].mvps ?? 0) + 1;
      addSP(gid, u, settings.mvpSP ?? 10, 'MVP', `match:${m.id}`); // ⭐ +10 for MVP
    }
  }
  store.save();
  // Update the vote DMs with the result
  for (const [u, dm] of Object.entries(m.mvp.dms ?? {})) {
    const ch = await client.channels.fetch(dm.channelId).catch(() => null);
    await ch?.messages.edit(dm.messageId, mvpDmMessage(gid, m, u)).catch(() => {});
  }
  if (winners.length) log(client, gid, `🏅 ${gTag(m.game)} match **#${m.id}** MVP: ${winners.map((u) => `<@${u}>`).join(' & ')} (${top} votes)`);
  await refreshHistory(client, gid, m);
  if (!m.test && winners.length) refreshLeaderboard(client, gid, m.game).catch(() => {});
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
        { name: '🫂 Your team', value: teamBlock(gid, m.game, m.teams[t], 'Your team on multi-op.gg') },
        { name: '⚔️ Opponents', value: teamBlock(gid, m.game, m.teams[t ? 0 : 1], 'Opponents on multi-op.gg') },
      )],
  };
}

// ── Fixing a live match: sub, swap, rebalance ───────────────
/** After a sub/swap/rebalance: a captain who's still on that team stays captain, otherwise the best candidate
 *  (real people first, "never" skipped, "want" first, then who captained least recently — see captains.js). */
function pickCaptains(teams, current = [], gid = null, game = null) {
  if (gid && game) return require('./captains').keepOrPick(gid, game, teams, current);
  return teams.map((t, k) => {
    const real = t.filter((p) => !isDummy(p.userId));
    const options = real.length ? real : t;
    return options.some((p) => p.userId === current[k]) ? current[k] : options[Math.floor(Math.random() * options.length)].userId;
  });
}
/** Test matches with dummies: if all real players landed on one team, move one real player across
 *  (swapped with a dummy, same role if possible) so both teams get a real captain. */
function splitRealPlayers(teams) {
  const real = teams.map((t) => t.filter((p) => !isDummy(p.userId)));
  const full = real.findIndex((r) => r.length >= 2);
  const empty = real.findIndex((r) => r.length === 0);
  if (full < 0 || empty < 0) return false;
  const mover = real[full][real[full].length - 1];
  const dummies = teams[empty].filter((p) => isDummy(p.userId));
  const swap = dummies.find((p) => p.role === mover.role) ?? dummies[0];
  if (!swap) return false;
  teams[full][teams[full].indexOf(mover)] = swap;
  teams[empty][teams[empty].indexOf(swap)] = mover;
  return true;
}
function recalcMatch(m) {
  m.totals = m.teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0));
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
        if (isDummy(p.userId)) continue;
        const mem = await guild.members.fetch(p.userId).catch(() => null);
        if (!mem) continue;
        if (!mem.roles.cache.has(m.roleIds[t])) await mem.roles.add(m.roleIds[t]).catch(() => {});
        if (mem.roles.cache.has(m.roleIds[1 - t])) await mem.roles.remove(m.roleIds[1 - t]).catch(() => {});
      }
    }
    for (const u of removed.filter((x) => !isDummy(x))) {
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
  const everyone = m.teams.flat().map((p) => p.userId).filter((u) => !isDummy(u));
  removed = removed.filter((u) => !isDummy(u));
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
  const waiting = gameCfg(gid, m.game).waitingVoiceId;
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
  log(client, gid, `🛠️ ${gTag(m.game)} match **#${m.id}**: ${note}`);
  store.save();
  await refreshVote(client, m);
  refreshOngoing(client, gid).catch(() => {});
  await syncMatchAccess(client, gid, m, removed);
  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
  await lobby?.send({
    content: pingIds.map((u) => `<@${u}>`).join(' ') || undefined,
    allowedMentions: { users: pingIds },
    embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🔄 Teams updated').setDescription(`${note}\n\nThe team list above has been updated. Any votes so far were reset.`)],
  }).catch(() => {});
  for (const [t, cid] of (m.channels.text ?? []).entries()) { // only matches made before the shared-lobby update
    const ch = await client.channels.fetch(cid).catch(() => null);
    await ch?.send(teamMessage(gid, m, t, true)).catch(() => {});
  }
  await fixVoice(client, gid, m, removed);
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
  if (!inMatch(m, i.user.id) && !isStaff(i.member, gid)) return fail(i, 'Only players in this match (or inhouse staff) can start the vote.');
  if (!voteOpen(m) && !isStaff(i.member, gid)) return fail(i, `Voting for the winner opens <t:${Math.floor(voteOpensAt(m) / 1000)}:R> — go win that game first! 🎮`);
  if (!i.deferred && !i.replied) await i.deferReply({ flags: MessageFlags.Ephemeral });
  const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
  if (!lobby) return fail(i, 'I can\'t find this match\'s lobby channel. Staff can use `/inhouse result`.');
  if (m.vote?.messageId) {
    const old = await lobby.messages.fetch(m.vote.messageId).catch(() => null);
    if (old) return ok(i, `A vote is already running: ${old.url}`, '🗳️ Vote in progress');
  }
  if (m.vote) delete m.vote.messageId;
  const msg = await postVotePanel(i.client, gid, m, i.user.id);
  if (!msg) return fail(i, `I can't post in ${lobby}.`);
  log(i.client, gid, `🗳️ <@${i.user.id}> started the winner vote for ${gTag(m.game)} match **#${m.id}**`);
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
  if (before !== team) log(i.client, i.guildId, `🗳️ <@${i.user.id}> (${sideName(myTeam)}) voted **${teamLabel(m, team)}** in match **#${m.id}**${before ? ' (changed vote)' : ''} — ${count}/${votesNeeded(m)}`);
  if (count >= votesNeeded(m)) {
    await i.deferUpdate();
    return finalizeMatch(i.client, i.guildId, m, team, null);
  }
  if (m.test && before !== team) dummyVotes(i.client, i.guildId, m, team);
  return i.update(voteMessage(m));
}

// ── "Ongoing matches" channel in each match category ────────
function ongoingMessage(gid, categoryId) {
  const data = ih(gid);
  const games = Object.values(GAMES).filter((d) => gameCfg(gid, d.key).categoryId === categoryId);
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
      `${m.map ? `🗺️ ${MAPS.mapLabel(m.map)} · ` : ''}📋 <#${m.channels.lobby}>\n${teamLabel(m, 1)}: ${team(0)}\n${teamLabel(m, 2)}: ${team(1)}\n` +
      (() => {
        const pot = betPot(m); const nb = Object.keys(m.bets ?? {}).length;
        return `-# 🔮 ${nb} bet${nb === 1 ? '' : 's'}${nb ? ` · pot 🔵 ${SP} ${spNum(pot[1])} vs 🔴 ${SP} ${spNum(pot[2])}` : ''} · ${predictionOpen(m) ? `betting closes <t:${Math.floor((m.createdAt + (settings.predictionMinutes ?? 8) * 60_000) / 1000)}:R>` : 'betting closed'}`;
      })()));
    const row = new ActionRowBuilder();
    if (spectate && m.channels.voice?.length === 2) {
      row.addComponents(
        new ButtonBuilder().setCustomId(`ih:spectate:${m.id}:0`).setLabel('Spectate Blue').setEmoji('🔵').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`ih:spectate:${m.id}:1`).setLabel('Spectate Red').setEmoji('🔴').setStyle(ButtonStyle.Danger),
      );
    }
    if (predictionOpen(m)) {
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
function refreshOngoing(client, gid) { return serial(`ongoing:${gid}`, () => refreshOngoingNow(client, gid)); }
async function refreshOngoingNow(client, gid) {
  const data = ih(gid);
  data.ongoing ??= {};
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return;
  const categories = [...new Set(Object.keys(GAMES).map((g) => gameCfg(gid, g).categoryId).filter(Boolean))];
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
  return ih(gid).allowSpectators !== false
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
    reportButton(m.id).setStyle(ButtonStyle.Secondary),
  )];
  if (m.game === 'lol') { // 🔎 both teams' op.gg multi-search, right on the lobby
    const links = [0, 1].map((t) => multiOpgg(gid, m.game, m.teams[t]));
    const btns = [0, 1].filter((t) => links[t]).map((t) => new ButtonBuilder().setStyle(ButtonStyle.Link)
      .setURL(links[t]).setLabel(`${t ? 'RED' : 'BLUE'} TEAM OP.GG`).setEmoji(t ? '🔴' : '🔵'));
    if (btns.length) rows.push(new ActionRowBuilder().addComponents(btns));
  }
  return rows;
}

/** 🔎 Scout the Teams (League): its own panel with a champion splash and both op.gg multi-searches. */
function opggPanel(gid, m) {
  const links = [0, 1].map((t) => multiOpgg(gid, m.game, m.teams[t]));
  if (!links.some(Boolean)) return null;
  const champs = require('./draft')._data()?.list ?? [];
  const pick = champs.length ? champs[Math.floor(Math.random() * champs.length)].id : ['Ahri', 'Jinx', 'Garen', 'Lux', 'Yasuo', 'Thresh'][m.id % 6];
  const c = new ContainerBuilder().setAccentColor(0xc8aa6e)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${GAMES.lol.logo} MATCH #${m.id}\n## 🔎 Scout the Teams\nEvery player's op.gg in one click — see who's on a streak and what they main.`))
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(pick)}_0.jpg`)))
    .addActionRowComponents(new ActionRowBuilder().addComponents([0, 1].filter((t) => links[t]).map((t) => new ButtonBuilder().setStyle(ButtonStyle.Link)
      .setURL(links[t]).setLabel(`${t ? 'RED' : 'BLUE'} TEAM OP.GG`).setEmoji(t ? '🔴' : '🔵'))));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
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
  const msg = await lobby.send({ ...voteMessage(m), content: byUser ? `🗳️ <@${byUser}> opened the winner vote.` : '🗳️ **Game over?** Vote for the winner here when it ends.', allowedMentions: { parse: [] } }).catch(() => null);
  if (!msg) { delete m.vote.channelId; return null; }
  m.vote.messageId = msg.id;
  store.save();
  return msg;
}

/** A random set of maps for the captains to veto from. */
function vetoPool(gid, game) {
  const pool = mapsOf(gid, game).slice();
  for (let k = pool.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [pool[k], pool[j]] = [pool[j], pool[k]]; }
  return { pool: pool.slice(0, Math.max(1, Math.min(settings.vetoPoolSize ?? 7, pool.length))), banned: [], turn: 0 };
}

function pickMap(gid, game) {
  const cfg = gameCfg(gid, game);
  const pool = mapsOf(gid, game);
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
    if (!isDummy(b.userId)) {
      const mem = await client?.guilds?.cache?.get(gid)?.members.fetch(b.userId).catch(() => null);
      const user = mem?.user ?? await client?.users?.fetch(b.userId).catch(() => null);
      name = mem?.displayName ?? user?.globalName ?? user?.username ?? 'Player';
      avatar = (mem ?? user)?.displayAvatarURL?.({ size: 256, extension: 'png' }) ?? avatar;
    }
    out.push({ name, avatar, team: t + 1, streak: b.streak >= BOUNTY_AT() ? b.streak : 0, reward: spNum(bountyValue(b)) });
  }
  return out;
}

/** 💰 "WANTED" poster: one row per player on a win streak, with their profile picture. */
async function bountyPoster(client, gid, m) {
  const c = new ContainerBuilder().setAccentColor(0xf5a524)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 💰 WANTED\n-# ${m.bounties.length > 1 ? 'These players are' : 'This player is'} on a win streak. Beat their team to collect the bounty!`));
  for (const b of m.bounties) {
    const t = m.teams.findIndex((team) => team.some((p) => p.userId === b.userId));
    const prof = profileOf(gid, b.userId, m.game);
    const text = `### ${isDummy(b.userId) ? `🤖 Dummy` : `<@${b.userId}>`}\n` +
      `${prof ? `-# ${accountName(m.game, prof)}\n` : ''}` +
      `${b.streak >= BOUNTY_AT() ? `🔥 **${b.streak}-win streak**` : '🎯 **Someone put a price on their head**'} · ${t >= 0 ? teamLabel(m, t + 1) : ''}\n` +
      `${SP} Worth **${spNum(bountyValue(b))}** Studiepoeng — split between the team that beats them`;
    const user = isDummy(b.userId) ? null : await client.users.fetch(b.userId).catch(() => null);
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
    autoVeto(client, gid, m);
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

async function createMatch(client, gid, game, entries, readyMsgId, opts = {}) {
  if (GAMES[game].hasMaps) await MAPS.warm(game).catch(() => {}); // map pictures (cached for a day)
  const data = ih(gid);
  const def = GAMES[game];
  const cfg = gameCfg(gid, game);

  const profiles = Object.fromEntries(entries.map((e) => [e.userId, profileOf(gid, e.userId, game)]));
  const duo = duoRules(gid, game, entries);
  const variety = duoCost(gid, game);
  let teams; let totals;
  if (opts.fixedTeams) { // runback: same teams
    teams = opts.fixedTeams.map((t) => t.map((p) => ({ ...p, rating: rating(game, profiles[p.userId], p.role ?? undefined) || p.rating })));
    totals = teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0));
  } else {
    ({ teams, totals } = balance(def, entries, profiles, { extraCost: (A, B) => (variety ? variety(A, B) : 0) + duo.cost(A, B) }));
    if (duo.active.length && duo.cost(teams[0])) log(client, gid, `👯 Couldn't follow every duo rule in this match (probably both on the same role) — balanced as well as possible.`);
  }
  if (!opts.fixedTeams && splitRealPlayers(teams)) totals = teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0));
  const id = ++data.counter;
  const capPlan = require('./captains').plan(gid, game, teams); // preferences → volunteers → least recent captain
  const captains = capPlan.captains;
  // 🗺️ Valorant: the map veto setting (website / Discord / off); Overwatch: the map mode from Map Pool
  const VETO = require('./mapveto');
  const vetoOn = def.hasMaps && (game === 'val' ? VETO.mode(gid) !== 'off' : cfg.mapMode === 'veto');
  if (duo.active.length) { // 👯 duos last ONE match — this one uses them up
    const used = new Set(duo.active.map((d) => `${d.a}|${d.b}`));
    data.duos[game] = duosOf(gid, game).filter((d) => !used.has(`${d.a}|${d.b}`));
  }
  const m = {
    id, game, status: 'live', createdAt: Date.now(), teams, totals, captains,
    map: def.hasMaps && !vetoOn ? pickMap(gid, game) : null,
    veto: vetoOn ? (game === 'val' ? VETO.pool(gid) : vetoPool(gid, game)) : null,
    lobby: { hostId: captains[0] },
    reports: { 1: null, 2: null }, channels: {},
    duos: duo.active.length ? duo.active : undefined, // 👯 a duo lasts one match: it's used up here
    bounties: bountiesFor(gid, game, entries),
    runbackOf: opts.runbackOf,
    test: entries.some((e) => isDummy(e.userId)) || undefined,
    gid,
    captainPick: capPlan.settled.every(Boolean) ? undefined
      : { until: Date.now() + (settings.captainVolunteerSeconds ?? 30) * 1000, settled: capPlan.settled, how: capPlan.how },
  };
  data.matches[id] = m;
  store.save();
  refreshPanel(client, gid, game).catch(() => {}); // in the background — the lobby doesn't wait for the queue panel
  const startedAt = Date.now();

  const guild = await client.guilds.fetch(gid);
  const staffRole = data.staffRoleId;
  const textAllow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles];
  const voiceAllow = [P.ViewChannel, P.Connect, P.Speak, P.UseVAD, P.Stream];
  const tag = def.short.toLowerCase();
  const parent = cfg.categoryId;
  const realIds = (team) => team.map((p) => p.userId).filter((u) => !isDummy(u));

  try {
    // 1) A role per team ("🔵 Blue #12" / "🔴 Red #12"): only players can join their team voice, and staff can @ping a team.
    //    If the bot can't make roles (no Manage Roles), it falls back to per-person permissions.
    m.roleIds = null;
    // (everything below runs side by side where possible — one step after another took ages)
    const made = await Promise.all([0, 1].map((t) => guild.roles.create({ name: `${t ? '🔴 Red' : '🔵 Blue'} #${id}`, color: t ? 0xef4444 : 0x3b82f6, mentionable: true, reason: `Inhouse match #${id}` }).catch(() => null)));
    const roles = made.filter(Boolean);
    let giving = Promise.resolve();
    if (roles.length === 2) {
      m.roleIds = roles.map((r) => r.id);
      store.save();
      // hand out the team roles while the channels are being made (no need to look each player up first)
      giving = Promise.all([0, 1].flatMap((t) => realIds(teams[t]).map((u) =>
        guild.members.addRole({ user: u, role: m.roleIds[t], reason: `Inhouse match #${id}` }).catch(() => {}))));
    } else {
      await Promise.all(roles.map((r) => r.delete().catch(() => {})));
    }
    const who = (t, allow) => (m.roleIds
      ? [{ id: m.roleIds[t], type: OverwriteType.Role, allow }]
      : realIds(teams[t]).map((u) => ({ id: u, type: OverwriteType.Member, allow })));
    const bot = (allow) => ({ id: client.user.id, type: OverwriteType.Member, allow: [...allow, P.ManageChannels, P.MoveMembers] });
    const staff = (allow) => (staffRole ? [{ id: staffRole, type: OverwriteType.Role, allow }] : []);

    // 2) One shared lobby: everyone can read it, only players + staff can write · 3) team voice (all three at once)
    const lobbyP = guild.channels.create({
      name: `${tag}-${id}-lobby`, type: ChannelType.GuildText, parent,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads] },
        bot(textAllow), ...staff(textAllow), ...who(0, textAllow), ...who(1, textAllow),
      ],
    });
    // 3) Team voice: only that team (and staff) can join. Others see it, and use 👀 Spectate in #ongoing-matches (muted).
    const [lobby, ...voice] = await Promise.all([lobbyP, ...[0, 1].map((t) => guild.channels.create({
      name: `${t ? '🔴' : '🔵'} ${def.short} #${id} ${t ? 'Red' : 'Blue'}`, type: ChannelType.GuildVoice, parent,
      permissionOverwrites: [spectatorOverwrite(gid, guild), bot(voiceAllow), ...staff(voiceAllow), ...who(t, voiceAllow)],
    }))]);
    m.channels = { lobby: lobby.id, text: [], voice: voice.map((c) => c.id) };
    store.save();

    const all = teams.flat().map((p) => p.userId);
    m.gid = gid;
    // the team card is drawn now so it's ready when Discord asks for it — but the lobby never waits more than 3 s for it
    await Promise.race([require('./teamcard').render(client, gid, m).catch(() => null), new Promise((r) => setTimeout(r, 3000))]);
    const lobbyMsg = await lobby.send({ ...lobbyPayload(gid, m), allowedMentions: { parse: [] } });
    m.lobbyMessageId = lobbyMsg.id;
    m.lobbyV2 = true;
    await require('./captains').begin(client, gid, m, lobby); // 👑 captains first, then the veto / draft (afterCaptains)
    store.save();
    giving.catch(() => {});
    console.log(`[inhouse] match #${id} lobby ready in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    refreshOngoing(client, gid).catch(() => {});
    log(client, gid, new EmbedBuilder().setColor(def.color).setTitle(`⚔️ Match #${id} created — ${def.name}`)
      .setDescription(`${m.map ? `🗺️ ${MAPS.mapLabel(m.map)}\n` : ''}Rating ${m.totals[0]} vs ${m.totals[1]} • <#${lobby.id}>${m.roleIds ? '' : '\n-# ⚠️ Couldn\'t create team roles (give the bot **Manage Roles**) — used per-person permissions instead.'}`)
      .addFields([0, 1].map((t) => ({
        name: teamLabel(m, t + 1),
        value: m.teams[t].map((p) => `${p.role ? `${roleDef(game, p.role)?.emoji ?? ''} ` : ''}<@${p.userId}> · ${p.rating}${p.filled ? ' (fill)' : ''}`).join('\n'),
        inline: true,
      }))));

    // Move players from the waiting room into their team voice
    if (cfg.waitingVoiceId) {
      for (const t of [0, 1]) {
        for (const p of teams[t]) {
          const mem = await guild.members.fetch(p.userId).catch(() => null);
          if (mem?.voice?.channelId === cfg.waitingVoiceId) await mem.voice.setChannel(voice[t].id).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.error('[inhouse] could not create match channels', err);
    const qch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
    const errMsg = await qch?.send({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription(`⚠️ Match #${id} was made but I couldn't create its channels (I need **Manage Channels**, **Manage Roles** and **Move Members**). Staff can cancel it with \`/inhouse cancel match:${id}\`.`)] }).catch(() => null);
    if (errMsg) deleteLater(gid, qch.id, errMsg.id, 10 * 60_000);
    log(client, gid, `⚠️ Match **#${id}**: couldn't create the channels — ${String(err.message).slice(0, 200)}`);
  }

  // Short public note in the queue channel
  const qch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  if (m.channels.lobby && qch) {
    const note = await qch.send({ embeds: [new EmbedBuilder().setColor(def.color).setDescription(`⚔️ **Match #${id}** is live! Teams and links in <#${m.channels.lobby}>.`)] }).catch(() => null);
    if (note) deleteLater(gid, qch.id, note.id, 2 * 60_000); // gone after 2 minutes
  }
  // The ready-check message has been replaced by the match
  if (readyMsgId && qch) deleteLater(gid, qch.id, readyMsgId, 10_000);
  return m;
}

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
  const stats0 = statsOf(gid, m.game);
  m.settlement = { // what each player had before this result — lets staff correct a wrong result exactly
    at: Date.now(),
    stats: Object.fromEntries(m.teams.flat().map((p) => [p.userId, stats0[p.userId] ? JSON.parse(JSON.stringify(stats0[p.userId])) : null])),
    learned: Object.fromEntries(m.teams.flat().map((p) => [p.userId, profileOf(gid, p.userId, m.game)?.learned ?? 0])),
  };
  m.bountyClaims = (m.bounties ?? []).filter((b) => !m.teams[winner - 1].some((p) => p.userId === b.userId) && m.teams.flat().some((p) => p.userId === b.userId))
    .map((b) => ({ ...b, by: winner }));
  scorePredictions(gid, m);
  settleBets(gid, m); // ⭐ bets pay out
  payBounties(gid, m); // ⭐ bounty hunters get paid
  const stats = statsOf(gid, m.game);
  m.teams.forEach((team, idx) => {
    const won = idx + 1 === winner;
    for (const p of team) {
      const s = (stats[p.userId] ??= { w: 0, l: 0, streak: 0 });
      if (won) { s.w++; s.streak = s.streak > 0 ? s.streak + 1 : 1; } else { s.l++; s.streak = s.streak < 0 ? s.streak - 1 : -1; }
      s.best = Math.max(s.best ?? 0, s.streak);
      s.worstLoss = Math.max(s.worstLoss ?? 0, -s.streak);
      s.first ??= m.endedAt;
      s.last = m.endedAt;
      if (p.role) { s.roles ??= {}; s.roles[p.role] = (s.roles[p.role] ?? 0) + 1; }
      s.recent = [{ id: m.id, won, role: p.role ?? null, map: m.map ?? null, at: m.endedAt }, ...(s.recent ?? [])].slice(0, 10);
    }
  });
  // Hidden rating learns from the result (Elo-style): beating a stronger team moves you more
  const avg = m.teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0) / Math.max(1, t.length));
  const expect1 = 1 / (1 + 10 ** ((avg[1] - avg[0]) / 400));
  m.learnDelta = [0, 1].map((t) => Math.round((settings.learnK ?? 40) * ((winner === t + 1 ? 1 : 0) - (t === 0 ? expect1 : 1 - expect1))));
  m.teams.forEach((team, t) => {
    for (const p of team) {
      const prof = profileOf(gid, p.userId, m.game);
      if (!prof) continue;
      const limit = settings.learnCap ?? 600;
      prof.learned = Math.max(-limit, Math.min(limit, (prof.learned ?? 0) + m.learnDelta[t]));
    }
  });
  // ⭐ +20 Studiepoeng to everyone who played (here, together with the stats — not after the Discord posts)
  for (const p of m.teams.flat()) if (!isDummy(p.userId)) addSP(gid, p.userId, settings.matchSP ?? 20, 'played a match', `match:${m.id}`);
  m.deleteAt = Date.now() + settings.deleteChannelsAfterMinutes * 60_000;
  store.save();
  scheduleCleanup(client, gid, m);

  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
  await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🏆 ${teamLabel(m, winner)} wins Match #${m.id}!`)
    .setDescription(`GG everyone! ${byUserId ? `Result set by <@${byUserId}>.` : `Decided by **${votesNeeded(m)} player votes**.`}` +
      (m.bountyClaims.length ? `\n💰 **Bounty claimed!** ${m.bountyClaims.map((b) => `<@${b.userId}>'s ${b.streak}-win streak is over (${teamLabel(m, b.by)} +${sp(b.share)} each)`).join(' · ')}` : '') +
      (m.betResult ? `\n🔮 ${sp(m.betResult.pot)} in bets paid out${m.betResult.results[0]?.profit > 0 ? ` · biggest win <@${m.betResult.results[0].u}> **+${spNum(m.betResult.results[0].profit)}**` : ''}` : '') +
      `\nThese channels close <t:${Math.floor(m.deleteAt / 1000)}:R>.\n\n🔁 **Runback?** If all ${m.teams.flat().length} players press the button, the same teams play again with sides swapped.`)],
    components: [runbackRow(m)], keepEmbeds: true, allowedMentions: { parse: [] } }).catch(() => {});
  refreshPredictionBoard(client, gid).catch(() => {});
  await refreshVote(client, m);
  refreshOngoing(client, gid).catch(() => {});
  log(client, gid, `🏆 ${gTag(m.game)} match **#${m.id}**: **${teamLabel(m, winner)}** won — ${byUserId ? `set by <@${byUserId}>` : 'decided by player vote'} • ${Math.round((m.endedAt - m.createdAt) / 60000)} min • hidden rating ${m.learnDelta.map((d) => `${d > 0 ? '+' : ''}${d}`).join(' / ')}`);

  const cfg = gameCfg(gid, m.game);
  await refreshLeaderboard(client, gid, m.game);
  await closeSubRequest(client, gid, m);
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
    await where?.send(await claimedPoster(client, gid, m)).catch((err) => console.error('[inhouse] claimed poster', err));
  }
}

async function finalizeTestMatch(client, gid, m, winner, byUserId) {
  m.learnDelta = [0, 0];
  refundBets(gid, m); // test matches never cost Studiepoeng
  m.deleteAt = Date.now() + settings.deleteChannelsAfterMinutes * 60_000;
  store.save();
  scheduleCleanup(client, gid, m);
  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
  await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🧪 Test result: ${teamLabel(m, winner)} wins Match #${m.id}`)
    .setDescription(`${byUserId ? `Set by <@${byUserId}>.` : `Decided by **${votesNeeded(m)} votes**.`} Nothing was recorded — no stats, no leaderboard, no rating changes.\nThe match-history post was sent to the staff log channel. These channels close <t:${Math.floor(m.deleteAt / 1000)}:R>.\n\n🔁 Try **Runback** — the dummies vote yes as soon as a real player does.`)],
    components: [runbackRow(m)], keepEmbeds: true }).catch(() => {});
  await refreshVote(client, m);
  refreshOngoing(client, gid).catch(() => {});
  // Show what the real match-history post would look like — in the staff log, not the public channel
  await closeSubRequest(client, gid, m);
  m.mvp = { votes: {}, closesAt: Date.now() + MVP_MINUTES * 60_000 };
  const preview = historyMessage(gid, m);
  preview.embeds[0].setTitle(`🧪 TEST (not recorded) · ${preview.embeds[0].data.title}`);
  const logId = ih(gid).logChannelId;
  const ch = logId ? await client.channels.fetch(logId).catch(() => null) : lobby;
  const pm = await ch?.send(preview).catch(() => null);
  if (pm) m.historyMsg = { channelId: ch.id, messageId: pm.id }; else m.mvp = null;
  store.save();
  removeIdleDummies(gid);
}

/** Dummies that aren't queued, in a ready check or in a live match are deleted. */
function removeIdleDummies(gid) {
  const data = ih(gid);
  const busy = new Set([
    ...Object.values(data.queues).flat().map((e) => e.userId),
    ...Object.values(data.ready).flatMap((rc) => rc.entries.map((e) => e.userId)),
    ...Object.values(data.matches).filter((m) => m.status === 'live').flatMap((m) => m.teams.flat().map((p) => p.userId)),
  ]);
  for (const id of Object.keys(data.players)) if (isDummy(id) && !busy.has(id)) delete data.players[id];
  for (const g of Object.keys(data.stats)) for (const id of Object.keys(data.stats[g] ?? {})) if (isDummy(id)) delete data.stats[g][id];
  store.save();
}

/** Dummy captains ban a random map after a short pause. */
function autoVeto(client, gid, m) {
  if (!m.test || !m.veto || m.map || m.status !== 'live') return;
  const captain = m.captains[m.veto.turn % 2];
  if (!isDummy(captain)) return;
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
      await ch?.messages.edit(m.veto.messageId, vetoMessage(m)).catch(() => {});
      if (m.map) {
        await ch?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
        refreshOngoing(client, gid).catch(() => {});
      } else autoVeto(client, gid, m);
    } catch (err) { console.error('[inhouse] test veto', err); }
  }, 1500);
}

/** In a test match, dummies follow the real player's vote one by one (so you can watch the counter). */
function dummyVotes(client, gid, m, team) {
  const dummies = m.teams.flat().map((p) => p.userId).filter((u) => isDummy(u) && m.vote?.votes?.[u] !== team);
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
  const cfg = gameCfg(gid, m.game);
  const stats = statsOf(gid, m.game);
  // League: team 1 = blue side, team 2 = red side
  const side = (idx) => (idx === 0 ? { dot: '🔵', name: 'Blue Team' } : { dot: '🔴', name: 'Red Team' });
  const roleOrder = (def.roles ?? []).map((r) => r.id);
  const sorted = (team) => team.slice().sort((a, b) => (roleOrder.indexOf(a.role) + 1 || 99) - (roleOrder.indexOf(b.role) + 1 || 99));
  const line = (p) => {
    const r = (def.roles ?? []).find((x) => x.id === p.role);
    const s = stats[p.userId] ?? { w: 0, l: 0, streak: 0 };
    const st = s.streak >= 3 ? ` 🔥${s.streak}` : s.streak <= -3 ? ` 🧊${-s.streak}` : '';
    if (hasLeft(gid, p.userId)) return `${r?.emoji ?? def.logo} 👻 *Former member*`;
    return `${r?.emoji ?? def.logo} <@${p.userId}> **(${s.w}W ${s.l}L)**${st}`;
  };
  const win = m.winner - 1;
  const lose = 1 - win;
  const mins = Math.round((m.endedAt - m.createdAt) / 60000);
  const content = [1, 0].map((idx) => `${side(idx).dot} ${side(idx).name}: ${m.teams[idx].map((p) => (hasLeft(gid, p.userId) ? '👻 *Former member*' : `<@${p.userId}>`)).join(', ')}`).join('\n');
  const e = new EmbedBuilder()
    .setColor(win === 0 ? 0x3b82f6 : 0xef4444)
    .setTitle(`Game concluded!  (${def.name})`)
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
  e.setThumbnail(PLAIN.url);
  if (m.bountyClaims?.length) e.addFields({ name: '💰 Bounty claimed', value: m.bountyClaims.map((b) => `${teamLabel(m, b.by)} ended <@${b.userId}>'s **${b.streak}-win** streak${b.worth ? ` · ${sp(b.worth)} (+${spNum(b.share)} each)` : ''}`).join('\n') });
  const np = Object.keys(m.predictions ?? {}).length;
  if (np) e.addFields({ name: '🔮 Predictions', value: `${m.predRight ?? 0}/${np} spectators called it${m.betResult?.pot ? ` · ${sp(m.betResult.pot)} pot${m.betResult.results[0]?.profit > 0 ? ` · <@${m.betResult.results[0].u}> won **+${spNum(m.betResult.results[0].profit)}**` : ''}` : ''}` });
  const mf = mvpField(m);
  if (mf) e.addFields(mf);
  return { content, embeds: [e], components: [mvpRow(gid, m), row].filter(Boolean), keepEmbeds: true, allowedMentions: { parse: [] } };
}

async function cancelMatch(client, gid, m, byUserId) {
  if (m.status !== 'live') return;
  m.status = 'cancelled';
  require('./mapveto').ended(m);
  refundBets(gid, m); // everyone gets their bet back
  m.deleteAt = Date.now() + 15_000;
  store.save();
  scheduleCleanup(client, gid, m);
  if (m.test) removeIdleDummies(gid);
  await closeSubRequest(client, gid, m);
  const lobby = await client.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, lobbyPayload(gid, m)).catch(() => {});
  const by = byUserId ? `by <@${byUserId}>` : 'automatically (no result after 5 hours)';
  await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`❌ Match cancelled ${by}. Channels close in a few seconds.`)] }).catch(() => {});
  log(client, gid, `🚫 ${gTag(m.game)} match **#${m.id}** cancelled ${by} (no stats recorded)`);
  await refreshVote(client, m);
  refreshOngoing(client, gid).catch(() => {});
}

/** Delete a finished match's channels right on time (the 30-second tick is only the backup). */
function scheduleCleanup(client, gid, m) {
  const ms = Math.max(1000, (m.deleteAt ?? Date.now()) - Date.now());
  setTimeout(() => {
    if (!m.deleteAt) return;
    if (Date.now() < m.deleteAt - 1000) return; // extended (runback vote) — a newer timer handles it
    cleanupMatch(client, gid, m).then(() => store.save()).catch((err) => console.error('[inhouse] cleanup', err));
  }, ms);
}

async function cleanupMatch(client, gid, m) {
  if (m.cleaning) return;
  m.cleaning = true;
  try { await cleanupMatchNow(client, gid, m); } finally { m.cleaning = false; }
}

async function cleanupMatchNow(client, gid, m) {
  const cfg = gameCfg(gid, m.game);
  const guild = await client.guilds.fetch(gid).catch(() => null);
  // Move people back to the waiting room before deleting the voice channels
  if (guild && cfg.waitingVoiceId) {
    for (const vid of m.channels.voice ?? []) {
      const vc = await client.channels.fetch(vid).catch(() => null);
      for (const mem of vc?.members?.values() ?? []) await mem.voice.setChannel(cfg.waitingVoiceId).catch(() => {});
    }
  }
  for (const cid of [m.channels.lobby, ...(m.channels.text ?? []), ...(m.channels.voice ?? [])].filter(Boolean)) {
    const ch = await client.channels.fetch(cid).catch(() => null);
    await ch?.delete(`Inhouse match #${m.id} finished`).catch(() => {});
  }
  for (const rid of m.roleIds ?? []) await guild?.roles.delete(rid, `Inhouse match #${m.id} finished`).catch(() => {});
  m.roleIds = null;
  m.channels = {};
  m.deleteAt = null;
}

// ── Scheduler ───────────────────────────────────────────────
async function tick(client) {
  for (const gid of store.guildIds()) {
    try { await tickGuild(client, gid); } catch (err) { console.error(`[inhouse tick ${gid}]`, err); }
  }
}

async function tickGuild(client, gid) {
  const now = Date.now();
  {
    const data = ih(gid);
    let changed = false;
    for (const [pid, rc] of Object.entries(data.ready)) {
      if (!rc.game) { delete data.ready[pid]; changed = true; continue; } // old format
      if (now >= rc.expiresAt + 1000) await expireReady(client, gid, pid);
    }
    leftSweep(client, gid).catch((err) => console.error('[inhouse] left sweep', err)); // runs in the background
    { // 🎞️ next champion on the League queue banner (once a minute, only while the queue is open)
      const lc = data.games?.lol;
      if (lc?.open && lc.panelMessageId) { const gif = gifFor(gid, 'lol'); if (gif && gif.key !== lc.gifKey) { console.log(`[inhouse] League queue banner → ${gif.name}`); refreshPanel(client, gid, 'lol').catch((err) => console.warn('[inhouse] banner swap', err.message)); } }
    }
    for (const m of Object.values(data.matches)) {
      if (m.status !== 'live' || m.voteShown || !voteOpen(m) || !m.lobbyMessageId) continue;
      m.voteShown = true; changed = true;
      client.channels.fetch(m.channels?.lobby).then((ch) => ch?.messages.edit(m.lobbyMessageId, { ...lobbyPayload(gid, m), allowedMentions: { parse: [] } })).catch(() => {});
      if (!m.vote?.messageId) postVotePanel(client, gid, m).catch(() => {});
    }
    try { require('./captains').tick(client, gid); } catch (err) { console.error('[inhouse] captains', err); }
    try { require('./draft').tick(client, gid); } catch (err) { console.error('[inhouse] draft', err); }
    require('./season').tick(client, gid).catch((err) => console.error('[inhouse] season', err));
    await runSchedules(client, gid);
    if (await runCleanup(client, gid)) changed = true;
    for (const game of Object.keys(GAMES)) if (await sessionTick(client, gid, game, now).catch((err) => { console.error('[inhouse] session', err); return false; })) changed = true;
    for (const [tok, inv] of Object.entries(data.duoInvites ?? {})) if (now > inv.expires) { delete data.duoInvites[tok]; changed = true; }
    if (Object.values(data.matches).some((m) => m.status === 'live')) refreshOngoing(client, gid).catch(() => {}); // ⏱️ live timers
    // 🎉 Riot rank refresh runs on its own, so a slow Riot never holds up queues, matches or backups
    if (!riotBusy.has(gid)) {
      riotBusy.add(gid);
      riotTick(client, gid).catch((err) => console.error('[inhouse] riot', err.message)).finally(() => riotBusy.delete(gid));
    }
    // Nightly backup + weekly MVP (Europe/Oslo time)
    const local = DateTime.now().setZone(TZ);
    const day = local.toISODate();
    if (local.hour >= (settings.backupHour ?? 4) && data.lastBackupDay !== day && (data.backupChannelId || data.logChannelId)) {
      data.lastBackupDay = day;
      changed = true;
      postBackup(client, gid).catch(() => {});
    }
    const week = `${local.weekYear}-W${local.weekNumber}`;
    if (local.weekday === (settings.mvpWeekday ?? 1) && local.hour >= (settings.mvpHour ?? 12) && data.lastMvpWeek !== week) {
      data.lastMvpWeek = week;
      changed = true;
      for (const game of Object.keys(GAMES)) {
        const cfgM = gameCfg(gid, game);
        const chId = cfgM.historyChannelId ?? cfgM.leaderboardChannelId;
        const msg = chId && weeklyMvpMessage(gid, game, Date.now() - 7 * 86_400_000);
        if (!msg) continue;
        const ch = await client.channels.fetch(chId).catch(() => null);
        await ch?.send(msg).catch(() => {});
      }
    }
    for (const m of Object.values(data.matches)) {
      if (m.deleteAt && now >= m.deleteAt) { await cleanupMatch(client, gid, m); changed = true; }
      if (m.mvp && !m.mvp.decided && now >= m.mvp.closesAt) { await decideMvp(client, gid, m); changed = true; }
      if (m.status === 'live' && !m.staleWarned && now - m.createdAt > 3 * 3_600_000) {
        m.staleWarned = true;
        changed = true;
        log(client, gid, `⏰ ${gTag(m.game)} match **#${m.id}** has been live for 3 hours without a result. It's cancelled automatically after 5 hours — vote or use \`/inhouse result\`.`);
        const lob = await client.channels.fetch(m.channels.lobby).catch(() => null);
        await lob?.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription('⏰ This match has been running for 3 hours. Finished? Press **🗳️ Vote for the winner**. Without a result it\'s cancelled automatically after 5 hours.')] }).catch(() => {});
      }
      if (m.status === 'live' && now - m.createdAt > 5 * 3_600_000) { await cancelMatch(client, gid, m, null); changed = true; }
      // Keep db.json lean: after 30 days a finished match moves to the compact archive (its history is never thrown away)
      if (m.status !== 'live' && !m.deleteAt && now - (m.endedAt ?? m.createdAt) > 30 * 86_400_000) {
        if (!m.test) (data.matchArchive ??= {})[m.id] = archiveRecord(m);
        delete data.matches[m.id];
        changed = true;
      }
    }
    if (changed) store.save();
  }
}

// ── 👋 Members who leave the server ─────────────────────────
// Hidden from leaderboards and match-history posts (their own data is kept, so they come back if they rejoin).
const hasLeft = (gid, userId) => !!ih(gid).left?.[userId];
const isPlayer = (gid, userId) => {
  const data = ih(gid);
  return !!data.players[userId] || Object.keys(GAMES).some((g) => statsOf(gid, g)[userId]);
};

async function rerenderHistoryOf(client, gid, userId) {
  const mine = Object.values(ih(gid).matches).filter((m) => m.historyMsg && m.teams?.some((t) => t.some((p) => p.userId === userId)));
  for (const m of mine) await refreshHistory(client, gid, m).catch(() => {}); // one at a time — Discord rate limits
}

async function memberLeft(client, gid, userId) {
  const data = ih(gid);
  if (hasLeft(gid, userId) || !isPlayer(gid, userId)) return;
  (data.left ??= {})[userId] = Date.now();
  for (const g of Object.keys(GAMES)) {
    data.queues[g] = queueOf(gid, g).filter((e) => e.userId !== userId);
    if (data.duos?.[g]) data.duos[g] = data.duos[g].filter((d) => d.a !== userId && d.b !== userId);
  }
  for (const [t, inv] of Object.entries(data.duoInvites ?? {})) if (inv.a === userId || inv.b === userId) delete data.duoInvites[t];
  store.save();
  const pend = pendingOf(gid, userId);
  if (pend) await failReadyCheck(client, gid, pend[0], [userId], 'left the server').catch(() => {});
  const live = liveMatchOf(gid, userId);
  log(client, gid, `👋 <@${userId}> left the server — hidden from the leaderboards and match history (their stats are kept and come back if they rejoin).${live ? ` ⚠️ They're in live match **#${live.id}** — use **Request a sub** or \`/inhouse sub\`.` : ''}`);
  for (const g of Object.keys(GAMES)) {
    refreshPanel(client, gid, g).catch(() => {});
    if (gameCfg(gid, g).leaderboardChannelId) refreshLeaderboard(client, gid, g).catch(() => {});
  }
  rerenderHistoryOf(client, gid, userId).catch(() => {});
}

async function memberRejoined(client, gid, userId) {
  const data = ih(gid);
  if (!hasLeft(gid, userId)) return;
  delete data.left[userId];
  store.save();
  log(client, gid, `👋 <@${userId}> rejoined — back on the leaderboards with their old stats.`);
  for (const g of Object.keys(GAMES)) if (gameCfg(gid, g).leaderboardChannelId) refreshLeaderboard(client, gid, g).catch(() => {});
  rerenderHistoryOf(client, gid, userId).catch(() => {});
}

/** Backup for when the bot was offline (or runs without the Server Members intent): check every player once a day. */
async function leftSweep(client, gid) {
  const data = ih(gid);
  if (Date.now() - (data.leftSweepAt ?? 0) < 24 * 3_600_000) return;
  data.leftSweepAt = Date.now();
  store.save();
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return;
  const ids = new Set(Object.keys(data.players));
  for (const g of Object.keys(GAMES)) for (const u of Object.keys(statsOf(gid, g))) ids.add(u);
  for (const u of ids) {
    if (!/^\d{15,21}$/.test(u) || isDummy(u)) continue; // old-bot records without a Discord ID
    try {
      await guild.members.fetch(u);
      if (hasLeft(gid, u)) await memberRejoined(client, gid, u);
    } catch (err) {
      if (err?.code === 10007) await memberLeft(client, gid, u); // "Unknown Member" = not in the server
    }
  }
}

function init(client) {
  CLIENT = client;
  for (const g of Object.keys(GAMES)) if (GAMES[g].hasMaps) MAPS.warm(g).catch(() => {});
  client.on('guildMemberRemove', (mem) => { memberLeft(client, mem.guild.id, mem.id).catch((err) => console.error('[inhouse] member left', err)); });
  client.on('guildMemberAdd', (mem) => { memberRejoined(client, mem.guild.id, mem.id).catch((err) => console.error('[inhouse] member rejoined', err)); });
  (async () => {
    for (const gid of store.guildIds()) {
      const data = ih(gid);
      if (!Object.values(data.games ?? {}).some((g) => g?.queueChannelId)) continue;
      // Remember Discord usernames so old Overwatch records can be matched to registered players
      for (const [userId, p] of Object.entries(data.players)) {
        if (!p.username) p.username = (await client.users.fetch(userId).catch(() => null))?.username;
      }
      importLegacy(gid);
      // ⭐ Everyone already registered gets their 500 Studiepoeng too
      let wallets = 0;
      for (const uid of Object.keys(data.players)) if (ensureWallet(gid, uid)) wallets++;
      if (wallets) { store.save(); console.log(`[inhouse] gave ${wallets} registered players their starting Studiepoeng`); }
      for (const game of Object.keys(GAMES)) if (data.games[game]?.leaderboardChannelId) refreshLeaderboard(client, gid, game).catch(() => {});
      refreshOngoing(client, gid).catch(() => {});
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
        refreshPanel(client, gid, game).catch(() => {});
        if (gameCfg(gid, game).leaderboardChannelId) refreshLeaderboard(client, gid, game).catch(() => {});
      }
      refreshOngoing(client, gid).catch(() => {});
    }
  }).catch((err) => console.error('[inhouse] emoji sync', err));
  // Re-arm ready checks that were running when the bot restarted
  for (const gid of store.guildIds()) {
    for (const [pid, rc] of Object.entries(ih(gid).ready)) {
      if (!rc.game) continue;
      const left = Math.max(0, rc.expiresAt - Date.now());
      readyTimers.set(pid, setTimeout(() => expireReady(client, gid, pid).catch((err) => console.error('[inhouse] ready check', err)), left + 500));
    }
  }
}

// ── Routing ─────────────────────────────────────────────────
async function onCommand(i) {
  if (i.commandName === 'stats') {
    const user = i.options.getUser('user') ?? i.user;
    return i.reply(statsMessage(i.guildId, user, statsGames(i.guildId, user.id)[0]));
  }
  if (i.commandName === 'studiepoeng') return onStudiepoeng(i);
  if (['settings', 'wrapped', 'duo', 'inhousesettings'].includes(i.commandName)) return onExtraCommand(i);
  if (i.commandName === 'profile') {
    const user = i.options.getUser('user') ?? i.user;
    const member = i.options.getMember?.('user') ?? (user.id === i.user.id ? i.member : null);
    return i.reply(profileMessage(i.guildId, user, member?.displayName));
  }
  if (i.commandName === 'win') {
    const data = ih(i.guildId);
    const live = Object.values(data.matches).filter((m) => m.status === 'live');
    const num = i.options.getInteger('match');
    const m = (num && data.matches[num])
      || live.find((x) => [x.channels.lobby, ...(x.channels.text ?? []), ...(x.channels.voice ?? [])].includes(i.channelId))
      || live.find((x) => inMatch(x, i.user.id));
    if (!m) return fail(i, 'I couldn\'t find your match. Use `/win` inside your match channel, or add the match number.');
    return startVote(i, m);
  }
  if (i.commandName === 'leaderboard') {
    const lb = await leaderboardMessage(i.client, i.guildId, i.options.getString('game', true));
    return i.reply({ ...lb, flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
  }
  return onStaff(i);
}

async function onModal(i) {
  const [, action, arg] = i.customId.split(':');
  if (action === 'reg' && GAMES[arg]) return onRegisterModal(i, arg);
  if (action === 'bet') return onBetModal(i, arg, i.customId.split(':')[3]);
  if (action === 'reportform') {
    const m = ih(i.guildId).matches[arg];
    const tickets = require('../tickets');
    const type = require('../../config').tickets.types.find((t) => t.id === 'report');
    const who = i.fields.getSelectedUsers('who', true);
    const evidence = i.fields.getTextInputValue('evidence')?.trim();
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
  mvpDmMessage, castMvpVote,
  bountyPoster,
  __deleteLater: deleteLater,
  memberLeft, memberRejoined, leftSweep, hasLeft,
  name: 'inhouse',
  commands: [statsCommand, leaderboardCommand, profileCommand, winCommand, staffCommand, settingsCommand, wrappedCommand, duoCommand, inhouseSettingsCommand, studiepoengCommand],
  commandNames: ['stats', 'leaderboard', 'profile', 'win', 'inhouse', 'settings', 'wrapped', 'duo', 'inhousesettings', 'studiepoeng'],
  prefix: 'ih',
  onCommand, onButton, onModal, tick, init,
  // exported for tests
  panelPayload, riotTick, playerHistory, wrappedMessage, predictionBoard, postRecap, sessionTick, duoRules, askConfirm, refreshOngoing, matchEmbeds, lobbyPayload, doSub, decideMvp, leaderboardMessage, historyMessage, voteMessage, registrationLog, rankCheck, hallOfFame, weeklyMvpMessage, vetoMessage, profileMessage, duoCost, teammateCounts, postBackup, leaderboardEntries, ongoingMessage, castVote, startVote, importLegacy, mergeLegacy, parseRankText, panelMessage, leaderboardEmbed, matchEmbed, parseOpgg, parseValTracker, parseOwLink, parseOwRank, registrationModal, registrationPanel, onRegisterModal, statsMessage, finalizeMatch, createMatch, sessionStarts, runSchedules,
};

// Internals shared with the Studiepoeng market (shop.js) and End Season (season.js)
module.exports._ = { lobbyPayload, afterCaptains, bountyCards, refreshVeto, splitRealPlayers,
  ih, allMatches, archiveRecord, store, settings, GAMES, SP, sp, spNum, addSP, ledgerOf, spLedger: ledger, balanceOf, ensureWallet, isStaff, log, gameCfg, statsOf, profileOf,
  accountName, hasLeft, isDummy, wantsDm, leaderboardEntries, wrappedMessage, hallOfFame, refreshLeaderboard, refreshPanel,
  postBackup, deleteLater, spStats, richest, hasAsset,
};
