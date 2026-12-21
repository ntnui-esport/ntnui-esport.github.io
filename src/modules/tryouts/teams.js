// Team Recruitment: Team Formation (private draft rosters), the joint team announcement and team onboarding.
//
//   • Managers build permanent teams by hand: name, Competitive or Community, players, roles, captains, substitutes.
//     Nothing is generated. Rank, season peak, trial games and observations are shown to help, never to decide.
//   • Drafts are private: nobody is told when they are added, removed or moved, or when a team is renamed.
//   • Warnings: someone on two teams (blocked), Competitive-only applicants on a Community Team without their agreement
//     (blocked), withdrawn players (blocked), missing roles, no captain, small teams.
//   • Publish (Recruitment Admins): roles and channels first (safe to retry: never duplicates), welcome messages,
//     and only when every team is ready, the joint announcement + private messages to everyone else.

const { ChannelType, PermissionFlagsBits: P, OverwriteType, ButtonStyle, ActionRowBuilder, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder } = require('discord.js');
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
const Pub = () => require('./publish');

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
  // free days: only players who told us; a team with no shared day will struggle to practise
  const told = starters.map((m) => c.apps[m.uid]?.days).filter((x) => Array.isArray(x) && x.length);
  if (told.length >= 2 && !S.DAYS.some(([id]) => told.every((x) => x.includes(id)))) out.push({ level: 'warn', text: 'No free day that all starting players share' });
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
    teams.length ? U.pagedMenu(i, `to:topen:${c.id}`, 'Open a team', teams.map((t) => ({ label: t.name, value: t.id, emoji: S.TRACKS[t.track].emoji, description: `${S.TRACKS[t.track].short} · ${t.members.length} players` }))) : null,
    U.buttons([[`to:tnew:${c.id}`, 'New Team', '➕', ButtonStyle.Success, done], [`to:tun:${c.id}:0`, 'Unassigned Applicants', '🧍', ButtonStyle.Secondary], [`to:tann:${c.id}`, done ? 'Announcement & Channels' : 'Review & Announce', '📣', ButtonStyle.Primary], [`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary], U.dash(`${c.id}/teams`, 'Board View (website)')]),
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
  const links = Pub().LINK_KINDS.filter((k) => t.linked?.[k]);
  if (links.length) lines.push('', `🔗 **Reuses this team's existing** ${links.map((k) => (k === 'role' ? `<@&${t.roleId}>` : `<#${t[Pub().LINK_FIELD[k]]}>`)).join(' · ')}`);
  const issues = teamIssues(c, t);
  if (issues.length) lines.push('', ...issues.map((x) => `${x.level === 'block' ? '⛔' : '⚠️'} ${x.text}`));
  const locked = Pub().rosterLocked(c);
  const pool = unassigned(c).sort((a, b) => {
    const fit = (x) => (t.track === 'competitive' ? (x.rec === 'competitive' || x.rec === 'ready' ? 2 : 0) + (S.wantsCompetitive(x) ? 1 : 0) : (x.direct ? 3 : 0) + (x.rec === 'community' ? 2 : 0) + (S.wantsCommunity(x) ? 1 : -5));
    return fit(b) - fit(a) || (b.current?.score ?? -1) - (a.current?.score ?? -1);
  });
  return U.screen(U.card({ title: `🧩 ${t.name}`, lines, note: `Private draft${locked ? ' (announced: locked)' : ''} · ⭐ captain · 🔁 substitute` }), [
    !locked && pool.length ? U.pagedMenu(i, `to:tadd:${c.id}:${t.id}`, 'Add players (not on a team yet)', pool.map((a) => ({
      label: a.name, value: a.uid, emoji: t.track === 'community' && a.track === 'competitive' ? '⚠️' : S.TRACKS[a.track].emoji,
      description: `${S.shortRank(a.current)} · peak ${S.shortRank(a.peak)} · ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)}${a.rec ? ` · ${S.REC[a.rec].label}` : ''}${a.direct ? ' · direct pick' : ''}`,
    })), { min: 0, max: Math.min(10, pool.length) }) : null,
    t.members.length ? U.pagedMenu(i, `to:tmem:${c.id}:${t.id}`, 'Change a player (role, captain, substitute, move, remove)', t.members.map((m) => ({ label: c.apps[m.uid]?.name ?? m.uid, value: m.uid, description: `${roleLabel(c.game, m.role)}${m.captain ? ' · captain' : ''}${m.sub ? ' · substitute' : ''}` }))) : null,
    U.buttons([[`to:tedit:${c.id}:${t.id}`, 'Name & Type', '✏️', ButtonStyle.Secondary, locked], [`to:tlink:${c.id}:${t.id}`, 'Link Existing', '🔗', ButtonStyle.Secondary, locked || t.opened], [`to:tdel:${c.id}:${t.id}`, 'Delete Team', null, ButtonStyle.Danger, locked], [`to:tf:${c.id}`, 'All Teams', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Linking an existing team's category, channels and role ──
const LINK_HELP = {
  category: 'Its own category (named after the team)', text: 'A private team chat inside it', voice: 'A private team voice channel inside it', role: `A team role`,
};
function linkLines(c, t) {
  const P2 = Pub();
  return P2.LINK_KINDS.map((k) => {
    const id = t[P2.LINK_FIELD[k]];
    const shown = id ? (k === 'role' ? `<@&${id}>` : `<#${id}>`) : null;
    return `**${P2.LINK_LABEL[k][0].toUpperCase()}${P2.LINK_LABEL[k].slice(1)}:** ${t.linked?.[k] ? `🔗 ${shown} (existing, reused as it is)` : shown ? `${shown} (made by the bot, still hidden)` : `will be made: ${LINK_HELP[k].toLowerCase()}`}`;
  });
}
function linkScreen(i, c, t, top) {
  const lines = [];
  if (top) lines.push(top, '');
  lines.push('When the teams are published, each team gets its **own private category** with a team chat and voice channel inside, and a team role. Only the team and the staff can see them, and only from the announcement on.', '',
    '**Already have this team on the server?** Link its existing category, channels and role here: they are reused instead of duplicated, nobody already in them loses access, and they are never deleted by the bot. New players get the role at the announcement.', '',
    ...linkLines(c, t));
  const P2 = Pub();
  const menu = (k) => new ActionRowBuilder().addComponents(k === 'role'
    ? new RoleSelectMenuBuilder().setCustomId(`to:tlinkset:${c.id}:${t.id}:role`).setPlaceholder('Link an existing team role')
    : new ChannelSelectMenuBuilder().setCustomId(`to:tlinkset:${c.id}:${t.id}:${k}`).setPlaceholder(`Link an existing ${P2.LINK_LABEL[k]}`).setChannelTypes(P2.LINK_TYPE[k]));
  const linked = P2.LINK_KINDS.filter((k) => t.linked?.[k]);
  return U.screen(U.note(`🔗 ${t.name} · Category, Channels & Role`, lines, 'info', 'Only Recruitment Admins can link. Unlinking never deletes anything.'), [
    ...P2.LINK_KINDS.map(menu),
    U.buttons([...(linked.length ? [[`to:tunlink:${c.id}:${t.id}`, 'Unlink All', null, ButtonStyle.Secondary]] : []), [`to:t:${c.id}:${t.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}
/** Check and save a link. → error text or null */
const setLink = (i, c, t, kind, id) => setLinkCore(i.client, i.guildId, i.user.id, c, t, kind, id);
/** Link an existing category/channel/role to a team (shared by Discord and the website). → error text or null */
async function setLinkCore(client, gid, by, c, t, kind, id) {
  const P2 = Pub();
  if (!P2.LINK_KINDS.includes(kind) || !id) return 'Pick something first.';
  const field = P2.LINK_FIELD[kind];
  for (const x of Object.values(c.teams)) if (x.id !== t.id && x[field] === id) return `That ${P2.LINK_LABEL[kind]} already belongs to ${x.name} in this round.`;
  const st = S.settings(gid);
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (kind === 'role') {
    const staff = [st.adminRoleId, st.managerRoleId, ...Object.values(st.gameRoles ?? {}), store.guild(gid).board?.roleId].filter(Boolean);
    if (id === gid) return '@everyone can\'t be a team role.';
    if (staff.includes(id)) return 'That is a staff role (board, admin or Tryout Manager). Pick the team\'s own role.';
    const role = guild?.roles?.cache?.get?.(id) ?? await guild?.roles?.fetch?.(id).catch(() => null);
    if (!role) return 'I can\'t find that role.';
    if (role.managed) return 'That role belongs to a bot or integration. Pick the team\'s own role.';
    if (role.permissions?.has?.(P.Administrator) || role.permissions?.has?.(P.ManageGuild) || role.permissions?.has?.(P.ManageRoles)) return 'That role has admin permissions. A team role must be an ordinary role.';
  } else {
    const ch = await Sessions().fetchCh(client, id);
    if (!ch) return `I can't find that ${P2.LINK_LABEL[kind]} (or I can't see it: give me View Channel there).`;
    if (ch.type !== P2.LINK_TYPE[kind]) return `That isn't a ${P2.LINK_LABEL[kind]}.`;
  }
  // a hidden, never-revealed thing the bot made for this team earlier is replaced by the link: remove it
  const old = t[field];
  if (old && old !== id && !t.linked?.[kind] && !t.opened) {
    if (kind === 'role') await guild?.roles?.delete?.(old, 'Team Recruitment: replaced by a linked role').catch(() => {});
    else { const ch = await Sessions().fetchCh(client, old); await ch?.delete?.('Team Recruitment: replaced by a linked channel').catch(() => {}); }
  }
  t[field] = id;
  (t.linked ??= {})[kind] = true;
  if (kind === 'text') t.welcomeId = null;
  S.history(c, by, `linked an existing ${P2.LINK_LABEL[kind]} to ${t.name}`);
  store.save();
  return null;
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
  const locked = Pub().rosterLocked(c);
  return U.screen(U.card({ title: `👤 ${a.name} · ${t.name}`, lines, note: 'Private: the player is not told about any of this until the announcement.' }), [
    U.menu(`to:trole:${c.id}:${t.id}:${uid}`, 'Role on this team', GAMES[c.game].roles.map((r) => ({ label: r.label, value: r.id, default: m.role === r.id })), { disabled: locked }),
    others.length && !locked ? U.pagedMenu(i, `to:tmove:${c.id}:${t.id}:${uid}`, 'Move to another team', others.map((x) => ({ label: x.name, value: x.id, emoji: S.TRACKS[x.track].emoji }))) : null,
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
  const users = preview || (c.test && !c.testReal) ? [] : Object.values(c.teams).flatMap((t) => t.members.map((m) => m.uid)).filter((u) => S.reachable(c, u));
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
  Pub().adoptLegacy(c);
  const issues = allIssues(c);
  const blocks = issues.filter((x) => x.level === 'block');
  const done = Boolean(c.announcement?.publishedAt);
  const p = c.publication;
  const busy = Pub().isRunning(c);
  const stuck = Pub().interrupted(c);
  const unresolved = Pub().unresolvedOf(c);
  const lines = [];
  if (top) lines.push(top, '');
  if (busy) lines.push(`⏳ **Publishing right now** (started by ${p?.by && p.by !== 'bot' ? `<@${p.by}>` : 'the bot'} ${d(p?.startedAt, 'R')}): ${p?.step ?? 'working'}. Rosters are locked until it's finished.`, '');
  else if (stuck) lines.push(`⚠️ **Publishing stopped half-way** (${p.step ?? p.status}). Press **Resume Publishing**: it continues where it stopped and never posts or sends anything twice.`, '');
  if (done) {
    lines.push(`🏁 **Published ${d(c.announcement.publishedAt, 'f')}**${c.announcement.channelId ? ` in <#${c.announcement.channelId}>` : ''}.`);
    for (const t of Object.values(c.teams)) {
      const open = unresolved.filter((x) => x.t.id === t.id).length;
      lines.push(`${t.opened && !open ? '✅' : '⚠️'} ${t.name}${t.categoryId ? ` · <#${t.categoryId}>` : ''}${t.textId ? ` · <#${t.textId}>` : ''}${t.voiceId ? ` · <#${t.voiceId}>` : ''}${t.roleId ? ` · <@&${t.roleId}>` : ''}${open ? ` · ${open} without their role` : ''}`);
    }
    if (unresolved.length) lines.push('', `⚠️ **${unresolved.length} player${unresolved.length > 1 ? 's' : ''} didn't get their team role.** Open **Role Assignments** to see why and retry.`);
    if (p?.errors?.length) lines.push('', ...p.errors.slice(0, 6).map((x) => `⚠️ ${x}`));
  } else {
    lines.push(`**${Object.keys(c.teams).length} teams** · ${Object.values(c.teams).reduce((n, t) => n + t.members.length, 0)} players · ${unassigned(c).length} applicants not placed`);
    lines.push('', blocks.length ? '⛔ **Fix these before publishing:**' : '✅ **Ready to publish.**');
    lines.push(...U.capLines(issues.map((x) => `${x.level === 'block' ? '⛔' : '⚠️'} ${x.text}`), 15, (n) => `-# … and **${n} more** to check (fix the ones above first; the list updates).`));
    if (p?.status === 'failed' && p.errors?.length) lines.push('', '**Last try stopped before anything was revealed:**', ...p.errors.slice(0, 8).map((x) => `⚠️ ${x}`), '-# Fix it and press Publish again: prepared roles and channels are reused, never duplicated.');
    lines.push('', `**Publishing will:** 1) check my permissions, the channels and every player, 2) prepare each team's own private category with a team chat, voice channel and role (or reuse the ones linked with 🔗 Link Existing), hidden until the announcement, 3) check every team is ready, and only then 4) post the announcement ${c.test ? 'in the managers\' channel (test round: never in public)' : S.settings(i.guildId).announceChannelId ? `in <#${S.settings(i.guildId).announceChannelId}>` : '(⛔ set the announcement channel in 🧰 Setup first)'}, open the team channels, give players their role, welcome each team and message everyone else privately.`);
  }
  const admin = S.isAdmin(i);
  const noChannel = !c.test && !S.settings(i.guildId).announceChannelId;
  const canStop = admin && p && ['preflight', 'preparing', 'ready'].includes(p.status) && !busy;
  return U.screen(U.note(`📣 Joint Team Announcement · ${GAMES[c.game].short}`, lines, done && !unresolved.length ? 'good' : blocks.length || stuck ? 'warn' : 'info', admin ? 'Publishing asks once more before it starts. Nothing is revealed until every team is ready.' : 'Only Recruitment Admins can publish.'), [
    U.buttons([[`to:tprev:${c.id}`, 'Preview Announcement', '👁️', ButtonStyle.Secondary], [`to:tdmprev:${c.id}`, 'Preview Player Messages', '✉️', ButtonStyle.Secondary], [`to:ttext:${c.id}`, 'Edit Text', '✏️', ButtonStyle.Secondary, done || Pub().rosterLocked(c)],
      done ? [`to:tretry:${c.id}`, 'Check & Fix Team Channels', '🔧', ButtonStyle.Secondary, !admin || busy]
        : stuck ? [`to:tpubyes:${c.id}`, 'Resume Publishing', '▶️', ButtonStyle.Success, !admin]
          : [`to:tpubask:${c.id}`, 'Publish Teams', '📣', ButtonStyle.Success, !admin || busy || blocks.length > 0 || noChannel],
      done ? null : [`to:cl:${c.id}`, 'Before Announcing', '✅', ButtonStyle.Secondary],
      [`to:tf:${c.id}`, 'Back', null, ButtonStyle.Secondary]].filter(Boolean)),
    done || canStop ? U.buttons([
      ...(done ? [[`to:tra:${c.id}`, `Role Assignments${unresolved.length ? ` (${unresolved.length})` : ''}`, '🧾', unresolved.length ? ButtonStyle.Primary : ButtonStyle.Secondary]] : []),
      ...(canStop ? [[`to:tpubstop:${c.id}`, 'Stop & Unlock Rosters', '✋', ButtonStyle.Danger]] : [])]) : null,
  ]);
}

/** What each applicant will get in their DMs when the teams are published (private observations are never included). */
function playerMessagesPreview(c) {
  const groups = { placed: [], pending: [], notplaced: [] };
  for (const a of S.activeApps(c)) {
    const t = S.teamOf(c, a.uid);
    groups[a.outcome && c.announcement?.publishedAt ? a.outcome : t ? 'placed' : (a.decision === 'pending' || a.rec === 'further') ? 'pending' : 'notplaced'].push(a);
  }
  const sample = Object.values(c.teams).find((t) => t.members.length);
  const fake = sample ? { ...sample, textId: sample.textId ?? '0' } : { name: 'Example Team', track: 'competitive', textId: '0' };
  const lines = [
    `**🎉 Placed on a team (${groups.placed.length})**`, `> ${Pub().resultText(c, {}, fake).replace(/<#0>/, '#team-chat')}`, '',
    `**⏳ Still being decided (${groups.pending.length})**`, '-# Applicants marked "decision pending" or "needs another look".', `> ${Pub().resultText(c, { outcome: 'pending' }, null)}`, '',
    `**💜 Not placed this round (${groups.notplaced.length})**`, `> ${Pub().resultText(c, { outcome: 'notplaced' }, null)}`,
  ];
  if (groups.pending.length) lines.push('', `Still being decided (${groups.pending.length}): ${U.nameList(groups.pending.map((a) => a.name), 900)}`);
  return U.screen(U.note(`✉️ Player Messages · ${GAMES[c.game].short}`, lines, 'info', 'PREVIEW · only you can see this. Sent privately once, when the teams are published. Notes and observations are never included.'));
}

/** Admin overview: players who didn't get their team role, why, and retry (one, or all). */
function assignScreen(i, c, top) {
  Pub().adoptLegacy(c);
  const list = Pub().unresolvedOf(c);
  const lines = [];
  if (top) lines.push(top, '');
  if (!list.length) lines.push('✅ Every player has their team role.');
  else {
    lines.push(`**${list.length} player${list.length > 1 ? 's' : ''} without their team role:**`);
    for (const x of list.slice(0, 30)) lines.push(`• ${S.userLabel(c.apps[x.uid] ?? { uid: x.uid, name: x.uid })} · ${x.t.name} · ${Pub().WHY[x.status] ?? x.status}`);
    if (list.length > 30) lines.push(`-# …and ${list.length - 30} more (pick from the list to see them all)`);
    const kinds = new Set(list.map((x) => x.status));
    lines.push('');
    if (kinds.has('hierarchy')) lines.push('🪜 **Fix:** Server Settings → Roles → drag the bot\'s role above the team roles, then Retry All.');
    if (kinds.has('permission')) lines.push('🔒 **Fix:** give the bot the Manage Roles permission, then Retry All.');
    if (kinds.has('left')) lines.push('🚪 Players who left can\'t get a role. Retry after they rejoin, or **Dismiss** them here (the roster is kept).');
    if (kinds.has('temporary') || kinds.has('error') || kinds.has('pending')) lines.push('🔁 Temporary problems usually work on **Retry All**.');
  }
  const admin = S.isAdmin(i);
  const opts = list.map((x) => ({ label: `${c.apps[x.uid]?.name ?? x.uid} · ${x.t.name}`, value: x.uid, description: U.fit((Pub().WHY[x.status] ?? x.status).replace(/^\S+ /, ''), 100) }));
  return U.screen(U.note(`🧾 Role Assignments · ${GAMES[c.game].short} · ${c.name}`, lines, list.length ? 'warn' : 'good', 'Private to Recruitment Admins and managers. Nothing here is posted.'), [
    list.length && admin ? U.pagedMenu(i, `to:traone:${c.id}`, 'Retry or dismiss one player', opts) : null,
    U.buttons([[`to:traall:${c.id}`, 'Retry All', '🔁', ButtonStyle.Primary, !admin || !list.length || Pub().isRunning(c)], [`to:tann:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Team channels ────────────────────────────────────────────
// Publishing (hidden preparation, checks, then the reveal) lives in publish.js.
const channelName = (gid, c, t) => {
  const pattern = S.settings(gid).teamNaming ?? '{game}-{team}';
  const slug = (x) => String(x).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${c.test ? 'test-' : ''}${pattern.replace('{game}', GAMES[c.game].short.toLowerCase()).replace('{team}', slug(t.name))}`.slice(0, 90);
};

// ── Buttons ──────────────────────────────────────────────────
const LOCKED_MSG = (c) => (c.announcement?.publishedAt ? '⚠️ The teams are announced: rosters are locked.' : '🔒 Rosters are locked while the teams are being published. Wait until it\'s finished (or an admin stops it on the announcement screen).');
function resultLine(res) {
  if (res.busy) return `⏳ Publishing is already running (started ${d(res.busy.since, 'R')} by ${res.busy.by === 'bot' ? 'the bot' : `<@${res.busy.by}>`}). Wait for it to finish.`;
  if (res.failed) return `⚠️ Not published yet: ${res.failed.map((t) => `**${t.name}** (${t.error})`).join(', ')}. Nobody was told anything and nothing is visible. Fix it and press Publish again: prepared teams are reused, never duplicated.`;
  if (res.errors) return `⚠️ Not published yet. Nothing was revealed.\n${res.errors.slice(0, 8).map((x) => `• ${x}`).join('\n')}`;
  const left = res.unresolved?.length ?? 0;
  if (res.repaired) return `🔧 Team channels and roles checked.${left ? ` ⚠️ ${left} player${left > 1 ? 's' : ''} still without their role: see Role Assignments.` : ' Everyone has their role.'}`;
  return `🎉 **Published!** The announcement is in <#${res.channelId}>, the team channels are open, and ${res.dms} private message${res.dms === 1 ? '' : 's'} went out.${left ? ` ⚠️ ${left} player${left > 1 ? 's' : ''} didn't get their role: open **Role Assignments**.` : ''}${res.problems?.length ? `\n${res.problems.map((x) => `⚠️ ${x}`).join('\n')}` : ''}`;
}

async function onButton(i, parts) {
  const [, action, cid, tid, uid] = parts;
  const gid = i.guildId;
  const r = Manage().guard(i, cid);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  const done = Boolean(c.announcement?.publishedAt);
  const locked = Pub().rosterLocked(c);
  if (action === 'tf') return U.show(i, overviewScreen(i, c));
  if (action === 'tun') return U.show(i, unassignedScreen(i, c, Number(tid) || 0));
  if (action === 'tnew') return locked ? U.show(i, overviewScreen(i, c, LOCKED_MSG(c))) : i.showModal(teamModal(c));
  if (action === 'topen') {
    if (U.turnPage(i)) return U.show(i, overviewScreen(i, c));
    const t = c.teams[U.picked(i)[0]];
    return t ? U.show(i, teamScreen(i, c, t)) : U.show(i, overviewScreen(i, c, '⚠️ That team no longer exists.'));
  }
  if (action === 'tann') return U.show(i, announceScreen(i, c));
  if (action === 'tra') return U.show(i, assignScreen(i, c));
  if (action === 'tprev') {
    const [first, ...more] = announcementMessages(gid, c, { preview: true });
    await U.show(i, first, { fresh: true });
    for (const m of more) await i.followUp(m).catch(() => {});
    return null;
  }
  if (action === 'tdmprev') return U.show(i, playerMessagesPreview(c), { fresh: true });
  if (action === 'ttext') {
    if (locked) return U.show(i, announceScreen(i, c, LOCKED_MSG(c)));
    return i.showModal(U.modal(`to:m:ttext:${c.id}`, 'Announcement text', [
      U.textField('intro', 'Opening (thank-you)', { long: true, max: 1200, value: c.announcement?.intro || DEFAULT_INTRO(c) }),
      U.textField('outro', 'Closing (how to find team channels)', { long: true, max: 1000, value: c.announcement?.outro || DEFAULT_OUTRO }),
    ]));
  }
  // everything below changes Discord or the rosters: checked again here, whatever screen the button came from
  if (['tpubask', 'tpubyes', 'tretry', 'tpubstop', 'traall', 'traone', 'tradis', 'traretry'].includes(action) && !S.isAdmin(i)) return U.show(i, announceScreen(i, c, '⚠️ Only Recruitment Admins can publish or fix team roles.'));
  if (action === 'tpubask') {
    if (done) return U.show(i, announceScreen(i, c, '🏁 Already published.'));
    if (Pub().isRunning(c)) return U.show(i, announceScreen(i, c, resultLine({ busy: Pub()._running.get(c.id) })));
    const blocks = allIssues(c).filter((x) => x.level === 'block');
    if (blocks.length) return U.show(i, announceScreen(i, c, '⛔ Fix the problems first.'));
    const n = Object.values(c.teams).reduce((k, t) => k + t.members.length, 0);
    const open = require('./insights').checklist(gid, c).filter((x) => !x.ok);
    return U.say(i, '📣 Publish the Final Teams?', [...(open.length ? [`⬜ **${open.length} reminder${open.length === 1 ? '' : 's'} from the Before Announcing checklist:** ${open.map((x) => x.text).join(' · ')}`, ''] : ['✅ Before Announcing checklist: everything looks ready.', '']), `I'll check everything first and prepare **${Object.keys(c.teams).length} teams** in secret. Only when every team is ready do I post the joint announcement${c.test ? ' (test: in the managers\' channel)' : ''}, give **${n} players** their role, open the team channels and message **${unassigned(c).length}** applicants who weren't placed.`, '', 'Rosters are locked while this runs. Once the announcement is out it can\'t be undone from here.'], 'warn',
      [U.buttons([[`to:tpubyes:${c.id}`, 'Yes, Publish', '📣', ButtonStyle.Success], [`to:cl:${c.id}`, 'Open the Checklist', '✅', ButtonStyle.Secondary], [`to:tann:${c.id}`, 'Not Yet', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'tpubyes' || action === 'tretry') {
    if (action === 'tpubyes' && !done && !Pub().interrupted(c) && allIssues(c).some((x) => x.level === 'block')) return U.show(i, announceScreen(i, c, '⛔ Fix the problems first.'));
    await i.deferUpdate?.().catch(() => {});
    const res = await Pub().run(i.client, gid, c, { by: i.user.id, i });
    return U.show(i, announceScreen(i, c, resultLine(res)));
  }
  if (action === 'tpubstop') {
    const ok = Pub().cancel(c);
    return U.show(i, announceScreen(i, c, ok ? '✋ Stopped before anything was revealed. Rosters are unlocked; the hidden roles and channels are kept and reused next time.' : '⚠️ It can\'t be stopped now (it\'s running, or the announcement is already out).'));
  }
  if (action === 'traall' || action === 'traone' || action === 'traretry' || action === 'tradis') {
    if (!done) return U.show(i, announceScreen(i, c, '⚠️ The teams aren\'t published yet.'));
    if (action === 'traone') {
      if (U.turnPage(i)) return U.show(i, assignScreen(i, c));
      const who = U.picked(i)[0];
      const x = Pub().unresolvedOf(c).find((y) => y.uid === who);
      if (!x) return U.show(i, assignScreen(i, c, '✅ That player is already sorted.'));
      return U.say(i, `🧾 ${c.apps[who]?.name ?? who} · ${x.t.name}`, [Pub().WHY[x.status] ?? x.status, x.why ? `-# Discord said: ${U.fit(x.why, 150)}` : null].filter(Boolean), 'info',
        [U.buttons([[`to:traretry:${c.id}:${x.t.id}:${who}`, 'Retry', '🔁', ButtonStyle.Primary], [`to:tradis:${c.id}:${x.t.id}:${who}`, 'Dismiss', null, ButtonStyle.Secondary], [`to:tra:${c.id}`, 'Back', null, ButtonStyle.Secondary]])]);
    }
    if (action === 'tradis') {
      const t = c.teams[tid];
      if (t?.assign?.[uid]) { t.assign[uid].dismissed = Date.now(); S.history(c, i.user.id, `dismissed a role assignment for ${c.apps[uid]?.name ?? uid}`); store.save(); }
      return U.show(i, assignScreen(i, c, '🙈 Dismissed. They stay on the roster, without the role.'));
    }
    if (Pub().isRunning(c)) return U.show(i, assignScreen(i, c, '⏳ Already working on it. Wait a moment.'));
    await i.deferUpdate?.().catch(() => {});
    const res = await Pub().run(i.client, gid, c, { by: i.user.id, i, only: action === 'traretry' ? [uid] : null });
    return U.show(i, assignScreen(i, c, resultLine(res)));
  }
  const t = c.teams[tid];
  if (!t) return U.show(i, overviewScreen(i, c, '⚠️ That team no longer exists.'));
  if (action === 't') return U.show(i, teamScreen(i, c, t));
  if (action === 'tlink' || action === 'tlinkset' || action === 'tunlink') {
    if (action === 'tlink') return U.show(i, linkScreen(i, c, t));
    if (!S.isAdmin(i)) return U.show(i, linkScreen(i, c, t, '⚠️ Only Recruitment Admins can link or unlink existing channels and roles.'));
    if (locked || t.opened) return U.show(i, linkScreen(i, c, t, t.opened ? '⚠️ This team is already announced: its channels can\'t be changed here.' : LOCKED_MSG(c)));
    if (action === 'tunlink') {
      for (const k of Pub().LINK_KINDS) if (t.linked?.[k]) delete t[Pub().LINK_FIELD[k]];
      t.linked = {};
      S.history(c, i.user.id, `unlinked the existing channels and role from ${t.name}`);
      store.save();
      return U.show(i, linkScreen(i, c, t, '✅ Unlinked. Nothing was deleted; publishing will make new ones for this team.'));
    }
    const err = await setLink(i, c, t, uid, (i.values ?? [])[0]);
    return U.show(i, linkScreen(i, c, t, err ? `⚠️ ${err}` : '✅ Linked. It will be reused when the teams are published.'));
  }
  if (action === 'tedit') return locked ? U.show(i, teamScreen(i, c, t, LOCKED_MSG(c))) : i.showModal(teamModal(c, t));
  if (action === 'tmem') {
    if (U.turnPage(i)) return U.show(i, teamScreen(i, c, t));
    return U.show(i, memberScreen(i, c, t, U.picked(i)[0]));
  }
  if (locked) return U.show(i, teamScreen(i, c, t, LOCKED_MSG(c)));
  if (action === 'tdel') return U.say(i, `Delete ${t.name}?`, `Its ${t.members.length} players go back to "not on a team". Nobody is told.${t.roleId ? ' Its hidden role and channels (prepared by an earlier publish attempt) are deleted too; linked existing ones are kept.' : ''}`, 'warn', [U.buttons([[`to:tdelyes:${c.id}:${t.id}`, 'Delete Team', null, ButtonStyle.Danger], [`to:t:${c.id}:${t.id}`, 'Keep', null, ButtonStyle.Secondary]])]);
  if (action === 'tdelyes') {
    delete c.teams[t.id];
    S.history(c, i.user.id, `deleted the draft team ${t.name}`);
    store.save();
    // a hidden, never-revealed role and channels from an earlier attempt: nobody else uses them, so they go too
    // (linked ones are the club's existing team channels: never deleted)
    if (!t.opened && (t.roleId || t.textId || t.voiceId || t.categoryId)) {
      const guild = await i.client.guilds.fetch(gid).catch(() => null);
      for (const [k, id] of [['text', t.textId], ['voice', t.voiceId], ['category', t.categoryId]]) {
        if (!id || t.linked?.[k]) continue;
        const ch = await Sessions().fetchCh(i.client, id); await ch?.delete?.('Team Recruitment: draft team deleted').catch(() => {});
      }
      if (t.roleId && !t.linked?.role) await guild?.roles?.delete?.(t.roleId, 'Team Recruitment: draft team deleted').catch(() => {});
    }
    return U.show(i, overviewScreen(i, c, `🗑️ ${t.name} deleted (draft only, nobody was told).`));
  }
  if (action === 'tadd') {
    const paged = U.turnPage(i);
    const added = [];
    const skipped = [];
    for (const u of U.picked(i)) {
      const a = c.apps[u];
      if (!a || a.status === 'withdrawn') continue;
      const on = S.teamOf(c, u);
      if (on && on.id !== t.id) { skipped.push(`${a.name} (already on ${on.name})`); continue; } // a stale list never moves someone off another team
      if (!on) { assign(c, u, t.id); added.push(a.name); }
    }
    if (added.length) S.history(c, i.user.id, `added ${added.length} to ${t.name}`);
    store.save();
    const msg = [added.length ? `➕ Added ${added.join(', ')} (private).` : null, skipped.length ? `⚠️ Not added, already on another team: ${skipped.join(', ')}. Use **Move to another team** on their profile instead.` : null].filter(Boolean).join('\n');
    return U.show(i, teamScreen(i, c, t, msg || (paged ? null : null)));
  }
  const m = t.members.find((x) => x.uid === uid);
  if (!m) return U.show(i, teamScreen(i, c, t, '⚠️ That player is no longer on this team (someone else changed it). Here is the current roster.'));
  if (action === 'trole') { m.role = i.values?.[0] ?? m.role; store.save(); return U.show(i, memberScreen(i, c, t, uid, '✅ Role saved.')); }
  if (action === 'tcap') { m.captain = !m.captain; store.save(); return U.show(i, memberScreen(i, c, t, uid, m.captain ? '⭐ Captain.' : 'No longer captain.')); }
  if (action === 'tsub') { m.sub = !m.sub; store.save(); return U.show(i, memberScreen(i, c, t, uid, m.sub ? '🔁 Substitute.' : 'Starting player.')); }
  if (action === 'tagree') { m.agreed = !m.agreed; store.save(); return U.show(i, memberScreen(i, c, t, uid, m.agreed ? '🤝 Marked: they agreed to a Community Team.' : 'Agreement removed.')); }
  if (action === 'trem') { t.members = t.members.filter((x) => x.uid !== uid); S.history(c, i.user.id, `removed ${c.apps[uid]?.name ?? uid} from ${t.name}`); store.save(); return U.show(i, teamScreen(i, c, t, `➖ ${c.apps[uid]?.name ?? 'Player'} removed (private).`)); }
  if (action === 'tmove') {
    if (U.turnPage(i)) return U.show(i, memberScreen(i, c, t, uid));
    const to = c.teams[U.picked(i)[0]];
    if (!to) return U.show(i, memberScreen(i, c, t, uid, '⚠️ That team no longer exists.'));
    const keep = { ...m };
    assign(c, uid, to.id);
    Object.assign(to.members.find((x) => x.uid === uid), { role: keep.role, sub: keep.sub, agreed: keep.agreed });
    S.history(c, i.user.id, `moved ${c.apps[uid]?.name ?? uid} from ${t.name} to ${to.name}`);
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
  if (Pub().rosterLocked(c)) return U.show(i, overviewScreen(i, c, LOCKED_MSG(c)));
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
    c.announcement = { ...(c.announcement ?? {}), intro: U.text(i, 'intro'), outro: U.text(i, 'outro') };
    store.save();
    return U.show(i, announceScreen(i, c, '✅ Text saved. Check it with Preview.'));
  }
  return null;
}

module.exports = { setLinkCore, newTeam, assign, unassigned, teamIssues, allIssues, overviewScreen, teamScreen, memberScreen, unassignedScreen, announcementMessage, announcementMessages, announceScreen, assignScreen, channelName, onButton, onModal, DEFAULT_INTRO, DEFAULT_OUTRO };
