/* NTNUI E-Sport · Tryout Manager dashboard · state: what the page holds, local settings, toasts
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ── state ───────────────────────────────────────────────────
// [id, label, icon, group]. The id "games" stays for old links (Discord buttons point at #/<round>/games).
const VIEWS = [
  ['overview', 'Overview', 'overview', 'Recruitment'], ['applications', 'Applications', 'apps', 'Recruitment'], ['sessions', 'Sessions', 'sessions', 'Recruitment'],
  ['games', 'Live Tryouts', 'games', 'Tryouts'], ['evaluations', 'Evaluations', 'evals', 'Tryouts'],
  ['teams', 'Team Formation', 'teams', 'Results'], ['announcement', 'Announcement', 'announce', 'Results'],
  ['settings', 'Round settings', 'settings', 'Administration'], ['admin', 'Admin', 'admin', 'Administration'],
];
// pages that work without a round picked
const ROUNDLESS = new Set(['admin', 'allgames']);
const st = {
  me: null, snap: null, cid: null, view: 'overview', arg: null, q: {}, conn: 'ok', loading: false,
  detail: {}, voice: null, voiceAt: 0, ann: null, annRev: null, managers: null, resources: null,
  admin: null, all: null,
  // drafts: unsaved text, per round (switching rounds never carries a half-written note into another round)
  ui: { drafts: {}, draftsBy: {}, modal: null, pop: null, picked: null, build: null, builds: {}, ptab: 'available', rtab: 'games', sel: new Set(), evalUid: null, lastPreview: null, filters: null },
  nav: { collapsed: false, open: false },
};
/** Something on this page that isn't saved yet (a lobby, an observation), so leaving would lose it. */
function unsavedWork() {
  const out = [];
  for (const b of Object.values(st.ui.builds)) if (b.dirty || b.saving) out.push(`Game ${String(b.no).padStart(2, '0')} lobby`);
  for (const [cid, d] of Object.entries(st.ui.draftsBy)) for (const [k, v] of Object.entries(d)) if (/^(note|ev|evg|onb)-/.test(k) && typeof v === 'string' && v.trim()) { out.push(cid === st.cid ? 'an observation' : 'an observation in another round'); break; }
  return [...new Set(out)];
}
/** Why a change can't be sent right now (null = it can). */
function writeBlocked() {
  if (st.conn === 'off') return 'Offline: changes are paused until the dashboard is connected again.';
  if (st.snap?.readOnly) return 'The bot is in recovery mode and can\'t save anything right now.';
  return null;
}
const LS = {
  get(k, d) { try { const v = localStorage.getItem(`ntm:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`ntm:${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};
const snap = () => st.snap;
const appOf = (uid) => st.snap?.appMap?.[uid] ?? null;
const nameOf = (uid) => st.snap?.names?.[uid] ?? appOf(uid)?.name ?? 'Someone';
const isAdmin = () => Boolean(st.me?.admin);
const roleLabel = (id) => st.snap?.game?.roles.find((r) => r.id === id)?.label ?? (id ? id : '—');
const trackShort = (id) => ({ competitive: 'Competitive', community: 'Community', both: 'Both' }[id] ?? id ?? '—');

// ── toasts, announcements for screen readers ────────────────
function toast(text, kind = 'info', ms = 4200) {
  const el = h('div', { class: ['toast', kind], role: kind === 'bad' ? 'alert' : 'status' }, text);
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'bad' ? ms + 3000 : ms);
  $('#announce').textContent = text;
}
