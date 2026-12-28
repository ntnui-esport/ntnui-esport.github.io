// ─── 🛠️ Board panel ─────────────────────────────────────────
// A pinned panel with buttons for everything admin-related, so nobody has to remember /commands.
//
// The panel builds itself from the bot's commands: every admin command option becomes a step —
// pick a member / channel / role / game from a list, then fill in a short form for text and numbers —
// and then the exact same code as the old /command runs. New commands show up in the panel by themselves.
//
// Members keep their own /commands (/stats, /profile, …). Admin commands are no longer registered with
// Discord (see deploy-commands.js), so the / menu stays short for everyone.
//
// Also here: 📨 DM as the board (with warnings log and a "Reply to the board" button), End Season, and the
// 📋 Team Check-In button (who is staying next semester? See src/modules/checkin/).

const {
  SlashCommandBuilder, PermissionFlagsBits: PF, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
  StringSelectMenuBuilder, UserSelectMenuBuilder, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, MentionableSelectMenuBuilder,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, SectionBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail } = require('../util/embeds');
const { autoDefer } = require('../util/defer');
const { bannerFor, titleCase, keepCase } = require('../util/brand');

const allModules = () => require('./index');
const IH = () => require('./inhouse')._;

/** Commands members keep in the / menu. Everything else lives in this panel. */
const MEMBER_COMMANDS = new Set(['stats', 'leaderboard', 'profile', 'win', 'settings', 'wrapped', 'duo', 'studiepoeng', 'feedback', 'ticket', 'panel', 'verify']);

/**
 * Every private screen behind the posted panels. Three panels share this code:
 *   board   — the Board Panel (/panel): board-wide work, plus shortcuts to the feature panels
 *   inhouse — the Inhouse Staff Panel (posted in the staff channel, see panels.js)
 *   aktiv   — the aktivHverdag Panel (posted in the organisers' channel, see panels.js)
 * access: who may open the screen — board · inhouse (board + inhouse staff) · aktiv (board + Manage Events).
 * menus: one dropdown each; the actions are built from the commands (see actionsFor). Every admin action lives in exactly one menu.
 * Day-to-day things come first; one-time setup lives in each panel's own 🧰 Setup screen.
 */
const SECTIONS = [
  // ── Board Panel ──
  { id: 'members', panel: 'board', access: 'board', emoji: '🛡️', label: 'Members & Support', blurb: 'Board messages and warnings, member lookup, the board inbox, membership checks',
    menus: [{ commands: ['membership:status,check,unlink,sync'] }], extra: ['inbox', 'tickets', 'lookup', 'dm', 'warn', 'warnings'] },
  { id: 'events', panel: 'board', access: 'board', emoji: '🏐', label: 'Events & EVOLLEY', blurb: 'EVOLLEY sign-up boards and event reminders',
    menus: [{ placeholder: '🏐 EVOLLEY — choose what to do', commands: ['volleyball'] }, { placeholder: '📅 Event reminders — choose what to do', commands: ['event'] }], extra: ['vbcancel'] },
  { id: 'server', panel: 'board', access: 'board', emoji: '📣', label: 'Server & Posts', blurb: 'Announcements and embeds, Twitch streamers, the weekly digest',
    menus: [{ commands: ['embed', 'twitch:add,remove,list'] }], extra: ['announce', 'digest'] },
  { id: 'health', panel: 'board', access: 'board', emoji: '🩺', label: 'Bot Health & Panels', blurb: 'Is the bot healthy? Every posted panel (Panel Directory), data file, backups, outside services, errors',
    menus: [{ commands: ['inhouse:backup'] }], extra: ['cchealth', 'directory', 'backups'] },
  { id: 'setup', panel: 'board', access: 'board', emoji: '🧰', label: 'Setup', blurb: 'One-time things: board role, tickets, feedback, guidelines, moderation log, spam trap, member counters, join-to-create voice, Twitch alerts, posting the feature panels',
    menus: [{ placeholder: '🧰 Setup — choose what to set up', commands: ['ticketsetup', 'feedback-setup', 'guidelines', 'membership:autoremove', 'twitch:setup', 'modlog', 'honeypot', 'serverstats', 'tempvoice'] }],
    extra: ['checklist', 'boardrole', 'supporttest', 'postinhouse', 'postaktiv', 'posttryouts'], quiet: true },
  // ── Inhouse Staff Panel ──
  { id: 'ihlive', panel: 'inhouse', access: 'inhouse', emoji: '🔴', label: 'Live Matches', blurb: 'Live matches with their teams, subs, swaps, rebalancing, setting a winner, cancelling',
    menus: [{ commands: ['inhouse:matches,result,sub,swap,rebalance,cancel'] }], extra: ['cclive'] },
  { id: 'ihqueue', panel: 'inhouse', access: 'inhouse', emoji: '🕹️', label: 'Queues', blurb: 'Pick a game to open ⚙️ Manage Queue, or use the menu: open, close, clear, schedules, test matches',
    menus: [{ commands: ['inhouse:open,close,clear,dequeue,schedule,test'] }] },
  { id: 'ihplayers', panel: 'inhouse', access: 'inhouse', emoji: '🧾', label: 'Results & Players', blurb: 'Fix a result, player lookup, audit history, Studiepoeng, bans, rank checks, ratings',
    menus: [{ commands: ['studiepoeng:give', 'inhouse:rankcheck,ban,unban,adjust,unregister'] }], extra: ['ccrecent', 'ccplayer', 'ccaudit', 'bounties'] },
  { id: 'ihset', panel: 'inhouse', access: 'inhouse', emoji: '⚙️', label: 'Inhouse Settings', blurb: 'League draft, Valorant veto, map pools, spectating, queue pings, the season',
    menus: [{ commands: ['inhouse:maps,spectators,resetstats', 'inhousesettings:almostfull,autoclose'] }], extra: ['draftmode', 'valveto', 'ccseason', 'season'] },
  { id: 'ihsetup', panel: 'inhouse', access: 'inhouse', emoji: '🧰', label: 'Inhouse Setup', blurb: 'One-time things: games and their channels, staff role, registration panel, log and recap channels, the market, this panel',
    menus: [{ placeholder: '🧰 Setup — choose what to set up', commands: ['inhouse:setup,staffrole,registerpanel,logchannel', 'inhousesettings:predictions,recap,rankups'] }],
    extra: ['general', 'inhousechat', 'market', 'postinhouse'], quiet: true },
  // ── aktivHverdag Panel ──
  { id: 'akteams', panel: 'aktiv', access: 'aktiv', emoji: '👥', label: 'Teams & Sign-Ups', blurb: 'Which teams signed up, their captains, games and dates; add, remove or un-sign a team',
    menus: [{ commands: ['aktivhverdag:teams,team,unsign'] }] },
  { id: 'akshifts', panel: 'aktiv', access: 'aktiv', emoji: '🗓️', label: 'Shifts', blurb: 'Upcoming shifts and staffing; add, edit or delete a shift',
    menus: [{ commands: ['aktivhverdag:list,add,edit,remove,syncevents'] }], extra: ['aksync'] },
  { id: 'akgames', panel: 'aktiv', access: 'aktiv', emoji: '🎮', label: 'Game Approvals', blurb: 'Games teams want to host, and the event pictures per game',
    menus: [{ commands: ['aktivhverdag:picture'] }] },
  { id: 'aksetup', panel: 'aktiv', access: 'aktiv', emoji: '🧰', label: 'aktivHverdag Setup', blurb: 'Once a semester: start a new semester, the sign-up panel (post, open, close), defaults and channels, this panel',
    menus: [{ placeholder: '🧰 Setup — choose what to set up', commands: ['aktivhverdag:semester,signup,settings'] }], extra: ['postaktiv'], quiet: true },
];
for (const s of SECTIONS) s.commands = s.menus.flatMap((m) => m.commands); // every command spec of a screen, in order
/** Old buttons on panels posted before 1.5.0 still work: they open the screen that replaced them. */
const LEGACY_SECTIONS = { ihgen: 'ihlive', ihadv: 'ihset', aktiv: 'akteams' };
const sectionById = (id) => SECTIONS.find((x) => x.id === (LEGACY_SECTIONS[id] ?? id));
/** Quick actions on the panel itself — the things the board does most. */
const QUICK = [
  ['inbox', '📥', 'Board Inbox', ButtonStyle.Primary], ['dm', '📨', 'Message Someone', ButtonStyle.Secondary],
  ['warn', '⚠️', 'Warn Someone', ButtonStyle.Secondary], ['lookup', '🔎', 'Member Lookup', ButtonStyle.Secondary],
  ['vbcancel', '❌', 'Cancel Next EVOLLEY', ButtonStyle.Secondary], ['announce', '📢', 'Post an Announcement', ButtonStyle.Secondary],
  ['tickets', '🎫', 'Ticket Inbox', ButtonStyle.Secondary],
];
const NICE = { // friendly names for the panel's actions
  'inhouse staffrole': 'Set the Inhouse Staff Role', 'inhouse setup': 'Set Up a Game', 'inhouse registerpanel': 'Post the Registration Panel',
  'inhouse open': 'Open a Queue', 'inhouse close': 'Close a Queue', 'inhouse schedule': 'Queue Schedule', 'inhouse clear': 'Clear a Queue',
  'inhouse dequeue': 'Remove Someone From a Queue', 'inhouse matches': 'Show Live Matches', 'inhouse sub': 'Sub a Player In',
  'inhouse swap': 'Swap Two Players', 'inhouse rebalance': 'Rebalance a Match', 'inhouse result': 'Set a Match Result', 'inhouse cancel': 'Cancel a Match',
  'inhouse adjust': 'Adjust Someone\'s Rating', 'inhouse unregister': 'Remove a Registration', 'inhouse ban': 'Ban From Inhouses',
  'inhouse unban': 'Unban From Inhouses', 'inhouse maps': 'Map Pool & Map Mode', 'inhouse logchannel': 'Set the Staff Log Channel',
  'inhouse spectators': 'Spectating On or Off', 'inhouse resetstats': 'Reset One Game\'s Leaderboard', 'inhouse test': 'Start a Test Match',
  'inhouse rankcheck': 'Check Someone\'s Rank', 'inhouse backup': 'Make a Backup Now',
  'inhousesettings predictions': 'Prediction Leaderboard Channel', 'inhousesettings recap': 'Recap Channel', 'inhousesettings almostfull': '"Almost Full" Ping',
  'inhousesettings rankups': 'Rank-Up Channel', 'inhousesettings autoclose': 'Auto-Close Empty Queues', 'studiepoeng give': 'Give or Take Studiepoeng',
  modlog: 'Set Up the Moderation Log', 'honeypot setup': 'Set Up the Spam Trap', 'honeypot off': 'Turn the Spam Trap Off', 'honeypot status': 'Spam Trap Status',
  'membership status': 'Membership Checks: Status', 'membership check': 'Check Someone\'s Membership', 'membership unlink': 'Forget Someone\'s NTNUI Link',
  'membership sync': 'Check Everyone Again', 'membership autoremove': 'Remove Role When Membership Runs Out',
  'ticketsetup config': 'Ticket Settings', 'ticketsetup panel': 'Post the Support Panel', 'feedback-setup': 'Set Up Anonymous Feedback',
  'event create': 'Create an Event', 'event list': 'Upcoming Events', 'event delete': 'Delete an Event', 'event test': 'Send a Test Reminder',
  'volleyball create': 'New EVOLLEY Board', 'volleyball edit': 'Edit an EVOLLEY Board', 'volleyball cancel': 'Cancel This Week\'s EVOLLEY',
  'volleyball list': 'EVOLLEY Boards', 'volleyball remind': 'Remind EVOLLEY Players Now', 'volleyball delete': 'Delete an EVOLLEY Board',
  'aktivhverdag semester': 'Start a New aktivHverdag Semester', 'aktivhverdag team': 'Add or Remove a Team', 'aktivhverdag signup': 'Sign-Up Panel (Post, Open, Close)',
  'aktivhverdag teams': 'Teams, Captains & Games', 'aktivhverdag unsign': 'Remove a Team\'s Sign-Up', 'aktivhverdag syncevents': 'Sync aktivHverdag Events Now', 'aktivhverdag picture': 'aktivHverdag Event Pictures',
  'aktivhverdag add': 'Add Extra aktivHverdag Shifts', 'aktivhverdag list': 'aktivHverdag Shifts', 'aktivhverdag edit': 'Edit an aktivHverdag Shift',
  'aktivhverdag remove': 'Delete an aktivHverdag Shift', 'aktivhverdag settings': 'aktivHverdag Settings',
  'twitch setup': 'Twitch Alert Settings', 'twitch add': 'Add a Streamer', 'twitch remove': 'Remove a Streamer', 'twitch list': 'Tracked Streamers',
  'embed post': 'Post an Embed', 'embed edit': 'Edit an Embed', 'guidelines post': 'Post or Update the Guidelines',
  'serverstats setup': 'Member Counters On', 'serverstats off': 'Member Counters Off', 'serverstats refresh': 'Refresh Member Counters',
  'tempvoice setup': 'Join-to-Create Voice On', 'tempvoice off': 'Join-to-Create Voice Off',
};
/** These open their own form right after their options, so they must start from a button, not from another form. */
const SKIP_TEXT = new Set(['embed post', 'embed edit']);

const board = (gid) => (store.guild(gid).board ??= { warnings: {} });
const hasPerm = (i, bits) => { try { return !bits || i.member?.permissions?.has?.(BigInt(bits)); } catch { return false; } };
const isBoard = (i) => hasPerm(i, PF.ManageGuild) || hasPerm(i, PF.Administrator) || (board(i.guildId).roleId && i.member?.roles?.cache?.has?.(board(i.guildId).roleId));
const isInhouseStaff = (i) => { try { return IH().isStaff(i.member, i.guildId); } catch { return false; } };
/** aktivHverdag organisers: the board, or anyone with Manage Events (the same check aktivhverdag.js uses). */
const isOrganizer = (i) => isBoard(i) || hasPerm(i, PF.ManageEvents) || hasPerm(i, PF.Administrator);
const isTryoutManager = (i) => { try { return require('./tryouts/state').isManager(i); } catch { return false; } };
const ACCESS = { board: isBoard, inhouse: (i) => isBoard(i) || isInhouseStaff(i), aktiv: isOrganizer, tryouts: (i) => isBoard(i) || isTryoutManager(i) };
const DENIED = { board: 'Only the board can use this panel.', inhouse: 'Only inhouse staff and the board can use this panel.', aktiv: 'Only aktivHverdag organisers (Manage Events) and the board can use this panel.', tryouts: 'Only Tryout Managers and the board can use this panel.' };
const canOpen = (i, section) => Boolean(ACCESS[section.access ?? 'board']?.(i));
const canPanel = (i, panel) => Boolean(ACCESS[panel]?.(i));
/** May this person run this action from this screen? Screen access first, then the action's own Discord permission. */
const canRun = (i, s, act) => canOpen(i, s) && (hasPerm(i, act.perm) || isBoard(i) || (s.access === 'inhouse' && isInhouseStaff(i)));
const sectionHas = (s, key) => s.commands.some((spec) => actionsFor(spec).some((a) => a.key === key));

// ── Turning commands into panel actions ────────────────────
const words = (s) => titleCase(String(s).replace(/[-_]/g, ' '));
function commandJson(name) {
  for (const m of allModules()) for (const c of m.commands ?? []) { const j = c.toJSON(); if (j.name === name) return { mod: m, json: j }; }
  return null;
}
function actionsFor(spec) {
  const [name, only] = spec.split(':');
  const keep = only ? only.split(',') : null;
  const found = commandJson(name);
  if (!found) return [];
  const { mod, json } = found;
  const out = [];
  const make = (group, sub, opts, desc) => {
    const key = [name, group, sub].filter(Boolean).join(' ');
    out.push({ key, mod, cmd: name, group, sub, options: opts ?? [], perm: json.default_member_permissions ?? null,
      label: NICE[key] ?? words(sub ? `${sub}` : name), description: (desc ?? json.description ?? '').slice(0, 100) });
  };
  const subs = (json.options ?? []).filter((o) => o.type === 1 || o.type === 2);
  if (!subs.length) make(null, null, json.options, json.description);
  for (const s of subs) {
    if (s.type === 2) for (const ss of s.options ?? []) make(s.name, ss.name, ss.options, ss.description);
    else if (!keep || keep.includes(s.name)) make(null, s.name, s.options, s.description);
  }
  return keep ? keep.map((k) => out.find((x) => x.sub === k)).filter(Boolean) : out; // in the order written
}
const findAction = (key) => { for (const s of SECTIONS) for (const spec of s.commands) for (const a of actionsFor(spec)) if (a.key === key) return a; return null; };

// Option types: 3 text, 4 whole number, 5 yes/no, 6 member, 7 channel, 8 role, 9 member/role, 10 number, 11 file
const isPicker = (o) => o.dynamic || [5, 6, 7, 8, 9].includes(o.type) || ((o.type === 3 || o.type === 4 || o.type === 10) && o.choices?.length);
const isText = (o) => !o.dynamic && [3, 4, 10].includes(o.type) && !o.choices?.length;
/** Options a module can fill with a live list (e.g. "which EVOLLEY board?") instead of typing an ID. */
const withDynamic = (act, gid) => (act.mod.panelChoices
  ? { ...act, options: act.options.map((o) => (act.mod.panelChoices(gid, o.name, act) ? { ...o, dynamic: true } : o)) }
  : act);

// ── The pinned panel ───────────────────────────────────────
const safe = (fn) => { try { return fn(); } catch { return null; } };
/** A live status line per section — 🟡 when something needs the board. */
function statusOf(gid, id) {
  const g = store.guild(gid);
  return safe(() => {
    if (id === 'ihgen' || id === 'inhouse') {
      const ih = g.inhouse ?? {};
      const open = Object.entries(ih.games ?? {}).filter(([, c]) => c?.open);
      const waiting = open.reduce((n, [k]) => n + (ih.queues?.[k]?.length ?? 0), 0);
      const live = Object.values(ih.matches ?? {}).filter((m) => m.status === 'live' && !m.test);
      const stuck = live.filter((m) => Date.now() - m.createdAt > 3 * 3_600_000).length;
      const bits = [open.length ? `🟢 ${open.length} queue${open.length > 1 ? 's' : ''} open${waiting ? ` · ${waiting} waiting` : ''}` : '⚪ All queues closed'];
      if (live.length) bits.push(`${live.length} live match${live.length > 1 ? 'es' : ''}`);
      if (stuck) bits.push(`🟡 ${stuck} open for 3 h+`);
      return bits.join(' · ');
    }
    if (id === 'aktiv' || id === 'akteams') {
      const a = g.aktiv ?? {};
      if (!a.semester) return '⚪ No semester started yet';
      const teams = Object.keys(a.teamRoles ?? {}).length;
      const signed = Object.values(a.teams ?? {}).filter((t) => t.captainId).length;
      const pending = Object.values(a.teams ?? {}).filter((t) => t.game && t.gameStatus === 'pending').length;
      return `${pending ? '🟡' : '🟢'} ${a.semester.name} · ${signed}/${teams} teams signed up${pending ? ` · ${pending} game${pending > 1 ? 's' : ''} to approve` : ''}${a.semester.open ? '' : ' · sign-ups closed'}`;
    }
    if (id === 'events') {
      const next = Object.values(g.volleyball ?? {}).filter((x) => !x.finished && !x.cancelled && x.start > Date.now()).sort((x, y) => x.start - y.start)[0];
      if (!next) return '⚪ No EVOLLEY coming up';
      return `🏐 Next: ${next.title} <t:${Math.floor(next.start / 1000)}:f>${next.scheduled ? ' · board not posted yet' : ` · ${next.in?.length ?? 0}/${next.spots} signed up`}`;
    }
    if (id === 'ihlive') {
      const live = Object.values(g.inhouse?.matches ?? {}).filter((m) => m.status === 'live' && !m.test);
      const stuck = live.filter((m) => Date.now() - m.createdAt > 3 * 3_600_000).length;
      if (!live.length) return '⚪ No live matches right now';
      return `${stuck ? '🟡' : '🔴'} ${live.length} live match${live.length > 1 ? 'es' : ''}: ${live.map((m) => `#${m.id ?? m.number ?? '?'}`).join(', ')}${stuck ? ` · ${stuck} open for 3 h+` : ''}`;
    }
    if (id === 'ihqueue') {
      const ih = g.inhouse ?? {};
      const GAMES = require('./inhouse/games').GAMES;
      const set = Object.keys(GAMES).filter((k) => ih.games?.[k]?.queueChannelId);
      if (!set.length) return '⚪ No game is set up yet (🧰 Inhouse Setup → Set Up a Game)';
      return set.map((k) => `${ih.games[k].open ? '🟢' : '🔒'} ${GAMES[k].short} ${ih.games[k].open ? `open · ${ih.queues?.[k]?.length ?? 0} waiting` : 'closed'}`).join(' · ');
    }
    if (id === 'ihset') {
      const st = require('./inhouse/season').status(gid);
      return `${g.inhouse?.offseason ? '🌙 Offseason' : `🏁 ${st.name}`}${st.canUndo ? ' · ↩️ the last season end can still be undone' : ''}`;
    }
    if (id === 'akgames') {
      const pending = Object.entries(g.aktiv?.teams ?? {}).filter(([, t]) => t.game && t.gameStatus === 'pending');
      return pending.length ? `🟡 ${pending.length} game${pending.length > 1 ? 's' : ''} to approve: ${pending.map(([r, t]) => `<@&${r}> **${t.game}**`).join(', ')}` : '🟢 No games waiting for approval';
    }
    if (id === 'akshifts') {
      const next = Object.values(g.aktiv?.shifts ?? {}).filter((x) => !x.finished && x.date >= new Date().toISOString().slice(0, 10)).sort((x, y) => x.date.localeCompare(y.date))[0];
      return next ? `🗓️ Next shift: ${next.date.split('-').reverse().slice(0, 2).join('.')} · <@&${next.roleId}> · ${next.joining?.length ?? 0} joining` : '⚪ No upcoming shifts';
    }
    if (id === 'tryouts') return require('./tryouts/manage').statusLine(gid);
    if (id === 'health') {
      const st = store.status();
      const broken = [g.board?.panelBroken, ...Object.values(g.panels ?? {}).map((r) => r?.broken), g.recruitment?.panel?.broken, ...Object.values(g.inhouse?.games ?? {}).map((c) => c?.panelBroken)].filter(Boolean).length;
      const failing = require('../util/scheduler').sharedState().filter((j) => j.failures >= 3 || j.abandoned).length;
      if (st.failingSince) return '🔴 The bot can\'t save its data: check the disk space';
      if (broken || failing) return `🟡 ${[broken ? `${broken} panel${broken > 1 ? 's' : ''} need${broken > 1 ? '' : 's'} repair` : null, failing ? `${failing} background job${failing > 1 ? 's' : ''} failing` : null].filter(Boolean).join(' · ')}`;
      return '🟢 Healthy: data saving normally, no broken panels';
    }
    if (id === 'checkin') return require('./checkin/manage').statusLine(gid);
    if (id === 'members') {
      const tickets = Object.keys(g.tickets?.open ?? {}).length;
      const fb = Object.values(g.feedback?.items ?? {}).filter((x) => x.at >= Date.now() - 14 * 86_400_000 && !x.replies).length;
      if (!tickets && !fb) return '🟢 No open tickets or unanswered feedback';
      return `🟡 ${[tickets ? `${tickets} open ticket${tickets > 1 ? 's' : ''}` : null, fb ? `${fb} feedback without a reply` : null].filter(Boolean).join(' · ')}`;
    }
    return null;
  });
}

function panelMessage(gid) {
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  let season = '';
  try { const st = require('./inhouse/season').status(gid); season = `-# 🏁 ${st.name}${st.startedAt ? ` · started <t:${Math.floor(st.startedAt / 1000)}:D>` : ''}${st.canUndo ? ' · ↩️ the last season end can still be undone' : ''}`; } catch { /* inhouse not loaded */ }
  const waiting = safe(() => require('./inbox').gather(null, gid)) ?? [];
  const urgent = waiting.filter((x) => x.level === 'now').length;
  const q = (k) => {
    const [id, emoji, label, style] = QUICK[k];
    const text = id === 'inbox' && waiting.length ? `${label} (${urgent ? `${urgent} urgent` : waiting.length})` : label;
    return new ButtonBuilder().setCustomId(`bd:${id}`).setLabel(text).setEmoji(emoji).setStyle(id === 'inbox' && urgent ? ButtonStyle.Danger : style);
  };
  const c = new ContainerBuilder().setAccentColor(colors.primary)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bannerFor('board'))))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('# 🛠️ Board Panel\nEach button opens a **private menu only you can see**.\n-# Only the board can use these buttons. For anyone else they do nothing.'))
    .addSeparatorComponents(sep())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('**⚡ Quick Actions**'))
    .addActionRowComponents(new ActionRowBuilder().addComponents(q(0), q(1), q(2), q(3)))
    .addActionRowComponents(new ActionRowBuilder().addComponents(q(4), q(5), q(6)))
    .addSeparatorComponents(sep());
  const row = (emoji, label, text, id, style = ButtonStyle.Primary, button = 'Open') => c.addSectionComponents(new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${emoji} ${label}**\n-# ${text}`))
    .setButtonAccessory(new ButtonBuilder().setCustomId(id).setLabel(button).setStyle(style)));
  const board = SECTIONS.filter((s) => s.panel === 'board');
  for (const s of board.filter((x) => !x.quiet)) row(s.emoji, s.label, statusOf(gid, s.id) ?? s.blurb, `bd:open:${s.id}`);
  // Shortcuts to the feature panels (their staff use them from their own channel; the board can jump in from here)
  c.addSeparatorComponents(sep());
  const short = (x) => String(x ?? '').split('\n')[0];
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent([
    '**Feature Panels**',
    `-# 🎮 Inhouse: ${short(statusOf(gid, 'inhouse') ?? 'live matches, queues, results, players, settings')}`,
    `-# 🏃 aktivHverdag: ${short(statusOf(gid, 'aktiv') ?? 'semester, teams, sign-ups, game approvals, shifts')}`,
    `-# 🏆 Tryouts: ${short(statusOf(gid, 'tryouts') ?? 'team recruitment, tryout sessions, team formation')}`,
    `-# 📋 Team Check-In: ${short(statusOf(gid, 'checkin') ?? 'ask every team who is staying next semester')}`,
  ].join('\n')))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('pn:hub:inhouse').setLabel('Inhouse Staff Panel').setEmoji('🎮').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('pn:hub:aktiv').setLabel('aktivHverdag Panel').setEmoji('🏃').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('pn:hub:tryouts').setLabel('Tryouts Panel').setEmoji('🏆').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('ci:home').setLabel('Team Check-In').setEmoji('📋').setStyle(ButtonStyle.Secondary)));
  for (const s of board.filter((x) => x.quiet)) { c.addSeparatorComponents(sep()); row(s.emoji, s.label, s.blurb, `bd:open:${s.id}`, ButtonStyle.Secondary); }
  if (season) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(season));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

const DRAFT_MODES = { web: ['Website', '🌐'], discord: ['In Discord', '🎯'], link: ['drafter.lol', '🔗'] };
const EXTRA = {
  control: () => new ButtonBuilder().setCustomId('cc:open').setLabel('Staff Control Centre').setEmoji('🎛️').setStyle(ButtonStyle.Success),
  season: () => new ButtonBuilder().setCustomId('bd:season').setLabel('End Season').setEmoji('🏁').setStyle(ButtonStyle.Danger),
  market: () => new ButtonBuilder().setCustomId('bd:market').setLabel('Post the Studiepoeng Market').setEmoji('🛒').setStyle(ButtonStyle.Secondary),
  general: () => new ButtonBuilder().setCustomId('bd:general').setLabel('Set General Channel').setEmoji('💬').setStyle(ButtonStyle.Secondary),
  bounties: () => new ButtonBuilder().setCustomId('bd:bounties').setLabel('Remove a Bounty').setEmoji('🧹').setStyle(ButtonStyle.Secondary),
  inhousechat: () => new ButtonBuilder().setCustomId('bd:inhousechat').setLabel('Set Inhouse Chat').setEmoji('🎮').setStyle(ButtonStyle.Secondary),
  dm: () => new ButtonBuilder().setCustomId('bd:dm').setLabel('Message Someone as the Board').setEmoji('📨').setStyle(ButtonStyle.Primary),
  warnings: () => new ButtonBuilder().setCustomId('bd:warnings').setLabel('View Warnings').setEmoji('📋').setStyle(ButtonStyle.Secondary),
  warn: () => new ButtonBuilder().setCustomId('bd:warn').setLabel('Warn Someone').setEmoji('⚠️').setStyle(ButtonStyle.Danger),
  lookup: () => new ButtonBuilder().setCustomId('bd:lookup').setLabel('Member Lookup').setEmoji('🔎').setStyle(ButtonStyle.Secondary),
  inbox: () => new ButtonBuilder().setCustomId('bd:inbox').setLabel('Board Inbox').setEmoji('📥').setStyle(ButtonStyle.Primary),
  tickets: () => new ButtonBuilder().setCustomId('bd:tickets').setLabel('Ticket Inbox').setEmoji('🎫').setStyle(ButtonStyle.Secondary),
  directory: () => new ButtonBuilder().setCustomId('pd:list').setLabel('Panel Directory').setEmoji('🧭').setStyle(ButtonStyle.Primary),
  checklist: () => new ButtonBuilder().setCustomId('pd:setup').setLabel('Setup Checklist').setEmoji('✅').setStyle(ButtonStyle.Primary),
  supporttest: () => new ButtonBuilder().setCustomId('ticket:test').setLabel('Test the Support Panel').setEmoji('🧪').setStyle(ButtonStyle.Secondary),
  draftmode: (i) => {
    const mode = store.guild(i.guildId).inhouse.draftMode ?? 'discord';
    const [label, emoji] = DRAFT_MODES[mode] ?? DRAFT_MODES.discord;
    return new ButtonBuilder().setCustomId('bd:draftmode').setLabel(`League Draft: ${label}`).setEmoji(emoji).setStyle(ButtonStyle.Primary);
  },
  valveto: (i) => {
    const MV = require('./inhouse/mapveto');
    const [label, emoji] = MV.MODES[MV.mode(i.guildId)] ?? MV.MODES.web;
    return new ButtonBuilder().setCustomId('bd:valveto').setLabel(`Valorant Map Veto: ${label}`).setEmoji(emoji).setStyle(ButtonStyle.Primary);
  },
  digest: () => new ButtonBuilder().setCustomId('dg:menu').setLabel('Weekly Digest').setEmoji('📊').setStyle(ButtonStyle.Primary),
  boardrole: () => new ButtonBuilder().setCustomId('bd:boardrole').setLabel('Set Board Role').setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
  announce: () => new ButtonBuilder().setCustomId('bd:announce').setLabel('Post an Announcement').setEmoji('📢').setStyle(ButtonStyle.Primary),
  vbcancel: () => new ButtonBuilder().setCustomId('bd:vbcancel').setLabel('Cancel Next EVOLLEY').setEmoji('❌').setStyle(ButtonStyle.Danger),
  // Staff Control Centre screens (they open in place of this private screen; "Back" goes to the Control Centre)
  cclive: () => new ButtonBuilder().setCustomId('cc:live').setLabel('See Live Matches').setEmoji('🔴').setStyle(ButtonStyle.Success),
  ccrecent: () => new ButtonBuilder().setCustomId('cc:recent').setLabel('Fix a Result').setEmoji('🛠️').setStyle(ButtonStyle.Primary),
  ccplayer: () => new ButtonBuilder().setCustomId('cc:player').setLabel('Player Lookup').setEmoji('🔎').setStyle(ButtonStyle.Primary),
  ccaudit: () => new ButtonBuilder().setCustomId('cc:audit').setLabel('Audit History').setEmoji('📜').setStyle(ButtonStyle.Secondary),
  ccseason: () => new ButtonBuilder().setCustomId('cc:season').setLabel('Season & Offseason').setEmoji('🌙').setStyle(ButtonStyle.Primary),
  cchealth: () => new ButtonBuilder().setCustomId('cc:health').setLabel('Health Check').setEmoji('🩺').setStyle(ButtonStyle.Primary),
  backups: () => new ButtonBuilder().setCustomId('bk:list').setLabel('Backups & Restore').setEmoji('🗂️').setStyle(ButtonStyle.Secondary),
  // Feature panels (see panels.js)
  postinhouse: () => new ButtonBuilder().setCustomId('pn:post:inhouse').setLabel('Post or Move the Inhouse Panel').setEmoji('🎮').setStyle(ButtonStyle.Secondary),
  postaktiv: () => new ButtonBuilder().setCustomId('pn:post:aktiv').setLabel('Post or Move the aktivHverdag Panel').setEmoji('🏃').setStyle(ButtonStyle.Secondary),
  posttryouts: () => new ButtonBuilder().setCustomId('pn:post:tryouts').setLabel('Post or Move the Tryouts Panel').setEmoji('🏆').setStyle(ButtonStyle.Secondary),
  aksync: () => new ButtonBuilder().setCustomId('pn:sync').setLabel('Sync Discord Events Now').setEmoji('🔄').setStyle(ButtonStyle.Primary),
};

/** Extra button rows a screen builds from live data (a game picker for the queues, links to approvals). */
const LIVE_ROWS = {
  ihqueue: (i) => {
    const { GAMES } = require('./inhouse/games');
    const games = store.guild(i.guildId).inhouse?.games ?? {};
    const set = Object.keys(GAMES).filter((k) => games[k]?.queueChannelId).slice(0, 5);
    return set.length ? [new ActionRowBuilder().addComponents(set.map((k) => new ButtonBuilder().setCustomId(`ih:manage:${k}`)
      .setLabel(`Manage ${GAMES[k].short} Queue`).setEmoji(games[k].open ? '🟢' : '🔒').setStyle(ButtonStyle.Primary)))] : [];
  },
  akgames: (i) => {
    const links = Object.entries(store.guild(i.guildId).aktiv?.teams ?? {}).filter(([, t]) => t.game && t.gameStatus === 'pending' && t.approvalUrl).slice(0, 5);
    return links.length ? [new ActionRowBuilder().addComponents(links.map(([, t]) => new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(t.approvalUrl)
      .setLabel(`Approve: ${t.game}`.slice(0, 80)).setEmoji('🎮')))] : [];
  },
};

function sectionMessage(i, s) {
  const extras = (s.extra ?? []).map((x) => EXTRA[x](i));
  if (s.extra?.includes('season')) {
    try { if (require('./inhouse/season').status(i.guildId).canUndo) extras.push(new ButtonBuilder().setCustomId('bd:undo').setLabel('Undo Season End').setEmoji('↩️').setStyle(ButtonStyle.Secondary)); } catch { /* */ }
  }
  // One dropdown per menu (only the actions this person may run), in the order written above
  const menus = [];
  s.menus.forEach((m, k) => {
    const acts = m.commands.flatMap((spec) => actionsFor(spec)).filter((a) => canRun(i, s, a));
    if (!acts.length) return;
    menus.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`bd:act:${s.id}:${k}`)
      .setPlaceholder(m.placeholder ?? (extras.length ? 'More — choose what to do' : 'Choose what to do'))
      .addOptions(acts.slice(0, 25).map((a) => ({ label: a.label.slice(0, 100), value: a.key.slice(0, 100), description: a.description || undefined })))));
  });
  const live = safe(() => LIVE_ROWS[s.id]?.(i)) ?? [];
  const rows = [...live];
  for (let k = 0; k < extras.length; k += 5) rows.push(new ActionRowBuilder().addComponents(extras.slice(k, k + 5)));
  rows.splice(5 - menus.length); // menus always fit
  rows.push(...menus);
  const st = statusOf(i.guildId, s.id);
  const tip = s.quiet ? 'One-time setup: you only need these when something changes.' : 'Pick a button or an action below — I\'ll ask for what I need step by step.';
  return { flags: MessageFlags.Ephemeral, components: rows.slice(0, 5), allowedMentions: { parse: [] },
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`${s.emoji} ${s.label}`).setDescription(`${s.blurb}.${st ? `\n\n${st}` : ''}\n\n${tip}`)] };
}

// ── Step-by-step actions ───────────────────────────────────
const wiz = new Map(); // token → { action, values, … } (kept 15 minutes)
const newToken = () => Math.random().toString(36).slice(2, 10);
function sweepWiz() { for (const [k, v] of wiz) if (Date.now() - v.at > 15 * 60_000) wiz.delete(k); }

function stepPayload(st) {
  const a = st.action;
  const pickers = a.options.filter(isPicker);
  const o = pickers[st.step];
  const n = pickers.length;
  const label = words(o.name);
  const id = `bd:w:${st.token}`;
  let menu;
  if (o.type === 6) menu = new UserSelectMenuBuilder().setCustomId(id).setPlaceholder(`Pick a member: ${label}`);
  else if (o.type === 7) { menu = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(`Pick a channel: ${label}`); if (o.channel_types?.length) menu.setChannelTypes(...o.channel_types); }
  else if (o.type === 8) menu = new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder(`Pick a role: ${label}`);
  else if (o.type === 9) menu = new MentionableSelectMenuBuilder().setCustomId(id).setPlaceholder(`Pick a member or role: ${label}`);
  else if (o.dynamic) {
    const list = (a.mod.panelChoices(st.gid, o.name, a) ?? []).slice(0, 25);
    if (!list.length) return { flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.muted).setTitle(a.label).setDescription('There\'s nothing to pick from right now.')], components: [] };
    menu = new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(`Pick: ${label}`).addOptions(list.map((c) => ({ label: String(c.label).slice(0, 100), value: String(c.value).slice(0, 100), description: c.description?.slice(0, 100) || undefined, emoji: c.emoji || undefined })));
  } else if (o.type === 5) menu = new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(label).addOptions({ label: 'Yes', value: 'true', emoji: '✅' }, { label: 'No', value: 'false', emoji: '❌' });
  else menu = new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(label).addOptions(o.choices.slice(0, 25).map((c) => ({ label: String(c.name).slice(0, 100), value: String(c.value).slice(0, 100) })));
  const buttons = [];
  if (!o.required) buttons.push(new ButtonBuilder().setCustomId(`bd:ws:${st.token}`).setLabel('Skip').setStyle(ButtonStyle.Secondary));
  buttons.push(new ButtonBuilder().setCustomId(`bd:wc:${st.token}`).setLabel('Cancel').setStyle(ButtonStyle.Danger));
  const texts = a.options.filter(isText);
  return { flags: MessageFlags.Ephemeral,
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`${a.label} · Step ${st.step + 1} of ${n + (texts.length && !SKIP_TEXT.has(a.key) ? 1 : 0)}`)
      .setDescription(`**${label}**${o.required ? '' : ' *(optional)*'}\n${o.description ?? ''}`)],
    components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(buttons)] };
}

/** Text boxes in pages of 5 (Discord's limit per form) — required ones first. */
function textPages(a) {
  const all = a.options.filter(isText).sort((x, y) => Number(!!y.required) - Number(!!x.required));
  const pages = [];
  for (let k = 0; k < all.length; k += 5) pages.push(all.slice(k, k + 5));
  return pages;
}
function textModal(st) {
  const a = st.action;
  const pages = textPages(a);
  const page = st.textPage ?? 0;
  const texts = pages[page] ?? [];
  const title = pages.length > 1 ? `${a.label} (${page + 1}/${pages.length})` : a.label;
  return new ModalBuilder().setCustomId(`bd:wm:${st.token}`).setTitle(title.slice(0, 45)).addLabelComponents(...texts.map((o) => {
    const input = new TextInputBuilder().setCustomId(o.name).setStyle(o.max_length > 200 || /notes|message|description|text|reason/.test(o.name) ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(!!o.required);
    if (o.max_length) input.setMaxLength(Math.min(4000, o.max_length));
    if (o.type !== 3) input.setPlaceholder([o.min_value != null ? `min ${o.min_value}` : null, o.max_value != null ? `max ${o.max_value}` : null].filter(Boolean).join(', ') || 'a number');
    return new LabelBuilder().setLabel(words(o.name).slice(0, 45)).setDescription((o.description ?? '').slice(0, 100) || undefined).setTextInputComponent(input);
  }));
}

/** Show the next step, the form, or run the action. */
async function advance(i, st, first = false) {
  const a = st.action;
  const pickers = a.options.filter(isPicker);
  if (st.step < pickers.length) return first ? i.reply(stepPayload(st)) : i.update(stepPayload(st));
  const texts = a.options.filter(isText);
  if (texts.length && !SKIP_TEXT.has(a.key) && !st.textDone) return i.showModal(textModal(st));
  return run(i, st);
}

/** Run the real command code with the collected answers. */
async function run(i, st) {
  wiz.delete(st.token);
  const a = st.action;
  const v = st.values;
  const need = (n, req) => { if (req && (v[n] === undefined || v[n] === null)) throw new Error(`Missing ${n}`); return v[n] ?? null; };
  const p = Object.create(i);
  p.commandName = a.cmd;
  p.isChatInputCommand = () => true;
  p.isCommand = () => true;
  p.fromBoardPanel = true;
  p.options = {
    getSubcommand: (req = true) => { if (!a.sub && req) throw new Error('No subcommand'); return a.sub ?? null; },
    getSubcommandGroup: () => a.group ?? null,
    getString: need, getInteger: need, getNumber: need, getBoolean: need,
    getUser: need, getChannel: need, getRole: need, getMentionable: need,
    getMember: (n) => st.members?.[n] ?? null,
    getAttachment: () => null,
    get: (n) => (v[n] == null ? null : { name: n, value: v[n] }),
    data: [],
  };
  const stop = autoDefer(p);
  try {
    await a.mod.onCommand(p);
  } catch (err) {
    console.error(`[board] ${a.key}`, err);
    await fail(p, 'Something went wrong running that. Check the staff log, or try again.').catch(() => {});
  } finally { stop(); }
}

// ── 📨 Message someone as the board ─────────────────────────
const TEMPLATES = {
  warning: { label: 'Warning', emoji: '⚠️', color: 0xef4444, title: 'A Message From the Board' },
  info: { label: 'Info', emoji: 'ℹ️', color: 0x3b82f6, title: 'A Message From the Board' },
  good: { label: 'Good News', emoji: '✅', color: 0x22c55e, title: 'Good News From the Board' },
  blank: { label: 'Blank', emoji: '✉️', color: colors.primary, title: 'A Message From the Board' },
};
async function boardChannel(client, gid) {
  const id = board(gid).channelId ?? store.guild(gid).inhouse?.logChannelId;
  return id ? client.channels.fetch(id).catch(() => null) : null;
}

// ── 🔎 Member lookup ───────────────────────────────────────
async function lookupMessage(i, u) {
  const gid = i.guildId;
  const g = store.guild(gid);
  const mem = await i.guild?.members?.fetch?.(u.id).catch(() => null);
  const lines = [];
  const t = (ms, f = 'D') => `<t:${Math.floor(ms / 1000)}:${f}>`;
  lines.push(`${mem?.joinedTimestamp ? `📅 Joined ${t(mem.joinedTimestamp)}` : '📅 Not in the server right now'} · account made ${t(u.createdTimestamp ?? Date.now())}`);
  const roles = [...(mem?.roles?.cache?.values?.() ?? [])].filter((r) => r.id !== gid).sort((a, b) => (b.position ?? 0) - (a.position ?? 0)).slice(0, 8);
  if (roles.length) lines.push(`🏷️ ${roles.map((r) => `<@&${r.id}>`).join(' ')}`);
  safe(() => {
    const ih = IH();
    const games = Object.keys(ih.GAMES).filter((k) => ih.profileOf(gid, u.id, k) || ih.statsOf(gid, k)[u.id]);
    lines.push('### 🎮 Inhouses');
    if (!games.length) lines.push('*Not registered for inhouses.*');
    for (const k of games) {
      const prof = ih.profileOf(gid, u.id, k);
      const st = ih.statsOf(gid, k)[u.id] ?? { w: 0, l: 0 };
      lines.push(`${ih.GAMES[k].logo ?? ''} **${ih.GAMES[k].name}** · ${prof ? safe(() => ih.rankText(k, prof)) ?? 'registered' : 'not registered'} · ${st.w}W ${st.l}L${st.streak ? ` · streak ${st.streak > 0 ? '🔥' : '🧊'} ${Math.abs(st.streak)}` : ''}`);
    }
    const p = ih.ih(gid).players?.[u.id];
    const bal = safe(() => ih.balanceOf(gid, u.id));
    if (bal != null) lines.push(`⭐ ${bal.toLocaleString('en-US').replace(/,/g, ' ')} Studiepoeng`);
    if (p?.banned) lines.push(`⛔ **Banned from inhouses**${p.banReason ? ` — ${p.banReason}` : ''}`);
    if (p?.noShows) lines.push(`⚠️ Missed ready checks: ${p.noShows}`);
  });
  const warns = board(gid).warnings?.[u.id] ?? [];
  lines.push('### 🛡️ Board');
  lines.push(warns.length ? `⚠️ **${warns.length} warning${warns.length > 1 ? 's' : ''}** — latest ${t(warns.at(-1).at)}: ${warns.at(-1).title}` : '✅ No warnings');
  const tickets = Object.entries(g.tickets?.open ?? {}).filter(([, x]) => x.ownerId === u.id);
  lines.push(tickets.length ? `🎫 Open ticket${tickets.length > 1 ? 's' : ''}: ${tickets.map(([c]) => `<#${c}>`).join(' ')}` : '🎫 No open tickets');
  const embed = new EmbedBuilder().setColor(warns.length ? 0xef4444 : colors.primary).setTitle(`🔎 ${keepCase(mem?.displayName ?? u.globalName ?? u.username)}`)
    .setDescription(lines.join('\n').slice(0, 4000)).setThumbnail(u.displayAvatarURL?.({ size: 128 }) ?? null).setFooter({ text: `@${u.username} · ${u.id}` });
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

// ── 📥 Board inbox: everything waiting on the board (2.0: src/modules/inbox.js) ──
const inboxMessage = (client, gid) => require('./inbox').inboxMessage(client, gid);

// ── Command: /panel posts the panel ────────────────────────
const commands = [new SlashCommandBuilder().setName('panel').setDescription('Post the board panel (buttons for everything admin) in this channel')
  .setDefaultMemberPermissions(PF.ManageGuild)];

async function onCommand(i) {
  // Posting again in the same channel refreshes the panel in place; posting somewhere else moves it (never two panels)
  const P = require('./panels');
  const res = await P.placeMessage(i.client, () => { const b = board(i.guildId); return b.panelChannelId ? { channelId: b.panelChannelId, messageId: b.panelMessageId } : null; },
    i.channel, panelMessage(i.guildId), { lockKey: `panel:${i.guildId}:board` });
  if (res.failed) return fail(i, P.placeText(res, i.channel));
  Object.assign(board(i.guildId), { channelId: i.channelId, panelChannelId: i.channelId, panelMessageId: res.message.id, panelUpdatedAt: Date.now(), panelBroken: null });
  store.save();
  if (res.how === 'refreshed') return ok(i, 'The board panel in this channel is refreshed with the newest buttons. Nothing else was changed.', '🛠️ Board Panel Refreshed');
  return ok(i, `${P.placeText(res, i.channel).replace('The panel', 'The board panel')}\n**Keep this channel private to the board.** Replies to "Message Someone as the Board" also arrive here.`, '🛠️ Board Panel Posted');
}

async function refreshPanel(client, gid) {
  if (!board(gid).panelChannelId) return;
  await require('../util/lock').withLock(`panel:${gid}:board`, async () => {
    const b = board(gid);
    if (!b.panelChannelId) return;
    const Dc = require('../util/dc');
    const oc = await Dc.fetchChannel(client, b.panelChannelId);
    if (!oc.channel) { if (oc.error !== 'temporary') { b.panelBroken = { at: Date.now(), reason: oc.error === 'gone' ? 'channel deleted' : 'no access to the channel' }; store.save(); } return; }
    try { await oc.channel.messages.edit(b.panelMessageId, panelMessage(gid)); b.panelUpdatedAt = Date.now(); b.panelBroken = null; } catch (err) {
      if (Dc.kind(err) !== 'temporary') b.panelBroken = { at: Date.now(), reason: Dc.isGone(err) ? 'message deleted' : Dc.isDenied(err) ? 'no permission to edit it' : 'can\'t be edited (post it again)' };
    }
    store.save();
  });
}

// ── Buttons & menus ────────────────────────────────────────
/** Start a step-by-step action. Callers check permissions first (canRun / canPanel). */
function startAction(i, act) {
  sweepWiz();
  const st = { token: newToken(), userId: i.user.id, gid: i.guildId, action: withDynamic(act, i.guildId), values: {}, members: {}, step: 0, at: Date.now() };
  wiz.set(st.token, st);
  return advance(i, st, true);
}

async function onButton(i) {
  const [, action, a, b] = i.customId.split(':');

  // In a DM: the member answers a board message
  if (action === 'dmreply') {
    return i.showModal(new ModalBuilder().setCustomId(`bd:dmreplyform:${a}`).setTitle('Reply to the Board').addLabelComponents(
      new LabelBuilder().setLabel('Your reply').setDescription('Goes straight to the NTNUI E-Sport board.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(1500))));
  }

  const gid = i.guildId;
  sweepWiz();

  if (action === 'open') {
    const s = sectionById(a);
    if (!s) return fail(i, 'That part of the panel no longer exists. Ask the board to refresh the panel with /panel.');
    if (!canOpen(i, s)) return fail(i, DENIED[s.access] ?? DENIED.board);
    return i.reply(sectionMessage(i, s));
  }

  // Step-by-step actions: only the person who started one (after the checks in "act") can continue it
  if (action === 'wmore' || action === 'wdone') {
    const st = wiz.get(a);
    if (!st || st.userId !== i.user.id) return fail(i, 'This menu expired — open the action again from the panel.');
    if (action === 'wmore') return i.showModal(textModal(st));
    st.textDone = true;
    return run(i, st);
  }

  if (action === 'act') {
    const s = sectionById(a);
    const act = findAction(i.values?.[0]);
    if (!s || !act || !sectionHas(s, act.key)) return fail(i, 'That action no longer exists — the panel may need refreshing.');
    if (!canRun(i, s, act)) return fail(i, 'You don\'t have access to that.');
    return startAction(i, act);
  }

  if (action === 'w' || action === 'ws' || action === 'wc') {
    const st = wiz.get(a);
    if (action === 'wc') { wiz.delete(a); return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('Cancelled — nothing was changed.')], components: [] }); }
    if (!st || st.userId !== i.user.id) return fail(i, 'This menu expired — open the action again from the panel.');
    const o = st.action.options.filter(isPicker)[st.step];
    if (!o) return fail(i, 'This step is already done (double click or an old menu). Open the action again from the panel if you need to.');
    if (action === 'ws') st.values[o.name] = null;
    else if (o.type === 6) { st.values[o.name] = i.users?.first() ?? null; st.members[o.name] = i.members?.first() ?? null; }
    else if (o.type === 7) { const id = i.channels?.first()?.id; st.values[o.name] = id ? await i.client.channels.fetch(id).catch(() => i.channels.first()) : null; }
    else if (o.type === 8) { const id = i.roles?.first()?.id; st.values[o.name] = id ? (await i.guild?.roles.fetch(id).catch(() => null)) ?? i.roles.first() : null; }
    else if (o.type === 9) st.values[o.name] = i.users?.first() ?? i.roles?.first() ?? null;
    else if (o.type === 5) st.values[o.name] = i.values?.[0] === 'true';
    else if (o.type === 4 || o.type === 10) st.values[o.name] = Number(i.values?.[0]);
    else st.values[o.name] = i.values?.[0] ?? null;
    st.step++;
    return advance(i, st);
  }

  // Everything below is board-only (inhouse staff may use the inhouse parts)
  const staffish = isBoard(i) || isInhouseStaff(i);
  if (!staffish) return fail(i, 'Only the board can use this panel.');

  // ⚡ Quick actions that start a normal panel action
  if (action === 'announce' && isBoard(i)) return require('./announce').onButton(Object.assign(Object.create(i), { customId: 'an:new' }));
  if (action === 'vbcancel' && isBoard(i)) {
    const act = findAction(action === 'vbcancel' ? 'volleyball cancel' : 'embed post');
    if (!act) return fail(i, 'That part of the bot isn\'t loaded.');
    return startAction(i, act);
  }

  if (!isBoard(i) && !['season', 'season2', 'undo', 'undo2', 'draftmode', 'draftset', 'valveto', 'valvetoset', 'market', 'general', 'inhousechat', 'marketpick', 'generalpick', 'inhousechatpick', 'bounties', 'bountyrm'].includes(action)) return fail(i, 'Only the board can do that.');

  // 📨 Message someone as the board
  if (action === 'dm') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('📨 Message Someone as the Board')
      .setDescription('They\'ll see it as coming from **the NTNUI E-Sport board** — not from you.\n-# The staff log records who sent it, so it can\'t be misused quietly.')],
    components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('bd:dmuser').setPlaceholder('Who should get the message?'))] });
  }
  if (action === 'dmuser') {
    const u = i.users?.first();
    if (!u || u.bot) return fail(i, 'Pick a real member.');
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`📨 Message for ${keepCase(u.username)}`).setDescription('What kind of message is it?')],
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`bd:dmtpl:${u.id}`).setPlaceholder('Pick a type')
        .addOptions(Object.entries(TEMPLATES).map(([k, t]) => ({ label: t.label, value: k, emoji: t.emoji, description: k === 'warning' ? 'Red card · counted in their warnings' : undefined }))))] });
  }
  if (action === 'dmtpl') {
    const t = TEMPLATES[i.values?.[0]] ?? TEMPLATES.blank;
    return i.showModal(new ModalBuilder().setCustomId(`bd:dmform:${a}:${i.values?.[0] ?? 'blank'}`).setTitle(`${t.emoji} ${t.label}`.slice(0, 45)).addLabelComponents(
      new LabelBuilder().setLabel('Title').setDescription('The heading of the message').setTextInputComponent(new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setMaxLength(100).setValue(t.title).setRequired(true)),
      new LabelBuilder().setLabel('Message').setDescription('Be clear and kind — they can reply to the board.').setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(true))));
  }
  // ⚠️ Warn someone (a red board message, counted in their warnings)
  if (action === 'warn') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xef4444).setTitle('⚠️ Warn Someone')
      .setDescription('They get an **official warning from the board** by DM (not from you), and it\'s counted in their warnings.\n-# The staff log records who sent it.')],
    components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('bd:warnpick').setPlaceholder('Who are you warning?'))] });
  }
  if (action === 'warnpick') {
    const u = i.users?.first();
    if (!u || u.bot) return fail(i, 'Pick a real member.');
    const n = (board(gid).warnings?.[u.id] ?? []).length;
    return i.showModal(new ModalBuilder().setCustomId(`bd:dmform:${u.id}:warning`).setTitle(`⚠️ Warning #${n + 1} for ${keepCase(u.username)}`.slice(0, 45)).addLabelComponents(
      new LabelBuilder().setLabel('Title').setTextInputComponent(new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setMaxLength(100).setValue('Official Warning From the Board').setRequired(true)),
      new LabelBuilder().setLabel('Message').setDescription('What happened and what you expect. Be clear and fair — they can reply.').setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(2000).setRequired(true))));
  }

  // 🔎 Member lookup
  if (action === 'lookup') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🔎 Member Lookup').setDescription('Everything the bot knows about one member, in one place.')],
      components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('bd:lookuppick').setPlaceholder('Pick a member'))] });
  }
  if (action === 'lookuppick') {
    const u = i.users?.first();
    if (!u) return fail(i, 'Pick a member.');
    return i.update({ ...(await lookupMessage(i, u)), components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('bd:lookuppick').setPlaceholder('Look up someone else'))] });
  }

  // 📥 Board inbox
  if (action === 'inbox') {
    if (!isBoard(i)) return fail(i, DENIED.board);
    const payload = require('./inbox').inboxMessage(i.client, gid, null, i);
    return i.message?.flags?.has?.(MessageFlags.Ephemeral) && i.message?.embeds?.[0]?.title?.startsWith?.('📥') ? i.update(payload) : i.reply({ flags: MessageFlags.Ephemeral, ...payload });
  }
  if (action === 'inboxpick' || action === 'inboxdo') { // 2.1: take / release / snooze an inbox item
    if (!isBoard(i)) return fail(i, DENIED.board);
    const IB = require('./inbox');
    const TU = require('./tryouts/ui');
    const upd = (p) => (i.message?.flags?.has?.(MessageFlags.Ephemeral) ? i.update(p) : i.reply({ flags: MessageFlags.Ephemeral, ...p }));
    if (action === 'inboxpick') {
      if (TU.turnPage(i)) return upd(IB.inboxMessage(i.client, gid, null, i));
      return upd(IB.itemMessage(i.client, gid, TU.picked(i)[0]));
    }
    const [, , key, op] = i.customId.split(':');
    const msg = IB.act(gid, key, op, i.user.id);
    return op === 'snooze' ? upd(IB.inboxMessage(i.client, gid, msg, i)) : upd(IB.itemMessage(i.client, gid, key, msg));
  }
  if (action === 'tickets') { // 🎫 the staff ticket inbox, with filters
    if (!isBoard(i)) return fail(i, DENIED.board);
    const payload = require('./tickets').inboxScreen(gid, i.user.id, a ?? 'all');
    if (a && i.message?.flags?.has?.(MessageFlags.Ephemeral)) { const { flags, ...rest } = payload; return i.update(rest); }
    return i.reply(payload);
  }

  if (action === 'warnings') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('📋 View Warnings').setDescription('Whose warnings do you want to see?')],
      components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('bd:warnuser').setPlaceholder('Pick a member'))] });
  }
  if (action === 'warnuser') {
    const u = i.users?.first();
    const list = board(gid).warnings?.[u?.id] ?? [];
    return i.update({ components: [], allowedMentions: { parse: [] }, embeds: [new EmbedBuilder().setColor(list.length ? 0xef4444 : colors.success)
      .setTitle(`📋 Warnings for ${u?.username ? keepCase(u.username) : 'That Member'}`)
      .setDescription(list.length ? list.slice(-10).reverse().map((w) => `• <t:${Math.floor(w.at / 1000)}:d> **${w.title}** — sent by <@${w.by}>\n  -# ${w.text.slice(0, 150)}`).join('\n') : 'No warnings. 👍')] });
  }
  if (action === 'boardrole') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🛡️ Board Role').setDescription('People with this role can use the whole panel (people with **Manage Server** always can).')],
      components: [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId('bd:boardrolepick').setPlaceholder('Pick the board role'))] });
  }
  if (action === 'boardrolepick') {
    if (!hasPerm(i, PF.ManageGuild)) return fail(i, 'Only people with Manage Server can change this.');
    board(gid).roleId = i.roles?.first()?.id ?? null;
    store.save();
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`🛡️ <@&${board(gid).roleId}> can now use the board panel.`)], components: [], allowedMentions: { parse: [] } });
  }

  // 🎯 League draft: Website / In Discord / drafter.lol (for new matches)
  if (action === 'draftmode' || action === 'draftset') {
    const ihs = store.guild(gid).inhouse;
    if (action === 'draftset' && DRAFT_MODES[a]) {
      ihs.draftMode = a;
      store.save();
      IH().log(i.client, gid, `🎯 <@${i.user.id}> switched the League draft to **${DRAFT_MODES[a][0]}**`);
    }
    const mode = ihs.draftMode ?? 'discord';
    const web = require('./inhouse/draftweb');
    const about = {
      web: `🌐 **Website** — one link per match: pick Blue / Red captain or spectator, big champion grid, instant clicks.${web.running() ? '' : '\n⚠️ The draft website isn\'t running right now (check DRAFT_PUBLIC_URL / the port in bot.env) — matches use the Discord draft until it is.'}`,
      discord: '🎯 **In Discord** — ready check, private captain pickers and a live board in the lobby.',
      link: '🔗 **drafter.lol** — the lobby links to drafter.lol; the Blue captain makes the draft.',
    };
    const payload = { flags: MessageFlags.Ephemeral,
      embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🎯 League Draft').setDescription(`${about[mode]}\n\nPick how new League matches draft:`).setFooter({ text: 'Matches that are already running keep the draft they started with.' })],
      components: [new ActionRowBuilder().addComponents(Object.entries(DRAFT_MODES).map(([k, [label, emoji]]) =>
        new ButtonBuilder().setCustomId(`bd:draftset:${k}`).setLabel(label).setEmoji(emoji).setStyle(k === mode ? ButtonStyle.Success : ButtonStyle.Secondary)))] };
    return action === 'draftset' ? i.update(payload) : i.reply(payload);
  }

  // 🗺️ Valorant map veto: Website / In Discord / Off (random map) — for new matches
  if (action === 'valveto' || action === 'valvetoset') {
    const MV = require('./inhouse/mapveto');
    const ihs = store.guild(gid).inhouse;
    if (action === 'valvetoset' && MV.MODES[a]) {
      ihs.valVeto = a;
      store.save();
      IH().log(i.client, gid, `🗺️ <@${i.user.id}> switched the Valorant map veto to **${MV.MODES[a][0]}**`);
    }
    const mode = MV.mode(gid);
    const web = require('./inhouse/draftweb');
    const about = {
      web: `🌐 **Website** — one link per match: 🪙 coin flip → the winner picks Attack or Defense → captains ban from ${IH().settings.vetoPoolSize ?? 7} random maps (coin-flip loser first) until one is left.${web.running() ? '' : '\n⚠️ The draft website isn\'t running right now — matches use the Discord veto until it is.'}`,
      discord: '🎯 **In Discord** — captains take turns pressing ban buttons in the lobby (no coin flip or side pick).',
      off: '🎲 **Off** — no veto, the bot picks a random map from the map pool.',
    };
    const payload = { flags: MessageFlags.Ephemeral,
      embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🗺️ Valorant Map Veto').setDescription(`${about[mode]}\n\nPick how new Valorant matches choose their map:`).setFooter({ text: 'Matches that are already running keep the veto they started with.' })],
      components: [new ActionRowBuilder().addComponents(Object.entries(MV.MODES).map(([k, [label, emoji]]) =>
        new ButtonBuilder().setCustomId(`bd:valvetoset:${k}`).setLabel(label).setEmoji(emoji).setStyle(k === mode ? ButtonStyle.Success : ButtonStyle.Secondary)))] };
    return action === 'valvetoset' ? i.update(payload) : i.reply(payload);
  }

  // 💬 General channel / 🛒 market
  if (action === 'general' || action === 'market' || action === 'inhousechat') {
    const info = {
      general: ['💬 Set General Channel', 'Recaps, season recaps and shoutouts are posted here.'],
      market: ['🛒 Post the Studiepoeng Market', 'Where should the market be posted? Posting it again moves it.'],
      inhousechat: ['🎮 Set Inhouse Chat', 'Your inhouse chat channel (e.g. #general-inhouse). Bounty announcements are posted here.'],
    }[action];
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(info[0]).setDescription(info[1])],
    components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`bd:${action}pick`).setChannelTypes(0, 5).setPlaceholder('Pick a channel'))] });
  }
  if (action === 'generalpick') {
    const ch = i.channels?.first();
    store.guild(gid).inhouse.generalChannelId = ch?.id ?? null;
    store.save();
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`💬 Recaps and shoutouts go to ${ch} from now on.`)], components: [] });
  }
  // 🧹 Remove a bounty players bought for someone (refunds the buyers)
  if (action === 'bounties') {
    const shop = require('./inhouse/shop');
    const list = shop.placedBounties(gid);
    if (!list.length) return fail(i, 'There are no bounties placed on anyone right now.');
    const names = await Promise.all(list.slice(0, 25).map(async ([u]) => (await i.client.users.fetch(u).catch(() => null))?.username ?? 'Unknown player'));
    return i.reply({ flags: MessageFlags.Ephemeral,
      embeds: [new EmbedBuilder().setColor(0xe5484d).setTitle('🧹 Remove a Bounty')
        .setDescription(`${list.slice(0, 10).map(([u, b]) => `• <@${u}> — ⭐ **${b.amount}** from ${b.by.length} player${b.by.length > 1 ? 's' : ''}`).join('\n')}\n\nPick one to remove. **Everyone who paid gets their Studiepoeng back** and a DM about it.`)],
      allowedMentions: { parse: [] },
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('bd:bountyrm').setPlaceholder('Which bounty?')
        .addOptions(list.slice(0, 25).map(([u, b], k) => ({ label: `${names[k]} — ⭐ ${b.amount}`.slice(0, 100), value: u, emoji: '🎯' }))))] });
  }
  if (action === 'bountyrm') {
    const res = await require('./inhouse/shop').removeBounty(i.client, gid, i.values?.[0], i.user.id);
    if (!res) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('That bounty is already gone.')], components: [] });
    try { require('./inhouse')._.audit(gid, i.user.id, 'bounty removed', { target: i.values[0], before: res.amount, after: 0 }); store.save(); } catch { /* */ }
    return i.update({ components: [], allowedMentions: { parse: [] }, embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🧹 Bounty Removed')
      .setDescription(`The ⭐ **${res.amount}** bounty on <@${i.values[0]}> is gone.\n${res.refunds.length ? `Refunded: ${res.refunds.map(([u, a]) => `<@${u}> ⭐ ${a}`).join(', ')}` : 'Nothing left to refund.'}`)] });
  }
  if (action === 'inhousechatpick') {
    const ch = i.channels?.first();
    store.guild(gid).inhouse.inhouseChatChannelId = ch?.id ?? null;
    store.save();
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`🎮 Bounty announcements go to ${ch} from now on.`)], components: [] });
  }
  if (action === 'marketpick') {
    const ch = await i.client.channels.fetch(i.channels?.first()?.id).catch(() => null);
    const shop = require('./inhouse/shop');
    const old = store.guild(gid).inhouse.shop;
    if (old?.channelId && old.messageId) { const oc = await i.client.channels.fetch(old.channelId).catch(() => null); await oc?.messages.delete(old.messageId).catch(() => {}); }
    const msg = ch ? await shop.postShop(i.client, gid, ch) : null;
    return i.update({ embeds: [new EmbedBuilder().setColor(msg ? colors.success : colors.danger).setDescription(msg ? `🛒 The market is up in ${ch} — [jump to it](${msg.url})` : 'I couldn\'t post there — check my permissions in that channel.')], components: [] });
  }

  // 🏁 End Season (asks twice)
  if (action === 'season') {
    const season = require('./inhouse/season');
    const st = season.status(gid);
    if (st.canUndo) return fail(i, 'The last season ended less than 24 hours ago. Undo it first, or wait until the undo window closes.');
    const f = season.seasonFacts(gid);
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xef4444).setTitle(`🏁 End ${st.name}?`).setDescription([
      `This season so far: **${f.ms.length}** matches · **${f.players.size}** players.`, '',
      '**What happens:**',
      '1. 💾 A backup is made first',
      '2. 📣 The season recap and a Hall of Fame per game are posted in general',
      '3. 🏆 The top 3 of each game get a permanent champion role',
      '4. 🎁 Everyone gets their season Wrapped by DM',
      '5. 🔄 Leaderboards start fresh (the hidden skill rating is kept)',
      '6. ⭐ Everyone keeps 20% of their Studiepoeng + 500',
      '7. 🛍️ Market items (colors, titles, flair) are removed after 24 hours', '',
      '-# You can undo everything within 24 hours.',
    ].join('\n'))],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('bd:season2').setLabel(`Yes, End ${st.name}`).setEmoji('🏁').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('bd:wc:none').setLabel('Cancel').setStyle(ButtonStyle.Secondary))] });
  }
  if (action === 'season2') {
    return i.showModal(new ModalBuilder().setCustomId('bd:seasonform').setTitle('Are You Sure?').addLabelComponents(
      new LabelBuilder().setLabel('Type END to confirm').setDescription('This ends the season for everyone.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('confirm').setStyle(TextInputStyle.Short).setMaxLength(10).setPlaceholder('END'))));
  }
  if (action === 'undo') {
    const st = require('./inhouse/season').status(gid);
    if (!st.canUndo) return fail(i, 'There\'s nothing to undo.');
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xf59e0b).setTitle(`↩️ Undo the End of ${st.lastEnd.name}?`)
      .setDescription('Stats, leaderboards and Studiepoeng go back to how they were. The recap posts and champion roles are removed.\n-# Wrapped DMs that were already sent can\'t be taken back.')],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('bd:undo2').setLabel('Yes, Undo It').setEmoji('↩️').setStyle(ButtonStyle.Danger))] });
  }
  if (action === 'undo2') {
    await i.deferUpdate().catch(() => {});
    const res = await require('./inhouse/season').undoSeason(i.client, gid, i.user.id);
    refreshPanel(i.client, gid).catch(() => {});
    return i.editReply({ components: [], embeds: [new EmbedBuilder().setColor(res.error ? colors.danger : colors.success).setDescription(res.error ?? `↩️ The end of **${res.name}** was undone. Everything is back.`)] });
  }
}

async function onModal(i) {
  const [, action, a, b] = i.customId.split(':');

  if (action === 'dmreplyform') {
    const gid = a;
    const text = i.fields.getTextInputValue('text').trim();
    const ch = await boardChannel(i.client, gid);
    if (!ch) return i.reply({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('I couldn\'t deliver that — please open a ticket in the server instead.')] });
    await ch.send({ embeds: [new EmbedBuilder().setColor(0x3b82f6).setTitle('💬 Reply to a Board Message').setDescription(`From <@${i.user.id}>:\n> ${text.replace(/\n/g, '\n> ')}`)], allowedMentions: { parse: [] }, keepEmbeds: true }).catch(() => {});
    return i.reply({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription('✅ Your reply was sent to the board.')] });
  }

  const gid = i.guildId;
  if (action === 'wm') {
    const st = wiz.get(a);
    if (!st || st.userId !== i.user.id) return fail(i, 'This form expired — open the action again from the panel.');
    const pages = textPages(st.action);
    const page = st.textPage ?? 0;
    for (const o of pages[page] ?? []) {
      let raw;
      try { raw = i.fields.getTextInputValue(o.name)?.trim(); } catch { raw = ''; }
      if (!raw) { st.values[o.name] = null; continue; }
      if (o.type === 4 || o.type === 10) {
        const n = Number(raw.replace(',', '.'));
        if (!Number.isFinite(n) || (o.type === 4 && !Number.isInteger(n))) return fail(i, `**${words(o.name)}** must be a ${o.type === 4 ? 'whole ' : ''}number.`);
        if ((o.min_value != null && n < o.min_value) || (o.max_value != null && n > o.max_value)) return fail(i, `**${words(o.name)}** must be between ${o.min_value ?? '…'} and ${o.max_value ?? '…'}.`);
        st.values[o.name] = n;
      } else st.values[o.name] = raw;
    }
    for (const o of pages[page] ?? []) if (o.required && st.values[o.name] == null) return fail(i, `**${words(o.name)}** is required.`);
    if (page + 1 < pages.length) { // more optional boxes than fit in one form → offer a second form
      st.textPage = page + 1;
      const next = pages[page + 1].map((o) => `**${words(o.name)}**`).join(', ');
      return i.reply({ flags: MessageFlags.Ephemeral,
        embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`${st.action.label} — More Options?`)
          .setDescription(`Got it! There are more optional settings: ${next}.\nAdd them, or finish now with what you've filled in.`)],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`bd:wmore:${st.token}`).setLabel('More Options').setEmoji('➕').setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(`bd:wdone:${st.token}`).setLabel('Finish Now').setEmoji('✅').setStyle(ButtonStyle.Success),
        )] });
    }
    st.textDone = true;
    return run(i, st);
  }

  if (!isBoard(i) && action !== 'seasonform') return fail(i, 'Only the board can do that.');

  if (action === 'dmform') {
    const t = TEMPLATES[b] ?? TEMPLATES.blank;
    const title = i.fields.getTextInputValue('title').trim();
    const text = i.fields.getTextInputValue('text').trim();
    if (!title || !text) return fail(i, 'The title and the message can\'t be empty. Nothing was sent.');
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const user = await i.client.users.fetch(a).catch(() => null);
    const sent = await user?.send({ embeds: [new EmbedBuilder().setColor(t.color).setTitle(`${t.emoji} ${title}`).setDescription(text)
      .setFooter({ text: `From the ${i.guild?.name ?? 'NTNUI E-Sport'} board · You can reply with the button below` })], keepEmbeds: true,
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`bd:dmreply:${gid}`).setLabel('Reply to the Board').setEmoji('💬').setStyle(ButtonStyle.Secondary))] }).catch(() => null);
    if (!sent) return fail(i, `I couldn't DM <@${a}> — they probably have DMs from this server turned off. Try a ticket or talk to them directly.`);
    if (b === 'warning') ((board(gid).warnings ??= {})[a] ??= []).push({ at: Date.now(), by: i.user.id, title, text: text.slice(0, 500) });
    store.save();
    try { IH().log(i.client, gid, `📨 <@${i.user.id}> sent a ${t.label.toLowerCase()} to <@${a}> as the board: **${title}**`); } catch { /* inhouse off */ }
    const count = b === 'warning' ? board(gid).warnings[a].length : 0;
    return ok(i, `Sent to <@${a}> as **the board**.${b === 'warning' ? `\n⚠️ That's warning **#${count}** for them.` : ''}\n\n> ${text.slice(0, 300).replace(/\n/g, '\n> ')}`, '📨 Message Sent');
  }

  if (action === 'seasonform') {
    if (!(isBoard(i) || isInhouseStaff(i))) return fail(i, 'Only the board can do that.');
    if (i.fields.getTextInputValue('confirm').trim().toUpperCase() !== 'END') return fail(i, 'Not confirmed — nothing was changed. Type **END** to end the season.');
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const res = await require('./inhouse/season').endSeason(i.client, gid, i.user.id);
    if (res.error) return fail(i, res.error);
    refreshPanel(i.client, gid).catch(() => {});
    return ok(i, [
      `**${res.name}** is over: ${res.matches} matches · ${res.players} players.`,
      res.recapUrl ? `📣 [See the recap](${res.recapUrl})` : '⚠️ No general channel was found for the recap — set one with **Set General Channel**.',
      `🏆 ${res.roles} champion role${res.roles === 1 ? '' : 's'} given · 🎁 Wrapped DMs going out to ${res.dms} players`,
      `-# You can undo this until <t:${Math.floor(res.undoUntil / 1000)}:f> with **Undo Season End**.`,
    ].join('\n'), '🏁 Season Ended');
  }
}

/** Keep the panel's status lines fresh (every 5 minutes). */
let lastRefresh = 0;
async function tick(client) {
  if (Date.now() - lastRefresh < 5 * 60_000) return;
  lastRefresh = Date.now();
  for (const gid of store.guildIds()) if (board(gid).panelMessageId) await refreshPanel(client, gid).catch(() => {});
}

module.exports = { name: 'board', prefix: 'bd', commands, commandNames: ['panel'], onCommand, onButton, onModal, tick, statusOf, inboxMessage, lookupMessage, isBoard, isOrganizer, canPanel, DENIED, MEMBER_COMMANDS, panelMessage, sectionMessage, sectionById, actionsFor, SECTIONS, findAction, startAction, refreshPanel };
