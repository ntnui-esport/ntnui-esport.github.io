/* NTNUI E-Sport · Tryout Manager dashboard · Applications
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ════════════════════════ APPLICATIONS ════════════════════════
const FILTERS = {
  st: [['review', 'Awaiting review'], ['reviewed', 'Reviewed'], ['changed', 'Updated since review'], ['toinvite', 'Awaiting invitation'], ['invited', 'Invited, not answered'], ['confirmed', 'Confirmed for a tryout'],
    ['reschedule', 'Can\'t make it'], ['checkedin', 'Checked in / attended'], ['notcheckedin', 'Confirmed, not checked in (live)'], ['notrial', 'No trial game yet'], ['dmfail', 'Closed DMs'], ['clash', 'Clashes with another tryout'],
    ['mine', 'Assigned to me for review'], ['noreviewer', 'No reviewer yet'], ['follow', 'Needs follow-up'], ['reserve', 'Reserve / waitlist'], ['evaldone', 'Evaluation completed'],
    ['direct', 'Direct Community candidate'], ['short', 'Shortlisted'], ['evald', 'Has an evaluation'], ['pending', 'Decision pending'], ['returning', 'Returning player'], ['unassigned', 'Not on a team'], ['placed', 'On a team'], ['withdrawn', 'Withdrawn']],
};
const STF = {
  review: (a) => a.status === 'submitted', mine: (a) => a.reviewer === st.me?.user?.id && a.status === 'submitted', noreviewer: (a) => !a.reviewer && a.status === 'submitted',
  follow: (a) => Boolean(a.followUp), reserve: (a) => Boolean(a.reserve), evaldone: (a) => Boolean(a.evalDone), reviewed: (a) => a.status === 'reviewed', changed: (a) => Boolean(a.changed), direct: (a) => a.flags.direct, short: (a) => a.flags.shortlist, evald: (a) => a.evals > 0,
  invited: (a) => a.invite?.current && a.invite.status === 'pending', confirmed: (a) => a.invite?.current && a.invite.status === 'confirmed', reschedule: (a) => a.invite?.current && a.invite.status === 'reschedule',
  dmfail: (a) => a.invite?.current && ['pending', 'confirmed'].includes(a.invite.status) && a.invite.dm === 'failed', pending: (a) => a.flags.decision === 'pending' || a.outcome === 'pending' || a.flags.rec === 'further',
  returning: (a) => Boolean(a.returning), withdrawn: (a) => a.status === 'withdrawn', unassigned: (a) => !a.team && a.status !== 'withdrawn', placed: (a) => Boolean(a.team), clash: (a) => a.clash.length > 0,
  toinvite: (a) => a.status === 'reviewed' && a.track !== 'community' && !a.flags.direct && !(a.invite?.current) && a.trials.done + a.trials.planned === 0,
  checkedin: (a) => a.checkedIn.length > 0, notrial: (a) => a.checkedIn.length > 0 && a.trials.done + a.trials.planned === 0,
  notcheckedin: (a) => { const s = liveSession(); return Boolean(s && s.invites[a.uid]?.status === 'confirmed' && !s.checkedIn[a.uid]); },
};
function filterLabel(f) {
  const [k, v] = f.split(':');
  const s = st.snap;
  if (k === 'st') return FILTERS.st.find((x) => x[0] === v)?.[1] ?? v;
  if (k === 'tr') return `Applied: ${trackShort(v)}`;
  if (k === 'role') return `Role: ${roleLabel(v)}`;
  if (k === 'r1') return `Main role: ${roleLabel(v)}`;
  if (k === 'r2') return `Second role: ${roleLabel(v)}`;
  if (k === 'cur') return `Current rank ${s.game.rankBands.find((b) => String(b.min) === v)?.label ?? v}+`;
  if (k === 'peak') return `Peak rank ${s.game.rankBands.find((b) => String(b.min) === v)?.label ?? v}+`;
  if (k === 'rv') return v === 'none' ? 'No reviewer' : `Reviewer: ${nameOf(v)}`;
  if (k === 'rec') return v === 'none' ? 'No recommendation' : recLabel(v);
  if (k === 'com') return commitText(v);
  if (k === 'day') return `Free on ${DAYS.find((d) => d[0] === v)?.[1] ?? v}`;
  if (k === 'team') return v === 'none' ? 'Not on a team' : `Team: ${s.teamMap[v]?.name ?? '?'}`;
  if (k === 'sess') return `Invited to Session #${s.sessionMap[v]?.no ?? '?'}`;
  if (k === 'rank') return `Current rank ${s.game.rankBands.find((b) => String(b.min) === v)?.label ?? v}+`;
  return f;
}
function matches(a, f) {
  const [k, v] = f.split(':');
  if (k === 'st') return STF[v] ? STF[v](a) : true;
  if (k === 'tr') return a.track === v;
  if (k === 'role') return a.primary === v || a.secondary === v;
  if (k === 'r1') return a.primary === v;
  if (k === 'r2') return a.secondary === v;
  if (k === 'cur' || k === 'rank') return rankScore(rankOf(a, 'cur')) >= Number(v); // "rank:" (older links) = current
  if (k === 'peak') return rankScore(rankOf(a, 'peak')) >= Number(v);
  if (k === 'rv') return v === 'none' ? !a.reviewer : a.reviewer === v;
  if (k === 'rec') return (a.flags.rec ?? 'none') === v;
  if (k === 'com') return a.commitment === v;
  if (k === 'day') return a.days.includes(v);
  if (k === 'team') return v === 'none' ? !a.team : a.team === v;
  if (k === 'sess') return st.snap.sessionMap[v]?.invites[a.uid] && !['replaced', 'cancelled'].includes(st.snap.sessionMap[v].invites[a.uid].status);
  return true;
}
// Column, sort and saved-view choices are kept per game (a preference); FILTERS are kept per round, so switching to
// another round never shows it through the last round's filters (2.3 fix).
const gameKey = () => st.snap?.round.game ?? 'x';
const roundKey = () => st.cid ?? 'x';
function appFilters() { if (!st.ui.filters) st.ui.filters = LS.get(`filters:${roundKey()}`, []); return st.ui.filters; }
function setFilters(list) { st.ui.filters = [...new Set(list)]; LS.set(`filters:${roundKey()}`, st.ui.filters); render(); }
function applyQueryFilter(f) { st.ui.appliedF = f; st.ui.filters = f ? f.split(',').filter(Boolean) : []; LS.set(`filters:${roundKey()}`, st.ui.filters); }
// Presets: one press sets the columns, filters and sort for a job.
const PRESETS = {
  review: { label: 'Review', ic: 'check', cols: ['name', 'account', 'track', 'current', 'peak', 'roles', 'experience', 'reviewer', 'stage', 'submitted'], filters: ['st:review'], sort: [['submitted', 1]] },
  scheduling: { label: 'Scheduling', ic: 'calendar', cols: ['name', 'track', 'roles', 'days', 'commitment', 'stage', 'invite', 'attendance'], filters: ['st:toinvite'], sort: [['roles', 1]] },
  evaluation: { label: 'Evaluation', ic: 'evals', cols: ['name', 'current', 'roles', 'attendance', 'trials', 'notes', 'rec', 'evaldone'], filters: ['st:checkedin'], sort: [['trials', -1]] },
  placement: { label: 'Team Placement', ic: 'teams', cols: ['name', 'track', 'current', 'peak', 'roles', 'days', 'commitment', 'rec', 'returning', 'team', 'reserve'], filters: ['st:unassigned'], sort: [['current', -1]] },
};
function applyPreset(id) {
  const p = PRESETS[id]; if (!p) return;
  LS.set(`cols:${gameKey()}`, p.cols); LS.set(`sort:${gameKey()}`, p.sort); LS.set(`preset:${gameKey()}`, id);
  setFilters(p.filters);
}
const QUICK = [['st:review', 'Awaiting review'], ['st:mine', 'Mine to review'], ['st:changed', 'Updated'], ['st:toinvite', 'To invite'], ['st:invited', 'Unanswered'], ['st:follow', 'Follow-up'], ['st:returning', 'Returning'], ['st:unassigned', 'Not on a team']];
function appSort() { return LS.get(`sort:${gameKey()}`, [['submitted', -1]]); }
const COLS = [
  { id: 'name', label: 'Applicant', sort: (a) => (a.name ?? '').toLowerCase(), cell: (a) => h('td', null, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? h('span', { class: 'mk', title: 'Shortlisted' }, icon('pin')) : null, a.returning ? h('span', { class: 'pill cool sm', title: `Returning player: ${a.returning.team}` }, 'returning') : null, a.fake ? h('span', { class: 'pill quiet sm' }, 'test') : null), h('div', { class: 'sub' }, a.username ? `@${a.username}` : '')), always: true },
  { id: 'account', label: 'Game account', sort: (a) => (a.ign ?? '').toLowerCase(), cell: (a) => h('td', null, a.ign ?? '—', a.links.slice(0, 2).map((l) => [' ', h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', onclick: (e) => e.stopPropagation(), class: 'small' }, l.label)])) },
  { id: 'track', label: 'Applied for', sort: (a) => a.track, cell: (a) => h('td', null, trackPill(a.track)) },
  { id: 'current', label: 'Current rank', sort: (a) => rankScore(a.current), cell: (a) => h('td', null, rankCell(a.current)), desc: true },
  { id: 'peak', label: 'Peak', sort: (a) => rankScore(a.peak), cell: (a) => h('td', null, rankCell(a.peak)), desc: true },
  { id: 'roles', label: 'Roles', sort: (a) => a.primary ?? '', cell: (a) => h('td', null, rolesCell(a)) },
  { id: 'experience', label: 'Experience', sort: (a) => (a.experience ?? '').length, cell: (a) => h('td', { class: 'small clip', title: a.experience ?? '' }, a.experience ? a.experience.slice(0, 80) : h('span', { class: 'dim' }, '—')) },
  { id: 'reviewer', label: 'Reviewer', sort: (a) => (a.reviewer ? nameOf(a.reviewer) : '~'), cell: (a) => h('td', { class: 'small' }, a.reviewer ? (a.reviewer === st.me?.user?.id ? h('b', null, 'You') : nameOf(a.reviewer)) : h('span', { class: 'dim' }, '—')) },
  { id: 'follow', label: 'Follow-up', sort: (a) => (a.followUp ? 1 : 0), cell: (a) => h('td', { class: 'small clip', title: a.followUp?.text ?? '' }, a.followUp ? h('span', { class: 'warnc' }, icon('flag'), ' ', a.followUp.text.slice(0, 40)) : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'reserve', label: 'Reserve', sort: (a) => (a.reserve ? 1 : 0), cell: (a) => h('td', { class: 'small' }, a.reserve ? h('span', { class: 'pill' }, 'reserve') : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'evaldone', label: 'Evaluated', sort: (a) => (a.evalDone ? 1 : 0), cell: (a) => h('td', { class: 'small' }, a.evalDone ? h('span', { class: 'good' }, icon('check'), ' done') : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'days', label: 'Free days', sort: (a) => a.days.length, cell: (a) => h('td', null, daysCell(a.days)), desc: true },
  { id: 'commitment', label: 'Commitment', sort: (a) => a.commitment ?? '', cell: (a) => h('td', { class: 'small' }, commitText(a.commitment)) },
  { id: 'stage', label: 'Status', sort: (a) => a.stage.id, cell: (a) => h('td', null, stagePill(a), a.changed ? h('span', { class: 'pill warn', style: 'margin-left:4px', title: `Changed: ${a.changed.fields.join(', ')}` }, 'updated') : null) },
  { id: 'invite', label: 'Invitation', sort: (a) => a.invite?.no ?? 0, cell: (a) => h('td', { class: 'small' }, a.invite ? [`#${a.invite.no} ${a.invite.status}`, a.invite.dm === 'failed' ? h('span', { class: 'badc mk', title: 'Closed DMs: they see it in My Application' }, icon('mail')) : null, a.clash.length ? h('span', { class: 'warnc mk', title: `Clash: ${a.clash.join(', ')}` }, icon('alert')) : null] : h('span', { class: 'dim' }, '—')) },
  { id: 'attendance', label: 'Attended', sort: (a) => a.checkedIn.length, cell: (a) => h('td', { class: 'num' }, a.checkedIn.length ? String(a.checkedIn.length) : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'trials', label: 'Trial games', sort: (a) => a.trials.done + a.trials.planned / 10, cell: (a) => h('td', { class: 'num' }, `${a.trials.done}`, a.trials.planned ? h('span', { class: 'dim' }, ` +${a.trials.planned}`) : null) },
  { id: 'rec', label: 'Recommendation', sort: (a) => a.flags.rec ?? '', cell: (a) => h('td', { class: 'small' }, a.flags.rec ? recLabel(a.flags.rec) : h('span', { class: 'dim' }, '—'), a.flags.direct ? h('span', { class: 'pill cool', style: 'margin-left:4px' }, 'direct') : null) },
  { id: 'team', label: 'Team', sort: (a) => st.snap.teamMap[a.team]?.name ?? '', cell: (a) => h('td', { class: 'small' }, a.team ? st.snap.teamMap[a.team]?.name : h('span', { class: 'dim' }, '—')) },
  { id: 'notes', label: 'Notes', sort: (a) => a.notes, cell: (a) => h('td', { class: 'num' }, a.notes ? `${a.notes}${a.evals ? ` · ${a.evals} eval` : ''}` : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'returning', label: 'Returning', sort: (a) => (a.returning ? 1 : 0), cell: (a) => h('td', { class: 'small' }, a.returning ? `${a.returning.team} (${a.returning.answer ?? '?'})` : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'submitted', label: 'Applied', sort: (a) => a.submittedAt ?? 0, cell: (a) => h('td', { class: 'small muted' }, ago(a.submittedAt)), desc: true },
  { id: 'updated', label: 'Updated', sort: (a) => a.updatedAt ?? 0, cell: (a) => h('td', { class: 'small muted' }, ago(a.updatedAt)), desc: true },
];
const DEFAULT_COLS = ['name', 'account', 'track', 'current', 'peak', 'roles', 'days', 'stage', 'invite', 'trials', 'rec', 'team', 'notes'];
function visibleCols() { const v = LS.get(`cols:${gameKey()}`, DEFAULT_COLS); return COLS.filter((c) => c.always || v.includes(c.id)); }
function filteredApps() {
  const s = st.snap; const f = appFilters();
  const q = draft('q-apps').trim().toLowerCase();
  const showWithdrawn = f.includes('st:withdrawn');
  let list = s.apps.filter((a) => (showWithdrawn || a.status !== 'withdrawn'));
  // filters of the same kind are "any of", different kinds "all of"
  const groups = {};
  for (const x of f) (groups[x.split(':')[0]] ??= []).push(x);
  list = list.filter((a) => Object.values(groups).every((g) => g.some((x) => matches(a, x))));
  if (q) list = list.filter((a) => [a.name, a.username, a.ign, a.experience, a.extra, rolesText(a)].some((x) => String(x ?? '').toLowerCase().includes(q)));
  const sorts = appSort();
  const colOf = Object.fromEntries(COLS.map((c) => [c.id, c]));
  list.sort((a, b) => {
    for (const [id, dir] of sorts) {
      const c = colOf[id]; if (!c) continue;
      const x = c.sort(a); const y = c.sort(b);
      if (x < y) return -1 * dir; if (x > y) return 1 * dir;
    }
    return (a.name ?? '').localeCompare(b.name ?? '');
  });
  return list;
}
function sortBy(id, multi) {
  const col = COLS.find((c) => c.id === id);
  let s = appSort();
  const cur = s.find((x) => x[0] === id);
  if (multi) {
    if (cur) cur[1] = -cur[1]; else s.push([id, col.desc ? -1 : 1]);
  } else s = [[id, cur && s[0][0] === id ? -cur[1] : col.desc ? -1 : 1]];
  LS.set(`sort:${gameKey()}`, s.slice(0, 4));
  render();
}
function exportUrl({ internal = false, uids = null } = {}) {
  const p = new URLSearchParams({ scope: internal ? 'internal' : 'all', t: st.me.csrf });
  if (uids) { p.set('pick', 'list'); p.set('uids', uids.join(',')); } // a list (even an empty one) is exactly that list
  return `${API}/rounds/${encodeURIComponent(st.cid)}/export.csv?${p}`;
}
function viewApplications(s) {
  const list = filteredApps();
  const cols = visibleCols();
  const sorts = appSort();
  const sel = st.ui.sel;
  for (const u of [...sel]) if (!s.appMap[u]) sel.delete(u);
  const shown = new Set(list.map((a) => a.uid));
  const hidden = [...sel].filter((u) => !shown.has(u));
  const allSel = list.length > 0 && list.every((a) => sel.has(a.uid));
  const f = appFilters();
  const saved = LS.get(`saved:${gameKey()}`, []);
  const density = LS.get('density', 'normal');
  const preset = LS.get(`preset:${gameKey()}`, null);
  const showRoles = LS.get('appsRoles', false);
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Applications'), h('span', { class: 'muted' }, `${list.length} of ${s.apps.filter((a) => a.status !== 'withdrawn').length}`), h('div', { class: 'grow' }),
      h('div', { class: 'toolbar' },
        field('q-apps', { type: 'search', placeholder: 'Search name, account, notes…', title: 'Press / to search', 'aria-label': 'Search applicants', class: 'search', oninput2: () => render() }),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, filterMenu) }, ib('filter', 'Filters'), f.length ? h('span', { class: 'badge' }, String(f.length)) : null),
        h('button', { class: 'btn', 'data-pop': 1, tip: 'Columns and row density', onclick: (e) => openPop(e.currentTarget, columnMenu) }, ib('columns', 'Columns')),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => savedMenu(saved)) }, ib('star', 'Views')),
        h('button', { class: ['btn', showRoles ? 'on' : null], tip: 'Role distribution of the applicants shown', 'aria-pressed': String(showRoles), onclick: () => { LS.set('appsRoles', !showRoles); render(); } }, ib('users', 'Roles')),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => exportMenu(list)) }, ib('download', 'Export')))),
    h('div', { class: 'presets', role: 'group', 'aria-label': 'Presets' }, h('span', { class: 'muted small' }, 'Preset:'),
      Object.entries(PRESETS).map(([id, p]) => h('button', { class: ['btn', 'sm', preset === id ? 'on' : null], onclick: () => applyPreset(id), tip: `Columns, filters and sort for ${p.label.toLowerCase()}` }, ib(p.ic, p.label))),
      h('span', { class: 'vsep' }),
      QUICK.map(([k, l]) => { const on = f.includes(k); const nq = s.apps.filter((a) => a.status !== 'withdrawn' && matches(a, k)).length; return h('button', { class: ['qf', on ? 'on' : null], 'aria-pressed': String(on), onclick: () => setFilters(on ? f.filter((x) => x !== k) : [...f.filter((x) => !x.startsWith('st:') || QUICK.every(([q]) => q !== x)), k]) }, l, h('i', null, String(nq))); })),
    f.length || sorts.length > 1 ? h('div', { class: 'chips', style: 'margin-bottom:10px' },
      f.map((x) => h('span', { class: 'fchip' }, filterLabel(x), h('button', { 'aria-label': `Remove filter ${filterLabel(x)}`, onclick: () => setFilters(f.filter((y) => y !== x)) }, icon('x')))),
      f.length ? h('button', { class: 'btn ghost sm', onclick: () => setFilters([]) }, 'Clear filters') : null,
      sorts.length > 1 ? h('span', { class: 'muted small' }, `Sorted by ${sorts.map(([id, d]) => `${COLS.find((c) => c.id === id)?.label} ${d > 0 ? '↑' : '↓'}`).join(', then ')}`) : null) : null,
    showRoles ? h('div', { class: 'card', style: 'margin-bottom:10px' }, h('div', { class: 'ch' }, h('h2', null, 'Roles of the applicants shown'), h('span', { class: 'muted small' }, 'click a role to filter by it')), roleBars(s, list)) : null,
    bulkBar(s, [...sel], hidden),
    h('div', { class: 'tablewrap', 'data-scroll': 'apps-table' },
      h('table', { class: ['t', `d-${density}`] },
        h('thead', null, h('tr', null,
          h('th', { class: 'cb' }, h('input', { type: 'checkbox', 'aria-label': 'Select all shown', checked: allSel, onchange: (e) => { for (const a of list) e.target.checked ? sel.add(a.uid) : sel.delete(a.uid); render(); } })),
          cols.map((c) => {
            const k = sorts.findIndex((x) => x[0] === c.id);
            return h('th', { scope: 'col', tabindex: 0, title: 'Click to sort · Shift+click to add a second sort', 'aria-sort': k === 0 ? (sorts[0][1] > 0 ? 'ascending' : 'descending') : null, onclick: (e) => sortBy(c.id, e.shiftKey), onkeydown: (e) => { if (e.key === 'Enter') sortBy(c.id, e.shiftKey); } }, c.label, k >= 0 ? h('span', { class: 'si' }, `${sorts[k][1] > 0 ? '▲' : '▼'}${sorts.length > 1 ? k + 1 : ''}`) : null);
          }))),
        h('tbody', null, list.length ? list.map((a) => h('tr', { class: [sel.has(a.uid) ? 'sel' : null, st.arg === a.uid ? 'open' : null, `tr-${a.track}`], tabindex: 0, 'data-k': `row-${a.uid}`, onclick: () => go('applications', a.uid, st.q), onkeydown: (e) => { if (e.key === 'Enter') go('applications', a.uid, st.q); if (e.key === ' ') { e.preventDefault(); sel.has(a.uid) ? sel.delete(a.uid) : sel.add(a.uid); render(); } } },
          h('td', { class: 'cb', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', 'aria-label': `Select ${a.name}`, checked: sel.has(a.uid), onchange: (e) => { e.target.checked ? sel.add(a.uid) : sel.delete(a.uid); render(); } })),
          cols.map((c) => c.cell(a))))
          : h('tr', null, h('td', { colspan: cols.length + 1, class: 'empty' }, s.apps.length ? ['No applicants match these filters. ', f.length ? h('button', { class: 'btn sm', onclick: () => setFilters([]) }, 'Clear filters') : null] : 'No applications yet.'))))),
    h('div', { class: 'muted tiny', style: 'margin-top:8px' }, 'Keyboard: / searches · ↑ ↓ move between rows · Enter opens · Space selects · J / K step through profiles · Shift+click a column for a second sort. Track: blue edge = Competitive, purple = Community, both = Open to both.'));
}
function filterMenu() {
  const s = st.snap; const f = appFilters();
  const opt = (key, label) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: f.includes(key), onchange: (e) => setFilters(e.target.checked ? [...f, key] : f.filter((x) => x !== key)) }), label);
  return h('div', { class: 'cols' },
    h('div', null, h('h4', null, 'Status'), FILTERS.st.map(([v, l]) => opt(`st:${v}`, l))),
    h('div', null,
      h('h4', null, 'Applied for'), ['competitive', 'community', 'both'].map((t) => opt(`tr:${t}`, trackShort(t))),
      h('h4', null, 'Main role'), s.game.roles.map((r) => opt(`r1:${r.id}`, r.label)),
      h('h4', null, 'Second role'), s.game.roles.map((r) => opt(`r2:${r.id}`, r.label))),
    h('div', null,
      s.game.rankBands.length ? [h('h4', null, 'Current rank'), s.game.rankBands.map((b) => opt(`cur:${b.min}`, `${b.label}+`)), h('h4', null, 'Peak rank'), s.game.rankBands.map((b) => opt(`peak:${b.min}`, `${b.label}+`))] : null,
      h('h4', null, 'Reviewer'), opt('rv:none', 'No reviewer'), opt(`rv:${st.me.user?.id}`, 'Me'), [...new Set(s.apps.map((a) => a.reviewer).filter((x) => x && x !== st.me.user?.id))].map((u) => opt(`rv:${u}`, nameOf(u))),
      h('h4', null, 'Recommendation'), opt('rec:none', 'None yet'), s.recs.map((r) => opt(`rec:${r.id}`, r.label)),
      h('h4', null, 'Commitment'), s.commitments.map((c) => opt(`com:${c.id}`, c.label)),
      h('h4', null, 'Free on'), DAYS.map(([d, l]) => opt(`day:${d}`, l)),
      s.sessions.length ? [h('h4', null, 'Invited to'), s.sessions.map((x) => opt(`sess:${x.id}`, sessionLabel(x)))] : null,
      s.teams.length ? [h('h4', null, 'Team'), opt('team:none', 'Not on a team'), s.teams.map((t) => opt(`team:${t.id}`, t.name))] : null));
}
function columnMenu() {
  const v = LS.get(`cols:${gameKey()}`, DEFAULT_COLS);
  return h('div', null, h('h4', null, 'Show columns'), COLS.filter((c) => !c.always).map((c) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: v.includes(c.id), onchange: (e) => { LS.set(`cols:${gameKey()}`, e.target.checked ? [...v, c.id] : v.filter((x) => x !== c.id)); render(); } }), c.label)),
    h('div', { class: 'opt', onclick: () => { LS.set(`cols:${gameKey()}`, DEFAULT_COLS); LS.set(`preset:${gameKey()}`, null); render(); } }, icon('undo'), 'Default columns'),
    h('h4', null, 'Rows'), [['compact', 'Compact'], ['normal', 'Normal'], ['roomy', 'Roomy']].map(([v, l]) => h('label', { class: 'opt' }, h('input', { type: 'radio', name: 'density', checked: LS.get('density', 'normal') === v, onchange: () => { LS.set('density', v); render(); } }), l)));
}
function savedMenu(saved) {
  const k = 'saved-name';
  return h('div', { style: 'width:280px' },
    h('h4', null, 'Saved views (this browser)'),
    saved.length ? saved.map((x, i) => h('div', { class: 'opt' }, h('span', { style: 'flex:1', onclick: () => { LS.set(`sort:${gameKey()}`, x.sort); if (x.cols) LS.set(`cols:${gameKey()}`, x.cols); st.ui.pop = null; setFilters(x.filters); } }, x.name), h('button', { class: 'btn ghost sm icon', 'aria-label': `Delete ${x.name}`, onclick: () => { saved.splice(i, 1); LS.set(`saved:${gameKey()}`, saved); render(); } }, icon('x')))) : h('div', { class: 'muted small', style: 'padding:4px 8px' }, 'Nothing saved yet.'),
    h('h4', null, 'Save the current filters and sort'),
    h('div', { class: 'toolbar', style: 'padding:0 6px 4px' }, field(k, { placeholder: 'Name, e.g. "Mid laners to invite"', style: 'flex:1' }), h('button', { class: 'btn sm', onclick: () => { const n = draft(k).trim(); if (!n) return; saved.push({ name: n.slice(0, 40), filters: appFilters(), sort: appSort(), cols: LS.get(`cols:${gameKey()}`, DEFAULT_COLS) }); LS.set(`saved:${gameKey()}`, saved.slice(-20)); clearDraft(k); render(); } }, 'Save')));
}
function exportMenu(list) {
  const sel = [...st.ui.sel];
  const a = (url, label, sub) => (url ? h('a', { class: 'opt col', href: url, download: '' }, h('span', null, label), sub ? h('span', { class: 'dim tiny' }, sub) : null)
    : h('div', { class: 'opt col disabled', 'aria-disabled': 'true' }, h('span', null, label), sub ? h('span', { class: 'dim tiny' }, sub) : null));
  return h('div', { style: 'width:300px' },
    h('h4', null, 'Spreadsheet (CSV, opens in Excel / Google Sheets)'),
    a(list.length ? exportUrl({ uids: list.map((x) => x.uid) }) : null, list.length ? `The ${list.length} shown` : 'Nobody is shown', list.length ? 'Uses the current filters' : 'Change the filters to export someone'),
    sel.length ? a(exportUrl({ uids: sel }), `The ${sel.length} selected`) : null,
    a(exportUrl(), 'Everyone (not withdrawn)'),
    isAdmin() ? [h('h4', null, 'Recruitment Admins'), a(list.length ? exportUrl({ internal: true, uids: list.map((x) => x.uid) }) : null, 'Shown, with internal observations', 'Recommendations and notes: keep it private')] : null);
}

// ── bulk actions (preview first; the bot re-checks everything when you confirm) ──
// The bar stays in place (it doesn't jump in and out). It says when selected people are hidden by the filters, so a
// bulk action never reaches someone the manager can't see without saying so (2.3 fix).
function bulkBar(s, uids, hidden = []) {
  const inviteable = s.sessions.filter((x) => ['planned', 'live'].includes(x.status));
  const none = !uids.length;
  return h('div', { class: ['bulkbar', none ? 'idle' : null], role: 'toolbar', 'aria-label': 'Selected applicants' },
    h('b', null, none ? 'Select applicants to act on several at once' : `${uids.length} selected`),
    hidden.length ? h('span', { class: 'pill warn' }, `${hidden.length} hidden by filters`) : null,
    hidden.length ? h('button', { class: 'btn ghost sm', onclick: () => setFilters([]) }, 'Show them') : null,
    hidden.length ? h('button', { class: 'btn ghost sm', onclick: () => { for (const u of hidden) st.ui.sel.delete(u); render(); } }, 'Unselect hidden') : null,
    none ? null : [
      h('button', { class: 'btn sm', w: true, onclick: () => bulkPreview('review', uids) }, ib('check', 'Mark reviewed')),
      inviteable.length ? h('button', { class: 'btn sm', 'data-pop': 1, w: true, onclick: (e) => openPop(e.currentTarget, () => h('div', null, h('h4', null, 'Invite to'), inviteable.map((x) => h('div', { class: 'opt', onclick: () => { st.ui.pop = null; bulkPreview('invite', uids, x.id); } }, sessionLabel(x)))) ) }, ib('mail', 'Invite…')) : null,
      h('button', { class: 'btn sm', 'data-pop': 1, w: true, onclick: (e) => openPop(e.currentTarget, () => reviewerMenu(uids)) }, ib('user', 'Reviewer…')),
      h('button', { class: 'btn sm', w: true, onclick: () => bulkMark(uids, { shortlist: true }, 'Shortlisted') }, ib('pin', 'Shortlist')),
      h('button', { class: 'btn sm', w: true, onclick: () => bulkMark(uids, { reserve: true }, 'On the reserve list') }, ib('standby', 'Reserve')),
      uids.length >= 2 && uids.length <= 5 ? h('button', { class: 'btn sm', onclick: () => openCompare(uids) }, ib('compare', 'Compare')) : null,
      h('div', { class: 'grow' }),
      h('button', { class: 'btn ghost sm', onclick: () => { st.ui.sel.clear(); render(); } }, 'Clear selection')]);
}
function reviewerMenu(uids) {
  const me = st.me.user?.id;
  const known = [...new Set([me, ...st.snap.apps.map((a) => a.reviewer), ...st.snap.sessions.flatMap((x) => x.managers)].filter(Boolean))];
  return h('div', { style: 'width:240px' }, h('h4', null, `Reviewer for ${plural(uids.length, 'applicant', 'applicants')}`),
    known.map((u) => h('div', { class: 'opt', onclick: () => { st.ui.pop = null; bulkMark(uids, { reviewer: u }, `Reviewer: ${u === me ? 'you' : nameOf(u)}`); } }, icon('user'), u === me ? 'Me' : nameOf(u))),
    h('div', { class: 'opt', onclick: () => { st.ui.pop = null; bulkMark(uids, { reviewer: null }, 'Reviewer removed'); } }, icon('x'), 'No reviewer'));
}
async function bulkMark(uids, set, label) {
  let n = 0;
  for (const uid of uids) { const r = await act('app.set', { uid, set, expect: null }, { quiet: true, silentCodes: ['invalid'] }); if (r && !r.failed) n++; }
  toast(`${label}: ${n} of ${uids.length}.`, n === uids.length ? 'good' : 'warn');
}
async function bulkPreview(kind, uids, sid = null) {
  const r = await act('bulk.preview', { kind, uids, sid }, { quiet: true });
  if (!r || r.failed) return;
  showBulk(r);
}
function showBulk(p) {
  st.ui.lastPreview = p;
  const s0 = st.snap;
  const sess = p.sid ? s0.sessionMap[p.sid] : null;
  openModal({
    sticky: true,
    render: () => {
      const p2 = st.ui.lastPreview;
      if (!p2) return null;
      const names = (uids) => h('div', { class: 'namelist' }, uids.map((u) => h('span', null, nameOf(u))));
      const verb = p2.kind === 'invite' ? `Invite ${plural(p2.go.length, 'applicant', 'applicants')} to Session #${sess?.no}` : `Mark ${plural(p2.go.length, 'application', 'applications')} as reviewed`;
      return {
        title: p2.kind === 'invite' ? 'Send invitations' : 'Mark as reviewed',
        body: h('div', null,
          p2.go.length ? [h('p', null, h('b', null, verb), p2.kind === 'invite' && sess ? ` (${when(sess.start)}).` : '.'), names(p2.go)] : h('p', null, 'Nobody in the selection can get this right now.'),
          p2.moving?.length ? h('p', { class: 'warnc small' }, `${plural(p2.moving.length, 'person is', 'people are')} invited to another session and will be moved: ${p2.moving.map(nameOf).join(', ')}.`) : null,
          p2.clashes?.length ? h('p', { class: 'warnc small' }, `Clash with another game's tryout: ${p2.clashes.map(nameOf).join(', ')}.`) : null,
          p2.skip ? h('p', { class: 'muted small' }, `Skipped: ${p2.skip}${p2.why ? ` (${typeof p2.why === 'string' ? p2.why : Object.entries(p2.why).map(([k, v]) => `${k}: ${v}`).join(', ')})` : ''}.`) : null,
          p2.kind === 'invite' ? h('p', { class: 'muted small' }, 'Each person gets a DM with Confirm / Can\'t make it buttons, and sees the invitation in My Application. People with closed DMs are listed afterwards.') : null),
        foot: [h('span', { class: 'muted small grow' }, 'This preview is checked again when you confirm.'), h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'),
          h('button', { class: 'btn pri', disabled: !p2.go.length, onclick: () => runBulk(p2) }, p2.kind === 'invite' ? `Send ${p2.go.length} invitations` : `Mark ${p2.go.length} reviewed`)],
      };
    },
  });
}
async function runBulk(p) {
  const r = await act('bulk.run', { token: p.token }, { quiet: true, silentCodes: ['conflict'] });
  if (!r) return;
  if (r.failed && r.code === 'conflict' && r.preview) { toast('Something changed since the preview. Check the updated list and confirm again.', 'warn'); st.ui.lastPreview = { ...p, ...r.preview }; render(); return; }
  if (r.failed) return;
  closeModal();
  st.ui.sel.clear();
  toast(r.text ?? (r.kind === 'review' ? `Marked ${r.count} as reviewed.` : 'Done.'), 'good', 7000);
}

// ── compare side by side ────────────────────────────────────
function openCompare(uids) {
  openModal({
    wide: true,
    render: () => {
      const list = uids.map(appOf).filter(Boolean);
      const rows = [
        ['Applied for', (a) => trackShort(a.track)], ['Current rank', (a) => a.current?.text ?? '—'], ['Peak', (a) => a.peak?.text ?? '—'], ['Roles', (a) => rolesCell(a)], ['Account', (a) => a.ign ?? '—'],
        ['Free days', (a) => daysCell(a.days)], ['Commitment', (a) => commitText(a.commitment)], ['Status', (a) => a.stage.label], ['Attended', (a) => String(a.checkedIn.length)],
        ['Trial games', (a) => `${a.trials.done}${a.trials.planned ? ` (+${a.trials.planned} planned)` : ''}`], ['Recommendation', (a) => (a.flags.rec ? recLabel(a.flags.rec) : '—')], ['Team', (a) => st.snap.teamMap[a.team]?.name ?? '—'],
        ['Returning', (a) => (a.returning ? `${a.returning.team} (${a.returning.answer ?? '?'})` : '—')], ['Experience', (a) => a.experience ?? '—'],
        ['Observations', (a) => h('div', null, (st.snap.notes[a.uid] ?? []).slice(-4).map((n) => h('div', { class: 'small', style: 'margin-bottom:4px' }, noteText(n), h('span', { class: 'dim tiny' }, ` · ${nameOf(n.by)}`))))],
      ];
      return {
        title: `Compare ${list.length} applicants`,
        body: h('div', { style: 'overflow:auto' }, h('table', { class: 't' }, h('thead', null, h('tr', null, h('th', { class: 'nosort' }), list.map((a) => h('th', { class: 'nosort' }, a.name)))),
          h('tbody', null, rows.map(([label, fn]) => h('tr', { style: 'cursor:default' }, h('td', { class: 'muted' }, label), list.map((a) => h('td', { style: 'white-space:normal;vertical-align:top;min-width:180px' }, fn(a)))))))),
        foot: [h('span', { class: 'muted small grow' }, 'For comparison only: nothing is ranked or decided for you.'), h('button', { class: 'btn', onclick: closeModal }, 'Close')],
      };
    },
  });
}
