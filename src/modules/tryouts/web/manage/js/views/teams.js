/* NTNUI E-Sport · Tryout Manager dashboard · Team Formation
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ════════════════════════ TEAM FORMATION ════════════════════════
function viewTeams(s) {
  const locked = s.round.rostersLocked || s.round.finalised;
  const q = draft('q-pool').toLowerCase();
  const trF = st.ui.drafts['pool-tr'] ?? ''; const recF = st.ui.drafts['pool-rec'] ?? ''; const roleF = st.ui.drafts['pool-role'] ?? ''; const shortF = st.ui.drafts['pool-short'] ?? false;
  const ptab = st.ui.drafts['pool-tab'] ?? 'open';
  const unplaced = s.apps.filter((a) => a.status !== 'withdrawn' && !a.team);
  const pool = unplaced.filter((a) => (ptab === 'reserve' ? a.reserve : ptab === 'returning' ? a.returning : !a.reserve))
    .filter((a) => !trF || a.track === trF).filter((a) => !recF || a.flags.rec === recF).filter((a) => !roleF || a.primary === roleF || a.secondary === roleF).filter((a) => !shortF || a.flags.shortlist)
    .filter((a) => !q || `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q))
    .sort((a, b) => rankScore(rankOf(b)) - rankScore(rankOf(a)) || rankScore(rankOf(b, 'peak')) - rankScore(rankOf(a, 'peak')));
  const picked = st.ui.picked?.team !== undefined ? st.ui.picked : null;
  const lanes = s.round.tracks.length ? s.round.tracks : ['competitive', 'community'];
  return h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' },
    h('div', { class: 'tf' },
      h('div', { class: 'colL' },
        h('div', { class: 'ptabs', role: 'tablist' }, [['open', 'Not on a team', unplaced.filter((a) => !a.reserve).length], ['reserve', 'Reserve', unplaced.filter((a) => a.reserve).length], ['returning', 'Returning', unplaced.filter((a) => a.returning).length]].map(([k, l, n]) => h('button', { role: 'tab', class: ptab === k ? 'on' : null, 'aria-selected': String(ptab === k), onclick: () => { st.ui.drafts['pool-tab'] = k; render(); } }, l, h('i', null, String(n))))),
        h('div', { class: 'toolbar', style: 'padding:0 10px 8px' },
          field('q-pool', { type: 'search', placeholder: 'Search', style: 'flex:1;min-width:80px', oninput2: () => render() }),
          h('select', { 'aria-label': 'Applied for', onchange: (e) => { st.ui.drafts['pool-tr'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any type'), ['competitive', 'community', 'both'].map((t) => h('option', { value: t, selected: trF === t }, trackShort(t)))),
          h('select', { 'aria-label': 'Role', onchange: (e) => { st.ui.drafts['pool-role'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any role'), s.game.roles.map((r) => h('option', { value: r.id, selected: roleF === r.id }, r.label))),
          h('select', { 'aria-label': 'Recommendation', onchange: (e) => { st.ui.drafts['pool-rec'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any recommendation'), s.recs.map((r) => h('option', { value: r.id, selected: recF === r.id }, r.label))),
          h('label', { class: 'check small', title: 'Only shortlisted' }, h('input', { type: 'checkbox', checked: shortF, onchange: (e) => { st.ui.drafts['pool-short'] = e.target.checked; render(); } }), icon('pin'))),
        h('div', { class: ['pscroll', 'drop'], 'data-scroll': 'tf-pool',
          onDragOver: (e) => { if (!locked) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, onDragLeave: (e) => e.currentTarget.classList.remove('over'),
          onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const d = readDrag(e); if (d?.uid && d.team) placeTeam(d.uid, null, d.team); } },
        picked?.team ? h('button', { class: 'btn sm', style: 'width:100%;margin-bottom:8px', onclick: () => placeTeam(picked.uid, null, picked.team) }, `Take ${nameOf(picked.uid)} off ${s.teamMap[picked.team]?.name}`) : null,
        pool.length ? h('div', { class: 'pool' }, pool.map((a) => teamChip(s, a, null, locked, null, pool.map((x) => x.uid)))) : h('div', { class: 'empty small' }, ptab === 'reserve' ? 'Nobody is on the reserve list. Mark people as Reserve in their profile.' : 'Everyone matching is on a team.'))),
      h('div', { class: 'colR', 'data-scroll': 'tf-right' },
        h('div', { class: 'head' }, h('h1', null, 'Team formation'), h('span', { class: 'pill quiet' }, icon('lock'), 'Private until the announcement'), h('div', { class: 'grow' }),
          !locked ? h('div', { class: 'toolbar' }, field('new-team', { placeholder: 'New team name', 'aria-label': 'New team name', style: 'width:180px', maxlength: 40, onkeydown: (e) => { if (e.key === 'Enter') createTeam(lanes[0]); } }),
            lanes.map((t) => h('button', { class: 'btn sm', w: true, onclick: () => createTeam(t) }, ib('plus', `${trackShort(t)} team`)))) : null,
          !locked ? h('button', { class: 'btn sm icon', disabled: !teamHistory.length, tip: teamHistory.length ? `Undo: ${teamHistory[teamHistory.length - 1].label} (Ctrl+Z)` : 'Nothing to undo', onclick: teamUndo }, icon('undo')) : null,
          s.teams.length >= 2 ? h('button', { class: 'btn sm', onclick: () => compareTeams() }, ib('compare', st.ui.tsel?.size >= 2 ? `Compare ${st.ui.tsel.size} selected` : 'Compare teams')) : null,
          h('button', { class: 'btn sm ghost', 'aria-pressed': String(LS.get('tfDiag', true)), tip: 'Show or hide the details under each team (roles, free days, ranks)', onclick: () => { LS.set('tfDiag', !LS.get('tfDiag', true)); render(); } }, ib('info', LS.get('tfDiag', true) ? 'Hide details' : 'Show details'))),
        teamSummary(s),
        s.returningTeams.length ? h('div', { class: 'card', style: 'margin-bottom:14px;padding:10px 12px' }, h('div', { class: 'toolbar' }, h('h3', null, 'Last semester\'s check-in'), s.returningTeams.map((t) => h('span', { class: 'pill' }, `${t.name}: ${t.stay} staying · ${t.leave} leaving${t.open ? ` · ${t.open} unsure` : ''}`)), h('a', { class: 'small', href: href('applications', null, { f: 'st:returning' }) }, 'Returning applicants →'))) : null,
        lanes.map((track) => {
          const teams = s.teams.filter((t) => t.track === track).sort((a, b) => a.name.localeCompare(b.name));
          return h('div', { class: ['tracklane', track] }, h('h2', null, icon(track === 'competitive' ? 'trophy' : 'handshake'), `${trackShort(track)} teams`, h('span', { class: 'badge q' }, String(teams.length)), h('span', { class: 'muted small' }, track === 'competitive' ? ' · plays in leagues, tryout-based' : ' · for fun and growth, every rank welcome')),
            teams.length ? h('div', { class: 'teams' }, teams.map((t) => teamCard(s, t, locked, picked))) : h('div', { class: 'muted small' }, `No ${trackShort(track).toLowerCase()} teams yet.`));
        }),
        s.teams.filter((t) => !lanes.includes(t.track)).length ? h('div', { class: 'tracklane' }, h('h2', null, 'Other'), h('div', { class: 'teams' }, s.teams.filter((t) => !lanes.includes(t.track)).map((t) => teamCard(s, t, locked, picked)))) : null)));
}
async function createTeam(track) {
  const name = draft('new-team').trim();
  if (!name) { toast('Write a team name first.', 'warn'); document.querySelector('[data-k="new-team"]')?.focus(); return; }
  const r = await act('team.create', { name, track }, { ok: `${name} created.` });
  if (r && !r.failed) { clearDraft('new-team'); render(); }
}
// Undo for team placements (this browser, this round): the last moves can be reversed one by one.
const teamHistory = [];
async function placeTeam(uid, to, from, { role = undefined, record = true } = {}) {
  st.ui.picked = null;
  const prevRole = from ? st.snap.teamMap[from]?.members.find((m) => m.uid === uid)?.role ?? null : null;
  const r = await act('team.place', { uid, to, from: from ?? null }, { ok: to ? `${nameOf(uid)} → ${st.snap.teamMap[to]?.name}${role ? ` (${roleLabel(role)})` : ''}` : `${nameOf(uid)} taken off the team.` });
  if (!r || r.failed) return r;
  if (to && role !== undefined) await act('team.member', { tid: to, uid, fields: { role } }, { quiet: true });
  if (record) { teamHistory.push({ cid: st.cid, uid, from: from ?? null, to: to ?? null, role: prevRole, label: `${nameOf(uid)} ${to ? `to ${st.snap.teamMap[to]?.name ?? 'team'}` : 'off the team'}` }); if (teamHistory.length > 30) teamHistory.shift(); }
  return r;
}
async function teamUndo() {
  const last = teamHistory[teamHistory.length - 1];
  if (!last || last.cid !== st.cid) return;
  teamHistory.pop();
  const r = await placeTeam(last.uid, last.from, last.to, { role: last.from ? last.role : undefined, record: false });
  if (r && !r.failed) toast(`Undone: ${last.label}.`, 'info');
}
/** Top of the page: how far the teams are, at a glance. */
function teamSummary(s) {
  const unplaced = s.apps.filter((a) => a.status !== 'withdrawn' && !a.team);
  const blocking = s.teams.filter((t) => t.issues.some((x) => x.level === 'block'));
  const approved = s.teams.filter((t) => t.approved).length;
  const noCap = s.teams.filter((t) => t.members.length && !t.members.some((m) => m.captain));
  return h('div', { class: 'stats tsum' },
    h('span', { class: 'stat' }, h('b', { class: 'num' }, String(s.teams.length)), h('span', null, 'teams')),
    h('span', { class: ['stat', approved < s.teams.length ? null : 'ok'] }, h('b', { class: 'num' }, `${approved}/${s.teams.length}`), h('span', null, 'approved')),
    h('span', { class: ['stat', blocking.length ? 'bad' : null] }, h('b', { class: 'num' }, String(blocking.length)), h('span', null, 'with blocking problems')),
    h('span', { class: ['stat', noCap.length ? 'warn' : null] }, h('b', { class: 'num' }, String(noCap.length)), h('span', null, 'without a captain')),
    h('span', { class: 'stat' }, h('b', { class: 'num' }, String(unplaced.length)), h('span', null, 'not on a team')),
    h('span', { class: 'stat' }, h('b', { class: 'num' }, String(unplaced.filter((a) => a.reserve).length)), h('span', null, 'on reserve')));
}
function teamChip(s, a, t, locked, m = null, list = null) {
  const picked = st.ui.picked?.uid === a.uid;
  return h('div', {
    class: ['chip', picked ? 'picked' : null], draggable: locked ? null : 'true', tabindex: 0, role: 'button', 'aria-pressed': String(picked), 'data-k': `tchip-${a.uid}`,
    'aria-label': `${a.name}, ${rolesText(a)}, ${a.current?.text ?? 'no rank'}${t ? `, on ${t.name}` : ''}. Enter picks`,
    onDragStart: (e) => { e.dataTransfer.setData('text/plain', JSON.stringify({ uid: a.uid, team: t?.id ?? null })); e.currentTarget.classList.add('dragging'); },
    onDragEnd: (e) => e.currentTarget.classList.remove('dragging'),
    onKeydown: (e) => { if (e.key === 'Enter' && !locked) { st.ui.picked = picked ? null : { uid: a.uid, team: t?.id ?? null }; render(); } },
    onClick: (e) => { if (e.target.closest('button,select,a')) return; if (!locked) { st.ui.picked = picked ? null : { uid: a.uid, team: t?.id ?? null }; render(); } },
  }, avatar(a.name), h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? h('span', { class: 'mk' }, icon('pin')) : null, m?.captain ? h('span', { class: 'pill info sm', title: 'Captain' }, 'C') : null, m?.agreed ? h('span', { class: 'pill cool sm', title: 'Applied for Competitive and agreed to a Community Team' }, 'agreed to Community') : null),
    h('div', { class: 'meta', title: `${trackShort(a.track)} · ${rolesText(a)} · current ${a.current?.text ?? 'no rank'} · peak ${a.peak?.text ?? '—'}${a.flags.rec ? ` · ${recLabel(a.flags.rec)}` : ''}` }, t ? [rolesCell(a, { short: true }), ` ${a.current?.text ?? 'no rank'} · ${trackShort(a.track)}${a.returning ? ' · returning' : ''}`] : [trackShort(a.track), ' · ', rolesCell(a, { short: true }), ` ${rankText(a)}${a.trials.done ? ` · ${a.trials.done} games` : ''}${a.returning ? ` · returning (${a.returning.team})` : ''}${a.flags.rec ? ` · ${recLabel(a.flags.rec)}` : ''}`])),
  h('button', { class: 'btn ghost sm icon', tip: 'Profile and observations', 'aria-label': `Profile of ${a.name}`, onclick: () => openProfile(a.uid, list) }, icon('info')));
}
function teamCard(s, t, locked, picked) {
  const kn = `tname-${t.id}`;
  if (!(kn in st.ui.drafts) || document.activeElement?.getAttribute('data-k') !== kn) st.ui.drafts[kn] = t.name;
  const starters = t.members.filter((m) => !m.sub);
  const apps = t.members.map((m) => ({ m, a: s.appMap[m.uid] })).filter((x) => x.a);
  const startApps = apps.filter((x) => !x.m.sub);
  // role coverage (assigned role, or the player's main role in grey)
  const roleIds = s.game.roles.filter((r) => !['fill', 'flex'].includes(r.id)).map((r) => r.id);
  const covered = new Set(startApps.map((x) => x.m.role ?? x.a.primary));
  // weekly availability
  const told = startApps.filter((x) => x.a.days.length);
  const shared = DAYS.filter(([d]) => told.length && told.every((x) => x.a.days.includes(d)));
  const coms = {}; for (const x of startApps) if (x.a.commitment) coms[x.a.commitment] = (coms[x.a.commitment] ?? 0) + 1;
  const comClash = coms['1'] && (coms['3'] || coms['2']);
  // rank distribution over the game's bands
  const bands = s.game.rankBands;
  const dist = bands.length ? bands.map((b, k) => startApps.filter((x) => { const sc = rankScore(rankOf(x.a)); return sc >= b.min && (k === bands.length - 1 || sc < bands[k + 1].min); }).length) : [];
  const below = bands.length ? startApps.filter((x) => rankScore(rankOf(x.a)) < bands[0].min).length : 0;
  const maxD = Math.max(1, below, ...dist);
  const saveName = () => { const v = draft(kn).trim(); if (v && v !== t.name) act('team.edit', { tid: t.id, name: v, rev: t.rev }, { ok: 'Renamed.' }); };
  const blocks = t.issues.filter((x) => x.level === 'block');
  const sel = (st.ui.tsel ??= new Set());
  const diag = LS.get('tfDiag', true);
  const positional = s.game.slots.every((sl) => sl.role) && new Set(s.game.slots.map((sl) => sl.role)).size === s.game.slots.length; // LoL: one fixed role per slot
  return h('div', { class: ['tcard', t.track, t.approved ? 'approved' : null] },
    h('div', { class: 'tch' },
      h('input', { type: 'checkbox', class: 'tsel', 'aria-label': `Select ${t.name} to compare`, checked: sel.has(t.id), onchange: (e) => { e.target.checked ? sel.add(t.id) : sel.delete(t.id); render(); } }),
      field(kn, { 'aria-label': 'Team name', maxlength: 40, disabled: locked, onblur: saveName, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { st.ui.drafts[kn] = t.name; e.target.blur(); } } }),
      h('span', { class: ['pill', 'nowrap', starters.length < s.game.teamSize ? 'warn' : 'quiet'], title: 'Starters / team size (+ subs)' }, `${starters.length}/${s.game.teamSize}${t.members.length > starters.length ? ` +${t.members.length - starters.length}` : ''}`),
      !locked ? h('button', { class: 'btn ghost sm icon', 'aria-label': `More for ${t.name}`, 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => teamMenu(s, t)) }, icon('more')) : null),
    h('div', { class: 'tready' },
      t.approved ? h('span', { class: 'good small' }, icon('check'), ` Approved by ${nameOf(t.approved.by)} · ${ago(t.approved.at)}`) : blocks.length ? h('span', { class: 'badc small' }, `${plural(blocks.length, 'problem blocks', 'problems block')} the announcement`) : h('span', { class: 'dim small' }, 'Not approved yet'),
      h('div', { class: 'grow' }),
      !locked ? h('button', { class: ['btn sm', t.approved ? 'go' : null], w: true, tip: t.approved ? 'Take the approval back' : 'Mark this roster as reviewed and ready for the announcement', onclick: () => act('team.approve', { tid: t.id, on: !t.approved }, { ok: t.approved ? 'Approval removed.' : `${t.name} approved.` }) }, t.approved ? 'Approved' : 'Approve') : null),
    h('div', { class: ['members', 'drop'],
      onDragOver: (e) => { if (!locked) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, onDragLeave: (e) => e.currentTarget.classList.remove('over'),
      onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const d = readDrag(e); if (d?.uid && d.team !== t.id) placeTeam(d.uid, t.id, d.team ?? null); } },
    picked && picked.team !== t.id ? h('button', { class: 'btn sm go', onclick: () => placeTeam(picked.uid, t.id, picked.team ?? null) }, `Place ${nameOf(picked.uid)} here`) : null,
    positional ? positionRoster(s, t, apps, locked, picked) : null,
    !positional && apps.length ? apps.map(({ m, a }) => h('div', { class: 'member' }, teamChip(s, a, t, locked, m),
      h('div', { class: 'ctl' },
        h('select', { 'aria-label': `Role for ${a.name}`, disabled: locked, onchange: (e) => act('team.member', { tid: t.id, uid: m.uid, fields: { role: e.target.value || null } }, { quiet: true }) }, h('option', { value: '' }, '— role'), s.game.roles.map((r) => h('option', { value: r.id, selected: m.role === r.id }, r.label))),
        h('button', { class: ['tg', m.captain ? 'on' : null], title: 'Captain', 'aria-pressed': String(m.captain), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: m.uid, fields: { captain: !m.captain } }, { quiet: true }) }, 'C'),
        h('button', { class: ['tg', m.sub ? 'on' : null], title: 'Substitute', 'aria-pressed': String(m.sub), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: m.uid, fields: { sub: !m.sub } }, { quiet: true }) }, 'Sub'),
        t.track === 'community' && a.track === 'competitive' ? h('button', { class: ['tg', m.agreed ? 'on' : null], title: 'They agreed to a Community Team', 'aria-pressed': String(m.agreed), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: m.uid, fields: { agreed: !m.agreed } }, { quiet: true }) }, 'Agreed') : null,
        !locked ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Take ${a.name} off ${t.name}`, onclick: () => placeTeam(m.uid, null, t.id) }, icon('x')) : null)))
      : !positional ? h('div', { class: 'muted small', style: 'padding:14px;text-align:center' }, locked ? 'No players.' : 'Drag players here') : null),
    t.issues.length ? h('div', { class: 'issues small' }, t.issues.map((x) => h('div', { class: x.level }, icon(x.level === 'block' ? 'x' : 'alert'), ` ${x.text}`))) : h('div', { class: 'good small issues' }, icon('check'), ' No problems found'),
    diag ? h('div', { class: 'tf2' },
      h('div', { class: 'cov', 'aria-label': 'Role coverage' }, roleIds.map((r) => h('span', { class: covered.has(r) ? 'y' : 'n' }, roleLabel(r)))),
      told.length ? h('table', { class: 'avm', 'aria-label': 'Free days of the starting players' },
        h('thead', null, h('tr', null, h('th'), DAYS.map(([, l]) => h('th', null, l.slice(0, 2))))),
        h('tbody', null, told.map((x) => h('tr', null, h('td', { class: 'n' }, x.a.name), DAYS.map(([d]) => h('td', null, h('i', { class: x.a.days.includes(d) ? 'on' : null }))))),
          h('tr', { class: 'all' }, h('td', { class: 'n' }, h('b', null, 'Everyone')), DAYS.map(([d]) => h('td', null, h('i', { class: shared.some((y) => y[0] === d) ? 'on' : null }))))))
        : null,
      h('div', { class: 'small' }, shared.length ? `Shared free days: ${shared.map((x) => x[1]).join(', ')}` : told.length >= 2 ? h('span', { class: 'warnc' }, 'No day that every starter is free') : h('span', { class: 'dim' }, 'Free days: not enough answers'),
        Object.keys(coms).length ? h('span', { class: comClash ? 'warnc' : 'dim' }, ` · Commitment: ${Object.entries(coms).map(([k, n]) => `${n}× ${commitText(k).replace(/ a week/, '/wk')}`).join(', ')}`) : null),
      bands.length && startApps.length ? h('div', null, h('div', { class: 'rankdist', title: 'Spread of the starters\' current ranks' }, [below, ...dist].map((n, k) => h('i', { style: `height:${Math.round((n / maxD) * 100)}%`, title: `${k === 0 ? 'Below' : bands[k - 1].label}: ${n}` }))), h('div', { class: 'dim tiny' }, `Ranks: ${startApps.map((x) => x.a.current?.text ?? '?').join(', ')}`)) : null,
      Object.values(t.linked).some(Boolean) ? h('div', { class: 'dim tiny' }, `Uses existing: ${Object.entries(t.linked).filter(([, v]) => v).map(([k]) => k).join(', ')}`) : null) : null);
}
/** League of Legends: one row per position (Top, Jungle, Mid, ADC, Support), then the subs. Drop a player on a row
 * to place them in that position. Players without a set position are listed under it so nobody disappears. */
function positionRoster(s, t, apps, locked, picked) {
  const rows = s.game.slots.map((sl) => sl.role);
  const byRole = {}; const loose = []; const subs = [];
  for (const x of apps) { if (x.m.sub) subs.push(x); else if (x.m.role && rows.includes(x.m.role) && !byRole[x.m.role]) byRole[x.m.role] = x; else loose.push(x); }
  const drop = (role, sub = false) => ({
    onDragOver: (e) => { if (!locked) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, onDragLeave: (e) => e.currentTarget.classList.remove('over'),
    onDrop: async (e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('over'); const d = readDrag(e); if (!d?.uid) return;
      if (d.team !== t.id) await placeTeam(d.uid, t.id, d.team ?? null, { role: sub ? undefined : role });
      else await act('team.member', { tid: t.id, uid: d.uid, fields: sub ? { sub: true } : { role, sub: false } }, { quiet: true });
      if (sub && d.team !== t.id) await act('team.member', { tid: t.id, uid: d.uid, fields: { sub: true } }, { quiet: true }); },
  });
  const memberRow = (x) => h('div', { class: 'member' }, teamChip(s, x.a, t, locked, x.m),
    h('div', { class: 'ctl' },
      h('button', { class: ['tg', x.m.captain ? 'on' : null], title: 'Captain', 'aria-pressed': String(x.m.captain), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: x.m.uid, fields: { captain: !x.m.captain } }, { quiet: true }) }, 'C'),
      h('button', { class: ['tg', x.m.sub ? 'on' : null], title: 'Substitute', 'aria-pressed': String(x.m.sub), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: x.m.uid, fields: { sub: !x.m.sub } }, { quiet: true }) }, 'Sub'),
      t.track === 'community' && x.a.track === 'competitive' ? h('button', { class: ['tg', x.m.agreed ? 'on' : null], title: 'They agreed to a Community Team', 'aria-pressed': String(x.m.agreed), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: x.m.uid, fields: { agreed: !x.m.agreed } }, { quiet: true }) }, 'Agreed') : null,
      !locked ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Take ${x.a.name} off ${t.name}`, onclick: () => placeTeam(x.m.uid, null, t.id) }, icon('x')) : null));
  return h('div', { class: 'proster' },
    rows.map((role) => h('div', { class: ['prow', byRole[role] ? null : 'empty'], ...drop(role) },
      h('span', { class: 'pos', title: roleLabel(role) }, roleIcon(s.round.game, role, 20), h('span', null, roleLabel(role))),
      byRole[role] ? memberRow(byRole[role]) : h('div', { class: 'who' }, picked && picked.team !== t.id ? h('button', { class: 'btn sm', onclick: () => placeTeam(picked.uid, t.id, picked.team ?? null, { role }) }, `Place ${nameOf(picked.uid)} as ${roleLabel(role)}`) : locked ? '—' : `Drop a ${roleLabel(role)} here`))),
    loose.length ? h('div', { class: 'prow loose' }, h('span', { class: 'pos' }, h('span', null, 'No position')), h('div', { class: 'grow' }, loose.map(memberRow))) : null,
    h('div', { class: ['prow', 'subs', subs.length ? null : 'empty'], ...drop(null, true) }, h('span', { class: 'pos' }, icon('sub'), h('span', null, 'Subs')), subs.length ? h('div', { class: 'grow' }, subs.map(memberRow)) : h('div', { class: 'who' }, locked ? '—' : 'Drop a substitute here')));
}
function teamMenu(s, t) {
  return h('div', { style: 'width:230px' },
    h('h4', null, 'Team type'),
    ['competitive', 'community'].map((tr) => h('div', { class: ['opt', t.track === tr ? 'on' : null], onclick: () => { st.ui.pop = null; act('team.edit', { tid: t.id, track: tr, rev: t.rev }, { ok: 'Saved.' }); } }, icon(tr === 'competitive' ? 'trophy' : 'handshake'), `${trackShort(tr)} team`)),
    isAdmin() ? [h('h4', null, 'Discord'), h('div', { class: 'opt', onclick: () => { st.ui.pop = null; linkModal(t); } }, icon('link'), 'Use existing channels / role…')] : null,
    h('h4', null, 'Danger'),
    h('div', { class: 'opt badc', onclick: async () => { st.ui.pop = null; if (await confirmBox(`Delete ${t.name}?`, `The draft team is removed and its ${t.members.length} players go back to "Not on a team". Existing channels you linked are never deleted.`, { yes: 'Delete team', danger: true })) await act('team.delete', { tid: t.id }, { ok: 'Team deleted.' }); } }, icon('trash'), 'Delete draft team'));
}
async function linkModal(t) {
  if (!st.resources) { try { st.resources = await api(`/rounds/${encodeURIComponent(st.cid)}/resources`); } catch (err) { toast(err.message, 'bad'); return; } }
  const R = st.resources;
  const kinds = [['category', 'Category', R.categories], ['text', 'Text channel', R.text], ['voice', 'Voice channel', R.voice], ['role', 'Role', R.roles]];
  openModal({
    render: () => {
      const tm = st.snap.teamMap[t.id]; if (!tm) return null;
      return {
        title: `Existing Discord for ${tm.name}`,
        body: h('div', { style: 'display:grid;gap:10px' }, h('p', { class: 'muted small' }, 'Linked channels and roles are reused when the teams are announced and are never deleted by the bot. Leave a kind unlinked to let the bot create it.'),
          kinds.map(([k, label, list]) => h('label', { class: 'f' }, h('span', null, `${label}${tm.linked[k] ? ' (linked)' : ''}`),
            h('div', { class: 'toolbar' }, h('select', { style: 'flex:1', 'data-k': `link-${t.id}-${k}` }, h('option', { value: '' }, tm.linked[k] ? '— keep the linked one —' : '— let the bot create it —'), list.map((x) => h('option', { value: x.id }, `${x.parent ? `${x.parent} / ` : ''}${x.name}`))),
              h('button', { class: 'btn sm', onclick: (e) => { const v = e.currentTarget.parentElement.querySelector('select').value; if (v) act('team.link', { tid: t.id, kind: k, id: v }, { ok: 'Linked.' }); } }, 'Link'),
              tm.linked[k] ? h('button', { class: 'btn sm ghost', onclick: () => act('team.link', { tid: t.id, kind: k, id: null }, { ok: 'Unlinked.' }) }, 'Unlink') : null)))),
        foot: [h('button', { class: 'btn', onclick: closeModal }, 'Done')],
      };
    },
  });
}
function compareTeams() {
  openModal({
    wide: true,
    render: () => {
      const s = st.snap;
      const chosen = st.ui.tsel?.size >= 2 ? s.teams.filter((t) => st.ui.tsel.has(t.id)) : s.teams;
      const ts = [...chosen].sort((a, b) => (a.track === b.track ? a.name.localeCompare(b.name) : a.track === 'competitive' ? -1 : 1));
      const info = (t) => {
        const st0 = t.members.filter((m) => !m.sub).map((m) => s.appMap[m.uid]).filter(Boolean);
        const scores = st0.map((a) => rankScore(rankOf(a))).filter((x) => x >= 0).sort((a, b) => a - b);
        const told = st0.filter((a) => a.days.length);
        const shared = DAYS.filter(([d]) => told.length && told.every((a) => a.days.includes(d))).map((x) => x[1]);
        const lo = st0.find((a) => rankScore(rankOf(a)) === scores[0]); const hi = st0.find((a) => rankScore(rankOf(a)) === scores[scores.length - 1]);
        return { st0, shared, range: scores.length ? `${lo?.current?.text ?? '?'} – ${hi?.current?.text ?? '?'}` : '—' };
      };
      const rows = [['Type', (t) => trackShort(t.track)], ['Starters', (t) => `${info(t).st0.length}/${s.game.teamSize}`], ['Subs', (t) => String(t.members.filter((m) => m.sub).length)], ['Players', (t) => info(t).st0.map((a) => a.name).join(', ')],
        ['Roles', (t) => t.members.filter((m) => !m.sub).map((m) => roleLabel(m.role ?? s.appMap[m.uid]?.primary)).join(', ')], ['Current rank range', (t) => info(t).range], ['Approved', (t) => (t.approved ? `${nameOf(t.approved.by)}, ${day(t.approved.at)}` : '—')], ['Shared free days', (t) => info(t).shared.join(', ') || '—'],
        ['Captain', (t) => t.members.filter((m) => m.captain).map((m) => nameOf(m.uid)).join(', ') || '—'], ['Problems', (t) => (t.issues.length ? t.issues.map((x) => x.text).join(' · ') : 'None')]];
      return {
        title: chosen.length === s.teams.length ? 'Compare teams' : `Compare ${chosen.length} selected teams`,
        body: h('div', { style: 'overflow:auto' }, h('table', { class: 't' }, h('thead', null, h('tr', null, h('th', { class: 'nosort' }), ts.map((t) => h('th', { class: 'nosort' }, t.name)))),
          h('tbody', null, rows.map(([l, fn]) => h('tr', { style: 'cursor:default' }, h('td', { class: 'muted' }, l), ts.map((t) => h('td', { style: 'white-space:normal;vertical-align:top;min-width:160px' }, fn(t)))))))),
        foot: [h('button', { class: 'btn', onclick: closeModal }, 'Close')],
      };
    },
  });
}
