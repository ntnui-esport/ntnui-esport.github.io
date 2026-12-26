/* NTNUI E-Sport · Tryout Manager dashboard · shared UI: modal, confirm, popover, keyboard, pills and chips
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ── modal and popover ───────────────────────────────────────
// A modal may have onClose: it ALWAYS runs once when the modal goes away (Esc, ✕, the scrim, another modal replacing
// it, a round switch). confirmBox uses it so its promise always settles (2.3 fix: closing with Esc left it hanging).
function openModal(m) {
  const prev = st.ui.modal;
  st.ui.modal = m;
  if (prev && prev !== m) prev.onClose?.();
  m.opener = document.activeElement?.getAttribute?.('data-k') ?? null;
  render();
}
function closeModal() {
  const m = st.ui.modal; if (!m) return;
  st.ui.modal = null;
  m.onClose?.();
  render();
}
function renderModal() {
  const m = st.ui.modal;
  let body;
  try { body = m.render(); } catch (err) { console.error(err); body = { title: 'Error', body: String(err.message) }; }
  if (!body) { st.ui.modal = null; m.onClose?.(); return null; }
  const el = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === e.currentTarget && !m.sticky) closeModal(); } },
    h('div', { class: ['modal', m.wide || body.wide ? 'wide' : null], role: 'dialog', 'aria-modal': 'true', 'aria-label': body.title },
      h('div', { class: 'mh' }, h('h2', null, body.title), h('button', { class: 'btn ghost icon', 'aria-label': 'Close', tip: 'Close (Esc)', onclick: closeModal }, icon('x'))),
      h('div', { class: 'mb', 'data-scroll': 'modal' }, body.body),
      body.foot ? h('div', { class: 'mf' }, body.foot) : null));
  return el;
}
/** confirm dialog → Promise<boolean | typed text>. Always settles: Cancel, Esc and ✕ give false. */
function confirmBox(title, text, { yes = 'Confirm', danger = false, typed = null } = {}) {
  return new Promise((resolve) => {
    const k = `confirm-${Date.now()}`;
    let settled = false;
    const settle = (v) => { if (settled) return; settled = true; resolve(v); };
    const m = {
      sticky: true,
      onClose: () => settle(false),
      render: () => ({
        title,
        body: h('div', null, Array.isArray(text) ? text : h('p', null, text), typed ? h('label', { class: 'f', style: 'margin-top:10px' }, h('span', null, `Type "${typed}" to confirm`), field(k, { autocomplete: 'off' })) : null),
        foot: [h('button', { class: 'btn ghost', onclick: () => closeModal() }, 'Cancel'),
          h('button', { class: ['btn', danger ? 'danger' : 'pri'], disabled: typed && draft(k).trim().toLowerCase() !== typed.trim().toLowerCase(), onclick: () => { const v = typed ? draft(k) : true; settle(v); clearDraft(k); if (st.ui.modal === m) { st.ui.modal = null; render(); } } }, yes)],
      }),
    };
    openModal(m);
    setTimeout(() => { const b = document.querySelector('.modal .mf .btn:last-child'); if (b && !typed) b.focus(); else document.querySelector(`[data-k="${k}"]`)?.focus(); }, 30);
  });
}
function openPop(anchor, renderFn) {
  const r = anchor.getBoundingClientRect();
  const right = r.left > window.innerWidth * 0.6;
  st.ui.pop = { x: right ? null : Math.max(8, Math.min(r.left, window.innerWidth - 300)), r: right ? Math.max(8, window.innerWidth - r.right) : null, y: Math.min(r.bottom + 6, window.innerHeight - 120), render: renderFn };
  render();
}
function renderPop() {
  const p = st.ui.pop;
  const el = h('div', { class: 'pop', role: 'dialog', style: `${p.x != null ? `left:${p.x}px` : `right:${p.r}px`};top:${p.y}px;max-height:calc(100vh - ${p.y + 12}px)` }, p.render());
  return el;
}
document.addEventListener('mousedown', (e) => {
  if (st.ui.pop && !e.target.closest('.pop') && !e.target.closest('[data-pop]')) { st.ui.pop = null; render(); }
});
document.addEventListener('keydown', (e) => {
  const typing = e.target.closest?.('input,textarea,select,[contenteditable]');
  if (e.key === 'Escape') {
    if (st.ui.pop) { st.ui.pop = null; render(); return; }
    if (st.ui.modal) { closeModal(); return; }
    if (st.ui.picked) { st.ui.picked = null; render(); return; }
    if (st.nav.open) { st.nav.open = false; render(); return; }
    if (profileUid()) { closeProfile(); return; }
  }
  if (st.view === 'games' && st.ui.build && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault(); e.shiftKey ? redo() : undo();
  }
  if (st.view === 'teams' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing && !st.ui.modal) { e.preventDefault(); teamUndo(); }
  // J / K: next / previous applicant in the open profile (on every page)
  if (profileUid() && !typing && !st.ui.modal && (e.key === 'j' || e.key === 'k')) { stepProfile(e.key === 'j' ? 1 : -1); }
  // in a table: ↑ ↓ move between rows (Enter opens, Space selects)
  if (!typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.closest?.('tr[tabindex]')) {
    e.preventDefault();
    const tr = e.target.closest('tr'); const next = e.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling;
    next?.focus();
  }
  if (!typing && !st.ui.modal && e.key === '/' && st.view === 'applications') { e.preventDefault(); document.querySelector('[data-k="q-apps"]')?.focus(); }
});
/** The list the profile drawer steps through: the filtered Applications list there, else the list the page passed. */
function profileList() {
  if (st.view === 'applications') return filteredApps().map((a) => a.uid);
  return st.ui.drawerList ?? st.snap?.apps.filter((a) => a.status !== 'withdrawn').map((a) => a.uid) ?? [];
}
function stepProfile(d) {
  const list = profileList(); const i = list.indexOf(profileUid());
  const next = list[i + d];
  if (!next) return;
  if (st.view === 'applications') go('applications', next, st.q, { replace: true });
  else go(st.view, st.arg, { ...st.q, p: next }, { replace: true });
}

// ── small shared pieces ─────────────────────────────────────
const STAGE_CLASS = { review: 'warn', reviewed: 'cool', direct: 'cool', invited: 'info', confirmed: 'good', reschedule: 'warn', withdrawn: 'quiet', placed: 'good', pending: 'warn', notplaced: 'quiet' };
const stagePill = (a) => h('span', { class: ['pill', STAGE_CLASS[a.stage.id] ?? ''] }, a.stage.label);
const trackPill = (t) => h('span', { class: ['pill', t === 'competitive' ? 'info' : t === 'community' ? 'cool' : ''] }, trackShort(t));
const rankScore = (r) => (r && typeof r.score === 'number' ? r.score : -2);
// One rule for ranks everywhere (2.3 fix: some places compared current, others peak, others the higher of the two).
// 'cur' = current rank, 'peak' = peak rank; nothing is ever averaged or turned into a ranking of players.
const rankOf = (a, which = 'cur') => (which === 'peak' ? a?.peak : a?.current) ?? null;
const rankText = (a) => (a?.current?.text ? `${a.current.text}${a.peak?.text && a.peak.text !== a.current.text ? ` (peak ${a.peak.text})` : ''}` : a?.peak?.text ? `peak ${a.peak.text}` : 'no rank');
function rankCell(r) {
  if (!r) return h('span', { class: 'dim' }, '—');
  const max = 3000;
  return h('span', { class: 'nowrap', title: r.source ? `Source: ${r.source}` : null }, r.text, r.score >= 0 ? h('span', { class: 'rankbar' }, h('i', { style: `width:${Math.min(100, Math.round((r.score / max) * 100))}%` })) : null);
}
const daysCell = (days) => h('span', { class: 'days', title: (days ?? []).join(', ') || 'No days given' }, DAYS.map(([d, l]) => h('i', { class: (days ?? []).includes(d) ? 'on' : null, title: l })));
const initials = (n) => String(n ?? '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
const avatar = (n) => h('span', { class: 'av', 'aria-hidden': 'true' }, initials(n));
const rolesText = (a) => [a.primary && roleLabel(a.primary), a.secondary && roleLabel(a.secondary)].filter(Boolean).join(' / ') || '—';
/** Main / second role with the LoL position icons where the game has them. */
function rolesCell(a, { short = false } = {}) {
  const g = st.snap?.round.game;
  const one = (id, cls) => (id ? h('span', { class: ['role', cls], title: `${cls === 'r2' ? 'Second' : 'Main'} role: ${roleLabel(id)}` }, roleIcon(g, id), short && roleIcon(g, id) ? null : h('span', null, roleLabel(id))) : null);
  if (!a.primary && !a.secondary) return h('span', { class: 'dim' }, '—');
  return h('span', { class: 'roles' }, one(a.primary, 'r1'), a.secondary ? one(a.secondary, 'r2') : null);
}
/** A name that opens the profile drawer (anywhere). */
const personLink = (uid, label = null, list = null) => h('a', { href: '#', class: 'plink', onclick: (e) => { e.preventDefault(); e.stopPropagation(); openProfile(uid, list); } }, label ?? nameOf(uid));
const commitText = (id) => st.snap?.commitments.find((c) => c.id === id)?.label ?? '—';
const recLabel = (id) => st.snap?.recs.find((r) => r.id === id)?.label ?? '—';
const sessionLabel = (s) => `${s.name ? s.name : `Session #${s.no}`} · ${when(s.start)}`;
function liveSession() { return st.snap?.sessions.find((s) => s.status === 'live') ?? null; }
const liveSessions = () => st.snap?.sessions.filter((s) => s.status === 'live') ?? [];
/** The session the manager picked (?s=), else the live one, else the next planned, else the last. */
function currentSession() {
  const s = st.snap; if (!s) return null;
  const want = st.q.s && s.sessionMap[st.q.s];
  return want || liveSession() || s.sessions.find((x) => x.status === 'planned') || s.sessions[s.sessions.length - 1] || null;
}
const sessionName = (x) => (x ? (x.name ? `${x.name} (#${x.no})` : `Session #${x.no}`) : 'Session');
function sessionGamesPlayers(sess) {
  const playing = new Map(); const drafting = new Map();
  for (const g of sess?.games ?? []) {
    if (!['draft', 'published'].includes(g.status)) continue;
    for (const side of [0, 1]) for (const u of Object.values((g.edit ?? g.teams)?.[side] ?? {})) if (u) (g.status === 'published' ? playing : drafting).set(u, g.no);
    if (g.status === 'published') for (const side of [0, 1]) for (const u of Object.values(g.teams?.[side] ?? {})) if (u) playing.set(u, g.no);
  }
  return { playing, drafting };
}
