// Team Recruitment: Team Formation (private draft rosters), the joint team announcement and team onboarding.
//
//   • Managers build permanent teams by hand: name, Competitive or Community, players, roles, captains, substitutes.
//     Nothing is generated. Rank, season peak, trial games and observations are shown to help, never to decide.
//   • Drafts are private: nobody is told when they are added, removed or moved, or when a team is renamed.
//   • Warnings: someone on two teams (blocked), Competitive-only applicants on a Community Team without their agreement
//     (blocked), withdrawn players (blocked), missing roles, no captain, small teams.
//   • Publish (Recruitment Admins): roles and channels first (safe to retry: never duplicates), welcome messages,
//     and only when every team is ready, the joint announcement + private messages to everyone else.

const { ChannelType, PermissionFlagsBits: P, OverwriteType, ButtonStyle, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder } = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { BANNER } = require('../../util/brand');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');

const Manage = () => require('./manage');
const Apply = () => require('./apply');
const Sessions = () => require('./sessions');

const d = (ms, f = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
const publishing = new Set(); // campaign ids being published right now

// ── Data ─────────────────────────────────────────────────────
function newTeam(c, { name, track, by }) {
  c.counters ??= { session: 0, team: 0 };
  const id = `t${++c.counters.team}`;
  c.teams[id] = { id, name: U.fit(name, 40), track, members: [], createdAt: Date.now(), by };
  return c.teams[id];
}
/** Put a player on a team (moving them off any other team: never on two). */
function assign(c, uid, tid) {
  let from = null;
  for (const t of Object.values(c.teams)) {
    const k = t.members.findIndex((m) => m.uid === uid);
    if (k >= 0 && t.id !== tid) { from = t; t.members.splice(k, 1); }
  }
  const t = c.teams[tid];
  if (!t.members.some((m) => m.uid === uid)) {
    const a = c.apps[uid];
    t.members.push({ uid, role: a?.primary ?? null, captain: false, sub: false, agreed: false });
  }
  return from;
}
const unassigned = (c) => S.activeApps(c).filter((a) => !S.teamOf(c, a.uid));

/** Problems with one team: [{ level: 'block' | 'warn', text }] */
function teamIssues(c, t) {
  const out = [];
  const g = GAMES[c.game];
  if (!t.members.length) out.push({ level: 'block', text: 'No players yet' });
  for (const m of t.members) {
    const a = c.apps[m.uid];
    if (!a) { out.push({ level: 'block', text: 'A player is no longer an applicant' }); continue; }
    if (a.status === 'withdrawn') out.push({ level: 'block', text: `${a.name} has withdrawn` });
    if (t.track === 'community' && a.track === 'competitive' && !m.agreed) out.push({ level: 'block', text: `${a.name} only applied for Competitive Teams (mark "Agreed to Community" once they said yes)` });
    if (t.track === 'competitive' && a.track === 'community') out.push({ level: 'warn', text: `${a.name} applied for Community Teams only` });
    for (const o of Object.values(c.teams)) if (o.id !== t.id && o.members.some((x) => x.uid === m.uid)) out.push({ level: 'block', text: `${a.name} is also on ${o.name}` });
  }
  const starters = t.members.filter((m) => !m.sub);
  if (t.members.length && starters.length < g.teamSize) out.push({ level: 'warn', text: `${starters.length}/${g.teamSize} starting players` });
  const roles = new Set(starters.map((m) => m.role));
  const missing = (g.needsRoles ?? []).filter((r) => !roles.has(r));
  if (t.members.length && missing.length) out.push({ level: 'warn', text: `No ${missing.map((r) => roleLabel(c.game, r)).join(', ')}` });
  if (t.members.length && !t.members.some((m) => m.captain)) out.push({ level: 'warn', text: 'No captain' });
  return out;
}
function allIssues(c) {
  const teams = Object.values(c.teams);
  const out = [];
  if (!teams.length) out.push({ level: 'block', text: 'There are no teams yet' });
  const names = new Map();
  for (const t of teams) {
    const k = t.name.trim().toLowerCase();
    if (names.has(k)) out.push({ level: 'block', text: `Two teams are called "${t.name}"` });
    names.set(k, t);
    for (const x of teamIssues(c, t)) out.push({ ...x, text: `${t.name}: ${x.text}` });
  }
  return out.filter((x, k, arr) => arr.findIndex((y) => y.text === x.text) === k);
}

// ── Screens ──────────────────────────────────────────────────
function overviewScreen(i, c, top) {
  const teams = Object.values(c.teams);
  const un = unassigned(c);
  const lines = [];
  if (top) lines.push(top, '');
  if (c.announcement?.publishedAt) lines.push(`🏁 **Teams announced ${d(c.announcement.publishedAt, 'f')}.** Rosters are kept for the records.`, '');
  else lines.push('🔒 **Private.** Applicants are never told about drafts: build, move and rename freely. Everything is revealed together in the joint announcement.', '');
  if (!teams.length) lines.push('No teams yet. Create one with **New Team**.');
  for (const t of teams) {
    const issues = teamIssues(c, t);
    const block = issues.filter((x) => x.level === 'block').length;
    const warn = issues.filter((x) => x.level === 'warn').length;
    lines.push(`${S.TRACKS[t.track].emoji} **${t.name}** · ${S.TRACKS[t.track].short} · ${t.members.filter((m) => !m.sub).length}+${t.members.filter((m) => m.sub).length} players${block ? ` · ⛔ ${block}` : ''}${warn ? ` · ⚠️ ${warn}` : ''}${t.provisioned ? ' · ✅ channels ready' : t.error ? ' · ⚠️ setup failed' : ''}`);
  }
  lines.push('', `**Not on a team:** ${un.length} (🤝 ${un.filter((a) => a.direct).length} direct Community candidates · 🔀 ${un.filter((a) => a.track === 'both').length} open to both)`);
  const done = Boolean(c.announcement?.publishedAt);
  return U.screen(U.note(`🧩 Team Formation · ${GAMES[c.game].short} · ${c.name}${c.test ? ' (TEST)' : ''}`, lines, 'info', 'Rank matters, but you decide. Nothing here is generated.'), [
    teams.length ? U.menu(`to:topen:${c.id}`, 'Open a team', teams.slice(0, 25).map((t) => ({ label: t.name, value: t.id, emoji: S.TRACKS[t.track].emoji, description: `${S.TRACKS[t.track].short} · ${t.members.length} players` }))) : null,
    U.buttons([[`to:tnew:${c.id}`, 'New Team', '➕', ButtonStyle.Success, done], [`to:tun:${c.id}:0`, 'Unassigned Applicants', '🧍', ButtonStyle.Secondary], [`to:tann:${c.id}`, done ? 'Announcement & Channels' : 'Review & Announce', '📣', ButtonStyle.Primary], [`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

function playerLine(c, uid, m) {
  const a = c.apps[uid];
  if (!a) return '• (removed applicant)';
  const played = S.trialsOf(c, uid).filter((x) => x.done).length;
  const link = GAMES[c.game].links(a.account ?? {})[0];
  return `${m?.captain ? '⭐ ' : ''}${m?.sub ? '🔁 ' : ''}**${a.name}**${m ? ` · ${roleLabel(c.game, m.role)}` : ''} · ${S.shortRank(a.current)} (peak ${S.shortRank(a.peak)}) · prefers ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)} · ${S.TRACKS[a.track]?.emoji}${played ? ` · ${played} trial${played > 1 ? 's' : ''}` : ''}${a.rec ? ` · ${S.REC[a.rec].emoji}` : ''}${link ? ` · [${link.label}](${link.url})` : ''}`;
}

function teamScreen(i, c, t, top) {
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${S.TRACKS[t.track].emoji} **${S.TRACKS[t.track].label}**`, '');
  const order = (m) => (m.sub ? 100 : 0) + Math.max(0, GAMES[c.game].roles.findIndex((r) => r.id === m.role));
  const members = [...t.members].sort((a, b) => order(a) - order(b));
  lines.push(members.length ? members.map((m) => playerLine(c, m.uid, m)).join('\n') : '*No players yet. Add some below.*');
  const issues = teamIssues(c, t);
  if (issues.length) lines.push('', ...issues.map((x) => `${x.level === 'block' ? '⛔' : '⚠️'} ${x.text}`));
  const locked = Boolean(c.announcement?.publishedAt);
  const pool = unassigned(c).sort((a, b) => {
    const fit = (x) => (t.track === 'competitive' ? (x.rec === 'competitive' || x.rec === 'ready' ? 2 : 0) + (S.wantsCompetitive(x) ? 1 : 0) : (x.direct ? 3 : 0) + (x.rec === 'community' ? 2 : 0) + (S.wantsCommunity(x) ? 1 : -5));
    return fit(b) - fit(a) || (b.current?.score ?? -1) - (a.current?.score ?? -1);
  });
  return U.screen(U.card({ title: `🧩 ${t.name}`, lines, note: `Private draft${locked ? ' (announced: locked)' : ''} · ⭐ captain · 🔁 substitute` }), [
    !locked && pool.length ? U.menu(`to:tadd:${c.id}:${t.id}`, 'Add players (not on a team yet)', pool.slice(0, 25).map((a) => ({
      label: a.name, value: a.uid, emoji: t.track === 'community' && a.track === 'competitive' ? '⚠️' : S.TRACKS[a.track].emoji,
      description: `${S.shortRank(a.current)} · peak ${S.shortRank(a.peak)} · ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)}${a.rec ? ` · ${S.REC[a.rec].label}` : ''}${a.direct ? ' · direct pick' : ''}`,
    })), { min: 0, max: Math.min(10, pool.length) }) : null,
    t.members.length ? U.menu(`to:tmem:${c.id}:${t.id}`, 'Change a player (role, captain, substitute, move, remove)', t.members.slice(0, 25).map((m) => ({ label: c.apps[m.uid]?.name ?? m.uid, value: m.uid, description: `${roleLabel(c.game, m.role)}${m.captain ? ' · captain' : ''}${m.sub ? ' · substitute' : ''}` }))) : null,
    U.buttons([[`to:tedit:${c.id}:${t.id}`, 'Name & Type', '✏️', ButtonStyle.Secondary, locked], [`to:tdel:${c.id}:${t.id}`, 'Delete Team', null, ButtonStyle.Danger, locked], [`to:tf:${c.id}`, 'All Teams', null, ButtonStyle.Secondary]]),
  ]);
}

function memberScreen(i, c, t, uid, top) {
  const m = t.members.find((x) => x.uid === uid);
  const a = c.apps[uid];
  if (!m || !a) return teamScreen(i, c, t, '⚠️ That player is no longer on this team.');
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(playerLine(c, uid, m));
  const trials = S.trialsOf(c, uid);
  if (trials.length) lines.push('', `**Trial games:** ${trials.map((x) => `#${x.session.no}G${x.game.no} ${Manage().slotLabel(c, x.slot)}${x.done ? '✓' : '○'}`).join(' · ')}`);
  if (a.notes?.length) lines.push('', '**Latest observations**', ...a.notes.slice(-3).reverse().map((n) => `> ${U.fit(n.text, 180)} · <@${n.by}>`));
  if (t.track === 'community' && a.track === 'competitive') lines.push('', m.agreed ? '✅ Agreed to join a Community Team.' : '⛔ Applied for Competitive Teams only. Ask them first, then mark **Agreed to Community**.');
  const others = Object.values(c.teams).filter((x) => x.id !== t.id);
  const locked = Boolean(c.announcement?.publishedAt);
  return U.screen(U.card({ title: `👤 ${a.name} · ${t.name}`, lines, note: 'Private: the player is not told about any of this until the announcement.' }), [
    U.menu(`to:trole:${c.id}:${t.id}:${uid}`, 'Role on this team', GAMES[c.game].roles.map((r) => ({ label: r.label, value: r.id, default: m.role === r.id })), { disabled: locked }),
    others.length && !locked ? U.menu(`to:tmove:${c.id}:${t.id}:${uid}`, 'Move to another team', others.slice(0, 25).map((x) => ({ label: x.name, value: x.id, emoji: S.TRACKS[x.track].emoji }))) : null,
    U.buttons([
      [`to:tcap:${c.id}:${t.id}:${uid}`, m.captain ? 'Not Captain' : 'Make Captain', '⭐', ButtonStyle.Secondary, locked],
      [`to:tsub:${c.id}:${t.id}:${uid}`, m.sub ? 'Make Starter' : 'Make Substitute', '🔁', ButtonStyle.Secondary, locked],
      ...(t.track === 'community' && a.track === 'competitive' ? [[`to:tagree:${c.id}:${t.id}:${uid}`, m.agreed ? 'Not Agreed Yet' : 'Agreed to Community', '🤝', ButtonStyle.Secondary, locked]] : []),
      [`to:trem:${c.id}:${t.id}:${uid}`, 'Remove From Team', null, ButtonStyle.Danger, locked],
      [`to:t:${c.id}:${t.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

function unassignedScreen(i, c, page = 0) {
  const groups = [
    ['🤝 Direct Community candidates', (a) => a.direct],
    ['✅ Ready for Team Formation', (a) => !a.direct && a.rec === 'ready'],
    ['🏆 Consider for Competitive', (a) => !a.direct && a.rec === 'competitive'],
    ['🤝 Consider for Community', (a) => !a.direct && a.rec === 'community'],
    ['🔍 Others', (a) => !a.direct && !['ready', 'competitive', 'community'].includes(a.rec)],
  ];
  const list = unassigned(c).sort((a, b) => (b.current?.score ?? -1) - (a.current?.score ?? -1));
  const rows = [];
  for (const [title, f] of groups) { const xs = list.filter(f); if (xs.length) { rows.push(`**${title} (${xs.length})**`); for (const a of xs) rows.push(playerLine(c, a.uid)); } }
  const PER = 18;
  const pages = Math.max(1, Math.ceil(rows.length / PER));
  page = Math.max(0, Math.min(page, pages - 1));
  return U.screen(U.note(`🧍 Not on a Team · ${list.length}`, rows.length ? rows.slice(page * PER, (page + 1) * PER) : ['Everyone is on a team.'], 'info', `Page ${page + 1}/${pages} · 🔀 open to both · 🏆 competitive only · 🤝 community only`), [
    U.buttons([[`to:tun:${c.id}:${page - 1}`, 'Previous', '◀️', ButtonStyle.Secondary, page <= 0], [`to:tun:${c.id}:${page + 1}`, 'Next', '▶️', ButtonStyle.Secondary, page >= pages - 1], [`to:tf:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Announcement ─────────────────────────────────────────────
const DEFAULT_INTRO = (c) => `Thank you to everyone who applied for ${GAMES[c.game].name} teams this round. It was great to see so many of you at the tryouts. Here are the teams!`;
const DEFAULT_OUTRO = 'Team members: your private team channels are ready. Say hi to your teammates and captain! Not on a team this time? Check your DMs, and keep joining our inhouses and events.';
/**
 * The joint announcement as one or more messages (Discord allows 4000 characters of text per message, so many big
 * teams are split over a few messages; the first has the banner and the thank-you, the last the closing words).
 */
function announcementMessages(gid, c, { preview = false } = {}) {
  const g = GAMES[c.game];
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const users = preview || c.test ? [] : Object.values(c.teams).flatMap((t) => t.members.map((m) => m.uid)).filter((u) => !S.isFake(u));
  const order = (t) => (t.track === 'competitive' ? 0 : 1);
  const blocks = [];
  for (const t of Object.values(c.teams).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name))) {
    const role = (m) => Math.max(0, g.roles.findIndex((r) => r.id === m.role));
    const starters = t.members.filter((m) => !m.sub).sort((a, b) => role(a) - role(b));
    const subs = t.members.filter((m) => m.sub);
    const who = (m) => (S.isFake(m.uid) || preview ? `**${c.apps[m.uid]?.name ?? m.uid}**` : `<@${m.uid}>`);
    const lines = [`### ${S.TRACKS[t.track].emoji} ${t.name} · ${S.TRACKS[t.track].short} Team`];
    for (const m of starters) lines.push(`\`${roleLabel(c.game, m.role).padEnd(9)}\` ${who(m)}${m.captain ? ' ⭐ Captain' : ''}`);
    if (subs.length) lines.push(`-# Substitute${subs.length > 1 ? 's' : ''}: ${subs.map((m) => `${who(m)}${m.captain ? ' ⭐' : ''}`).join(', ')}`);
    blocks.push(U.fit(lines.join('\n'), 1500));
  }
  const head = `# 🎉 Meet the ${g.name} Teams${c.test ? ' (TEST)' : ''}\n**${c.name}**\n${U.fit(c.announcement?.intro || DEFAULT_INTRO(c), 1200)}`;
  const tail = `${U.fit(c.announcement?.outro || DEFAULT_OUTRO, 1000)}${preview ? '\n-# PREVIEW · only you can see this. Names show as text here; the real post mentions the players.' : ''}`;
  const boxes = [];
  let box = null; let used = 0;
  const open = (first) => {
    box = new ContainerBuilder().setAccentColor(colors.primary);
    if (first) box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BANNER)));
    boxes.push(box); used = 0;
  };
  open(true);
  box.addTextDisplayComponents(new TextDisplayBuilder().setContent(head)); used += head.length;
  for (const b of blocks) {
    if (used + b.length > 3700) open(false);
    else box.addSeparatorComponents(sep());
    box.addTextDisplayComponents(new TextDisplayBuilder().setContent(b)); used += b.length;
  }
  if (used + tail.length > 3900) open(false); else box.addSeparatorComponents(sep());
  box.addTextDisplayComponents(new TextDisplayBuilder().setContent(tail));
  return boxes.map((x) => ({ components: [x], flags: MessageFlags.IsComponentsV2 | (preview ? MessageFlags.Ephemeral : 0), allowedMentions: { users: users.slice(0, 100) } }));
}
const announcementMessage = (gid, c, o) => announcementMessages(gid, c, o)[0];

function announceScreen(i, c, top) {
  const issues = allIssues(c);
  const blocks = issues.filter((x) => x.level === 'block');
  const done = Boolean(c.announcement?.publishedAt);
  const failed = Object.values(c.teams).filter((t) => t.error && !t.provisioned);
  const lines = [];
  if (top) lines.push(top, '');
  if (done) {
    lines.push(`🏁 **Published ${d(c.announcement.publishedAt, 'f')}**${c.announcement.channelId ? ` in <#${c.announcement.channelId}>` : ''}.`);
    for (const t of Object.values(c.teams)) lines.push(`${t.provisioned ? '✅' : '⚠️'} ${t.name}${t.textId ? ` · <#${t.textId}>` : ''}${t.voiceId ? ` · <#${t.voiceId}>` : ''}${t.roleId ? ` · <@&${t.roleId}>` : ''}${t.error ? ` · ${t.error}` : ''}`);
  } else {
    lines.push(`**${Object.keys(c.teams).length} teams** · ${Object.values(c.teams).reduce((n, t) => n + t.members.length, 0)} players · ${unassigned(c).length} applicants not placed`);
    lines.push('', blocks.length ? '⛔ **Fix these before publishing:**' : '✅ **Ready to publish.**');
    lines.push(...issues.slice(0, 15).map((x) => `${x.level === 'block' ? '⛔' : '⚠️'} ${x.text}`));
    if (failed.length) lines.push('', `⚠️ Last try: channels for ${failed.map((t) => t.name).join(', ')} couldn't be set up. Fix the problem, then publish again: finished teams are reused, never duplicated.`);
    lines.push('', `**Publishing will:** create (or reuse) a role, a private text channel and a voice channel for each team${S.settings(i.guildId).teamCategoryId ? ` in <#${S.settings(i.guildId).teamCategoryId}>` : ''}, give players their role, post a welcome in each team channel, then post the announcement ${c.test ? 'in the managers\' channel (test round: never in public)' : S.settings(i.guildId).announceChannelId ? `in <#${S.settings(i.guildId).announceChannelId}>` : '(⛔ set the announcement channel in 🧰 Setup first)'} and send everyone else a private message.`);
  }
  const admin = S.isAdmin(i);
  const noChannel = !c.test && !S.settings(i.guildId).announceChannelId;
  return U.screen(U.note(`📣 Joint Team Announcement · ${GAMES[c.game].short}`, lines, done ? 'good' : blocks.length ? 'warn' : 'info', admin ? 'Publishing is final: it asks once more before it starts.' : 'Only Recruitment Admins can publish.'), [
    U.buttons([[`to:tprev:${c.id}`, 'Preview Announcement', '👁️', ButtonStyle.Secondary], [`to:ttext:${c.id}`, 'Edit Text', '✏️', ButtonStyle.Secondary, done],
      done ? [`to:tretry:${c.id}`, 'Retry Team Channels', '🔧', ButtonStyle.Secondary, !Object.values(c.teams).some((t) => !t.provisioned)] : [`to:tpubask:${c.id}`, 'Publish Teams', '📣', ButtonStyle.Success, !admin || blocks.length > 0 || noChannel],
      [`to:tf:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Team onboarding (roles + channels), safe to run again ────
const channelName = (gid, c, t) => {
  const pattern = S.settings(gid).teamNaming ?? '{game}-{team}';
  const slug = (x) => String(x).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${c.test ? 'test-' : ''}${pattern.replace('{game}', GAMES[c.game].short.toLowerCase()).replace('{team}', slug(t.name))}`.slice(0, 90);
};
async function provisionTeam(client, gid, c, t, guild) {
  const st = S.settings(gid);
  const name = channelName(gid, c, t);
  const roleName = `${c.test ? '[TEST] ' : ''}${GAMES[c.game].short} ${t.name}`.slice(0, 90);
  const track = (kind, id) => { if (c.test && id) (c.testArtifacts ??= []).push({ kind, id }); };
  // 1) role: the one we made before, or one with the same name, or a new one
  let role = t.roleId ? (guild.roles.cache?.get?.(t.roleId) ?? await guild.roles.fetch?.(t.roleId).catch(() => null)) : null;
  if (!role) role = guild.roles.cache?.find?.((r) => r.name === roleName) ?? null;
  if (!role) { role = await guild.roles.create({ name: roleName, mentionable: false, reason: `Team Recruitment: ${c.name}` }); track('role', role.id); }
  t.roleId = role.id;
  store.save();
  const managers = [st.adminRoleId, st.managerRoleId, st.gameRoles?.[c.game], store.guild(gid).board?.roleId].filter(Boolean);
  const ow = [
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
    { id: client.user.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.Connect, P.ManageChannels, P.MoveMembers] },
    { id: role.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.Connect, P.Speak, P.UseVAD, P.AttachFiles, P.EmbedLinks] },
    ...[...new Set(managers)].map((id) => ({ id, type: OverwriteType.Role, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.Connect, P.Speak, P.MoveMembers] })),
  ];
  // 2) text + voice: the ones we made before (if they still exist), or new ones
  let text = await Sessions().fetchCh(client, t.textId);
  if (!text) { text = await guild.channels.create({ name, type: ChannelType.GuildText, parent: st.teamCategoryId ?? undefined, permissionOverwrites: ow, reason: `Team Recruitment: ${c.name}` }); track('channel', text.id); }
  t.textId = text.id;
  store.save();
  let voice = await Sessions().fetchCh(client, t.voiceId);
  if (!voice) { voice = await guild.channels.create({ name: `🔊 ${c.test ? 'Test ' : ''}${GAMES[c.game].short} ${t.name}`.slice(0, 90), type: ChannelType.GuildVoice, parent: st.teamCategoryId ?? undefined, permissionOverwrites: ow, reason: `Team Recruitment: ${c.name}` }); track('channel', voice.id); }
  t.voiceId = voice.id;
  store.save();
  // 3) give players the role (people who left the server are listed, not fatal)
  t.missing = [];
  for (const m of t.members) {
    if (S.isFake(m.uid)) continue;
    const ok = await guild.members.addRole({ user: m.uid, role: role.id }).then(() => true).catch(() => false);
    if (!ok) t.missing.push(m.uid);
  }
  // 4) welcome message, once
  if (!t.welcomed) {
    const g = GAMES[c.game];
    const roster = t.members.map((m) => `${roleLabel(c.game, m.role)} · ${S.isFake(m.uid) ? `**${c.apps[m.uid]?.name}**` : `<@${m.uid}>`}${m.captain ? ' ⭐ Captain' : ''}${m.sub ? ' (substitute)' : ''}`);
    const ping = t.members.filter((m) => !S.isFake(m.uid)).map((m) => m.uid);
    await text.send({ content: c.test ? undefined : `<@&${role.id}>`, allowedMentions: c.test ? { parse: [] } : { roles: [role.id], users: ping },
      embeds: [U.card({ title: `👋 Welcome to ${t.name}!${c.test ? ' (TEST)' : ''}`, lines: [`Your new ${S.TRACKS[t.track].short} Team for **${g.name}**.`, '', ...roster, '', `This channel and <#${voice.id}> are only for your team and the Tryout Managers.${t.members.some((m) => m.captain) ? ' Your captain organises practice times: agree on a first one this week!' : ' Agree on a first practice time this week!'}`], note: c.name })] });
    t.welcomed = true;
  }
  t.provisioned = true;
  t.error = null;
  store.save();
}

/** Publish: onboarding for every team first; the announcement only goes out when all teams are ready. */
async function publish(client, gid, c, i) {
  if (publishing.has(c.id)) return { error: 'Already publishing. Wait a moment.' };
  publishing.add(c.id);
  try {
    if (allIssues(c).some((x) => x.level === 'block')) return { error: 'There are still ⛔ problems to fix.' };
    const guild = await client.guilds.fetch(gid).catch(() => null);
    if (!guild) return { error: 'I can\'t see the server.' };
    const failed = [];
    for (const t of Object.values(c.teams)) {
      if (t.provisioned && t.welcomed) continue;
      try { await provisionTeam(client, gid, c, t, guild); } catch (err) {
        t.provisioned = false;
        t.error = /Missing Permissions|50013/.test(String(err?.message ?? err?.code)) ? 'missing Manage Roles / Manage Channels permission (or my role is too low)' : U.fit(String(err?.message ?? err), 100);
        failed.push(t);
        store.save();
      }
    }
    if (failed.length) return { failed };
    if (c.announcement?.publishedAt) return { already: true };
    // the announcement
    const channelId = c.test ? (S.settings(gid).staffChannelId ?? store.guild(gid).panels?.tryouts?.channelId ?? i?.channelId) : S.settings(gid).announceChannelId;
    const ch = await Sessions().fetchCh(client, channelId);
    if (!ch?.send) return { error: 'I can\'t post in the announcement channel. Check 🧰 Setup and my permissions there. The team channels are ready; publishing again only posts the announcement.' };
    const ids = [];
    for (const part of announcementMessages(gid, c)) {
      const msg = await ch.send(part).catch(() => null);
      if (!msg) {
        for (const id of ids) await ch.messages?.delete(id).catch(() => {}); // never leave half an announcement
        return { error: 'Discord didn\'t accept the announcement. The team channels are ready; try Publish again.' };
      }
      ids.push(msg.id);
    }
    c.announcement = { ...(c.announcement ?? {}), publishedAt: Date.now(), channelId: ch.id, messageId: ids[0], messageIds: ids };
    c.status = 'completed';
    store.save();
    // private updates: placed players, and everyone else (respectfully)
    let dms = 0;
    for (const a of S.activeApps(c)) {
      const t = S.teamOf(c, a.uid);
      a.outcome = t ? 'placed' : 'notplaced';
      let text;
      if (t) text = `🎉 You're on **${t.name}** (${S.TRACKS[t.track].short} Team)! Your team channel: <#${t.textId}>.`;
      else if (a.rec === 'further') text = 'Thank you for applying! Your placement is still being discussed: the Tryout Managers will get back to you personally.';
      else text = `Thank you for applying and for your time at the tryouts. We couldn't offer you a spot on a team this round. We'd love to see you at our inhouses and events, and in the next recruitment round!`;
      S.addUpdate(a, text.replace(/\*\*/g, ''));
      const res = await Apply().dmUser(client, a.uid, { embeds: [U.card({ title: `${t ? '🎉' : '💜'} ${GAMES[c.game].name} Team Recruitment${c.test ? ' (TEST)' : ''}`, kind: t ? 'good' : 'info', lines: [text], note: c.name })] });
      if (res === 'sent') dms++;
    }
    S.history(c, i?.user?.id ?? 'bot', 'published the teams');
    store.save();
    Apply().refreshPanel(client, gid);
    Manage().refreshStaffPanel(client, gid);
    return { ok: true, dms, channelId: ch.id };
  } finally { publishing.delete(c.id); }
}

// ── Buttons ──────────────────────────────────────────────────
async function onButton(i, parts) {
  const [, action, cid, tid, uid] = parts;
  const gid = i.guildId;
  const r = Manage().guard(i, cid);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  const locked = Boolean(c.announcement?.publishedAt);
  if (action === 'tf') return U.show(i, overviewScreen(i, c));
  if (action === 'tun') return U.show(i, unassignedScreen(i, c, Number(tid) || 0));
  if (action === 'tnew') return locked ? U.show(i, overviewScreen(i, c, '⚠️ The teams are already announced.')) : i.showModal(teamModal(c));
  if (action === 'topen') return U.show(i, teamScreen(i, c, c.teams[i.values?.[0]] ?? Object.values(c.teams)[0]));
  if (action === 'tann') return U.show(i, announceScreen(i, c));
  if (action === 'tprev') {
    const [first, ...more] = announcementMessages(gid, c, { preview: true });
    await U.show(i, first, { fresh: true });
    for (const m of more) await i.followUp(m).catch(() => {});
    return null;
  }
  if (action === 'ttext') return i.showModal(U.modal(`to:m:ttext:${c.id}`, 'Announcement text', [
    U.textField('intro', 'Opening (thank-you)', { long: true, max: 1200, value: c.announcement?.intro || DEFAULT_INTRO(c) }),
    U.textField('outro', 'Closing (how to find team channels)', { long: true, max: 1000, value: c.announcement?.outro || DEFAULT_OUTRO }),
  ]));
  if (action === 'tpubask') {
    if (!S.isAdmin(i)) return U.show(i, announceScreen(i, c, '⚠️ Only Recruitment Admins can publish.'));
    const blocks = allIssues(c).filter((x) => x.level === 'block');
    if (blocks.length) return U.show(i, announceScreen(i, c, '⛔ Fix the problems first.'));
    const n = Object.values(c.teams).reduce((k, t) => k + t.members.length, 0);
    return U.say(i, '📣 Publish the Final Teams?', [`This creates roles and channels for **${Object.keys(c.teams).length} teams**, gives **${n} players** their role, posts the joint announcement${c.test ? ' (test: in the managers\' channel)' : ''} and messages **${unassigned(c).length}** applicants who weren't placed.`, '', 'This is final and can\'t be undone from here.'], 'warn',
      [U.buttons([[`to:tpubyes:${c.id}`, 'Yes, Publish', '📣', ButtonStyle.Success], [`to:tann:${c.id}`, 'Not Yet', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'tpubyes' || action === 'tretry') {
    if (!S.isAdmin(i)) return U.show(i, announceScreen(i, c, '⚠️ Only Recruitment Admins can publish.'));
    await i.deferUpdate?.().catch(() => {});
    const res = await publish(i.client, gid, c, i);
    if (res.error) return U.show(i, announceScreen(i, c, `⚠️ ${res.error}`));
    if (res.failed) return U.show(i, announceScreen(i, c, `⚠️ Not published yet: ${res.failed.map((t) => `**${t.name}** (${t.error})`).join(', ')}. Nobody was told anything. Fix it and press Publish again: teams that are ready are reused, never duplicated.`));
    if (res.already) return U.show(i, announceScreen(i, c, '🔧 Team channels checked and fixed.'));
    return U.show(i, announceScreen(i, c, `🎉 **Published!** The announcement is in <#${res.channelId}>, every team has its role and channels, and ${res.dms} private message${res.dms === 1 ? '' : 's'} went out.`));
  }
  const t = c.teams[tid];
  if (!t) return U.show(i, overviewScreen(i, c, '⚠️ That team no longer exists.'));
  if (action === 't') return U.show(i, teamScreen(i, c, t));
  if (action === 'tedit') return i.showModal(teamModal(c, t));
  if (action === 'tmem') return U.show(i, memberScreen(i, c, t, i.values?.[0]));
  if (locked) return U.show(i, teamScreen(i, c, t, '⚠️ The teams are announced: rosters are locked.'));
  if (action === 'tdel') return U.say(i, `Delete ${t.name}?`, `Its ${t.members.length} players go back to "not on a team". Nobody is told.`, 'warn', [U.buttons([[`to:tdelyes:${c.id}:${t.id}`, 'Delete Team', null, ButtonStyle.Danger], [`to:t:${c.id}:${t.id}`, 'Keep', null, ButtonStyle.Secondary]])]);
  if (action === 'tdelyes') { delete c.teams[t.id]; store.save(); return U.show(i, overviewScreen(i, c, `🗑️ ${t.name} deleted (draft only, nobody was told).`)); }
  if (action === 'tadd') {
    const added = [];
    for (const u of i.values ?? []) if (c.apps[u] && c.apps[u].status !== 'withdrawn') { assign(c, u, t.id); added.push(c.apps[u].name); }
    store.save();
    return U.show(i, teamScreen(i, c, t, added.length ? `➕ Added ${added.join(', ')} (private).` : null));
  }
  const m = t.members.find((x) => x.uid === uid);
  if (!m) return U.show(i, teamScreen(i, c, t, '⚠️ That player is no longer on this team.'));
  if (action === 'trole') { m.role = i.values?.[0] ?? m.role; store.save(); return U.show(i, memberScreen(i, c, t, uid, '✅ Role saved.')); }
  if (action === 'tcap') { m.captain = !m.captain; store.save(); return U.show(i, memberScreen(i, c, t, uid, m.captain ? '⭐ Captain.' : 'No longer captain.')); }
  if (action === 'tsub') { m.sub = !m.sub; store.save(); return U.show(i, memberScreen(i, c, t, uid, m.sub ? '🔁 Substitute.' : 'Starting player.')); }
  if (action === 'tagree') { m.agreed = !m.agreed; store.save(); return U.show(i, memberScreen(i, c, t, uid, m.agreed ? '🤝 Marked: they agreed to a Community Team.' : 'Agreement removed.')); }
  if (action === 'trem') { t.members = t.members.filter((x) => x.uid !== uid); store.save(); return U.show(i, teamScreen(i, c, t, `➖ ${c.apps[uid]?.name ?? 'Player'} removed (private).`)); }
  if (action === 'tmove') {
    const to = c.teams[i.values?.[0]];
    if (!to) return U.show(i, memberScreen(i, c, t, uid, '⚠️ That team no longer exists.'));
    const keep = { ...m };
    assign(c, uid, to.id);
    Object.assign(to.members.find((x) => x.uid === uid), { role: keep.role, sub: keep.sub, agreed: keep.agreed });
    store.save();
    return U.show(i, teamScreen(i, c, to, `↪️ ${c.apps[uid]?.name} moved from ${t.name} (private).`));
  }
  return null;
}
function teamModal(c, t) {
  return U.modal(t ? `to:m:tedit:${c.id}:${t.id}` : `to:m:tnew:${c.id}`, t ? `Edit ${U.fit(t.name, 30)}` : 'New Team', [
    U.textField('name', 'Team name', { value: t?.name, max: 40, placeholder: 'e.g. NTNUI Blue', hint: 'Temporary names are fine: nobody sees drafts' }),
    U.selectField('track', 'Type', ['competitive', 'community'].filter((x) => c.tracks.includes(x) || t?.track === x).map((x) => ({ label: S.TRACKS[x].label, value: x, emoji: S.TRACKS[x].emoji, description: S.TRACKS[x].blurb })), { selected: [t?.track ?? c.tracks[0]] }),
  ]);
}
async function onModal(i, parts) {
  const [, , kind, cid, tid] = parts;
  const r = Manage().guard(i, cid);
  if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (c.announcement?.publishedAt && kind !== 'ttext') return U.show(i, overviewScreen(i, c, '⚠️ The teams are already announced.'));
  if (kind === 'tnew') {
    const name = U.text(i, 'name');
    if (Object.values(c.teams).some((x) => x.name.toLowerCase() === name.toLowerCase())) return U.show(i, overviewScreen(i, c, `⚠️ There is already a team called "${name}".`));
    const t = newTeam(c, { name, track: U.picks(i, 'track')[0] ?? c.tracks[0], by: i.user.id });
    store.save();
    return U.show(i, teamScreen(i, c, t, '✅ Team created (private draft). Add players below.'));
  }
  if (kind === 'tedit') {
    const t = c.teams[tid];
    if (!t) return U.show(i, overviewScreen(i, c));
    const name = U.text(i, 'name');
    if (Object.values(c.teams).some((x) => x.id !== t.id && x.name.toLowerCase() === name.toLowerCase())) return U.show(i, teamScreen(i, c, t, `⚠️ There is already a team called "${name}".`));
    t.name = U.fit(name, 40);
    t.track = U.picks(i, 'track')[0] ?? t.track;
    store.save();
    return U.show(i, teamScreen(i, c, t, '✅ Saved (private).'));
  }
  if (kind === 'ttext') {
    if (c.announcement?.publishedAt) return U.show(i, announceScreen(i, c, '⚠️ Already published.'));
    c.announcement = { ...(c.announcement ?? {}), intro: U.text(i, 'intro'), outro: U.text(i, 'outro') };
    store.save();
    return U.show(i, announceScreen(i, c, '✅ Text saved. Check it with Preview.'));
  }
  return null;
}

module.exports = { newTeam, assign, unassigned, teamIssues, allIssues, overviewScreen, teamScreen, memberScreen, unassignedScreen, announcementMessage, announcementMessages, announceScreen, provisionTeam, publish, channelName, onButton, onModal, DEFAULT_INTRO, DEFAULT_OUTRO };
