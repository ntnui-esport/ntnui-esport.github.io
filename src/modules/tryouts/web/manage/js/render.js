/* NTNUI E-Sport · Tryout Manager dashboard · rendering and the app shell (sidebar, top bar, banners)
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ── rendering (whole screen, keeping focus, caret and scroll positions) ──
let renderQueued = false;
let dragging = false; let renderDeferred = false;
// a live update in the middle of a drag would replace the element being dragged: wait until the drop
document.addEventListener('dragstart', () => { dragging = true; });
document.addEventListener('dragend', () => { dragging = false; if (renderDeferred) { renderDeferred = false; render(); } });
document.addEventListener('drop', () => { setTimeout(() => { if (dragging) { dragging = false; if (renderDeferred) { renderDeferred = false; render(); } } }, 0); });
function render() {
  if (dragging) { renderDeferred = true; return; }
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderNow(); });
}
function renderNow() {
  const root = $('#app');
  // remember what the manager is doing so a live update doesn't disturb it
  const act0 = document.activeElement;
  const focusKey = act0?.getAttribute?.('data-k');
  const sel = focusKey && 'selectionStart' in act0 ? [act0.selectionStart, act0.selectionEnd] : null;
  const scrolls = {};
  for (const el of root.querySelectorAll('[data-scroll]')) scrolls[el.getAttribute('data-scroll')] = [el.scrollTop, el.scrollLeft];
  let node;
  try { node = view(); } catch (err) { console.error(err); node = h('div', { class: 'gate' }, h('div', { class: 'box' }, h('h1', null, 'Something broke'), h('p', null, String(err.message)), h('button', { class: 'btn pri', onclick: () => location.reload() }, 'Reload'))); }
  root.replaceChildren(node);
  const popRoot = $('#pop-root');
  popRoot.replaceChildren(...[st.ui.modal ? renderModal() : null, st.ui.pop ? renderPop() : null].filter(Boolean));
  for (const el of document.querySelectorAll('[data-scroll]')) { const s = scrolls[el.getAttribute('data-scroll')]; if (s) { el.scrollTop = s[0]; el.scrollLeft = s[1]; } }
  if (focusKey) {
    const el = document.querySelector(`[data-k="${CSS.escape(focusKey)}"]`);
    if (el) { el.focus({ preventScroll: true }); if (sel && 'setSelectionRange' in el) { try { el.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ } } }
  }
}
/** A text field whose content survives re-rendering (kept in st.ui.drafts under its key). */
function field(k, props = {}, initial = '') {
  const tag = props.multiline ? 'textarea' : 'input';
  const p = { ...props }; delete p.multiline; delete p.onchange2;
  if (!(k in st.ui.drafts)) st.ui.drafts[k] = initial ?? '';
  const el = h(tag, { type: tag === 'input' ? (p.type ?? 'text') : null, ...p, 'data-k': k, value: st.ui.drafts[k] });
  el.addEventListener('input', () => { st.ui.drafts[k] = el.value; props.oninput2?.(el.value); });
  return el;
}
const draft = (k) => st.ui.drafts[k] ?? '';
const clearDraft = (...ks) => { for (const k of ks) delete st.ui.drafts[k]; };

function view() {
  const me = st.me;
  if (!me) return gate('Loading…');
  if (me.error) return gate(me.error, me.retry ? h('button', { class: 'btn pri', onclick: () => { st.me = null; render(); loadMe(); } }, 'Try again') : null);
  if (!me.signedIn) {
    return gate('Sign in with your Discord account to open the Tryout Manager.',
      me.signIn === false ? h('p', { class: 'small' }, 'Discord sign-in isn\'t set up on the bot yet (see docs/WEBSITE.md).') : h('a', { class: 'btn pri', href: me.login }, 'Sign in with Discord'));
  }
  if (!me.manager) {
    return gate(me.member === false ? 'You need to be in the NTNUI E-Sport Discord server to use this page.' : 'This page is for Tryout Managers. Ask a Recruitment Admin or the board if you should have access.',
      h('div', { class: 'toolbar center' }, h('a', { class: 'btn', href: 'https://ntnuiesport.com/tryouts/' }, 'Go to the Tryouts page'), h('a', { class: 'btn ghost', href: me.login }, 'Sign in as someone else')));
  }
  if (st.view === 'admin') return shell(viewAdmin(), { full: false });
  if (st.view === 'allgames') return shell(viewAllGames(), { full: false });
  if (!st.cid) return shell(roundPicker(), { full: false });
  const s = st.snap;
  if (!s) return shell(loadingState('Loading the round…'), { full: false });
  const V = { overview: viewOverview, applications: viewApplications, sessions: viewSessions, games: viewGames, evaluations: viewEvaluations, teams: viewTeams, announcement: viewAnnouncement, settings: viewSettings }[st.view] ?? viewOverview;
  const full = ['games', 'teams', 'evaluations'].includes(st.view);
  return shell(V(s), { full });
}
const loadingState = (text) => h('div', { class: 'card empty loading', 'aria-busy': 'true' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', null, text));
const errorState = (text, retry) => h('div', { class: 'card empty' }, h('div', { class: 'eicon bad' }, icon('alert')), h('h2', null, 'Couldn\'t load this'), h('p', null, text), retry ? h('div', { class: 'toolbar center' }, h('button', { class: 'btn', onclick: retry }, ib('refresh', 'Try again'))) : null);
function gate(text, extra = null) {
  return h('div', { class: 'gate' }, h('div', { class: 'box' }, h('img', { src: '/logo.png', alt: '' }), h('h1', null, 'Tryout Manager'), h('p', null, text), extra));
}
/** Sidebar badge per page: what waits there (kept small: only things someone has to act on). */
function navCounts(s) {
  if (!s) return {};
  const live = s.sessions.some((x) => x.status === 'live');
  const evalTodo = s.apps.filter((a) => a.trials.done > 0 && !a.notes && a.status !== 'withdrawn').length;
  return { applications: s.counts.review + s.counts.changed, sessions: s.counts.pending, games: live ? 'live' : 0, evaluations: evalTodo, teams: s.counts.awaitingPlacement && ['teams', 'tryouts'].includes(s.round.stage) ? s.counts.awaitingPlacement : 0 };
}
function shell(content, { full }) {
  const s = st.snap; const me = st.me;
  const collapsed = LS.get('navCollapsed', false);
  const navItems = VIEWS.filter(([id]) => (id !== 'announcement' || me.admin) && (st.cid || ROUNDLESS.has(id)));
  const counts = navCounts(s);
  const banners = [];
  if (st.conn === 'off') banners.push(h('div', { class: 'banner off', role: 'alert' }, icon('alert'), h('span', null, 'Connection lost. Reconnecting… Changes are paused until the dashboard is back online, so nothing gets lost or saved twice.')));
  if (s && s.discord === false) banners.push(h('div', { class: 'banner off' }, icon('alert'), h('span', null, 'The bot isn\'t connected to Discord right now. You can still review and plan, but invitations, voice, channels and publishing wait until it is back.')));
  if (s?.round.test && ['overview', 'settings'].includes(st.view)) banners.push(h('div', { class: 'banner test' }, icon('wrench'), h('span', null, 'Test round: private, fictional applicants, no real DMs and nothing public.')));
  if (s?.round.rostersLocked && st.view === 'teams') banners.push(h('div', { class: 'banner lock' }, icon('lock'), h('span', null, s.round.publishedAt ? 'The teams are announced: rosters are locked here. Use Onboarding (Announcement) for follow-up, and Discord for roster changes.' : 'Publishing is running or was interrupted: rosters are locked until it finishes (Announcement).')));
  const groups = [];
  for (const it of navItems) { let g = groups.find((x) => x.name === it[3]); if (!g) groups.push(g = { name: it[3], items: [] }); g.items.push(it); }
  const navLink = ([id, label, ic]) => h('a', { href: href(id), class: st.view === id ? 'on' : null, 'aria-current': st.view === id ? 'page' : null, title: collapsed ? label : null },
    icon(ic), h('span', { class: 'lbl' }, label), counts[id] === 'live' ? h('span', { class: 'badge live' }, 'LIVE') : counts[id] ? h('span', { class: 'badge' }, String(counts[id])) : null);
  const lives = s ? liveSessions() : [];
  return h('div', { class: ['app', collapsed ? 'navmin' : null, st.nav.open ? 'navopen' : null] },
    h('aside', { class: 'side', 'aria-label': 'Main menu' },
      h('div', { class: 'brand' }, h('img', { src: '/logo.png', alt: '' }), h('div', { class: 'bt' }, h('div', { class: 't1' }, 'Tryout Manager'), h('div', { class: 't2' }, 'NTNUI E-Sport')),
        h('button', { class: 'btn ghost icon navtoggle', tip: collapsed ? 'Expand the menu' : 'Collapse the menu', 'aria-expanded': String(!collapsed), onclick: () => { LS.set('navCollapsed', !collapsed); render(); } }, icon(collapsed ? 'chevR' : 'chevL'))),
      h('nav', { class: 'nav', 'aria-label': 'Sections' },
        isAdmin() ? h('a', { href: href('allgames'), class: st.view === 'allgames' ? 'on' : null, title: collapsed ? 'All games' : null }, icon('grid'), h('span', { class: 'lbl' }, 'All games')) : null,
        groups.map((g) => h('div', { class: 'ng' }, h('div', { class: 'ngh' }, g.name), g.items.map(navLink)))),
      h('div', { class: 'foot' }, h('span', { class: 'lbl' }, `Bot ${me.version ?? ''} · Norwegian time`))),
    h('div', { class: 'scrimnav', onclick: () => { st.nav.open = false; render(); } }),
    h('div', { class: 'main' },
      h('header', { class: 'top' },
        h('button', { class: 'btn ghost icon mobnav', tip: 'Menu', onclick: () => { st.nav.open = !st.nav.open; render(); } }, icon('menu')),
        roundSwitcher(),
        h('div', { class: 'grow' }),
        lives.length ? h('a', { class: 'pill good livechip', href: href('games', null, lives.length === 1 ? { s: lives[0].id } : null), title: 'A tryout session is running: open Live Tryouts' }, h('span', { class: 'dot live' }), lives.length > 1 ? `${lives.length} sessions live` : `${sessionName(lives[0])} live`) : null,
        h('span', { class: ['conn', st.conn === 'off' ? 'off' : st.conn === 'wait' ? 'wait' : ''], title: 'Connection to the bot. Changes from Discord and other managers appear here by themselves.' }, h('i'), st.conn === 'ok' ? 'Connected' : st.conn === 'wait' ? 'Reconnecting…' : 'Offline'),
        accountButton()),
      banners,
      h('main', { class: ['content', full ? 'full' : null], id: 'main', 'data-scroll': `main-${st.view}` }, content)),
    st.cid && s && profileUid() ? drawer(profileUid()) : null);
}
function accountButton() {
  const me = st.me;
  return h('button', { class: 'user', 'data-pop': 1, 'aria-label': 'Account menu', 'aria-haspopup': 'true', onclick: (e) => openPop(e.currentTarget, accountMenu) },
    me.user?.avatar ? h('img', { src: me.user.avatar, alt: '' }) : avatar(me.user?.name), h('span', { class: 'nm' }, me.user?.name ?? ''), me.admin ? h('span', { class: 'pill cool' }, 'Admin') : null, icon('chevD'));
}
function accountMenu() {
  const me = st.me;
  return h('div', { style: 'width:250px' },
    h('div', { class: 'acct' }, h('b', null, me.user?.name ?? ''), h('div', { class: 'dim tiny' }, me.admin ? 'Recruitment Admin' : `Tryout Manager · ${(me.games ?? []).map((g) => g.name ?? g).join(', ')}`)),
    h('a', { class: 'opt', href: 'https://ntnuiesport.com/tryouts/', target: '_blank', rel: 'noopener' }, icon('external'), 'Public Tryouts page'),
    h('a', { class: 'opt', href: href('admin') }, icon('admin'), 'Admin'),
    h('div', { class: 'opt', onclick: () => { st.ui.pop = null; logout(); } }, icon('logout'), 'Log out'));
}
/** The round and game selector: shows game, round, status; lists every round grouped by game. */
function roundSwitcher() {
  const me = st.me; const r = (me.rounds ?? []).find((x) => x.id === st.cid);
  return h('button', { class: 'rsw', 'data-pop': 1, 'aria-haspopup': 'true', 'aria-label': 'Change game and round', onclick: (e) => openPop(e.currentTarget, roundMenu) },
    r ? gameIcon(r.game, 22) : icon('grid'),
    h('span', { class: 'rt' }, h('b', null, r ? r.name : ROUNDLESS.has(st.view) ? (st.view === 'admin' ? 'Admin' : 'All games') : 'Pick a round'), r ? h('span', { class: 'dim tiny' }, `${r.gameName}${r.test ? ' · test round' : ''} · ${r.statusLabel}`) : null),
    icon('chevD'));
}
function roundMenu() {
  const rounds = st.me.rounds ?? [];
  const groups = {};
  for (const r of rounds) (groups[r.game] ??= { name: r.gameName, list: [] }).list.push(r);
  const showArchived = st.ui.showArchived;
  return h('div', { class: 'rmenu', style: 'width:340px' },
    Object.entries(groups).map(([g, x]) => [h('h4', null, gameIcon(g, 16), ' ', x.name),
      x.list.filter((r) => showArchived || r.status !== 'archived' || r.id === st.cid).map((r) => h('a', { class: ['opt', r.id === st.cid ? 'on' : null], href: href(st.view && !ROUNDLESS.has(st.view) && st.view !== 'games' ? st.view : 'overview', null, null, r.id), onclick: () => { st.ui.pop = null; } },
        h('span', { class: 'grow' }, r.name, r.test ? h('span', { class: 'pill quiet sm' }, 'test') : null), r.live ? h('span', { class: 'pill good sm' }, 'live') : h('span', { class: 'dim tiny' }, r.statusLabel)))]),
    rounds.some((r) => r.status === 'archived') ? h('div', { class: 'opt dim', onclick: () => { st.ui.showArchived = !showArchived; render(); } }, showArchived ? 'Hide archived rounds' : 'Show archived rounds') : null,
    h('div', { class: 'sep' }),
    isAdmin() ? h('a', { class: 'opt', href: href('allgames'), onclick: () => { st.ui.pop = null; } }, icon('grid'), 'All games overview') : null,
    h('a', { class: 'opt', href: href('admin'), onclick: () => { st.ui.pop = null; } }, icon('plus'), 'New round or test round'));
}
function roundPicker() {
  const rounds = (st.me.rounds ?? []).filter((r) => r.status !== 'archived');
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Recruitment rounds'), h('div', { class: 'grow' }), h('a', { class: 'btn', href: href('admin') }, ib('plus', 'New round'))),
    rounds.length ? h('div', { class: 'tiles rounds' }, rounds.map((r) => h('a', { class: ['tile', 'round', r.live ? 'hot' : null], href: href('overview', null, null, r.id) },
      h('div', { class: 'l' }, gameIcon(r.game, 18), `${r.gameName}${r.test ? ' · test' : ''}`), h('div', { class: 'n rname' }, r.name),
      h('div', { class: 'chips' }, h('span', { class: 'pill' }, r.statusLabel), h('span', { class: 'pill quiet' }, plural(r.applicants, 'applicant', 'applicants')), r.live ? h('span', { class: 'pill good' }, 'Tryouts live') : null))))
      : emptyState({ ic: 'overview', title: 'No rounds yet', text: 'There are no recruitment rounds for your games yet.', actions: h('a', { class: 'btn pri', href: href('admin') }, ib('plus', 'Create a round')), steps: ['Create a round under Admin (or on Discord: Board Inbox → Recruitment → New Round).', 'Set the dates and open applications.', 'The round appears here straight away.'] }));
}
