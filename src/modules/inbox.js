// ─── 📥 Board Inbox (2.0) ─────────────────────────────────────
// Everything that is waiting on someone, from every part of the bot, in one list sorted by urgency:
//   🔴 Do now (broken things, deadlines within a day, people stuck)   🟡 This week   ⚪ For your information
// Each item says who is responsible where that is known, the deadline, and has a shortcut button straight to the
// screen that fixes it. Reading the inbox never changes anything. Used by the Board Panel (bd:inbox).
//
// Items: { level: 'now'|'week'|'info', area, text, due?, owner?, go?: [customId, label, emoji], url?: [label, emoji, url] }

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../store');
const ui = require('../util/ui');

const safe = (fn) => { try { return fn(); } catch { return null; } };
const HOUR = 3_600_000; const DAY = 24 * HOUR;
const plural = (n, one, many = `${one}s`) => `**${n}** ${n === 1 ? one : many}`;

function gather(client, gid) {
  const g = store.guild(gid);
  const now = Date.now();
  const items = [];
  const add = (x) => items.push(x);

  // ── System problems first ──
  safe(() => {
    const st = store.status();
    if (st.failingSince) add({ level: 'now', area: 'System', text: `💾 The bot can't save its data (since ${ui.ts(st.failingSince, 'R')}). Check the disk space in SparkedHost.`, go: ['cc:health', 'Bot Health', '🩺'] });
    if (st.backupCheck && !st.backupCheck.ok) add({ level: 'now', area: 'System', text: '💾 The latest backup couldn\'t be read back.', go: ['bk:list', 'Backups', '🗂️'] });
  });
  safe(() => {
    const failing = require('../util/scheduler').sharedState().filter((j) => j.failures >= 3 || j.abandoned);
    if (failing.length) add({ level: 'now', area: 'System', text: `⚙️ ${plural(failing.length, 'background job is', 'background jobs are')} failing: ${failing.slice(0, 3).map((j) => j.name).join(', ')}`, go: ['cc:health', 'Bot Health', '🩺'] });
  });
  safe(() => { // panels marked broken by the automatic refresh (the Directory re-checks live)
    const broken = [];
    if (g.board?.panelBroken) broken.push('Board Panel');
    for (const [k, r] of Object.entries(g.panels ?? {})) if (r?.broken) broken.push(`${k} panel`);
    if (g.recruitment?.panel?.broken) broken.push('recruitment panel');
    for (const [k, c] of Object.entries(g.inhouse?.games ?? {})) if (c?.panelBroken) broken.push(`${k} queue`);
    if (broken.length) add({ level: 'now', area: 'Panels', text: `🧭 ${plural(broken.length, 'panel needs', 'panels need')} repair: ${broken.join(', ')}`, go: ['pd:list', 'Panel Directory', '🧭'] });
  });

  // ── Recruitment (every running round, real rounds only) ──
  safe(() => {
    const S = require('./tryouts/state');
    const M = require('./tryouts/manage');
    const { GAMES } = require('./tryouts/games');
    for (const c of S.campaigns(gid, { live: true, test: false }).filter((x) => !['completed', 'archived'].includes(x.status))) {
      const g2 = GAMES[c.game];
      const todo = M.attention(gid, c).filter((x) => x.level !== 'later');
      const owner = S.settings(gid).gameRoles?.[c.game] ? `<@&${S.settings(gid).gameRoles[c.game]}>` : null;
      for (const x of todo.slice(0, 3)) add({ level: x.level === 'block' ? 'now' : 'week', area: `Recruitment · ${g2.short}`, text: `${g2.emoji} ${x.text}`, owner, go: [`to:dash:${c.id}`, `${g2.short} Recruitment`, '🏆'] });
      if (c.status === 'open' && c.deadline && c.deadline - now < 2 * DAY && c.deadline > now) add({ level: 'info', area: `Recruitment · ${g2.short}`, text: `${g2.emoji} Applications close ${ui.ts(c.deadline, 'R')}`, due: c.deadline });
      if (c.announceAt && c.announceAt - now < 2 * DAY && c.announceAt > now - DAY && !c.announcement?.publishedAt) add({ level: 'week', area: `Recruitment · ${g2.short}`, text: `${g2.emoji} Teams are due to be announced ${ui.ts(c.announceAt, 'R')}`, due: c.announceAt, owner, go: [`to:tann:${c.id}`, 'Announcement', '📣'] });
    }
  });

  // ── Team Check-In ──
  safe(() => {
    const S = require('./checkin/state');
    const x = S.current(gid);
    if (!x) return;
    const n = S.countRun(x);
    if (!n.none) return;
    const soon = x.deadline && x.deadline - now < 2 * DAY;
    add({ level: soon ? 'now' : 'week', area: 'Team Check-In', text: `📋 ${plural(n.none, 'player hasn\'t', 'players haven\'t')} answered the check-in "${ui.fit(x.name, 40)}" · closes ${ui.ts(x.deadline, 'R')}`, due: x.deadline, go: ['ci:home', 'Team Check-In', '📋'] });
  });

  // ── Tickets ──
  safe(() => {
    const open = Object.values(g.tickets?.open ?? {});
    const unclaimed = open.filter((t) => !t.claimedBy);
    const old = open.filter((t) => !t.waiting && now - (t.openedAt ?? now) > 2 * DAY);
    if (unclaimed.length) add({ level: unclaimed.some((t) => now - (t.openedAt ?? now) > DAY) ? 'now' : 'week', area: 'Support', text: `🎫 ${plural(unclaimed.length, 'ticket nobody has claimed', 'tickets nobody has claimed')}${unclaimed.length ? ` (oldest ${ui.ts(Math.min(...unclaimed.map((t) => t.openedAt ?? now)), 'R')})` : ''}`, go: ['bd:tickets:unclaimed', 'Unclaimed Tickets', '🎫'] });
    if (old.length) add({ level: 'week', area: 'Support', text: `🎫 ${plural(old.length, 'ticket has', 'tickets have')} been open more than 2 days`, go: ['bd:tickets:all', 'Ticket Inbox', '🎫'] });
  });

  // ── Feedback ──
  safe(() => {
    const items2 = Object.values(g.feedback?.items ?? {}).filter((x) => x.at >= now - 14 * DAY && !x.replies && !x.resolved);
    if (items2.length) add({ level: 'week', area: 'Feedback', text: `💬 ${plural(items2.length, 'anonymous feedback message', 'anonymous feedback messages')} without a reply or resolution`, url: g.feedback?.channelId ? ['Feedback', '💬', `https://discord.com/channels/${gid}/${g.feedback.channelId}`] : null });
  });

  // ── Inhouse ──
  safe(() => {
    const ih = g.inhouse ?? {};
    const live = Object.values(ih.matches ?? {}).filter((m) => m.status === 'live' && !m.test);
    const stuck = live.filter((m) => now - m.createdAt > 3 * HOUR);
    if (stuck.length) add({ level: 'now', area: 'Inhouse', text: `🎮 ${plural(stuck.length, 'match has', 'matches have')} been open 3 h+: ${stuck.slice(0, 4).map((m) => `#${m.id}`).join(', ')} · set a result or cancel`, owner: ih.staffRoleId ? `<@&${ih.staffRoleId}>` : null, go: ['cc:live', 'Live Matches', '🔴'] });
    const duo = Object.keys(ih.duoPending ?? {}).length;
    if (duo) add({ level: 'week', area: 'Inhouse', text: `👯 ${plural(duo, 'duo request', 'duo requests')} waiting (queue → ⚙️ Manage Queue → 👯 Duo Requests)`, owner: ih.staffRoleId ? `<@&${ih.staffRoleId}>` : null, go: ['bd:open:ihqueue', 'Queues', '🕹️'] });
    const so = Object.keys(ih.shop?.shoutouts ?? {}).length;
    if (so) add({ level: 'week', area: 'Studiepoeng', text: `🎤 ${plural(so, 'shoutout', 'shoutouts')} waiting for approval (in the staff log)`, url: ih.logChannelId ? ['Staff Log', '🎤', `https://discord.com/channels/${gid}/${ih.logChannelId}`] : null });
  });

  // ── aktivHverdag ──
  safe(() => {
    const a = g.aktiv ?? {};
    const pending = Object.entries(a.teams ?? {}).filter(([, t]) => t.game && t.gameStatus === 'pending');
    for (const [roleId, t] of pending.slice(0, 3)) add({ level: 'week', area: 'aktivHverdag', text: `🎮 <@&${roleId}> wants to host **${ui.fit(t.game, 40)}**: approve or deny`, url: t.approvalUrl ? ['Approve Game', '🎮', t.approvalUrl] : null, go: t.approvalUrl ? null : ['bd:open:akgames', 'Game Approvals', '🎮'] });
    const s = { ...require('../config').aktivHverdag, ...(a.settings ?? {}) };
    const { DateTime } = require('luxon');
    for (const sh of Object.values(a.shifts ?? {})) {
      if (sh.finished) continue;
      const start = DateTime.fromISO(`${sh.date}T${sh.time ?? s.time}`, { zone: 'Europe/Oslo' }).toMillis();
      if (!(start > now && start - now < 3 * DAY)) continue;
      const n = sh.joining?.length ?? 0;
      if (n < s.minPerTeam) add({ level: start - now < DAY ? 'now' : 'week', area: 'aktivHverdag', text: `🧹 aktivHverdag ${ui.ts(start, 'R')} · <@&${sh.roleId}> has only ${n}/${s.minPerTeam} joining`, due: start, owner: `<@&${sh.roleId}>`, url: sh.channelId && sh.messageId ? ['Shift', '🧹', `https://discord.com/channels/${gid}/${sh.channelId}/${sh.messageId}`] : null });
    }
  });

  // ── EVOLLEY ──
  safe(() => {
    for (const x of Object.values(g.volleyball ?? {})) {
      if (x.finished || x.cancelled || x.scheduled || !(x.start > now && x.start - now < 3 * DAY)) continue;
      if ((x.in?.length ?? 0) < Math.ceil(x.spots / 2)) add({ level: 'info', area: 'EVOLLEY', text: `🏐 ${ui.fit(x.title, 40)} ${ui.ts(x.start, 'R')} has ${x.in?.length ?? 0}/${x.spots} signed up`, due: x.start });
    }
  });

  const rank = { now: 0, week: 1, info: 2 };
  return items.map((x, k) => ({ ...x, k })).sort((a, b) => rank[a.level] - rank[b.level] || (a.due ?? Infinity) - (b.due ?? Infinity) || a.k - b.k);
}

function inboxMessage(client, gid) {
  const items = gather(client, gid);
  const lines = [];
  const groups = [['now', '🔴 **Do now**'], ['week', '🟡 **This week**'], ['info', '⚪ **For your information**']];
  let shown = 0;
  for (const [lvl, head] of groups) {
    const list = items.filter((x) => x.level === lvl);
    if (!list.length) continue;
    lines.push(head);
    for (const x of list) {
      if (shown >= 22) break;
      lines.push(`• ${x.text}${x.owner ? ` · ${x.owner}` : ''}`);
      shown++;
    }
    lines.push('');
  }
  if (items.length > shown) lines.push(`-# …and ${items.length - shown} more. Fix the top ones first.`);
  const gos = [];
  // Discord rejects a message where two buttons share an id ("Invalid Form Body"), so shortcuts never repeat the
  // navigation buttons at the bottom (Refresh, Ticket Inbox, Panel Directory, Setup Checklist)
  const NAV = ['bd:inbox', 'bd:tickets:all', 'pd:list', 'pd:setup'];
  const seen = new Set(NAV);
  for (const x of items) if (x.go && !seen.has(x.go[0]) && gos.length < 10) { seen.add(x.go[0]); gos.push(x.go); }
  const urls = [];
  for (const x of items) if (x.url && urls.length < 5 && !urls.some((u) => u[2] === x.url[2])) urls.push(x.url);
  const rows = [];
  for (let k = 0; k < gos.length; k += 5) rows.push(ui.buttons(gos.slice(k, k + 5).map(([id, label, emoji]) => [id, label, emoji, ButtonStyle.Primary])));
  if (urls.length) rows.push(new ActionRowBuilder().addComponents(urls.map(([label, emoji, url]) => new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(ui.fit(label, 80)).setEmoji(emoji))));
  rows.push(ui.buttons([[NAV[0], 'Refresh', '🔄', ButtonStyle.Secondary], [NAV[1], 'Ticket Inbox', '🎫', ButtonStyle.Secondary], [NAV[2], 'Panel Directory', '🧭', ButtonStyle.Secondary], [NAV[3], 'Setup Checklist', '✅', ButtonStyle.Secondary]]));
  const now = items.filter((x) => x.level === 'now').length;
  const embed = ui.card({ title: `📥 Board Inbox${items.length ? ` (${items.length})` : ''}`, kind: now ? 'bad' : items.length ? 'warn' : 'good',
    lines: items.length ? lines : ['✅ **Nothing is waiting on the board right now.** Nice!'], note: 'Live: updates every time you open or refresh it. Opening it never changes anything.' });
  return { embeds: [embed], components: rows.slice(0, 5), allowedMentions: { parse: [] } };
}

module.exports = { gather, inboxMessage };
