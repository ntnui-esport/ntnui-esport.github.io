/* NTNUI E-Sport · Tryout Manager dashboard · routing: #/<round>/<view>/<arg>?k=v
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ── routing: #/<round>/<view>/<arg>?k=v ─────────────────────
// ?p=<uid> opens the applicant profile drawer on top of ANY page (Live Tryouts, Team Formation, …).
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const [cid, view, arg] = path.split('/').map((x) => decodeURIComponent(x || ''));
  const q = Object.fromEntries(new URLSearchParams(qs ?? ''));
  const known = VIEWS.some((v) => v[0] === view) || ROUNDLESS.has(view);
  return { cid: cid || null, view: known ? view : 'overview', arg: arg || null, q };
}
function href(view, arg = null, q = null, cid = st.cid) {
  const clean = q ? Object.fromEntries(Object.entries(q).filter(([, v]) => v != null && v !== '')) : null;
  const qs = clean && Object.keys(clean).length ? `?${new URLSearchParams(clean)}` : '';
  return `#/${encodeURIComponent(ROUNDLESS.has(view) && !cid ? '' : cid ?? '')}/${view}${arg ? `/${encodeURIComponent(arg)}` : ''}${qs}`;
}
function go(view, arg = null, q = null, { replace = false } = {}) {
  const target = view === '' ? '#/' : href(view, arg, q);
  if (replace) history.replaceState(null, '', target); else if (location.hash !== target) location.hash = target;
  route();
}
/** Open a profile on top of the current page (keeps the page, its filters and its unsaved work). */
function openProfile(uid, list = null) {
  if (list) st.ui.drawerList = list;
  if (st.view === 'applications') go('applications', uid, { ...st.q, p: null });
  else go(st.view, st.arg, { ...st.q, p: uid });
}
function closeProfile() {
  if (st.view === 'applications' && st.arg) go('applications', null, st.q);
  else go(st.view, st.arg, { ...st.q, p: null });
}
const profileUid = () => (st.view === 'applications' ? st.arg : st.q.p) || null;
function route() {
  const r = parseHash();
  const cidChanged = r.cid !== st.cid && !(ROUNDLESS.has(r.view) && !r.cid);
  if (cidChanged) {
    // lobbies still waiting for their autosave are saved first, to the round they belong to
    flushBuilders();
    st.cid = r.cid; st.snap = null; st.detail = {}; st.voice = null; st.ann = null; st.annRev = null; st.managers = null;
    // filters, selection and the picked player belong to one round; unsaved text is kept per round
    st.ui.sel = new Set(); st.ui.build = null; st.ui.picked = null; st.ui.filters = null; st.ui.appliedF = null; st.ui.drawerList = null; st.ui.lastPreview = null;
    st.ui.drafts = (st.ui.draftsBy[r.cid ?? '-'] ??= {});
    if (st.ui.modal) closeModal();
    if (r.cid) LS.set('lastRound', r.cid);
  }
  const viewChanged = r.view !== st.view;
  if (viewChanged || r.arg !== st.arg) flushBuilders();
  st.view = r.view; st.arg = r.arg; st.q = r.q;
  if (viewChanged) { st.ui.pop = null; st.ui.picked = null; st.nav.open = false; }
  if (r.view === 'applications' && r.q.f !== undefined && r.q.f !== st.ui.appliedF) { applyQueryFilter(r.q.f); }
  if (st.cid && (cidChanged || !st.snap)) { render(); loadSnap({ force: true }).catch((err) => toast(err.message, 'bad')); syncLoop(); }
  if (st.view === 'games') loadVoice();
  if (st.view === 'admin' && (viewChanged || !st.admin)) loadAdmin();
  if (st.view === 'allgames' && (viewChanged || !st.all)) loadAll();
  if (st.view === 'announcement' && isAdmin() && st.snap) loadAnnouncement();
  render();
}
window.addEventListener('hashchange', route);
