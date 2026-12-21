// ─── 🎛️ Staff Control Centre ─────────────────────────────────
// One place for inhouse staff and the board to see what's going on and fix things, opened from the Inhouse Staff Panel
// (🎛️ Control Centre; the Live Matches, Results & Players and Settings screens link straight to its parts). Everything is private (only the person who opened it sees it).
//
//   Overview      health at a glance: data file, backups, outside services, background jobs, recent errors, live matches
//   Live matches  teams, ratings, why these teams were made, set the winner, cancel
//   Fix a result  recent finished matches → "the other team actually won" or "this match doesn't count" (with a reason)
//   Player lookup registrations, stats, Studiepoeng balance and history, bans, what staff changed for them
//   Audit history every staff action: who, when, why, before → after
//
// Anything that changes results or Studiepoeng asks for a reason and a second click, and is written to the audit history.

const {
  ActionRowBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const store = require('../store');
const http = require('../util/http');
const safe = require('../util/safe');
const { fail } = require('../util/embeds');
const ui = require('../util/ui');

const { ButtonStyle } = ui;
const IH = () => require('./inhouse');
const I = () => require('./inhouse')._;
const Core = () => require('./inhouse/core');
const Results = () => require('./inhouse/results');
const Correct = () => require('./inhouse/correct');
const { GAMES, accountName, rankText } = require('./inhouse/games');

const startedAt = Date.now();

function allowed(i) {
  try { if (require('./board').isBoard(i)) return true; } catch { /* board not loaded */ }
  try { return Core().isStaff(i.member, i.guildId); } catch { return false; }
}

const gameTag = (g) => `${GAMES[g]?.logo ?? ''} ${GAMES[g]?.short ?? g}`.trim();
const nameOf = (gid, uid, game) => {
  if (Core().isDummy(uid)) return `Dummy ${Number(uid.slice(-2))}`;
  const prof = Core().profileOf(gid, uid, game);
  return prof ? accountName(game, prof) : `<@${uid}>`;
};
const back = (to = 'cc:home', label = 'Back') => [to, label, '↩️', ButtonStyle.Secondary];

// ── Overview ─────────────────────────────────────────────────
function healthSummary() {
  const s = store.status();
  const services = Object.entries(http.health());
  const down = services.filter(([, h]) => !h.up || h.blockedForMs > 0);
  const errs = safe.recentErrors().filter((e) => Date.now() - e.t < 24 * 3600_000);
  const ticks = safe.tickState();
  const slow = ticks.filter((t) => t.since && Date.now() - t.since > 5 * 60_000);
  const failing = ticks.filter((t) => t.failed);
  const saveState = s.lastSaveError ? 'bad' : 'ok';
  return {
    lines: [
      `${ui.dot(saveState)} **Data:** ${s.lastSaveError ? `last save failed (${ui.fit(s.lastSaveError.message, 80)})` : `saved ${s.lastSaveAt ? ui.ts(s.lastSaveAt, 'R') : 'not yet since start'}`} · ${Math.max(1, Math.round(s.size / 1024))} KB`,
      `${ui.dot(s.backups.count ? 'ok' : 'warn')} **Backups:** ${s.backups.count}${s.backups.newest ? ` · newest ${ui.ts(s.backups.newest.at, 'R')}` : ''}${s.pendingRestore ? ' · ⏳ a restore is waiting for a restart' : ''}`,
      `${ui.dot(down.length ? 'warn' : 'ok')} **Outside services:** ${services.length ? (down.length ? `${down.map(([n]) => n).join(', ')} having trouble` : `${services.length} working`) : 'none used yet since start'}`,
      `${ui.dot(slow.length || failing.length ? 'warn' : 'ok')} **Background jobs:** ${slow.length ? `${slow.map((t) => t.name).join(', ')} stuck` : failing.length ? `${failing.map((t) => t.name).join(', ')} failed last run` : `${ticks.length} running fine`}`,
      `${ui.dot(errs.length > 20 ? 'bad' : errs.length ? 'warn' : 'ok')} **Errors (24 h):** ${errs.length}${errs[0] ? ` · last ${ui.ts(errs[0].t, 'R')}` : ''}`,
      `⏱️ Up since ${ui.ts(startedAt, 'R')} · ${Math.round(process.memoryUsage().rss / 1048576)} MB memory`,
    ],
  };
}

function homeMessage(i) {
  const gid = i.guildId;
  const d = Core().ih(gid);
  const live = Object.values(d.matches).filter((m) => m.status === 'live');
  const queued = Object.entries(d.queues ?? {}).filter(([, q]) => q?.length).map(([g, q]) => `${gameTag(g)} ${q.length}`);
  const ready = Object.keys(d.ready ?? {}).length;
  const h = healthSummary();
  const e = ui.card({
    title: '🎛️ Staff Control Centre',
    lines: [
      `**Right now:** ${live.length} live match${live.length === 1 ? '' : 'es'} · ${queued.length ? `queues ${queued.join(' · ')}` : 'queues empty'}${ready ? ` · ${ready} ready check${ready === 1 ? '' : 's'}` : ''}`,
      '',
      '**Health**',
      ...h.lines,
    ],
    note: 'Only you can see this. Anything that changes results or Studiepoeng asks for a reason and is saved in the audit history.',
  });
  return {
    embeds: [e], allowedMentions: { parse: [] },
    components: [
      ui.buttons([['cc:live', 'Live Matches', '⚔️', ButtonStyle.Primary], ['cc:recent', 'Fix a Result', '🛠️', ButtonStyle.Primary], ['cc:player', 'Player Lookup', '🔎'], ['cc:audit:0', 'Audit History', '📜'], ['cc:health', 'Health Details', '🩺']]),
      ui.buttons([['cc:season', 'Season', '🏁'], ['cc:home', 'Refresh', '🔄'], ['bk:list', 'Backups & Restore', '🗂️']]),
    ],
  };
}

/** 2.1: loose ends other parts of the bot left for a person, each with what to do. */
function looseEnds(gid) {
  const out = [];
  if (!gid) return out;
  const g = store.guild(gid);
  const dups = require('../util/brand').duplicates();
  if (dups.length) out.push(`🧩 ${dups.length} screen(s) had two buttons with the same id since the start (the copy was left out; a bug to report): ${dups.slice(0, 3).map((x) => `\`${x.id.split(':').slice(0, 2).join(':')}\` ×${x.count}`).join(', ')}`);
  const stale = g.staleMessages ?? [];
  if (stale.length) out.push(`🧹 ${stale.length} old panel cop${stale.length === 1 ? 'y' : 'ies'} couldn't be removed: Board Panel → Panel Directory → Remove Old Copies.`);
  const journal = Object.keys(g.panelJournal ?? {}).length;
  if (journal) out.push(`📌 ${journal} panel post(s) were interrupted by a restart: checked and cleaned up automatically within a minute.`);
  const closing = Object.values(g.tickets?.closing ?? {});
  if (closing.length) out.push(`🎫 ${closing.length} closed ticket channel(s) not deleted yet (transcripts are saved)${closing.some((x) => x.problem) ? `: ${[...new Set(closing.map((x) => x.problem).filter(Boolean))].join(', ')}` : ''}. Press **Retry Ticket Deletion**.`);
  const posts = (g.board?.scheduledPosts ?? []).filter((x) => ['failed', 'unknown'].includes(x.status));
  if (posts.length) out.push(`📢 ${posts.length} scheduled announcement(s) failed or are unclear: Board Panel → Post an Announcement → Scheduled.`);
  let dm = 0;
  for (const c of Object.values(g.recruitment?.campaigns ?? {})) for (const s2 of Object.values(c.sessions ?? {})) for (const v of Object.values(s2.invites ?? {})) if (['unknown'].includes(v.dm) && ['pending', 'confirmed'].includes(v.status)) dm++;
  if (dm) out.push(`📨 ${dm} tryout invitation DM(s) were interrupted by a restart (unclear if delivered). They see it in My Application; Invitation Status shows who.`);
  const ms = g.membership?.lastResult;
  if (ms && ms.complete === false) out.push(`✅ The last membership check was incomplete (${ms.checked}/${ms.total ?? '?'} checked): /membership status for details.`);
  return out;
}
function healthMessage(gid = null) {
  const services = Object.entries(http.health());
  const ticks = safe.tickState().sort((a, b) => a.name.localeCompare(b.name));
  const errs = safe.recentErrors(10);
  const s = store.status();
  const jobs = require('../util/scheduler').sharedState().sort((a, b) => a.name.localeCompare(b.name));
  const backups = store.verifyBackups();
  return {
    embeds: [ui.card({
      title: '🩺 Health Details',
      lines: [
        `**Data file:** layout v${s.schemaVersion} · loaded from ${s.loadedFrom ?? 'data/db.json'}${s.problems?.length ? ` · ${s.problems.length} small problem(s) fixed at start-up` : ''}${s.lastSaveMs != null ? ` · last save took ${s.lastSaveMs} ms` : ''}`,
        s.restored ? `♻️ Restored **${s.restored.id}** at start-up.` : null,
        s.problems?.length ? `🩺 Data check at start-up: ${s.problems.slice(0, 3).map((x) => ui.fit(x, 90)).join(' · ')}${s.problems.length > 3 ? ` (+${s.problems.length - 3})` : ''}` : null,
        s.failingSince ? `🔴 **Saving has been failing since ${ui.ts(s.failingSince, 'R')}:** ${ui.fit(s.lastSaveError?.message ?? '', 80)}` : null,
        `💾 Newest backups: ${Object.entries(backups).map(([k, b]) => `${ui.dot(b.ok ? 'ok' : 'bad')} ${k} ${ui.ts(b.at, 'R')}`).join(' · ') || 'none yet'}`,
      ],
      fields: [
        { name: '🌐 Outside services', value: services.map(([n, h]) => `${ui.dot(!h.up ? 'bad' : h.blockedForMs ? 'warn' : 'ok')} **${n}** · ${h.ok} ok / ${h.failed} failed${h.rateLimited ? ` / ${h.rateLimited} rate-limited` : ''}${h.lastError ? ` · last problem: ${ui.fit(h.lastError, 60)} ${ui.ts(h.lastErrorAt, 'R')}` : ''}`).join('\n') || 'None used since the start.' },
        { name: '⚙️ Background jobs (every 30 s)', value: ui.fit(jobs.map((j) => {
          const t = ticks.find((x) => x.name === j.name) ?? {};
          const state = j.stuck ? 'bad' : j.failures >= 3 ? 'bad' : j.failures ? 'warn' : 'ok';
          return `${ui.dot(state)} ${j.name}${t.ms != null ? ` · ${t.ms} ms` : ''}${j.lastOk ? ` · ok ${ui.ts(j.lastOk, 'R')}` : ''}${j.stuck ? ` · ⏳ stuck since ${ui.ts(j.since, 'R')}` : ''}${j.failures ? ` · ${j.failures} failed in a row${j.nextTry ? `, retry ${ui.ts(j.nextTry, 'R')}` : ''}: ${ui.fit(j.lastError?.message ?? '', 50)}` : ''}${j.abandoned ? ` · ${j.abandoned} stuck run(s) restarted` : ''}`;
        }).join('\n') || ticks.map((t) => `${ui.dot(t.failed ? 'warn' : 'ok')} ${t.name}`).join('\n') || 'Not started yet.', 1024) },
        { name: '🧯 Latest errors', value: errs.map((x) => `${ui.ts(x.t, 'R')} **${ui.fit(x.label, 40)}** — ${ui.fit(x.msg, 120)}`).join('\n') || 'None since the start. 🎉' },
        { name: '🛠️ Needs a hand', value: ui.fit(looseEnds(gid).join('\n') || 'Nothing. 🎉', 1024) },
      ],
      note: 'Full details are in SparkedHost → Console.',
    })],
    components: [ui.buttons([back(), ['cc:health', 'Refresh', '🔄'], ['cc:savenow', 'Save Now', '💾', ButtonStyle.Secondary], ['cc:tickdel', 'Retry Ticket Deletion', '🎫', ButtonStyle.Secondary, !Object.keys((gid && store.guild(gid).tickets?.closing) || {}).length]])],
    allowedMentions: { parse: [] },
  };
}

// ── Matches ──────────────────────────────────────────────────
/** Why these teams: the numbers the matchmaker used (shown to staff only). */
function explainMatch(gid, m) {
  const mm = m.mm;
  const lines = [];
  const t = m.totals ?? [0, 0];
  const gap = Math.abs(t[0] - t[1]);
  const avg = (t[0] + t[1]) / Math.max(1, m.teams.flat().length);
  lines.push(`Rating: 🔵 **${ui.num(t[0])}** vs 🔴 **${ui.num(t[1])}** · gap **${ui.num(gap)}**${avg ? ` (${((gap / Math.max(1, avg * m.teams[0].length)) * 100).toFixed(1)}%)` : ''}`);
  if (!mm) return [...lines, '-# Made before matchmaking details were saved (before 1.3.0).'];
  if (mm.how === 'runback') lines.push('🔁 Runback: the same teams as the match before, sides swapped.');
  else {
    lines.push(`Looked at **${ui.num(mm.considered)}** possible team splits; **${mm.fair}** were within 25 points of the fairest, and one of those was picked at random (so the same 10 players don't always get the same teams).`);
    const extra = [];
    if (mm.variety) extra.push('players who often play together were spread out where it cost nothing');
    if (mm.duos) extra.push(mm.duoBroken ? `👯 ${mm.duos} duo rule(s) **couldn't** all be kept (same role)` : `👯 ${mm.duos} duo rule(s) kept`);
    if (extra.length) lines.push(extra.join(' · '));
  }
  if (mm.filled?.length) lines.push(`Filled: ${mm.filled.map((f) => `${nameOf(gid, f.u, m.game)} → ${Core().roleLabel(m.game, f.role)}`).join(', ')}`);
  if (mm.changes) lines.push(`⚠️ Teams were changed ${mm.changes}× after matchmaking (sub / swap / rebalance). Gap at start: ${ui.num(mm.gap)}.`);
  return lines;
}

function teamField(gid, m, t) {
  const def = GAMES[m.game];
  const lines = m.teams[t].map((p) => {
    const r = def.roles?.find((x) => x.id === p.role);
    const cap = m.captains?.[t] === p.userId ? ' 👑' : '';
    return `${r?.emoji ?? def.logo} ${ui.fit(nameOf(gid, p.userId, m.game), 32)}${cap} · ${ui.num(p.rating)}${p.filled ? ' · fill' : ''}`;
  });
  const won = m.status === 'done' && m.winner === t + 1 ? ' 🏆' : '';
  return { name: `${t ? '🔴 Red' : '🔵 Blue'}${won}`, value: lines.join('\n') || '—', inline: true };
}

function matchList(gid, kind) {
  const d = Core().ih(gid);
  const list = Object.values(d.matches)
    .filter((m) => !m.test && (kind === 'live' ? m.status === 'live' : m.status === 'done' || (m.status === 'cancelled' && m.voided)))
    .sort((a, b) => (kind === 'live' ? a.createdAt - b.createdAt : (b.endedAt ?? 0) - (a.endedAt ?? 0)))
    .slice(0, 25);
  const title = kind === 'live' ? '⚔️ Live Matches' : '🛠️ Fix a Result';
  if (!list.length) {
    return { embeds: [ui.card({ title, kind: 'quiet', lines: [kind === 'live' ? 'No live matches right now.' : 'No finished matches in the last 30 days.'] })], components: [ui.buttons([back()])] };
  }
  const opt = (m) => ({
    label: ui.fit(`#${m.id} · ${GAMES[m.game].short}${kind === 'live' ? ` · started ${new Date(m.createdAt).toLocaleTimeString('en-GB', { timeZone: process.env.TIMEZONE || 'Europe/Oslo', hour: '2-digit', minute: '2-digit' })}` : m.voided ? ' · voided' : ` · ${Results().sideName(m.winner)} won`}`, 100),
    description: ui.fit(kind === 'live' ? `${m.map ? `Map ${m.map} · ` : ''}${m.teams.flat().length} players` : new Date(m.endedAt ?? m.createdAt).toLocaleString('en-GB', { timeZone: process.env.TIMEZONE || 'Europe/Oslo', dateStyle: 'medium', timeStyle: 'short' }), 100),
    value: String(m.id),
  });
  return {
    embeds: [ui.card({ title, lines: [kind === 'live' ? `${list.length} live. Pick one to see the teams and why they were made, or to set the result.` : 'Pick a finished match. You can say the other team actually won, or that the match doesn\'t count. Stats, rating and Studiepoeng are fixed exactly.'], note: kind === 'live' ? null : 'Matches from before a season end or leaderboard reset can\'t be changed.' })],
    components: [
      new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('cc:pick').setPlaceholder('Pick a match…').addOptions(list.map(opt))),
      ui.buttons([back(), [kind === 'live' ? 'cc:live' : 'cc:recent', 'Refresh', '🔄']]),
    ],
    allowedMentions: { parse: [] },
  };
}

function matchMessage(gid, m) {
  const R = Results();
  const live = m.status === 'live';
  const votes = Object.values(m.vote?.votes ?? {});
  const lines = [
    `${gameTag(m.game)} · ${live ? `live, started ${ui.ts(m.createdAt, 'R')}` : m.voided ? `**voided** ${ui.ts(m.voided.at, 'R')} by <@${m.voided.by}>` : `**${R.sideName(m.winner)} won** · ended ${ui.ts(m.endedAt, 'R')}${m.reportedBy ? ` · set by <@${m.reportedBy}>` : ' · player vote'}`}`,
    m.map ? `🗺️ ${m.map}` : null,
    m.channels?.lobby && live ? `📋 <#${m.channels.lobby}>` : null,
    live && votes.length ? `🗳️ Votes: Blue ${votes.filter((v) => v === 1).length} · Red ${votes.filter((v) => v === 2).length} (need ${R.votesNeeded(m)})` : null,
    ...(m.corrections ?? []).map((c) => `🛠️ ${ui.ts(c.at, 'R')} <@${c.by}> changed ${R.sideName(c.from)} → **${R.sideName(c.to)}**${c.reason ? ` — ${ui.fit(c.reason, 120)}` : ''}`),
    m.voided?.reason ? `-# Reason: ${ui.fit(m.voided.reason, 200)}` : null,
    !live && !m.voided && m.learnDelta ? `Hidden rating: Blue ${ui.signed(m.learnDelta[0])} · Red ${ui.signed(m.learnDelta[1])}` : null,
  ];
  const fields = [teamField(gid, m, 0), teamField(gid, m, 1), { name: '🧮 Why these teams', value: explainMatch(gid, m).join('\n') }];
  const rows = [];
  if (live) {
    rows.push(ui.buttons([[`cc:setw:${m.id}:1`, 'Blue Won', '🔵', ButtonStyle.Primary], [`cc:setw:${m.id}:2`, 'Red Won', '🔴', ButtonStyle.Danger], [`cc:cancel:${m.id}`, 'Cancel Match', '❌'], back('cc:live')]));
  } else if (!m.voided) {
    const blocked = Correct().blockedReason(gid, m);
    const other = 3 - m.winner;
    rows.push(ui.buttons([[`cc:fix:${m.id}`, `${R.sideName(other)} Actually Won`, other === 1 ? '🔵' : '🔴', ButtonStyle.Primary, !!blocked], [`cc:void:${m.id}`, 'Doesn\'t Count', '🚫', ButtonStyle.Danger, !!blocked], back('cc:recent')]));
    if (blocked) lines.push(`-# ${blocked}`);
  } else rows.push(ui.buttons([back('cc:recent')]));
  return {
    embeds: [ui.card({ title: `${live ? '⚔️' : '🏁'} Match #${m.id}`, kind: live ? 'info' : m.voided ? 'quiet' : m.winner === 1 ? 'blue' : 'red', lines, fields })],
    components: rows, allowedMentions: { parse: [] },
  };
}

// Reasons typed in the pop-up wait here until the second click (5 minutes).
const pending = new Map();
const token = () => Math.random().toString(36).slice(2, 10);

function reasonModal(kind, m) {
  const R = Results();
  const title = kind === 'fix' ? `Match #${m.id}: ${R.sideName(3 - m.winner)} actually won` : `Match #${m.id}: doesn't count`;
  return new ModalBuilder().setCustomId(`cc:${kind}m:${m.id}`).setTitle(ui.fit(title, 45)).addLabelComponents(
    new LabelBuilder().setLabel('Why? (saved in the audit history)').setDescription('E.g. "players voted wrong by mistake, checked the screenshot"')
      .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(4).setMaxLength(300)),
  );
}

function confirmFix(gid, m, kind, reason, tok) {
  const R = Results();
  const who = m.teams.flat().filter((p) => !Core().isDummy(p.userId)).length;
  const bets = Object.keys(m.bets ?? {}).length;
  const text = kind === 'fix'
    ? [`**${R.sideName(3 - m.winner)}** becomes the winner of match #${m.id} instead of ${R.sideName(m.winner)}.`, '',
      `• Wins/losses, streaks and hidden rating of the ${who} players are corrected`,
      bets ? `• ${bets} bet(s) are paid out again for the right team (wrong payouts are taken back)` : '• No bets on this match',
      m.bountyClaims?.length || m.bounties?.length ? '• Bounties are re-checked and paid to the right team' : null,
      '• Leaderboard and the match-history post are updated']
    : [`Match #${m.id} will **not count**.`, '',
      `• The win/loss, streak and hidden rating change are taken back for the ${who} players`,
      `• The +${I().settings.matchSP ?? 20} for playing${m.mvp?.winners?.length ? ' and the MVP bonus' : ''} are taken back`,
      bets ? `• ${bets} bet(s) are refunded` : null,
      '• The match-history post says it doesn\'t count'];
  return {
    embeds: [ui.card({ title: kind === 'fix' ? '🛠️ Correct This Result?' : '🚫 Void This Match?', kind: 'warn', lines: [...text, '', `**Reason:** ${ui.fit(reason, 300)}`], note: 'Press Confirm within 5 minutes.' })],
    components: [ui.buttons([[`cc:go:${tok}`, 'Confirm', '✅', ButtonStyle.Danger], [`cc:m:${m.id}`, 'Back', '↩️']])],
    allowedMentions: { parse: [] },
  };
}

// ── Players ──────────────────────────────────────────────────
function playerMessage(gid, uid) {
  const d = Core().ih(gid);
  const p = d.players[uid];
  const lines = [`<@${uid}>`];
  if (!p) lines.push('Not registered for any inhouse.');
  else {
    if (p.banned) lines.push(`⛔ **Banned from inhouses**${p.banReason ? ` — ${ui.fit(p.banReason, 150)}` : ''}`);
    if (p.cooldownUntil && p.cooldownUntil > Date.now()) lines.push(`⏳ No-show cooldown until ${ui.ts(p.cooldownUntil)}`);
    if (typeof p.sp === 'number') lines.push(`⭐ **${ui.num(p.sp)}** Studiepoeng`);
  }
  const fields = [];
  for (const g of Object.keys(GAMES)) {
    const prof = p?.[g];
    const s = d.stats[g]?.[uid];
    if (!prof && !s) continue;
    fields.push({
      name: `${gameTag(g)}`, inline: true,
      value: [
        prof ? ui.fit(accountName(g, prof), 40) : 'not registered',
        prof ? `${rankText(g, prof)}` : null,
        prof && (prof.adjust || prof.learned) ? `Adjust ${ui.signed(prof.adjust ?? 0)} · learned ${ui.signed(prof.learned ?? 0)}` : null,
        s ? `${s.w}W ${s.l}L · streak ${ui.signed(s.streak ?? 0)}${s.mvps ? ` · 🏅${s.mvps}` : ''}` : null,
      ].filter(Boolean).join('\n'),
    });
  }
  const led = I().ledgerOf(gid, uid, 10);
  if (led.length) fields.push({ name: '📒 Latest Studiepoeng changes', value: led.map((x) => `${ui.ts(x.t, 'd')} **${ui.signed(x.n)}** → ${ui.num(x.bal)} · ${ui.fit(x.why, 60)}`).join('\n') });
  const aud = (d.audit ?? []).filter((a) => a.target === uid).slice(-5).reverse();
  if (aud.length) fields.push({ name: '📜 Staff actions', value: aud.map(auditLine).join('\n') });
  return {
    embeds: [ui.card({ title: '🔎 Player Lookup', lines, fields })],
    components: [
      new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('cc:playerpick').setPlaceholder('Look up someone else…')),
      ui.buttons([back()]),
    ],
    allowedMentions: { parse: [] },
  };
}

// ── Audit history ────────────────────────────────────────────
function auditLine(a) {
  const ba = a.before !== undefined || a.after !== undefined
    ? ` · ${a.before !== undefined ? `${ui.fit(fmt(a.before), 40)} → ` : ''}${ui.fit(fmt(a.after ?? '—'), 40)}` : '';
  return `${ui.ts(a.t, 'R')} ${a.by ? `<@${a.by}>` : 'the bot'} **${a.action}**${a.match ? ` #${a.match}` : ''}${a.game ? ` ${gameTag(a.game)}` : ''}${a.target ? ` <@${a.target}>` : ''}${ba}${a.reason ? `\n-# ${ui.fit(a.reason, 120)}` : ''}`;
}
const fmt = (v) => (typeof v === 'string' && /^\d{17,20}$/.test(v) ? `<@${v}>` : String(v));
const PER_PAGE = 12;
function auditMessage(gid, page = 0) {
  const all = (Core().ih(gid).audit ?? []).slice().reverse();
  const pages = Math.max(1, Math.ceil(all.length / PER_PAGE));
  const pg = Math.max(0, Math.min(page, pages - 1));
  const list = all.slice(pg * PER_PAGE, pg * PER_PAGE + PER_PAGE);
  return {
    embeds: [ui.card({
      title: '📜 Audit History',
      lines: list.length ? list.map(auditLine) : ['Nothing yet. Staff actions (results, cancels, bans, rating and Studiepoeng changes, resets, season ends, restores) appear here.'],
      footer: `Page ${pg + 1} of ${pages} · ${all.length} entries (the newest ${Core().AUDIT_MAX} are kept)`,
    })],
    components: [ui.buttons([back(), [`cc:audit:${pg - 1}`, 'Newer', '◀️', ButtonStyle.Secondary, pg === 0], [`cc:audit:${pg + 1}`, 'Older', '▶️', ButtonStyle.Secondary, pg >= pages - 1]])],
    allowedMentions: { parse: [] },
  };
}


// ── Season ───────────────────────────────────────────────────
const isBoardish = (i) => { try { return require('./board').isBoard(i); } catch { return false; } };

function seasonMessage(i) {
  const gid = i.guildId;
  const d = Core().ih(gid);
  const S = require('./inhouse/season');
  const st = S.status(gid);
  const f = S.seasonFacts(gid);
  const saved = Object.entries(d.seasonStats ?? {}).map(([n, x]) => x.name ?? `Season ${n}`);
  const champs = Object.keys(GAMES).map((g) => {
    const top = I().leaderboardEntries(gid, g).filter((e) => e.ranked && /^\d{15,21}$/.test(e.userId)).slice(0, 3);
    return top.length ? `${gameTag(g)} ${top.map((e) => `<@${e.userId}>`).join(', ')}` : null;
  }).filter(Boolean);
  const wallets = Object.values(d.players).filter((p) => typeof p.sp === 'number').length;
  const recovered = Object.values(d.matchArchive ?? {}).filter((m) => m.recovered).length;
  const lines = [
    d.offseason
      ? `🌙 **Offseason** since ${ui.ts(d.offseason.since, 'R')}. Queues work as normal, but games don't count: no leaderboard, no rating changes, no bounties.`
      : `🟢 **${st.name}** is running${st.startedAt ? `, started ${ui.ts(st.startedAt, 'D')}` : ''}.`,
    `So far: **${f.ms.length}** ranked matches · **${f.players.size}** players · about **${f.hours}** hours`,
    saved.length ? `📚 Saved seasons: ${saved.join(', ')} (see them with \`/leaderboard season:\`)` : '📚 No earlier seasons saved yet.',
    st.canUndo ? `↩️ ${st.lastEnd.name} ended ${ui.ts(st.lastEnd.at, 'R')} and can be undone until ${ui.ts(st.lastEnd.undoUntil, 't')}.` : null,
    recovered ? `♻️ ${recovered} old match${recovered === 1 ? '' : 'es'} recovered from Discord backups.` : null,
  ];
  const fields = [{
    name: '🏁 If the season ended now',
    value: [
      champs.length ? `🏆 Champion roles: ${champs.join(' · ')}` : '🏆 Nobody is ranked yet, so no champion roles.',
      `⭐ ${wallets} wallets: everyone keeps ${I().settings.seasonKeepPercent ?? 20}% + ${I().settings.seasonFreshSP ?? 500}`,
      '📊 Leaderboards start fresh; this season\'s stats are saved for all-time stats and `/leaderboard season:`',
      '-# End Season is in the Inhouse Staff Panel → ⚙️ Settings (can be undone for 24 hours).',
    ].join('\n'),
  }];
  return {
    embeds: [ui.card({ title: '🏁 Season', kind: d.offseason ? 'quiet' : 'info', lines, fields })],
    components: [ui.buttons([
      ['cc:offseason', d.offseason ? `Start ${st.name}` : 'Start Offseason', d.offseason ? '🟢' : '🌙', ButtonStyle.Primary],
      ['cc:recover', 'Recover Old Matches', '♻️', ButtonStyle.Secondary, !isBoardish(i)],
      back(),
    ])],
    allowedMentions: { parse: [] },
  };
}

// ── Routing ──────────────────────────────────────────────────
const show = (i, payload) => (i.isButton?.() || i.isAnySelectMenu?.() ? i.update(payload) : i.reply({ ...payload, flags: MessageFlags.Ephemeral }));

async function onButton(i) {
  if (!allowed(i)) return fail(i, 'The Staff Control Centre is for inhouse staff and the board.');
  const gid = i.guildId;
  const [, action, a, b] = i.customId.split(':');
  const d = Core().ih(gid);
  if (action === 'open') return i.reply({ ...homeMessage(i), flags: MessageFlags.Ephemeral }); // from the board panel: a new private view
  if (action === 'home') return show(i, homeMessage(i));
  if (action === 'health') return show(i, healthMessage(gid));
  if (action === 'savenow') { // 💾 write the data file right now (after fixing a full disk, for example)
    const ok = store.flush();
    const p = healthMessage(gid);
    p.embeds[0].data.description = `${ok ? '💾 **Saved.** The data file on disk is up to date.' : `🔴 **Saving failed:** ${ui.fit(store.status().lastSaveError?.message ?? 'unknown', 120)}. Free up disk space in SparkedHost, then press Save Now again.`}\n\n${p.embeds[0].data.description ?? ''}`;
    return show(i, p);
  }
  if (action === 'tickdel') {
    const T = require('./tickets');
    let done = 0; let left = 0;
    for (const cid of Object.keys(store.guild(gid).tickets?.closing ?? {})) { if (await T.finishDelete(i.client, gid, cid)) done++; else left++; }
    const p = healthMessage(gid);
    p.embeds[0].data.description = `🎫 ${done} closed ticket channel(s) deleted${left ? ` · ⚠️ ${left} still couldn't be deleted (give me Manage Channels, or delete by hand)` : ''}.\n\n${p.embeds[0].data.description ?? ''}`;
    return show(i, p);
  }
  if (action === 'live') return show(i, matchList(gid, 'live'));
  if (action === 'recent') return show(i, matchList(gid, 'recent'));
  if (action === 'audit') return show(i, auditMessage(gid, Number(a) || 0));
  if (action === 'player') return show(i, playerMessage(gid, i.user.id));
  if (action === 'playerpick') return show(i, playerMessage(gid, i.values?.[0] ?? i.user.id));
  if (action === 'season') return show(i, seasonMessage(i));
  if (action === 'offseason') {
    const on = !d.offseason;
    const name = require('./inhouse/season').seasonName(gid);
    return i.update({ embeds: [ui.card({ title: on ? '🌙 Start the Offseason?' : `🟢 Start ${name}?`, kind: 'warn',
      lines: on
        ? ['Queues keep working, but new games **don\'t count**: no leaderboard changes, no hidden rating changes, no bounties. Players still get Studiepoeng for playing, and bets work.', 'Matches that are already live still count.']
        : [`New games count again from now on. **${name}** starts now: the season recap and Wrapped count games from this moment.`] })],
    components: [ui.buttons([[`cc:offseasongo:${on ? 'on' : 'off'}`, 'Confirm', '✅', ButtonStyle.Danger], back('cc:season')])] });
  }
  if (action === 'offseasongo') {
    const on = a === 'on';
    if (on && !d.offseason) d.offseason = { since: Date.now(), by: i.user.id };
    if (!on && d.offseason) { delete d.offseason; d.seasonStartedAt = Date.now(); }
    Core().audit(gid, i.user.id, on ? 'offseason started' : 'season started', { after: on ? 'offseason' : require('./inhouse/season').seasonName(gid) });
    store.save();
    Core().log(i.client, gid, on ? `🌙 <@${i.user.id}> started the **offseason**: games don't count until the next season starts.` : `🟢 <@${i.user.id}> started **${require('./inhouse/season').seasonName(gid)}**: games count again.`);
    for (const g of Object.keys(GAMES)) I().refreshPanel(i.client, gid, g).catch(() => {});
    return show(i, seasonMessage(i));
  }
  if (action === 'recover') {
    if (!isBoardish(i)) return fail(i, 'Only the board (or Manage Server) can recover old matches.');
    return i.update({ embeds: [ui.card({ title: '♻️ Recover Old Matches?', kind: 'warn',
      lines: ['I\'ll read every nightly backup I posted in the backup channel and put back the finished matches that were deleted before version 1.1.0 (teams, roles, map, MVP), so they show up in profiles, Wrapped and recaps again.', '',
        '• Only missing matches are added. Wins, losses, ratings and Studiepoeng are **not** changed (they were never lost).',
        '• A safety copy of the data is made first. Running it again adds nothing twice.',
        '• It can take a minute if there are many backups.'] })],
    components: [ui.buttons([['cc:recovergo', 'Start', '♻️', ButtonStyle.Primary], back('cc:season')])] });
  }
  if (action === 'recovergo') {
    if (!isBoardish(i)) return fail(i, 'Only the board (or Manage Server) can recover old matches.');
    await i.deferUpdate();
    const r = await require('./inhouse/recover').recoverMatches(i.client, gid, i.user.id);
    const card = r.error
      ? ui.card({ title: '♻️ Couldn\'t Recover', kind: 'bad', lines: [r.error] })
      : ui.card({ title: r.added ? `♻️ ${r.added} Match${r.added === 1 ? '' : 'es'} Recovered` : '♻️ Nothing Missing', kind: r.added ? 'good' : 'quiet',
        lines: [`Read **${r.read}** of ${r.files} backup files${r.failed ? ` (${r.failed} couldn't be read)` : ''}.`,
          r.added ? `Added matches #${r.ids[0]}–#${r.ids[r.ids.length - 1]}, going back to ${ui.ts(r.oldest, 'D')}. They now show in profiles, Wrapped and recaps.` : 'Every match in those backups is already in the bot.',
          r.safety ? `-# Safety copy: ${r.safety}` : null] });
    if (!r.error && r.added) Core().log(i.client, gid, `♻️ <@${i.user.id}> recovered **${r.added}** old matches from the Discord backups.`);
    return i.editReply({ embeds: [card], components: [ui.buttons([back('cc:season')])] });
  }
  if (action === 'pick' || action === 'm') {
    const m = d.matches[action === 'pick' ? i.values?.[0] : a];
    if (!m) return fail(i, 'That match is gone (finished matches are kept for 30 days).');
    return show(i, matchMessage(gid, m));
  }
  const m = d.matches[a];
  if (!m && action !== 'go') return fail(i, 'That match is gone.');
  if (action === 'setw') {
    if (m.status !== 'live') return show(i, matchMessage(gid, m));
    const t = Number(b) === 2 ? 2 : 1;
    const tok = token();
    pending.set(tok, { kind: 'setw', id: m.id, t, uid: i.user.id, at: Date.now() });
    return i.update({ embeds: [ui.card({ title: `${t === 1 ? '🔵 Blue' : '🔴 Red'} Won Match #${m.id}?`, kind: 'warn', lines: ['Stats, rating and Studiepoeng are recorded right away and the match channels close.'], note: 'Press Confirm within 5 minutes.' })],
      components: [ui.buttons([[`cc:go:${tok}`, 'Confirm', '✅', ButtonStyle.Danger], [`cc:m:${m.id}`, 'Back', '↩️']])] });
  }
  if (action === 'cancel') {
    if (m.status !== 'live') return show(i, matchMessage(gid, m));
    const tok = token();
    pending.set(tok, { kind: 'cancel', id: m.id, uid: i.user.id, at: Date.now() });
    return i.update({ embeds: [ui.card({ title: `❌ Cancel Match #${m.id}?`, kind: 'warn', lines: ['No stats are recorded, bets are refunded and the channels close.'], note: 'Press Confirm within 5 minutes.' })],
      components: [ui.buttons([[`cc:go:${tok}`, 'Confirm', '✅', ButtonStyle.Danger], [`cc:m:${m.id}`, 'Back', '↩️']])] });
  }
  if (action === 'fix' || action === 'void') {
    const blocked = Correct().blockedReason(gid, m);
    if (blocked) return fail(i, blocked);
    return i.showModal(reasonModal(action, m));
  }
  if (action === 'go') {
    const p = pending.get(a);
    pending.delete(a);
    if (!p || Date.now() - p.at > 5 * 60_000) return i.update({ embeds: [ui.card({ title: '⌛ Expired', kind: 'quiet', lines: ['Nothing was changed. Open the match again to try once more.'] })], components: [ui.buttons([back()])] });
    if (p.uid !== i.user.id) return fail(i, 'Only the person who started this can confirm it.');
    const mm = d.matches[p.id];
    if (!mm) return fail(i, 'That match is gone.');
    if (p.kind === 'setw' || p.kind === 'cancel') {
      if (mm.status !== 'live') return show(i, matchMessage(gid, mm));
      await i.deferUpdate();
      if (p.kind === 'setw') {
        await Results().finalizeMatch(i.client, gid, mm, p.t, i.user.id);
        Core().audit(gid, i.user.id, 'result set', { match: mm.id, game: mm.game, after: `${Results().sideName(p.t)} won` });
      } else {
        await Results().cancelMatch(i.client, gid, mm, i.user.id);
        Core().audit(gid, i.user.id, 'match cancelled', { match: mm.id, game: mm.game });
      }
      store.save();
      return i.editReply(matchMessage(gid, mm));
    }
    const res = p.kind === 'fix' ? Correct().correctResult(gid, mm, 3 - mm.winner, i.user.id, p.reason) : Correct().voidResult(gid, mm, i.user.id, p.reason);
    if (res.error) return fail(i, res.error);
    await i.deferUpdate();
    const R = Results();
    await Correct().announce(i.client, gid, mm, p.kind === 'fix'
      ? `🛠️ <@${i.user.id}> corrected ${Core().gTag(mm.game)} match **#${mm.id}**: **${R.sideName(res.to)}** won (was ${R.sideName(res.from)}) — ${p.reason}`
      : `🚫 <@${i.user.id}> voided ${Core().gTag(mm.game)} match **#${mm.id}** (was ${R.sideName(res.winner)} win) — it no longer counts. ${p.reason}`);
    return i.editReply(matchMessage(gid, mm));
  }
  return fail(i, 'That button is from an older version. Open the Control Centre again.');
}

async function onModal(i) {
  if (!allowed(i)) return fail(i, 'The Staff Control Centre is for inhouse staff and the board.');
  const [, action, id] = i.customId.split(':');
  const m = Core().ih(i.guildId).matches[id];
  if (!m) return fail(i, 'That match is gone.');
  const kind = action === 'fixm' ? 'fix' : 'void';
  const reason = i.fields.getTextInputValue('reason').trim();
  const tok = token();
  pending.set(tok, { kind, id: m.id, uid: i.user.id, reason, at: Date.now() });
  const payload = confirmFix(i.guildId, m, kind, reason, tok);
  return i.isFromMessage?.() ? i.update(payload) : i.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

function tick() { // forget old confirmations
  for (const [k, p] of pending) if (Date.now() - p.at > 10 * 60_000) pending.delete(k);
}

module.exports = {
  name: 'control', prefix: 'cc', commands: [], commandNames: [], onButton, onModal, tick,
  // for tests and the board panel
  homeMessage, healthMessage, seasonMessage, matchList, matchMessage, playerMessage, auditMessage, explainMatch, _pending: pending,
};
