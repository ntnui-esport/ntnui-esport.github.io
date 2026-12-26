/* NTNUI E-Sport · Tryout Manager dashboard · Evaluations
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ════════════════════════ PLAYER EVALUATIONS ════════════════════════
// Two ways in: by GAME (open a completed or running game, see both teams, write about many players at once) or by
// PLAYER (everything about one person). Drafts are kept per round, game and player, so nothing typed is lost when you
// switch. Nothing is scored, added up or ranked.
function allGames(s) {
  const out = [];
  for (const x of s.sessions) for (const g of x.games) if (['published', 'done'].includes(g.status)) out.push({ x, g });
  return out.sort((p, q) => (q.g.doneAt ?? q.g.publishedAt ?? 0) - (p.g.doneAt ?? p.g.publishedAt ?? 0));
}
const playersOf = (g) => [0, 1].flatMap((side) => Object.values(g.teams?.[side] ?? {})).filter(Boolean);
const observedIn = (s, uid, sid, gno) => (s.notes[uid] ?? []).some((n) => n.ref?.sid === sid && n.ref?.gno === gno);
function viewEvaluations(s) {
  const sess = liveSession() ?? currentSession();
  const mode = st.q.g ? 'games' : st.arg ? 'players' : (st.ui.drafts['ev-mode'] ?? (allGames(s).length ? 'games' : 'players'));
  const scope = st.ui.drafts['ev-scope'] ?? (liveSession() ? 'here' : 'tried');
  const q = draft('q-eval').toLowerCase();
  let list = s.apps.filter((a) => a.status !== 'withdrawn');
  if (scope === 'here' && sess) list = list.filter((a) => sess.checkedIn[a.uid] || sess.invites[a.uid]?.status === 'confirmed');
  if (scope === 'tried') list = list.filter((a) => a.trials.done + a.trials.planned > 0 || a.checkedIn.length);
  if (scope === 'noeval') list = list.filter((a) => (a.trials.done > 0 || a.checkedIn.length) && !a.notes);
  if (scope === 'open') list = list.filter((a) => a.trials.done > 0 && !a.evalDone);
  if (scope === 'short') list = list.filter((a) => a.flags.shortlist);
  if (q) list = list.filter((a) => `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q));
  list.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  const uid = st.arg && s.appMap[st.arg] ? st.arg : null;
  const games = allGames(s);
  const gsel = st.q.g ? games.find(({ x, g }) => x.id === st.q.s && String(g.no) === st.q.g) : null;
  return h('div', { class: 'livewrap' },
    h('div', { class: 'liveview evals' },
      h('div', { class: 'colL' },
        h('div', { class: 'seg full', role: 'tablist', style: 'margin:10px' }, [['games', 'By game'], ['players', 'By player']].map(([k, l]) => h('button', { role: 'tab', class: mode === k ? 'on' : null, 'aria-selected': String(mode === k), onclick: () => { st.ui.drafts['ev-mode'] = k; go('evaluations'); } }, l))),
        mode === 'games' ? h('div', { class: 'pscroll', 'data-scroll': 'eval-games' }, games.length ? h('div', { class: 'pool' }, games.map(({ x, g }) => {
          const ps = playersOf(g); const todo = ps.filter((u) => !observedIn(s, u, x.id, g.no)).length;
          return h('a', { class: ['chip', 'game', gsel?.g === g ? 'picked' : null], href: href('evaluations', null, { s: x.id, g: String(g.no) }) },
            h('span', { class: 'av' }, pad2(g.no)), h('div', { class: 'grow' }, h('div', { class: 'nm' }, `Game ${pad2(g.no)}`, g.status === 'published' ? h('span', { class: 'pill good sm' }, 'running') : null), h('div', { class: 'meta' }, `${sessionName(x)} · ${clock(g.doneAt ?? g.publishedAt)}`)),
            todo ? h('span', { class: 'pill warn sm', title: 'Players without an observation from this game' }, `${todo} to do`) : h('span', { class: 'good', title: 'Everyone has an observation' }, icon('check')));
        })) : h('div', { class: 'empty small' }, 'No games have been played yet.'))
          : [h('div', { class: 'toolbar', style: 'padding:0 10px 8px' }, field('q-eval', { type: 'search', placeholder: 'Search players', 'aria-label': 'Search players', style: 'flex:1', oninput2: () => render() })),
            h('div', { class: 'ptabs' }, [['here', sess ? (sess.name || `#${sess.no}`) : 'Session'], ['tried', 'Tried out'], ['noeval', 'No notes'], ['open', 'Not completed'], ['short', 'Shortlist'], ['all', 'All']].map(([k, l]) => h('button', { class: scope === k ? 'on' : null, onclick: () => { st.ui.drafts['ev-scope'] = k; render(); } }, l))),
            h('div', { class: 'pscroll', 'data-scroll': 'eval-list' }, list.length ? h('div', { class: 'pool' }, list.map((a) => h('a', { class: ['chip', uid === a.uid ? 'picked' : null], href: href('evaluations', a.uid) },
              avatar(a.name), h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? h('span', { class: 'mk' }, icon('pin')) : null), h('div', { class: 'meta' }, rolesCell(a, { short: true }), ` · ${a.trials.done} games`)),
              a.evalDone ? h('span', { class: 'good', title: 'Evaluation completed' }, icon('check')) : a.notes ? h('span', { class: 'pill quiet sm' }, `${a.notes}${a.evals ? ' · eval' : ''}`) : null))) : h('div', { class: 'empty small' }, 'Nobody here.'))]),
      h('div', { class: 'colM', 'data-scroll': `eval-${uid ?? st.q.g ?? 'feed'}` }, gsel ? gameWorkspace(s, gsel.x, gsel.g) : uid ? evalProfile(s, uid) : evalFeed(s))));
}
/** Write about everyone in one game: both teams side by side, one short note per player, save them all at once. */
function gameWorkspace(s, x, g) {
  const ctx = { sid: x.id, gno: g.no };
  const rows = [0, 1].map((side) => s.game.slots.map((sl) => ({ side, sl, uid: g.teams?.[side]?.[sl.id] })).filter((r) => r.uid));
  const ps = rows.flat().map((r) => r.uid);
  const filled = ps.filter((u) => draft(noteKey(u, ctx)).trim() || (st.ui.drafts[`tags${noteKey(u, ctx).slice(4)}`] ?? []).length);
  const todo = ps.filter((u) => !observedIn(s, u, x.id, g.no));
  const saveAll = async () => {
    let ok = 0;
    for (const u of filled) {
      const kn = noteKey(u, ctx); const kt = `tags${kn.slice(4)}`;
      const r = await act('app.note', { uid: u, text: draft(kn).trim(), tags: st.ui.drafts[kt] ?? [], sid: x.id, gno: g.no }, { quiet: true });
      if (r && !r.failed) { ok++; clearDraft(kn); st.ui.drafts[kt] = []; }
    }
    toast(`Saved ${ok} of ${filled.length} observations.`, ok === filled.length ? 'good' : 'warn');
    render();
  };
  const row = (r) => {
    const a = appOf(r.uid); const kn = noteKey(r.uid, ctx); const kt = `tags${kn.slice(4)}`;
    const tags = st.ui.drafts[kt] ?? (st.ui.drafts[kt] = []);
    const mine = (s.notes[r.uid] ?? []).filter((n) => n.ref?.sid === x.id && n.ref?.gno === g.no);
    return h('div', { class: ['wsrow', mine.length ? 'done' : null] },
      h('div', { class: 'wsl' }, h('span', { class: 'sl' }, roleIcon(s.round.game, r.sl.role, 16) ?? r.sl.label), h('div', null, h('div', { class: 'nm' }, personLink(r.uid, a?.name, ps)), h('div', { class: 'meta' }, a ? `${rolesText(a)} · ${a.current?.text ?? 'no rank'}` : ''))),
      h('div', { class: 'wsf' },
        field(kn, { multiline: true, rows: 1, maxlength: 500, oninput2: () => render(), placeholder: mine.length ? 'Add another note…' : 'What did you see?', 'aria-label': `Observation on ${a?.name ?? 'player'}` }),
        h('div', { class: 'chips' }, s.noteTags.slice(0, 8).map((t) => h('span', { class: ['tag', 'sm', tags.includes(t) ? 'on' : null], role: 'checkbox', 'aria-checked': String(tags.includes(t)), tabindex: 0, onclick: () => { const i = tags.indexOf(t); i >= 0 ? tags.splice(i, 1) : tags.push(t); render(); }, onkeydown: (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); const i = tags.indexOf(t); i >= 0 ? tags.splice(i, 1) : tags.push(t); render(); } } }, t))),
        mine.length ? h('div', { class: 'tiny dim' }, mine.map((n) => `${nameOf(n.by)}: ${noteText(n).slice(0, 80)}`).join(' · ')) : null),
      h('div', { class: 'wsr' }, a?.evalDone ? h('span', { class: 'good tiny' }, icon('check'), ' completed') : null));
  };
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, `Game ${pad2(g.no)}`), h('span', { class: ['pill', GSTATUS[g.status]?.[1]] }, GSTATUS[g.status]?.[0]), h('span', { class: 'muted small' }, `${sessionName(x)} · ${clock(g.publishedAt)}${g.doneAt ? `–${clock(g.doneAt)}` : ''}`),
      g.staff.length ? h('span', { class: 'dim small' }, icon('eye'), ` ${g.staff.map(nameOf).join(', ')}`) : null, h('div', { class: 'grow' }),
      h('span', { class: todo.length ? 'warnc small' : 'good small' }, todo.length ? `${todo.length} of ${ps.length} without an observation from this game` : 'Everyone has an observation'),
      h('button', { class: 'btn pri', w: true, disabled: !filled.length, onclick: saveAll }, filled.length ? `Save ${filled.length} observation${filled.length > 1 ? 's' : ''}` : 'Save observations')),
    h('p', { class: 'muted small', style: 'margin:-4px 0 12px' }, 'Quick observations, saved with this game and session. For the structured evaluation or to mark someone completed, open their profile (click the name).'),
    h('div', { class: 'ws' }, rows.map((list, side) => h('div', { class: ['wsteam', `s${side}`] }, h('div', { class: 'th' }, s.game.sides[side]), list.map(row)))));
}
function evalProfile(s, uid) {
  const a = s.appMap[uid];
  loadDetail(uid);
  const d = st.detail[uid]?.data;
  const games = [];
  for (const x of s.sessions) for (const g of x.games) if (g.status !== 'cancelled' && [0, 1].some((side) => Object.values(g.teams?.[side] ?? {}).includes(uid))) games.push({ x, g });
  const ctxKey = `evctx-${uid}`;
  const running = games.find(({ g }) => g.status === 'published');
  if (!(ctxKey in st.ui.drafts)) st.ui.drafts[ctxKey] = running ? `${running.x.id}:${running.g.no}` : games.length ? `${games[games.length - 1].x.id}:${games[games.length - 1].g.no}` : '';
  const [sid, gno] = String(st.ui.drafts[ctxKey]).split(':');
  return h('div', null,
    h('div', { class: 'head' }, avatar(a.name), h('div', null, h('h1', null, a.name), h('div', { class: 'muted small' }, `${a.username ? `@${a.username} · ` : ''}${a.ign ?? ''}`)), h('div', { class: 'grow' }),
      h('button', { class: ['btn sm', a.flags.shortlist ? 'go' : null], w: true, onclick: () => act('app.set', { uid, set: { shortlist: !a.flags.shortlist }, expect: { shortlist: a.flags.shortlist } }, { ok: 'Saved.' }) }, ib('pin', a.flags.shortlist ? 'On shortlist' : 'Shortlist')),
      h('button', { class: ['btn sm', a.evalDone ? 'go' : null], w: true, tip: 'Mark when you have seen enough of this player', onclick: () => act('app.set', { uid, set: { evalDone: !a.evalDone }, expect: null }, { ok: a.evalDone ? 'Marked as not completed.' : 'Evaluation marked completed.' }) }, ib('check', a.evalDone ? 'Evaluation completed' : 'Mark completed')),
      h('button', { class: 'btn sm', onclick: () => openProfile(uid) }, 'Full profile')),
    conflicts(a),
    h('div', { class: 'chips', style: 'margin-bottom:12px' }, trackPill(a.track), stagePill(a), h('span', { class: 'pill' }, rolesCell(a)), h('span', { class: 'pill' }, `Current ${a.current?.text ?? '—'}`), h('span', { class: 'pill' }, `Peak ${a.peak?.text ?? '—'}`), h('span', { class: 'pill' }, `${a.trials.done} games played`), a.returning ? h('span', { class: 'pill cool' }, `Returning · ${a.returning.team}`) : null),
    h('div', { class: 'grid g2' },
      h('div', null,
        h('div', { class: 'toolbar', style: 'margin-bottom:6px' }, h('h3', null, 'New observation'), h('div', { style: 'flex:1' }),
          h('select', { 'aria-label': 'Which game is this about?', onchange: (e) => { st.ui.drafts[ctxKey] = e.target.value; render(); } }, h('option', { value: '' }, 'Not about one game'), games.map(({ x, g }) => h('option', { value: `${x.id}:${g.no}`, selected: st.ui.drafts[ctxKey] === `${x.id}:${g.no}` }, `S#${x.no} Game ${pad2(g.no)}${g.status === 'published' ? ' (running)' : ''}`)))),
        observationForms(uid, { sid: sid || null, gno: gno ? Number(gno) : null }),
        h('h3', { style: 'margin:12px 0 6px' }, 'Observations from all managers'), notesList(uid)),
      h('div', null,
        h('div', { class: 'card' }, h('h3', { style: 'margin-bottom:6px' }, 'Trial games'),
          games.length ? games.map(({ x, g }) => { let pos = ''; for (const side of [0, 1]) for (const [slot, u] of Object.entries(g.teams?.[side] ?? {})) if (u === uid) pos = `${s.game.sides[side]} · ${s.game.slots.find((y) => y.id === slot)?.label ?? slot}`; const n = (s.notes[uid] ?? []).filter((nn) => nn.ref?.sid === x.id && nn.ref?.gno === g.no).length; return h('div', { class: 'small', style: 'margin-bottom:4px' }, h('b', null, `S#${x.no} Game ${pad2(g.no)}`), ` · ${pos} · ${GSTATUS[g.status]?.[0]}`, n ? h('span', { class: 'dim' }, ` · ${n} notes`) : null); }) : h('div', { class: 'muted small' }, 'No trial games yet.')),
        d ? h('div', { class: 'card', style: 'margin-top:12px' }, h('h3', { style: 'margin-bottom:6px' }, 'Attendance'), h('div', { class: 'chips' }, h('span', { class: 'pill' }, `Invited ${d.participation.invited}`), h('span', { class: 'pill good' }, `Attended ${d.participation.attended}`), d.participation.noShow ? h('span', { class: 'pill bad' }, `No-show ${d.participation.noShow}`) : null),
          d.inhouse ? h('div', { class: 'small muted', style: 'margin-top:8px' }, `Inhouse record: ${d.inhouse.wins} W · ${d.inhouse.losses} L`) : null) : null,
        h('div', { class: 'card', style: 'margin-top:12px' }, h('h3', { style: 'margin-bottom:6px' }, 'From the application'), h('dl', { class: 'kv' }, h('dt', null, 'Free days'), h('dd', null, daysCell(a.days)), h('dt', null, 'Commitment'), h('dd', null, commitText(a.commitment)), a.experience ? [h('dt', null, 'Experience'), h('dd', { style: 'white-space:pre-wrap' }, a.experience)] : null)),
        h('p', { class: 'muted tiny', style: 'margin-top:10px' }, 'Quick observation = a few words and tags. Structured evaluation = the criteria for this game. Evaluation completed = you have seen enough. Observations inform the managers: nothing here accepts, rejects or ranks anyone.'))));
}
function evalFeed(s) {
  const all = [];
  for (const [uid, notes] of Object.entries(s.notes)) for (const n of notes) all.push({ uid, n });
  all.sort((a, b) => (b.n.at ?? 0) - (a.n.at ?? 0));
  return h('div', null, h('div', { class: 'head' }, h('h1', null, 'Evaluations'), h('span', { class: 'muted small' }, 'Pick a game or a player on the left, or read the latest observations.')),
    all.length ? h('div', null, all.slice(0, 60).map(({ uid, n }) => h('div', { class: ['note', n.kind === 'eval' ? 'eval' : null] }, h('div', { class: 'meta' }, h('a', { href: href('evaluations', uid) }, h('b', null, nameOf(uid))), n.kind === 'eval' ? h('span', { class: 'pill cool sm' }, 'Evaluation') : null, n.rec ? h('span', { class: 'pill sm' }, `suggests ${recLabel(n.rec)}`) : null, h('span', null, `by ${nameOf(n.by)}`), h('span', null, ago(n.at)), n.where ? h('span', null, `· ${n.where}`) : null, (n.tags ?? []).map((t) => h('span', { class: 'tag' }, t))), h('div', { style: 'white-space:pre-wrap' }, noteText(n)))))
      : evalsEmpty(s));
}
