/* NTNUI E-Sport · Tryout Manager dashboard · Live Tryouts (the control room)
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope.
 *
 * Three panels: the player pool (left), the lobby builder or the games (middle), and running games, alerts and
 * rotation (right). Lobbies are drafts until a manager publishes them; nothing is ever placed or published for you. */
'use strict';

function sessionPeople(s, sess) {
  const v = st.voice && st.voice.sid === sess.id ? st.voice : null;
  const waiting = new Set((v?.waiting ?? []).filter((u) => s.appMap[u]));
  const { playing, drafting } = sessionGamesPlayers(sess);
  const invited = Object.entries(sess.invites).filter(([, x]) => !['replaced', 'cancelled'].includes(x.status));
  const all = new Set([...invited.map(([u]) => u), ...Object.keys(sess.checkedIn)]);
  const tabs = { waiting: [], available: [], playing: [], away: [], notin: [], absent: [], all: [] };
  for (const u of all) {
    const a = s.appMap[u]; if (!a) continue;
    const inv = sess.invites[u];
    const ci = Boolean(sess.checkedIn[u]);
    tabs.all.push(u);
    if (waiting.has(u)) tabs.waiting.push(u);
    if (playing.has(u)) tabs.playing.push(u);
    else if (ci && sess.away[u]) tabs.away.push(u);
    else if (ci) tabs.available.push(u);
    if (!ci && inv && ['pending', 'confirmed'].includes(inv.status)) tabs.notin.push(u);
    if (inv && ['reschedule', 'declined'].includes(inv.status) && !ci) tabs.absent.push(u);
  }
  for (const u of waiting) if (!all.has(u) && s.appMap[u]) { tabs.waiting.push(u); tabs.all.push(u); }
  return { tabs, waiting, playing, drafting, voice: v };
}
/** Evaluations with nothing written yet: who has played a trial game and still has no observation. */
function evalsEmpty(s) {
  const todo = (s.apps ?? []).filter((a) => (a.trials?.done ?? 0) > 0 && !(s.notes?.[a.uid] ?? []).length).slice(0, 24);
  return emptyState({ ic: 'evals', title: 'No observations yet', text: todo.length ? `${plural(todo.length, 'player has', 'players have')} played a trial game without an observation:` : 'Observations are private to managers and never shown to applicants.',
    extra: todo.length ? h('div', { class: 'chips center' }, todo.map((a) => h('a', { class: 'pill', href: href('evaluations', a.uid) }, a.name))) : null,
    steps: todo.length ? null : ['Open a completed game on the left to write about both teams at once.', 'Or pick a player and write what you saw.', 'Mark "evaluation completed" when you have seen enough (nothing is scored).'] });
}
const LONG_WAIT = 25 * 60_000;
function viewGames(s) {
  const sessions = s.sessions.filter((x) => x.status !== 'cancelled');
  const sess = currentSession();
  if (!sess || !sessions.length) return h('div', { class: 'content' }, emptyState({ ic: 'games', title: 'No tryout session yet', text: 'Trial games are run here on the tryout day.', actions: h('a', { class: 'btn pri', href: href('sessions') }, 'Go to Sessions'), steps: ['Create a session under Sessions and invite players.', 'On the day, start it here and check players in.', 'Prepare lobbies, then publish each game when it is ready.'] }));
  const P = sessionPeople(s, sess);
  const live = sess.status === 'live';
  const games = sess.games.filter((g) => g.status !== 'cancelled');
  const running = games.filter((g) => g.status === 'published').length;
  const counter = (n, label, tab, tone = null) => h('button', { class: ['c', tone], onclick: tab ? () => { st.ui.ptab = tab; render(); } : null, disabled: !tab }, h('b', { class: 'num' }, String(n)), h('span', null, label));
  const lastGame = [...games].reverse()[0];
  const open = st.arg ? sess.games.find((g) => String(g.no) === st.arg) : null;
  if (open) ensureBuilder(sess, open); else st.ui.build = null;
  const zero = P.tabs.available.filter((u) => !s.appMap[u]?.trials.done).length;
  const canRun = ['planned', 'live'].includes(sess.status);
  return h('div', { class: 'livewrap ticks' },
    h('div', { class: 'livehead' },
      sessions.length > 1 ? h('div', { class: 'seg stabs', role: 'tablist', 'aria-label': 'Session' }, sessions.filter((x) => x.status !== 'ended' || x.id === sess.id || sessions.length < 5).map((x) => h('button', { role: 'tab', class: x.id === sess.id ? 'on' : null, 'aria-selected': String(x.id === sess.id), onclick: () => go('games', null, { s: x.id }) }, x.status === 'live' ? h('span', { class: 'dot live' }) : null, x.name || `#${x.no}`, h('span', { class: 'dim tiny' }, ` ${day(x.start)}`))))
        : h('h2', null, sessionName(sess)),
      live ? h('span', { class: 'pill good' }, h('span', { class: 'dot live' }), `Live${sess.startedAt ? ` · ${dur(Date.now() - sess.startedAt)}` : ''}`) : h('span', { class: 'pill' }, sess.status === 'planned' ? `Starts ${when(sess.start)}` : 'Ended'),
      h('div', { class: 'counters' }, counter(Object.values(sess.invites).filter((v) => v.status === 'confirmed').length, 'Confirmed', 'all'), counter(Object.keys(sess.checkedIn).length, 'Checked in', 'available'),
        counter(P.voice ? P.tabs.waiting.length : '–', 'In waiting room', 'waiting'), counter(P.tabs.available.length, 'Available', 'available'), counter(zero, 'No game yet', 'available', zero ? 'warn' : null), counter(running, 'Running', null), counter(P.tabs.notin.length, 'Not here yet', 'notin')),
      h('div', { class: 'grow' }),
      sess.links.text ? h('a', { class: 'btn ghost icon', href: sess.links.text, target: '_blank', rel: 'noopener', tip: 'Open the session chat in Discord' }, icon('msg')) : null,
      sess.links.waiting ? h('a', { class: 'btn ghost icon', href: sess.links.waiting, target: '_blank', rel: 'noopener', tip: 'Open the waiting room in Discord' }, icon('volume')) : null,
      sess.status === 'planned' ? h('button', { class: 'btn go', w: true, onclick: async () => { if (await confirmBox(`Start ${sessionName(sess)}?`, 'Opens the session chat and the waiting room and lets confirmed players in.', { yes: 'Start session' })) await act('session.start', { sid: sess.id }, { ok: (r) => r.text ?? 'Session started.' }); } }, ib('play', 'Start session')) : null,
      live ? h('button', { class: 'btn', w: true, tip: 'Check in everyone with an invitation who is in the waiting room', onclick: () => act('session.checkinWaiting', { sid: sess.id }, { ok: (r) => `Checked in ${r.added} (${r.inRoom} in the waiting room).` }) }, ib('check', 'Check in waiting room')) : null,
      canRun ? h('button', { class: 'btn pri', w: true, onclick: () => newGame(sess, null) }, ib('plus', 'New lobby')) : null,
      canRun && lastGame ? h('button', { class: 'btn', w: true, tip: `Prepare a new lobby with the same teams as Game ${pad2(lastGame.no)}`, onclick: () => newGame(sess, lastGame.no) }, ib('copy', `Copy G${pad2(lastGame.no)}`)) : null,
      live ? h('button', { class: 'btn ghost icon', w: true, tip: 'Repair channels: recreate missing ones and fix permissions', onclick: () => act('session.repair', { sid: sess.id }, { ok: (r) => r.text ?? 'Channels checked.' }) }, icon('wrench')) : null,
      live ? h('button', { class: 'btn danger', w: true, onclick: async () => { if (await confirmBox(`End ${sessionName(sess)}?`, 'The session chat and voice channels close. Games and observations are kept.', { yes: 'End session', danger: true })) await act('session.end', { sid: sess.id }, { ok: 'Session ended.' }); } }, 'End') : null),
    sess.problems.length ? h('div', { class: 'banner off' }, icon('alert'), h('span', null, sess.problems.join(' · '))) : null,
    h('div', { class: 'liveview three' },
      playerPanel(s, sess, P),
      h('div', { class: 'colM', 'data-scroll': `games-m-${sess.id}` },
        open ? builderView(s, sess, P) : [
          h('div', { class: 'toolbar', style: 'margin-bottom:12px' }, h('div', { class: 'seg', role: 'tablist' },
            h('button', { class: st.ui.rtab === 'games' ? 'on' : null, role: 'tab', onclick: () => { st.ui.rtab = 'games'; render(); } }, 'Games'),
            h('button', { class: st.ui.rtab === 'rotation' ? 'on' : null, role: 'tab', onclick: () => { st.ui.rtab = 'rotation'; render(); } }, 'Rotation')),
          h('span', { class: 'muted small' }, st.ui.rtab === 'games' ? 'Drag players from the left onto a lobby, or open a lobby to build it slot by slot.' : 'Who has played which game. Nothing is placed automatically.')),
          st.ui.rtab === 'rotation' ? rotation(s, sess, P) : gameCards(s, sess, P)]),
      railPanel(s, sess, P)));
}
async function newGame(sess, copyFrom) {
  const r = await act('game.new', { sid: sess.id, copyFrom }, { ok: (x) => `Game ${pad2(x.no)} created as a draft.` });
  if (r && !r.failed) go('games', String(r.no), { ...st.q, s: sess.id });
}
// ── player pool (left) ──────────────────────────────────────
function playerPanel(s, sess, P) {
  const tab = st.ui.ptab in P.tabs ? st.ui.ptab : 'available';
  const q = draft('q-players').toLowerCase();
  const roleF = st.ui.drafts['role-players'] ?? '';
  const sort = st.ui.drafts['sort-players'] ?? 'games';
  const build = st.ui.build && st.arg && String(st.ui.build.no) === st.arg && st.ui.build.sid === sess.id ? st.ui.build : null;
  const inBuild = new Set(build ? [0, 1].flatMap((side) => Object.values(build.teams[side])) : []);
  const waitMs = (u) => waitOf(sess, u)?.ms ?? -1;
  let list = P.tabs[tab].map((u) => s.appMap[u]).filter(Boolean)
    .filter((a) => !q || `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q))
    .filter((a) => !roleF || a.primary === roleF || a.secondary === roleF);
  list.sort(sort === 'rank' ? (a, b) => rankScore(rankOf(b)) - rankScore(rankOf(a)) : sort === 'name' ? (a, b) => (a.name ?? '').localeCompare(b.name ?? '') : sort === 'wait' ? (a, b) => waitMs(b.uid) - waitMs(a.uid)
    : (a, b) => (a.trials.done - b.trials.done) || (waitMs(b.uid) - waitMs(a.uid)));
  const labels = { available: 'Available', waiting: 'Waiting room', playing: 'Playing', away: 'Away', notin: 'Not here', absent: 'Can\'t come', all: 'All' };
  return h('div', { class: 'colL', 'aria-label': 'Players' },
    h('div', { class: 'ptabs', role: 'tablist', 'aria-label': 'Players' }, Object.keys(labels).map((k) => h('button', { class: tab === k ? 'on' : null, role: 'tab', 'aria-selected': String(tab === k), onclick: () => { st.ui.ptab = k; render(); } }, labels[k], h('i', null, k === 'waiting' && !P.voice ? '?' : String(P.tabs[k].length))))),
    h('div', { class: 'toolbar pfilter' },
      field('q-players', { type: 'search', placeholder: 'Search players', 'aria-label': 'Search players', style: 'flex:1;min-width:90px', oninput2: () => render() }),
      h('select', { 'aria-label': 'Role filter', onchange: (e) => { st.ui.drafts['role-players'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any role'), s.game.roles.map((r) => h('option', { value: r.id, selected: roleF === r.id }, r.label))),
      h('select', { 'aria-label': 'Sort players', onchange: (e) => { st.ui.drafts['sort-players'] = e.target.value; render(); } }, [['games', 'Fewest games'], ['wait', 'Waiting longest'], ['rank', 'Current rank'], ['name', 'Name']].map(([v, l]) => h('option', { value: v, selected: sort === v }, l)))),
    tab === 'waiting' && !P.voice ? h('div', { class: 'muted small', style: 'padding:0 12px 6px' }, sess.status === 'live' ? 'Reading the waiting room from Discord…' : 'The waiting room opens when the session starts.') : null,
    tab === 'away' ? h('div', { class: 'muted tiny', style: 'padding:0 12px 6px' }, 'Checked in but taking a break: they are skipped when you build lobbies until you bring them back.') : null,
    h('div', { class: 'pscroll', 'data-scroll': `pool-${sess.id}-${tab}`, onDragOver: (e) => { if (build) { e.preventDefault(); } }, onDrop: (e) => { if (!build) return; e.preventDefault(); const d = readDrag(e); if (d?.from) builderEdit((t) => { delete t[d.from.side][d.from.slot]; }); } },
      list.length ? h('div', { class: 'pool' }, list.map((a) => playerChip(s, sess, a, P, { build, inBuild, roleF })))
        : h('div', { class: 'empty small' }, { waiting: 'Nobody in the waiting room.', available: sess.status === 'live' ? 'Nobody available. Check people in from the waiting room.' : 'Check-in opens when the session starts.', playing: 'No game is running.', away: 'Nobody is away.', notin: 'Everyone is checked in.', absent: 'Nobody.', all: 'Nobody is invited to this session yet.' }[tab])),
    h('div', { class: 'muted tiny pfoot' }, build ? 'Drag onto a slot, or press Enter on a player and then Enter on a slot. Esc cancels.' : 'Drag a player onto a lobby, or open a lobby to place players by slot.'));
}
function playerChip(s, sess, a, P, { build, inBuild, roleF }) {
  const busyNo = P.playing.get(a.uid);
  const thisGame = build && String(busyNo) === String(build.no);
  const busy = busyNo && !thisGame;
  const picked = st.ui.picked?.uid === a.uid;
  const ci = Boolean(sess.checkedIn[a.uid]);
  const away = Boolean(sess.away[a.uid]);
  const w = waitOf(sess, a.uid);
  const canDrag = ['planned', 'live'].includes(sess.status) && !busy && !away; // drag onto a lobby card or a slot (2.3 fix)
  const inVoice = P.waiting.has(a.uid);
  const draftNo = P.drafting.get(a.uid);
  const chip = h('div', {
    class: ['chip', busy ? 'busy' : null, picked ? 'picked' : null, roleF && a.primary === roleF ? 'prefer' : roleF && a.secondary === roleF ? 'second' : null, inBuild.has(a.uid) ? 'quiet' : null, away ? 'away' : null, w?.ms > LONG_WAIT ? 'longwait' : null],
    draggable: canDrag ? 'true' : null, tabindex: 0, role: 'button', 'aria-pressed': picked ? 'true' : 'false', 'data-k': `pchip-${a.uid}`,
    'aria-label': `${a.name}, ${rolesText(a)}, ${a.trials.done} games played${busy ? `, playing Game ${pad2(busyNo)}` : ''}${w?.ms != null ? `, waiting ${dur(w.ms)}` : ''}`,
    onDragStart: (e) => { e.dataTransfer.setData('text/plain', JSON.stringify({ uid: a.uid })); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); st.ui.dragUid = a.uid; highlightSlots(a.uid); },
    onDragEnd: (e) => { e.currentTarget.classList.remove('dragging'); st.ui.dragUid = null; highlightSlots(null); },
    onKeydown: (e) => { if (e.key === 'Enter' && build && !busy) { st.ui.picked = picked ? null : { uid: a.uid }; render(); } if (e.key === 'p') openProfile(a.uid, P.tabs.all); },
    onClick: (e) => { if (e.target.closest('button,a')) return; if (build && !busy) { st.ui.picked = picked ? null : { uid: a.uid }; render(); } else openProfile(a.uid, P.tabs.all); },
  },
  h('span', { class: ['av', inVoice ? 'voice' : null], title: inVoice ? 'In the waiting room voice channel' : null }, initials(a.name)),
  h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? h('span', { class: 'mk', title: 'Shortlisted' }, icon('pin')) : null),
    h('div', { class: 'meta' }, rolesCell(a, { short: true }), ` ${a.current?.text ?? 'no rank'}`,
      busyNo ? h('span', { class: 'good' }, ` · ${thisGame ? 'in this lobby' : `playing G${pad2(busyNo)}`}`) : draftNo ? h('span', { class: 'cool', title: 'Reserved in a lobby that is being prepared' }, ` · reserved G${pad2(draftNo)}`) : null,
      w?.ms != null && !busyNo ? h('span', { class: w.ms > LONG_WAIT ? 'warnc' : 'dim' }, ` · ${dur(w.ms)}`) : null)),
  sess.status === 'live' && !ci ? h('button', { class: 'btn sm go', w: true, tip: 'Check in', onclick: () => act('session.checkin', { sid: sess.id, uid: a.uid, on: true }, { ok: `${a.name} checked in.` }) }, 'Check in') : null,
  sess.status === 'live' && ci && !busyNo ? h('button', { class: 'btn sm ghost icon', w: true, tip: away ? 'Back from a break' : 'Away for a moment (skip in lobbies)', onclick: () => act('session.away', { sid: sess.id, uid: a.uid, on: !away }, { ok: away ? `${a.name} is back.` : `${a.name} is away.` }) }, icon(away ? 'arrowL' : 'coffee')) : null,
  h('button', { class: 'btn sm ghost icon', tip: 'Quick observation', 'aria-label': `Quick observation on ${a.name}`, 'data-pop': 1, onclick: (e) => quickNote(e.currentTarget, a.uid, sess, busyNo) }, icon('edit')),
  h('span', { class: ['gp', a.trials.done ? null : 'zero'], title: `${a.trials.done} games played${a.trials.planned ? `, ${a.trials.planned} planned` : ''}` }, String(a.trials.done)));
  return chip;
}
function quickNote(anchor, uid, sess, gno) {
  openPop(anchor, () => {
    const cur = sess ? st.snap.sessionMap[sess.id] : null;
    const running = cur?.status === 'live' ? cur.games.filter((g) => g.status === 'published') : [];
    const move = (target, label) => h('button', { class: 'btn sm', w: true, onclick: () => act('session.move', { sid: cur.id, uid, target }, { ok: `${nameOf(uid)} moved to ${label}.` }) }, label);
    return h('div', { style: 'width:360px' }, h('h4', null, `Observation · ${nameOf(uid)}${gno ? ` · Game ${pad2(gno)}` : ''}`), observationForms(uid, { sid: sess?.id ?? null, gno: gno ?? null }),
      cur?.status === 'live' ? [h('h4', null, 'Move in voice'), h('div', { class: 'actions', style: 'padding:0 6px 6px' }, move('wait', 'Waiting room'), running.map((g) => [0, 1].map((side) => move(`g${g.no}:${side}`, `G${pad2(g.no)} ${st.snap.game.sides[side]}`))))] : null,
      h('button', { class: 'linkbtn small', onclick: () => { st.ui.pop = null; openProfile(uid); } }, 'Open full profile →'));
  });
}
function readDrag(e) { try { return JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return null; } }
function highlightSlots(uid) {
  const a = uid ? appOf(uid) : null;
  for (const el of document.querySelectorAll('.slot[data-role]')) {
    const r = el.getAttribute('data-role');
    el.classList.toggle('ready', Boolean(a && r && (a.primary === r || a.secondary === r)));
  }
}
// ── lobbies and games (middle) ──────────────────────────────
const GSTATUS = { draft: ['Draft', 'info'], published: ['Running', 'good'], done: ['Completed', 'quiet'], cancelled: ['Cancelled', 'quiet'] };
function gameCards(s, sess, P) {
  const by = { published: [], draft: [], done: [], cancelled: [] };
  for (const g of sess.games) (by[g.status] ??= []).push(g);
  if (!sess.games.length) return h('div', { class: 'card empty' }, h('p', null, 'No lobbies yet.'), ['planned', 'live'].includes(sess.status) ? h('button', { class: 'btn pri', w: true, onclick: () => newGame(sess, null) }, ib('plus', 'New lobby')) : null);
  const group = (title, list, sub) => (list.length ? h('section', { class: 'ggroup' }, h('h3', null, title, h('span', { class: 'dim small' }, ` ${list.length}`), sub ? h('span', { class: 'muted small' }, ` · ${sub}`) : null), h('div', { class: 'games' }, [...list].reverse().map((g) => gameCard(s, sess, g, P)))) : null);
  return h('div', null,
    group('Running', by.published, 'published to the players'),
    group('Being prepared', by.draft, 'drafts: only managers see them until you publish'),
    by.done.length ? h('details', { class: 'ggroup fold', open: LS.get('gDone', true) || null, onToggle: (e) => LS.set('gDone', e.currentTarget.open) }, h('summary', null, h('h3', null, 'Completed', h('span', { class: 'dim small' }, ` ${by.done.length}`), h('span', { class: 'muted small' }, ' · write observations while it is fresh'))), h('div', { class: 'games' }, [...by.done].reverse().map((g) => gameCard(s, sess, g, P)))) : null,
    by.cancelled.length ? h('button', { class: 'btn ghost sm', style: 'margin-top:10px', onclick: () => { st.ui.showCancelled = !st.ui.showCancelled; render(); } }, st.ui.showCancelled ? 'Hide cancelled' : `Show ${by.cancelled.length} cancelled`) : null,
    st.ui.showCancelled ? group('Cancelled', by.cancelled) : null);
}
function gameCard(s, sess, g, P) {
  const teams = g.edit ?? g.teams;
  const vc = P.voice?.games?.[g.no];
  const [label, cls] = GSTATUS[g.status] ?? [g.status, ''];
  const live = sess.status === 'live';
  const canEdit = ['draft', 'published'].includes(g.status) && ['planned', 'live'].includes(sess.status);
  const b = st.ui.builds[buildKey(sess.id, g.no)];
  const local = b && (b.dirty || b.saving);
  const dropOnSide = (side) => ({
    onDragOver: (e) => { if (canEdit) { e.preventDefault(); e.currentTarget.classList.add('over'); } },
    onDragLeave: (e) => e.currentTarget.classList.remove('over'),
    onDrop: async (e) => {
      e.preventDefault(); e.currentTarget.classList.remove('over');
      const d = readDrag(e); if (!d?.uid || !canEdit) return;
      const busy = P.playing.get(d.uid);
      if (busy && busy !== g.no) return toast(`${nameOf(d.uid)} is playing Game ${pad2(busy)} right now.`, 'bad');
      const next = [{ ...(teams[0] ?? {}) }, { ...(teams[1] ?? {}) }];
      for (const sd of [0, 1]) for (const [k, v] of Object.entries(next[sd])) if (v === d.uid) delete next[sd][k];
      const a = appOf(d.uid);
      const free = s.game.slots.filter((x) => !next[side][x.id]);
      const slot = free.find((x) => x.role && x.role === a?.primary) ?? free.find((x) => x.role && x.role === a?.secondary) ?? free[0];
      if (!slot) return toast(`${s.game.sides[side]} is full. Open the lobby to swap players.`, 'warn');
      next[side][slot.id] = d.uid;
      await act('game.roster', { sid: sess.id, no: g.no, teams: next, base: g.rev }, { ok: `${a?.name ?? 'Player'} added to ${s.game.sides[side]} (${slot.label}).${g.status === 'published' ? ' Not published yet.' : ''}` });
    },
  });
  const elapsed = g.status === 'published' && g.publishedAt ? Date.now() - g.publishedAt : null;
  return h('div', { class: ['gcard', g.status] },
    h('div', { class: 'gh' }, h('b', null, `Game ${pad2(g.no)}`), h('span', { class: ['pill', cls] }, label),
      g.unpublished ? h('span', { class: 'pill warn', title: 'Roster changes not published yet' }, 'unpublished changes') : null,
      local ? h('span', { class: 'pill warn' }, 'saving…') : null,
      elapsed != null ? h('span', { class: 'pill quiet', title: 'Time since it was published' }, icon('timer'), dur(elapsed)) : h('span', { class: 'muted small' }, g.at ? clock(g.at) : ''),
      g.staff.length ? h('span', { class: 'dim tiny', title: 'Managers / observers' }, icon('eye'), ` ${g.staff.map(nameOf).join(', ')}`) : null,
      h('div', { class: 'grow' }),
      canEdit ? h('button', { class: 'btn sm', onclick: () => go('games', String(g.no), { ...st.q, s: sess.id }) }, g.status === 'draft' ? 'Build lobby' : 'Edit / substitute') : null,
      g.status === 'done' ? h('button', { class: 'btn sm', onclick: () => go('evaluations', null, { s: sess.id, g: String(g.no) }) }, ib('evals', 'Write observations')) : null),
    h('div', { class: 'mini' }, [0, 1].map((side) => h('div', { class: [`side${side}`, 'drop'], ...dropOnSide(side) },
      h('div', { class: 'small sidehd' }, s.game.sides[side], vc ? h('span', { class: 'dim', title: 'In the team voice channel now' }, ' · ', icon('volume'), ` ${vc[side].length}`) : null,
        g.voiceLinks?.[side] ? h('a', { class: 'dim', href: g.voiceLinks[side], target: '_blank', rel: 'noopener', title: 'Open the team voice channel in Discord', onclick: (e) => e.stopPropagation() }, ' ', icon('external')) : null),
      s.game.slots.map((sl) => { const u = teams?.[side]?.[sl.id]; return h('div', { class: 'sl' }, h('em', null, roleIcon(s.round.game, sl.role, 14) ?? sl.label), u ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); quickNote(e.currentTarget, u, sess, g.no); }, 'data-pop': 1, class: ['plink', vc && !vc[side].includes(u) && g.status === 'published' ? 'novoice' : null], title: vc && !vc[side].includes(u) && g.status === 'published' ? 'Not in the team voice channel' : null }, nameOf(u)) : h('span', { class: 'dim' }, '—')); })))),
    g.warnings.filter((w) => w.level !== 'info').length ? h('div', { class: 'warns' }, g.warnings.filter((w) => w.level !== 'info').slice(0, 4).map((w) => h('div', { class: w.level }, w.text))) : null,
    canEdit || g.status === 'published' ? h('div', { class: 'actions' },
      g.status === 'draft' && live ? h('button', { class: 'btn sm pri', w: true, disabled: local, onclick: () => publishGameFlow(s, sess, g) }, 'Publish') : null,
      g.status === 'draft' && !live ? h('span', { class: 'muted small' }, 'Publish once the session is live.') : null,
      g.status === 'published' && g.unpublished ? h('button', { class: 'btn sm pri', w: true, onclick: () => publishGameFlow(s, sess, g) }, 'Publish changes') : null,
      g.status === 'published' ? h('button', { class: 'btn sm', w: true, tip: 'Move the players into their team voice channels', onclick: () => act('game.voice', { sid: sess.id, no: g.no, to: 'team' }, { ok: voiceText }) }, ib('volume', 'To team voice')) : null,
      g.status === 'published' ? h('button', { class: 'btn sm', w: true, onclick: () => act('game.voice', { sid: sess.id, no: g.no, to: 'wait' }, { ok: voiceText }) }, ib('undo', 'Waiting room')) : null,
      g.status === 'published' ? h('button', { class: 'btn sm go', w: true, onclick: async () => { if (await confirmBox(`Complete Game ${pad2(g.no)}?`, 'Players go back to the waiting room and the game counts as played.', { yes: 'Complete game' })) await act('game.finish', { sid: sess.id, no: g.no }, { ok: `Game ${pad2(g.no)} completed.` }); } }, ib('check', 'Complete')) : null,
      canEdit ? h('button', { class: 'btn sm ghost icon', 'data-pop': 1, tip: 'More', onclick: (e) => openPop(e.currentTarget, () => gameMenu(s, sess, g)) }, icon('more')) : null) : null);
}
const voiceText = (r) => `Moved ${r.moved ?? 0}.${r.notInVoice?.length ? ` Not in voice: ${r.notInVoice.join(', ')}.` : ''}${r.failed?.length ? ` Couldn't move: ${r.failed.join(', ')}.` : ''}${r.skipped ? ` ${r.skipped} test players skipped.` : ''}`;
function gameMenu(s, sess, g) {
  const k = `gtime-${g.no}`;
  if (!(k in st.ui.drafts)) st.ui.drafts[k] = g.at ? clock(g.at) : '';
  return h('div', { style: 'width:250px' },
    h('h4', null, 'Planned time'), h('div', { class: 'toolbar', style: 'padding:0 6px' }, field(k, { type: 'time', style: 'flex:1' }), h('button', { class: 'btn sm', w: true, onclick: () => { st.ui.pop = null; return act('game.time', { sid: sess.id, no: g.no, at: draft(k) }, { ok: 'Time saved.' }); } }, 'Save')),
    h('h4', null, 'Game'),
    h('div', { class: 'opt', onclick: () => { st.ui.pop = null; staffMenuFor(sess, g); } }, icon('eye'), 'Managers / observers…'),
    g.unpublished ? h('div', { class: 'opt', onclick: () => { st.ui.pop = null; act('game.discard', { sid: sess.id, no: g.no }, { ok: 'Unpublished changes discarded.' }); } }, icon('undo'), 'Discard unpublished changes') : null,
    h('div', { class: 'opt', onclick: () => { st.ui.pop = null; newGame(sess, g.no); } }, icon('copy'), 'New lobby with these teams'),
    h('div', { class: 'opt badc', onclick: async () => { st.ui.pop = null; if (await confirmBox(`Cancel Game ${pad2(g.no)}?`, g.status === 'published' ? 'The game ends now and players go back to the waiting room. It doesn\'t count as played.' : 'The draft is removed.', { yes: 'Cancel game', danger: true })) await act('game.cancel', { sid: sess.id, no: g.no }, { ok: 'Game cancelled.' }); } }, icon('x'), 'Cancel game'));
}
async function staffMenuFor(sess, g) {
  if (!st.managers) { try { st.managers = (await api(`/rounds/${encodeURIComponent(st.cid)}/managers`)).managers; } catch (err) { toast(err.message, 'bad'); return; } }
  const chosen = new Set(g.staff);
  openModal({
    render: () => ({
      title: `Managers and observers · Game ${pad2(g.no)}`,
      body: h('div', null, h('p', { class: 'muted small' }, 'Who runs or watches this game, so everyone knows who writes the observations. Nothing is sent to the players.'),
        st.managers.map((m) => h('label', { class: 'opt check' }, h('input', { type: 'checkbox', checked: chosen.has(m.uid), onchange: (e) => { e.target.checked ? chosen.add(m.uid) : chosen.delete(m.uid); } }), m.name))),
      foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn pri', w: true, onclick: async () => { const r = await act('game.staff', { sid: sess.id, no: g.no, uids: [...chosen] }, { ok: 'Saved.' }); if (r && !r.failed) closeModal(); } }, 'Save')],
    }),
  });
}
async function publishGameFlow(s, sess, g) {
  await flushBuilders(true);
  g = st.snap.sessionMap[sess.id]?.games.find((x) => x.no === g.no) ?? g;
  const teams = g.edit ?? g.teams;
  const blocks = g.warnings.filter((w) => w.level === 'block');
  if (blocks.length) return toast(`Fix these first: ${blocks.map((w) => w.text).join(' · ')}`, 'bad', 7000);
  const changes = [];
  if (g.status === 'published') for (const side of [0, 1]) for (const sl of s.game.slots) { const a = g.teams?.[side]?.[sl.id]; const b = g.edit?.[side]?.[sl.id]; if (a !== b) changes.push(`${s.game.sides[side]} ${sl.label}: ${a ? nameOf(a) : 'empty'} → ${b ? nameOf(b) : 'empty'}`); }
  const roster = h('div', { class: 'mini', style: 'margin-top:8px' }, [0, 1].map((side) => h('div', { class: `side${side}` }, h('b', null, s.game.sides[side]), s.game.slots.map((sl) => h('div', { class: 'sl' }, h('em', null, sl.label), teams?.[side]?.[sl.id] ? nameOf(teams[side][sl.id]) : '—')))));
  const ok = await confirmBox(g.status === 'published' ? `Publish changes to Game ${pad2(g.no)}?` : `Publish Game ${pad2(g.no)}?`,
    [h('p', null, g.status === 'published' ? 'The game card in the session chat is updated, voice access changes and the players who changed are pinged.' : 'The bot posts the game card, creates the team voice channels and pings the players.'),
      changes.length ? h('div', { class: 'small' }, changes.map((c) => h('div', null, c))) : roster,
      g.warnings.filter((w) => w.level === 'warn').length ? h('div', { class: 'warns', style: 'margin-top:8px' }, g.warnings.filter((w) => w.level === 'warn').map((w) => h('div', { class: 'warn' }, w.text))) : null],
    { yes: g.status === 'published' ? 'Publish changes' : 'Publish game' });
  if (!ok) return;
  const r = await act('game.publish', { sid: sess.id, no: g.no, base: g.rev }, { ok: (x) => x.text ?? 'Published.' });
  if (r && !r.failed && r.problems?.length) toast(r.problems.join(' · '), 'warn', 8000);
}

// ── right rail: running games, alerts, after-game shortcuts ──
function railPanel(s, sess, P) {
  const running = sess.games.filter((g) => g.status === 'published');
  const done = sess.games.filter((g) => g.status === 'done').slice(-4).reverse();
  const alerts = [];
  const avail = P.tabs.available.map((u) => ({ u, w: waitOf(sess, u) })).filter((x) => x.w && !x.w.playing);
  const long = avail.filter((x) => x.w.ms > LONG_WAIT).sort((a, b) => b.w.ms - a.w.ms);
  const zero = avail.filter((x) => !s.appMap[x.u]?.trials.done && !x.w.played);
  if (long.length) alerts.push({ level: 'warn', text: `${plural(long.length, 'player has', 'players have')} waited over ${LONG_WAIT / 60_000} min: ${long.slice(0, 4).map((x) => nameOf(x.u)).join(', ')}${long.length > 4 ? '…' : ''}`, tab: 'available' });
  if (zero.length) alerts.push({ level: 'warn', text: `${plural(zero.length, 'player is', 'players are')} still waiting for a first game.`, tab: 'available' });
  for (const g of sess.games) if (g.status === 'published' && g.unpublished) alerts.push({ level: 'warn', text: `Game ${pad2(g.no)} has changes that aren't published.`, game: g.no });
  for (const g of sess.games) for (const w of g.warnings.filter((x) => x.level === 'block' && ['draft', 'published'].includes(g.status))) alerts.push({ level: 'block', text: `G${pad2(g.no)}: ${w.text}`, game: g.no });
  for (const g of running) { const vc = P.voice?.games?.[g.no]; if (!vc) continue; const missing = [0, 1].flatMap((side) => Object.values(g.teams?.[side] ?? {}).filter((u) => u && !vc[side].includes(u))); if (missing.length) alerts.push({ level: 'info', text: `G${pad2(g.no)}: not in team voice: ${missing.map(nameOf).join(', ')}`, game: g.no }); }
  const notin = P.tabs.notin.length;
  if (sess.status === 'live' && notin) alerts.push({ level: 'info', text: `${plural(notin, 'invited player hasn\'t', 'invited players haven\'t')} checked in.`, tab: 'notin' });
  if (P.voice?.stale) alerts.push({ level: 'info', text: 'Voice presence couldn\'t be read just now (it retries every few seconds).' });
  return h('div', { class: 'colR', 'data-scroll': `games-r-${sess.id}`, 'aria-label': 'Running games and alerts' },
    h('section', null, h('h3', null, 'Running', h('span', { class: 'dim small' }, ` ${running.length}`)),
      running.length ? running.map((g) => h('button', { class: 'rgame', onclick: () => go('games', String(g.no), { ...st.q, s: sess.id }) }, h('b', null, `G${pad2(g.no)}`), h('span', { class: 'grow' }, g.staff.length ? g.staff.map(nameOf).join(', ') : h('span', { class: 'dim' }, 'no observer')), h('span', { class: 'num' }, icon('timer'), g.publishedAt ? dur(Date.now() - g.publishedAt) : '—')))
        : h('div', { class: 'muted small' }, 'No game is running.')),
    h('section', null, h('h3', null, 'Alerts', alerts.length ? h('span', { class: 'badge' }, String(alerts.length)) : null),
      alerts.length ? h('div', { class: 'list' }, alerts.slice(0, 10).map((x) => h('div', { class: 'it small', role: x.tab || x.game ? 'button' : null, tabindex: x.tab || x.game ? 0 : null, onclick: () => { if (x.tab) { st.ui.ptab = x.tab; render(); } else if (x.game) go('games', String(x.game), { ...st.q, s: sess.id }); } }, h('span', { class: ['lv', x.level] }), h('div', { class: 'grow' }, x.text))))
        : h('div', { class: 'good small' }, 'All good.')),
    done.length ? h('section', null, h('h3', null, 'Just finished'),
      done.map((g) => { const players = [0, 1].flatMap((side) => Object.values(g.teams?.[side] ?? {})).filter(Boolean); const without = players.filter((u) => !(s.notes[u] ?? []).some((n) => n.ref?.sid === sess.id && n.ref?.gno === g.no)).length;
        return h('button', { class: 'rgame', onclick: () => go('evaluations', null, { s: sess.id, g: String(g.no) }) }, h('b', null, `G${pad2(g.no)}`), h('span', { class: 'grow' }, without ? `${without} without an observation` : h('span', { class: 'good' }, 'all observed')), icon('evals')); })) : null,
    h('section', null, h('h3', null, 'Shortcuts'), h('div', { class: 'actions' },
      h('button', { class: 'btn sm', onclick: () => { st.ui.rtab = 'rotation'; go('games', null, { ...st.q, s: sess.id }); } }, ib('grid', 'Rotation')),
      h('button', { class: 'btn sm', onclick: () => go('evaluations', null, { s: sess.id }) }, ib('evals', 'Evaluations')),
      h('a', { class: 'btn sm', href: href('sessions', sess.id) }, ib('sessions', 'Session details')))));
}
// ── lobby builder (one per game, kept while you switch games or pages) ──
// Every lobby has its own state (undo/redo, unsaved changes). Changes save themselves after a short pause; switching
// to another game, another page or another round saves them AT ONCE, to the round they belong to (2.3 fix: changes
// made in the last moment before navigating away were lost).
const cloneTeams = (t) => [{ ...(t?.[0] ?? {}) }, { ...(t?.[1] ?? {}) }];
const buildKey = (sid, no, cid = st.cid) => `${cid}|${sid}|${no}`;
function syncBuilder() {
  const s = st.snap; if (!s) return;
  for (const [k, b] of Object.entries(st.ui.builds)) {
    if (b.cid !== st.cid) continue;
    const g = s.sessionMap[b.sid]?.games.find((x) => x.no === b.no);
    if (!g) { if (!b.dirty) delete st.ui.builds[k]; continue; }
    b.status = g.status;
    if (b.saving) continue;
    if (!b.dirty) { b.teams = cloneTeams(g.edit ?? g.teams); b.base = g.rev; b.conflict = false; }
    else if (g.rev !== b.base) b.conflict = true;
    if (!['draft', 'published'].includes(g.status) && !b.dirty) delete st.ui.builds[k];
  }
}
function ensureBuilder(sess, g) {
  const k = buildKey(sess.id, g.no);
  let b = st.ui.builds[k];
  if (!b) b = st.ui.builds[k] = { key: k, cid: st.cid, sid: sess.id, no: g.no, base: g.rev, teams: cloneTeams(g.edit ?? g.teams), undo: [], redo: [], dirty: false, saving: false, conflict: false, status: g.status, timer: null };
  if (st.ui.build !== b) { st.ui.build = b; st.ui.picked = null; }
  return b;
}
function scheduleSave(b, ms = 350) { clearTimeout(b.timer); b.timer = setTimeout(() => saveBuilder(b), ms); }
function builderEdit(fn) {
  const b = st.ui.build; if (!b) return;
  const before = JSON.stringify(b.teams);
  const next = cloneTeams(b.teams);
  if (fn(next) === false) return;
  if (JSON.stringify(next) === before) return;
  b.undo.push(cloneTeams(b.teams)); if (b.undo.length > 50) b.undo.shift();
  b.redo = [];
  b.teams = next; b.dirty = true;
  render();
  scheduleSave(b);
}
function undo() { const b = st.ui.build; if (!b?.undo.length) return; b.redo.push(cloneTeams(b.teams)); b.teams = b.undo.pop(); b.dirty = true; render(); scheduleSave(b); }
function redo() { const b = st.ui.build; if (!b?.redo.length) return; b.undo.push(cloneTeams(b.teams)); b.teams = b.redo.pop(); b.dirty = true; render(); scheduleSave(b); }
async function saveBuilder(b = st.ui.build) {
  if (!b || !b.dirty || b.saving || b.conflict) return;
  clearTimeout(b.timer);
  b.saving = true; render();
  const sent = JSON.stringify(b.teams);
  const r = await act('game.roster', { sid: b.sid, no: b.no, teams: b.teams, base: b.base }, { quiet: true, silentCodes: ['conflict'], key: `roster|${b.sid}|${b.no}|${sent}`, cid: b.cid });
  b.saving = false;
  if (r && !r.failed) { b.base = r.rev; if (JSON.stringify(b.teams) === sent) b.dirty = false; else scheduleSave(b, 200); }
  else if (r?.code === 'conflict') { b.conflict = true; toast(`Another manager changed Game ${pad2(b.no)} at the same time. Choose whose version to keep.`, 'warn', 7000); }
  else if (r?.failed) { b.dirty = true; }
  render();
}
/** Save every lobby with changes waiting, right now (before leaving a game, a page, a round or the website). */
function flushBuilders(wait = false) {
  const jobs = [];
  for (const b of Object.values(st.ui.builds)) if (b.dirty && !b.saving && !b.conflict) jobs.push(saveBuilder(b));
  return wait ? Promise.all(jobs) : undefined;
}
function placeInSlot(uid, side, slot) {
  const s = st.snap; const b = st.ui.build;
  const sess = s.sessionMap[b.sid];
  const { playing } = sessionGamesPlayers(sess);
  const busyNo = playing.get(uid);
  if (busyNo && busyNo !== b.no) { toast(`${nameOf(uid)} is playing Game ${pad2(busyNo)} right now.`, 'bad'); return; }
  if (sess.away[uid]) toast(`${nameOf(uid)} is marked away.`, 'warn');
  builderEdit((t) => {
    let from = null;
    for (const sd of [0, 1]) for (const [k, v] of Object.entries(t[sd])) if (v === uid) from = { side: sd, slot: k };
    const occupant = t[side][slot];
    if (from) { if (occupant) t[from.side][from.slot] = occupant; else delete t[from.side][from.slot]; }
    t[side][slot] = uid;
  });
  st.ui.picked = null;
  const sl = s.game.slots.find((x) => x.id === slot);
  $('#announce').textContent = `${nameOf(uid)} placed on ${s.game.sides[side]} ${sl?.label ?? slot}`;
}
/** Free players for a slot, for a substitution: checked in, not away, not playing, fewest games first. */
function subCandidates(s, sess, P, role) {
  const inGame = new Set([0, 1].flatMap((side) => Object.values(st.ui.build?.teams[side] ?? {})));
  return P.tabs.available.map((u) => s.appMap[u]).filter((a) => a && !inGame.has(a.uid))
    .sort((a, b) => ((b.primary === role) - (a.primary === role)) || ((b.secondary === role) - (a.secondary === role)) || (a.trials.done - b.trials.done) || ((waitOf(sess, b.uid)?.ms ?? 0) - (waitOf(sess, a.uid)?.ms ?? 0)));
}
/**
 * An OPTIONAL lineup suggestion for the empty slots: players who have played the fewest games and waited longest,
 * on their main role where possible. It is only a proposal: the manager sees it, changes it, and nothing is published.
 * It never compares skill and never ranks anyone.
 */
function suggestLineup(s, sess, P) {
  const b = st.ui.build;
  const next = cloneTeams(b.teams);
  const used = new Set([0, 1].flatMap((side) => Object.values(next[side])));
  const pool = P.tabs.available.map((u) => s.appMap[u]).filter((a) => a && !used.has(a.uid))
    .sort((a, b2) => (a.trials.done - b2.trials.done) || ((waitOf(sess, b2.uid)?.ms ?? 0) - (waitOf(sess, a.uid)?.ms ?? 0)));
  const take = (pred) => { const i = pool.findIndex(pred); return i >= 0 ? pool.splice(i, 1)[0] : null; };
  const added = [];
  for (const pass of ['primary', 'secondary', 'any']) for (const side of [0, 1]) for (const sl of s.game.slots) {
    if (next[side][sl.id]) continue;
    const a = pass === 'any' ? take(() => true) : sl.role ? take((x) => x[pass] === sl.role) : pass === 'primary' ? take(() => true) : null;
    if (a) { next[side][sl.id] = a.uid; added.push(`${s.game.sides[side]} ${sl.label}: ${a.name}`); }
  }
  if (!added.length) return toast('Nobody free to suggest: everyone available is already placed.', 'warn');
  openModal({
    render: () => ({
      title: 'Suggested lineup',
      body: h('div', null, h('p', { class: 'muted small' }, 'A starting point only: people with the fewest games and the longest wait, on their main role where possible. Skill is never compared. You change anything you like, and nothing is published.'),
        h('div', { class: 'small' }, added.map((x) => h('div', null, x)))),
      foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'No thanks'), h('button', { class: 'btn pri', onclick: () => { closeModal(); builderEdit((t) => { t[0] = next[0]; t[1] = next[1]; }); } }, 'Use as a draft')],
    }),
  });
}
function builderView(s, sess, P) {
  const g = sess.games.find((x) => String(x.no) === st.arg);
  const b = ensureBuilder(sess, g);
  const canEdit = ['draft', 'published'].includes(g.status) && ['planned', 'live'].includes(sess.status);
  const teams = b.teams;
  const previous = sess.games.filter((x) => x.no !== g.no && x.status !== 'cancelled');
  const filled = [0, 1].reduce((n, side) => n + Object.values(teams[side]).filter(Boolean).length, 0);
  const total = s.game.slots.length * 2;
  const live = sess.status === 'live';
  const saveState = b.conflict ? h('span', { class: 'pill warn' }, 'Conflict') : b.saving ? h('span', { class: 'pill' }, 'Saving…') : b.dirty ? h('span', { class: 'pill warn' }, 'Not saved yet') : h('span', { class: 'pill good' }, g.status === 'published' && g.unpublished ? 'Saved privately · not published' : g.status === 'draft' ? 'Draft saved' : 'Saved');
  const picked = st.ui.picked;
  const otherDrafts = Object.values(st.ui.builds).filter((x) => x !== b && x.cid === st.cid && x.sid === sess.id && (x.dirty || x.saving));
  const slotEl = (side, sl) => {
    const u = teams[side][sl.id];
    const a = u ? appOf(u) : null;
    const off = a && sl.role && ![a.primary, a.secondary].includes(sl.role) && a.primary !== 'flex';
    const pa = picked ? appOf(picked.uid) : null;
    const ready = pa && sl.role && (pa.primary === sl.role || pa.secondary === sl.role);
    const activate = () => {
      if (!canEdit) return;
      if (picked) { placeInSlot(picked.uid, side, sl.id); return; }
      if (u) { st.ui.picked = { uid: u, from: { side, slot: sl.id } }; render(); }
    };
    return h('div', {
      class: ['slot', u ? null : 'empty', off ? 'offrole' : null, ready ? 'ready' : null], 'data-role': sl.role ?? '', tabindex: canEdit ? 0 : null, role: 'button', 'data-k': `slot-${side}-${sl.id}`,
      'aria-label': `${s.game.sides[side]} ${sl.label}: ${a ? a.name : 'empty'}${picked ? `. Press Enter to place ${nameOf(picked.uid)} here` : ''}`,
      onDragOver: (e) => { if (canEdit) { e.preventDefault(); e.currentTarget.classList.add('over'); } },
      onDragLeave: (e) => e.currentTarget.classList.remove('over'),
      onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const d = readDrag(e); if (d?.uid && canEdit) placeInSlot(d.uid, side, sl.id); },
      onClick: (e) => { if (!e.target.closest('button,a')) activate(); },
      onKeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); activate(); } if ((e.key === 'Delete' || e.key === 'Backspace') && u && canEdit) builderEdit((t) => { delete t[side][sl.id]; }); },
    },
    h('span', { class: 'sl' }, roleIcon(s.round.game, sl.role, 18), h('span', null, sl.label)),
    a ? h('div', { class: ['chip', picked?.uid === u ? 'picked' : null], draggable: canEdit ? 'true' : null,
      onDragStart: (e) => { e.dataTransfer.setData('text/plain', JSON.stringify({ uid: u, from: { side, slot: sl.id } })); e.currentTarget.classList.add('dragging'); highlightSlots(u); },
      onDragEnd: (e) => { e.currentTarget.classList.remove('dragging'); highlightSlots(null); } },
    avatar(a.name), h('div', { class: 'grow' }, h('div', { class: 'nm' }, personLink(u, a.name, P.tabs.all)), h('div', { class: 'meta' }, rolesCell(a, { short: true }), ` ${a.current?.text ?? 'no rank'}${sess.status === 'live' && !sess.checkedIn[u] ? ' · not checked in' : ''}${sess.away[u] ? ' · away' : ''}`)),
    h('span', { class: ['gp', a.trials.done ? null : 'zero'], title: 'Games played' }, String(a.trials.done)))
      : h('div', { class: 'who' }, picked ? `Place ${nameOf(picked.uid)} here` : 'Drop a player'),
    canEdit && g.status === 'published' && u ? h('button', { class: 'btn ghost sm', 'data-pop': 1, tip: 'Substitute: pick who comes in', onclick: (e) => openPop(e.currentTarget, () => h('div', { style: 'width:280px' }, h('h4', null, `Substitute for ${a?.name ?? ''}`),
      subCandidates(s, sess, P, sl.role).slice(0, 12).map((c) => h('div', { class: 'opt', onclick: () => { st.ui.pop = null; placeInSlotReplace(c.uid, side, sl.id); } }, h('span', { class: 'grow' }, c.name, h('span', { class: 'dim tiny' }, ` · ${rolesText(c)}`)), h('span', { class: 'gp' }, String(c.trials.done)))),
      subCandidates(s, sess, P, sl.role).length ? null : h('div', { class: 'muted small', style: 'padding:6px 8px' }, 'Nobody free right now.'))) }, ib('swap', 'Sub')) : null,
    u && canEdit ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Remove ${a?.name ?? 'player'}`, onclick: () => builderEdit((t) => { delete t[side][sl.id]; }) }, icon('x')) : h('span'));
  };
  const localWarn = [];
  if (filled < total) localWarn.push({ level: 'warn', text: `${total - filled} empty slot${total - filled > 1 ? 's' : ''}` });
  const serverWarn = b.dirty ? [] : g.warnings.filter((w) => !/empty slot/.test(w.text));
  return h('div', null,
    h('div', { class: 'head' },
      h('button', { class: 'btn ghost', onclick: () => go('games', null, { ...st.q, s: sess.id }) }, ib('arrowL', 'All games')),
      h('h1', null, `Game ${pad2(g.no)}`), h('span', { class: ['pill', GSTATUS[g.status]?.[1]] }, GSTATUS[g.status]?.[0] ?? g.status), saveState,
      g.status === 'published' && g.publishedAt ? h('span', { class: 'pill quiet' }, icon('timer'), dur(Date.now() - g.publishedAt)) : null,
      h('div', { class: 'grow' }),
      h('button', { class: 'btn sm ghost', tip: 'Managers / observers for this game', onclick: () => staffMenuFor(sess, g) }, ib('eye', g.staff.length ? g.staff.map(nameOf).join(', ') : 'Observers')),
      canEdit ? h('div', { class: 'toolbar' },
        h('button', { class: 'btn sm icon', disabled: !b.undo.length, tip: 'Undo (Ctrl+Z)', onclick: undo }, icon('undo')),
        h('button', { class: 'btn sm icon', disabled: !b.redo.length, tip: 'Redo (Ctrl+Shift+Z)', onclick: redo }, icon('redo')),
        previous.length ? h('select', { 'aria-label': 'Copy teams from another game', onchange: (e) => { const src = sess.games.find((x) => String(x.no) === e.target.value); e.target.value = ''; if (src) builderEdit((t) => { const c = cloneTeams(src.edit ?? src.teams); t[0] = c[0]; t[1] = c[1]; }); } }, h('option', { value: '' }, 'Copy teams from…'), previous.map((x) => h('option', { value: String(x.no) }, `Game ${pad2(x.no)}`))) : null,
        h('button', { class: 'btn sm', tip: 'Swap the two teams', onclick: () => builderEdit((t) => { const x = t[0]; t[0] = t[1]; t[1] = x; }) }, ib('swap', 'Swap sides')),
        filled < total ? h('button', { class: 'btn sm', tip: 'Optional: suggest people for the empty slots (fewest games first). You approve it.', onclick: () => suggestLineup(s, sess, P) }, ib('sparkle', 'Suggest')) : null,
        h('button', { class: 'btn sm', onclick: () => builderEdit((t) => { t[0] = {}; t[1] = {}; }) }, 'Clear'),
        g.status === 'published' && g.unpublished ? h('button', { class: 'btn sm', w: true, onclick: async () => { if (await confirmBox('Discard your changes?', 'The roster goes back to what was published.', { yes: 'Discard', danger: true })) { b.dirty = false; b.undo = []; b.redo = []; await act('game.discard', { sid: sess.id, no: g.no }, { ok: 'Changes discarded.' }); } } }, ib('undo', 'Discard changes')) : null,
        g.status === 'draft' ? h('button', { class: 'btn pri', w: true, disabled: !live || b.saving || b.conflict, tip: live ? 'Post the game card, create the team voice channels and ping the players' : 'Start the session first', onclick: () => publishGameFlow(s, sess, g) }, 'Publish game') : null,
        g.status === 'published' ? h('button', { class: 'btn pri', w: true, disabled: (!g.unpublished && !b.dirty) || b.saving || b.conflict, onclick: () => publishGameFlow(s, sess, g) }, 'Publish changes') : null) : null),
    otherDrafts.length ? h('div', { class: 'muted small', style: 'margin-bottom:8px' }, `Also saving: ${otherDrafts.map((x) => `Game ${pad2(x.no)}`).join(', ')}`) : null,
    b.conflict ? h('div', { class: 'banner lock inline' }, icon('alert'), h('span', { class: 'grow' }, 'Another manager changed this game while you were editing.'),
      h('button', { class: 'btn sm', onclick: () => { b.dirty = false; b.conflict = false; b.undo = []; b.redo = []; syncBuilder(); render(); } }, 'Use their version'),
      h('button', { class: 'btn sm', w: true, onclick: () => { const g2 = st.snap.sessionMap[sess.id].games.find((x) => x.no === g.no); b.base = g2.rev; b.conflict = false; return saveBuilder(b); } }, 'Keep mine (replace theirs)')) : null,
    g.status === 'published' ? h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, 'This game is running. Changes here stay private until you press Publish changes: that is how you make a substitution (press Sub on a slot).') : g.status === 'draft' ? h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, 'A draft: prepare it while other games run. Players see nothing until you publish it.') : null,
    h('div', { class: 'lobby' }, [0, 1].map((side) => h('div', { class: ['teamcol', `s${side}`] },
      h('div', { class: 'th' }, s.game.sides[side], h('span', { class: 'small muted cnt' }, `${Object.values(teams[side]).filter(Boolean).length}/${s.game.slots.length}`),
        g.voiceLinks?.[side] ? h('a', { class: 'btn ghost sm icon', href: g.voiceLinks[side], target: '_blank', rel: 'noopener', tip: 'Open the team voice channel in Discord' }, icon('volume')) : null,
        h('div', { class: 'grow' }),
        canEdit ? h('button', { class: 'btn ghost sm', onclick: () => builderEdit((t) => { t[side] = {}; }) }, 'Clear') : null),
      s.game.slots.map((sl) => slotEl(side, sl))))),
    h('div', { class: 'warns', style: 'margin-top:10px' }, [...localWarn, ...serverWarn].map((w) => h('div', { class: w.level }, w.text))),
    h('p', { class: 'muted tiny', style: 'margin-top:10px' }, 'Keyboard: Tab to a player, Enter to pick, Tab to a slot, Enter to place (swaps if taken). Delete empties a slot. Ctrl+Z undoes. P on a player opens the profile. Nothing is placed for you.'));
}
/** Substitution: the new player takes the slot; the one going out goes back to the pool. */
function placeInSlotReplace(uid, side, slot) {
  builderEdit((t) => { for (const sd of [0, 1]) for (const [k, v] of Object.entries(t[sd])) if (v === uid) delete t[sd][k]; t[side][slot] = uid; });
  toast(`${nameOf(uid)} comes in. Press Publish changes to tell the players.`, 'info');
}

// ── rotation matrix ─────────────────────────────────────────
function rotation(s, sess, P) {
  const cols = [];
  for (const x of s.sessions) for (const g of x.games) if (g.status !== 'cancelled') cols.push({ x, g });
  const people = new Set([...P.tabs.all]);
  for (const a of s.apps) if (a.trials.done + a.trials.planned) people.add(a.uid);
  const rows = [...people].map((u) => s.appMap[u]).filter((a) => a && a.status !== 'withdrawn');
  rows.sort((a, b) => (a.trials.done - b.trials.done) || (a.name ?? '').localeCompare(b.name ?? ''));
  const checked = rows.filter((a) => sess.checkedIn[a.uid]);
  const avg = checked.length ? checked.reduce((n, a) => n + a.trials.done, 0) / checked.length : 0;
  const cellOf = (a, g) => {
    for (const side of [0, 1]) for (const [slot, u] of Object.entries((g.status === 'published' ? g.teams : (g.edit ?? g.teams))?.[side] ?? {})) {
      if (u !== a.uid) continue;
      const sl = s.game.slots.find((y) => y.id === slot);
      return h('span', { class: ['cell', `p${side}`, g.status === 'published' ? 'now' : g.status === 'draft' ? 'up' : null], title: `${s.game.sides[side]} · ${sl?.label ?? slot} · ${GSTATUS[g.status]?.[0]}` }, (sl?.label ?? '?').slice(0, 2));
    }
    return h('span', { class: 'dim' }, '·');
  };
  if (!rows.length) return h('div', { class: 'card empty' }, 'Nobody to show yet.');
  return h('div', null,
    h('div', { class: 'toolbar', style: 'margin-bottom:8px' }, h('span', { class: 'muted small' }, `Average ${avg.toFixed(1)} games per checked-in player. Yellow edge: checked in, no game yet. Purple edge: clearly fewer than average.`), h('div', { style: 'flex:1' }),
      ['planned', 'live'].includes(sess.status) ? h('button', { class: 'btn sm pri', onclick: () => newGame(sess, null) }, 'New lobby') : null),
    h('div', { class: 'tablewrap', 'data-scroll': 'rotation' }, h('table', { class: 'matrix' },
      h('thead', null, h('tr', null, h('th', { class: 'n' }, 'Player'), h('th', null, 'Here'), h('th', null, 'Played'), cols.map(({ x, g }) => h('th', { title: `Session #${x.no} Game ${pad2(g.no)}` }, `${s.sessions.length > 1 ? `S${x.no}·` : ''}G${pad2(g.no)}`)))),
      h('tbody', null, rows.map((a) => h('tr', { class: sess.checkedIn[a.uid] && a.trials.done === 0 ? 'zero' : sess.checkedIn[a.uid] && a.trials.done < avg - 1 ? 'low' : null },
        h('td', { class: 'n' }, personLink(a.uid, a.name, rows.map((r) => r.uid)), h('span', { class: 'dim small' }, ` · ${rolesText(a)}`)),
        h('td', null, sess.checkedIn[a.uid] ? h('span', { class: 'good', title: 'Checked in' }, icon('check')) : P.waiting.has(a.uid) ? h('span', { class: 'warnc', title: 'In the waiting room, not checked in' }, icon('clock')) : h('span', { class: 'dim' }, '—')),
        h('td', { class: 'num' }, String(a.trials.done), a.trials.planned ? h('span', { class: 'dim' }, `+${a.trials.planned}`) : null),
        cols.map(({ g }) => h('td', null, cellOf(a, g)))))))));
}
