// The queue panel (role buttons, who's queued, GIF banner) and the staff ⚙️ Manage Queue panel, incl. test matches.

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ThumbnailBuilder,
} = require('discord.js');
const store = require('../../store');
const { colors, inhouse: settings } = require('../../config');
const { fail, chunk } = require('../../util/embeds');
const { GAMES, rankText, cap, isUnranked, lolLive, lolShort } = require('./games');
const { BANNER, hasAsset } = require('../../util/brand');
const Core = require('./core');
const Duo = require('./duo');
const Legacy = require('./legacy');
const Matches = require('./matches');
const Members = require('./members');
const Queue = require('./queue');
const Results = require('./results');

// ── Queue panel ─────────────────────────────────────────────
// Queue panel in Discord's "Components V2" layout: one panel with a coloured
// side bar, the queue spots by role, a filling progress bar and the buttons all inside it.

function panelMessage(gid, game, media = null) {
  const def = GAMES[game];
  const cfg = Core.gameCfg(gid, game);
  const q = Core.queueOf(gid, game);
  const pending = Core.pendingFor(gid, game).length;
  const live = Core.liveFor(gid, game).length;
  const sep = (big = false) => new SeparatorBuilder().setDivider(true).setSpacing(big ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small);

  const nextMs = Queue.nextSessionMs(cfg.schedule);
  const nextT = nextMs ? Math.floor(nextMs / 1000) : null;
  const header = [
    `## ${def.name}`,
    cfg.open
      ? `🟢 **Open** · ${def.queueLabel} · ⚖️ teams balanced by rank`
      : `🔒 **Closed** · ${nextT ? `opens <t:${nextT}:R> (<t:${nextT}:f>)` : 'opens again before the next session'}`,
    Core.ih(gid).offseason ? '🌙 **Offseason** · games are just for fun: not on the leaderboard, no rating changes' : null,
  ].filter(Boolean).join('\n');

  // One line per player, in the order they joined: who + what they queued as + rank
  // No ranks in the queue (people found it intimidating) — ranks and op.gg links show in the match lobby instead
  const line = (e) => {
    const role = e.role ? ` · ${e.role === 'fill' ? `${def.fill.emoji} \`${def.fill.label}\`` : `${Core.roleDef(game, e.role).emoji} \`${Core.roleDef(game, e.role).label}\``}` : '';
    const streak = Core.statsOf(gid, game)[e.userId]?.streak ?? 0;
    const flame = streak >= (settings.bountyStreak ?? 4) ? ` 🔥${streak}` : '';
    const duoMark = Duo.duoOfUser(gid, game, e.userId) ? ' 👯' : '';
    const flair = Core.ih(gid).players[e.userId]?.shop?.flair ? ` ${Core.ih(gid).players[e.userId].shop.flair}` : ''; // ⭐ market item
    return `<@${e.userId}>${flair}${flame}${duoMark}${role}`;
  };
  // One line per player in the order they joined, a divider after every 5 (each group of 5 is one lobby's worth)
  const groups = [];
  for (let k = 0; k < q.length; k += 5) groups.push(q.slice(k, k + 5).map(line).join('\n'));
  const n0 = q.length;
  const block = n0 >= Core.QUEUE_SIZE ? '🟩' : n0 >= Core.QUEUE_SIZE - 2 ? '🟨' : '🟪';
  const bar = block.repeat(n0) + '⬛'.repeat(Math.max(0, Core.QUEUE_SIZE - n0));
  const status = n0 >= Core.QUEUE_SIZE ? 'full — ready check incoming!' : n0 === 0 ? 'be the first to join' : `${Core.QUEUE_SIZE - n0} spot${Core.QUEUE_SIZE - n0 === 1 ? '' : 's'} left`;

  const leftFor = (r) => r.perTeam * 2 - q.filter((e) => e.role === r.id).length;

  const info = [
    cfg.open ? [def.fillMinTier ? `${def.fill.label} is ${cap(def.fillMinTier)}+ only` : null,
      'when it fills, everyone gets a DM and a ready check'].filter(Boolean).join(' · ').replace(/^w/, 'W') : null,
    pending ? `⏳ ${pending} lobby${pending > 1 ? 'ies' : ''} in ready check` : null,
    live ? `⚔️ ${live} match${live > 1 ? 'es' : ''} live` : null,
    cfg.open && Queue.nextSessionText(cfg.schedule) ? `📅 ${Queue.nextSessionText(cfg.schedule)}` : null,
    def.hasMaps ? `🗺️ ${Core.mapsOf(gid, game).map((x) => x.replace(/^[^:]+: /, '')).join(', ')}` : null,
  ].filter(Boolean).map((l) => `-# ${l}`).join('\n');

  const joinButtons = def.roles.length
    // A role is greyed out once all its spots are taken (e.g. 2 tops in League)
    ? [...def.roles.map((r) => { const full = leftFor(r) <= 0; const tot = r.perTeam * 2; return new ButtonBuilder().setCustomId(`ih:join:${game}:${r.id}`).setLabel(cfg.open ? `${r.label} ${tot - leftFor(r)}/${tot}` : r.label).setEmoji(r.emoji).setStyle(full ? ButtonStyle.Secondary : ButtonStyle.Primary).setDisabled(full); }),
      new ButtonBuilder().setCustomId(`ih:join:${game}:fill`).setLabel(def.fill.label).setEmoji(def.fill.emoji).setStyle(ButtonStyle.Primary)]
    : [new ButtonBuilder().setCustomId(`ih:join:${game}:any`).setLabel('Join Queue').setEmoji('➕').setStyle(ButtonStyle.Primary)];
  if (!cfg.open) joinButtons.forEach((btn) => btn.setDisabled(true));
  joinButtons.push(new ButtonBuilder().setCustomId(`ih:duobtn:${game}`).setLabel('Duo').setEmoji('👯').setStyle(ButtonStyle.Secondary));

  const n = q.length;
  const accent = !cfg.open ? colors.muted : n >= Core.QUEUE_SIZE ? 0x22c55e : n >= Core.QUEUE_SIZE - 2 ? 0xf2c94c : def.color; // grey → game colour → gold (almost full) → green (full)
  const container = new ContainerBuilder().setAccentColor(accent);
  if (hasAsset(`logo-${game}.png`)) {
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(`attachment://logo-${game}.png`)));
  } else container.addTextDisplayComponents(new TextDisplayBuilder().setContent(header));
  container.addSeparatorComponents(sep());
  if (cfg.open) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### 👥 Queue · ${n}/${Core.QUEUE_SIZE}\n${bar}  **${status}**${groups.length ? `\n\n${groups[0]}` : ''}`.slice(0, 2000)));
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
      new ButtonBuilder().setCustomId('ih:hub').setLabel('My Inhouse').setEmoji('🏠').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('cp:prefs').setLabel('My Preferences').setEmoji('🎛️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`ih:manage:${game}`).setLabel('Manage Queue').setEmoji('⚙️').setStyle(ButtonStyle.Secondary),
    ));

  return { components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** 🔥 One small line that makes the panel feel alive: hottest streak, bounties, last result. */
function hypeLine(gid, game) {
  const bits = [];
  const st = Core.statsOf(gid, game);
  const hot = Object.entries(st).filter(([id, x]) => !Legacy.isLegacyKey(id) && !Core.isDummy(id) && !Members.hasLeft(gid, id) && (x?.streak ?? 0) >= 3).sort((a, b) => b[1].streak - a[1].streak)[0];
  if (hot) bits.push(`🔥 <@${hot[0]}> is on a ${hot[1].streak}-win streak`);
  try { const b = require('./shop').placedBounties(gid).length; if (b) bits.push(`💰 ${b} bount${b === 1 ? 'y' : 'ies'} out`); } catch { /* market off */ }
  const last = Object.values(Core.ih(gid).matches).filter((m) => m.game === game && m.status === 'done' && !m.test && m.winner).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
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
  const cfg = Core.gameCfg(gid, game);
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
  const cfg = Core.gameCfg(gid, game);
  cfg.gifKey = payload._gifKey; cfg.gifAttachId = att.id; store.save();
}
const noMeta = (p) => { const { _gifKey, ...rest } = p; return rest; };

// ── Staff control panel (opened privately with ⚙️ Manage Queue) ──
/** Make test dummies (one per role in `roles`, null = no role) with random mid ranks. Returns their ids. */
function makeDummies(gid, game, roles) {
  const data = Core.ih(gid);
  const busy = new Set([
    ...Object.values(data.queues ?? {}).flat().map((e) => e.userId),
    ...Object.values(data.ready ?? {}).flatMap((rc) => rc.entries.map((e) => e.userId)),
    ...Object.values(data.matches).filter((m) => m.status === 'live').flatMap((m) => m.teams.flat().map((p) => p.userId)),
  ]);
  const any = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const out = [];
  for (let n = 1; n <= 99 && out.length < roles.length; n++) {
    const id = Core.dummyId(n);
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
  const data = Core.ih(gid);
  const prof = Core.profileOf(gid, i.user.id, game);
  if (!prof) return fail(i, `Register for ${def.name} first (📝 Register on the queue panel) — the test match uses your profile.`);
  if (!Core.gameCfg(gid, game).queueChannelId) return fail(i, `Set up ${def.name} first with \`/inhouse setup\`.`);
  if (Object.values(data.matches).some((m) => m.status === 'live' && Results.inMatch(m, i.user.id))) return fail(i, 'You\'re already in a live match — finish or cancel it first (⚙️ Staff Settings → Cancel Match).');
  await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  data.queues[game] = Core.queueOf(gid, game).filter((e) => e.userId !== i.user.id);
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
  Core.log(i.client, gid, `🧪 <@${i.user.id}> started a ${Core.gTag(game)} test match with ${dummies.length} bots`);
  const m = await Matches.createMatch(i.client, gid, game, entries, null).catch((err) => { console.error('[inhouse] test match', err); return null; });
  await refreshPanel(i.client, gid, game).catch(() => {});
  if (!m) return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('Couldn\'t start the test match — check the console for errors.')] }).catch(() => {});
  return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🧪 Test Match #${m.id} Started`)
    .setDescription(`You + ${dummies.length} bots${myRole ? ` · you're **${Core.roleLabel(game, myRole)}**` : ''}. Head to <#${m.channels.lobby}>.\n-# Bots act on their own: captains, ${game === 'lol' ? 'the draft' : 'the map veto'}, and they follow your winner vote. Nothing counts for stats. Clean up with 🧹 Remove Test Bots.`)] }).catch(() => {});
}

/** 🧹 Remove all test bots + cancel test matches. */
async function cleanTests(client, gid, byUser) {
  const data = Core.ih(gid);
  for (const g of Object.keys(GAMES)) data.queues[g] = Core.queueOf(gid, g).filter((e) => !Core.isDummy(e.userId));
  for (const [pid, rc] of Object.entries(data.ready)) {
    const dummies = rc.entries.filter((e) => Core.isDummy(e.userId)).map((e) => e.userId);
    if (dummies.length) await Queue.failReadyCheck(client, gid, pid, dummies, 'were test dummies');
  }
  let cancelled = 0;
  for (const m of Object.values(data.matches).filter((x) => x.status === 'live' && x.test)) { await Results.cancelMatch(client, gid, m, byUser); cancelled++; }
  Results.removeIdleDummies(gid);
  for (const g of Object.keys(GAMES)) await refreshPanel(client, gid, g);
  Core.log(client, gid, `🧪 <@${byUser}> removed all test dummies${cancelled ? ` and cancelled ${cancelled} test match(es)` : ''}`);
  return cancelled;
}

async function managePanel(i, gid, game) {
  const def = GAMES[game];
  const cfg = Core.gameCfg(gid, game);
  const q = Core.queueOf(gid, game);
  const pending = Core.pendingFor(gid, game);
  const live = Core.liveFor(gid, game);
  const lines = [
    `**Status:** ${cfg.open ? '🟢 Open' : '🔒 Closed'}`,
    `**In queue:** ${q.length} / ${Core.QUEUE_SIZE}`,
    `**Ready checks running:** ${pending.length}`,
    `**Live matches:** ${live.length ? live.map((m) => `[#${m.id}](https://discord.com/channels/${gid}/${m.channels.lobby})`).join(', ') : 'none'}`,
  ];
  const next = Queue.nextSessionText(cfg.schedule);
  if (next) lines.push(`**Schedule:** ${next}`);
  if (q.length) lines.push('', '**Queue ranks** (only staff see these):', ...q.map((e) => {
    const prof = Core.profileOf(gid, e.userId, game);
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
    (() => { const n = Object.values(Core.ih(gid).duoPending ?? {}).filter((x) => x.game === game).length;
      return new ButtonBuilder().setCustomId(`ih:mduos:${game}`).setLabel(`Duo Requests${n ? ` (${n})` : ''}`).setEmoji('👯').setStyle(n ? ButtonStyle.Success : ButtonStyle.Secondary); })(),
  ), new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ih:mtest:${game}`).setLabel('Test Match (You + Bots)').setEmoji('🧪').setStyle(ButtonStyle.Success),
    ...(game === 'lol' ? [new ButtonBuilder().setCustomId(`ih:mdraft:${game}`).setLabel('Test Draft').setEmoji('🎯').setStyle(ButtonStyle.Success)] : []),
    new ButtonBuilder().setCustomId(`ih:mtestclean:${game}`).setLabel('Remove Test Bots').setEmoji('🧹').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`ih:msplit:${game}`).setLabel(`Split a Duo${Duo.duosOf(gid, game).length ? ` (${Duo.duosOf(gid, game).length})` : ''}`).setEmoji('✂️').setStyle(ButtonStyle.Secondary).setDisabled(!Duo.duosOf(gid, game).length),
  )];
  const everyone = [...q.map((x) => ({ ...x, where: 'queue' })), ...pending.flatMap((rc) => rc.entries.map((x) => ({ ...x, where: 'ready check' })))].slice(0, 25);
  if (everyone.length) {
    const members = await Promise.all(everyone.map((x) => i.guild.members.fetch(x.userId).catch(() => null)));
    const roleName = (r) => (r === 'fill' ? def.fill.label : Core.roleDef(game, r)?.label ?? 'Player');
    const menu = new StringSelectMenuBuilder().setCustomId(`ih:mkick:${game}`).setPlaceholder('👢 Dequeue a player…')
      .addOptions(everyone.map((x, n) => ({
        label: (members[n]?.displayName ?? x.userId).slice(0, 100),
        value: x.userId,
        description: `${x.role ? roleName(x.role) : 'Player'} • ${rankText(game, Core.profileOf(gid, x.userId, game), x.role && x.role !== 'fill' ? x.role : undefined)} • in ${x.where}`.slice(0, 100),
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

function refreshPanel(client, gid, game) { return Core.serial(`panel:${gid}:${game}`, () => refreshPanelNow(client, gid, game)); }
async function refreshPanelNow(client, gid, game) {
  const cfg = Core.gameCfg(gid, game);
  if (!cfg.queueChannelId || !cfg.panelMessageId) return;
  const ch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  if (!ch) return;
  const Dc = require('../../util/dc');
  let lastErr = null;
  const tryEdit = (p) => ch.messages.edit(cfg.panelMessageId, noMeta(p)).catch((err) => { lastErr = err; return null; });
  let payload = await panelPayload(client, gid, game);
  let edited = await tryEdit(payload);
  if (!edited && payload.attachments && !Dc.isTransient(lastErr)) { // the kept GIF is gone (message replaced?) → upload it again
    payload = await panelPayload(client, gid, game, true);
    edited = await tryEdit(payload);
  }
  if (edited) { rememberGif(gid, game, payload, edited); cfg.panelUpdatedAt = Date.now(); delete cfg.panelBroken; return; }
  // 2.0: a Discord hiccup or a missing permission must never post a second queue panel
  if (Dc.isTransient(lastErr)) return;
  if (Dc.isDenied(lastErr)) { cfg.panelBroken = { at: Date.now(), reason: 'no permission to edit it' }; store.save(); return; }
  // Old-style panel (or deleted) → replace it with a new one
  await ch.messages.delete(cfg.panelMessageId).catch(() => {});
  payload = await panelPayload(client, gid, game, true);
  const msg = await ch.send(noMeta(payload)).catch(() => null);
  if (msg) { cfg.panelMessageId = msg.id; rememberGif(gid, game, payload, msg); store.save(); }
}

Object.assign(module.exports, {
  panelMessage, hypeLine, panelClient, gifFor, panelPayload, rememberGif, noMeta, makeDummies, quickTest, cleanTests, managePanel, updatePanel, refreshPanel, refreshPanelNow,
});
