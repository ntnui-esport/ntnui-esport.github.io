// Team Check-In: what the messages look like — the team-chat question, the DM, the live overview and the CSV export.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const { card, fit, ts, bar } = require('../../util/ui');
const S = require('./state');

const answerLine = (a) => `${S.ANSWERS[a].emoji} ${S.ANSWERS[a].label}`;
const list = (items, max = 900) => {
  let out = '';
  let k = 0;
  for (; k < items.length; k++) {
    const next = (out ? ', ' : '') + items[k];
    if (out.length + next.length > max) break;
    out += next;
  }
  return k < items.length ? `${out} +${items.length - k} more` : out;
};

/** The answers of one team, one line per answer ("✅ Staying (3): @a, @b, @c"). */
function teamLines(t, { notes = false, markNotes = false, closed = false, max = 900 } = {}) {
  const groups = { stay: [], leave: [], unsure: [], none: [] };
  for (const [uid, p] of S.activePlayers(t)) {
    // the note's text only on private board screens; the 📝 mark only on the overview (never in the team chat,
    // where teammates would see that someone wrote to the board)
    const name = S.who(uid, p) + (notes && p.note ? ` 📝 *${fit(p.note.replace(/\s+/g, ' '), 120)}*` : markNotes && p.note ? ' 📝' : '');
    groups[p.answer ?? 'none'].push(name);
  }
  const lines = [];
  for (const a of ['stay', 'leave', 'unsure']) if (groups[a].length) lines.push(`${S.ANSWERS[a].emoji} **${S.ANSWERS[a].label}** (${groups[a].length}): ${list(groups[a], max / 4)}`);
  // a missing answer is never read as "leaving": it stays "no response", also after the deadline
  if (groups.none.length) lines.push(`${S.WAITING} **${closed ? 'No response' : 'No answer yet'}** (${groups.none.length}): ${list(groups.none, max / 4)}`);
  return lines.length ? lines : ['-# Nobody on this team yet.'];
}

const closesText = (x) => (x.status === 'open' ? `Answer by **${ts(x.deadline, 'f')}** (${ts(x.deadline, 'R')}).` : `🔒 This check-in closed ${ts(x.closedAt ?? x.deadline, 'R')}.`);

/** The message in a team's chat: the question, live answers and the three buttons. */
function teamMessage(x, t, { ping = false } = {}) {
  const n = S.countTeam(t);
  const g = S.GAMES[t.game] ?? S.GAMES.other;
  const open = x.status === 'open';
  const lines = [
    `${t.roleId && !x.test ? `<@&${t.roleId}>` : `**${t.name}**`}, the board is planning the **${x.name}** teams.`,
    `**Are you staying on ${t.name} next semester?** Press a button below.`,
    '',
    closesText(x),
    open ? 'You can change your answer until then. Leaving is completely fine: it just helps us plan teams and tryouts. 💜' : null,
    x.intro ? `\n${x.intro}` : null,
    '',
    `**Answers (${n.total - n.none}/${n.total})**`,
    ...teamLines(t, { closed: x.status !== 'open' }),
  ];
  const e = card({ title: `${g.emoji} ${x.test ? '🧪 TEST · ' : ''}Next Semester: Are You Staying?`, kind: open ? 'info' : 'quiet', lines,
    note: 'Notes are only seen by the board. Only players on this team can answer here.' });
  const row = new ActionRowBuilder().addComponents(
    ...Object.entries(S.ANSWERS).map(([a, v]) => new ButtonBuilder().setCustomId(`ci:ans:${x.id}:${t.key}:${a}`).setLabel(v.label).setEmoji(v.emoji).setStyle(v.style).setDisabled(!open)),
    new ButtonBuilder().setCustomId(`ci:note:${x.id}:${t.key}`).setLabel('Add a Note').setEmoji('📝').setStyle(ButtonStyle.Secondary).setDisabled(!open),
  );
  return { embeds: [e], components: [row], allowedMentions: ping && t.roleId && !x.test ? { roles: [t.roleId] } : { parse: [] } };
}

/** The DM a player gets (one per team they're on). The chosen answer is highlighted. */
function dmMessage(gid, x, t, uid, { reminder = false, top = null } = {}) {
  const p = t.players[uid] ?? {};
  const open = x.status === 'open';
  const g = S.GAMES[t.game] ?? S.GAMES.other;
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(
    reminder ? `⏰ Friendly reminder: we still need your answer for **${t.name}**.` : 'Hi! The NTNUI E-Sport board is planning next semester\'s teams.',
    `**Are you staying on ${t.name} (${g.short}) for ${x.name}?**`,
    '',
    p.answer ? `Your answer: **${answerLine(p.answer)}**${p.note ? `\nYour note: *${fit(p.note, 300)}*` : ''}` : 'Press a button below. It only takes a second.',
    closesText(x),
  );
  if (open) lines.push('', '-# Leaving is completely fine. It just helps us plan teams and tryouts. You can change your answer until the deadline; notes are only seen by the board.');
  const e = card({ title: `📋 ${x.test ? '🧪 TEST · ' : ''}Are You Staying Next Semester?`, kind: p.answer ? 'good' : 'info', lines });
  const row = new ActionRowBuilder().addComponents(
    ...Object.entries(S.ANSWERS).map(([a, v]) => new ButtonBuilder().setCustomId(`ci:dmans:${gid}:${x.id}:${t.key}:${a}`).setLabel(v.label).setEmoji(v.emoji)
      .setStyle(p.answer === a ? v.style : p.answer ? ButtonStyle.Secondary : v.style).setDisabled(!open)),
    new ButtonBuilder().setCustomId(`ci:dmnote:${gid}:${x.id}:${t.key}`).setLabel(p.note ? 'Edit Note' : 'Add a Note').setEmoji('📝').setStyle(ButtonStyle.Secondary).setDisabled(!open),
  );
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

/** The summary card at the top of the overview. */
function summaryCard(x, { top = null } = {}) {
  const n = S.countRun(x);
  const answered = n.total - n.none;
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(
    `✅ **${n.stay}** staying · ❌ **${n.leave}** leaving · ❔ **${n.unsure}** not sure · ${S.WAITING} **${n.none}** no answer`,
    `${bar(answered, n.total || 1, 12)} **${answered}/${n.total}** answered · ${n.teams} team${n.teams === 1 ? '' : 's'}`,
    x.status === 'open' ? `Closes ${ts(x.deadline, 'f')} (${ts(x.deadline, 'R')})` : `🔒 Closed ${ts(x.closedAt ?? x.deadline, 'f')}`,
  );
  return card({ title: `📋 ${x.test ? '🧪 TEST · ' : ''}Team Check-In · ${x.name}`, kind: x.status === 'open' ? 'info' : 'quiet', lines,
    note: x.status === 'open' ? 'Updates by itself as players answer. 📝 = left a note (Board Panel → Team Check-In → Overview).' : null });
}

/** One card per game, one field per team. notes: show the notes' text (private screens only). */
function gameCards(x, { notes = false, game = null } = {}) {
  const out = [];
  for (const { game: k, teams } of S.byGame(x)) {
    if (game && k !== game) continue;
    const g = S.GAMES[k];
    const nn = S.countRun(x, k);
    const open = nn.leave + nn.unsure;
    const e = card({ title: `${g.emoji} ${g.name}`, lines: [
      `✅ ${nn.stay} · ❌ ${nn.leave} · ❔ ${nn.unsure} · ${S.WAITING} ${nn.none}`,
      open ? `-# Up to **${open}** spot${open === 1 ? '' : 's'} may open up (leaving + not sure).` : null,
    ], fields: teams.slice(0, 25).map((t) => { const c = S.countTeam(t); return { name: `${t.name} · ${c.total - c.none}/${c.total} answered`, value: teamLines(t, { notes, markNotes: !notes, closed: x.status !== 'open', max: notes ? 1000 : 900 }).join('\n') }; }) });
    e.setColor(g.color);
    out.push(e);
  }
  return out;
}

const size = (e) => { const j = e.toJSON(); return (j.title?.length ?? 0) + (j.description?.length ?? 0) + (j.footer?.text?.length ?? 0) + (j.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0); };
/**
 * Split cards into messages. Discord allows 10 embeds and 6 000 characters per message; we stay under 3 800
 * characters and 6 cards so every message also fits the bot's new message layout (Components V2, 4 000 characters).
 */
function pack(cards, limit = 3800, most = 6) {
  const msgs = [];
  let cur = [];
  let len = 0;
  for (const e of cards) {
    const s = size(e);
    if (cur.length && (cur.length >= most || len + s > limit)) { msgs.push(cur); cur = []; len = 0; }
    cur.push(e); len += s;
  }
  if (cur.length) msgs.push(cur);
  return msgs;
}

/** The posted overview: a list of message payloads (usually one). */
function overviewMessages(x) {
  return pack([summaryCard(x), ...gameCards(x)]).map((embeds) => ({ embeds, components: [], allowedMentions: { parse: [] } }));
}

// 2.0: the shared CSV cell also blocks formula injection (a note starting with "=" stays text in Excel)
const csvCell = require('../../util/csv').cell;
/** Everything as a spreadsheet (opens in Excel / Google Sheets). */
function csv(x) {
  const rows = [['Game', 'Team', 'Player', 'Discord ID', 'Answer', 'Note', 'Answered at', 'Set by the board', 'Got a DM']];
  for (const { game, teams } of S.byGame(x)) {
    for (const t of teams) {
      for (const [uid, p] of S.activePlayers(t)) {
        rows.push([S.GAMES[game].name, t.name, p.name ?? uid, uid, p.answer ? S.ANSWERS[p.answer].label : 'No answer', p.note ?? '',
          p.at ? new Date(p.at).toISOString().replace('T', ' ').slice(0, 16) : '', p.by ? 'yes' : '', p.dm === 'sent' ? 'yes' : p.dm === 'failed' ? 'DMs closed' : '']);
      }
    }
  }
  const text = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  const file = `check-in-${x.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}${x.test ? '-test' : ''}.csv`;
  return new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: file });
}

module.exports = { teamLines, teamMessage, dmMessage, summaryCard, gameCards, overviewMessages, pack, csv, answerLine };
