// Team Check-In: the board's screens (Board Panel → 📋 Team Check-In).
//
//   Home              start a check-in, open the current one, test mode, earlier check-ins
//   Start (2 steps)   pick the team roles → check teams, games, deadline, DMs, reminders and the overview channel → Start
//   Check-in screen   overview with notes, remind now, set someone's answer, export, update team members, deadline, close
//   Test mode         fake teams with fake players in a channel you pick; simulate answers, try a reminder, clean up

const { ActionRowBuilder, ButtonStyle, RoleSelectMenuBuilder, ChannelSelectMenuBuilder, ChannelType, UserSelectMenuBuilder } = require('discord.js');
const store = require('../../store');
const S = require('./state');
const R = require('./render');
const Send = require('./send');
const U = require('../tryouts/ui');
const { setAnswer } = require('./answers');

const Board = () => require('../board');
const DENY = 'Only the board can run team check-ins.';
const B = ButtonStyle;

// ── Status line (Board Panel) ────────────────────────────────
function statusLine(gid) {
  const x = S.current(gid);
  if (!x) {
    const last = S.runs(gid).find((r) => !r.test);
    return last ? `⚪ No check-in running · last: ${last.name}` : '⚪ No check-in running';
  }
  const n = S.countRun(x);
  return `🟢 ${x.name}: ${n.total - n.none}/${n.total} answered · ✅ ${n.stay} · ❌ ${n.leave} · ❔ ${n.unsure} · closes ${U.ts(x.deadline, 'R')}`;
}

// ── Home ─────────────────────────────────────────────────────
function homeScreen(i, top) {
  const gid = i.guildId;
  const x = S.current(gid);
  const test = S.currentTest(gid);
  const past = S.runs(gid).filter((r) => !r.test && r.status === 'closed');
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(
    'Ask every team\'s players if they\'re **staying next semester**. The bot:',
    '• posts the question with **Staying / Leaving / Not Sure Yet** buttons in each team\'s chat',
    '• DMs every player the same buttons (they can add a note only the board sees)',
    '• reminds whoever hasn\'t answered, 3 days and 1 day before the deadline',
    '• keeps a **live overview** per game and team in a channel you pick, and closes by itself at the deadline',
    '',
    x ? `**Running now:** ${statusLine(gid)}` : '⚪ No check-in is running.',
  );
  if (test) lines.push(`🧪 A test check-in is open (${test.status}).`);
  return U.screen(U.note('📋 Team Check-In', lines, 'info', 'Try it safely first with 🧪 Test Mode: fake teams, nobody is pinged.'), [
    U.buttons([
      x ? [`ci:run:${x.id}`, `Open ${x.name} Check-In`, '📋', B.Primary] : ['ci:new', 'Start a Check-In', '▶️', B.Primary],
      ['ci:test', test ? 'Open Test Check-In' : 'Test Mode', '🧪', B.Secondary],
      past.length ? ['ci:past', 'Earlier Check-Ins', '🗂️', B.Secondary] : null,
    ].filter(Boolean)),
  ]);
}

// ── Start: a draft kept for 30 minutes ───────────────────────
const drafts = new Map();
const newToken = () => Math.random().toString(36).slice(2, 9);
function sweep() { for (const [k, d] of drafts) if (Date.now() - d.at > 30 * 60_000) drafts.delete(k); }
function draftOf(i, tok) {
  sweep();
  const d = drafts.get(tok);
  return d && d.uid === i.user.id && d.gid === i.guildId ? d : null;
}

function pickTeamsScreen(i, d, top) {
  const known = S.knownTeams(i.guildId);
  const lines = [];
  if (top) lines.push(top, '');
  lines.push('**Step 1 of 2: which teams?**', 'Pick the **team roles** below (up to 25). Everyone with a picked role gets asked.');
  lines.push(Object.keys(known).length
    ? `-# I pre-picked the ${Object.keys(known).length} team${Object.keys(known).length === 1 ? '' : 's'} the bot already knows (aktivHverdag team list and Tryouts teams). Add or remove roles as you like.`
    : '-# The bot doesn\'t know any teams yet, so pick them by hand. Tip: teams added in aktivHverdag → Add or Remove a Team come pre-picked next time.');
  if (d.roles.length) lines.push('', `**Picked:** ${d.roles.map((r) => `<@&${r}>`).join(' ')}`);
  const menu = new RoleSelectMenuBuilder().setCustomId(`ci:wroles:${d.tok}`).setPlaceholder('Pick the team roles').setMinValues(1).setMaxValues(25);
  if (d.roles.length) menu.setDefaultRoles(...d.roles.slice(0, 25));
  return U.screen(U.note('▶️ Start a Check-In', lines), [
    new ActionRowBuilder().addComponents(menu),
    U.buttons([[`ci:wnext:${d.tok}`, d.roles.length ? `Next: Check ${d.roles.length} Team${d.roles.length === 1 ? '' : 's'}` : 'Next', '➡️', B.Primary, !d.roles.length], ['ci:home', 'Cancel', null, B.Secondary]]),
  ]);
}

/** Look the picked roles up: names, members, team chats, games. */
async function loadTeams(i, d) {
  const known = S.knownTeams(i.guildId);
  for (const roleId of d.roles) {
    d.names[roleId] = (await Send.roleName(i.client, i.guildId, roleId)) ?? d.names[roleId] ?? 'Team';
    d.members[roleId] = (await Send.roleMembers(i.client, i.guildId, roleId)) ?? [];
    d.channels[roleId] ??= known[roleId]?.channelId ?? null;
    d.games[roleId] ??= known[roleId]?.game ?? S.guessGame(d.names[roleId]);
  }
}

function checkScreen(i, d, top) {
  const lines = [];
  if (top) lines.push(top, '');
  const players = new Set(d.roles.flatMap((r) => d.members[r].map((m) => m.id)));
  lines.push('**Step 2 of 2: check and start**', '',
    `**Check-in:** ${d.name}`,
    `**Closes:** ${U.ts(d.deadline, 'f')} (${U.ts(d.deadline, 'R')})`,
    `**DMs:** ${d.dm ? '📨 every player also gets a DM with the buttons (recommended)' : '💬 only in the team chats (teams without a team chat still get DMs)'}`,
    `**Reminders:** ${d.autoRemind ? '🔔 3 days and 1 day before the deadline, only to those who haven\'t answered' : '🔕 off (you can still press Remind Now)'}`,
    `**Live overview:** ${d.overviewChannelId ? `<#${d.overviewChannelId}>` : '⚠️ no channel picked: you can only see it here, privately'}`,
    d.intro ? `**Extra message:** ${U.fit(d.intro, 200)}` : null,
    '', `**${d.roles.length} team${d.roles.length === 1 ? '' : 's'} · ${players.size} player${players.size === 1 ? '' : 's'}**`);
  const empty = [];
  for (const roleId of d.roles) {
    const g = S.GAMES[d.games[roleId]] ?? S.GAMES.other;
    const n = d.members[roleId].length;
    if (!n) empty.push(roleId);
    lines.push(`${g.emoji} **${U.fit(d.names[roleId], 40)}** · ${g.short} · ${n} player${n === 1 ? '' : 's'} · ${d.channels[roleId] ? `💬 <#${d.channels[roleId]}>` : '📭 no team chat, DMs only'}`);
  }
  if (empty.length) lines.push('', `⚠️ Nobody has ${empty.map((r) => `<@&${r}>`).join(', ')} right now.`);
  const rows = [
    U.buttons([[`ci:wgo:${d.tok}`, 'Start Check-In', '✅', B.Success, !players.size], [`ci:wedit:${d.tok}`, 'Name, Deadline & Message', '✏️', B.Secondary],
      [`ci:wdm:${d.tok}`, `DMs: ${d.dm ? 'On' : 'Off'}`, '📨', B.Secondary], [`ci:wrem:${d.tok}`, `Reminders: ${d.autoRemind ? 'On' : 'Off'}`, '🔔', B.Secondary], [`ci:wback:${d.tok}`, 'Back', null, B.Secondary]]),
    new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`ci:wov:${d.tok}`).setChannelTypes(ChannelType.GuildText).setPlaceholder('Where should the live overview go? (e.g. the board channel)')),
    U.menu(`ci:wfix:${d.tok}`, 'Wrong game for a team? Pick the team to fix it', d.roles.map((r) => ({ label: d.names[r], value: r, description: `Now: ${(S.GAMES[d.games[r]] ?? S.GAMES.other).name}`, emoji: (S.GAMES[d.games[r]] ?? S.GAMES.other).emoji }))),
  ];
  return U.screen(U.note('▶️ Start a Check-In', lines, 'info', 'Team chats come from the aktivHverdag team list and the Tryouts teams. Nobody is asked until you press Start.'), rows);
}

function fixGameScreen(d, roleId) {
  return U.screen(U.note(`🎮 Which Game Is ${U.fit(d.names[roleId], 60)}?`, 'Pick the game this team plays. It decides where the team shows up in the overview.'), [
    U.buttons(['lol', 'val', 'cs2', 'ow', 'deadlock'].map((k) => [`ci:wgame:${d.tok}:${roleId}:${k}`, S.GAMES[k].short, S.GAMES[k].emoji, d.games[roleId] === k ? B.Primary : B.Secondary])),
    U.buttons([[`ci:wgame:${d.tok}:${roleId}:other`, 'Other', S.GAMES.other.emoji, d.games[roleId] === 'other' ? B.Primary : B.Secondary], [`ci:wnext:${d.tok}`, 'Back', null, B.Secondary]]),
  ]);
}

async function start(i, d) {
  const gid = i.guildId;
  if (S.current(gid)) return U.say(i, '⚠️ Already Running', `The ${S.current(gid).name} check-in is still open. Close it first.`, 'bad', [U.buttons([[`ci:run:${S.current(gid).id}`, 'Open It', '📋', B.Primary]])]);
  drafts.delete(d.tok); // a double click can't start two
  await i.deferUpdate?.().catch(() => {});
  await loadTeams(i, d); // fresh member lists
  const x = S.newRun(gid, { name: d.name, deadline: d.deadline, dm: d.dm, autoRemind: d.autoRemind, intro: d.intro, overviewChannelId: d.overviewChannelId, by: i.user.id });
  for (const roleId of d.roles) {
    const players = {};
    for (const m of d.members[roleId]) players[m.id] = { name: m.name, answer: null, note: null, at: null, by: null, dm: null, gone: false };
    x.teams[roleId] = { key: roleId, roleId, name: d.names[roleId], game: d.games[roleId], channelId: d.channels[roleId], messageId: null, players };
  }
  store.save();
  const out = await Send.ask(i.client, gid, x);
  const bits = [`✅ **${x.name} check-in started.** ${out.players} player${out.players === 1 ? '' : 's'} on ${Object.keys(x.teams).length} team${Object.keys(x.teams).length === 1 ? '' : 's'} were asked.`,
    `💬 Posted in ${out.posted} team chat${out.posted === 1 ? '' : 's'} · 📨 ${out.dmSent} DM${out.dmSent === 1 ? '' : 's'} sent`];
  if (out.dmFailed) bits.push(`📭 ${out.dmFailed} player${out.dmFailed === 1 ? ' has' : 's have'} DMs closed: they can still answer in their team chat.`);
  if (out.chatFailed.length) bits.push(`⚠️ I couldn't post in the team chat of ${out.chatFailed.join(', ')} (check that I can send messages there). Those players got DMs instead.`);
  if (x.overview.channelId && !x.overview.messageIds.length) bits.push(`⚠️ I couldn't post the overview in <#${x.overview.channelId}>.`);
  return U.show(i, runScreen(i, x, bits.join('\n')));
}

// ── One check-in ─────────────────────────────────────────────
function runScreen(i, x, top) {
  const e = R.summaryCard(x, { top });
  const extra = [];
  for (const { game } of S.byGame(x)) {
    const n = S.countRun(x, game);
    const g = S.GAMES[game];
    extra.push(`${g.emoji} **${g.short}**: ✅ ${n.stay} · ❌ ${n.leave} · ❔ ${n.unsure} · ${S.WAITING} ${n.none}`);
  }
  // 2.0: teams that may have roster problems (fewer players staying than a full team), and the last check-in to compare
  const SIZE = { lol: 5, val: 5, cs2: 5, ow: 5, deadlock: 6 };
  const risky = Object.values(x.teams).map((t) => ({ t, n: S.countTeam(t) })).filter(({ t, n }) => n.stay < (SIZE[t.game] ?? 5) && (n.leave || n.none || n.unsure))
    .sort((p, q) => p.n.stay - q.n.stay);
  if (risky.length) extra.push('', `⚠️ **Teams that may be short next semester (${risky.length})**`, ...risky.slice(0, 8).map(({ t, n }) => `• ${t.name}: ✅ ${n.stay}/${SIZE[t.game] ?? 5} staying · ❌ ${n.leave} · ❔ ${n.unsure} · ${S.WAITING} ${n.none} no answer`),
    '-# No answer is never counted as leaving, and nobody is removed from a team automatically.');
  const prev = S.runs(i.guildId).find((r) => !r.test && r.status === 'closed' && r.id !== x.id);
  if (prev) { const p = S.countRun(prev); extra.push(`-# Last check-in (${prev.name}): ✅ ${p.stay} staying · ❌ ${p.leave} leaving · ❔ ${p.unsure} not sure · ${p.none} no answer, of ${p.total}.`); }
  const unreachable = Object.values(x.teams).flatMap((t) => S.activePlayers(t).filter(([, p]) => p.dm === 'failed' && !p.answer && !t.messageId).map(([uid, p]) => S.who(uid, p)));
  extra.push('', `📌 Live overview: ${x.overview.channelId ? `<#${x.overview.channelId}>` : 'not posted (press **Post or Move Overview**)'}`,
    `📨 DMs ${x.dm ? 'on' : 'off'} · 🔔 Auto reminders ${x.test ? 'off in test mode' : x.autoRemind ? 'on' : 'off'}${x.reminders.manual ? ` · last manual reminder ${U.ts(x.reminders.manual, 'R')}` : ''}`);
  if (unreachable.length) extra.push(`📭 Can't reach (DMs closed, no team chat): ${unreachable.slice(0, 15).join(', ')}. Ask them yourself, then use **Set Someone's Answer**.`);
  e.setDescription(U.fit(`${e.data.description}\n\n${extra.join('\n')}`, 4096));
  const open = x.status === 'open';
  const rows = [
    U.buttons([[`ci:ov:${x.id}`, 'Overview & Notes', '📊', B.Primary], [`ci:remind:${x.id}`, 'Remind Now', '🔔', B.Secondary, !open], [`ci:set:${x.id}`, 'Set Someone\'s Answer', '✏️', B.Secondary], [`ci:csv:${x.id}`, 'Export Spreadsheet', '📄', B.Secondary]]),
    U.buttons([[`ci:sync:${x.id}`, 'Update Team Members', '🔄', B.Secondary, !open || x.test], [`ci:dl:${x.id}`, open ? 'Change Deadline' : 'Reopen', open ? '⏰' : '▶️', B.Secondary], [`ci:post:${x.id}`, 'Post or Move Overview', '📌', B.Secondary],
      open ? [`ci:close:${x.id}`, 'Close Now', '🔒', B.Danger] : [`ci:del:${x.id}`, 'Delete', '🗑️', B.Danger],
      ...(!open && Object.values(x.teams).some((t) => Object.values(t.players).some((p) => p.note)) ? [[`ci:notesdel:${x.id}`, 'Delete Notes', '🧹', B.Danger]] : [])]),
  ];
  if (x.test) rows.push(U.buttons([[`ci:tsim:${x.id}`, 'Simulate Answers', '🎲', B.Primary, !open], [`ci:trem:${x.id}`, 'Try a Reminder', '🔔', B.Secondary, !open], [`ci:tend:${x.id}`, 'Jump to Deadline', '⏩', B.Secondary, !open], [`ci:tclean:${x.id}`, 'Clean Up Test', '🧹', B.Danger]]));
  rows.push(U.buttons([['ci:home', 'Back', null, B.Secondary]]));
  return U.screen(e, rows);
}

function overviewScreen(i, x, game) {
  const cards = [R.summaryCard(x), ...R.gameCards(x, { notes: true, game })];
  const packed = R.pack(cards);
  const embeds = packed.length > 1 ? [R.summaryCard(x, { top: 'Too much to show at once: pick a game below.' })] : packed[0];
  const games = S.byGame(x).map(({ game: k }) => ({ label: S.GAMES[k].name, value: k, emoji: S.GAMES[k].emoji, default: k === game }));
  return { flags: U.E, embeds, allowedMentions: { parse: [] }, components: [
    games.length > 1 ? U.menu(`ci:ovpick:${x.id}`, 'Show one game', [{ label: 'All games', value: 'all', emoji: '📋', default: !game }, ...games]) : null,
    U.buttons([[`ci:csv:${x.id}`, 'Export Spreadsheet', '📄', B.Secondary], [`ci:run:${x.id}`, 'Back', null, B.Secondary]]),
  ].filter(Boolean) };
}

async function setScreen(i, x, uid, top) {
  const teams = S.teamsOf(x, uid);
  const lines = [];
  if (top) lines.push(top, '');
  if (!teams.length) {
    lines.push(`<@${uid}> isn't on any team in this check-in. Add them to a team to set their answer.`);
    return U.screen(U.note('✏️ Set Someone\'s Answer', lines), [
      U.menu(`ci:setadd:${x.id}:${uid}`, 'Add them to a team', Object.values(x.teams).map((t) => ({ label: t.name, value: t.key, emoji: (S.GAMES[t.game] ?? S.GAMES.other).emoji }))),
      U.buttons([[`ci:set:${x.id}`, 'Pick Someone Else', '🔁', B.Secondary], [`ci:run:${x.id}`, 'Back', null, B.Secondary]]),
    ]);
  }
  lines.push(`Answers for ${S.who(uid, teams[0].players[uid])}. Use this when someone told you in person.`, '');
  for (const t of teams) { const p = t.players[uid]; lines.push(`**${t.name}:** ${p.answer ? R.answerLine(p.answer) : `${S.WAITING} no answer`}${p.note ? ` · 📝 *${U.fit(p.note, 150)}*` : ''}${p.by ? ' · set by the board' : ''}`); }
  const rows = teams.slice(0, 4).map((t) => U.buttons([
    ...Object.entries(S.ANSWERS).map(([a, v]) => [`ci:seta:${x.id}:${t.key}:${uid}:${a}`, `${U.fit(t.name, 30)}: ${v.label}`, v.emoji, t.players[uid].answer === a ? v.style : B.Secondary]),
    [`ci:seta:${x.id}:${t.key}:${uid}:clear`, 'Clear', '↩️', B.Secondary],
  ]));
  rows.push(U.buttons([[`ci:set:${x.id}`, 'Pick Someone Else', '🔁', B.Secondary], [`ci:run:${x.id}`, 'Back', null, B.Secondary]]));
  return U.screen(U.note('✏️ Set Someone\'s Answer', lines), rows);
}

const reachedText = (o) => `🔔 Reminded ${o.waiting} player${o.waiting === 1 ? '' : 's'} without an answer: ${o.dms} DM${o.dms === 1 ? '' : 's'}${o.failed ? ` (${o.failed} with DMs closed)` : ''} and ${o.chats} team chat message${o.chats === 1 ? '' : 's'}.`;

// ── Test mode ────────────────────────────────────────────────
const FIRST = ['Maja', 'Emil', 'Sofie', 'Jonas', 'Ingrid', 'Henrik', 'Nora', 'Sander', 'Thea', 'Magnus', 'Ida', 'Oskar', 'Live', 'Elias', 'Selma', 'Tobias', 'Frida', 'Mathias', 'Hedda', 'Kasper', 'Ylva', 'Aksel', 'Tiril', 'Johannes', 'Vilde', 'Isak'];
const NOTES = ['Exchange semester in spring', 'Would like a more casual team', 'Depends on my timetable', 'Want to try a different role', 'Master thesis semester'];
async function startTest(i, channelId) {
  const gid = i.guildId;
  const x = S.newRun(gid, { name: `Test ${S.nextSemesterName()}`, test: true, deadline: Date.now() + 2 * 86_400_000, overviewChannelId: channelId, by: i.user.id, dm: true, autoRemind: false });
  let k = 0;
  for (const game of ['lol', 'val', 'cs2', 'ow', 'deadlock']) {
    const key = `test-${game}`;
    const players = {};
    const size = game === 'deadlock' ? 6 : 5;
    for (let n = 0; n < size; n++) { k++; players[S.fakeId(k)] = { name: FIRST[(k - 1) % FIRST.length], answer: null, note: null, at: null, by: null, dm: null, gone: false }; }
    if (game === 'lol') players[i.user.id] = { name: i.member?.displayName ?? i.user.username, answer: null, note: null, at: null, by: null, dm: null, gone: false };
    x.teams[key] = { key, roleId: null, name: `Test ${S.GAMES[game].short} Team`, game, channelId: game === 'lol' ? channelId : null, messageId: null, players };
  }
  store.save();
  const out = await Send.ask(i.client, gid, x);
  return runScreen(i, x, `🧪 **Test check-in started** in <#${channelId}>: 5 fake teams with fake players (they never get DMs or pings). You're on **Test LoL Team**${out.dmSent ? ' and got a DM' : ''}, so you can answer like a player. Then press **Simulate Answers** to see the overview fill up.`);
}
function simulate(x) {
  let n = 0;
  for (const t of Object.values(x.teams)) {
    for (const [uid, p] of Object.entries(t.players)) {
      if (!S.isFake(uid) || p.answer || Math.random() < 0.4) continue;
      const r = Math.random();
      p.answer = r < 0.65 ? 'stay' : r < 0.85 ? 'leave' : 'unsure';
      p.at = Date.now();
      if (p.answer !== 'stay' && Math.random() < 0.6) p.note = NOTES[Math.floor(Math.random() * NOTES.length)];
      n++;
    }
  }
  store.save();
  return n;
}

// ── Buttons and forms ────────────────────────────────────────
async function onButton(i, parts) {
  const [, action, a1, a2, a3, a4] = parts;
  const gid = i.guildId;
  if (!Board().isBoard(i)) return U.sayNew(i, '⚠️ Hold up', DENY, 'bad');

  if (action === 'home') return U.show(i, homeScreen(i));

  // Start
  if (action === 'new') {
    if (S.current(gid)) return U.show(i, runScreen(i, S.current(gid), 'A check-in is already running. Close it before starting a new one.'));
    const d = { tok: newToken(), uid: i.user.id, gid, at: Date.now(), roles: Object.keys(S.knownTeams(gid)).slice(0, 25), names: {}, members: {}, channels: {}, games: {},
      name: S.nextSemesterName(), deadline: S.endOfDayIn(7), dm: true, autoRemind: true, intro: '',
      overviewChannelId: S.runs(gid).find((r) => !r.test)?.overview?.channelId ?? store.guild(gid).board?.panelChannelId ?? null };
    drafts.set(d.tok, d);
    return U.show(i, pickTeamsScreen(i, d));
  }
  if (action.startsWith('w')) {
    const d = draftOf(i, a1);
    if (!d) return U.say(i, '⌛ Expired', 'This menu expired. Start again from the panel.', 'quiet', [U.buttons([['ci:new', 'Start Again', '▶️', B.Primary]])]);
    d.at = Date.now();
    if (action === 'wroles') { d.roles = (i.values ?? []).slice(0, 25); return U.show(i, pickTeamsScreen(i, d)); }
    if (action === 'wback') return U.show(i, pickTeamsScreen(i, d));
    if (action === 'wnext') { await i.deferUpdate?.().catch(() => {}); await loadTeams(i, d); return U.show(i, checkScreen(i, d)); }
    if (action === 'wdm') { d.dm = !d.dm; return U.show(i, checkScreen(i, d)); }
    if (action === 'wrem') { d.autoRemind = !d.autoRemind; return U.show(i, checkScreen(i, d)); }
    if (action === 'wov') { d.overviewChannelId = i.values?.[0] ?? null; return U.show(i, checkScreen(i, d)); }
    if (action === 'wfix') return U.show(i, fixGameScreen(d, i.values?.[0]));
    if (action === 'wgame') { if (d.roles.includes(a2) && S.GAMES[a3]) d.games[a2] = a3; return U.show(i, checkScreen(i, d)); }
    if (action === 'wedit') {
      return i.showModal(U.modal(`ci:m:wedit:${d.tok}`, 'Name, Deadline & Message', [
        U.textField('name', 'Name of the check-in', { value: d.name, max: 40, hint: 'Usually the semester you\'re planning, e.g. "Spring 2027".' }),
        U.textField('when', 'Closes after (days) or on (date)', { value: '7', max: 12, hint: 'A number of days (1-60), or a date like 17.12. Closes at 23:59 that day.' }),
        U.textField('intro', 'Extra message to the players (optional)', { value: d.intro, required: false, long: true, max: 300, placeholder: 'E.g. "Tryouts for new players start in January."' }),
      ]));
    }
    if (action === 'wgo') return start(i, d);
    return null;
  }

  // Test mode
  if (action === 'test') {
    const t = S.currentTest(gid);
    if (t) return U.show(i, runScreen(i, t));
    return U.show(i, U.screen(U.note('🧪 Test Mode', ['Try the whole check-in safely: **5 fake teams** (one per game) with fake players, and **you** on the League team so you see what players see.', '',
      'Pick a channel to try it in (e.g. a board or bot-test channel). The test team message and the overview go there. Fake players never get DMs and nobody is pinged.', '', '🧹 **Clean Up Test** removes everything afterwards.']),
    [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId('ci:testch').setChannelTypes(ChannelType.GuildText).setPlaceholder('Pick a test channel')), U.buttons([['ci:home', 'Back', null, B.Secondary]])]));
  }
  if (action === 'testch') {
    if (S.currentTest(gid)) return U.show(i, runScreen(i, S.currentTest(gid)));
    const ch = i.values?.[0];
    if (!ch) return null;
    await i.deferUpdate?.().catch(() => {});
    return U.show(i, await startTest(i, ch));
  }

  if (action === 'past') {
    const past = S.runs(gid).filter((r) => !r.test && r.status === 'closed').slice(0, 25);
    return U.show(i, U.screen(U.note('🗂️ Earlier Check-Ins', past.length ? 'Pick one to see its answers or export them.' : 'No earlier check-ins yet.'), [
      U.menu('ci:pastpick', 'Pick a check-in', past.map((r) => { const n = S.countRun(r); return { label: r.name, value: r.id, description: `Closed ${new Date(r.closedAt ?? r.deadline).toISOString().slice(0, 10)} · ✅ ${n.stay} ❌ ${n.leave} ❔ ${n.unsure} ⏳ ${n.none}` }; })),
      U.buttons([['ci:home', 'Back', null, B.Secondary]]),
    ]));
  }

  // One check-in
  const x = S.run(gid, action === 'pastpick' ? i.values?.[0] : a1);
  if (!x) return U.say(i, '⚠️ Not Found', 'That check-in doesn\'t exist anymore.', 'quiet', [U.buttons([['ci:home', 'Back', null, B.Secondary]])]);
  const client = i.client;

  if (action === 'run' || action === 'pastpick') return U.show(i, runScreen(i, x));
  if (action === 'ov') return U.show(i, overviewScreen(i, x, a2 && S.GAMES[a2] ? a2 : null));
  if (action === 'ovpick') { const g = i.values?.[0]; return U.show(i, overviewScreen(i, x, S.GAMES[g] ? g : null)); }
  if (action === 'csv') return i.reply({ flags: U.E, content: `📄 **${x.name}**: every player, their answer and note. Opens in Excel or Google Sheets.`, files: [R.csv(x)] });

  if (action === 'remind' || action === 'remindyes' || action === 'trem') {
    if (x.status !== 'open') return U.show(i, runScreen(i, x, '🔒 This check-in is closed.'));
    const recent = x.reminders.manual && Date.now() - x.reminders.manual < 3_600_000;
    if (action === 'remind' && recent) {
      return U.say(i, '🔔 Remind Again?', `You already sent a reminder ${U.ts(x.reminders.manual, 'R')}. Send another one to everyone who still hasn't answered?`, 'warn',
        [U.buttons([[`ci:remindyes:${x.id}`, 'Remind Again', '🔔', B.Primary], [`ci:run:${x.id}`, 'Cancel', null, B.Secondary]])]);
    }
    await i.deferUpdate?.().catch(() => {});
    const o = await Send.remind(client, gid, x, 'manual');
    return U.show(i, runScreen(i, x, o.waiting ? reachedText(o) : '🎉 Everyone has answered, nobody to remind.'));
  }

  if (action === 'set') {
    return U.show(i, U.screen(U.note('✏️ Set Someone\'s Answer', 'Pick the player. Use this when someone told you their answer in person, or to fix a mistake.'), [
      new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`ci:setu:${x.id}`).setPlaceholder('Pick a player')),
      U.buttons([[`ci:run:${x.id}`, 'Back', null, B.Secondary]]),
    ]));
  }
  if (action === 'setu') return U.show(i, await setScreen(i, x, i.values?.[0]));
  if (action === 'setadd') {
    const t = x.teams[i.values?.[0]];
    if (!t) return null;
    const mem = await i.guild?.members?.fetch?.(a2).catch(() => null);
    t.players[a2] = { name: mem?.displayName ?? mem?.user?.username ?? a2, answer: null, note: null, at: null, by: null, dm: null, gone: false };
    store.save();
    Send.changed(client, gid, x, t);
    return U.show(i, await setScreen(i, x, a2, `➕ Added to **${t.name}**.`));
  }
  if (action === 'seta') {
    const t = x.teams[a2];
    if (!t?.players[a3]) return null;
    const answer = S.ANSWERS[a4] ? a4 : null;
    setAnswer(x, t, a3, answer, { by: answer ? i.user.id : null });
    Send.changed(client, gid, x, t);
    return U.show(i, await setScreen(i, x, a3, answer ? `Saved: **${t.name}** → ${R.answerLine(answer)}.` : `Cleared the answer for **${t.name}**.`));
  }

  if (action === 'sync') {
    await i.deferUpdate?.().catch(() => {});
    const o = await Send.syncMembers(client, gid, x);
    const bits = [];
    if (o.added.length) bits.push(`➕ New on a team (asked now): ${U.fit(o.added.join(', '), 600)}`);
    if (o.removed.length) bits.push(`➖ No longer on a team (left out of the counts): ${U.fit(o.removed.join(', '), 600)}`);
    if (o.missing.length) bits.push(`⚠️ These team roles were deleted: ${o.missing.join(', ')}`);
    return U.show(i, runScreen(i, x, bits.length ? bits.join('\n') : '🔄 Teams are up to date: nobody joined or left.'));
  }
  if (action === 'dl') {
    return i.showModal(U.modal(`ci:m:dl:${x.id}`, x.status === 'open' ? 'Change the Deadline' : 'Reopen the Check-In', [
      U.textField('when', 'Closes after (days) or on (date)', { value: '3', max: 12, hint: 'A number of days from today (1-60), or a date like 17.12. Closes at 23:59 that day.' }),
    ]));
  }
  if (action === 'post') {
    return U.show(i, U.screen(U.note('📌 Post or Move the Overview', [
      x.overview.channelId ? `It's in <#${x.overview.channelId}> now. Pick that channel to refresh it, or another one to move it there.` : 'Pick the channel the live overview should go in (e.g. the board channel).',
      '-# It updates by itself as players answer. Notes are never shown there, only 📝.']), [
      new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`ci:postpick:${x.id}`).setChannelTypes(ChannelType.GuildText).setPlaceholder('Pick a channel')),
      U.buttons([[`ci:run:${x.id}`, 'Back', null, B.Secondary]]),
    ]));
  }
  if (action === 'postpick') {
    const ch = i.values?.[0];
    if (!ch) return null;
    await i.deferUpdate?.().catch(() => {});
    const ok = await Send.moveOverview(client, gid, x, ch);
    return U.show(i, runScreen(i, x, ok ? `📌 The overview is in <#${ch}>.` : `⚠️ I couldn't post in <#${ch}>. Check that I can send messages and embeds there.`));
  }
  if (action === 'close' || action === 'tend') {
    if (action === 'close') {
      return U.say(i, '🔒 Close the Check-In Now?', 'The buttons stop working and the overview says it\'s closed. All answers are kept, and you can reopen it with a new deadline.', 'warn',
        [U.buttons([[`ci:closeyes:${x.id}`, 'Close Now', '🔒', B.Danger], [`ci:run:${x.id}`, 'Cancel', null, B.Secondary]])]);
    }
  }
  if (action === 'closeyes' || action === 'tend') {
    await i.deferUpdate?.().catch(() => {});
    await Send.close(client, gid, x);
    const n = S.countRun(x);
    return U.show(i, runScreen(i, x, `🔒 Closed. Final count: ✅ ${n.stay} staying · ❌ ${n.leave} leaving · ❔ ${n.unsure} not sure · ${S.WAITING} ${n.none} no answer.`));
  }
  if (action === 'del') {
    return U.say(i, '🗑️ Delete This Check-In?', `Deletes **${x.name}** and all its answers and notes for good. Export the spreadsheet first if you want to keep them. Messages already posted stay in their channels.`, 'warn',
      [U.buttons([[`ci:delyes:${x.id}`, 'Delete', '🗑️', B.Danger], [`ci:run:${x.id}`, 'Cancel', null, B.Secondary]])]);
  }
  if (action === 'notesdel') {
    return U.say(i, '🧹 Delete the Notes?', `Removes every player's note from **${x.name}** (answers stay, so the overview and counts still work). Notes in spreadsheets already downloaded aren't affected. This can't be undone.`, 'warn',
      [U.buttons([[`ci:notesdelyes:${x.id}`, 'Delete Notes', '🧹', B.Danger], [`ci:run:${x.id}`, 'Cancel', null, B.Secondary]])]);
  }
  if (action === 'notesdelyes') {
    if (x.status === 'open') return U.show(i, runScreen(i, x, 'Close it first: players can still write notes while it is open.'));
    let n = 0;
    for (const t of Object.values(x.teams)) for (const p of Object.values(t.players)) if (p.note) { p.note = null; n++; }
    x.notesDeletedAt = Date.now();
    store.flush();
    return U.show(i, runScreen(i, x, `🧹 ${n} note${n === 1 ? '' : 's'} deleted.`));
  }
  if (action === 'delyes') {
    if (x.status === 'open') return U.show(i, runScreen(i, x, 'Close it before deleting it.'));
    delete S.rec(gid).runs[x.id];
    store.save();
    return U.show(i, homeScreen(i, `🗑️ ${x.name} deleted.`));
  }

  // Test tools (test check-ins only)
  if (!x.test && ['tsim', 'tclean', 'tcleanyes'].includes(action)) return U.say(i, '⚠️ Hold up', 'Test tools only work on test check-ins.', 'bad');
  if (action === 'tsim') {
    const n = simulate(x);
    Object.values(x.teams).forEach((t) => Send.refreshTeam(client, gid, x, t));
    Send.refreshOverview(client, gid, x);
    return U.show(i, runScreen(i, x, n ? `🎲 ${n} fake player${n === 1 ? '' : 's'} answered (some with a note). The overview updates in a moment.` : '🎲 All fake players have answered already.'));
  }
  if (action === 'tclean') {
    return U.say(i, '🧹 Clean Up the Test?', 'Removes the test check-in and every message it posted. Nothing else is touched.', 'warn',
      [U.buttons([[`ci:tcleanyes:${x.id}`, 'Clean Up', '🧹', B.Danger], [`ci:run:${x.id}`, 'Cancel', null, B.Secondary]])]);
  }
  if (action === 'tcleanyes') {
    await i.deferUpdate?.().catch(() => {});
    const n = await Send.cleanUpMessages(client, x);
    delete S.rec(gid).runs[x.id];
    store.save();
    return U.show(i, homeScreen(i, `🧹 Test removed (${n} message${n === 1 ? '' : 's'} deleted).`));
  }
  return null;
}

async function onModal(i, parts) { // ci:m:<form>:<id>
  const [, , form, id] = parts;
  const gid = i.guildId;
  if (!Board().isBoard(i)) return U.sayNew(i, '⚠️ Hold up', DENY, 'bad');
  if (form === 'wedit') {
    const d = draftOf(i, id);
    if (!d) return U.sayNew(i, '⌛ Expired', 'This menu expired. Start again from the panel.', 'quiet');
    const when = S.parseDeadline(U.text(i, 'when'));
    d.name = U.text(i, 'name').slice(0, 40) || d.name;
    d.intro = U.text(i, 'intro').slice(0, 300);
    if (when) d.deadline = when;
    return U.show(i, checkScreen(i, d, when ? null : '⚠️ I couldn\'t read that deadline, so it stayed the same. Write a number of days (1-60) or a date like 17.12.'));
  }
  if (form === 'dl') {
    const x = S.run(gid, id);
    if (!x) return U.sayNew(i, '⚠️ Not Found', 'That check-in doesn\'t exist anymore.', 'quiet');
    const when = S.parseDeadline(U.text(i, 'when'));
    if (!when) return U.show(i, runScreen(i, x, '⚠️ I couldn\'t read that. Write a number of days (1-60) or a date like 17.12.'));
    if (x.status !== 'open' && !x.test && S.current(gid)) return U.show(i, runScreen(i, x, `⚠️ ${S.current(gid).name} is running. Close it before reopening this one.`));
    x.deadline = when;
    x.reminders = {};
    for (const t of Object.values(x.teams)) { t.reminded = {}; for (const p of Object.values(t.players)) delete p.reminded; } // a new deadline gets its own reminders
    for (const [k, before] of Send.AUTO) if (Date.now() >= when - before) x.reminders[k] = 'skipped'; // never fire a reminder the moment the deadline moves
    await i.deferUpdate?.().catch(() => {});
    if (x.status !== 'open') await Send.reopen(i.client, gid, x);
    else { for (const t of Object.values(x.teams)) await Send.refreshTeamNow(i.client, x, t); await Send.refreshOverviewNow(i.client, gid, x); }
    store.save();
    return U.show(i, runScreen(i, x, `⏰ Now closes ${U.ts(when, 'f')} (${U.ts(when, 'R')}).`));
  }
  return null;
}

module.exports = { statusLine, homeScreen, runScreen, overviewScreen, onButton, onModal, _drafts: drafts, simulate };
