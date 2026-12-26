// Team Recruitment: the Tryout Managers' side (everything here is private and checked on every click).
//   • Dashboard per recruitment round (the numbers, what needs attention, shortcuts)
//   • Recruitment rounds: create, edit dates and texts, open / close, archive, copy as a template, delete personal data
//   • 🧰 Setup: manager roles (all games or per game), channels, categories, reminders, posting the panels
//   • Applications: filters, sorting, pages, and each applicant's private profile (links, ranks with their source,
//     invitations, trial games, observations, recommendation)
// Managers only ever see the games they manage. Admins (the board, or the recruitment admin role) see all.

const {
  ActionRowBuilder, ButtonStyle, RoleSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType,
} = require('discord.js');
const store = require('../../store');
const { parseWhen, parseOffsets, humanOffset } = require('../../util/time');
const { GAMES, ORDER, rankBands, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');
const L = require('./lifecycle');

const Apply = () => require('./apply');
const Privacy = () => require('./privacy');
const Sessions = () => require('./sessions');
const Test = () => require('./testmode');

const DENY = 'Only Tryout Managers can use this.';
const syncEvents = (i, c) => require('./events').syncCampaign(i.client, i.guildId, c).catch(() => {});
const d = (ms, f = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
const fmtInput = (ms) => (ms ? Sessions().fmtInput(ms) : '');

// ── Games: every running round side by side, and one game in depth ──
const liveRounds = (i) => visibleCampaigns(i).filter((c) => !c.test && !['completed', 'archived'].includes(c.status))
  .sort((x, y) => ORDER.indexOf(x.game) - ORDER.indexOf(y.game));
const tryoutTimes = (c) => S.tryoutTimes(c).map((t) => `${t.live ? '🔴 ' : ''}${d(t.start, 'F')}`);
function gamesScreen(i, top) {
  const list = liveRounds(i);
  const lines = [];
  if (top) lines.push(top, '');
  if (!list.length) lines.push('No recruitment round is running for the games you manage.');
  for (const c of list) {
    const g = GAMES[c.game];
    const n = S.counts(c);
    const st = S.CAMPAIGN_STATUS[c.status];
    const times = tryoutTimes(c);
    lines.push(`### ${g.emoji} ${g.name}`,
      `${st.dot} ${st.label}${c.deadline ? ` · apply by ${d(c.deadline, 'f')}` : ''}`,
      `🎮 Tryout: ${times.length ? times.join(', ') : 'no session yet'}${c.announceAt ? ` · 📣 teams ${d(c.announceAt)}` : ''}`,
      `👥 **${n.total}** applicant${n.total === 1 ? '' : 's'}${n.review ? ` · 🟡 ${n.review} to review` : ''}${n.confirmed ? ` · ✅ ${n.confirmed} confirmed` : ''}${n.reschedule ? ` · 🔁 ${n.reschedule} can't make it` : ''}`, '');
  }
  const e = U.card({ title: '🎮 Games Overview', lines, note: 'Pick a game below for the full details.' });
  return U.screen(e, [
    list.length ? U.menu('to:gamepick', 'Open one game in depth', list.map((c) => ({ label: `${GAMES[c.game].name} · ${c.name}`.slice(0, 100), value: c.id, emoji: GAMES[c.game].emoji, description: `${S.activeApps(c).length} applicants` }))) : null,
    U.buttons([['to:rounds', 'Recruitment Rounds', '📋', ButtonStyle.Secondary]]),
  ]);
}
const tally = (list) => Object.entries(list.reduce((m, k) => { if (k) m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((x, y) => y[1] - x[1]);
function gameScreen(i, c) {
  const g = GAMES[c.game];
  const n = S.counts(c);
  const st = S.CAMPAIGN_STATUS[c.status];
  const apps = S.activeApps(c);
  const week = Date.now() - 7 * 86_400_000;
  const ranked = apps.filter((a) => typeof a.current?.score === 'number').sort((x, y) => x.current.score - y.current.score);
  const peakTop = apps.filter((a) => typeof a.peak?.score === 'number').sort((x, y) => y.peak.score - x.peak.score)[0];
  const roles = (k) => tally(apps.map((a) => a[k]).filter((r) => r && r !== 'none')).map(([r, k2]) => `${roleLabel(c.game, r)} **${k2}**`).join(' · ') || '—';
  const sessions = S.sessionsSorted(c).filter((s) => s.status !== 'cancelled');
  const st2 = S.settings(i.guildId);
  const lines = [
    `${st.dot} **${st.label}** · ${c.name}`,
    `📝 Applications ${c.opensAt ? `open ${d(c.opensAt, 'f')} · ` : ''}close ${d(c.deadline, 'f')}${c.status === 'open' && c.deadline ? ` (${d(c.deadline, 'R')})` : ''}`,
    `📣 Teams announced ${d(c.announceAt)}`,
  ];
  const fields = [
    { name: 'Applicants', value: `**${n.total}** total · ${apps.filter((a) => (a.submittedAt ?? 0) > week).length} new this week\n🏆 ${n.competitive} competitive · 🤝 ${n.community} community · 🔀 ${n.both} both\n✏️ ${Object.keys(c.drafts ?? {}).length} still filling in the form${n.withdrawn ? `\n↩️ ${n.withdrawn} withdrawn` : ''}`, inline: false },
    { name: 'Main roles', value: roles('primary'), inline: false },
    { name: 'Second roles', value: roles('secondary'), inline: false },
    { name: 'Ranks (now)', value: ranked.length ? `lowest ${S.shortRank(ranked[0].current)} · middle ${S.shortRank(ranked[Math.floor(ranked.length / 2)].current)} · highest ${S.shortRank(ranked.at(-1).current)}${peakTop ? `\nhighest season peak ${S.shortRank(peakTop.peak)}` : ''}` : '—', inline: false },
    { name: 'Tryout', value: sessions.length ? sessions.slice(0, 5).map((s) => `${s.status === 'live' ? '🔴' : s.status === 'ended' ? '✔️' : '📅'} **#${s.no}** ${d(s.start, 'F')}${s.openEnd ? '' : `–${d(s.end, 't')}`} · ${Sessions().inviteSummary(s)}`).join('\n') : 'No session yet: Dashboard → Create Session', inline: false },
    { name: 'Invitations', value: `🟡 ${n.review} to review · 📨 ${n.toInvite} to invite\n⏳ ${n.pending} waiting · ✅ ${n.confirmed} confirmed · 🔁 ${n.reschedule} can't make it${n.dmFailed ? `\n📪 ${n.dmFailed} DMs failed (they see it in My Application)` : ''}`, inline: false },
    { name: 'Teams', value: `👥 ${Object.keys(c.teams ?? {}).length} teams · 🧩 ${n.awaitingPlacement} not placed yet · 🤝 ${n.direct} direct Community`, inline: false },
    { name: 'Staff', value: `${st2.gameRoles?.[c.game] ? `<@&${st2.gameRoles[c.game]}>` : (st2.managerRoleId ? `<@&${st2.managerRoleId}> (all games)` : 'no manager role set')} · ${S.managersChannel(i.guildId, c) ? `<#${S.managersChannel(i.guildId, c)}>` : 'no managers\' channel'}`, inline: false },
  ];
  const e = U.card({ title: `${g.emoji} ${g.name} · In Depth`, lines, fields, note: 'Private to you. Numbers update every time you open this.' });
  const others = liveRounds(i).filter((x) => x.id !== c.id);
  return U.screen(e, [
    U.buttons([[`to:dash:${c.id}`, 'Dashboard', '📊', ButtonStyle.Primary], [`to:apps:${c.id}`, 'Applications', '🗂️', ButtonStyle.Primary], [`to:sess:${c.id}`, 'Sessions', '📅', ButtonStyle.Primary], ['to:games', 'All Games', '🎮', ButtonStyle.Secondary]]),
    others.length ? U.menu('to:gamepick', 'Switch game', others.map((x) => ({ label: `${GAMES[x.game].name} · ${x.name}`.slice(0, 100), value: x.id, emoji: GAMES[x.game].emoji }))) : null,
  ]);
}

// ── Staff panel status (for the posted 🏆 Tryouts Panel) ──────
function statusLine(gid) {
  const live = S.campaigns(gid, { live: true, test: false }).filter((c) => c.status !== 'completed')
    .sort((x, y) => ORDER.indexOf(x.game) - ORDER.indexOf(y.game) || (x.deadline ?? 0) - (y.deadline ?? 0));
  if (!live.length) return '⚪ No recruitment round running';
  return live.slice(0, 10).map((c) => {
    const n = S.counts(c);
    const st = S.CAMPAIGN_STATUS[c.status];
    const attention = [n.review ? `${n.review} to review` : null, n.reschedule ? `${n.reschedule} can't make it` : null].filter(Boolean).join(' · ');
    return `${attention ? '🟡' : st.dot} ${GAMES[c.game].short} · ${c.name}: ${n.total} applicant${n.total === 1 ? '' : 's'}${attention ? ` · ${attention}` : ''}`;
  }).join('\n');
}
let staffTimer = null;
function refreshStaffPanel(client, gid) {
  clearTimeout(staffTimer);
  staffTimer = setTimeout(() => require('../panels').refresh(client, gid).catch(() => {}), 2000);
  staffTimer.unref?.();
}

// ── Choosing a round ─────────────────────────────────────────
function visibleCampaigns(i, { archived = false } = {}) {
  const games = new Set(S.managedGames(i));
  return S.campaigns(i.guildId).filter((c) => games.has(c.game) && (archived || c.status !== 'archived'));
}
function campaignOption(c) {
  const st = S.CAMPAIGN_STATUS[c.status];
  return { label: `${GAMES[c.game].short} · ${c.name}${c.test ? ' (test)' : ''}`, value: c.id, description: `${st.label} · ${S.activeApps(c).length} applicants`, emoji: GAMES[c.game].emoji };
}
function roundsScreen(i, top) {
  const list = visibleCampaigns(i, { archived: true });
  const lines = [];
  if (top) lines.push(top, '');
  if (!list.length) lines.push('There are no recruitment rounds yet. Start one with **New Recruitment Round**. Want to try everything first? **New Test Round** fills a private round with fake applicants.');
  lines.push(...U.capLines(list.map((c) => `${S.CAMPAIGN_STATUS[c.status].dot} **${GAMES[c.game].short} · ${c.name}**${c.test ? ' `TEST`' : ''} · ${S.CAMPAIGN_STATUS[c.status].label} · ${S.activeApps(c).length} applicants`), 15, (n) => `-# … and ${n} more rounds: all of them are in the list below (it has pages).`));
  return U.screen(U.note('🏆 Recruitment Rounds', lines, 'info', 'One round = one game, one semester. Archived rounds keep their rosters and records.'), [
    list.length ? U.pagedMenu(i, 'to:dashpick', 'Open a round', list.map(campaignOption)) : null,
    U.buttons([['to:new', 'New Recruitment Round', '➕', ButtonStyle.Success], ['to:newtest', 'New Test Round', '🧪', ButtonStyle.Secondary], ['to:setup', 'Setup', '🧰', ButtonStyle.Secondary]]),
  ]);
}

// ── Dashboard ────────────────────────────────────────────────
// The dashboard follows the stage the round is in, so a first-time Tryout Manager sees the one thing they most likely
// need next (one green button), a few related shortcuts, and only the problems and people waiting that matter now.
// Everything else stays one click away in 🧰 All Tools (the full overview with every action).
const STAGES = [
  { id: 'setup', label: 'Set up', emoji: '🛠️' },
  { id: 'open', label: 'Applications', emoji: '📝' },
  { id: 'tryouts', label: 'Tryouts', emoji: '🎮' },
  { id: 'teams', label: 'Teams', emoji: '🧩' },
  { id: 'published', label: 'Published', emoji: '📣' },
];
/** Which stage a round is in right now. */
function stageOf(c) {
  if (c.announcement?.publishedAt || c.status === 'completed' || c.status === 'archived') return 'published';
  const sessions = Object.values(c.sessions ?? {});
  const live = sessions.find((s) => s.status === 'live');
  if (live) return 'tryouts';
  if (c.status === 'draft' || c.status === 'upcoming' || (c.status === 'open' && c.opensAt && c.opensAt > Date.now())) return 'setup';
  if (c.status === 'open') return 'open';
  // closed: tryouts still to come (or today) → tryouts; all sessions over → teams
  const soon = sessions.some((s) => s.status === 'planned');
  return soon ? 'tryouts' : 'teams';
}
const liveSession = (c) => S.sessionsSorted(c).find((s) => s.status === 'live') ?? null;
const nextSession = (c) => S.sessionsSorted(c).find((s) => s.status === 'planned' && s.start > Date.now() - 6 * 3_600_000) ?? S.sessionsSorted(c).find((s) => s.status === 'planned') ?? null;
/** A shortcut to the applications list with one filter already applied (filter values use "." instead of ":"). */
const filterBtn = (c, filter, label, emoji, style = ButtonStyle.Secondary) => [`to:af:${c.id}:${filter.replace(':', '.')}`, label, emoji, style];

/** The main action and a few shortcuts for the round's stage. */
function stageActions(i, c, n, stage) {
  const id = c.id;
  const live = liveSession(c);
  const next = nextSession(c);
  const admin = S.isAdmin(i);
  if (stage === 'setup') {
    const hasSession = Object.values(c.sessions ?? {}).some((s) => s.status !== 'cancelled');
    return {
      hint: hasSession ? 'Check the round and the public panel, then open applications.' : 'Add the tryout date and start time first, then open applications.',
      main: hasSession ? [`to:copen:${id}`, 'Open Applications', '🟢', ButtonStyle.Success] : [`to:snew:${id}`, 'Create Tryout Session', '➕', ButtonStyle.Success],
      more: [[`to:cset:${id}`, 'Round Settings', '⚙️', ButtonStyle.Secondary], hasSession ? [`to:snew:${id}`, 'Add Session', '➕', ButtonStyle.Secondary] : [`to:copen:${id}`, 'Open Applications', '🟢', ButtonStyle.Secondary],
        [`to:preview:${id}`, 'Preview Public Panel', '👁️', ButtonStyle.Secondary]],
    };
  }
  if (stage === 'open') {
    const main = n.review ? filterBtn(c, 'st:review', `Review Applications (${n.review})`, '🟡', ButtonStyle.Success)
      : n.toInvite && next ? [`to:sinv:${id}:${next.id}`, `Invite to Session #${next.no}`, '📨', ButtonStyle.Success]
        : [`to:apps:${id}`, 'Applications', '🗂️', ButtonStyle.Success];
    return {
      hint: n.review ? 'Review new applications, then invite competitive applicants to the tryout.' : n.toInvite ? 'Invite the reviewed applicants to the tryout.' : 'Keep an eye on new applications and confirmations.',
      main,
      more: [main[0].startsWith('to:sinv:') ? [`to:apps:${id}`, 'Applications', '🗂️', ButtonStyle.Secondary] : next ? [`to:sinv:${id}:${next.id}`, 'Invite Applicants', '📨', ButtonStyle.Secondary] : [`to:snew:${id}`, 'Create Session', '➕', ButtonStyle.Secondary],
        filterBtn(c, 'st:invited', `Confirmations${n.pending ? ` (${n.pending} waiting)` : ''}`, '⏳'),
        [`to:sess:${id}`, 'Sessions', '📅', ButtonStyle.Secondary]],
    };
  }
  if (stage === 'tryouts') {
    const s = live ?? next;
    return {
      hint: live ? `Session #${live.no} is running: check players in, build trial games and note what you see.` : s ? `Next: Session #${s.no} ${d(s.start, 'R')}. Start it when players arrive.` : 'Create a tryout session.',
      main: s ? [`to:s:${id}:${s.id}`, live ? `Resume Session #${s.no}` : `Start Session #${s.no}`, live ? '🔴' : '▶️', ButtonStyle.Success] : [`to:snew:${id}`, 'Create Session', '➕', ButtonStyle.Success],
      more: [live ? [`to:sci:${id}:${live.id}`, 'Check In Players', '☑️', ButtonStyle.Secondary] : [`to:sess:${id}`, 'Sessions', '📅', ButtonStyle.Secondary],
        live ? [`to:gnew:${id}:${live.id}`, 'New Trial Game', '🎮', ButtonStyle.Secondary] : filterBtn(c, 'st:confirmed', 'Confirmed Players', '✅'),
        [`to:rot:${id}`, 'Player Rotation', '🔄', ButtonStyle.Secondary], [`to:apps:${id}`, 'Notes & Profiles', '📝', ButtonStyle.Secondary]],
    };
  }
  if (stage === 'teams') {
    const unplaced = n.awaitingPlacement;
    return {
      hint: 'Form the teams, place everyone left over, then prepare the announcement.',
      main: [`to:tf:${id}`, 'Form Teams', '🧩', ButtonStyle.Success],
      more: [[`to:tun:${id}`, `Not on a Team${unplaced ? ` (${unplaced})` : ''}`, '🙋', ButtonStyle.Secondary], [`to:tann:${id}`, 'Prepare Announcement', '📣', ButtonStyle.Secondary], [`to:rot:${id}`, 'Player Rotation', '🔄', ButtonStyle.Secondary]],
    };
  }
  const left = c.announcement?.publishedAt ? require('./publish').unresolvedOf(c).length : 0;
  return {
    hint: left ? 'The teams are out. A few players still need their team role.' : c.status === 'archived' ? 'This round is archived.' : 'The teams are out. When everything is settled, archive the round.',
    main: left ? [`to:tra:${id}`, `Fix Team Roles (${left})`, '🔧', ButtonStyle.Danger] : [`to:tf:${id}`, 'View Final Teams', '👥', ButtonStyle.Success],
    more: [left ? [`to:tf:${id}`, 'View Final Teams', '👥', ButtonStyle.Secondary] : [`to:tretry:${id}`, 'Check & Fix Team Channels', '🔧', ButtonStyle.Secondary, !admin],
      [`to:carch:${id}`, 'Archive Round', '🗄️', ButtonStyle.Secondary, !admin || c.status === 'archived']],
  };
}

function dashboard(i, c, top) {
  const g = GAMES[c.game];
  const n = S.counts(c);
  const stage = stageOf(c);
  const k = STAGES.findIndex((x) => x.id === stage);
  const act = stageActions(i, c, n, stage);
  const lines = [];
  if (top) lines.push(top, '');
  if (c.test) lines.push('🧪 **Test round.** Fake applicants, no real DMs, nothing public. Clean it up from **Test Tools** when you\'re done.', '');
  lines.push(STAGES.map((x, j) => (j === k ? `**${x.emoji} ${x.label}**` : j < k ? `~~${x.label}~~` : x.label)).join('  ›  '), '');
  lines.push(`👉 ${act.hint}`);
  // a few numbers that matter in this stage, nothing more
  const key = {
    setup: [`${Object.values(c.sessions ?? {}).filter((s) => s.status !== 'cancelled').length} tryout session(s)`, c.deadline ? `deadline ${d(c.deadline, 'f')}` : 'no deadline set'],
    open: [`**${n.total}** applicants`, `${n.confirmed} confirmed`, c.deadline ? `closes ${d(c.deadline, 'R')}` : null],
    tryouts: [`${n.confirmed} confirmed`, liveSession(c) ? `${Object.keys(liveSession(c).checkedIn ?? {}).length} checked in` : null, `${n.total} applicants`],
    teams: [`${Object.keys(c.teams ?? {}).length} teams`, `${n.awaitingPlacement} not on a team`, c.announceAt ? `announce ${d(c.announceAt)}` : null],
    published: [`${Object.keys(c.teams ?? {}).length} teams announced ${d(c.announcement?.publishedAt)}`],
  }[stage].filter(Boolean);
  lines.push(`-# ${key.join(' · ')}`);
  const todo = attention(i.guildId, c, n, stage);
  lines.push('', todo.length ? '**Needs your attention**' : '✅ **Nothing needs your attention right now.**', ...todo.slice(0, 6).map((x) => x.text));
  if (todo.length > 6) lines.push(`-# …and ${todo.length - 6} more in 🧰 All Tools.`);
  const lastHo = c.handover?.[c.handover.length - 1];
  if (lastHo) lines.push('', `🗒️ **Latest handover note** (<@${lastHo.by}>, ${d(lastHo.at, 'R')}): ${U.fit(lastHo.text, 200)}`);
  const e = U.card({ title: `${g.emoji} ${g.name} · ${c.name}${c.test ? ' (TEST)' : ''}`, kind: c.test ? 'quiet' : 'info', lines, note: 'Private to you. The green button is the usual next step; 🧰 All Tools has everything else.' });
  const others = visibleCampaigns(i).filter((x) => x.id !== c.id);
  // a shortcut that is already one of the buttons above or below is left out (Discord refuses two buttons with one id)
  const top5 = [act.main, ...act.more].filter((b, j, all) => b && all.findIndex((x) => x?.[0] === b[0]) === j).slice(0, 5);
  const taken = new Set(top5.map((b) => b[0]).concat([`to:tools:${c.id}`, `to:test:${c.id}`, 'to:rounds', 'to:guide:0']));
  const shortcuts = todo.filter((x) => x.go && !taken.has(x.go[0]) && (taken.add(x.go[0]), true)).slice(0, 5);
  return U.screen(e, [
    U.buttons(top5),
    shortcuts.length ? U.buttons(shortcuts.map((x) => [x.go[0], U.fit(x.go[1], 80), x.go[2], x.level === 'block' ? ButtonStyle.Danger : ButtonStyle.Primary])) : null,
    U.buttons([[`to:tools:${c.id}`, 'All Tools', '🧰', ButtonStyle.Secondary], ...(c.test ? [[`to:test:${c.id}`, 'Test Tools', '🧪', ButtonStyle.Danger]] : []), [`to:ho:${c.id}`, `Handover${c.handover?.length ? ` (${c.handover.length})` : ''}`, '🗒️', ButtonStyle.Secondary], ['to:rounds', 'All Rounds', '🏆', ButtonStyle.Secondary], ['to:guide:0', 'Guide', '📘', ButtonStyle.Secondary]]),
    U.dash(`${c.id}/overview`, 'Open the Manager Dashboard (website)') ? U.buttons([U.dash(`${c.id}/overview`, 'Open the Manager Dashboard (website)')]) : null,
    others.length ? U.pagedMenu(i, 'to:dashpick', 'Switch to another round', others.map(campaignOption)) : null,
  ]);
}

/** 🧰 All Tools: the full overview with every statistic and action (what the dashboard used to be). */
function toolsScreen(i, c, top) {
  const g = GAMES[c.game];
  const n = S.counts(c);
  const st = S.CAMPAIGN_STATUS[c.status];
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${st.dot} **${st.label}**${c.status === 'open' && c.deadline ? ` · deadline ${d(c.deadline, 'f')} (${d(c.deadline, 'R')})` : ''}${c.announceAt ? ` · teams announced ${d(c.announceAt)}` : ''}`);
  const todo = attention(i.guildId, c, n, stageOf(c));
  if (todo.length) lines.push('', '**Needs your attention**', ...todo.map((x) => x.text));
  const fields = [
    { name: 'Applicants', value: `**${n.total}** total\n🏆 ${n.competitive} competitive only\n🤝 ${n.community} community only\n🔀 ${n.both} open to both${n.withdrawn ? `\n-# ${n.withdrawn} withdrawn` : ''}`, inline: true },
    { name: 'Tryouts', value: `🟡 ${n.review} awaiting review\n📨 ${n.toInvite} awaiting invitation\n⏳ ${n.pending} pending confirmation\n✅ ${n.confirmed} confirmed\n🔁 ${n.reschedule} can't make it`, inline: true },
    { name: 'Placement', value: `🤝 ${n.direct} direct Community candidates\n📅 ${n.upcoming} upcoming · ${n.done} completed sessions\n🧩 ${n.awaitingPlacement} awaiting placement\n👥 ${Object.keys(c.teams ?? {}).length} draft teams`, inline: true },
  ];
  const next = S.sessionsSorted(c).filter((s) => ['planned', 'live'].includes(s.status));
  if (next.length) fields.push({ name: 'Sessions', value: next.slice(0, 4).map((s) => `${s.status === 'live' ? '🔴' : '📅'} **#${s.no}** ${d(s.start, 'f')} · ${Sessions().inviteSummary(s)}`).join('\n') });
  const e = U.card({ title: `🧰 All Tools · ${g.short} · ${c.name}${c.test ? ' (TEST)' : ''}`, kind: c.test ? 'quiet' : 'info', lines, fields, note: 'Every screen here is private. Applicants are never told about drafts or internal notes.' });
  return U.screen(e, [
    U.buttons([[`to:apps:${c.id}`, 'Applications', '🗂️', ButtonStyle.Primary], [`to:sess:${c.id}`, 'Sessions', '📅', ButtonStyle.Primary], [`to:rs:${c.id}`, `Can't Make It${n.reschedule ? ` (${n.reschedule})` : ''}`, '🔁', n.reschedule ? ButtonStyle.Primary : ButtonStyle.Secondary], [`to:rot:${c.id}`, 'Player Rotation', '🔄', ButtonStyle.Secondary], [`to:tf:${c.id}`, 'Team Formation', '🧩', ButtonStyle.Success]]),
    U.buttons([[`to:snew:${c.id}`, 'Create Session', '➕', ButtonStyle.Secondary], [`to:cset:${c.id}`, 'Round Settings', '⚙️', ButtonStyle.Secondary], [`to:preview:${c.id}`, 'Preview Public Panel', '👁️', ButtonStyle.Secondary], [`to:tann:${c.id}`, 'Announcement', '📣', ButtonStyle.Secondary], [`to:dash:${c.id}`, 'Back to Dashboard', null, ButtonStyle.Secondary]]),
    U.buttons([[`to:cmp:${c.id}`, 'Compare Applicants', '⚖️', ButtonStyle.Secondary], [`to:ho:${c.id}`, `Handover Notes${c.handover?.length ? ` (${c.handover.length})` : ''}`, '🗒️', ButtonStyle.Secondary], [`to:rep:${c.id}`, 'Attendance Report', '📊', ButtonStyle.Secondary], [`to:cl:${c.id}`, 'Before Announcing', '✅', ButtonStyle.Secondary]]),
  ]);
}

/**
 * The things a manager should act on, most urgent first, each with a shortcut straight to the right (filtered) screen.
 * Problems first, then what matters in the current stage, then the rest. Empty = nothing to do.
 * Returns [{ text, go: [customId, label, emoji], level: 'block'|'now'|'later' }].
 */
function attention(gid, c, n = S.counts(c), stage = stageOf(c)) {
  const out = [];
  const plural = (k, one, many) => `**${k}** ${k === 1 ? one : many}`;
  const add = (level, stages, text, go) => out.push({ level: level === 'block' ? 'block' : stages.includes(stage) ? 'now' : 'later', text, go });
  const ALL = ['setup', 'open', 'tryouts', 'teams', 'published'];
  const id = c.id;
  // problems first
  const p = c.publication;
  if (p && require('./publish').interrupted(c)) add('block', ALL, `⛔ Team publishing stopped half-way${p.status === 'revealing' ? ' (it finishes by itself)' : ''}`, [`to:tann:${id}`, 'Open Announcement', '📣']);
  else if (p?.status === 'failed' && p.errors?.length && !c.announcement?.publishedAt) add('block', ALL, `⛔ Team publishing failed: ${U.fit(p.errors[0], 120)}`, [`to:tann:${id}`, 'Open Announcement', '📣']);
  if (c.announcement?.publishedAt) {
    const left = require('./publish').unresolvedOf(c).length;
    if (left) add('block', ALL, `⛔ ${plural(left, 'player has', 'players have')} no team role yet`, [`to:tra:${id}`, 'Fix Team Roles', '🔧']);
    if (p?.errors?.length) add('block', ALL, `⚠️ After publishing: ${U.fit(p.errors[0], 120)}`, [`to:tretry:${id}`, 'Check & Fix Channels', '🔧']);
  }
  for (const s of Object.values(c.sessions ?? {})) for (const pr of s.problems ?? []) add('block', ALL, `⚠️ Session #${s.no}: ${U.fit(pr, 140)}`, [`to:s:${id}:${s.id}`, `Open Session #${s.no}`, '📅']);
  if (!c.test && !S.tryoutTimes(c).length && ['setup', 'open'].includes(stage)) add('now', ['setup', 'open'], '📅 No tryout day and start time set yet (it goes on the panel, the website and the server\'s Events)', [`to:cedit:${id}`, 'Edit Dates', '✏️']);
  for (const ev of Object.values(c.dayEvents ?? {})) if (ev.error) { add('block', ALL, `⚠️ Server event: ${U.fit(ev.error, 140)}`, null); break; }
  if (store.status().failingSince) add('block', ALL, '⛔ The bot can\'t save its data right now: check the disk space in SparkedHost', null);
  // people waiting
  const next = nextSession(c);
  if (n.review) add('now', ['open', 'setup', 'tryouts'], `🟡 ${plural(n.review, 'application', 'applications')} awaiting review`, [`to:af:${id}:st.review`, 'Unreviewed', '🟡']);
  if (n.changed) add('now', ['open', 'tryouts', 'teams'], `✏️ ${plural(n.changed, 'application was', 'applications were')} updated after review`, [`to:af:${id}:st.changed`, 'Review Again', '✏️']);
  if (n.toInvite) add('now', ['open', 'tryouts'], `📨 ${plural(n.toInvite, 'reviewed competitive applicant has', 'reviewed competitive applicants have')} no tryout invitation yet`, next ? [`to:sinv:${id}:${next.id}`, 'Invite', '📨'] : [`to:snew:${id}`, 'Create Session', '➕']);
  if (n.reschedule) add('now', ['open', 'tryouts'], `🔁 ${plural(n.reschedule, 'applicant can\'t', 'applicants can\'t')} make the tryout`, [`to:rs:${id}`, 'Can\'t Make It', '🔁']);
  if (n.pending) add('now', ['open', 'tryouts'], `⏳ ${plural(n.pending, 'invitation is', 'invitations are')} unanswered`, [`to:af:${id}:st.invited`, 'Unanswered', '⏳']);
  if (n.dmFailed) add('later', [], `📭 ${plural(n.dmFailed, 'applicant has', 'applicants have')} closed DMs (they still see invitations in My Application)`, [`to:af:${id}:st.dmfail`, 'Closed DMs', '📭']);
  // on the day
  const live = liveSession(c);
  if (n.notCheckedIn && live) add('now', ['tryouts'], `☑️ ${plural(n.notCheckedIn, 'confirmed player isn\'t', 'confirmed players aren\'t')} checked in`, [`to:sci:${id}:${live.id}`, 'Check In', '☑️']);
  if (n.noGames) add('now', ['tryouts', 'teams'], `🟠 ${plural(n.noGames, 'checked-in player hasn\'t', 'checked-in players haven\'t')} played a trial game yet`, [`to:rot:${id}`, 'Player Rotation', '🔄']);
  if (n.fewGames) add('later', ['tryouts'], `🟡 ${plural(n.fewGames, 'player has', 'players have')} played clearly fewer games than the others`, [`to:rot:${id}`, 'Player Rotation', '🔄']);
  // teams and decisions
  if (['teams'].includes(stage) && n.awaitingPlacement) add('now', ['teams'], `🧩 ${plural(n.awaitingPlacement, 'applicant is', 'applicants are')} not on a team yet`, [`to:tun:${id}`, 'Not on a Team', '🧩']);
  if (n.decisionPending) add('later', ['teams', 'published'], `⏳ ${plural(n.decisionPending, 'applicant is', 'applicants are')} marked "decision pending"${c.announcement?.publishedAt ? ': send them their final result' : ''}`, [`to:af:${id}:st.pending`, 'Decision Pending', '⏳']);
  const rank = { block: 0, now: 1, later: 2 };
  return out.map((x, k) => ({ ...x, k })).sort((a, b) => rank[a.level] - rank[b.level] || a.k - b.k).slice(0, 14);
}

// ── Round settings ───────────────────────────────────────────
function roundScreen(i, c, top) {
  const g = GAMES[c.game];
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`**Status:** ${S.CAMPAIGN_STATUS[c.status].dot} ${S.CAMPAIGN_STATUS[c.status].label}`,
    `**Applications:** ${c.opensAt ? `open ${d(c.opensAt, 'f')}` : 'open as soon as you press Open Applications'} · deadline ${d(c.deadline, 'f')}`,
    `**Tryout:** ${c.tryoutAt ? `${d(c.tryoutAt, 'F')} (planned start)` : '— not set yet: press Edit Dates and add the tryout day and start time'}`,
    `**Teams announced:** ${d(c.announceAt)}`,
    `**Tracks:** ${c.tracks.map((t) => `${S.TRACKS[t].emoji} ${S.TRACKS[t].label}`).join(' · ')}`,
    `**Requirements:** ${c.requirements || '—'}`, `**Contact:** ${c.contact || '—'}`, `**Extra FAQ:** ${c.faq ? U.fit(c.faq, 200) : '—'}`);
  const admin = S.isAdmin(i);
  const row1 = [[`to:cedit:${c.id}`, 'Edit Dates', '✏️', ButtonStyle.Primary], [`to:cfaq:${c.id}`, 'Requirements & FAQ', '❔', ButtonStyle.Secondary]];
  if (c.status === 'draft' || c.status === 'closed') row1.push([`to:copen:${c.id}`, 'Open Applications', '🟢', ButtonStyle.Success]);
  if (c.status === 'open') row1.push([`to:cclose:${c.id}`, 'Close Applications', '🟡', ButtonStyle.Secondary]);
  const row2 = [[`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary], [`to:ccopy:${c.id}`, 'Copy as New Round', '📄', ButtonStyle.Secondary]];
  if (admin && c.status !== 'archived') row2.push([`to:carch:${c.id}`, 'Archive', '🗄️', ButtonStyle.Secondary]);
  if (admin && c.status === 'archived' && !c.purged) row2.push([`to:cpurge:${c.id}`, 'Delete Personal Data', '🧹', ButtonStyle.Danger]);
  return U.screen(U.note(`⚙️ Round Settings · ${g.short} · ${c.name}`, lines, 'info', 'Applications close by themselves at the deadline. Copy as New Round keeps the texts and settings, not the applicants.'), [
    U.menu(`to:ctracks:${c.id}`, 'Which teams does this round recruit for?', [
      { label: 'Competitive and Community Teams', value: 'competitive,community', default: c.tracks.length === 2 },
      { label: 'Competitive Teams only', value: 'competitive', default: c.tracks.length === 1 && c.tracks[0] === 'competitive' },
      { label: 'Community Teams only', value: 'community', default: c.tracks.length === 1 && c.tracks[0] === 'community' }]),
    U.buttons(row1), U.buttons(row2),
  ]);
}
function roundModal(c, { create = false, test = false } = {}) {
  const fields = [];
  fields.push(U.textField('name', 'Name', { value: c?.name, placeholder: 'e.g. Spring 2027', max: 60 }));
  if (create) fields.push(U.selectField('game', 'Game', ORDER.map((k) => ({ label: GAMES[k].name, value: k, emoji: GAMES[k].emoji })), { selected: [c?.game ?? 'lol'] }));
  fields.push(U.textField('tryout', 'Tryout day and start time', { value: fmtInput(c?.tryoutAt), placeholder: 'DD.MM.YYYY HH:MM, e.g. 16.01.2027 14:00', max: 20, required: false, hint: 'Shown on Discord, the website and in the server\'s Events' }));
  fields.push(U.textField('deadline', 'Application deadline', { value: fmtInput(c?.deadline), placeholder: 'DD.MM.YYYY HH:MM, e.g. 20.01.2027 23:59', max: 20, required: !test }));
  fields.push(U.textField('announce', 'Expected team announcement date', { value: fmtInput(c?.announceAt), placeholder: 'DD.MM.YYYY HH:MM (optional)', max: 20, required: false }));
  if (!create) fields.push(U.textField('opens', 'Applications open (optional)', { value: fmtInput(c?.opensAt), placeholder: 'DD.MM.YYYY HH:MM. Empty = when you press Open', max: 20, required: false }));
  return U.modal(create ? `to:m:${test ? 'newtest' : 'new'}` : `to:m:cedit:${c.id}`, create ? (test ? 'New Test Round' : 'New Recruitment Round') : 'Edit Dates', fields);
}
/** Read dates from the round form. Returns an error or null. */
const DEFAULT_REQ = 'NTNUI membership and the NTNUI E-Sport kontingent (team players also need a SiT training membership).';
function readRound(i, c, { create = false } = {}) {
  const when = (id) => { const t = U.text(i, id); if (!t) return { v: null }; const v = parseWhen(t); return v ? { v } : { err: `I couldn't read the date "${U.fit(t, 30)}". Write it like 20.01.2027 18:00.` }; };
  const dl = when('deadline'); const an = when('announce'); const op = create ? { v: null } : when('opens'); const tr = when('tryout');
  for (const x of [tr, dl, an, op]) if (x.err) return x.err;
  c.name = U.text(i, 'name') || c.name;
  if (create) c.game = U.picks(i, 'game')[0] ?? c.game;
  c.deadline = dl.v; c.announceAt = an.v; c.opensAt = op.v; c.tryoutAt = tr.v;
  if (create) c.requirements = DEFAULT_REQ;
  if (create && !GAMES[c.game]) return 'Pick a game for the round.';
  if (!c.name?.trim()) return 'Give the round a name.';
  if (c.deadline && c.opensAt && c.opensAt >= c.deadline) return 'Applications must open before the deadline.';
  return null;
}

// ── Setup ────────────────────────────────────────────────────
const SETUP = [
  { id: 'adminRoleId', type: 'role', label: 'Recruitment Admin role', why: 'Full recruitment control and final publication (the board always has it)' },
  { id: 'managerRoleId', type: 'role', label: 'Tryout Manager role (all games)', why: 'Manages every game\'s recruitment' },
  { id: 'gamerole', type: 'gamerole', label: 'Tryout Manager role for one game', why: 'e.g. a CS2 manager only sees CS2 applications' },
  { id: 'staffChannelId', type: 'channel', label: 'Managers\' channel', why: 'New applications, messages from applicants, problems' },
  { id: 'gamechannel', type: 'gamechannel', label: 'Managers\' channel for one game', why: 'Optional: keeps one game\'s applicants out of the shared channel' },
  { id: 'announceChannelId', type: 'channel', label: 'Team announcement channel', why: 'Where the joint team announcement is posted' },
  { id: 'categoryId', type: 'category', label: 'Category for tryout sessions', why: 'Session chat, waiting room and team voice channels go here' },
  { id: 'teamVoiceCategoryId', type: 'category', label: 'Category for team voice channels', why: 'Optional: shared category for team voice. Everyone sees it, only the team can join' },
  { id: 'reminders', type: 'text', label: 'Session reminders', why: 'When confirmed players get a reminder DM' },
  { id: 'teamNaming', type: 'text', label: 'Team channel naming', why: 'e.g. {game}-{team} → lol-ntnui-blue' },
  { id: 'retention', type: 'text', label: 'Data retention', why: 'When unfinished applications and archived rounds\' personal data are deleted' },
  { id: 'panel', type: 'panel', label: 'Post or move the public recruitment panel', why: 'The panel members apply from (one per server)' },
];
function setupScreen(i, top) {
  const s = S.settings(i.guildId);
  const show = (x) => {
    if (x.id === 'gamerole') return Object.entries(s.gameRoles ?? {}).filter(([, r]) => r).map(([g, r]) => `${GAMES[g]?.short} <@&${r}>`).join(' · ') || '—';
    if (x.id === 'gamechannel') return Object.entries(s.gameStaffChannels ?? {}).filter(([, r]) => r).map(([g, r]) => `${GAMES[g]?.short} <#${r}>`).join(' · ') || '— (every game uses the shared channel)';
    if (x.id === 'reminders') return (s.reminders ?? [86_400_000, 3_600_000]).map(humanOffset).join(' and ') + ' before';
    if (x.id === 'teamNaming') return `\`${s.teamNaming ?? '{game}-{team}'}\``;
    if (x.id === 'retention') { const r = Privacy().retention(i.guildId); return `unfinished applications ${r.draftDays ? `${r.draftDays} days after applications close` : 'kept (off)'} · archived rounds ${r.purgeDays ? `${r.purgeDays} days after archiving` : 'kept until you press Delete Personal Data (off)'}`; }
    if (x.id === 'panel') { const p = S.rec(i.guildId).panel; return p?.channelId ? `in <#${p.channelId}>` : 'not posted'; }
    const v = s[x.id];
    return v ? (x.type === 'role' ? `<@&${v}>` : `<#${v}>`) : '—';
  };
  const lines = [];
  if (top) lines.push(top, '');
  for (const x of SETUP) lines.push(`**${x.label}:** ${show(x)}`);
  return U.screen(U.note('🧰 Tryouts Setup', lines, 'info', 'One-time things. The board can always manage recruitment, even without these roles.'), [
    U.menu('to:setpick', 'Choose what to set up', SETUP.map((x) => ({ label: x.label, value: x.id, description: x.why }))),
    U.buttons([['pn:post:tryouts', 'Post or Move the Tryouts Panel', '🏆', ButtonStyle.Secondary], ['to:rounds', 'Recruitment Rounds', '📋', ButtonStyle.Secondary]]),
  ]);
}
function setupPicker(i, key, game) {
  const x = SETUP.find((y) => y.id === key);
  const back = U.buttons([['to:setup', 'Back', null, ButtonStyle.Secondary]]);
  if (!x) return setupScreen(i);
  if ((x.type === 'gamerole' || x.type === 'gamechannel') && !game) {
    return U.screen(U.note(`🧰 ${x.label}`, 'Which game?'), [U.menu(`to:setgame:${x.type}`, 'Pick a game', ORDER.map((k) => ({ label: GAMES[k].name, value: k, emoji: GAMES[k].emoji }))), back]);
  }
  if (x.type === 'role' || x.type === 'gamerole') {
    const id = x.type === 'gamerole' ? `to:setv:gamerole:${game}` : `to:setv:${key}`;
    return U.screen(U.note(`🧰 ${x.label}${game ? ` · ${GAMES[game].name}` : ''}`, `${x.why}.`), [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder('Pick a role')), U.buttons([['to:setup', 'Back', null, ButtonStyle.Secondary], [`to:setclear:${x.type === 'gamerole' ? `gamerole:${game}` : key}`, 'Remove', null, ButtonStyle.Danger]])]);
  }
  if (x.type === 'channel' || x.type === 'category' || x.type === 'panel' || x.type === 'gamechannel') {
    const menu = new ChannelSelectMenuBuilder().setCustomId(x.type === 'panel' ? 'to:postpanel' : x.type === 'gamechannel' ? `to:setv:gamechannel:${game}` : `to:setv:${key}`).setPlaceholder(x.type === 'category' ? 'Pick a category' : 'Pick a channel')
      .setChannelTypes(x.type === 'category' ? ChannelType.GuildCategory : ChannelType.GuildText);
    const extra = x.type === 'panel' ? 'Pick the same channel again to refresh it, or another one to move it. There is only ever one.'
      : x.type === 'gamechannel' ? `${GAMES[game].name}: new applications, messages from applicants and problems go here instead of the shared managers' channel. Make it a channel only ${GAMES[game].short} managers can see.`
        : `${x.why}.`;
    const clear = x.type === 'gamechannel' && S.settings(i.guildId).gameStaffChannels?.[game] ? U.buttons([[`to:setclear:gamechannel:${game}`, 'Use the Shared Channel Again', null, ButtonStyle.Secondary], ['to:setup', 'Back', null, ButtonStyle.Secondary]]) : back;
    return U.screen(U.note(`🧰 ${x.label}${game ? ` · ${GAMES[game].name}` : ''}`, extra), [new ActionRowBuilder().addComponents(menu), clear]);
  }
  return null; // text settings open a form
}

// ── Applications: filters, sorting, pages ───────────────────
const browse = new Map(); // `${guildId}:${userId}` → { cid, filters: [], sort, page } (each manager's own view)
const bkey = (i) => `${i.guildId}:${i.user.id}`;
const SORTS = { newest: 'Newest first', rank: 'Current rank', peak: 'Season peak', name: 'Name', trials: 'Fewest trial games' };
// 2.0: filters are grouped (Discord shows at most 25 entries per dropdown, so one big menu used to cut options off).
// Pick a group, then tick what you want in it. Inside a group the picks are OR (Top or Jungle), between groups AND.
const FILTER_GROUPS = {
  status: { label: 'Application status', emoji: '🟡', keys: ['st'] },
  track: { label: 'Track', emoji: '🏆', keys: ['track'] },
  roles: { label: 'Roles', emoji: '🎭', keys: ['role', 'sec'] },
  rank: { label: 'Rank', emoji: '📈', keys: ['rank', 'peak'] },
  avail: { label: 'Availability', emoji: '🗓️', keys: ['day', 'com'] },
  sessions: { label: 'Tryout sessions', emoji: '📅', keys: ['sess', 'avail', 'ci'] },
  trials: { label: 'Trial games', emoji: '🎮', keys: ['tr'] },
  placement: { label: 'Team placement & notes', emoji: '🧩', keys: ['pl', 'rec'] },
};
const groupOf = (value) => Object.entries(FILTER_GROUPS).find(([, g]) => g.keys.includes(String(value).split(':')[0]))?.[0] ?? null;
function filterOptions(c, group = null) {
  const g = GAMES[c.game];
  const all = {
    status: [
      { label: 'Awaiting review', value: 'st:review' }, { label: 'Reviewed', value: 'st:reviewed' }, { label: 'Invited, not answered yet', value: 'st:invited' },
      { label: 'Confirmed for a tryout', value: 'st:confirmed' }, { label: 'Can\'t make the tryout', value: 'st:reschedule' }, { label: 'Direct Community candidate', value: 'st:direct' },
      { label: 'Updated since review', value: 'st:changed' }, { label: 'DM failed (closed DMs)', value: 'st:dmfail' }, { label: 'Decision pending', value: 'st:pending' },
      { label: 'Shortlisted 📌', value: 'st:short' }, { label: 'Has an evaluation 📋', value: 'st:evald' }, { label: 'Returning player (last check-in)', value: 'st:returning' },
      { label: 'Withdrawn', value: 'st:withdrawn' }],
    track: ['competitive', 'community', 'both'].filter((t) => (t === 'both' ? c.tracks.length > 1 : c.tracks.includes(t))).map((t) => ({ label: S.TRACKS[t].label, value: `track:${t}`, emoji: S.TRACKS[t].emoji })),
    roles: [...g.roles.map((r) => ({ label: `${r.label} (main role)`, value: `role:${r.id}` })), ...g.roles.map((r) => ({ label: `${r.label} (second role)`, value: `sec:${r.id}` }))],
    rank: [...rankBands(c.game).map((b) => ({ label: `Now: ${b.label}`, value: `rank:${b.min}` })), ...rankBands(c.game).map((b) => ({ label: `Season peak: ${b.label}`, value: `peak:${b.min}` }))],
    avail: [...S.DAYS.map(([id, label]) => ({ label: `Free on ${label}s`, value: `day:${id}` })), ...S.COMMITMENT.map((x) => ({ label: `Commitment: ${x.label}`, value: `com:${x.id}` }))],
    sessions: S.sessionsSorted(c).filter((x) => x.status !== 'cancelled').flatMap((x) => [
      { label: `Invited to Session #${x.no}`, value: `sess:${x.id}` }, { label: `Said they can attend Session #${x.no}`, value: `avail:${x.id}` }, { label: `Checked in at Session #${x.no}`, value: `ci:${x.id}` }]),
    trials: [{ label: 'Has played trial games', value: 'tr:yes' }, { label: 'Has not played yet', value: 'tr:no' }, { label: 'Played fewer games than most', value: 'tr:few' }],
    placement: [{ label: 'On a draft team', value: 'pl:yes' }, { label: 'Not on a team yet', value: 'pl:no' }, { label: 'No recommendation yet', value: 'rec:none' },
      ...Object.entries(S.REC).map(([k, v]) => ({ label: `Recommendation: ${v.label}`, value: `rec:${k}`, emoji: v.emoji }))],
  };
  if (group) return all[group] ?? [];
  return Object.values(all).flat();
}
const trialCount = (c, uid) => S.trialsOf(c, uid).filter((t) => t.done).length;
/** Does an application match a typed search? Name, Discord username, game account (IGN) or Discord id. */
function matchesSearch(c, a, q) {
  if (!q) return true;
  const n = String(q).toLowerCase().trim();
  let ign = '';
  try { ign = String(GAMES[c.game].ign(a.account ?? {}) ?? ''); } catch { /* */ }
  return [a.name, a.username, ign, a.uid, a.account?.riotId, a.account?.battletag].some((x) => x && String(x).toLowerCase().includes(n));
}
const gidOf = (c) => store.guildIds().find((g) => store.guild(g).recruitment?.campaigns?.[c.id] === c) ?? null;
function applyFilters(c, filters, sort, q = null) {
  const groups = {};
  for (const f of filters) { const [k, v] = f.split(':'); (groups[k] ??= []).push(v); }
  const withdrawn = groups.st?.includes('withdrawn');
  let list = Object.values(c.apps).filter((a) => (withdrawn ? true : a.status !== 'withdrawn')).filter((a) => matchesSearch(c, a, q));
  const played = list.map((a) => trialCount(c, a.uid));
  const avg = played.length ? played.reduce((x, y) => x + y, 0) / played.length : 0;
  const test = {
    track: (a, v) => a.track === v,
    st: (a, v) => (v === 'short' ? Boolean(a.shortlist) : v === 'evald' ? (a.notes ?? []).some((n) => n.kind === 'eval') : v === 'returning' ? Boolean(require('./insights').returningOf(gidOf(c), c.game, a.uid)) : v === 'direct' ? a.direct : v === 'withdrawn' ? a.status === 'withdrawn' : v === 'changed' ? Boolean(a.changed)
      : v === 'dmfail' ? S.invitesOf(c, a.uid).some((x) => x.invite.dm === 'failed' && ['pending', 'confirmed'].includes(x.invite.status))
        : v === 'pending' ? (a.outcome === 'pending' || a.decision === 'pending' || a.rec === 'further') : S.stage(c, a).id === v || (v === 'reviewed' && a.status === 'reviewed')),
    role: (a, v) => a.primary === v,
    sec: (a, v) => a.secondary === v,
    rank: (a, v) => (a.current?.score ?? -1) >= Number(v),
    peak: (a, v) => (a.peak?.score ?? -1) >= Number(v),
    tr: (a, v) => { const k = trialCount(c, a.uid); return v === 'yes' ? k > 0 : v === 'no' ? k === 0 : v === 'few' ? avg >= 1 && k < avg - 0.99 : true; },
    pl: (a, v) => (S.teamOf(c, a.uid) ? v === 'yes' : v === 'no'),
    sess: (a, v) => Boolean(c.sessions[v]?.invites?.[a.uid] && !['replaced', 'withdrawn'].includes(c.sessions[v].invites[a.uid].status)),
    avail: (a, v) => (a.sessionAvail ?? []).includes(v),
    ci: (a, v) => Boolean(c.sessions[v]?.checkedIn?.[a.uid]),
    day: (a, v) => (a.days ?? []).includes(v),
    com: (a, v) => a.commitment === v,
    rec: (a, v) => (v === 'none' ? !a.rec : a.rec === v),
  };
  for (const [k, vals] of Object.entries(groups)) list = list.filter((a) => vals.some((v) => test[k]?.(a, v) ?? true)); // OR inside a group, AND between groups
  const by = {
    newest: (a, b) => b.submittedAt - a.submittedAt,
    rank: (a, b) => (b.current?.score ?? -1) - (a.current?.score ?? -1),
    peak: (a, b) => (b.peak?.score ?? -1) - (a.peak?.score ?? -1),
    name: (a, b) => String(a.name).localeCompare(String(b.name)),
    trials: (a, b) => trialCount(c, a.uid) - trialCount(c, b.uid) || String(a.name).localeCompare(String(b.name)),
  }[sort] ?? (() => 0);
  return list.sort(by);
}
const PER_PAGE = 10;
/** This manager's view of a round's applications (filters, search, sort, page): kept while they click around. */
function viewOf(i, c) {
  const cur = browse.get(bkey(i));
  const st = cur?.cid === c.id ? cur : { cid: c.id, filters: [], sort: 'newest', page: 0, q: null, group: null };
  browse.set(bkey(i), st);
  return st;
}
function filterSummary(c, st) {
  const opts = filterOptions(c);
  const parts = st.filters.map((f) => opts.find((o) => o.value === f)?.label ?? f);
  if (st.q) parts.unshift(`🔎 "${U.fit(st.q, 30)}"`);
  return parts;
}
function appsScreen(i, c, top) {
  const st = viewOf(i, c);
  const g = GAMES[c.game];
  const list = applyFilters(c, st.filters, st.sort, st.q);
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  st.page = Math.min(st.page, pages - 1);
  const page = list.slice(st.page * PER_PAGE, (st.page + 1) * PER_PAGE);
  const lines = [];
  if (top) lines.push(top, '');
  const parts = filterSummary(c, st);
  lines.push(parts.length ? `**Showing:** ${parts.join(' · ')}` : '**All applicants.** Narrow it down with **Filter by…**, or search by name or game account.');
  lines.push(`**Sorted by:** ${SORTS[st.sort] ?? SORTS.newest} · **${list.length}** found`, '');
  if (!page.length) lines.push(Object.keys(c.apps).length ? 'Nobody matches. Clear a filter or the search to see more.' : 'No applications yet. They show up here as soon as people apply.');
  for (const a of page) {
    const stg = S.stage(c, a);
    const trials = trialCount(c, a.uid);
    lines.push(`${stg.dot} **${a.name}**${a.changed ? ' ✏️' : ''} · ${S.TRACKS[a.track]?.emoji} · ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)} · ${S.shortRank(a.current)} (peak ${S.shortRank(a.peak)})${trials ? ` · 🎮 ${trials}` : ''}${a.rec ? ` · ${S.REC[a.rec].emoji}` : ''}`);
  }
  const groupMenu = st.group
    ? U.pagedMenu(i, `to:afset:${c.id}:${st.group}`, `${FILTER_GROUPS[st.group].emoji} ${FILTER_GROUPS[st.group].label}: tick what to show, then click away`,
      filterOptions(c, st.group).map((o) => ({ ...o, default: st.filters.includes(o.value) })), { min: 0, max: 25 })
    : U.menu(`to:afg:${c.id}`, 'Filter by…', Object.entries(FILTER_GROUPS).filter(([k]) => filterOptions(c, k).length).map(([k, x]) => {
      const n = st.filters.filter((f) => groupOf(f) === k).length;
      return { label: `${x.label}${n ? ` (${n} on)` : ''}`, value: k, emoji: x.emoji, description: U.fit(filterOptions(c, k).slice(0, 4).map((o) => o.label).join(', '), 100) };
    }));
  return U.screen(U.note(`🗂️ Applications · ${g.short} · ${c.name}`, lines, 'info', `Page ${st.page + 1} of ${pages}. Your filters are kept while you open applicants and come back.`), [
    groupMenu,
    page.length ? U.menu(`to:aopen:${c.id}`, 'Open an applicant', page.map((a) => ({ label: a.name, value: a.uid, description: `${S.stage(c, a).label} · ${S.shortRank(a.current)} · ${roleLabel(c.game, a.primary)}`, emoji: S.stage(c, a).dot }))) : null,
    U.buttons([[`to:apage:${c.id}:${st.page - 1}`, 'Previous', '◀️', ButtonStyle.Secondary, st.page <= 0], [`to:apage:${c.id}:${st.page + 1}`, 'Next', '▶️', ButtonStyle.Secondary, st.page >= pages - 1],
      [`to:asort:${c.id}`, `Sort: ${SORTS[st.sort] ?? SORTS.newest}`, '↕️', ButtonStyle.Secondary], [`to:asearch:${c.id}`, st.q ? 'Change Search' : 'Search', '🔎', ButtonStyle.Secondary],
      [`to:aclear:${c.id}`, 'Clear All', null, ButtonStyle.Secondary, !st.filters.length && !st.q && !st.group]]),
    U.buttons([[`to:aquick:${c.id}`, `Quick Review${list.length ? ` (${list.length})` : ''}`, '⚡', ButtonStyle.Success, !list.length], [`to:abulk:${c.id}`, 'Bulk Actions', '📦', ButtonStyle.Secondary, !list.length],
      [`to:export:${c.id}`, 'Export Spreadsheet', '📄', ButtonStyle.Secondary], [`to:cmp:${c.id}`, 'Compare', '⚖️', ButtonStyle.Secondary], [`to:dash:${c.id}`, 'Dashboard', null, ButtonStyle.Secondary]]),
  ]);
}

// ── 📦 Bulk actions (always with a preview of exactly who is affected) ──
// 2.1: every preview gets its OWN single-use action id (in the green button). An old confirmation button can never run
// a newer preview, a second press does nothing, and before anything happens the previewed people, their applications,
// their invitations and the session are compared with the moment of the preview: if anything that matters changed,
// nothing happens and an updated preview is shown instead.
const bulkKey = (i, c) => `${bkey(i)}:${c.id}`;
const bulkPending = new Map(); // action id → { key, by, cid, kind, sid, uids, fp, at }
const bulkLatest = new Map(); // bulkKey → the newest action id (the screen shows that one)
const BULK_TTL = 15 * 60_000;
const newActionId = () => require('crypto').randomBytes(6).toString('hex');
function bulkPlan(c, kind, list, sid) {
  const s = sid ? c.sessions[sid] : null;
  if (kind === 'review') {
    const go = list.filter((a) => a.status === 'submitted');
    return { go, skip: list.length - go.length, why: 'already reviewed, invited or withdrawn' };
  }
  if (kind === 'invite' && s) {
    const go = list.filter((a) => a.status !== 'withdrawn' && !['pending', 'confirmed'].includes(s.invites[a.uid]?.status));
    const moving = go.filter((a) => { const cur = S.currentInvite(c, a.uid); return cur && cur.session.id !== s.id; });
    return { go, skip: list.length - go.length, why: `already invited to Session #${s.no} or withdrawn`, moving };
  }
  return { go: [], skip: list.length, why: '' };
}
/** Everything a bulk action depends on, as one string: if it differs from the preview's, the preview is out of date. */
function bulkFingerprint(c, kind, uids, sid) {
  const s = sid ? c.sessions[sid] : null;
  const people = uids.map((u) => {
    const a = c.apps[u];
    if (!a) return [u, 'gone'];
    const cur = S.currentInvite(c, u);
    return [u, a.status, a.updatedAt ?? a.submittedAt ?? 0, a.changed ? 1 : 0, s ? (s.invites[u]?.status ?? '-') : '', cur ? `${cur.session.id}:${cur.invite.status}` : '-'];
  });
  const round = [c.status, L.finalised(c) ? 1 : 0, c.publication?.status ?? '-'];
  const sess = s ? [s.id, s.status, s.ver ?? 0, s.start] : [];
  return require('crypto').createHash('sha1').update(JSON.stringify([kind, people, round, sess])).digest('hex').slice(0, 16);
}
/** Make a single-use preview id (shared by the Discord bulk screen and the website). key = whose "latest preview" it is. */
function bulkCreate({ key, by, c, kind, sid, uids }) {
  const id = newActionId();
  for (const [k, v] of bulkPending) if (Date.now() - v.at > BULK_TTL) bulkPending.delete(k);
  bulkPending.set(id, { key, by, cid: c.id, kind, sid, uids: [...uids], fp: bulkFingerprint(c, kind, uids, sid), at: Date.now() });
  bulkLatest.set(key, id);
  return id;
}
const newBulk = (i, c, kind, sid, uids) => bulkCreate({ key: bulkKey(i, c), by: i.user.id, c, kind, sid, uids });
function bulkScreen(i, c, top) {
  const st = viewOf(i, c);
  const list = applyFilters(c, st.filters, st.sort, st.q);
  const id = bulkLatest.get(bulkKey(i, c));
  const pend = id ? bulkPending.get(id) : null;
  const lines = [];
  if (top) lines.push(top, '');
  const parts = filterSummary(c, st);
  const rows = [];
  if (pend) {
    // the preview shows exactly the people captured when it was made (not whatever the list holds now)
    const plan = bulkPlan(c, pend.kind, pend.uids.map((u) => c.apps[u]).filter(Boolean), pend.sid);
    const s = pend.sid ? c.sessions[pend.sid] : null;
    lines.push(pend.kind === 'review' ? `**Mark as reviewed: ${plan.go.length}**` : `**Invite to Session #${s?.no} (${d(s?.start, 'f')}): ${plan.go.length}**`);
    lines.push(plan.go.length ? U.nameList(plan.go.map((a) => a.name), 1500) : 'Nobody: everyone in the list is already done.');
    if (plan.skip) lines.push(`-# ${plan.skip} skipped (${plan.why}).`);
    if (plan.moving?.length) lines.push(`⚠️ ${plan.moving.length} already have an invitation to another session; it will be replaced: ${U.nameList(plan.moving.map((a) => a.name), 400)}`);
    if (pend.kind === 'invite') lines.push('-# Each person gets the invitation by DM (or in My Application if their DMs are closed).');
    lines.push(`-# Preview made ${d(pend.at, 'R')}. This button works once; if anything changes before you press it, you'll see an updated preview first.`);
    rows.push(U.buttons([[`to:abulkgo:${c.id}:${id}`, pend.kind === 'review' ? `Mark ${plan.go.length} Reviewed` : `Send ${plan.go.length} Invitation${plan.go.length === 1 ? '' : 's'}`, '✅', ButtonStyle.Success, !plan.go.length], [`to:abulk:${c.id}`, 'Cancel', null, ButtonStyle.Secondary]]));
  } else {
    lines.push(`Bulk actions work on the **${list.length}** applicant${list.length === 1 ? '' : 's'} in your current list${parts.length ? ` (${parts.join(' · ')})` : ' (everyone)'}.`, 'Pick an action: you\'ll see exactly who it affects before anything happens.');
    const sessions = S.sessionsSorted(c).filter((x) => ['planned', 'live'].includes(x.status));
    rows.push(U.buttons([[`to:abulkprep:${c.id}:review`, 'Mark Reviewed…', '✅', ButtonStyle.Primary, L.finalised(c)]]));
    if (sessions.length && !L.finalised(c)) rows.push(U.pagedMenu(i, `to:abulkinv:${c.id}`, 'Invite everyone in the list to…', sessions.map((x) => ({ label: `Session #${x.no} · ${Sessions().fmtDate(x.start)}`, value: x.id, description: Sessions().inviteSummary(x) }))));
  }
  rows.push(U.buttons([[`to:apps:${c.id}`, 'Back to Applications', null, ButtonStyle.Secondary]]));
  return U.screen(U.note('📦 Bulk Actions', lines, pend ? 'warn' : 'info', 'Nothing happens until you press the green button. Rosters and placements are never changed in bulk.'), rows);
}
/**
 * Run a confirmed bulk preview (Discord and the website). Single use; nothing happens when the preview expired or
 * anything it depends on changed (then a NEW preview is made and returned). →
 *   { expired } · { changed, token, plan } · { error, code } · { ok, kind: 'review', count } · { ok, kind: 'invite', result, text }
 */
async function bulkExecute({ client, gid, by, c, id, onStart = null }) {
  const pend = id ? bulkPending.get(id) : null;
  if (pend) { bulkPending.delete(id); if (bulkLatest.get(pend.key) === id) bulkLatest.delete(pend.key); } // single use
  if (!pend || pend.by !== by || pend.cid !== c.id || Date.now() - pend.at > BULK_TTL) return { expired: true };
  if (L.finalised(c)) return { error: 'Recruitment is finished. Nothing was changed.', code: 'closed' };
  if (pend.sid && !c.sessions[pend.sid]) return { error: 'That session no longer exists. Nothing was changed.', code: 'not_found' };
  if (pend.kind === 'invite') { const b = L.canInvite(c, c.sessions[pend.sid]); if (b) return { error: `${b.reason} Nothing was changed.`, code: b.code }; }
  if (bulkFingerprint(c, pend.kind, pend.uids, pend.sid) !== pend.fp) {
    const token = bulkCreate({ key: pend.key, by, c, kind: pend.kind, sid: pend.sid, uids: pend.uids });
    return { changed: true, token, plan: bulkPlan(c, pend.kind, pend.uids.map((u) => c.apps[u]).filter(Boolean), pend.sid) };
  }
  const plan = bulkPlan(c, pend.kind, pend.uids.map((u) => c.apps[u]).filter(Boolean), pend.sid);
  if (pend.kind === 'review') {
    const was = plan.go.map((a) => [a, a.status]);
    for (const a of plan.go) { if (a.status !== 'reviewed') S.noteReview(a, by); a.status = 'reviewed'; }
    S.history(c, by, `marked ${plan.go.length} applications reviewed (bulk)`);
    try { store.persist('the reviewed marks'); } catch (err) {
      for (const [a, st] of was) a.status = st;
      c.log?.pop();
      store.save();
      return { error: `Nothing was changed: ${err.message}.`, code: 'persist' };
    }
    if (client) refreshStaffPanel(client, gid);
    return { ok: true, kind: 'review', count: plan.go.length };
  }
  const s = c.sessions[pend.sid];
  await onStart?.();
  const out = await Sessions().sendInvites(client, gid, c, s, plan.go.map((a) => a.uid), by);
  if (out.error) return { error: out.error, code: 'persist' };
  if (client) refreshStaffPanel(client, gid);
  return { ok: true, kind: 'invite', result: out, text: Sessions().inviteResultText(out, s) };
}
/** Run a confirmed bulk action from the Discord screen. Returns a screen. */
async function runBulk(i, c, id) {
  const out = await bulkExecute({ client: i.client, gid: i.guildId, by: i.user.id, c, id, onStart: () => i.deferUpdate?.().catch(() => {}) });
  if (out.expired) return bulkScreen(i, c, '⌛ That confirmation button is no longer valid (it was already used, replaced by a newer preview, or expired). Nothing was changed: pick the action again.');
  if (out.changed) return bulkScreen(i, c, '🔄 **Something changed since that preview** (another manager or an applicant acted, or the session changed). Nothing was done yet: check the updated list below and press the button again.');
  if (out.error) return out.code === 'persist' && out.kind !== 'invite' && !/sent/.test(out.error) ? bulkScreen(i, c, `⚠️ ${out.error}`) : appsScreen(i, c, `⚠️ ${out.error}`);
  if (out.kind === 'review') return appsScreen(i, c, `✅ ${out.count} marked as reviewed.`);
  return appsScreen(i, c, out.text);
}

// ── One applicant (private, managers only) ───────────────────
function applicantScreen(i, c, uid, top, { back } = {}) {
  const g = GAMES[c.game];
  const a = c.apps[uid];
  if (!a) return U.screen(U.note('⚠️ Not Found', 'That application no longer exists.', 'bad'), [U.buttons([[`to:apps:${c.id}`, 'Back', null, ButtonStyle.Secondary]])]);
  const stg = S.stage(c, a);
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${stg.dot} **${stg.label}**${a.rec ? ` · ${S.REC[a.rec].emoji} ${S.REC[a.rec].label}` : ''}${a.direct ? ' · 🤝 Direct Community candidate' : ''}${a.decision === 'pending' && !c.announcement?.publishedAt ? ' · ⏳ Decision pending' : ''}`);
  if (a.changed) lines.push(`✏️ **Updated since you looked at it** (${d(a.changed.at, 'R')}): ${a.changed.fields.join(', ')}. Mark it reviewed again when you've checked.`);
  const as = S.applicantStage(c, a);
  lines.push(`-# The applicant sees: ${as.dot} ${as.label}`);
  const In = require('./insights');
  if (a.shortlist) lines.push(`📌 **Shortlisted** by <@${a.shortlist.by}> ${d(a.shortlist.at, 'R')} (a marker for the managers, nothing else)`);
  const ret = In.returningText(In.returningOf(i.guildId, c.game, uid));
  if (ret) lines.push(ret);
  const curInv = S.currentInvite(c, uid);
  const clash = curInv ? In.conflictsOf(i.guildId, c, uid, curInv.session) : [];
  if (clash.length) lines.push(`⚠️ **Clash:** Session #${curInv.session.no} overlaps with ${In.conflictText(clash)} in another game's tryouts.`);
  lines.push(`${S.userLabel(a)} · @${a.username ?? a.name} · applied ${d(a.submittedAt)}${a.updatedAt && a.updatedAt !== a.submittedAt ? ` · edited ${d(a.updatedAt)}` : ''}`);
  const links = g.links(a.account).map((l) => `[${l.label}](${l.url})`);
  let inhouse = null;
  try {
    const IH = require('../inhouse')._;
    if (IH.GAMES[c.game] && IH.profileOf(i.guildId, uid, c.game)) {
      const stt = IH.statsOf(i.guildId, c.game)[uid] ?? { w: 0, l: 0 };
      inhouse = `🎮 Registered for inhouses · ${stt.w}W ${stt.l}L (open /profile for more)`;
    }
  } catch { /* inhouse not loaded */ }
  const ver = a.verified ? `\nRiot API: ${a.verified.text}${a.verified.missing ? ' ⚠️' : ' ✅'} · checked ${d(a.verified.at)}` : '';
  const trials = S.trialsOf(c, uid);
  const invs = S.invitesOf(c, uid);
  const team = S.teamOf(c, uid);
  const fields = [
    { name: 'Game', value: `**${g.ign(a.account)}** · ${links.join(' · ') || '—'}${a.account.agents ? `\nAgents: ${a.account.agents}` : ''}${a.account.heroes ? `\nHeroes: ${a.account.heroes}` : ''}${inhouse ? `\n${inhouse}` : ''}` },
    { name: 'Rank', value: `Current: ${S.rankLine(a.current)}\nSeason peak: ${S.rankLine(a.peak)}${ver}` },
    { name: 'Preferences', value: `${S.TRACKS[a.track]?.emoji} ${S.TRACKS[a.track]?.label}\n${roleLabel(c.game, a.primary)} (primary) · ${roleLabel(c.game, a.secondary)} (secondary)`, inline: true },
    { name: 'Availability', value: `${(a.days ?? []).map((x) => S.DAYS.find((y) => y[0] === x)?.[1].slice(0, 3)).join(', ') || '—'}\n${S.COMMITMENT.find((x) => x.id === a.commitment)?.label ?? '—'}${a.sessionAvail?.length ? `\nCan attend: ${a.sessionAvail.map((sid) => c.sessions[sid] ? `#${c.sessions[sid].no}` : null).filter(Boolean).join(', ')}` : ''}`, inline: true },
  ];
  if (a.experience || a.extra) fields.push({ name: 'From the applicant', value: [a.experience ? `**Experience:** ${a.experience}` : null, a.extra ? `**Other:** ${a.extra}` : null].filter(Boolean).join('\n') });
  if (invs.length) fields.push({ name: `Invitations${invs.length > 5 ? ` (${invs.length}, newest 5)` : ''}`, value: invs.slice(-5).map(({ session: s, invite: v }) => `${Sessions().INVITE_LABEL[v.status] ?? v.status} · #${s.no} ${d(s.start)}${v.dm === 'failed' ? ' · ⚠️ DM failed (sees it in My Application)' : ''}${s.checkedIn?.[uid] ? ' · checked in' : ''}`).join('\n') });
  if (trials.length) fields.push({ name: `Trial Games (${trials.filter((t) => t.done).length} played)`, value: trials.slice(-8).map((t) => `${t.done ? '✓' : '○'} #${t.session.no}·G${t.game.no} ${GAMES[c.game].sides[t.side]} ${slotLabel(c, t.slot)}`).join('\n') });
  const notes = a.notes ?? [];
  if (notes.length) fields.push({ name: `Observations (${notes.length})`, value: U.fit(`${notes.slice(-3).reverse().map((x) => `${x.kind === 'eval' ? '📋 ' : ''}${d(x.at)} <@${x.by}>${x.where ? ` · ${x.where}` : ''}: ${U.fit(x.text, 200)}`).join('\n')}${notes.length > 3 ? `\n-# … and ${notes.length - 3} earlier (History shows them all)` : ''}`, 1024) });
  if (team) fields.push({ name: 'Team Formation (private)', value: `${team.name} · ${S.TRACKS[team.track]?.short}${c.announcement?.publishedAt ? ' · announced' : ' · draft'}` });
  const e = U.card({ title: `👤 ${a.name}`, lines, fields, note: 'Private to Tryout Managers. The applicant never sees observations, recommendations or drafts.' });
  const final = L.finalised(c) || a.status === 'withdrawn';
  const pendingAfter = c.announcement?.publishedAt && a.outcome === 'pending';
  // ⚡ Quick review: previous / next in the manager's current (filtered) list, so they never lose their place
  const view = browse.get(bkey(i));
  const order = view?.cid === c.id ? applyFilters(c, view.filters, view.sort, view.q).map((x) => x.uid) : [];
  const at = order.indexOf(uid);
  const prev = at > 0 ? order[at - 1] : null;
  const next = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  const reviewRow = at >= 0 && !back ? U.buttons([
    [prev ? `to:a:${c.id}:${prev}` : `to:a:${c.id}:${uid}:noprev`, 'Previous', '◀️', ButtonStyle.Secondary, !prev],
    [`to:arevn:${c.id}:${uid}`, a.status === 'submitted' || a.changed ? (next ? 'Mark Reviewed & Next' : 'Mark Reviewed') : (next ? 'Next' : 'Done'), '✅', ButtonStyle.Success, a.status === 'withdrawn' && !next],
    [next ? `to:a:${c.id}:${next}` : `to:a:${c.id}:${uid}:nonext`, 'Next', '▶️', ButtonStyle.Secondary, !next],
    [`to:apps:${c.id}`, `List (${at + 1}/${order.length})`, '🗂️', ButtonStyle.Secondary]]) : null;
  return U.screen(e, [
    reviewRow,
    U.menu(`to:arec:${c.id}:${uid}`, 'Recommendation (internal, not a decision)', [{ label: 'No recommendation', value: 'none', default: !a.rec }, ...Object.entries(S.REC).map(([k, v]) => ({ label: v.label, value: k, emoji: v.emoji, default: a.rec === k }))]),
    U.buttons([
      a.changed ? [`to:arev:${c.id}:${uid}`, 'Mark Changes Reviewed', '✅', ButtonStyle.Success, a.status === 'withdrawn'] : [`to:arev:${c.id}:${uid}`, a.status === 'submitted' ? 'Mark Reviewed' : 'Mark Unreviewed', a.status === 'submitted' ? '✅' : '↩️', a.status === 'submitted' ? ButtonStyle.Success : ButtonStyle.Secondary, final],
      [`to:ainv:${c.id}:${uid}`, 'Invite to Session', '📨', ButtonStyle.Primary, final || !Object.values(c.sessions).some((s) => s.status === 'planned' || s.status === 'live')],
      [`to:adir:${c.id}:${uid}`, a.direct ? 'Not a Direct Community Pick' : 'Direct Community Candidate', '🤝', ButtonStyle.Secondary, final || !S.wantsCommunity(a)],
      [`to:anote:${c.id}:${uid}`, 'Add Observation', '📝', ButtonStyle.Secondary],
      [`to:ahist:${c.id}:${uid}`, 'History', '🕓', ButtonStyle.Secondary]]),
    U.buttons([...(reviewRow ? [] : [back ?? [`to:apps:${c.id}`, 'Back to Applications', null, ButtonStyle.Secondary]]), [`to:dash:${c.id}`, 'Dashboard', null, ButtonStyle.Secondary],
      ...(pendingAfter ? [[`to:apend:${c.id}:${uid}`, 'Send Final Result: Not Placed', '📮', ButtonStyle.Primary]] : !final ? [[`to:adec:${c.id}:${uid}`, a.decision === 'pending' ? 'Decision Not Pending' : 'Mark Decision Pending', '⏳', ButtonStyle.Secondary]] : []),
      ...(S.isAdmin(i) && !S.isFake(uid) ? [[`to:aforget:${c.id}:${uid}`, 'Delete This Person\'s Data', '🧹', ButtonStyle.Danger]] : [])]),
    U.buttons([[`to:slt:${c.id}:${uid}`, a.shortlist ? 'Remove From Shortlist' : 'Shortlist', '📌', ButtonStyle.Secondary, a.status === 'withdrawn' && !a.shortlist],
      [`to:evl:${c.id}:${uid}`, 'Add Evaluation', '📋', ButtonStyle.Secondary], [`to:cmp:${c.id}`, 'Compare', '⚖️', ButtonStyle.Secondary], U.dash(`${c.id}/applications/${uid}`)]),
  ]);
}
const slotLabel = (c, slot) => GAMES[c.game].slots.find((s) => s.id === slot)?.label ?? slot;

/** Full trial history, teammates and every observation for one applicant. */
function historyScreen(i, c, uid) {
  const a = c.apps[uid];
  const trials = S.trialsOf(c, uid);
  const mates = {};
  for (const t of trials.filter((x) => x.done)) for (const who of Object.values(t.game.teams[t.side] ?? {})) if (who && who !== uid) mates[who] = (mates[who] ?? 0) + 1;
  const lines = [];
  lines.push('**Trial games**');
  lines.push(trials.length ? trials.map((t) => `${t.done ? '✓ played' : '○ upcoming'} · Session #${t.session.no} Game ${t.game.no} · ${GAMES[c.game].sides[t.side]} · ${slotLabel(c, t.slot)}`).join('\n') : '—');
  const top = Object.entries(mates).sort((x, y) => y[1] - x[1]).slice(0, 10);
  lines.push('', '**Played with**', top.length ? top.map(([u, n]) => `${c.apps[u]?.name ?? u} ×${n}`).join(' · ') : '—');
  lines.push('', '**Observations**');
  lines.push((a?.notes ?? []).length ? a.notes.slice(-15).map((x) => `${d(x.at, 'f')} <@${x.by}>${x.where ? ` · ${x.where}` : ''}\n> ${U.fit(x.text, 300)}`).join('\n') : '—');
  return U.screen(U.note(`🕓 ${a?.name ?? uid} · History`, lines, 'info', 'Private to Tryout Managers.'), [U.buttons([[`to:a:${c.id}:${uid}`, 'Back', null, ButtonStyle.Secondary], [`to:anote:${c.id}:${uid}`, 'Add Observation', '📝', ButtonStyle.Secondary]])]);
}

/** Save an observation. where = "Session #01 · Game 2" etc. */
function addNote(c, uid, by, textValue, where) {
  const a = c.apps[uid];
  if (!a || !textValue) return false;
  (a.notes ??= []).push({ id: Date.now().toString(36), by, at: Date.now(), text: String(textValue).slice(0, 500), where: where ?? null });
  S.history(c, by, `added an observation on ${a.name}`);
  store.save();
  return true;
}


// ── 📘 First-time manager guide (2.0) ─────────────────────────
// Five short pages a new Tryout Manager can read in two minutes, plus a practice round with fake applicants.
const GUIDE = [
  { title: 'How Recruitment Works', lines: [
    'One **recruitment round** = one game, one semester. Every round moves through five stages, and the **Dashboard** always shows the stage and the one thing to do next (the green button):',
    '🛠️ **Set up** → 📝 **Applications** → 🎮 **Tryouts** → 🧩 **Teams** → 📣 **Published**',
    '', 'You only ever see the games you manage. Nothing you do here is shown to applicants unless a screen says so: observations, recommendations and draft teams are always private.',
    'You decide everything. The bot never picks or places players by itself.'] },
  { title: 'Before Applications Open', lines: [
    '1. **Round Settings → Edit Dates**: the application deadline, the tryout day and start time, and the expected announcement date. All times are Norwegian time.',
    '2. **Preview Public Panel** to see what members will see.', '3. **Open Applications**. The round appears on the recruitment panel and the website, and applications close by themselves at the deadline.'] },
  { title: 'Reviewing and Inviting', lines: [
    '• **Applications → Filter by…** narrows the list (status, track, roles, rank, availability, sessions, trial games, placement). **Search** finds a name or game account.',
    '• **⚡ Quick Review** walks through your list one by one: read, add an observation if you like, then **Mark Reviewed & Next**. Your filters stay put.',
    '• Invite from the applicant\'s profile, from the session (**Invite Applicants**), or for the whole list at once with **📦 Bulk Actions** (you see exactly who is invited before anything is sent).',
    '• The Dashboard\'s **Needs your attention** list tells you who hasn\'t answered and who can\'t make it.'] },
  { title: 'On the Tryout Day', lines: [
    '1. Dashboard → **Start Session**. The bot makes the session chat and waiting room.',
    '2. **Check In** the players who arrive (or check in everyone in the waiting room).',
    '3. **New Trial Game**: put players in slots, publish, and the bot moves them to voice. The session screen shows who is playing, who is free, how many games each person has played, and who hasn\'t played yet.',
    '4. After a game, use **Add an observation about…** on the game screen. Short and factual helps most.',
    '5. **End Session** when you\'re done. Observations and games are kept.'] },
  { title: 'Forming and Announcing Teams', lines: [
    '1. **Form Teams**: create teams or link an existing team (its category, channels and role are reused, never deleted).',
    '2. **Not on a Team** shows everyone still unplaced.', '3. **Prepare Announcement**: check the public text and the result each applicant will get, then publish. The bot gives roles and makes channels in safe steps and can resume after a restart.',
    '', '🧪 **Practise first:** a test round is private, full of fake applicants, sends no real DMs and posts nothing public. Clean it up when you\'re done.'] },
];
function guideScreen(i, page = 0) {
  const k = Math.max(0, Math.min(GUIDE.length - 1, Number(page) || 0));
  const p = GUIDE[k];
  return U.screen(U.note(`📘 Manager Guide · ${k + 1}/${GUIDE.length} · ${p.title}`, p.lines, 'info', 'Open this guide any time from the Tryouts Panel or the Dashboard.'), [
    U.buttons([[`to:guide:${k - 1}`, 'Previous', '◀️', ButtonStyle.Secondary, k === 0], [`to:guide:${k + 1}`, 'Next', '▶️', ButtonStyle.Primary, k === GUIDE.length - 1],
      ['to:newtest', 'Practise With a Test Round', '🧪', ButtonStyle.Success], ['to:dash', 'Dashboard', '📊', ButtonStyle.Secondary]]),
  ]);
}

// ── Buttons ──────────────────────────────────────────────────
/** The campaign in a button, checked: the person must manage that game. */
function guard(i, cid) {
  const c = S.campaign(i.guildId, cid);
  if (!c) return { error: 'That recruitment round no longer exists.' };
  if (!S.canManageCampaign(i, c)) return { error: `Only Tryout Managers for ${GAMES[c.game]?.name ?? 'this game'} can open this.` };
  return { c };
}

async function onButton(i, parts) {
  const [, action, a1, a2] = parts;
  const gid = i.guildId;
  if (!S.isManager(i)) return U.sayNew(i, '⚠️ Hold up', DENY, 'bad');

  if (action === 'guide') return U.show(i, guideScreen(i, a1));
  if (action === 'rounds' || action === 'hub') return U.show(i, roundsScreen(i));
  if (action === 'games') return U.show(i, gamesScreen(i));
  if (action === 'gamepick' || action === 'game') { const r = guard(i, action === 'game' ? a1 : U.picked(i)[0]); return r.error ? U.say(i, '⚠️ Hold up', r.error, 'bad') : U.show(i, gameScreen(i, r.c)); }
  if (action === 'dash' && !a1) {
    const list = visibleCampaigns(i).filter((c) => !c.test);
    const pick = list.length === 1 ? list[0] : null;
    return U.show(i, pick ? dashboard(i, pick) : roundsScreen(i));
  }
  if (action === 'dashpick') { if (U.turnPage(i)) return U.show(i, roundsScreen(i)); const r = guard(i, U.picked(i)[0]); return r.error ? U.say(i, '⚠️ Hold up', r.error, 'bad') : U.show(i, dashboard(i, r.c)); }
  if (action === 'setup') { if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins (and the board) can change the setup.', 'bad'); return U.show(i, setupScreen(i)); }
  if (action === 'setpick' || action === 'setgame') {
    if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins (and the board) can change the setup.', 'bad');
    const key = action === 'setgame' ? (a1 === 'gamechannel' ? 'gamechannel' : 'gamerole') : i.values?.[0];
    const s = S.settings(gid);
    if (key === 'reminders') return i.showModal(U.modal('to:m:setrem', 'Session reminders', [U.textField('v', 'When to remind confirmed players', { value: (s.reminders ?? [86_400_000, 3_600_000]).map((ms) => (ms % 86_400_000 === 0 ? `${ms / 86_400_000}d` : ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : `${ms / 60_000}m`)).join(', '), hint: 'Before the session, e.g. "1d, 1h". Empty = no reminders', required: false, max: 40 })]));
    if (key === 'retention') {
      const r = Privacy().retention(gid);
      return i.showModal(U.modal('to:m:setret', 'Data retention', [
        U.textField('drafts', 'Delete unfinished applications after (days)', { value: r.draftDays ?? '', required: false, max: 3, placeholder: 'e.g. 30. Empty = off', hint: 'Counted from when applications close. Only rounds not taking applications.' }),
        U.textField('purge', 'Delete personal data of archived rounds after', { value: r.purgeDays ?? '', required: false, max: 3, placeholder: 'e.g. 180 (days). Empty = off', hint: 'Days after archiving. Rosters and anonymous numbers are kept.' }),
      ]));
    }
    if (key === 'teamNaming') return i.showModal(U.modal('to:m:setname', 'Team channel naming', [U.textField('v', 'Channel name pattern', { value: s.teamNaming ?? '{game}-{team}', hint: '{game} = lol, val, cs2, ow, dl · {team} = the team name', max: 40 })]));
    return U.show(i, setupPicker(i, key, action === 'setgame' ? i.values?.[0] : null));
  }
  if (action === 'setv' || action === 'setclear') {
    if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins (and the board) can change the setup.', 'bad');
    const s = S.settings(gid);
    const v = action === 'setclear' ? null : i.values?.[0] ?? i.roles?.first?.()?.id ?? i.channels?.first?.()?.id ?? null;
    if (a1 === 'gamerole') s.gameRoles[a2] = v;
    else if (a1 === 'gamechannel') { if (!GAMES[a2]) return U.show(i, setupScreen(i)); (s.gameStaffChannels ??= {})[a2] = v; }
    else if (SETUP.some((x) => x.id === a1 && ['role', 'channel', 'category'].includes(x.type))) s[a1] = v;
    else return U.show(i, setupScreen(i, '⚠️ That setting no longer exists.'));
    store.save();
    return U.show(i, setupScreen(i, `✅ ${SETUP.find((x) => x.id === a1)?.label ?? 'Setting'} ${v ? 'saved' : 'removed'}.`));
  }
  if (action === 'postpanel') {
    if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins (and the board) can post the public panel.', 'bad');
    const id = i.values?.[0] ?? i.channels?.first?.()?.id;
    const ch = id ? await i.client.channels.fetch(id).catch(() => null) : null;
    if (!ch) return U.say(i, '⚠️ Hold up', 'I can\'t see that channel.', 'bad');
    const P = require('../panels');
    const res = await P.placeMessage(i.client, () => S.rec(gid).panel, ch, Apply().panelMessage(gid), { lockKey: `panel:${gid}:recruit` });
    if (res.failed) return U.say(i, '⚠️ Hold up', P.placeText(res, ch), 'bad');
    S.rec(gid).panel = { channelId: ch.id, messageId: res.message.id, updatedAt: Date.now() };
    store.save();
    return U.show(i, setupScreen(i, `✅ ${P.placeText(res, ch).replace('The panel', 'The recruitment panel')}`));
  }
  if (action === 'new') return i.showModal(roundModal(null, { create: true }));
  if (action === 'newtest') return i.showModal(U.modal('to:m:newtest', 'New Test Round', [
    U.selectField('game', 'Game', ORDER.map((k) => ({ label: GAMES[k].name, value: k, emoji: GAMES[k].emoji })), { selected: ['lol'] }),
    U.selectField('size', 'How many fake applicants?', [12, 20, 30, 40].map((n) => ({ label: `${n} applicants`, value: String(n) })), { selected: ['30'] }),
  ]));

  // Everything below is about one round, and checked for that round's game
  const r = guard(i, a1);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (action === 'dash') return U.show(i, dashboard(i, c));
  if (action === 'cset') return U.show(i, roundScreen(i, c));
  if (action === 'cedit') { const b = L.canEditRound(c); return b ? U.show(i, roundScreen(i, c, `⚠️ ${b.reason}`)) : i.showModal(roundModal(c)); }
  if (action === 'cfaq') return i.showModal(U.modal(`to:m:cfaq:${c.id}`, 'Requirements & FAQ', [
    U.textField('req', 'Eligibility & membership requirements', { value: c.requirements, long: true, max: 500, required: false }),
    U.textField('contact', 'How to reach the Tryout Managers', { value: c.contact, placeholder: 'e.g. DM @Emil or use Contact Tryout Managers', max: 200, required: false }),
    U.textField('faq', 'Extra FAQ text (optional)', { value: c.faq, long: true, max: 1500, required: false, hint: 'Shown under the standard FAQ' }),
  ]));
  if (action === 'ctracks') {
    const b = L.canEditRound(c);
    if (b) return U.show(i, roundScreen(i, c, `⚠️ ${b.reason}`));
    c.tracks = String(i.values?.[0] ?? 'competitive,community').split(',');
    store.save();
    Apply().refreshPanel(i.client, gid);
    return U.show(i, roundScreen(i, c, '✅ Tracks saved.'));
  }
  if (action === 'copen') {
    const blocked = L.canOpenApplications(c); // a finished (completed or archived) round is never reopened
    if (blocked) return U.show(i, roundScreen(i, c, `⚠️ ${blocked.reason}`));
    c.status = 'open';
    S.history(c, i.user.id, 'opened applications');
    store.save();
    Apply().refreshPanel(i.client, gid);
    refreshStaffPanel(i.client, gid);
    return U.show(i, roundScreen(i, c, `✅ Applications are open${c.opensAt && c.opensAt > Date.now() ? ` from ${d(c.opensAt, 'f')}` : ''}.${S.rec(gid).panel?.channelId || c.test ? '' : ' Post the public panel from 🧰 Setup so members can apply.'}`));
  }
  if (action === 'cclose') {
    const blocked = L.canCloseApplications(c);
    if (blocked) return U.show(i, roundScreen(i, c, `⚠️ ${blocked.reason}`));
    c.status = 'closed';
    S.history(c, i.user.id, 'closed applications');
    store.save();
    Apply().refreshPanel(i.client, gid);
    return U.show(i, roundScreen(i, c, '✅ Applications are closed. Applicants can still see their application, confirm sessions and update availability.'));
  }
  if (action === 'carch') {
    if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins can archive a round.', 'bad');
    if (Object.values(c.sessions).some((s) => s.status === 'live')) return U.show(i, roundScreen(i, c, '⚠️ End the live tryout session first.'));
    if (require('./publish').rosterLocked(c) && !c.announcement?.publishedAt) return U.show(i, roundScreen(i, c, '⚠️ The teams are being published right now. Archive it when that is finished.'));
    c.status = 'archived';
    c.archivedAt = Date.now();
    c.drafts = {};
    S.history(c, i.user.id, 'archived the round');
    store.save();
    require('./events').syncCampaign(i.client, gid, c).catch(() => {});
    Apply().refreshPanel(i.client, gid);
    return U.show(i, roundScreen(i, c, '🗄️ Archived. Rosters and records are kept; it no longer shows on the public panel.'));
  }
  if (action === 'cpurge') {
    if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins can do this.', 'bad');
    return U.say(i, '🧹 Delete Personal Data?', ['This removes, for every applicant in this archived round: profile links, account names, ranks, availability, written answers, observations, recommendations, another-time notes, unfinished applications and the managers\' history lines. My posts about this round in the managers\' channel are deleted too.', 'Kept: who applied (Discord id and name), their track, the final team rosters, and anonymous numbers (how many applied, were placed …).', '', 'Not reachable: DMs already sent, spreadsheets already downloaded and older backups (they rotate out within 30 days). See docs/PRIVACY.md.', '', 'This can\'t be undone.'], 'warn',
      [U.buttons([[`to:cpurgeyes:${c.id}`, 'Delete Personal Data', null, ButtonStyle.Danger], [`to:cset:${c.id}`, 'Cancel', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'cpurgeyes') {
    if (!S.isAdmin(i) || c.status !== 'archived') return U.say(i, '⚠️ Hold up', 'Only archived rounds, and only Recruitment Admins.', 'bad');
    await i.deferUpdate?.().catch(() => {});
    const res = await Privacy().purgeCampaign(i.client, c, i.user.id);
    return U.show(i, roundScreen(i, c, `🧹 Personal data deleted (${res.drafts} unfinished application${res.drafts === 1 ? '' : 's'}, ${res.lines} history lines, ${res.msgs} managers' channel post${res.msgs === 1 ? '' : 's'}). Rosters and anonymous numbers are kept.${res.left ? ` ⚠️ ${res.left} old post${res.left === 1 ? '' : 's'} couldn't be deleted (channel gone or no access): delete them by hand.` : ''}`));
  }
  if (action === 'ccopy') {
    const n = S.newCampaign(gid, { name: `${c.name} (copy)`, game: c.game, tracks: [...c.tracks], requirements: c.requirements, contact: c.contact, faq: c.faq, by: i.user.id, test: false });
    return U.show(i, roundScreen(i, n, '📄 New round created from the template. Set its dates and tryout time (Edit Dates), then Open Applications.'));
  }
  if (action === 'preview') return U.show(i, { ...Apply().panelMessage(gid, { only: c }), flags: (1 << 15) | (1 << 6) }, { fresh: true });
  if (action === 'apps') return U.show(i, appsScreen(i, c));
  if (action === 'tools') return U.show(i, toolsScreen(i, c));
  if (action === 'af') { // a shortcut from the dashboard: the applications list with one filter applied
    const f = String(a2 ?? '').replace('.', ':');
    const st = { cid: c.id, filters: filterOptions(c).some((o) => o.value === f) ? [f] : [], sort: 'newest', page: 0, q: null, group: null };
    browse.set(bkey(i), st);
    return U.show(i, appsScreen(i, c));
  }
  if (action === 'afilter') { const st = viewOf(i, c); Object.assign(st, { filters: i.values ?? [], page: 0 }); return U.show(i, appsScreen(i, c)); } // (menus posted before 2.0)
  if (action === 'afg') { const st = viewOf(i, c); st.group = FILTER_GROUPS[i.values?.[0]] ? i.values[0] : null; return U.show(i, appsScreen(i, c)); }
  if (action === 'afset') {
    const st = viewOf(i, c);
    const grp = FILTER_GROUPS[a2] ? a2 : null;
    if (!grp) return U.show(i, appsScreen(i, c));
    const opts = filterOptions(c, grp);
    const before = st.filters.filter((f) => groupOf(f) === grp);
    const nowPicks = U.mergePicks(i, i.customId, opts, before); // only the entries on the page shown change
    if (U.turnPage(i)) { st.filters = [...st.filters.filter((f) => groupOf(f) !== grp), ...nowPicks]; return U.show(i, appsScreen(i, c)); }
    st.filters = [...st.filters.filter((f) => groupOf(f) !== grp), ...nowPicks];
    st.group = null; st.page = 0;
    return U.show(i, appsScreen(i, c));
  }
  if (action === 'aclear') { const st = viewOf(i, c); Object.assign(st, { filters: [], q: null, group: null, page: 0 }); return U.show(i, appsScreen(i, c)); }
  if (action === 'asearch') return i.showModal(U.modal(`to:m:asearch:${c.id}`, 'Search Applications', [U.textField('q', 'Name, Discord username or game account', { value: viewOf(i, c).q ?? '', required: false, max: 60, hint: 'Part of a name works. Empty = clear the search.' })]));
  if (action === 'aquick') {
    const st = viewOf(i, c);
    const list = applyFilters(c, st.filters, st.sort, st.q);
    const first = list.find((x) => x.status === 'submitted' || x.changed) ?? list[0];
    return first ? U.show(i, applicantScreen(i, c, first.uid, `⚡ Quick review: ${list.length} in your list. Use **Mark Reviewed & Next** to go through them; your filters stay as they are.`)) : U.show(i, appsScreen(i, c, 'Nobody in the list to review.'));
  }
  if (action === 'arevn') { // ✅ Mark Reviewed & Next
    const a = c.apps[a2];
    const st = viewOf(i, c);
    const order = applyFilters(c, st.filters, st.sort, st.q).map((x) => x.uid);
    let note = null;
    if (a && a.status !== 'withdrawn' && !L.finalised(c)) {
      if (a.changed) { delete a.changed; if (a.status === 'submitted') { a.status = 'reviewed'; S.noteReview(a, i.user.id); } note = `✅ ${a.name}: changes checked.`; S.history(c, i.user.id, `checked the changes ${a.name} made`); }
      else if (a.status === 'submitted') { a.status = 'reviewed'; S.noteReview(a, i.user.id); note = `✅ ${a.name} marked as reviewed.`; S.history(c, i.user.id, `reviewed ${a.name}`); }
      if (note) { store.save(); refreshStaffPanel(i.client, gid); }
    }
    // the next one in the same list (the list may have changed: if "Awaiting review" is on, they just left it)
    const after = applyFilters(c, st.filters, st.sort, st.q).map((x) => x.uid);
    const k = order.indexOf(a2);
    const nextUid = order.slice(k + 1).find((u) => after.includes(u)) ?? null;
    if (!nextUid) return U.show(i, appsScreen(i, c, `${note ? `${note} ` : ''}🎉 That was the last one in your list.`));
    return U.show(i, applicantScreen(i, c, nextUid, note));
  }
  if (action === 'abulk') { const old = bulkLatest.get(bulkKey(i, c)); if (old) bulkPending.delete(old); bulkLatest.delete(bulkKey(i, c)); return U.show(i, bulkScreen(i, c)); }
  if (action === 'abulkprep' || action === 'abulkinv') {
    if (action === 'abulkinv' && U.turnPage(i)) return U.show(i, bulkScreen(i, c));
    const st = viewOf(i, c);
    const list = applyFilters(c, st.filters, st.sort, st.q);
    const sid = action === 'abulkinv' ? U.picked(i)[0] : null;
    if (action === 'abulkinv' && (!sid || !c.sessions[sid])) return U.show(i, bulkScreen(i, c, '⚠️ That session no longer exists.'));
    const old = bulkLatest.get(bulkKey(i, c));
    if (old) bulkPending.delete(old); // a new preview makes the previous confirmation button useless
    newBulk(i, c, sid ? 'invite' : 'review', sid, list.map((x) => x.uid));
    return U.show(i, bulkScreen(i, c));
  }
  if (action === 'abulkgo') return U.show(i, await runBulk(i, c, a2));
  if (action === 'export' || action === 'exportgo') return require('./export').onButton(i, c, action, a2);
  if (action === 'apage') { const st = browse.get(bkey(i)) ?? { cid: c.id, filters: [], sort: 'newest' }; st.page = Math.max(0, Number(a2) || 0); browse.set(bkey(i), st); return U.show(i, appsScreen(i, c)); }
  if (action === 'asort') { const st = browse.get(bkey(i)) ?? { cid: c.id, filters: [], page: 0 }; const keys = Object.keys(SORTS); st.sort = keys[(keys.indexOf(st.sort ?? 'newest') + 1) % keys.length]; browse.set(bkey(i), st); return U.show(i, appsScreen(i, c)); }
  if (action === 'aopen') return U.show(i, applicantScreen(i, c, i.values?.[0]));
  if (action === 'a') return U.show(i, applicantScreen(i, c, a2));
  if (action === 'ahist') return U.show(i, historyScreen(i, c, a2));
  if (action === 'aforget' || action === 'aforgetyes') {
    if (!S.isAdmin(i)) return U.say(i, '⚠️ Hold up', 'Only Recruitment Admins can delete someone\'s data.', 'bad');
    const a = c.apps[a2];
    if (action === 'aforget') {
      return U.say(i, `🧹 Delete ${a?.name ?? 'this person'}'s Data?`, ['For when someone asks to be forgotten. In **every** recruitment round this removes their application, unfinished application, observations, notes and their name in the managers\' history, and my posts about them in the managers\' channel.', 'If they were placed on a team, the roster keeps their Discord id and name.', '', 'This can\'t be undone.'], 'warn',
        [U.buttons([[`to:aforgetyes:${c.id}:${a2}`, 'Delete Their Data', null, ButtonStyle.Danger], [`to:a:${c.id}:${a2}`, 'Cancel', null, ButtonStyle.Secondary]])]);
    }
    if (require('./publish').rosterLocked(c) && !c.announcement?.publishedAt) return U.say(i, '⚠️ Hold up', 'The teams are being published right now. Try again when that is finished.', 'bad');
    await i.deferUpdate?.().catch(() => {});
    const res = await Privacy().forgetApplicant(i.client, gid, a2, i.user.id);
    return U.show(i, roundsScreen(i, `🧹 Deleted from ${res.rounds} round${res.rounds === 1 ? '' : 's'}${res.kept ? ` (kept on ${res.kept} team roster${res.kept === 1 ? '' : 's'}: id and name only)` : ''}, ${res.msgs} managers' channel post${res.msgs === 1 ? '' : 's'} removed.`));
  }
  if (action === 'arev') {
    const a = c.apps[a2];
    if (!a || a.status === 'withdrawn') return U.show(i, applicantScreen(i, c, a2));
    if (a.changed) { // only clears the "updated" flag
      delete a.changed;
      if (a.status === 'submitted') { a.status = 'reviewed'; S.noteReview(a, i.user.id); }
      S.history(c, i.user.id, `checked the changes ${a.name} made`);
      store.save();
      refreshStaffPanel(i.client, gid);
      return U.show(i, applicantScreen(i, c, a2, '✅ Changes checked.'));
    }
    if (L.finalised(c)) return U.show(i, applicantScreen(i, c, a2, '⚠️ Recruitment is finished.'));
    a.status = a.status === 'submitted' ? 'reviewed' : 'submitted';
    S.history(c, i.user.id, `${a.status === 'reviewed' ? 'reviewed' : 'un-reviewed'} ${a.name}`);
    store.save();
    refreshStaffPanel(i.client, gid);
    return U.show(i, applicantScreen(i, c, a2, a.status === 'reviewed' ? '✅ Marked as reviewed.' : '↩️ Back to awaiting review.'));
  }
  if (action === 'adec') { // "decision pending": the applicant gets that as their result when the teams are announced
    const a = c.apps[a2];
    if (!a || a.status === 'withdrawn' || L.finalised(c)) return U.show(i, applicantScreen(i, c, a2, '⚠️ That can\'t be changed anymore.'));
    a.decision = a.decision === 'pending' ? null : 'pending';
    S.history(c, i.user.id, `${a.decision ? 'marked' : 'unmarked'} ${a.name} as decision pending`);
    store.save();
    return U.show(i, applicantScreen(i, c, a2, a.decision ? '⏳ Marked as decision pending (private). If they are not on a team when the teams are announced, they are told their placement is still being decided, not that they weren\'t placed.' : 'No longer marked as decision pending.'));
  }
  if (action === 'apend') { // after the announcement: close an open decision as "not placed"
    const a = c.apps[a2];
    if (!a || a.outcome !== 'pending' || !c.announcement?.publishedAt) return U.show(i, applicantScreen(i, c, a2, '⚠️ This applicant has no pending decision.'));
    await i.deferUpdate?.().catch(() => {});
    a.outcome = 'notplaced';
    const text = 'Thank you for your patience. We couldn\'t offer you a spot on a team this round. We\'d love to see you at our inhouses and events, and in the next recruitment round!';
    S.addUpdate(a, text);
    S.history(c, i.user.id, `sent ${a.name} their final result (not placed)`);
    store.save();
    const dm = await Apply().dmUser(i.client, a.uid, { embeds: [U.card({ title: `💜 ${GAMES[c.game].name} Team Recruitment`, lines: [text], note: c.name })] }, c);
    return U.show(i, applicantScreen(i, c, a2, `📮 Final result sent${dm === 'sent' ? ' by DM' : dm === 'failed' ? ' (their DMs are closed: it is in their My Application)' : ''}.`));
  }
  if (action === 'adir') {
    const a = c.apps[a2];
    if (!a) return U.show(i, applicantScreen(i, c, a2));
    if (L.finalised(c)) return U.show(i, applicantScreen(i, c, a2, '⚠️ Recruitment is finished.'));
    if (!S.wantsCommunity(a)) return U.show(i, applicantScreen(i, c, a2, '⚠️ This applicant only applied for Competitive Teams. Ask them first before considering them for a Community Team.'));
    a.direct = !a.direct;
    if (a.direct && a.status === 'submitted') { a.status = 'reviewed'; S.noteReview(a, i.user.id); }
    S.history(c, i.user.id, `${a.direct ? 'marked' : 'unmarked'} ${a.name} as a direct Community candidate`);
    store.save();
    return U.show(i, applicantScreen(i, c, a2, a.direct ? '🤝 Marked as a direct Community placement candidate. They are not told: placements are revealed in the joint announcement.' : 'Removed the direct Community mark.'));
  }
  if (action === 'arec') {
    const a = c.apps[a2];
    if (!a) return U.show(i, applicantScreen(i, c, a2));
    const v = i.values?.[0];
    a.rec = v && v !== 'none' ? v : null;
    store.save();
    return U.show(i, applicantScreen(i, c, a2, `Recommendation: ${a.rec ? S.REC[a.rec].label : 'none'} (internal only).`));
  }
  if (action === 'anote') return i.showModal(U.modal(`to:m:note:${c.id}:${a2}`, `Observation · ${U.fit(c.apps[a2]?.name ?? '', 25)}`, [U.textField('text', 'Observation', { long: true, max: 500, hint: 'Short and factual, relevant to team formation', placeholder: 'e.g. Good shot-calling as jungle in game 2, calm under pressure' })]));
  if (action === 'ainv') return Sessions().inviteOneScreen(i, c, a2);
  return null;
}

async function onModal(i, parts) {
  const [, , kind, a1, a2] = parts;
  const gid = i.guildId;
  if (!S.isManager(i)) return U.sayNew(i, '⚠️ Hold up', DENY, 'bad');
  if (kind === 'new') {
    const c = { tracks: ['competitive', 'community'] };
    const err = readRound(i, c, { create: true });
    if (err) return U.sayNew(i, '⚠️ Hold up', err, 'bad');
    if (!S.isManager(i, c.game)) return U.sayNew(i, '⚠️ Hold up', `You don't manage ${GAMES[c.game].name} recruitment.`, 'bad');
    const n = S.newCampaign(gid, { ...c, by: i.user.id });
    syncEvents(i, n);
    return U.show(i, roundScreen(i, n, `✅ **${n.name}** created. Check the details, then press **Open Applications**.`));
  }
  if (kind === 'newtest') {
    const game = U.picks(i, 'game')[0] ?? 'lol';
    if (!S.isManager(i, game)) return U.sayNew(i, '⚠️ Hold up', `You don't manage ${GAMES[game].name} recruitment.`, 'bad');
    const c = await Test().createTestRound(i, game, Number(U.picks(i, 'size')[0] ?? 30));
    return U.show(i, dashboard(i, c, '🧪 **Test round ready.** It is private and filled with fake applicants. Try everything; then press **Test Tools → Clean Up**.'));
  }
  if (kind === 'setret') {
    if (!S.isAdmin(i)) return U.sayNew(i, '⚠️ Hold up', 'Only Recruitment Admins can change the setup.', 'bad');
    const num = (id) => { const t = U.text(i, id); if (!t) return { v: null }; const v = Number(t); return Number.isInteger(v) && v >= 1 && v <= 3650 ? { v } : { err: true }; };
    const dr = num('drafts'); const pu = num('purge');
    if (dr.err || pu.err) return U.show(i, setupScreen(i, '⚠️ Write a whole number of days (1-3650), or leave it empty to turn it off.'));
    S.settings(gid).retention = { draftDays: dr.v, purgeDays: pu.v, setBy: i.user.id, setAt: Date.now() };
    store.save();
    return U.show(i, setupScreen(i, `✅ Data retention saved.${dr.v || pu.v ? ' It runs automatically from now on.' : ' Both are off: nothing is deleted on its own.'}`));
  }
  if (kind === 'setrem' || kind === 'setname') {
    if (!S.isAdmin(i)) return U.sayNew(i, '⚠️ Hold up', 'Only Recruitment Admins can change the setup.', 'bad');
    const s = S.settings(gid);
    const v = U.text(i, 'v');
    if (kind === 'setrem') {
      if (!v) s.reminders = [];
      else { const offs = parseOffsets(v); if (!offs) return U.show(i, setupScreen(i, '⚠️ Write reminders like `1d, 1h` or `30m`.')); s.reminders = offs; }
    } else {
      if (!v.includes('{team}')) return U.show(i, setupScreen(i, '⚠️ The pattern needs `{team}` in it.'));
      s.teamNaming = v;
    }
    store.save();
    return U.show(i, setupScreen(i, '✅ Saved.'));
  }
  const r = guard(i, a1);
  if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (kind === 'cedit') {
    const b = L.canEditRound(c);
    if (b) return U.show(i, roundScreen(i, c, `⚠️ ${b.reason}`));
    const copy = { ...c };
    const err = readRound(i, copy);
    if (err) return U.show(i, roundScreen(i, c, `⚠️ ${err}`));
    Object.assign(c, { name: copy.name, deadline: copy.deadline, announceAt: copy.announceAt, opensAt: copy.opensAt, tryoutAt: copy.tryoutAt });
    delete c.openedShown;
    if (c.status === 'closed' && c.deadline && c.deadline > Date.now() && c.closedByDeadline && !L.canOpenApplications(c)) { c.status = 'open'; delete c.closedByDeadline; }
    store.save();
    Apply().refreshPanel(i.client, gid);
    syncEvents(i, c);
    return U.show(i, roundScreen(i, c, `✅ Saved.${c.tryoutAt && !c.test ? ' The tryout day is added to the server\'s Events within a minute.' : ''}`));
  }
  if (kind === 'cfaq') {
    c.requirements = U.text(i, 'req');
    c.contact = U.text(i, 'contact');
    c.faq = U.text(i, 'faq');
    store.save();
    Apply().refreshPanel(i.client, gid);
    return U.show(i, roundScreen(i, c, '✅ Saved.'));
  }
  if (kind === 'asearch') {
    const st = viewOf(i, c);
    st.q = U.text(i, 'q') || null; st.page = 0;
    return U.show(i, appsScreen(i, c, st.q ? null : 'Search cleared.'));
  }
  if (kind === 'note') {
    const where = a2 && parts[5] ? Sessions().whereText(c, parts[5], parts[6]) : null;
    const okNote = addNote(c, a2, i.user.id, U.text(i, 'text'), where);
    if (parts[5]) return Sessions().afterNote(i, c, parts[5], parts[6], okNote);
    return U.show(i, applicantScreen(i, c, a2, okNote ? '📝 Observation saved (managers only).' : '⚠️ Nothing saved.'));
  }
  return null;
}

/** Applications close by themselves at the deadline (checked every 30 s). */
function tick(client) {
  for (const gid of store.guildIds()) {
    const r = store.guild(gid).recruitment;
    if (!r?.campaigns) continue;
    let changed = false;
    for (const c of Object.values(r.campaigns)) {
      if (c.status === 'open' && c.deadline && Date.now() >= c.deadline) {
        c.status = 'closed';
        c.closedByDeadline = true;
        S.history(c, 'bot', 'closed applications at the deadline');
        changed = true;
      }
      if (c.status === 'open' && c.opensAt && Date.now() >= c.opensAt && !c.openedShown) { c.openedShown = true; changed = true; } // the panel switches to "open"
      if (c.drafts) for (const [uid, dr] of Object.entries(c.drafts)) if (Date.now() - (dr?.startedAt ?? 0) > 30 * 86_400_000) { delete c.drafts[uid]; changed = true; }
    }
    if (changed) { store.save(); Apply().refreshPanel(client, gid); refreshStaffPanel(client, gid); }
  }
}

/** For exports: this manager's current list. */
const _view = (i, c) => { const st = viewOf(i, c); return { ...st, list: applyFilters(c, st.filters, st.sort, st.q) }; };

module.exports = { bulkCreate, bulkExecute, guideScreen, GUIDE, _view, FILTER_GROUPS, filterOptions, matchesSearch, bulkPlan, bulkFingerprint, _bulk: { bulkPending, bulkLatest }, stageOf, toolsScreen, gamesScreen, gameScreen, statusLine, attention, refreshStaffPanel, roundsScreen, dashboard, roundScreen, setupScreen, appsScreen, applicantScreen, historyScreen, applyFilters, addNote, guard, onButton, onModal, tick, visibleCampaigns, slotLabel, SETUP };
