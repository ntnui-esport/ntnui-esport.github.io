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
      lines.push(`${t.opened && !open ? '✅' : '⚠️'} ${t.name}${t.textId ? ` · <#${t.textId}>` : ''}${t.voiceId ? ` · <#${t.voiceId}>` : ''}${t.roleId ? ` · <@&${t.roleId}>` : ''}${open ? ` · ${open} without their role` : ''}`);
    }
    if (unresolved.length) lines.push('', `⚠️ **${unresolved.length} player${unresolved.length > 1 ? 's' : ''} didn't get their team role.** Open **Role Assignments** to see why and retry.`);
    if (p?.errors?.length) lines.push('', ...p.errors.slice(0, 6).map((x) => `⚠️ ${x}`));
  } else {
    lines.push(`**${Object.keys(c.teams).length} teams** · ${Object.values(c.teams).reduce((n, t) => n + t.members.length, 0)} players · ${unassigned(c).length} applicants not placed`);
    lines.push('', blocks.length ? '⛔ **Fix these before publishing:**' : '✅ **Ready to publish.**');
    lines.push(...issues.slice(0, 15).map((x) => `${x.level === 'block' ? '⛔' : '⚠️'} ${x.text}`));
    if (p?.status === 'failed' && p.errors?.length) lines.push('', '**Last try stopped before anything was revealed:**', ...p.errors.slice(0, 8).map((x) => `⚠️ ${x}`), '-# Fix it and press Publish again: prepared roles and channels are reused, never duplicated.');
    lines.push('', `**Publishing will:** 1) check my permissions, the channels and every player, 2) prepare a hidden role, text and voice channel for each team${S.settings(i.guildId).teamCategoryId ? ` in <#${S.settings(i.guildId).teamCategoryId}>` : ''} (nobody can see them yet), 3) check every team is ready, and only then 4) post the announcement ${c.test ? 'in the managers\' channel (test round: never in public)' : S.settings(i.guildId).announceChannelId ? `in <#${S.settings(i.guildId).announceChannelId}>` : '(⛔ set the announcement channel in 🧰 Setup first)'}, open the team channels, give players their role, welcome each team and message everyone else privately.`);
  }
  const admin = S.isAdmin(i);
  const noChannel = !c.test && !S.settings(i.guildId).announceChannelId;
  const canStop = admin && p && ['preflight', 'preparing', 'ready'].includes(p.status) && !busy;
  return U.screen(U.note(`📣 Joint Team Announcement · ${GAMES[c.game].short}`, lines, done && !unresolved.length ? 'good' : blocks.length || stuck ? 'warn' : 'info', admin ? 'Publishing asks once more before it starts. Nothing is revealed until every team is ready.' : 'Only Recruitment Admins can publish.'), [
    U.buttons([[`to:tprev:${c.id}`, 'Preview Announcement', '👁️', ButtonStyle.Secondary], [`to:ttext:${c.id}`, 'Edit Text', '✏️', ButtonStyle.Secondary, done || Pub().rosterLocked(c)],
      done ? [`to:tretry:${c.id}`, 'Check & Fix Team Channels', '🔧', ButtonStyle.Secondary, !admin || busy]
        : stuck ? [`to:tpubyes:${c.id}`, 'Resume Publishing', '▶️', ButtonStyle.Success, !admin]
          : [`to:tpubask:${c.id}`, 'Publish Teams', '📣', ButtonStyle.Success, !admin || busy || blocks.length > 0 || noChannel],
      [`to:tf:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
    done || canStop ? U.buttons([
      ...(done ? [[`to:tra:${c.id}`, `Role Assignments${unresolved.length ? ` (${unresolved.length})` : ''}`, '🧾', unresolved.length ? ButtonStyle.Primary : ButtonStyle.Secondary]] : []),
      ...(canStop ? [[`to:tpubstop:${c.id}`, 'Stop & Unlock Rosters', '✋', ButtonStyle.Danger]] : [])]) : null,
  ]);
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
    return U.say(i, '📣 Publish the Final Teams?', [`I'll check everything first and prepare **${Object.keys(c.teams).length} teams** in secret. Only when every team is ready do I post the joint announcement${c.test ? ' (test: in the managers\' channel)' : ''}, give **${n} players** their role, open the team channels and message **${unassigned(c).length}** applicants who weren't placed.`, '', 'Rosters are locked while this runs. Once the announcement is out it can\'t be undone from here.'], 'warn',
      [U.buttons([[`to:tpubyes:${c.id}`, 'Yes, Publish', '📣', ButtonStyle.Success], [`to:tann:${c.id}`, 'Not Yet', null, ButtonStyle.Secondary]])]);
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
  if (action === 'tedit') return locked ? U.show(i, teamScreen(i, c, t, LOCKED_MSG(c))) : i.showModal(teamModal(c, t));
  if (action === 'tmem') {
    if (U.turnPage(i)) return U.show(i, teamScreen(i, c, t));
    return U.show(i, memberScreen(i, c, t, U.picked(i)[0]));
  }
  if (locked) return U.show(i, teamScreen(i, c, t, LOCKED_MSG(c)));
  if (action === 'tdel') return U.say(i, `Delete ${t.name}?`, `Its ${t.members.length} players go back to "not on a team". Nobody is told.${t.roleId ? ' Its hidden role and channels (prepared by an earlier publish attempt) are deleted too.' : ''}`, 'warn', [U.buttons([[`to:tdelyes:${c.id}:${t.id}`, 'Delete Team', null, ButtonStyle.Danger], [`to:t:${c.id}:${t.id}`, 'Keep', null, ButtonStyle.Secondary]])]);
  if (action === 'tdelyes') {
    delete c.teams[t.id];
    S.history(c, i.user.id, `deleted the draft team ${t.name}`);
    store.save();
    // a hidden, never-revealed role and channels from an earlier attempt: nobody else uses them, so they go too
    if (!t.opened && (t.roleId || t.textId || t.voiceId)) {
      const guild = await i.client.guilds.fetch(gid).catch(() => null);
      for (const id of [t.textId, t.voiceId]) { const ch = await Sessions().fetchCh(i.client, id); await ch?.delete?.('Team Recruitment: draft team deleted').catch(() => {}); }
      if (t.roleId) await guild?.roles?.delete?.(t.roleId, 'Team Recruitment: draft team deleted').catch(() => {});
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

module.exports = { newTeam, assign, unassigned, teamIssues, allIssues, overviewScreen, teamScreen, memberScreen, unassignedScreen, announcementMessage, announcementMessages, announceScreen, assignScreen, channelName, onButton, onModal, DEFAULT_INTRO, DEFAULT_OUTRO };
