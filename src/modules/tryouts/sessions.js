// Team Recruitment: Tryout Sessions (a scheduled evening with several trial games, NOT a single match).
//   • create / edit / cancel sessions, the planned game times, responsible managers
//   • invitations in batches (DM + always visible in My Application), delivery status, confirmations, reminders
//   • "Request Another Time" and the managers' rescheduling list (send a replacement invitation)
//   • tryout day: open the session channels (chat + waiting room), check players in, see who is free or playing,
//     then the trial games themselves (lobby.js), and end the session (temporary channels are removed)
// Sessions never limit how many people are invited: more players than one game needs is normal.

const { ChannelType, PermissionFlagsBits: P, OverwriteType, ButtonStyle, ActionRowBuilder, UserSelectMenuBuilder } = require('discord.js');
const { DateTime } = require('luxon');
const store = require('../../store');
const { TZ } = require('../../util/time');
const { GAMES } = require('./games');
const S = require('./state');
const U = require('./ui');
const L = require('./lifecycle');
const Svc = require('./service');

const Apply = () => require('./apply');
const Manage = () => require('./manage');
const Lobby = () => require('./lobby');

const INVITE_LABEL = { pending: '📨 Invited, waiting for an answer', reconfirm: '📨 New time: please confirm again', confirmed: '✅ Confirmed', reschedule: '🔁 Asked for another time', replaced: '↪️ Moved to another session', withdrawn: '⚪ Withdrawn', cancelled: '✖️ Invitation cancelled' };
const d = (ms, f = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
const fmtDate = (ms) => DateTime.fromMillis(ms, { zone: TZ }).toFormat('ccc d LLL, HH:mm');
const fmtInput = (ms) => DateTime.fromMillis(ms, { zone: TZ }).toFormat('dd.MM.yyyy HH:mm');
const hhmm = (ms) => DateTime.fromMillis(ms, { zone: TZ }).toFormat('HH:mm');
/** Sessions can have a start time only ("planned start, open end"): then the end is an estimate used internally. */
const OPEN_END_MS = 4 * 3_600_000;
const until = (s, fmt) => (s.openEnd ? '' : `–${fmt(s.end)}`);
const pad = (n) => String(n).padStart(2, '0');

/** "18:00" on the session's day (or "21.01 18:00" / a full date) → ms. Past midnight counts as the next day. */
function timeOnDay(day, input) {
  const t = String(input ?? '').trim();
  const base = DateTime.fromMillis(day, { zone: TZ });
  let m = t.match(/^(\d{1,2})[:.](\d{2})$/);
  if (m) {
    let dt = base.set({ hour: Number(m[1]), minute: Number(m[2]), second: 0, millisecond: 0 });
    if (dt.toMillis() < day - 6 * 3_600_000) dt = dt.plus({ days: 1 });
    return dt.isValid ? dt.toMillis() : null;
  }
  m = t.match(/^(\d{1,2})\.(\d{1,2})\.?(\d{4})?\s+(\d{1,2})[:.](\d{2})$/);
  if (m) {
    const dt = DateTime.fromObject({ year: Number(m[3] ?? base.year), month: Number(m[2]), day: Number(m[1]), hour: Number(m[4]), minute: Number(m[5]) }, { zone: TZ });
    return dt.isValid ? dt.toMillis() : null;
  }
  return null;
}
function parseDay(input) {
  const t = String(input ?? '').trim();
  for (const f of ['d.M.yyyy', 'dd.MM.yyyy', 'yyyy-MM-dd', 'd/M/yyyy', 'd.M.yy']) {
    const dt = DateTime.fromFormat(t, f, { zone: TZ });
    if (dt.isValid) return dt.startOf('day').toMillis();
  }
  return null;
}

// ── Session data ─────────────────────────────────────────────
function newSession(c, { start, end, openEnd = false, plan, notes, by }) {
  c.counters ??= { session: 0, team: 0 };
  const n = ++c.counters.session;
  const s = { id: `s${n}`, no: pad(n), start, end, openEnd: Boolean(openEnd), plan, notes: notes || null, managers: by && !S.isFake(by) ? [by] : [], status: 'planned', invites: {}, checkedIn: {}, games: {}, gameCounter: 0, channels: {}, createdAt: Date.now(), createdBy: by };
  c.sessions[s.id] = s;
  return s;
}
const invitees = (s, statuses) => Object.entries(s.invites ?? {}).filter(([, v]) => !statuses || statuses.includes(v.status)).map(([u]) => u);
function inviteSummary(s) {
  const all = Object.values(s.invites ?? {});
  const k = (st) => all.filter((v) => v.status === st).length;
  return `${k('confirmed')} confirmed · ${k('pending')} pending${k('reschedule') ? ` · ${k('reschedule')} want another time` : ''}`;
}
function planText(s) {
  return (s.plan ?? []).map((t, k) => `Game ${pad(k + 1)} · ${hhmm(t)}`).join('\n') || '—';
}
/** Players in a game that is published but not finished (they are busy). */
function busyPlayers(s, exceptNo) {
  const out = new Map();
  for (const g of Object.values(s.games ?? {})) {
    if (g.no === exceptNo || g.status !== 'published') continue;
    for (const side of [0, 1]) for (const u of Object.values(g.teams?.[side] ?? {})) if (u) out.set(u, g.no);
  }
  return out;
}
const whereText = (c, sid, gno) => { const s = c.sessions[sid]; return s ? `Session #${s.no}${gno ? ` · Game ${pad(Number(gno))}` : ''}` : null; };

// ── Screens ──────────────────────────────────────────────────
function listScreen(i, c, top) {
  const list = S.sessionsSorted(c);
  const lines = [];
  if (top) lines.push(top, '');
  if (!list.length) lines.push('No tryout sessions yet. Create one: pick the date and the time span, invite applicants, and organise the games on the day.');
  for (const s of list) lines.push(`${{ planned: '📅', live: '🔴', ended: '✅', cancelled: '✖️' }[s.status]} **Session #${s.no}** · ${d(s.start, 'f')}${until(s, hhmm)} · ${inviteSummary(s)}${Object.keys(s.games).length ? ` · ${Object.values(s.games).filter((g) => g.status === 'done').length}/${Object.values(s.games).filter((g) => g.status !== 'cancelled').length} games done` : ''}`);
  return U.screen(U.note(`📅 Tryout Sessions · ${GAMES[c.game].short} · ${c.name}`, lines), [
    list.length ? U.pagedMenu(i, `to:sopen:${c.id}`, 'Open a session', [...list].reverse().map((s) => ({ label: `Session #${s.no} · ${fmtDate(s.start)}`, value: s.id, description: `${s.status} · ${inviteSummary(s)}` }))) : null,
    U.buttons([[`to:snew:${c.id}`, 'Create Session', '➕', ButtonStyle.Success], [`to:rs:${c.id}`, 'Another Time Requests', '🔁', ButtonStyle.Secondary], [`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

function sessionScreen(i, c, s, top) {
  const lines = [];
  if (top) lines.push(top, '');
  const live = s.status === 'live';
  lines.push(`**${d(s.start, 'F')}${s.openEnd ? '' : ` – ${hhmm(s.end)}`}** · ${{ planned: '📅 Planned', live: '🔴 Live now', ended: '✅ Ended', cancelled: '✖️ Cancelled' }[s.status]}`);
  lines.push(`**Responsible:** ${s.managers.length ? s.managers.map((u) => `<@${u}>`).join(', ') : '—'}`);
  if (s.channels?.textId) lines.push(`**Channels:** <#${s.channels.textId}> · <#${s.channels.waitingId}>`);
  if (s.ver) lines.push(`-# Moved ${s.ver} time${s.ver > 1 ? 's' : ''}: everyone who had confirmed was asked to confirm the new time.`);
  for (const pr of s.problems ?? []) lines.push(`⚠️ ${pr}`);
  if (!c.test && ['planned', 'live'].includes(s.status)) { const ev = require('./events').eventFor(c, s); lines.push(ev?.error ? `⚠️ Server event: ${ev.error}` : ev?.eventId ? '📆 This tryout day is listed in the server\'s **Events**.' : '-# 📆 The tryout day is added to the server\'s Events within a few minutes.'); }
  const confirmed = invitees(s, ['confirmed']);
  const pending = invitees(s, ['pending']);
  const checked = Object.keys(s.checkedIn ?? {});
  const busy = busyPlayers(s);
  const name = (u) => c.apps[u]?.name ?? u;
  const reconf = Object.values(s.invites).filter((v) => v.status === 'pending' && v.reconfirm).length;
  const fields = [{ name: `Invitations (${Object.keys(s.invites).length})`, value: `✅ ${confirmed.length} confirmed · ⏳ ${pending.length} pending${reconf ? ` (${reconf} re-confirming the new time)` : ''} · 🔁 ${invitees(s, ['reschedule']).length} another time\n⚠️ ${Object.entries(s.invites).filter(([u, v]) => v.dm === 'failed' && ['pending', 'confirmed'].includes(v.status) && c.apps[u]?.status !== 'withdrawn').length} DMs failed (they see it in My Application)`, inline: false }];
  if (live) {
    const missing = confirmed.filter((u) => !s.checkedIn[u]);
    const free = checked.filter((u) => !busy.has(u));
    // 2.0 live view: who is playing, who is free, how many trial games each person has played, who hasn't played yet
    const played = (u) => S.trialsOf(c, u).filter((t) => t.done).length;
    const notYet = checked.filter((u) => !played(u) && !busy.has(u));
    const resched = invitees(s, ['reschedule']);
    fields.push({ name: `Checked In (${checked.length}) · 🎮 playing ${checked.filter((u) => busy.has(u)).length}`, value: U.fit(checked.sort((x, y) => played(x) - played(y)).map((u) => `${busy.has(u) ? `🎮G${busy.get(u)}` : '🟢'} ${name(u)} (${played(u)})`).join(' · ') || '—', 1000) });
    fields.push({ name: `Available Now (${free.length})`, value: U.fit(free.map(name).join(' · ') || '—', 1000), inline: true });
    fields.push({ name: `Not Played Yet (${notYet.length})`, value: U.fit(notYet.map(name).join(' · ') || '✅ everyone has played', 1000), inline: true });
    fields.push({ name: `Absent (${missing.length})${resched.length ? ` · Can't Make It (${resched.length})` : ''}`, value: U.fit([missing.map(name).join(' · ') || '—', resched.length ? `🔁 ${resched.map(name).join(' · ')}` : null].filter(Boolean).join('\n'), 1000) });
    const fails = Object.entries(s.invites).filter(([u, v]) => v.dm === 'failed' && v.status === 'confirmed' && c.apps[u]?.status !== 'withdrawn').length;
    if (fails) lines.push(`📭 ${fails} confirmed player${fails > 1 ? 's have' : ' has'} closed DMs: game cards still reach them in the session chat.`);
    lines.push('-# The number after each name = trial games played. The list starts with whoever has played least.');
  } else if (s.status === 'planned') {
    fields.push({ name: 'Planned Games', value: planText(s), inline: true });
    if (s.notes) fields.push({ name: 'Instructions for Players', value: U.fit(s.notes, 500), inline: true });
  }
  const games = Object.values(s.games).sort((a, b) => a.no - b.no);
  if (games.length) fields.push({ name: 'Trial Games', value: games.map((g) => `${Lobby().GAME_STATUS[g.status]} **Game ${pad(g.no)}** · ${hhmm(g.at)} · ${Lobby().filled(c, g)}/${GAMES[c.game].teamSize * 2} players`).join('\n') });
  const e = U.card({ title: `📅 Session #${s.no} · ${GAMES[c.game].short}${c.test ? ' (TEST)' : ''}`, kind: live ? 'good' : s.status === 'planned' ? 'info' : 'quiet', lines, fields, note: live ? 'Create games as the evening goes: nothing has to be planned ahead.' : 'Invite as many applicants as you like; not everyone has to play every game.' });
  const rows = [];
  if (s.status === 'planned') {
    rows.push(U.buttons([[`to:sinv:${c.id}:${s.id}`, 'Invite Applicants', '📨', ButtonStyle.Primary], [`to:sinvs:${c.id}:${s.id}`, 'Invitation Status', '📋', ButtonStyle.Secondary], [`to:sedit:${c.id}:${s.id}`, 'Edit Details', '✏️', ButtonStyle.Secondary], [`to:smgr:${c.id}:${s.id}`, 'Responsible Managers', '🧑‍💼', ButtonStyle.Secondary]]));
    rows.push(U.buttons([[`to:sstart:${c.id}:${s.id}`, 'Start Session', '🔴', ButtonStyle.Success], [`to:scancel:${c.id}:${s.id}`, 'Cancel Session', null, ButtonStyle.Danger], [`to:sess:${c.id}`, 'All Sessions', null, ButtonStyle.Secondary]]));
  } else if (live) {
    rows.push(U.buttons([[`to:sci:${c.id}:${s.id}`, 'Check In', '☑️', ButtonStyle.Primary], [`to:gnew:${c.id}:${s.id}`, 'New Game', '➕', ButtonStyle.Success], [`to:rot:${c.id}:${s.id}`, 'Rotation', '🔄', ButtonStyle.Secondary], [`to:sinv:${c.id}:${s.id}`, 'Invite More', '📨', ButtonStyle.Secondary], [`to:send:${c.id}:${s.id}`, 'End Session', '🏁', ButtonStyle.Danger]]));
    if (games.length) rows.push(U.pagedMenu(i, `to:gopen:${c.id}:${s.id}`, 'Open a trial game', [...games].reverse().map((g) => ({ label: `Game ${pad(g.no)} · ${hhmm(g.at)}`, value: String(g.no), description: `${g.status} · ${Lobby().filled(c, g)} players`, emoji: Lobby().GAME_STATUS[g.status] }))));
    if (checked.length) rows.push(U.pagedMenu(i, `to:sply:${c.id}:${s.id}`, 'Open a player: profile, observations, invite', checked.map((u) => ({ label: name(u), value: u, description: `${S.trialsOf(c, u).filter((t) => t.done).length} trial games · ${S.shortRank(c.apps[u]?.current)} · ${busy.has(u) ? `playing G${busy.get(u)}` : 'free'}`, emoji: busy.has(u) ? '🎮' : '🟢' }))));
    rows.push(U.buttons([[`to:sinvs:${c.id}:${s.id}`, 'Invitation Status', '📋', ButtonStyle.Secondary], [`to:sopenvc:${c.id}:${s.id}`, 'Fix Session Channels', '🔧', ButtonStyle.Secondary], [`to:sess:${c.id}`, 'All Sessions', null, ButtonStyle.Secondary]]));
  } else {
    rows.push(U.buttons([[`to:rot:${c.id}:${s.id}`, 'Rotation', '🔄', ButtonStyle.Secondary], [`to:sess:${c.id}`, 'All Sessions', null, ButtonStyle.Secondary]]));
  }
  return U.screen(e, rows);
}

function sessionModal(c, s) {
  return U.modal(s ? `to:m:sedit:${c.id}:${s.id}` : `to:m:snew:${c.id}`, s ? `Edit Session #${s.no}` : 'Create Tryout Session', [
    U.textField('day', 'Date', { value: (s?.start ?? c.tryoutAt) ? DateTime.fromMillis(s?.start ?? c.tryoutAt, { zone: TZ }).toFormat('dd.MM.yyyy') : '', placeholder: 'DD.MM.YYYY, e.g. 20.01.2027', max: 12 }),
    U.textField('from', 'Start time', { value: s ? hhmm(s.start) : c.tryoutAt ? hhmm(c.tryoutAt) : '18:00', placeholder: '18:00', max: 5 }),
    U.textField('to', 'End time (optional)', { value: s && !s.openEnd ? hhmm(s.end) : '', placeholder: 'Leave empty: no fixed end', max: 5, required: false, hint: 'Tryouts usually have a start time only' }),
    U.textField('plan', 'Planned game times (optional)', { value: s ? (s.plan ?? []).map(hhmm).join(', ') : '', placeholder: '18:00, 19:00, 20:00, 21:00 (empty = one every hour)', max: 120, required: false, hint: 'You can always add, move or cancel games on the day' }),
    U.textField('notes', 'Instructions for players (optional)', { value: s?.notes, long: true, max: 500, required: false, placeholder: 'e.g. Join the waiting room 10 minutes early. Have your client updated.' }),
  ]);
}
function readSession(i) {
  const day = parseDay(U.text(i, 'day'));
  if (!day) return { error: `I couldn't read the date "${U.fit(U.text(i, 'day'), 20)}". Write it like 20.01.2027.` };
  const start = timeOnDay(day, U.text(i, 'from'));
  const to = U.text(i, 'to');
  const openEnd = !to; // only a start time: the usual case for tryouts (fixed start, no fixed length)
  const end = openEnd ? (start ? start + OPEN_END_MS : null) : timeOnDay(day, to);
  if (!start || !end) return { error: 'Write the times like 14:00.' };
  if (end <= start) return { error: 'The session has to end after it starts.' };
  let plan = [];
  const p = U.text(i, 'plan');
  if (p) {
    for (const bit of p.split(/[,;\s]+/).filter(Boolean)) { const t = timeOnDay(day, bit); if (!t) return { error: `I couldn't read the game time "${U.fit(bit, 10)}".` }; plan.push(t); }
    plan.sort((a, b) => a - b);
  } else for (let t = start; t + 30 * 60_000 <= end; t += 3_600_000) plan.push(t);
  return { start, end, openEnd, plan, notes: U.text(i, 'notes') };
}

// ── Invitations ──────────────────────────────────────────────
// Who a manager has ticked in the invite list, until they press Send. Namespaced per server, round, session and
// manager, so two managers (or one manager in two rounds) never see or send each other's selection.
const pendingPicks = new Map();
const picksKey = (i, c, s) => `${i.guildId}:${c.id}:${s.id}:${i.user.id}`;
function eligible(c, s) {
  return S.activeApps(c).filter((a) => !['confirmed', 'pending'].includes(s.invites[a.uid]?.status));
}
function inviteList(c, s) {
  return eligible(c, s).sort((a, b) => {
    const score = (x) => (x.sessionAvail?.includes(s.id) ? 4 : 0) + (S.wantsCompetitive(x) ? 2 : 0) + (x.status === 'reviewed' ? 1 : 0) - (S.currentInvite(c, x.uid) ? 3 : 0);
    return score(b) - score(a) || (b.current?.score ?? -1) - (a.current?.score ?? -1);
  });
}
function inviteOptions(c, s, list, picked, gid = null) {
  const In = require('./insights');
  return list.map((a) => {
    const other = S.currentInvite(c, a.uid);
    const clash = gid ? In.conflictsOf(gid, c, a.uid, s) : [];
    return { label: `${a.shortlist ? '📌 ' : ''}${a.name}`, value: a.uid, default: picked.includes(a.uid), emoji: clash.length ? '⚠️' : a.sessionAvail?.includes(s.id) ? '🟢' : '⚪',
      description: `${clash.length ? `clash: ${In.conflictText(clash)} · ` : ''}${S.TRACKS[a.track].short} · ${S.shortRank(a.current)} · ${GAMES[c.game].roles.find((r) => r.id === a.primary)?.label ?? ''}${other && other.session.id !== s.id ? ` · invited to #${other.session.no}` : ''}${a.status === 'submitted' ? ' · not reviewed' : ''}` };
  });
}
function inviteScreen(i, c, s, top) {
  const list = inviteList(c, s);
  const picked = (pendingPicks.get(picksKey(i, c, s)) ?? []).filter((u) => list.some((a) => a.uid === u));
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`Pick who to invite to **Session #${s.no}** (${d(s.start, 'f')}). The list starts with reviewed competitive applicants who said they can attend this date.`);
  lines.push('-# Already invited somewhere else? Inviting them here replaces that invitation.');
  if (picked.length) lines.push('', `**Selected (${picked.length}):** ${U.nameList(picked.map((u) => c.apps[u]?.name ?? u), 1200)}`);
  const clashes = picked.filter((u) => require('./insights').conflictsOf(i.guildId, c, u, s).length);
  if (clashes.length) lines.push(`⚠️ **${clashes.length} selected ${clashes.length === 1 ? 'is' : 'are'} also invited to an overlapping session in another game's tryouts:** ${U.nameList(clashes.map((u) => c.apps[u]?.name ?? u), 400)}. You can still invite them; talk to the other game's managers.`);
  if (!list.length) lines.push('', 'Everyone has already been invited to this session.');
  const opts = inviteOptions(c, s, list, picked, i.guildId);
  if (list.length > 25) lines.push(`-# ${list.length} people: use ▶ More… at the bottom of the list for the next page. Picks on other pages are kept.`);
  return U.screen(U.note(`📨 Invite to Session #${s.no}`, lines), [
    list.length ? U.pagedMenu(i, `to:sinvpick:${c.id}:${s.id}`, '🟢 = can attend this date', opts, { min: 0, max: 25 }) : null,
    U.buttons([[`to:sinvsend:${c.id}:${s.id}`, `Send ${picked.length || ''} Invitation${picked.length === 1 ? '' : 's'}`, '📨', ButtonStyle.Success, !picked.length], [`to:s:${c.id}:${s.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}
function inviteEmbed(gid, c, s) {
  const g = GAMES[c.game];
  return U.card({
    title: `📨 You're Invited · ${g.name} Tryouts${c.test ? ' (TEST)' : ''}`,
    lines: [`**Date:** ${d(s.start, 'D')}`, `**Time:** ${d(s.start, 't')}${s.openEnd ? ' (start)' : `–${d(s.end, 't')}`}`, `**Session:** #${s.no}`, s.managers.length ? `**Tryout Manager${s.managers.length > 1 ? 's' : ''}:** ${s.managers.map((u) => `<@${u}>`).join(', ')}` : null,
      s.notes ? `\n${U.fit(s.notes, 500)}` : null, '', 'Please confirm whether you can attend this session. You play several games during the evening; no need to confirm each one.'],
    note: `${c.name} · you can also answer in My Application on the recruitment panel`,
  });
}
// DM buttons carry the session's version: after the session is moved, old buttons are refused ("new time") and
// everyone gets new ones, so nobody confirms a time that no longer exists.
const inviteButtons = (gid, c, s) => [U.buttons([[`to:dmconf:${gid}:${c.id}:${s.id}:${s.ver ?? 0}`, 'Confirm Attendance', '✅', ButtonStyle.Success], [`to:dmresched:${gid}:${c.id}:${s.id}:${s.ver ?? 0}`, 'Can\'t Make It', '🔁', ButtonStyle.Secondary]])];

/**
 * Invite applicants to a session. 2.1: safe against everything that can happen while the DMs are going out.
 *
 *  1. Everything is checked and written FIRST, in one go (no waiting in between, so two managers can't both invite the
 *     same person), and saved to disk with store.persist(). If that save fails, every change is rolled back and nobody
 *     gets a DM.
 *  2. Then the DMs go out one by one. Before EACH DM the current state is checked again: the session may have been
 *     cancelled or moved, recruitment published, the applicant may have withdrawn, or another manager may have
 *     cancelled or replaced this invitation in the meantime. Then that person is skipped (and told nothing twice).
 *  3. A restart in the middle leaves invitations marked dm: 'queued': they show in My Application and are reported as
 *     "DM not sent" (recoverQueued(), run by the tick), never sent twice.
 *
 * Returns { delivered, failed, test, skipped, replaced, already, stopped, reasons } (+ sent = delivered, for old callers).
 */
const inviteRuns = new Map(); // `${gid}:${cid}:${sid}` → invitation runs going on right now (for restart recovery)
async function sendInvites(client, gid, c, s, uids, by, opts = {}) {
  const runKey = `${gid}:${c.id}:${s.id}`;
  inviteRuns.set(runKey, (inviteRuns.get(runKey) ?? 0) + 1);
  try { return await sendInvitesNow(client, gid, c, s, uids, by, opts); } finally {
    const n = (inviteRuns.get(runKey) ?? 1) - 1;
    if (n > 0) inviteRuns.set(runKey, n); else inviteRuns.delete(runKey);
  }
}
async function sendInvitesNow(client, gid, c, s, uids, by, opts) {
  const out = { delivered: 0, failed: 0, test: 0, skipped: 0, replaced: 0, already: 0, stopped: null, reasons: {} };
  const skip = (why, n = 1) => { out.skipped += n; out.reasons[why] = (out.reasons[why] ?? 0) + n; };
  const blocked = L.canInvite(c, s);
  if (blocked) return { ...out, sent: 0, error: blocked.reason };
  const ver = s.ver ?? 0;
  // ── 1. check + write everything, then save (rollback on failure) ──
  const undo = [];
  const mine = new Map(); // uid → the invite object this run wrote
  const moved = []; // [session, uid]: invitations this replaced, whose channel access may have to go
  for (const uid of [...new Set(uids)]) {
    const a = c.apps[uid];
    if (!a) { skip('no application any more'); continue; }
    if (a.status === 'withdrawn') { skip('withdrew'); continue; }
    if (['pending', 'confirmed'].includes(s.invites[uid]?.status) && !opts.again) { out.already++; continue; } // another manager just invited them
    for (const { session: o, invite: v } of S.invitesOf(c, uid)) {
      if (o.id !== s.id && ['pending', 'confirmed', 'reschedule'].includes(v.status)) {
        undo.push(() => { v.status = v._was; delete v._was; delete v.replacedBy; });
        v._was = v.status; v.status = 'replaced'; v.replacedBy = s.id; out.replaced++; moved.push([o, uid]);
      }
    }
    const prevInvite = s.invites[uid];
    const prevStatus = a.status;
    const prevUpdates = a.updates ? a.updates.length : null;
    undo.push(() => { if (prevInvite) s.invites[uid] = prevInvite; else delete s.invites[uid]; a.status = prevStatus; if (prevUpdates !== null) a.updates.length = prevUpdates; else delete a.updates; });
    const inv = { status: 'pending', sentAt: Date.now(), by, dm: 'queued', reminded: {}, ver };
    s.invites[uid] = inv;
    mine.set(uid, inv);
    if (a.status === 'submitted') a.status = 'reviewed';
    S.addUpdate(a, `You're invited to tryout Session #${s.no} (${fmtDate(s.start)}). Please confirm, or tell us if you can\'t make it.`);
  }
  for (const v of Object.values(c.sessions).flatMap((o) => Object.values(o.invites ?? {}))) delete v._was;
  if (mine.size) {
    S.history(c, by, `invited ${mine.size} to Session #${s.no}`);
    try { store.persist('the invitations'); } catch (err) {
      for (const f of undo.reverse()) { try { f(); } catch { /* */ } }
      if (c.history?.length) c.history.pop();
      store.save();
      return { ...out, sent: 0, replaced: 0, error: `Nothing was sent: ${err.message}. Check the disk space in SparkedHost and try again.` };
    }
  }
  // ── 2. deliver, re-checking the CURRENT state before every DM ──
  let k = 0;
  for (const [uid, inv] of mine) {
    k++;
    const now = L.canInvite(c, s);
    const why = now ? (s.status === 'cancelled' ? 'session cancelled meanwhile' : L.finalised(c) ? 'recruitment published meanwhile' : `session ${s.status} meanwhile`)
      : (s.ver ?? 0) !== ver ? 'session moved meanwhile (they got the new time instead)'
        : s.invites[uid] !== inv ? 'changed by another manager meanwhile'
          : inv.status !== 'pending' ? `invitation ${inv.status} meanwhile`
            : c.apps[uid]?.status === 'withdrawn' || !c.apps[uid] ? 'withdrew meanwhile' : null;
    if (why) {
      if (inv.dm === 'queued') inv.dm = 'skipped';
      if (now || (s.ver ?? 0) !== ver) { // the whole session changed: the rest can't be sent either
        out.stopped = why;
        for (const [, rest] of [...mine].slice(k)) if (rest.dm === 'queued') rest.dm = 'skipped';
        skip(why, mine.size - k + 1);
        break;
      }
      skip(why);
      continue;
    }
    inv.dm = 'sending';
    const dm = await Apply().dmUser(client, uid, { embeds: [inviteEmbed(gid, c, s)], components: inviteButtons(gid, c, s) }, c).catch(() => 'failed');
    if (s.invites[uid] === inv) inv.dm = dm; // (a cancelled/replaced invite keeps its own record)
    if (dm === 'sent') out.delivered++; else if (dm === 'test') out.test++; else out.failed++;
    if (dm === 'test' && s.invites[uid] === inv) require('./testmode').autoAnswer(c, s, uid);
  }
  store.save();
  for (const [o, uid] of moved) if (o.status === 'live') await revokeSessionAccess(client, gid, c, o, [uid]).catch(() => {}); // moved to another session
  out.sent = out.delivered;
  return out;
}
/** One honest sentence about a sendInvites() result. */
function inviteResultText(out, s) {
  const n = out.delivered + out.failed + out.test;
  const parts = [`📨 **${n}** invitation${n === 1 ? '' : 's'} to Session #${s.no}: ${out.delivered} delivered by DM`];
  if (out.failed) parts.push(`⚠️ ${out.failed} DM${out.failed === 1 ? '' : 's'} failed (they see it in My Application)`);
  if (out.test) parts.push(`${out.test} test applicant${out.test === 1 ? '' : 's'} (no DM)`);
  if (out.already) parts.push(`${out.already} already invited to this session (maybe by another manager)`);
  if (out.replaced) parts.push(`${out.replaced} earlier invitation${out.replaced === 1 ? '' : 's'} replaced`);
  if (out.skipped) parts.push(`${out.skipped} skipped (${Object.entries(out.reasons).map(([w, x]) => `${x} ${w}`).join(', ')})`);
  return `${parts.join(' · ')}.${out.stopped ? `\n⚠️ Stopped part-way: ${out.stopped}. Nobody after that point was invited.` : ''}`;
}
/** After a restart: invitations whose DM never went out are shown as "DM not sent" (never sent twice). */
function recoverQueued(gid, c) {
  let n = 0;
  for (const s of Object.values(c.sessions ?? {})) {
    if (inviteRuns.has(`${gid}:${c.id}:${s.id}`)) continue; // still being sent right now
    for (const v of Object.values(s.invites ?? {})) {
      if (v.dm === 'queued' || v.dm === 'sending') { v.dm = v.dm === 'sending' ? 'unknown' : 'failed'; v.dmInterrupted = Date.now(); n++; }
    }
  }
  return n;
}
function statusScreen(i, c, s, top) {
  const rows = Object.entries(s.invites).sort((a, b) => (a[1].status > b[1].status ? 1 : -1));
  const lines = [];
  if (top) lines.push(top, '');
  if (!rows.length) lines.push('Nobody is invited yet.');
  else { // a count per status first, so nothing is hidden even when the list below is long
    const by = {};
    for (const [, v] of rows) by[v.status] = (by[v.status] ?? 0) + 1;
    lines.push(`**${rows.length} invited:** ${Object.entries(by).map(([st, n]) => `${INVITE_LABEL[st]?.split(' ')[0] ?? '•'} ${n} ${st}`).join(' · ')}`, '');
  }
  const STATUS_ORDER = ['pending', 'reschedule', 'confirmed', 'cancelled', 'replaced', 'withdrawn'];
  rows.sort((a, b) => STATUS_ORDER.indexOf(a[1].status) - STATUS_ORDER.indexOf(b[1].status) || (c.apps[a[0]]?.name ?? '').localeCompare(c.apps[b[0]]?.name ?? ''));
  lines.push(...U.capLines(rows.map(([u, v]) => `${INVITE_LABEL[v.status]?.split(' ')[0] ?? '•'} **${c.apps[u]?.name ?? u}** · ${v.status}${v.dm === 'failed' ? ' · ⚠️ DM failed' : v.dm === 'unknown' ? ' · ❔ DM unclear (restart)' : v.dm === 'skipped' ? ' · DM not sent' : v.dm === 'test' ? ' · test' : ''}${v.respondedAt ? ` · answered ${d(v.respondedAt, 'R')}` : ` · sent ${d(v.sentAt, 'R')}`}${v.note ? ` · "${U.fit(v.note, 60)}"` : ''}`), 35,
    (n) => `-# … and **${n} more** not shown here (the counts above include everyone). The full list is in **Export Spreadsheet** on the Applications screen.`));
  const open = rows.filter(([, v]) => ['pending', 'confirmed'].includes(v.status));
  return U.screen(U.note(`📋 Session #${s.no} · Invitations`, lines, 'info', 'Applicants whose DM failed still see the invitation in My Application.'), [
    open.length ? U.pagedMenu(i, `to:sinvx:${c.id}:${s.id}`, 'Cancel someone\'s invitation', open.map(([u, v]) => ({ label: c.apps[u]?.name ?? u, value: u, description: v.status }))) : null,
    U.buttons([[`to:sremind:${c.id}:${s.id}`, 'Remind Everyone Pending', '🔔', ButtonStyle.Secondary, !rows.some(([, v]) => v.status === 'pending')], [`to:s:${c.id}:${s.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Another time ─────────────────────────────────────────────
function rescheduleScreen(i, c, top) {
  const list = [];
  for (const s of S.sessionsSorted(c)) for (const [u, v] of Object.entries(s.invites)) if (v.status === 'reschedule' && c.apps[u]?.status !== 'withdrawn') list.push({ s, u, v });
  const lines = [];
  if (top) lines.push(top, '');
  if (!list.length) lines.push('✅ Nobody is waiting for another time.');
  if (list.length) lines.push(`**${list.length} waiting for another time.**`, '');
  lines.push(...U.capLines(list.map(({ s, u, v }) => {
    const a = c.apps[u];
    const can = (v.canAttend ?? a?.sessionAvail ?? []).map((x) => c.sessions[x]).filter((x) => x && x.id !== s.id && x.status === 'planned');
    return `🔁 **${a?.name ?? u}** (was #${s.no})${v.note ? ` · "${U.fit(v.note, 80)}"` : ''}${can.length ? ` · can do ${can.map((x) => `#${x.no}`).join(', ')}` : ''}`;
  }), 25, (n) => `-# … and **${n} more**: everyone is in the list below (it has pages).`));
  return U.screen(U.note(`🔁 Another Time Requests · ${GAMES[c.game].short}`, lines, 'info', 'Pick someone to send them a replacement invitation.'), [
    list.length ? U.pagedMenu(i, `to:rspick:${c.id}`, 'Send a replacement invitation to…', list.map(({ s, u }) => ({ label: c.apps[u]?.name ?? u, value: u, description: `asked to move from Session #${s.no}` }))) : null,
    U.buttons([[`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}
function inviteOneScreen(i, c, uid) {
  const a = c.apps[uid];
  const list = S.sessionsSorted(c).filter((s) => ['planned', 'live'].includes(s.status));
  if (!a || !list.length) return U.show(i, Manage().applicantScreen(i, c, uid, '⚠️ There is no planned session to invite to. Create one first.'));
  const cur = S.currentInvite(c, uid);
  return U.say(i, `📨 Invite ${a.name}`, [cur ? `Currently: ${INVITE_LABEL[cur.invite.status]} for Session #${cur.session.no}. A new invitation replaces it.` : 'Pick the session.', a.sessionAvail?.length ? `Said they can attend: ${a.sessionAvail.map((x) => c.sessions[x] ? `#${c.sessions[x].no}` : null).filter(Boolean).join(', ')}` : null].filter(Boolean), 'info', [
    U.pagedMenu(i, `to:ainvgo:${c.id}:${uid}`, 'Pick a session', list.map((s) => ({ label: `Session #${s.no} · ${fmtDate(s.start)}`, value: s.id, emoji: a.sessionAvail?.includes(s.id) ? '🟢' : '⚪', description: inviteSummary(s) }))),
    U.buttons([[`to:a:${c.id}:${uid}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Applicant answers (My Application, or the DM buttons) ────
// Every answer goes through the shared service (service.answerInvite), which checks the CURRENT state: a cancelled,
// ended or moved session, a withdrawn application or a finished round can't be confirmed from an old DM or screen.
async function applicantAnswer(i, action, gid, cid, sid, ver) {
  const dm = !i.inGuild?.() || action.startsWith('dm');
  const c = S.campaign(gid, cid);
  const s = c?.sessions?.[sid];
  const kind = action.endsWith('resched') ? 'reschedule' : 'confirm';
  const done = (title, text, kind2 = 'good') => (dm
    ? i.update({ embeds: [U.note(title, text, kind2)], components: [] }).catch(() => i.reply({ embeds: [U.note(title, text, kind2)] }))
    : U.show(i, Apply().mineScreen(gid, c, i.user.id, text)));
  const blocked = L.canAnswerInvite(c, s, i.user.id, kind, { ver: dm ? (ver ?? '0') : undefined });
  if (blocked) {
    if (blocked.code === 'not_found') return dm ? i.reply({ embeds: [U.note('⚠️ Invitation Not Found', blocked.reason, 'bad')] }) : U.say(i, '⚠️ Hold up', blocked.reason, 'bad');
    return done(blocked.code === 'stale' ? '🕓 This Invitation Changed' : 'Invitation Closed', `${blocked.reason} Check **My Application** for the latest.`, 'quiet');
  }
  if (kind === 'reschedule') {
    const id = dm ? `to:dmrs:${gid}:${cid}:${sid}:${s.ver ?? 0}` : `to:m:rs:${cid}:${sid}`;
    const others = S.sessionsSorted(c).filter((x) => x.status === 'planned' && x.id !== sid && x.start > Date.now());
    const fields = [U.textField('note', 'Anything we should know? (optional)', { long: true, max: 300, required: false, placeholder: 'e.g. I have an exam that day; any evening next week works' })];
    if (others.length) fields.push(U.selectField('can', 'Other tryout dates that work for you', others.slice(0, 25).map((x) => ({ label: `Session #${x.no} · ${fmtDate(x.start)}`, value: x.id })), { required: false, max: Math.min(25, others.length) }));
    return i.showModal(U.modal(id, 'Can\'t Make It', fields));
  }
  const res = await Svc.answerInvite({ client: i.client, gid, c, user: i.user, source: 'discord' }, sid, 'confirm', { ver: dm ? (ver ?? '0') : undefined });
  if (res.error) return done('Invitation Not Confirmed', res.error, 'warn');
  return done('✅ Attendance Confirmed', `See you at **Session #${s.no}**, ${d(s.start, 'F')}! You'll get a reminder before it starts.${s.channels?.textId ? ` The session channel: <#${s.channels.textId}>` : ''}`);
}
async function onRescheduleModal(i, parts) {
  const dm = parts[1] === 'dmrs';
  const [gid, cid, sid, ver] = dm ? [parts[2], parts[3], parts[4], parts[5] ?? '0'] : [i.guildId, parts[3], parts[4], undefined];
  const c = S.campaign(gid, cid);
  const res = await Svc.answerInvite({ client: i.client, gid, c, user: i.user, source: 'discord' }, sid, 'reschedule', { note: U.text(i, 'note'), canAttend: U.picks(i, 'can'), ver });
  if (res.error) {
    const e = U.note('Invitation Closed', `${res.error} Check My Application for the latest.`, 'quiet');
    return dm ? i.reply({ embeds: [e] }) : U.show(i, U.screen(e));
  }
  const text = 'Thanks for letting us know. The Tryout Managers will try to get back to you. Any update also shows up in **My Application**.';
  if (dm) return i.update?.({ embeds: [U.note('🔁 Thanks for Letting Us Know', text)], components: [] }).catch(() => i.reply({ embeds: [U.note('🔁 Thanks for Letting Us Know', text)] }));
  return U.show(i, Apply().mineScreen(gid, c, i.user.id, `🔁 ${text}`));
}

// ── Session channels (chat + waiting room) ───────────────────
const ALLOW_TEXT = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory];
const ALLOW_VOICE = [P.ViewChannel, P.Connect, P.Speak, P.UseVAD];
const MANAGE = [P.ViewChannel, P.Connect, P.Speak, P.SendMessages, P.ReadMessageHistory, P.MoveMembers, P.MuteMembers, P.ManageMessages];
/** Who manages this game: role overwrites for the manager roles + the session's responsible managers. */
function managerOverwrites(gid, c, s) {
  const st = S.settings(gid);
  const roles = [st.adminRoleId, st.managerRoleId, st.gameRoles?.[c.game], store.guild(gid).board?.roleId].filter(Boolean);
  return [...new Set(roles)].map((id) => ({ id, type: OverwriteType.Role, allow: MANAGE }))
    .concat([...new Set(s.managers ?? [])].filter((u) => !S.isFake(u)).map((id) => ({ id, type: OverwriteType.Member, allow: MANAGE })));
}
async function fetchCh(client, id) { return id ? client.channels.fetch(id).catch(() => null) : null; }
const permError = (err) => (/Missing Permissions|Missing Access|50013|50001/.test(`${err?.message} ${err?.code}`) ? 'I\'m missing the **Manage Channels** / **Manage Roles** permission (or can\'t use the chosen category).' : `Discord said no: ${U.fit(err?.message ?? err, 150)}`);

/**
 * Who may be in a session's chat and waiting room right now: confirmed or checked-in applicants who haven't withdrawn,
 * and everyone in one of its (not cancelled) games. Real people only (no fakes; nobody real in a silent test round
 * except the managers, who get access through their roles).
 */
function sessionPeople(c, s) {
  const out = new Set();
  const active = (u) => c.apps[u] && c.apps[u].status !== 'withdrawn';
  for (const [u, v] of Object.entries(s.invites ?? {})) if (v.status === 'confirmed' && active(u)) out.add(u);
  for (const u of Object.keys(s.checkedIn ?? {})) if (active(u) && !['withdrawn', 'cancelled', 'replaced'].includes(s.invites?.[u]?.status)) out.add(u);
  for (const g of Object.values(s.games ?? {})) {
    if (!['draft', 'published'].includes(g.status)) continue;
    for (const side of [0, 1]) for (const u of Object.values(g.teams?.[side] ?? {})) if (u && active(u)) out.add(u);
  }
  return [...out].filter((u) => !S.isFake(u));
}
const hasAccessReason = (c, s, uid) => sessionPeople(c, s).includes(uid) || (s.managers ?? []).includes(uid);
/** The full, correct permission list for the session chat (kind 'text') or waiting room ('voice'). */
function sessionOverwrites(client, guild, gid, c, s, kind) {
  const base = [{ id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel] }, { id: client.user.id, type: OverwriteType.Member, allow: [...MANAGE, P.ManageChannels] }, ...managerOverwrites(gid, c, s)];
  const managers = new Set(base.map((x) => x.id));
  return [...base, ...sessionPeople(c, s).filter((u) => !managers.has(u)).map((id) => ({ id, type: OverwriteType.Member, allow: kind === 'text' ? ALLOW_TEXT : ALLOW_VOICE }))];
}
/**
 * Create the session chat + waiting room, or REPAIR them: missing channels are made again, and existing channels get
 * exactly the right permissions (people who withdrew, were moved or had their invitation cancelled lose access; new
 * confirmations and managers get it). Safe to run again. → { text, wait, problems[] } or { error }
 */
async function ensureSessionChannels(client, gid, c, s) {
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return { error: 'I can\'t see the server.' };
  const parent = S.settings(gid).categoryId ?? undefined;
  const tag = `${c.test ? 'test-' : ''}tryout-${GAMES[c.game].short.toLowerCase()}-${s.no}`;
  s.channels ??= {};
  const problems = [];
  try {
    let text = await fetchCh(client, s.channels.textId);
    if (!text) {
      text = await guild.channels.create({ name: tag, type: ChannelType.GuildText, parent, permissionOverwrites: sessionOverwrites(client, guild, gid, c, s, 'text') });
      s.channels.textId = text.id;
      if (c.test) (c.testArtifacts ??= []).push({ kind: 'channel', id: text.id });
    } else if (text.permissionOverwrites?.set) {
      await text.permissionOverwrites.set(sessionOverwrites(client, guild, gid, c, s, 'text'), 'Tryout session: permissions checked').catch((err) => problems.push(`session chat: ${permError(err)}`));
    }
    let wait = await fetchCh(client, s.channels.waitingId);
    if (!wait) {
      wait = await guild.channels.create({ name: `⏳ Waiting Room · ${c.test ? 'Test ' : ''}Tryout #${s.no}`, type: ChannelType.GuildVoice, parent, permissionOverwrites: sessionOverwrites(client, guild, gid, c, s, 'voice') });
      s.channels.waitingId = wait.id;
      if (c.test) (c.testArtifacts ??= []).push({ kind: 'channel', id: wait.id });
    } else if (wait.permissionOverwrites?.set) {
      await wait.permissionOverwrites.set(sessionOverwrites(client, guild, gid, c, s, 'voice'), 'Tryout session: permissions checked').catch((err) => problems.push(`waiting room: ${permError(err)}`));
    }
    store.save();
    return { text, wait, problems };
  } catch (err) {
    store.save();
    return { error: permError(err) };
  }
}
/** Let these people into the session chat and waiting room. → { failed: [uid] } (failures are reported, not hidden) */
async function grantSessionAccess(client, gid, c, s, uids) {
  const out = { granted: 0, failed: [] };
  const [text, wait] = await Promise.all([fetchCh(client, s.channels?.textId), fetchCh(client, s.channels?.waitingId)]);
  if (!text && !wait) return out;
  for (const u of uids.filter((x) => !S.isFake(x) && c.apps[x]?.status !== 'withdrawn')) {
    try {
      await text?.permissionOverwrites?.edit(u, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }, { type: OverwriteType.Member, reason: 'Tryout session' });
      await wait?.permissionOverwrites?.edit(u, { ViewChannel: true, Connect: true, Speak: true }, { type: OverwriteType.Member, reason: 'Tryout session' });
      out.granted++;
    } catch (err) { out.failed.push(u); console.warn(`[tryouts] couldn't give session access: ${err?.message}`); }
  }
  if (out.failed.length) noteProblem(c, s, `couldn't give ${out.failed.length} player(s) access to the session channels (press Fix Session Channels)`);
  return out;
}
/**
 * Take session access away from people who no longer have a reason to be there (withdrew, invitation cancelled,
 * moved to another session). People who still have a reason (confirmed, checked in, in a game, responsible
 * manager) keep it. → { revoked, failed: [uid] }
 */
async function revokeSessionAccess(client, gid, c, s, uids) {
  const out = { revoked: 0, failed: [] };
  const [text, wait] = await Promise.all([fetchCh(client, s.channels?.textId), fetchCh(client, s.channels?.waitingId)]);
  for (const u of uids.filter((x) => !S.isFake(x) && !hasAccessReason(c, s, x))) {
    try {
      for (const ch of [text, wait]) await ch?.permissionOverwrites?.delete?.(u, 'Tryout session: no longer invited');
      out.revoked++;
    } catch (err) { out.failed.push(u); console.warn(`[tryouts] couldn't remove session access: ${err?.message}`); }
  }
  if (out.failed.length) noteProblem(c, s, `couldn't remove ${out.failed.length} player(s) from the session channels (press Fix Session Channels)`);
  return out;
}
/** A problem managers should see on the session screen and the dashboard (kept until channels are fixed). */
function noteProblem(c, s, text) {
  s.problems = [...new Set([...(s.problems ?? []), text])].slice(-5);
  store.save();
}

// ── Reminders (every 30 s) ───────────────────────────────────
async function tick(client, ctx) {
  const alive = () => !ctx || ctx.alive();
  for (const gid of store.guildIds()) {
    const r = store.guild(gid).recruitment;
    if (!r?.campaigns) continue;
    const offsets = r.settings?.reminders ?? [86_400_000, 3_600_000];
    for (const c of Object.values(r.campaigns)) {
      if (['completed', 'archived'].includes(c.status)) continue;
      if (recoverQueued(gid, c)) store.save();
      if (!offsets.length) continue;
      for (const s of Object.values(c.sessions ?? {})) {
        if (!['planned', 'live'].includes(s.status) || s.start <= Date.now()) continue;
        for (const [uid, v] of Object.entries(s.invites ?? {})) {
          if (!alive()) return; // the scheduler asked this run to stop: no more DMs from it
          if (v.status !== 'confirmed' || v.reconfirm || c.apps[uid]?.status === 'withdrawn') continue;
          v.reminded ??= {};
          const due = offsets.filter((off) => Date.now() >= s.start - off && !v.reminded[off]);
          if (!due.length) continue;
          for (const off of due) v.reminded[off] = Date.now();
          try { store.persist('the reminder mark'); } catch { for (const off of due) delete v.reminded[off]; return; } // can't save: no DM (it could be sent twice); next tick
          await Apply().dmUser(client, uid, { embeds: [U.card({ title: `⏰ Tryouts ${d(s.start, 'R')} · ${GAMES[c.game].name}`, lines: [`**Session #${s.no}** starts ${d(s.start, 'F')}.`, s.channels?.waitingId ? `Join the waiting room: <#${s.channels.waitingId}>` : 'The session channels open shortly before it starts.', s.notes ? `\n${U.fit(s.notes, 400)}` : null], note: 'Can\'t make it after all? Press Can\'t Make It in My Application.' })] }, c);
        }
      }
    }
  }
}

// ── Buttons ──────────────────────────────────────────────────
async function onButton(i, parts) {
  const [, action, cid, sid] = parts;
  const gid = i.guildId;
  const r = Manage().guard(i, cid);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (action === 'sess') return U.show(i, listScreen(i, c));
  if (action === 'snew') return i.showModal(sessionModal(c));
  if (action === 'rs') return U.show(i, rescheduleScreen(i, c));
  if (action === 'rspick') {
    if (U.turnPage(i)) return U.show(i, rescheduleScreen(i, c));
    const uid = U.picked(i)[0];
    return inviteOneScreen(i, c, uid);
  }
  if (action === 'ainvgo') { // invite one applicant (sid = applicant id here, the session is the picked value)
    const uid = sid;
    if (U.turnPage(i)) return inviteOneScreen(i, c, uid);
    const s = c.sessions[U.picked(i)[0]];
    if (!s) return U.say(i, '⚠️ Hold up', 'That session no longer exists.', 'bad');
    const out = await sendInvites(i.client, gid, c, s, [uid], i.user.id);
    if (out.error) return U.show(i, Manage().applicantScreen(i, c, uid, `⚠️ ${out.error}`));
    Manage().refreshStaffPanel(i.client, gid);
    if (out.skipped || out.already) return U.show(i, Manage().applicantScreen(i, c, uid, inviteResultText(out, s)));
    return U.show(i, Manage().applicantScreen(i, c, uid, `📨 Invited to Session #${s.no}. ${out.failed ? '⚠️ Their DMs are closed: they see it in My Application.' : out.test ? '(test applicant: no DM, answers by itself)' : 'They got a DM.'}`));
  }
  if (action === 'sopen') { if (U.turnPage(i)) return U.show(i, listScreen(i, c)); const pick = c.sessions[U.picked(i)[0]]; return pick ? U.show(i, sessionScreen(i, c, pick)) : U.show(i, listScreen(i, c, '⚠️ That session no longer exists.')); }
  const s = c.sessions[sid];
  if (!s) return U.show(i, listScreen(i, c, '⚠️ That session no longer exists.'));
  if (action === 's') return U.show(i, sessionScreen(i, c, s));
  if (['sinv', 'sinvpick', 'sinvsend'].includes(action)) { const b = L.canInvite(c, s); if (b) return U.show(i, sessionScreen(i, c, s, `⚠️ ${b.reason}`)); }
  if (action === 'sedit') { const b = L.canMoveSession(s, 'planned'); if (b) return U.show(i, sessionScreen(i, c, s, `⚠️ ${b.reason}`)); }
  if (action === 'sedit') return i.showModal(sessionModal(c, s)); // (checked above: only planned sessions)
  if (action === 'smgr') {
    return U.say(i, `🧑‍💼 Responsible Managers · Session #${s.no}`, 'Pick everyone who runs this session. They are named on the invitations and get access to the session channels.', 'info', [
      new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`to:smgrset:${c.id}:${s.id}`).setPlaceholder('Pick managers').setMinValues(0).setMaxValues(10)),
      U.buttons([[`to:s:${c.id}:${s.id}`, 'Back', null, ButtonStyle.Secondary]]),
    ]);
  }
  if (action === 'smgrset') {
    if (['ended', 'cancelled'].includes(s.status)) return U.show(i, sessionScreen(i, c, s, '⚠️ This session is over.'));
    // only people who really manage this game: they are named on invitations and get the session channels
    const guild = await i.client.guilds.fetch(gid).catch(() => null);
    const ok = []; const refused = [];
    for (const u of (i.values ?? []).filter(Boolean)) {
      const m = await guild?.members?.fetch(u).catch(() => null);
      if (m && S.isManager({ guildId: gid, member: m }, c.game)) ok.push(u); else refused.push(u);
    }
    s.managers = ok;
    store.save();
    let fix = null;
    if (s.status === 'live') fix = await ensureSessionChannels(i.client, gid, c, s);
    return U.show(i, sessionScreen(i, c, s, `✅ Responsible managers saved.${refused.length ? ` ⚠️ Not added (not a ${GAMES[c.game].short} Tryout Manager): ${refused.map((u) => `<@${u}>`).join(', ')}.` : ''}${fix?.error || fix?.problems?.length ? ` ⚠️ Channel access: ${fix.error ?? fix.problems.join('; ')}` : ''}`));
  }
  if (action === 'sinv') { pendingPicks.delete(picksKey(i, c, s)); return U.show(i, inviteScreen(i, c, s)); }
  if (action === 'sinvpick') {
    const key = picksKey(i, c, s);
    const list = inviteList(c, s);
    const before = pendingPicks.get(key) ?? [];
    pendingPicks.set(key, U.mergePicks(i, i.customId, inviteOptions(c, s, list, before, gid), before)); // other pages keep their picks
    U.turnPage(i);
    return U.show(i, inviteScreen(i, c, s));
  }
  if (action === 'sinvsend') {
    const picked = pendingPicks.get(picksKey(i, c, s)) ?? [];
    pendingPicks.delete(picksKey(i, c, s));
    if (!picked.length) return U.show(i, inviteScreen(i, c, s, '⚠️ Pick someone first.'));
    await i.deferUpdate?.().catch(() => {});
    const out = await sendInvites(i.client, gid, c, s, picked, i.user.id);
    if (s.status === 'live') await grantSessionAccess(i.client, gid, c, s, picked.filter((u) => s.invites[u]?.status === 'confirmed')).catch(() => {});
    Manage().refreshStaffPanel(i.client, gid);
    if (out.error) return U.show(i, sessionScreen(i, c, s, `⚠️ ${out.error}`));
    return U.show(i, sessionScreen(i, c, s, inviteResultText(out, s)));
  }
  if (action === 'sinvs') return U.show(i, statusScreen(i, c, s));
  if (action === 'sinvx') {
    if (U.turnPage(i)) return U.show(i, statusScreen(i, c, s));
    const uid = U.picked(i)[0];
    const v = s.invites[uid];
    if (!v || !['pending', 'confirmed'].includes(v.status)) return U.show(i, statusScreen(i, c, s, '⚠️ That invitation is no longer open (someone else changed it).'));
    v.status = 'cancelled';
    v.cancelledAt = Date.now();
    if (c.apps[uid]) S.addUpdate(c.apps[uid], `Your invitation to Session #${s.no} was cancelled by the Tryout Managers.`);
    store.save();
    const rv = s.status === 'live' ? await revokeSessionAccess(i.client, gid, c, s, [uid]) : null;
    return U.show(i, statusScreen(i, c, s, `✖️ Invitation for ${c.apps[uid]?.name ?? uid} cancelled (they see it in My Application, no DM).${rv?.failed?.length ? ' ⚠️ I couldn\'t remove their access to the session channels: press Fix Session Channels.' : ''}`));
  }
  if (action === 'sremind') {
    await i.deferUpdate?.().catch(() => {});
    let n = 0;
    for (const [uid, v] of Object.entries(s.invites)) {
      if (v.status !== 'pending' || c.apps[uid]?.status === 'withdrawn') continue;
      const res = await Apply().dmUser(i.client, uid, { embeds: [inviteEmbed(gid, c, s).setTitle(`🔔 Reminder: You're Invited · ${GAMES[c.game].name} Tryouts`)], components: inviteButtons(gid, c, s) }, c);
      if (res === 'sent') n++;
      v.remindedAt = Date.now();
    }
    store.save();
    return U.show(i, statusScreen(i, c, s, `🔔 Reminded ${n} applicant${n === 1 ? '' : 's'} by DM.`));
  }
  if (action === 'scancel') {
    return U.say(i, `✖️ Cancel Session #${s.no}?`, 'Everyone invited sees it in My Application and gets a short DM. Their applications stay, so you can invite them to another session.', 'warn', [U.buttons([[`to:scancelyes:${c.id}:${s.id}`, 'Cancel Session', null, ButtonStyle.Danger], [`to:s:${c.id}:${s.id}`, 'Keep It', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'scancelyes') {
    const blocked = L.canMoveSession(s, 'cancelled');
    if (blocked) return U.show(i, sessionScreen(i, c, s, `⚠️ ${blocked.reason}`));
    await i.deferUpdate?.().catch(() => {});
    // 2.1: decide + save first (rollback if the save fails), then tell people. Someone whose invitation DM never went
    // out (still queued by an invitation run) is not sent a "cancelled" DM about an invitation they never got.
    const before = { status: s.status, invites: Object.fromEntries(Object.entries(s.invites).map(([u, v]) => [u, v.status])) };
    const tell = [];
    s.status = 'cancelled';
    for (const [uid, v] of Object.entries(s.invites)) {
      if (!['pending', 'confirmed'].includes(v.status)) continue;
      v.status = 'cancelled';
      if (c.apps[uid]) S.addUpdate(c.apps[uid], `Tryout Session #${s.no} was cancelled. You'll get a new invitation.`);
      if (c.apps[uid]?.status !== 'withdrawn' && !['queued', 'skipped'].includes(v.dm)) tell.push(uid);
    }
    S.history(c, i.user.id, `cancelled Session #${s.no}`);
    try { store.persist('the cancellation'); } catch (err) {
      s.status = before.status;
      for (const [u, st] of Object.entries(before.invites)) if (s.invites[u]) s.invites[u].status = st;
      store.save();
      return U.show(i, sessionScreen(i, c, s, `⚠️ The session was NOT cancelled and nobody was told: ${err.message}.`));
    }
    let failed = 0;
    for (const uid of tell) {
      const dm = await Apply().dmUser(i.client, uid, { embeds: [U.note(`✖️ Tryout Session #${s.no} Cancelled`, `The ${GAMES[c.game].name} tryout session on ${d(s.start, 'F')} is cancelled. Sorry! You'll get an invitation for another time.`, 'warn')] }, c).catch(() => 'failed');
      if (dm === 'failed') failed++;
    }
    require('./events').syncCampaign(i.client, gid, c).catch(() => {});
    Apply().refreshPanel(i.client, gid);
    return U.show(i, listScreen(i, c, `✖️ Session #${s.no} cancelled. ${tell.length - failed} told by DM${failed ? ` · ⚠️ ${failed} DMs failed (they see it in My Application)` : ''}.`));
  }
  if (action === 'sstart' || action === 'sopenvc') {
    // a cancelled or ended session is never started again (an old Start button can't bring it back)
    const blocked = L.canMoveSession(s, 'live') ?? (action === 'sopenvc' && s.status !== 'live' ? { reason: 'Start the session first.' } : null);
    if (blocked) return U.show(i, sessionScreen(i, c, s, `⚠️ ${blocked.reason}`));
    if (L.finalised(c) && action === 'sstart') return U.show(i, sessionScreen(i, c, s, '⚠️ Recruitment is finished.'));
    await i.deferUpdate?.().catch(() => {});
    const res = await ensureSessionChannels(i.client, gid, c, s);
    if (res.error) return U.show(i, sessionScreen(i, c, s, `⚠️ ${res.error}`));
    if (['ended', 'cancelled'].includes(s.status)) return U.show(i, sessionScreen(i, c, s, '⚠️ Someone ended or cancelled this session meanwhile.'));
    const first = s.status !== 'live';
    s.status = 'live';
    s.startedAt ??= Date.now();
    if (!res.problems.length) delete s.problems;
    store.save();
    if (first) {
      const people = invitees(s, ['confirmed']).filter((u) => S.reachable(c, u));
      await res.text.send({ content: people.length ? people.map((u) => `<@${u}>`).join(' ') : undefined, allowedMentions: { users: people },
        embeds: [U.card({ title: `🔴 Tryout Session #${s.no} · ${GAMES[c.game].name}${c.test ? ' (TEST)' : ''}`, lines: [`Welcome! Join the waiting room <#${res.wait.id}> and wait for your game. The Tryout Managers create the games during the evening, and you play several of them.`, s.notes ? `\n${U.fit(s.notes, 600)}` : null], note: 'Game cards with your team and voice channel are posted here.' })] }).catch(() => {});
    }
    const warn = res.problems.length ? `\n⚠️ ${res.problems.join('\n⚠️ ')}` : '';
    return U.show(i, sessionScreen(i, c, s, `${first ? `🔴 Session started. Channels: <#${res.text.id}> · <#${res.wait.id}>` : '🔧 Session channels checked: missing ones were made again, and everyone\'s access matches the current invitations (people who withdrew or were moved lost it).'}${warn}`));
  }
  if (action === 'sply') { // a player picked on the live session screen
    if (U.turnPage(i)) return U.show(i, sessionScreen(i, c, s));
    return U.show(i, Manage().applicantScreen(i, c, U.picked(i)[0], null, { back: [`to:s:${c.id}:${s.id}`, `Back to Session #${s.no}`, '🔴', ButtonStyle.Primary] }));
  }
  if (action === 'sci' || action === 'sciset') {
    // one list for showing and saving, so the people on the screen are exactly the people that get updated
    const list = invitees(s, ['confirmed', 'pending', 'reschedule']).filter((u) => c.apps[u]?.status !== 'withdrawn')
      .sort((a, b) => (c.apps[a]?.name ?? a).localeCompare(c.apps[b]?.name ?? b));
    const opts = list.map((u) => ({ label: c.apps[u]?.name ?? u, value: u, default: !!s.checkedIn[u], description: `${s.invites[u]?.status} · ${S.shortRank(c.apps[u]?.current)}` }));
    let top = null;
    if (action === 'sciset') {
      const before = list.filter((u) => s.checkedIn[u]);
      const now = new Set(U.mergePicks(i, i.customId, opts, before)); // only the people on the page shown change
      const added = [];
      for (const u of list) {
        if (now.has(u) && !s.checkedIn[u]) { s.checkedIn[u] = Date.now(); added.push(u); }
        if (!now.has(u) && s.checkedIn[u]) delete s.checkedIn[u];
      }
      if (added.length) await grantSessionAccess(i.client, gid, c, s, added).catch(() => {});
      store.save();
      const paged = U.turnPage(i);
      if (!paged && list.length <= 25) return U.show(i, sessionScreen(i, c, s, `☑️ ${Object.keys(s.checkedIn).length} checked in.`));
      top = `☑️ Saved: ${list.filter((u) => s.checkedIn[u]).length} checked in.`;
      opts.forEach((o) => { o.default = !!s.checkedIn[o.value]; });
    }
    const checked = list.filter((u) => s.checkedIn[u]);
    return U.say(i, `☑️ Check In · Session #${s.no}`, [top, `**${checked.length}/${list.length}** checked in. Pick everyone who is here (the list keeps who you already checked in), or check in everyone in the waiting room.`, list.length > 25 ? '-# More than 25 people: the list has pages (▶ More… at the bottom). Each page saves on its own.' : null].filter(Boolean), 'info', [
      list.length ? U.pagedMenu(i, `to:sciset:${c.id}:${s.id}`, 'Who is here?', opts, { min: 0, max: 25 }) : null,
      U.buttons([[`to:scivc:${c.id}:${s.id}`, 'Check In Everyone in the Waiting Room', '🎧', ButtonStyle.Primary], [`to:s:${c.id}:${s.id}`, 'Back', null, ButtonStyle.Secondary]]),
    ]);
  }
  if (action === 'scivc') {
    const wait = await fetchCh(i.client, s.channels?.waitingId);
    const inVc = [...(wait?.members?.keys?.() ?? [])];
    let n = 0;
    for (const u of inVc) if (s.invites[u] && L.OPEN_INVITE.includes(s.invites[u].status) && c.apps[u]?.status !== 'withdrawn' && !s.checkedIn[u]) { s.checkedIn[u] = Date.now(); n++; }
    store.save();
    return U.show(i, sessionScreen(i, c, s, wait ? `☑️ Checked in ${n} from the waiting room.` : '⚠️ The waiting room is missing. Press Fix Session Channels.'));
  }
  if (action === 'send') {
    const running = Object.values(s.games).filter((g) => g.status === 'published').length;
    return U.say(i, `🏁 End Session #${s.no}?`, [`${running ? `⚠️ ${running} game${running > 1 ? 's are' : ' is'} still running: they are marked as completed. ` : ''}The session chat, the waiting room and all team voice channels are deleted. Observations, games and rotations are kept.`], 'warn',
      [U.buttons([[`to:sendyes:${c.id}:${s.id}`, 'End Session', null, ButtonStyle.Danger], [`to:s:${c.id}:${s.id}`, 'Not Yet', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'sendyes') {
    const blocked = L.canMoveSession(s, 'ended');
    if (blocked) return U.show(i, sessionScreen(i, c, s, `⚠️ ${blocked.reason}`));
    await i.deferUpdate?.().catch(() => {});
    await endSession(i.client, gid, c, s);
    S.history(c, i.user.id, `ended Session #${s.no}`);
    store.save();
    Manage().refreshStaffPanel(i.client, gid);
    return U.show(i, sessionScreen(i, c, s, '🏁 Session ended and its temporary channels are removed.'));
  }
  return null;
}
async function endSession(client, gid, c, s) {
  for (const g of Object.values(s.games)) {
    if (g.status === 'published') await Lobby().finishGame(client, gid, c, s, g).catch(() => {});
    if (g.status === 'draft') g.status = 'cancelled';
  }
  const left = [];
  for (const id of [s.channels?.textId, s.channels?.waitingId]) {
    const ch = await fetchCh(client, id);
    if (ch?.delete && !(await ch.delete().then(() => true).catch(() => false))) left.push(id);
  }
  s.channels = {};
  if (left.length) { s.leftoverChannels = left; noteProblem(c, s, `couldn't delete ${left.length} session channel(s): delete them by hand (${left.map((x) => `<#${x}>`).join(', ')})`); }
  s.status = 'ended';
  s.endedAt = Date.now();
  require('./events').syncCampaign(client, gid, c).catch(() => {});
  for (const v of Object.values(s.invites)) if (v.status === 'pending') v.status = 'cancelled';
}

async function onModal(i, parts) {
  const [, , kind, cid, sid] = parts;
  const r = Manage().guard(i, cid);
  if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (kind === 'snew' || kind === 'sedit') {
    const v = readSession(i);
    if (v.error) return kind === 'snew' ? U.show(i, listScreen(i, c, `⚠️ ${v.error}`)) : U.show(i, sessionScreen(i, c, c.sessions[sid], `⚠️ ${v.error}`));
    if (kind === 'snew') {
      if (v.start < Date.now() - 3_600_000 && !c.test) return U.show(i, listScreen(i, c, '⚠️ That date is in the past.'));
      const s = newSession(c, { ...v, by: i.user.id });
      S.history(c, i.user.id, `created Session #${s.no}`);
      store.save();
      Apply().refreshPanel(i.client, i.guildId);
      require('./events').syncCampaign(i.client, i.guildId, c).catch(() => {});
      return U.show(i, sessionScreen(i, c, s, `✅ Session #${s.no} created. Next: **Invite Applicants**.`));
    }
    const s = c.sessions[sid];
    const blocked = L.canMoveSession(s, 'planned');
    if (blocked) return s ? U.show(i, sessionScreen(i, c, s, `⚠️ ${blocked.reason}`)) : U.show(i, listScreen(i, c, `⚠️ ${blocked.reason}`));
    if (v.start < Date.now() && !c.test) return U.show(i, sessionScreen(i, c, s, '⚠️ That time is in the past.'));
    const moved = s.start !== v.start || (!v.openEnd && s.end !== v.end) || Boolean(s.openEnd) !== Boolean(v.openEnd);
    Object.assign(s, { start: v.start, end: v.end, openEnd: v.openEnd, plan: v.plan, notes: v.notes || null });
    let asked = 0;
    if (moved) {
      // a new time = a new question: everyone confirms again, reminders start over, old DM buttons stop working
      s.ver = (s.ver ?? 0) + 1;
      const tell = [];
      for (const [uid, inv] of Object.entries(s.invites)) {
        if (!['pending', 'confirmed'].includes(inv.status) || c.apps[uid]?.status === 'withdrawn') continue;
        inv.reminded = {};
        if (inv.status === 'confirmed') { inv.status = 'pending'; inv.reconfirm = true; asked++; }
        if (c.apps[uid]) S.addUpdate(c.apps[uid], `Session #${s.no} moved to ${fmtDate(s.start)}. Please confirm the new time in My Application (or tell us if you can\'t make it).`);
        tell.push(uid);
      }
      S.history(c, i.user.id, `moved Session #${s.no} to ${fmtDate(s.start)}`);
      store.save();
      for (const uid of tell) {
        const dm = await Apply().dmUser(i.client, uid, { embeds: [inviteEmbed(i.guildId, c, s).setTitle(`🕓 New Time · ${GAMES[c.game].name} Tryouts Session #${s.no}`).setDescription(`The session has moved to **${d(s.start, 'F')}**${s.openEnd ? '' : `–${d(s.end, 't')}`}. Please confirm the new time, or tell us if you can\'t make it.`)], components: inviteButtons(i.guildId, c, s) }, c);
        if (s.invites[uid]) s.invites[uid].dm = dm;
      }
    }
    store.save();
    require('./events').syncCampaign(i.client, i.guildId, c).catch(() => {});
    Apply().refreshPanel(i.client, i.guildId);
    Manage().refreshStaffPanel(i.client, i.guildId);
    return U.show(i, sessionScreen(i, c, s, `✅ Saved.${moved ? ` The new time was sent to everyone invited${asked ? `; ${asked} who had confirmed are asked to confirm again` : ''}.` : ''}`));
  }
  return null;
}
/** After an observation from a trial game: back to that game. */
function afterNote(i, c, sid, gno, saved) {
  const s = c.sessions[sid];
  const g = s?.games?.[gno];
  if (!g) return U.show(i, sessionScreen(i, c, s ?? Object.values(c.sessions)[0], saved ? '📝 Observation saved.' : ''));
  return U.show(i, Lobby().builderScreen(i, c, s, g, saved ? '📝 Observation saved (managers only).' : '⚠️ Nothing saved.'));
}

module.exports = {
  INVITE_LABEL, fmtDate, fmtInput, hhmm, pad, timeOnDay, parseDay, newSession, invitees, inviteSummary, busyPlayers, whereText,
  listScreen, sessionScreen, inviteScreen, statusScreen, rescheduleScreen, inviteOneScreen, sendInvites, inviteResultText, recoverQueued, applicantAnswer, onRescheduleModal,
  ensureSessionChannels, grantSessionAccess, revokeSessionAccess, sessionPeople, hasAccessReason, managerOverwrites, endSession, fetchCh, tick, onButton, onModal, afterNote, ALLOW_VOICE, MANAGE,
};
