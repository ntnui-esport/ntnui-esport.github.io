/* NTNUI E-Sport · Tryout Manager dashboard · Overview (adapts to the round's phase) and All games
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

const STAGES = [['setup', 'Set up'], ['open', 'Applications'], ['tryouts', 'Tryouts'], ['teams', 'Team formation'], ['published', 'Announced']];
/** Which phase the Overview shows: the round's stage, but "live" while a session runs and "before" with sessions ahead. */
function phaseOf(s) {
  if (s.sessions.some((x) => x.status === 'live')) return 'live';
  const st0 = s.round.stage;
  if (st0 === 'published') return 'after';
  if (st0 === 'teams') return 'after';
  if (st0 === 'tryouts') return s.sessions.some((x) => x.status === 'planned') ? 'before' : 'after';
  return st0 === 'setup' ? 'setup' : 'open';
}
const PHASE_LABEL = { setup: 'Getting ready', open: 'Applications phase', before: 'Before the tryouts', live: 'Tryouts running', after: 'After the tryouts' };
const big = (num, label, onClick, { hot = false, sub = null, tone = null } = {}) => h('button', { class: ['tile', 'big', hot && num ? 'hot' : null, tone], onclick: onClick, title: 'Open these' },
  h('div', { class: 'n num' }, String(num)), h('div', { class: 'l' }, label), sub ? h('div', { class: 'sub' }, sub) : null);
const toApps = (f) => () => go('applications', null, { f: f ?? '' });
const small = (num, label, f) => h('button', { class: 'stat', onclick: toApps(f), title: 'Show these applicants' }, h('b', { class: 'num' }, String(num)), h('span', null, label));

/** Waiting time of a checked-in player in a live session: since check-in or the end of their last game there. */
function waitOf(sess, uid) {
  if (!sess.checkedIn[uid]) return null;
  let since = sess.checkedIn[uid]; let played = 0;
  for (const g of sess.games) {
    if (g.status === 'cancelled') continue;
    const inIt = [0, 1].some((side) => Object.values(g.teams?.[side] ?? {}).includes(uid));
    if (!inIt) continue;
    if (g.status === 'published') return { playing: g.no, played };
    if (g.status === 'done') { played++; since = Math.max(since, g.doneAt ?? 0); }
  }
  return { since, ms: Date.now() - since, played };
}
/** Readiness of a planned session: numbers, roles and staff, so problems show before the day. */
function readiness(s, sess) {
  const inv = Object.entries(sess.invites).filter(([, v]) => !['replaced', 'cancelled'].includes(v.status));
  const by = (st0) => inv.filter(([, v]) => v.status === st0).map(([u]) => u);
  const confirmed = by('confirmed'); const pending = by('pending'); const resched = [...by('reschedule'), ...by('declined')];
  const lobby = s.game.teamSize * 2;
  const expected = confirmed.length + Math.round(pending.length * 0.5);
  const roleNeed = {};
  for (const sl of s.game.slots) if (sl.role) roleNeed[sl.role] = (roleNeed[sl.role] ?? 0) + 2; // two teams
  const roleHave = {};
  for (const u of confirmed) { const a = s.appMap[u]; if (!a) continue; for (const r of [a.primary, a.secondary]) if (r) roleHave[r] = (roleHave[r] ?? 0) + 1; }
  const missing = Object.entries(roleNeed).filter(([r, n]) => (roleHave[r] ?? 0) < n).map(([r, n]) => ({ role: r, have: roleHave[r] ?? 0, need: n }));
  const warns = [];
  if (confirmed.length < lobby) warns.push(`${confirmed.length} confirmed: one full lobby needs ${lobby}.`);
  if (missing.length) warns.push(`Few players for ${missing.map((m) => `${roleLabel(m.role)} (${m.have}/${m.need})`).join(', ')}.`);
  if (!sess.managers.length) warns.push('No manager assigned.');
  if (sess.capacity && confirmed.length > sess.capacity) warns.push(`More confirmed (${confirmed.length}) than the capacity (${sess.capacity}).`);
  if (pending.length && sess.start - Date.now() < 36 * 3_600_000) warns.push(`${plural(pending.length, 'invitation is', 'invitations are')} still unanswered.`);
  return { confirmed, pending, resched, expected, lobby, missing, warns, standby: sess.standby.length };
}
function roleBars(s, list) {
  const roles = s.game.roles;
  const main = Object.fromEntries(roles.map((r) => [r.id, 0])); const second = Object.fromEntries(roles.map((r) => [r.id, 0]));
  for (const a of list) { if (a.primary in main) main[a.primary]++; if (a.secondary in second) second[a.secondary]++; }
  const max = Math.max(1, ...roles.map((r) => main[r.id] + second[r.id]));
  return h('div', { class: 'rbars' }, roles.map((r) => h('button', { class: 'rbar', onclick: toApps(`role:${r.id}`), title: `${roleLabel(r.id)}: ${main[r.id]} main, ${second[r.id]} second` },
    h('span', { class: 'rl' }, roleIcon(s.round.game, r.id), r.label),
    h('span', { class: 'track' }, h('i', { class: 'm', style: `width:${(main[r.id] / max) * 100}%` }), h('i', { class: 's', style: `width:${(second[r.id] / max) * 100}%` })),
    h('span', { class: 'num small' }, `${main[r.id]}`, h('span', { class: 'dim' }, ` +${second[r.id]}`)))),
  h('div', { class: 'legend tiny dim' }, h('span', null, h('i', { class: 'm' }), 'main role'), h('span', null, h('i', { class: 's' }), 'second role')));
}
function myTasks(s) {
  const me = st.me.user?.id;
  const out = [];
  const mine = s.apps.filter((a) => a.reviewer === me && a.status === 'submitted');
  if (mine.length) out.push({ text: `${plural(mine.length, 'application', 'applications')} assigned to you for review`, go: () => go('applications', null, { f: 'st:mine' }) });
  const follow = s.apps.filter((a) => a.followUp && a.status !== 'withdrawn');
  if (follow.length) out.push({ text: `${plural(follow.length, 'applicant needs', 'applicants need')} follow-up`, go: () => go('applications', null, { f: 'st:follow' }) });
  for (const x of s.sessions) if (['planned', 'live'].includes(x.status) && x.managers.includes(me)) out.push({ text: `You manage ${sessionName(x)} · ${when(x.start)}`, go: () => go(x.status === 'live' ? 'games' : 'sessions', null, { s: x.id }) });
  for (const x of s.sessions) for (const g of x.games) if (['draft', 'published'].includes(g.status) && g.staff.includes(me)) out.push({ text: `You observe Game ${pad2(g.no)} (${sessionName(x)})`, go: () => go('games', String(g.no), { s: x.id }) });
  return out;
}
function viewOverview(s) {
  const n = s.counts;
  const phase = phaseOf(s);
  const si = STAGES.findIndex(([id]) => id === s.round.stage);
  const active = s.apps.filter((a) => a.status !== 'withdrawn');
  const lives = liveSessions();
  const focus = []; const panels = [];
  if (phase === 'setup' || phase === 'open') {
    focus.push(big(n.review, 'Awaiting review', toApps('st:review'), { hot: true }), big(n.changed, 'Updated since review', toApps('st:changed'), { hot: true }), big(n.toInvite, 'Awaiting invitation', toApps('st:toinvite'), { hot: true }),
      big(active.filter((a) => !a.reviewer && a.status === 'submitted').length, 'No reviewer yet', toApps('st:noreviewer')));
    panels.push(h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Role distribution'), h('span', { class: 'muted small' }, `${active.length} active applicants`)), roleBars(s, active)));
  }
  if (phase === 'before') {
    const next = s.sessions.filter((x) => x.status === 'planned');
    const all = next.map((x) => ({ x, r: readiness(s, x) }));
    focus.push(big(n.pending, 'Unanswered invitations', toApps('st:invited'), { hot: true }), big(n.confirmed, 'Confirmed', toApps('st:confirmed')), big(n.reschedule, 'Can\'t make it', toApps('st:reschedule'), { hot: true }), big(n.toInvite, 'Still to invite', toApps('st:toinvite'), { hot: true }));
    panels.push(h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Session readiness')),
      h('div', { class: 'list' }, all.map(({ x, r }) => h('div', { class: 'it ready', role: 'button', tabindex: 0, onclick: () => go('sessions', null, { s: x.id }), onkeydown: (e) => { if (e.key === 'Enter') go('sessions', null, { s: x.id }); } },
        h('span', { class: ['lv', r.warns.length ? 'warn' : 'ok'] }),
        h('div', { class: 'grow' }, h('b', null, sessionName(x)), h('span', { class: 'dim small' }, ` · ${when(x.start)}`),
          h('div', { class: 'small' }, `${r.confirmed.length} confirmed · ${r.pending.length} unanswered · ${r.resched.length} can't make it · expect about ${r.expected}${x.capacity ? ` of ${x.capacity}` : ''}${r.standby ? ` · ${r.standby} on standby` : ''}`),
          h('div', { class: 'small' }, x.managers.length ? `Managers: ${x.managers.map(nameOf).join(', ')}` : h('span', { class: 'warnc' }, 'No manager assigned')),
          r.warns.length ? h('div', { class: 'warnc small' }, r.warns.join(' ')) : h('div', { class: 'good small' }, 'Looks ready.')),
        icon('chevR'))))),
    h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Role distribution'), h('span', { class: 'muted small' }, 'confirmed players')), roleBars(s, active.filter((a) => a.invite?.current && a.invite.status === 'confirmed'))));
  }
  if (phase === 'live') {
    for (const x of lives) {
      const ci = Object.keys(x.checkedIn);
      const waits = ci.map((u) => ({ u, w: waitOf(x, u) })).filter((y) => y.w && !y.w.playing && !x.away[y.u]);
      const long = waits.filter((y) => y.w.ms > 25 * 60_000);
      const first = waits.filter((y) => y.w.played === 0 && !s.appMap[y.u]?.trials.done);
      const running = x.games.filter((g) => g.status === 'published').length;
      const drafts = x.games.filter((g) => g.status === 'draft').length;
      const notin = Object.entries(x.invites).filter(([u, v]) => v.status === 'confirmed' && !x.checkedIn[u]).length;
      focus.push(big(ci.length, `Checked in · ${sessionName(x)}`, () => go('games', null, { s: x.id }), { sub: `${notin} confirmed not here yet` }),
        big(running, 'Games running', () => go('games', null, { s: x.id }), { sub: drafts ? `${drafts} being prepared` : null }),
        big(first.length, 'Waiting for a first game', () => go('games', null, { s: x.id }), { hot: true }),
        big(long.length, 'Waiting over 25 min', () => go('games', null, { s: x.id }), { hot: true }));
      if (long.length || first.length) panels.push(h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, `Waiting longest · ${sessionName(x)}`)),
        h('div', { class: 'list' }, waits.sort((p, q) => q.w.ms - p.w.ms).slice(0, 8).map((y) => h('div', { class: 'it small' }, h('span', { class: ['lv', y.w.ms > 25 * 60_000 ? 'warn' : 'ok'] }), h('div', { class: 'grow' }, personLink(y.u)), h('span', { class: 'dim' }, `${dur(y.w.ms)} · ${plural(y.w.played, 'game', 'games')}`))))));
    }
  }
  if (phase === 'after') {
    const played = active.filter((a) => a.trials.done > 0);
    const noEval = played.filter((a) => !a.notes);
    const notDone = played.filter((a) => !a.evalDone);
    const blocking = s.teams.filter((t) => t.issues.some((x) => x.level === 'block')).length;
    const approved = s.teams.filter((t) => t.approved).length;
    focus.push(big(noEval.length, 'Played, no observation yet', () => go('evaluations'), { hot: true }), big(n.awaitingPlacement, 'Not on a team', toApps('st:unassigned'), { hot: true }),
      big(blocking, 'Teams needing attention', () => go('teams'), { hot: true }), big(`${approved}/${s.teams.length}`, 'Teams approved', () => go(isAdmin() ? 'announcement' : 'teams'), { sub: s.round.publishedAt ? `Announced ${day(s.round.publishedAt)}` : s.round.preflight?.at ? `Last check ${ago(s.round.preflight.at)}` : 'Not checked yet' }));
    panels.push(h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Evaluations')),
      h('p', { class: 'small' }, `${played.length - noEval.length} of ${played.length} players who played have an observation. ${notDone.length ? `${notDone.length} not marked "evaluation completed".` : 'All marked completed.'}`),
      noEval.length ? h('div', { class: 'chips' }, noEval.slice(0, 18).map((a) => personLink(a.uid, a.name, noEval.map((x) => x.uid)))) : null));
  }
  const tasks = myTasks(s);
  const problems = [];
  for (const x of s.sessions) {
    for (const p of x.problems) problems.push(`${sessionName(x)}: ${p}`);
    if (x.event?.error) problems.push(`${sessionName(x)}: Discord event: ${x.event.error}`);
    if (x.status === 'live' && (!x.channels.text || !x.channels.waiting)) problems.push(`${sessionName(x)} is live but a channel is missing: press Repair channels in Live Tryouts.`);
    const failed = Object.values(x.invites).filter((v) => ['pending', 'confirmed'].includes(v.status) && v.dm === 'failed').length;
    if (failed) problems.push(`${sessionName(x)}: ${plural(failed, 'invitation', 'invitations')} couldn't be sent by DM (they still see it in My Application).`);
  }
  for (const e of s.publication?.errors ?? []) problems.push(`Publishing: ${e}`);
  for (const t of s.teams) if (t.error) problems.push(`${t.name}: ${t.error}`);
  const upcoming = [];
  for (const x of s.sessions) if (['planned', 'live'].includes(x.status)) upcoming.push({ at: x.start, text: `${x.status === 'live' ? 'LIVE · ' : ''}${sessionName(x)}`, go: () => go(x.status === 'live' ? 'games' : 'sessions', null, { s: x.id }) });
  if (s.round.deadline && s.round.deadline > Date.now()) upcoming.push({ at: s.round.deadline, text: 'Application deadline', go: () => go('settings') });
  if (s.round.tryoutAt && s.round.tryoutAt > Date.now() && !s.sessions.length) upcoming.push({ at: s.round.tryoutAt, text: 'Tryout day (no session yet)', go: () => go('sessions') });
  if (s.round.announceAt && s.round.announceAt > Date.now()) upcoming.push({ at: s.round.announceAt, text: 'Teams announced (planned)', go: () => go(isAdmin() ? 'announcement' : 'teams') });
  upcoming.sort((a, b) => a.at - b.at);
  const listCard = (title, items, emptyText, extra = null) => h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, title), extra),
    items.length ? h('div', { class: 'list todo' }, items.map((x) => h('div', { class: 'it', role: x.go ? 'button' : null, tabindex: x.go ? 0 : null, onclick: () => x.go?.(), onkeydown: (e) => { if (e.key === 'Enter') x.go?.(); } },
      h('span', { class: ['lv', x.level ?? 'info'] }), h('div', { class: 'grow' }, x.text), x.at ? h('span', { class: 'dim small nowrap' }, when(x.at)) : null, x.go ? icon('chevR') : null))) : h('div', { class: 'muted small' }, emptyText));
  return h('div', null,
    h('div', { class: 'head' }, gameIcon(s.round.game, 34), h('div', null, h('h1', null, s.round.name), h('div', { class: 'muted small' }, `${s.game.name} · ${s.round.tracks.map(trackShort).join(' + ')} teams${s.round.deadline ? ` · deadline ${when(s.round.deadline)}` : ''}`)), h('div', { class: 'grow' }),
      lives.length ? h('button', { class: 'btn go', onclick: () => go('games', null, { s: lives[0].id }) }, h('span', { class: 'dot live' }), `${sessionName(lives[0])} is live: open the control room`) : null),
    h('div', { class: 'stages', 'aria-label': 'Round stage' }, STAGES.map(([id, label], k) => [k ? h('span', { class: 'bar' }) : null, h('span', { class: ['st', k < si ? 'done' : k === si ? 'now' : null] }, h('b', null, k < si ? icon('check') : String(k + 1)), label)])),
    h('div', { class: 'phase' }, h('span', { class: 'pill cool' }, PHASE_LABEL[phase]), h('span', { class: 'muted small' }, 'The Overview shows what matters in this phase. Every number opens the people behind it.')),
    focus.length ? h('div', { class: 'tiles focus' }, focus) : null,
    h('div', { class: 'stats', 'aria-label': 'All numbers' },
      small(n.total, 'applicants', ''), small(n.competitive, 'competitive', 'tr:competitive'), small(n.community, 'community', 'tr:community'), small(n.both, 'open to both', 'tr:both'),
      small(n.review, 'awaiting review', 'st:review'), small(n.pending, 'unanswered', 'st:invited'), small(n.confirmed, 'confirmed', 'st:confirmed'), small(n.noGames ?? 0, 'no trial game', 'st:notrial'),
      small(n.awaitingPlacement, 'not on a team', 'st:unassigned'), small(n.dmFailed, 'closed DMs', 'st:dmfail'), small(n.decisionPending, 'decision pending', 'st:pending'), small(n.withdrawn ?? 0, 'withdrawn', 'st:withdrawn')),
    h('div', { class: 'grid g2' },
      h('div', { class: 'grid' },
        tasks.length ? listCard('Your tasks', tasks, '') : null,
        listCard('Next steps', s.attention.map((x) => ({ text: x.text, level: x.level, go: x.go ? () => goTarget(x.go) : null })), 'Nothing needs you right now.'),
        panels),
      h('div', { class: 'grid' },
        problems.length ? h('div', { class: 'card bad' }, h('div', { class: 'ch' }, h('h2', null, 'Problems'), h('span', { class: 'badge' }, String(problems.length))), h('div', { class: 'list' }, problems.slice(0, 8).map((p) => h('div', { class: 'it small' }, h('span', { class: 'lv block' }), h('div', { class: 'grow' }, p))))) : null,
        listCard('Coming up', upcoming.slice(0, 6).map((u) => ({ text: u.text, at: u.at, go: u.go })), 'No upcoming sessions or deadlines.'),
        h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Handover'), h('span', { class: 'muted small' }, 'notes for the other managers')),
          h('div', { class: 'toolbar', style: 'margin-bottom:8px' }, field('handover', { placeholder: 'e.g. "I checked the mid laners, Sam takes the rest"', style: 'flex:1', maxlength: 600, 'aria-label': 'Handover note', onkeydown: (e) => { if (e.key === 'Enter') saveHandover(); } }), h('button', { class: 'btn', w: true, onclick: saveHandover }, 'Add')),
          s.handover.length ? h('div', { class: 'list' }, [...s.handover].reverse().slice(0, 6).map((x) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, x.text, h('div', { class: 'dim tiny' }, `${nameOf(x.by)} · ${ago(x.at)}`))))) : h('div', { class: 'muted small' }, 'No notes yet.')),
        h('details', { class: 'card fold', open: LS.get('ovLog', false) || null, onToggle: (e) => LS.set('ovLog', e.currentTarget.open) }, h('summary', null, h('h2', null, 'Recent activity'), h('span', { class: 'muted small' }, 'Discord and website')),
          h('div', { class: 'list', style: 'max-height:280px;overflow:auto', 'data-scroll': 'log' }, s.log.slice(0, 25).map((l) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, h('b', null, nameOf(l.by)), ' ', l.text), h('span', { class: 'dim tiny nowrap' }, ago(l.at)))))))));
}
async function saveHandover() {
  const text = draft('handover').trim();
  if (!text) return;
  const r = await act('handover', { text }, { ok: 'Note added.' });
  if (r && !r.failed) { clearDraft('handover'); render(); }
}
function goTarget(target) {
  const [v, qs] = target.split('?');
  go(v, null, qs ? Object.fromEntries(new URLSearchParams(qs)) : null);
}

// ── all games (Recruitment Admins and the board) ──
function viewAllGames() {
  const a = st.all;
  if (!isAdmin()) return emptyState({ ic: 'lock', title: 'For Recruitment Admins', text: 'The all-games overview is for Recruitment Admins and the board.' });
  if (!a) return loadingState('Loading every round…');
  if (a.error) return errorState(a.error, loadAll);
  const rounds = a.rounds.filter((r) => !r.test || st.ui.allTest);
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'All games'), h('span', { class: 'muted' }, `${rounds.length} ${rounds.length === 1 ? 'round' : 'rounds'}`), h('div', { class: 'grow' }),
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: Boolean(st.ui.allTest), onchange: (e) => { st.ui.allTest = e.target.checked; render(); } }), 'Show test rounds'),
      h('button', { class: 'btn', onclick: loadAll }, ib('refresh', 'Refresh'))),
    rounds.length ? h('div', { class: 'tablewrap' }, h('table', { class: 't cross' },
      h('thead', null, h('tr', null, ['Round', 'Phase', 'Applicants', 'To review', 'Unanswered', 'Confirmed', 'Live now', 'Next session', 'Not on a team', 'Teams', 'Needs attention'].map((x) => h('th', { class: 'nosort' }, x)))),
      h('tbody', null, rounds.map((r) => h('tr', { tabindex: 0, onclick: () => { location.hash = href('overview', null, null, r.id); }, onkeydown: (e) => { if (e.key === 'Enter') location.hash = href('overview', null, null, r.id); } },
        h('td', null, h('div', { class: 'nm' }, gameIcon(r.game, 18), ' ', r.name, r.test ? h('span', { class: 'pill quiet sm' }, 'test') : null), h('div', { class: 'sub' }, r.gameName)),
        h('td', null, h('span', { class: 'pill' }, STAGES.find(([id]) => id === r.stage)?.[1] ?? r.statusLabel)),
        h('td', { class: 'num' }, String(r.counts.total)), h('td', { class: ['num', r.counts.review ? 'warnc' : null] }, String(r.counts.review)), h('td', { class: 'num' }, String(r.counts.pending)), h('td', { class: 'num' }, String(r.counts.confirmed)),
        h('td', null, r.live.length ? r.live.map((x) => h('span', { class: 'pill good sm' }, `#${x.no}: ${x.checkedIn} in, ${x.running} running`)) : h('span', { class: 'dim' }, '—')),
        h('td', { class: 'small' }, r.next ? when(r.next.start) : h('span', { class: 'dim' }, '—')),
        h('td', { class: 'num' }, String(r.counts.awaitingPlacement)),
        h('td', { class: 'small' }, r.teams ? `${r.approved}/${r.teams} approved${r.blocking ? ` · ${r.blocking} blocking` : ''}` : h('span', { class: 'dim' }, '—')),
        h('td', { class: 'small wrap' }, r.attention.length ? r.attention.slice(0, 2).map((x) => h('div', { class: x.level === 'block' ? 'badc' : x.level === 'warn' ? 'warnc' : null }, x.text)) : h('span', { class: 'good' }, 'Nothing')))))))
      : emptyState({ ic: 'grid', title: 'No rounds', text: 'There are no recruitment rounds yet.', actions: h('a', { class: 'btn pri', href: href('admin') }, ib('plus', 'Create a round')) }));
}
