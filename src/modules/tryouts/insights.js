// ─── 🔎 Recruitment insights (2.1): help managers decide, never decide for them ───────────────────────────
//
//   📌 Shortlist          optional, shared by the managers of a round (a.shortlist). Just a marker + a filter.
//   ⚖️ Compare            up to 4 applicants side by side: rank, roles, availability, sessions, trial games,
//                         observations, evaluations, returning player. Start from a role or from the current list.
//   📋 Evaluation         an OPTIONAL structured observation for a trial game: mechanical skill, game knowledge,
//                         communication, teamwork, adaptability & attitude, as free text (no numbers, nothing required,
//                         nothing added up). Saved as an observation (a.notes, kind 'eval'), private to managers.
//   🗒️ Handover notes     short notes for the other managers of the round (c.handover): "who's waiting for what".
//   📊 Attendance report  per session: invited, confirmed, checked in, no-shows; trial games per player.
//   🔁 Returning players  from the latest Team Check-In: who was on a team in this game and whether they are staying.
//   ✅ Completion check   before announcing teams: what is still open (information, plus the existing publish checks).
//   ⚠️ Conflicts          the same person invited to overlapping sessions in another game's round.
//
// Nothing here ranks, rejects or places anyone. Prefix to:, routes in tryouts/index.js.

const { ButtonStyle } = require('discord.js');
const store = require('../../store');
const S = require('./state');
const L = require('./lifecycle');
const U = require('./ui');
const { GAMES } = require('./games');

const Manage = () => require('./manage');
const Sessions = () => require('./sessions');
const d = (ms, f = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
const roleLabel = (game, id) => GAMES[game]?.roles?.find((r) => r.id === id)?.label ?? (id === 'flex' ? 'Flex' : id ?? '—');

// ── 🔁 Returning players (Team Check-In) ──
function latestCheckin(gid) {
  try { return require('../checkin/state').runs(gid).find((r) => !r.test) ?? null; } catch { return null; }
}
/** → { team, answer, run } when this person was on a team in this game at the latest check-in. */
function returningOf(gid, game, uid) {
  const x = latestCheckin(gid);
  if (!x) return null;
  for (const t of Object.values(x.teams ?? {})) {
    const p = t.players?.[uid];
    if (p && !p.gone && (t.game === game || !t.game)) return { team: t.name, answer: p.answer ?? null, run: x.name };
  }
  return null;
}
const ANSWER_TEXT = { stay: '✅ staying', leave: '❌ leaving', unsure: '❔ not sure' };
const returningText = (r) => (r ? `🔁 Returning: was on **${r.team}** (${r.run}: ${ANSWER_TEXT[r.answer] ?? '⏳ no answer'})` : null);
/** Teams in this game at the latest check-in, with how many are staying. */
function returningTeams(gid, game) {
  const x = latestCheckin(gid);
  if (!x) return [];
  return Object.values(x.teams ?? {}).filter((t) => t.game === game).map((t) => {
    const ps = Object.values(t.players ?? {}).filter((p) => !p.gone);
    return { name: t.name, stay: ps.filter((p) => p.answer === 'stay').length, leave: ps.filter((p) => p.answer === 'leave').length, open: ps.filter((p) => !p.answer || p.answer === 'unsure').length, total: ps.length };
  });
}

// ── ⚠️ Conflicts: overlapping sessions in other rounds (another game) ──
const span = (s) => [s.start, s.openEnd ? s.start + 3 * 3_600_000 : (s.end ?? s.start + 3 * 3_600_000)];
function conflictsOf(gid, c, uid, s) {
  if (!s || !['planned', 'live'].includes(s.status)) return [];
  const [a0, a1] = span(s);
  const out = [];
  for (const o of Object.values(S.rec(gid).campaigns ?? {})) {
    if (o.test !== c.test) continue;
    for (const os of Object.values(o.sessions ?? {})) {
      if (os === s || !['planned', 'live'].includes(os.status)) continue;
      const v = os.invites?.[uid];
      if (!v || !['pending', 'confirmed'].includes(v.status)) continue;
      const [b0, b1] = span(os);
      if (a0 < b1 && b0 < a1) out.push({ c: o, s: os, status: v.status });
    }
  }
  return out;
}
const conflictText = (list) => list.map((x) => `${GAMES[x.c.game]?.short ?? x.c.game} #${x.s.no} (${x.status})`).join(', ');

// ── 📊 numbers per applicant ──
function participation(c, uid) {
  let invited = 0; let confirmed = 0; let attended = 0; let noShow = 0;
  for (const s of Object.values(c.sessions ?? {})) {
    const v = s.invites?.[uid];
    if (v && !['replaced'].includes(v.status)) invited++;
    if (v?.status === 'confirmed') confirmed++;
    if (s.checkedIn?.[uid]) attended++;
    else if (v?.status === 'confirmed' && ['ended'].includes(s.status)) noShow++;
  }
  const trials = S.trialsOf(c, uid);
  return { invited, confirmed, attended, noShow, played: trials.filter((t) => t.done).length, planned: trials.filter((t) => !t.done).length };
}
const evaluations = (a) => (a.notes ?? []).filter((n) => n.kind === 'eval');

// ── 📌 Shortlist ──
const shortlisted = (a) => Boolean(a?.shortlist);
function toggleShortlist(c, a, by) {
  if (a.shortlist) { delete a.shortlist; S.history(c, by, `removed ${a.name} from the shortlist`); return false; }
  a.shortlist = { by, at: Date.now() };
  S.history(c, by, `shortlisted ${a.name}`);
  return true;
}

// ── 📋 Evaluation template (all optional, free text) ──
const CRITERIA = [
  ['mech', 'Mechanical skill'], ['know', 'Game knowledge'], ['comm', 'Communication'], ['team', 'Teamwork'], ['adapt', 'Adaptability & attitude'],
];
const critOf = (c) => { try { const gid = store.guildIds().find((g) => store.guild(g).recruitment?.campaigns?.[c.id] === c); return require('./actions').criteria(gid, c.game).slice(0, 5); } catch { return CRITERIA; } };
function evalModal(c, a) {
  return U.modal(`to:m:evl:${c.id}:${a.uid}`, `Evaluation · ${U.fit(a.name, 28)}`, critOf(c).map(([id, label]) => U.textField(id, label, { long: true, required: false, max: 300, placeholder: 'Optional. A few words, e.g. "strong macro calls, quiet early on"' })));
}
function lastTrialLabel(c, uid) {
  const t = S.trialsOf(c, uid).filter((x) => x.done).pop();
  return t ? `Session #${t.session.no} · Game ${String(t.game.no).padStart(2, '0')}` : null;
}
function saveEvaluation(c, a, by, values, crit = CRITERIA) {
  const fields = Object.fromEntries(crit.map(([id]) => [id, (values[id] ?? '').trim()]).filter(([, v]) => v));
  if (!Object.keys(fields).length) return null;
  const text = crit.filter(([id]) => fields[id]).map(([id, label]) => `${label}: ${fields[id]}`).join(' · ');
  const note = { at: Date.now(), by, kind: 'eval', fields, labels: Object.fromEntries(crit.filter(([id]) => fields[id])), text: U.fit(text, 1500), where: lastTrialLabel(c, a.uid) };
  (a.notes ??= []).push(note);
  S.history(c, by, `added an evaluation of ${a.name}`);
  return note;
}
const evalLines = (note) => Object.keys(note.fields ?? {}).filter((id) => note.fields[id]).map((id) => `**${note.labels?.[id] ?? CRITERIA.find(([k]) => k === id)?.[1] ?? id}:** ${U.fit(note.fields[id], 200)}`);

// ── 🗒️ Handover notes ──
function handoverScreen(i, c, top) {
  const list = [...(c.handover ?? [])].reverse();
  const lines = [];
  if (top) lines.push(top, '');
  lines.push('Short notes for the other managers of this round: what you did, who is waiting for what, what\'s next.');
  if (!list.length) lines.push('', 'No handover notes yet.');
  else lines.push('', ...U.capLines(list.map((n) => `🗒️ ${d(n.at, 'f')} · <@${n.by}>: ${U.fit(n.text, 300)}`), 15, (n) => `-# … and ${n} older notes (kept; the newest are shown).`));
  return U.screen(U.note(`🗒️ Handover Notes · ${GAMES[c.game].short} · ${c.name}`, lines, 'info', 'Private to the managers of this round.'), [
    U.buttons([[`to:honew:${c.id}`, 'Add a Note', '✏️', ButtonStyle.Primary], [`to:dash:${c.id}`, 'Dashboard', null, ButtonStyle.Secondary], [`to:tools:${c.id}`, 'All Tools', '🧰', ButtonStyle.Secondary]]),
  ]);
}

// ── ⚖️ Compare ──
const cmpState = new Map(); // `${user}:${cid}` → { role, uids }
const cmpKey = (i, c) => `${i.user.id}:${c.id}`;
function cmpCandidates(i, c, role) {
  const view = Manage()._view(i, c);
  const base = Manage().applyFilters(c, view.filters, 'rank', view.q);
  return role ? base.filter((a) => a.primary === role || a.secondary === role) : base;
}
function applicantColumn(gid, c, a, role) {
  const p = participation(c, a.uid);
  const ev = evaluations(a);
  const ret = returningOf(gid, c.game, a.uid);
  const cur = S.currentInvite(c, a.uid);
  const conf = cur ? conflictsOf(gid, c, a.uid, cur.session) : [];
  const days = (a.days ?? []).map((x) => S.DAYS.find((y) => y[0] === x)?.[1].slice(0, 2)).join(' ') || '—';
  const val = [
    `${shortlisted(a) ? '📌 ' : ''}${S.stage(c, a).dot} ${S.stage(c, a).label}`,
    `**Rank:** ${S.shortRank(a.current)} (peak ${S.shortRank(a.peak)})`,
    `**Roles:** ${roleLabel(c.game, a.primary)}${role && a.primary === role ? ' ✔' : ''} / ${roleLabel(c.game, a.secondary)}${role && a.secondary === role ? ' ✔' : ''}`,
    `**Track:** ${S.TRACKS[a.track]?.short ?? '—'}`,
    `**Days:** ${days}`,
    `**Commitment:** ${S.COMMITMENT.find((x) => x.id === a.commitment)?.label ?? '—'}`,
    `**Sessions:** ${p.attended} attended · ${p.noShow ? `⚠️ ${p.noShow} no-show · ` : ''}${cur ? `${cur.invite.status} #${cur.session.no}` : 'not invited'}`,
    `**Trial games:** ${p.played} played${p.planned ? `, ${p.planned} upcoming` : ''}`,
    `**Observations:** ${(a.notes ?? []).length}${ev.length ? ` (${ev.length} evaluation${ev.length > 1 ? 's' : ''})` : ''}`,
    ret ? `🔁 ${ret.team} (${ANSWER_TEXT[ret.answer] ?? 'no answer'})` : null,
    conf.length ? `⚠️ Clash: ${conflictText(conf)}` : null,
    a.rec ? `${S.REC[a.rec]?.emoji ?? ''} ${S.REC[a.rec]?.label ?? a.rec}` : null,
  ].filter(Boolean);
  return { name: U.fit(a.name, 256), value: U.fit(val.join('\n'), 1024), inline: true };
}
function compareScreen(i, c, top) {
  const st = cmpState.get(cmpKey(i, c)) ?? { role: null, uids: [] };
  const g = GAMES[c.game];
  const chosen = st.uids.map((u) => c.apps[u]).filter(Boolean);
  const cands = cmpCandidates(i, c, st.role);
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`Pick up to **4** applicants to see side by side${st.role ? `, from everyone who plays **${roleLabel(c.game, st.role)}**` : ''} (from your current Applications list and filters, best rank first).`);
  if (!chosen.length) lines.push('', cands.length ? `${cands.length} to choose from.` : 'Nobody matches: change the role or the filters on the Applications screen.');
  const fields = chosen.map((a) => applicantColumn(i.guildId, c, a, st.role));
  const e = U.card({ title: `⚖️ Compare · ${g.short} · ${c.name}`, lines, fields, note: 'Information only. Every decision stays with the managers: nothing is ranked or placed automatically.' });
  const roleOpts = [{ label: 'Any role', value: 'any', default: !st.role }, ...g.roles.map((r) => ({ label: r.label, value: r.id, default: st.role === r.id }))];
  return U.screen(e, [
    U.menu(`to:cmprole:${c.id}`, 'Which role?', roleOpts),
    cands.length ? U.pagedMenu(i, `to:cmppick:${c.id}`, 'Pick up to 4 to compare', cands.map((a) => ({ label: `${shortlisted(a) ? '📌 ' : ''}${a.name}`, value: a.uid, default: st.uids.includes(a.uid), description: `${S.shortRank(a.current)} · ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)} · ${participation(c, a.uid).played} trial games` })), { min: 0, max: 4 }) : null,
    chosen.length ? U.menu(`to:cmpopen:${c.id}`, 'Open one of them', chosen.map((a) => ({ label: a.name, value: a.uid }))) : null,
    U.buttons([[`to:cmpclear:${c.id}`, 'Clear', null, ButtonStyle.Secondary, !chosen.length], [`to:apps:${c.id}`, 'Applications', '🗂️', ButtonStyle.Secondary], [`to:dash:${c.id}`, 'Dashboard', null, ButtonStyle.Secondary]]),
  ]);
}

// ── 📊 Attendance & participation ──
function reportScreen(i, c, top) {
  const lines = [];
  if (top) lines.push(top, '');
  const sessions = S.sessionsSorted(c);
  if (!sessions.length) lines.push('No sessions yet.');
  for (const s of sessions) {
    const inv = Object.entries(s.invites ?? {}).filter(([, v]) => v.status !== 'replaced');
    const conf = inv.filter(([, v]) => v.status === 'confirmed').map(([u]) => u);
    const here = Object.keys(s.checkedIn ?? {});
    const noShow = s.status === 'ended' ? conf.filter((u) => !s.checkedIn?.[u]) : [];
    const games = Object.values(s.games ?? {}).filter((g) => g.status !== 'cancelled');
    lines.push(`${{ planned: '📅', live: '🔴', ended: '✅', cancelled: '✖️' }[s.status]} **Session #${s.no}** · ${d(s.start, 'f')} · ${inv.length} invited · ${conf.length} confirmed · ${here.length} checked in${s.status === 'ended' ? ` · ${noShow.length} no-show${noShow.length === 1 ? '' : 's'}` : ''} · ${games.filter((g) => g.status === 'done').length}/${games.length} games done`);
    if (noShow.length) lines.push(`-# No-shows: ${U.nameList(noShow.map((u) => c.apps[u]?.name ?? u), 400)}`);
  }
  const people = S.activeApps(c).map((a) => ({ a, p: participation(c, a.uid) }));
  const attended = people.filter((x) => x.p.attended);
  if (attended.length) {
    const avg = attended.reduce((n, x) => n + x.p.played, 0) / attended.length;
    const none = attended.filter((x) => x.p.played === 0);
    const few = attended.filter((x) => x.p.played > 0 && x.p.played < avg - 1);
    lines.push('', `**Trial games** · ${attended.length} attended at least one session · average ${avg.toFixed(1)} games each`);
    if (none.length) lines.push(`🟠 Attended but played no games (${none.length}): ${U.nameList(none.map((x) => x.a.name), 500)}`);
    if (few.length) lines.push(`🟡 Clearly fewer than average (${few.length}): ${U.nameList(few.map((x) => `${x.a.name} (${x.p.played})`), 500)}`);
  }
  const confirmedNever = people.filter((x) => x.p.confirmed && !x.p.attended && x.p.noShow);
  if (confirmedNever.length) lines.push('', `⚠️ Confirmed but never checked in (${confirmedNever.length}): ${U.nameList(confirmedNever.map((x) => x.a.name), 500)}`);
  const never = people.filter((x) => !x.p.invited && (x.a.status !== 'withdrawn'));
  if (never.length) lines.push('', `📨 Never invited to a session (${never.length}): ${U.nameList(never.map((x) => x.a.name), 500)}`);
  return U.screen(U.note(`📊 Attendance & Participation · ${GAMES[c.game].short} · ${c.name}`, lines, 'info', 'The spreadsheet export has the same numbers per applicant (columns Sessions attended, No-shows, Trial games).'), [
    U.buttons([[`to:rot:${c.id}`, 'Player Rotation', '🔄', ButtonStyle.Secondary], [`to:export:${c.id}`, 'Export Spreadsheet', '📄', ButtonStyle.Secondary], [`to:dash:${c.id}`, 'Dashboard', null, ButtonStyle.Secondary]]),
  ]);
}

// ── ✅ Completion checklist (before announcing teams) ──
function checklist(gid, c) {
  const apps = S.activeApps(c);
  const items = [];
  const add = (ok, text, hint, go = null) => items.push({ ok: Boolean(ok), text, hint, go });
  const unreviewed = apps.filter((a) => a.status === 'submitted' || a.changed);
  add(!unreviewed.length, unreviewed.length ? `${unreviewed.length} application${unreviewed.length === 1 ? '' : 's'} not reviewed (or changed since)` : 'Every application reviewed', 'Applications → Awaiting review', [`to:af:${c.id}:st:review`, 'Review', '🟡']);
  const openSess = Object.values(c.sessions ?? {}).filter((s) => ['planned', 'live'].includes(s.status));
  add(!openSess.length, openSess.length ? `${openSess.length} session${openSess.length === 1 ? '' : 's'} not ended yet` : 'Every session ended or cancelled', 'End sessions when they are over (cleans up channels)', [`to:sess:${c.id}`, 'Sessions', '📅']);
  const waiting = apps.filter((a) => { const cur = S.currentInvite(c, a.uid); return cur && ['pending', 'reschedule'].includes(cur.invite.status); });
  add(!waiting.length, waiting.length ? `${waiting.length} still waiting on an invitation answer or another time` : 'No open invitations', 'Can\'t Make It requests, Invitation Status', [`to:rs:${c.id}`, 'Can\'t Make It', '🔁']);
  const placed = new Set(Object.values(c.teams ?? {}).flatMap((t) => t.members.map((m) => m.uid)));
  const undecided = apps.filter((a) => !placed.has(a.uid) && !a.direct && a.decision !== 'pending' && a.rec !== 'further' && participation(c, a.uid).attended);
  add(!undecided.length, undecided.length ? `${undecided.length} who attended a tryout ${undecided.length === 1 ? 'is' : 'are'} not on a team (they get the "not placed" message unless you place them or mark the decision pending)` : 'Everyone who attended has a place or a decision', 'Team Formation', [`to:tf:${c.id}`, 'Team Formation', '🧩']);
  const teams = Object.values(c.teams ?? {});
  const noCaptain = teams.filter((t) => !t.members.some((m) => m.captain));
  add(teams.length && !noCaptain.length, !teams.length ? 'No teams formed yet' : noCaptain.length ? `${noCaptain.length} team${noCaptain.length === 1 ? '' : 's'} without a captain: ${noCaptain.map((t) => t.name).join(', ')}` : 'Every team has a captain', 'Team Formation → team → Captain', [`to:tf:${c.id}`, 'Team Formation', '🧩']);
  const ret = returningTeams(gid, c.game);
  if (ret.length) {
    const open = ret.reduce((n, t) => n + t.open, 0);
    add(!open, open ? `${open} returning player${open === 1 ? '' : 's'} from the last check-in haven't said whether they're staying` : `Returning teams: ${ret.map((t) => `${t.name} ${t.stay}/${t.total} staying`).join(' · ')}`, 'Team Check-In', null);
  }
  const ch = S.settings(gid).announceChannelId;
  add(c.test || ch, ch ? `Announcement channel: <#${ch}>` : 'No announcement channel set', 'Tryouts Panel → 🧰 Setup', null);
  return items;
}
function checklistScreen(i, c, top) {
  const items = checklist(i.guildId, c);
  const open = items.filter((x) => !x.ok);
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(open.length ? `**${open.length} thing${open.length === 1 ? '' : 's'} to look at before announcing.** None of these stop you: they are reminders. (Real problems are checked again when you press Publish.)` : '✅ **Everything looks ready.** The publish checks run once more when you press Publish.', '');
  for (const x of items) lines.push(`${x.ok ? '✅' : '⬜'} ${x.text}${x.ok ? '' : `\n-# ${x.hint}`}`);
  const gos = open.map((x) => x.go).filter(Boolean).filter((g, k, all) => all.findIndex((y) => y[0] === g[0]) === k).slice(0, 3).map(([id, label, emoji]) => [id, label, emoji, ButtonStyle.Secondary]);
  return U.screen(U.note(`✅ Before Announcing · ${GAMES[c.game].short} · ${c.name}`, lines, open.length ? 'warn' : 'good', 'Every decision stays with the managers.'), [
    U.buttons([...gos, [`to:tann:${c.id}`, 'Announcement', '📣', ButtonStyle.Primary], [`to:dash:${c.id}`, 'Dashboard', null, ButtonStyle.Secondary]].slice(0, 5)),
  ]);
}

// ── Buttons & forms ──
async function onButton(i, parts) {
  const [, action, cid, a2] = parts;
  const r = Manage().guard(i, cid);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (action === 'ho') return U.show(i, handoverScreen(i, c));
  if (action === 'honew') return i.showModal(U.modal(`to:m:ho:${c.id}`, 'Handover Note', [U.textField('text', 'Note for the other managers', { long: true, max: 600, placeholder: 'e.g. Invited the Tuesday group; waiting on 3 answers. Ask Ola about the two subs.' })]));
  if (action === 'rep') return U.show(i, reportScreen(i, c));
  if (action === 'cl') return U.show(i, checklistScreen(i, c));
  if (action === 'cmp') return U.show(i, compareScreen(i, c));
  if (action === 'cmpclear') { cmpState.delete(cmpKey(i, c)); return U.show(i, compareScreen(i, c)); }
  if (action === 'cmprole') {
    const st = cmpState.get(cmpKey(i, c)) ?? { role: null, uids: [] };
    st.role = i.values?.[0] === 'any' ? null : i.values?.[0] ?? null;
    cmpState.set(cmpKey(i, c), st);
    return U.show(i, compareScreen(i, c));
  }
  if (action === 'cmppick') {
    const st = cmpState.get(cmpKey(i, c)) ?? { role: null, uids: [] };
    const opts = cmpCandidates(i, c, st.role).map((a) => ({ value: a.uid }));
    const merged = U.mergePicks(i, i.customId, opts, st.uids);
    U.turnPage(i);
    st.uids = merged.slice(-4);
    cmpState.set(cmpKey(i, c), st);
    if (cmpState.size > 2000) cmpState.delete(cmpState.keys().next().value);
    return U.show(i, compareScreen(i, c, merged.length > 4 ? '-# Only 4 fit side by side: the last 4 you picked are shown.' : null));
  }
  if (action === 'cmpopen') return U.show(i, Manage().applicantScreen(i, c, i.values?.[0], null, { back: [`to:cmp:${c.id}`, 'Back to Compare', '⚖️', ButtonStyle.Secondary] }));
  const a = c.apps[a2];
  if (!a) return U.show(i, Manage().appsScreen(i, c, '⚠️ That application no longer exists.'));
  if (action === 'slt') {
    const on = toggleShortlist(c, a, i.user.id);
    store.save();
    return U.show(i, Manage().applicantScreen(i, c, a.uid, on ? '📌 Added to the shortlist (shared with the other managers; it\'s only a marker).' : 'Removed from the shortlist.'));
  }
  if (action === 'evl') return i.showModal(evalModal(c, a));
  return U.show(i, Manage().dashboard(i, c));
}
async function onModal(i, parts) {
  const [, , kind, cid, uid] = parts;
  const r = Manage().guard(i, cid);
  if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (kind === 'ho') {
    const text = U.text(i, 'text');
    if (!text) return U.show(i, handoverScreen(i, c, '⚠️ The note was empty.'));
    (c.handover ??= []).push({ at: Date.now(), by: i.user.id, text: U.fit(text, 600) });
    if (c.handover.length > 100) c.handover.splice(0, c.handover.length - 100);
    store.save();
    return U.show(i, handoverScreen(i, c, '🗒️ Saved for the other managers.'));
  }
  if (kind === 'evl') {
    const a = c.apps[uid];
    if (!a) return U.show(i, Manage().appsScreen(i, c, '⚠️ That application no longer exists.'));
    const crit = critOf(c);
    const note = saveEvaluation(c, a, i.user.id, Object.fromEntries(crit.map(([id]) => [id, U.text(i, id)])), crit);
    if (note) store.save();
    return U.show(i, Manage().applicantScreen(i, c, a.uid, note ? '📋 Evaluation saved (private to managers).' : 'Nothing was filled in, so nothing was saved.'));
  }
  return null;
}

module.exports = {
  onButton, onModal, returningOf, returningText, returningTeams, conflictsOf, conflictText, participation, evaluations, evalLines,
  shortlisted, toggleShortlist, saveEvaluation, CRITERIA, checklist, checklistScreen, compareScreen, reportScreen, handoverScreen,
  ROUTES: ['ho', 'honew', 'rep', 'cl', 'cmp', 'cmpclear', 'cmprole', 'cmppick', 'cmpopen', 'slt', 'evl'], MODAL_ROUTES: ['ho', 'evl'],
};
