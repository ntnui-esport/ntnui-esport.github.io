/* NTNUI E-Sport · Tryout Manager dashboard (served by the bot at /manage/tryouts/).
 * Plain browser JavaScript, no build step and no outside scripts (the page's Content-Security-Policy allows only this file).
 * Everything shown comes from /api/manage/v1 and every change goes back through it; the bot decides what each manager may
 * see and do. Names and text from applicants are always inserted as text (never as HTML). */
(() => {
'use strict';

// ── tiny DOM helper ─────────────────────────────────────────
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'style') el.style.cssText = v; // CSSOM (the page's CSP blocks style attributes)
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = Boolean(v);
    else if (k === 'html') throw new Error('no html');
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false || k === true) continue;
    if (Array.isArray(k)) add(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
const $ = (sel, root = document) => root.querySelector(sel);
const svgNS = 'http://www.w3.org/2000/svg';
function icon(name) {
  const P = {
    overview: 'M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z',
    apps: 'M4 6h16M4 12h16M4 18h10',
    sessions: 'M7 3v3m10-3v3M4 8h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z',
    games: 'M6 11h4M8 9v4m7-1h.01M18 10h.01M7 6h10a5 5 0 015 5v1a4 4 0 01-7 2.6L14 14h-4l-1 .6A4 4 0 012 12v-1a5 5 0 015-5z',
    evals: 'M9 5h6M9 3h6v4H9zM6 5H5a1 1 0 00-1 1v14a1 1 0 001 1h14a1 1 0 001-1V6a1 1 0 00-1-1h-1M8 12h8M8 16h5',
    teams: 'M17 20v-2a4 4 0 00-3-3.9M7 20v-2a4 4 0 013-3.9M12 11a3 3 0 100-6 3 3 0 000 6zm6 1a2.5 2.5 0 100-5M6 12a2.5 2.5 0 110-5',
    announce: 'M3 11v2a1 1 0 001 1h2l5 4V6L6 10H4a1 1 0 00-1 1zm13-3a5 5 0 010 8m3-11a9 9 0 010 14',
    settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zm7.4-3a7.4 7.4 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 00-2-1.2L14.5 3h-5l-.4 2.6a7.6 7.6 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 000 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 002 1.2l.4 2.6h5l.4-2.6a7.6 7.6 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  };
  const s = document.createElementNS(svgNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svgNS, 'path'); p.setAttribute('d', P[name] ?? P.overview); s.appendChild(p);
  return s;
}
/**
 * Empty screens: a small icon, what this page is for, the next step as a button, and (optional) how it works.
 * steps: short lines shown as a numbered list so a first-time manager knows what to do.
 */
function emptyState({ ic, title, text, actions = null, steps = null, extra = null }) {
  return h('div', { class: 'card empty' },
    h('div', { class: 'eicon' }, icon(ic)),
    h('h2', null, title), text ? h('p', null, text) : null,
    actions ? h('div', { class: 'toolbar center' }, actions) : null,
    steps ? h('ol', { class: 'esteps' }, steps.map((x) => h('li', null, x))) : null,
    extra);
}

// ── time (always shown in Norwegian time, like the bot) ──────
const TZ = 'Europe/Oslo';
const fmt = {
  dt: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  d: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }),
  t: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }),
};
const when = (ms) => (ms ? fmt.dt.format(new Date(ms)) : '—');
const day = (ms) => (ms ? fmt.d.format(new Date(ms)) : '—');
const clock = (ms) => (ms ? fmt.t.format(new Date(ms)) : '—');
function ago(ms) {
  if (!ms) return '—';
  const d = Date.now() - ms; const a = Math.abs(d);
  const u = a < 60_000 ? 'just now' : a < 3_600_000 ? `${Math.round(a / 60_000)} min` : a < 86_400_000 ? `${Math.round(a / 3_600_000)} h` : `${Math.round(a / 86_400_000)} d`;
  return u === 'just now' ? u : d >= 0 ? `${u} ago` : `in ${u}`;
}
function tzOffset(ms) { // Oslo offset from UTC (ms) at this moment
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
/** "2027-01-16T19:00" (Oslo) → ms */
function osloToMs(v) {
  const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let ms = guess - tzOffset(guess);
  ms = guess - tzOffset(ms);
  return ms;
}
function msToOslo(ms) {
  if (!ms) return '';
  const d = new Date(ms + tzOffset(ms));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A round's name without the game in front when the name already starts with it ("League of Legends - Spring 2027" → "Spring 2027"). */
function shortRound(name, ...games) {
  let n = String(name ?? '');
  for (const g of games.filter(Boolean)) { const re = new RegExp(`^${String(g).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-–·:|]?\\s*`, 'i'); if (re.test(n) && n.replace(re, '').trim()) { n = n.replace(re, ''); break; } }
  return n;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pad2 = (n) => String(n).padStart(2, '0');
const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];

// ── state ───────────────────────────────────────────────────
const VIEWS = [
  ['overview', 'Overview', 'overview'], ['applications', 'Applications', 'apps'], ['sessions', 'Sessions', 'sessions'], ['games', 'Trial Games', 'games'],
  ['evaluations', 'Player Evaluations', 'evals'], ['teams', 'Team Formation', 'teams'], ['announcement', 'Announcement', 'announce'], ['settings', 'Settings', 'settings'],
];
const st = {
  me: null, snap: null, cid: null, view: 'overview', arg: null, q: {}, conn: 'ok', loading: false,
  detail: {}, voice: null, voiceAt: 0, ann: null, annRev: null, managers: null, resources: null,
  ui: { drafts: {}, modal: null, pop: null, picked: null, build: null, ptab: 'available', rtab: 'games', sel: new Set(), evalUid: null, lastPreview: null },
};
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

// ── API ─────────────────────────────────────────────────────
const API = '/api/manage/v1';
class ApiError extends Error { constructor(msg, code, status, body) { super(msg); this.code = code; this.status = status; this.body = body; } }
async function api(path, { method = 'GET', body = null, signal = null, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method, signal, credentials: 'same-origin', cache: 'no-store',
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(st.me?.csrf ? { 'X-CSRF-Token': st.me.csrf } : {}), ...headers },
      body: body ? JSON.stringify(body) : null,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Can\'t reach the dashboard. Check your connection.', 'offline', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (res.status === 401) { signedOut(); throw new ApiError('Your sign-in has expired. Sign in again.', 'signin', 401, data); }
  if (!res.ok) throw new ApiError(data?.error ?? `Something went wrong (${res.status}).`, data?.code ?? 'error', res.status, data);
  return data;
}
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const pending = new Set(); // actions in flight (a second click of the same action is ignored until the first answers)
/**
 * Run a change. Every change is checked again by the bot; the answer carries the new data (applied at once).
 * → the result, or null when it failed (a toast explains why).
 */
async function act(op, body = {}, { ok = null, quiet = false, key = null, silentCodes = [] } = {}) {
  if (st.conn === 'off') { toast('You\'re offline: nothing was sent. Wait until the dashboard is connected again.', 'bad'); return null; }
  const lockKey = key ?? `${op}|${JSON.stringify(body)}`;
  if (pending.has(lockKey)) return null;
  pending.add(lockKey);
  document.body.classList.add('busy');
  try {
    const r = await api(`/rounds/${encodeURIComponent(st.cid)}/action?op=${encodeURIComponent(op)}`, { method: 'POST', body, headers: { 'Idempotency-Key': newKey() } });
    if (r?.snapshot) applySnap(r.snapshot);
    if (!quiet) toast(typeof ok === 'function' ? ok(r) : ok ?? r?.text ?? 'Saved.', 'good');
    return r;
  } catch (err) {
    if (err.body?.snapshot) applySnap(err.body.snapshot);
    if (err.code === 'forbidden' && err.body?.reload) { toast(err.message, 'bad'); await loadMe(); return null; }
    if (!silentCodes.includes(err.code)) toast(err.message, err.code === 'conflict' ? 'warn' : 'bad');
    return err.body ? { ...err.body, failed: true } : null;
  } finally {
    pending.delete(lockKey);
    if (!pending.size) document.body.classList.remove('busy');
  }
}

// ── loading data ────────────────────────────────────────────
async function loadMe() {
  try {
    st.me = await api('/me');
  } catch (err) {
    st.me = { error: err.message, retry: err.code === 'unavailable' || err.code === 'offline' };
  }
  render();
}
function signedOut() { if (st.me) st.me = { ...st.me, signedIn: false, manager: false }; render(); }
function applySnap(s) {
  if (!s || !s.round || s.round.id !== st.cid) return;
  s.appMap = Object.fromEntries(s.apps.map((a) => [a.uid, a]));
  s.sessionMap = Object.fromEntries(s.sessions.map((x) => [x.id, x]));
  s.teamMap = Object.fromEntries(s.teams.map((x) => [x.id, x]));
  s.clockSkew = s.now - Date.now();
  const changed = !st.snap || st.snap.rev !== s.rev;
  st.snap = s;
  if (changed) { syncBuilder(); render(); if (st.view === 'announcement' && isAdmin()) loadAnnouncement(); }
}
async function loadSnap({ force = false } = {}) {
  if (!st.cid) return;
  const cid = st.cid;
  try {
    const r = await api(`/rounds/${encodeURIComponent(cid)}${!force && st.snap?.round?.id === cid ? `?have=${st.snap.rev}` : ''}`);
    if (cid !== st.cid) return;
    if (r.same) return;
    applySnap(r);
  } catch (err) {
    if (err.status === 404) { st.snap = null; st.cid = null; toast(err.message, 'bad'); go(''); return; }
    throw err;
  }
}
async function loadDetail(uid) {
  const key = `${uid}|${st.snap?.rev}`;
  if (st.detail[uid]?.key === key || st.detail[uid]?.loading === key) return;
  st.detail[uid] = { ...(st.detail[uid] ?? {}), loading: key };
  try {
    const d = await api(`/rounds/${encodeURIComponent(st.cid)}/apps/${encodeURIComponent(uid)}`);
    st.detail[uid] = { key, data: d };
  } catch (err) { st.detail[uid] = { key, error: err.message }; }
  render();
}
async function loadAnnouncement() {
  if (st.annRev === st.snap?.rev && st.ann) return;
  const rev = st.snap?.rev;
  try { st.ann = await api(`/rounds/${encodeURIComponent(st.cid)}/announcement`); st.annRev = rev; } catch (err) { st.ann = { error: err.message }; }
  render();
}
async function loadVoice() {
  const s = liveSession();
  if (!s) { st.voice = null; return; }
  try {
    const v = await api(`/rounds/${encodeURIComponent(st.cid)}/sessions/${encodeURIComponent(s.id)}/voice`);
    const before = JSON.stringify(st.voice);
    st.voice = { ...v, sid: s.id, at: Date.now() };
    if (before !== JSON.stringify(st.voice) && st.view === 'games') render();
  } catch { /* shown as "voice unknown" */ }
}

// ── live updates ────────────────────────────────────────────
let syncGen = 0;
let syncAbort = null;
function setConn(c) {
  if (st.conn === c) return;
  const was = st.conn;
  st.conn = c;
  if (c === 'ok' && was === 'off') toast('Connected again. Everything is up to date.', 'good');
  render();
}
async function syncLoop() {
  const gen = ++syncGen;
  syncAbort?.abort();
  let fails = 0;
  while (gen === syncGen) {
    if (!st.cid || !st.me?.manager) { await sleep(800); continue; }
    if (document.hidden && fails === 0) { await sleep(1500); }
    const ctl = new AbortController(); syncAbort = ctl;
    const timer = setTimeout(() => ctl.abort(), 35_000);
    try {
      const r = await api(`/sync?cid=${encodeURIComponent(st.cid)}&rev=${encodeURIComponent(st.snap?.rev ?? '')}`, { signal: ctl.signal });
      clearTimeout(timer);
      fails = 0;
      setConn('ok');
      if (r.changed) await loadSnap();
    } catch (err) {
      clearTimeout(timer);
      if (gen !== syncGen) return;
      if (err?.name === 'AbortError') { continue; }
      if (err.code === 'signin') return;
      fails++;
      setConn(fails >= 2 || err.code === 'offline' ? 'off' : 'wait');
      await sleep(Math.min(15_000, 1000 * 2 ** Math.min(fails, 4)));
      if (fails >= 1) loadSnap().catch(() => {});
    }
  }
}
window.addEventListener('online', () => { syncLoop(); });
window.addEventListener('offline', () => setConn('off'));
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.cid) loadSnap().catch(() => {}); });
setInterval(() => { if (st.view === 'games' && !document.hidden) loadVoice(); }, 5000);
setInterval(() => { if (!document.hidden && st.snap) { const bar = $('.ticks'); if (bar) render(); } }, 60_000);

// ── routing: #/<round>/<view>/<arg>?k=v ─────────────────────
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const [cid, view, arg] = path.split('/').map((x) => decodeURIComponent(x || ''));
  const q = Object.fromEntries(new URLSearchParams(qs ?? ''));
  return { cid: cid || null, view: VIEWS.some((v) => v[0] === view) ? view : 'overview', arg: arg || null, q };
}
function href(view, arg = null, q = null, cid = st.cid) {
  const qs = q ? `?${new URLSearchParams(q)}` : '';
  return `#/${encodeURIComponent(cid ?? '')}/${view}${arg ? `/${encodeURIComponent(arg)}` : ''}${qs}`;
}
function go(view, arg = null, q = null, { replace = false } = {}) {
  const target = view === '' ? '#/' : href(view, arg, q);
  if (replace) history.replaceState(null, '', target); else if (location.hash !== target) location.hash = target;
  route();
}
function route() {
  const r = parseHash();
  const cidChanged = r.cid !== st.cid;
  if (cidChanged) {
    st.cid = r.cid; st.snap = null; st.detail = {}; st.voice = null; st.ann = null; st.annRev = null; st.managers = null;
    st.ui.sel = new Set(); st.ui.build = null; st.ui.picked = null;
    if (r.cid) LS.set('lastRound', r.cid);
  }
  const viewChanged = r.view !== st.view;
  st.view = r.view; st.arg = r.arg; st.q = r.q;
  if (viewChanged) { st.ui.pop = null; st.ui.picked = null; }
  if (r.view === 'applications' && r.q.f !== undefined && r.q.f !== st.ui.appliedF) { applyQueryFilter(r.q.f); }
  if (st.cid && (cidChanged || !st.snap)) { render(); loadSnap({ force: true }).catch((err) => toast(err.message, 'bad')); syncLoop(); }
  if (st.view === 'games') loadVoice();
  if (st.view === 'announcement' && isAdmin() && st.snap) loadAnnouncement();
  render();
}
window.addEventListener('hashchange', route);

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
      h('div', { class: 'toolbar', style: 'justify-content:center' }, h('a', { class: 'btn', href: 'https://ntnuiesport.com/tryouts/' }, 'Go to the Tryouts page'), h('a', { class: 'btn ghost', href: me.login }, 'Sign in as someone else')));
  }
  if (!st.cid) return shell(roundPicker(), { full: false });
  const s = st.snap;
  if (!s) return shell(h('div', { class: 'empty' }, 'Loading the round…'), { full: false });
  const V = { overview: viewOverview, applications: viewApplications, sessions: viewSessions, games: viewGames, evaluations: viewEvaluations, teams: viewTeams, announcement: viewAnnouncement, settings: viewSettings }[st.view] ?? viewOverview;
  const full = ['games', 'teams', 'evaluations'].includes(st.view);
  return shell(V(s), { full });
}
function gate(text, extra = null) {
  return h('div', { class: 'gate' }, h('div', { class: 'box' }, h('img', { src: '/logo.png', alt: '' }), h('h1', null, 'Tryout Manager'), h('p', null, text), extra));
}
function shell(content, { full }) {
  const s = st.snap; const me = st.me;
  const navItems = VIEWS.filter(([id]) => id !== 'announcement' || me.admin);
  const counts = s ? { applications: s.counts.review + s.counts.changed, sessions: s.counts.pending, games: s.sessions.some((x) => x.status === 'live') ? 'live' : 0, teams: 0 } : {};
  const banners = [];
  if (st.conn === 'off') banners.push(h('div', { class: 'banner off', role: 'alert' }, '⚠ Connection lost. Reconnecting… Changes are paused until the dashboard is back online, so nothing gets lost or saved twice.'));
  else if (st.conn === 'wait') banners.push(h('div', { class: 'banner off' }, 'Reconnecting…'));
  if (s && s.discord === false) banners.push(h('div', { class: 'banner off' }, 'The bot isn\'t connected to Discord right now. You can still review and plan, but invitations, voice, channels and publishing will wait until it is back.'));
  if (s?.round.test) banners.push(h('div', { class: 'banner test' }, '🧪 Test round: private, fake applicants, no real DMs and nothing public.'));
  if (s?.round.rostersLocked && st.view === 'teams') banners.push(h('div', { class: 'banner lock' }, s.round.publishedAt ? 'The teams are announced: rosters are locked here. Use Discord for changes after the announcement.' : 'Publishing is running or was interrupted: rosters are locked until it finishes (Announcement).'));
  const rounds = me.rounds ?? [];
  const groups = {};
  for (const r of rounds) (groups[r.gameName] ??= []).push(r);
  const select = h('select', { 'aria-label': 'Game and recruitment round', onchange: (e) => { if (e.target.value) location.hash = href('overview', null, null, e.target.value); } },
    !st.cid ? h('option', { value: '' }, 'Pick a round…') : null,
    Object.entries(groups).map(([g, list]) => h('optgroup', { label: g }, list.map((r) => h('option', { value: r.id, selected: r.id === st.cid }, `${r.short} · ${shortRound(r.name, r.gameName, g, r.short)}${r.test ? ' (test)' : ''} · ${r.statusLabel}${r.live ? ' · LIVE' : ''}`)))));
  return h('div', { class: 'app' },
    h('aside', { class: 'side' },
      h('div', { class: 'brand' }, h('img', { src: '/logo.png', alt: '' }), h('div', null, h('div', { class: 't1' }, 'Tryout Manager'), h('div', { class: 't2' }, 'NTNUI E-Sport'))),
      h('nav', { class: 'nav', 'aria-label': 'Sections' }, st.cid ? navItems.map(([id, label, ic]) => h('a', { href: href(id), class: st.view === id ? 'on' : null, 'aria-current': st.view === id ? 'page' : null, title: label },
        icon(ic), h('span', null, label), counts[id] === 'live' ? h('span', { class: 'badge live' }, 'LIVE') : counts[id] ? h('span', { class: 'badge' }, String(counts[id])) : null)) : null),
      h('div', { class: 'foot' }, `Bot ${me.version ?? ''} · times in Norwegian time`)),
    h('div', { class: 'main' },
      h('header', { class: 'top' },
        h('div', { class: 'sel' }, select),
        s ? h('span', { class: ['pill', s.round.status === 'open' ? 'good' : s.round.status === 'closed' ? 'warn' : ''] }, s.round.statusLabel) : null,
        h('div', { class: 'grow' }),
        h('span', { class: ['conn', st.conn === 'off' ? 'off' : st.conn === 'wait' ? 'wait' : ''], title: 'Live updates from Discord and other managers' }, h('i'), st.conn === 'ok' ? 'Live' : st.conn === 'wait' ? 'Reconnecting' : 'Offline'),
        h('div', { class: 'user' }, me.user?.avatar ? h('img', { src: me.user.avatar, alt: '' }) : null, h('span', null, me.user?.name ?? ''), me.admin ? h('span', { class: 'pill cool' }, 'Admin') : null)),
      banners,
      h('main', { class: ['content', full ? 'full' : null], 'data-scroll': `main-${st.view}` }, content)),
    st.view === 'applications' && st.arg ? drawer(st.arg) : null);
}
function roundPicker() {
  const rounds = st.me.rounds ?? [];
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Recruitment rounds')),
    rounds.length ? h('div', { class: 'tiles', style: 'grid-template-columns:repeat(auto-fill,minmax(260px,1fr))' }, rounds.map((r) => h('a', { class: ['tile', r.live ? 'hot' : null], href: href('overview', null, null, r.id), style: 'text-decoration:none;color:inherit' },
      h('div', { class: 'l' }, `${r.gameName}${r.test ? ' · test' : ''}`), h('div', { class: 'n', style: 'font-size:20px' }, r.name),
      h('div', { class: 'chips', style: 'margin-top:6px' }, h('span', { class: 'pill' }, r.statusLabel), h('span', { class: 'pill quiet' }, plural(r.applicants, 'applicant', 'applicants')), r.live ? h('span', { class: 'pill good' }, 'Tryouts live') : null))))
      : emptyState({ ic: 'overview', title: 'No rounds yet', text: 'There are no recruitment rounds for your games yet.', steps: ['On Discord: Board Inbox → Recruitment → New Round.', 'Set the dates and open applications.', 'Come back here: the round appears straight away.'] }));
}

// ── modal and popover ───────────────────────────────────────
function openModal(m) { st.ui.modal = m; render(); }
function closeModal() { st.ui.modal = null; render(); }
function renderModal() {
  const m = st.ui.modal;
  let body;
  try { body = m.render(); } catch (err) { console.error(err); body = { title: 'Error', body: String(err.message) }; }
  if (!body) { st.ui.modal = null; return null; }
  const el = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === e.currentTarget && !m.sticky) closeModal(); } },
    h('div', { class: ['modal', m.wide || body.wide ? 'wide' : null], role: 'dialog', 'aria-modal': 'true', 'aria-label': body.title },
      h('div', { class: 'mh' }, h('h2', null, body.title), h('button', { class: 'btn ghost icon', 'aria-label': 'Close', onclick: closeModal }, '✕')),
      h('div', { class: 'mb', 'data-scroll': 'modal' }, body.body),
      body.foot ? h('div', { class: 'mf' }, body.foot) : null));
  return el;
}
/** confirm dialog → Promise<boolean> */
function confirmBox(title, text, { yes = 'Confirm', danger = false, typed = null } = {}) {
  return new Promise((resolve) => {
    const k = `confirm-${Date.now()}`;
    const done = (v) => { st.ui.modal = null; render(); resolve(v); };
    openModal({
      sticky: true,
      render: () => ({
        title,
        body: h('div', null, Array.isArray(text) ? text : h('p', null, text), typed ? h('label', { class: 'f', style: 'margin-top:10px' }, h('span', null, `Type "${typed}" to confirm`), field(k, { autocomplete: 'off' })) : null),
        foot: [h('button', { class: 'btn ghost', onclick: () => done(false) }, 'Cancel'), h('button', { class: ['btn', danger ? 'danger' : 'pri'], disabled: typed && draft(k).trim().toLowerCase() !== typed.trim().toLowerCase(), onclick: () => done(typed ? draft(k) : true) }, yes)],
      }),
    });
    setTimeout(() => { const b = document.querySelector('.modal .mf .btn:last-child'); if (b && !typed) b.focus(); else document.querySelector(`[data-k="${k}"]`)?.focus(); }, 30);
  });
}
function openPop(anchor, renderFn) {
  const r = anchor.getBoundingClientRect();
  st.ui.pop = { x: Math.min(r.left, window.innerWidth - 260), y: r.bottom + 6, render: renderFn };
  render();
}
function renderPop() {
  const p = st.ui.pop;
  const el = h('div', { class: 'pop', style: `left:${p.x}px;top:${p.y}px` }, p.render());
  return el;
}
document.addEventListener('mousedown', (e) => {
  if (st.ui.pop && !e.target.closest('.pop') && !e.target.closest('[data-pop]')) { st.ui.pop = null; render(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (st.ui.pop) { st.ui.pop = null; render(); return; }
    if (st.ui.modal && !st.ui.modal.sticky) { closeModal(); return; }
    if (st.ui.modal?.sticky) { st.ui.modal = null; render(); return; }
    if (st.ui.picked) { st.ui.picked = null; render(); return; }
    if (st.view === 'applications' && st.arg) { go('applications', null, st.q); return; }
  }
  if (st.view === 'games' && st.ui.build && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest('input,textarea')) {
    e.preventDefault(); e.shiftKey ? redo() : undo();
  }
  if (st.view === 'applications' && st.arg && !e.target.closest('input,textarea,select') && (e.key === 'j' || e.key === 'k')) {
    const list = filteredApps(); const i = list.findIndex((a) => a.uid === st.arg);
    const next = list[i + (e.key === 'j' ? 1 : -1)];
    if (next) go('applications', next.uid, st.q, { replace: true });
  }
});

// ── small shared pieces ─────────────────────────────────────
const STAGE_CLASS = { review: 'warn', reviewed: 'cool', direct: 'cool', invited: 'info', confirmed: 'good', reschedule: 'warn', withdrawn: 'quiet', placed: 'good', pending: 'warn', notplaced: 'quiet' };
const stagePill = (a) => h('span', { class: ['pill', STAGE_CLASS[a.stage.id] ?? ''] }, a.stage.label);
const trackPill = (t) => h('span', { class: ['pill', t === 'competitive' ? 'info' : t === 'community' ? 'cool' : ''] }, trackShort(t));
const rankScore = (r) => (r && typeof r.score === 'number' ? r.score : -2);
function rankCell(r) {
  if (!r) return h('span', { class: 'dim' }, '—');
  const max = 3000;
  return h('span', { class: 'nowrap', title: r.source ? `Source: ${r.source}` : null }, r.text, r.score >= 0 ? h('span', { class: 'rankbar' }, h('i', { style: `width:${Math.min(100, Math.round((r.score / max) * 100))}%` })) : null);
}
const daysCell = (days) => h('span', { class: 'days', title: (days ?? []).join(', ') || 'No days given' }, DAYS.map(([d, l]) => h('i', { class: (days ?? []).includes(d) ? 'on' : null, title: l })));
const initials = (n) => String(n ?? '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
const avatar = (n) => h('span', { class: 'av', 'aria-hidden': 'true' }, initials(n));
const rolesText = (a) => [a.primary && roleLabel(a.primary), a.secondary && roleLabel(a.secondary)].filter(Boolean).join(' / ') || '—';
const commitText = (id) => st.snap?.commitments.find((c) => c.id === id)?.label ?? '—';
const recLabel = (id) => st.snap?.recs.find((r) => r.id === id)?.label ?? '—';
const sessionLabel = (s) => `Session #${s.no} · ${when(s.start)}`;
function liveSession() { return st.snap?.sessions.find((s) => s.status === 'live') ?? null; }
function currentSession() {
  const s = st.snap; if (!s) return null;
  const want = st.q.s && s.sessionMap[st.q.s];
  return want || liveSession() || s.sessions.find((x) => x.status === 'planned') || s.sessions[s.sessions.length - 1] || null;
}
function sessionGamesPlayers(sess) {
  const playing = new Map(); const drafting = new Map();
  for (const g of sess?.games ?? []) {
    if (!['draft', 'published'].includes(g.status)) continue;
    for (const side of [0, 1]) for (const u of Object.values((g.edit ?? g.teams)?.[side] ?? {})) if (u) (g.status === 'published' ? playing : drafting).set(u, g.no);
    if (g.status === 'published') for (const side of [0, 1]) for (const u of Object.values(g.teams?.[side] ?? {})) if (u) playing.set(u, g.no);
  }
  return { playing, drafting };
}

// ════════════════════════ OVERVIEW ════════════════════════
const STAGES = [['setup', 'Set up'], ['open', 'Applications'], ['tryouts', 'Tryouts'], ['teams', 'Team formation'], ['published', 'Announced']];
function viewOverview(s) {
  const n = s.counts;
  const live = liveSession();
  const checkedIn = live ? Object.keys(live.checkedIn).length : s.apps.filter((a) => a.checkedIn.length).length;
  const tile = (num, label, f, hot = false) => h('button', { class: ['tile', hot && num ? 'hot' : null], onclick: () => go('applications', null, f ? { f } : { f: '' }), title: 'Show these applicants' }, h('div', { class: 'n num' }, String(num)), h('div', { class: 'l' }, label));
  const si = STAGES.findIndex(([id]) => id === s.round.stage);
  const upcoming = [];
  for (const x of s.sessions) if (['planned', 'live'].includes(x.status)) upcoming.push({ at: x.start, text: `${x.status === 'live' ? '🔴 LIVE · ' : ''}Session #${x.no}`, go: () => go(x.status === 'live' ? 'games' : 'sessions', null, x.status === 'live' ? null : null) });
  if (s.round.deadline && s.round.deadline > Date.now()) upcoming.push({ at: s.round.deadline, text: 'Application deadline', go: () => go('settings') });
  if (s.round.tryoutAt && s.round.tryoutAt > Date.now() && !s.sessions.length) upcoming.push({ at: s.round.tryoutAt, text: 'Tryout day (no session yet)', go: () => go('sessions') });
  if (s.round.announceAt && s.round.announceAt > Date.now()) upcoming.push({ at: s.round.announceAt, text: 'Teams announced (planned)', go: () => go(isAdmin() ? 'announcement' : 'teams') });
  upcoming.sort((a, b) => a.at - b.at);
  const problems = [];
  for (const x of s.sessions) {
    for (const p of x.problems) problems.push(`Session #${x.no}: ${p}`);
    if (x.event?.error) problems.push(`Session #${x.no}: Discord event: ${x.event.error}`);
    if (x.status === 'live' && (!x.channels.text || !x.channels.waiting)) problems.push(`Session #${x.no} is live but a channel is missing: press Repair Channels.`);
    const failed = Object.values(x.invites).filter((v) => ['pending', 'confirmed'].includes(v.status) && v.dm === 'failed').length;
    if (failed) problems.push(`Session #${x.no}: ${plural(failed, 'invitation', 'invitations')} couldn't be sent by DM (they still see it in My Application).`);
  }
  for (const e of s.publication?.errors ?? []) problems.push(`Publishing: ${e}`);
  for (const t of s.teams) if (t.error) problems.push(`${t.name}: ${t.error}`);
  return h('div', null,
    h('div', { class: 'head' }, h('div', null, h('h1', null, s.round.name), h('div', { class: 'muted small' }, `${s.game.name} · ${s.round.tracks.map(trackShort).join(' + ')} teams${s.round.deadline ? ` · deadline ${when(s.round.deadline)}` : ''}`)), h('div', { class: 'grow' }),
      live ? h('button', { class: 'btn go', onclick: () => go('games') }, h('span', { class: 'dot live' }), `Session #${live.no} is live: open the tryout`) : null),
    h('div', { class: 'stages', 'aria-label': 'Round stage' }, STAGES.map(([id, label], k) => [k ? h('span', { class: 'bar' }) : null, h('span', { class: ['st', k < si ? 'done' : k === si ? 'now' : null] }, h('b', null, k < si ? '✓' : String(k + 1)), label)])),
    h('div', { class: 'tiles' },
      tile(n.total, 'Applicants', ''), tile(n.competitive, 'Competitive', 'tr:competitive'), tile(n.community, 'Community', 'tr:community'), tile(n.both, 'Open to both', 'tr:both'),
      tile(n.review, 'Awaiting review', 'st:review', true), tile(n.changed, 'Updated since review', 'st:changed', true), tile(n.toInvite, 'Awaiting invitation', 'st:toinvite', true),
      tile(n.pending, 'Unanswered invitations', 'st:invited'), tile(n.confirmed, 'Confirmed', 'st:confirmed'), tile(checkedIn, live ? 'Checked in now' : 'Attended a tryout', 'st:checkedin'),
      tile(n.reschedule, 'Can\'t make it', 'st:reschedule', true), tile(n.noGames ?? 0, 'No trial game yet', 'st:notrial', true), tile(n.awaitingPlacement, 'Not on a team', 'st:unassigned'),
      tile(n.dmFailed, 'Closed DMs', 'st:dmfail'), tile(n.decisionPending, 'Decision pending', 'st:pending')),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Next steps'), h('div', { class: 'grow' })),
        s.attention.length ? h('div', { class: 'list todo' }, s.attention.map((x) => h('div', { class: 'it', role: x.go ? 'button' : null, tabindex: x.go ? 0 : null, onclick: () => x.go && goTarget(x.go), onkeydown: (e) => { if (e.key === 'Enter' && x.go) goTarget(x.go); } },
          h('span', { class: ['lv', x.level] }), h('div', { class: 'grow' }, x.text), x.go ? h('span', { class: 'dim small' }, '→') : null)))
          : h('div', { class: 'empty' }, 'Nothing needs you right now. 🎉')),
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Coming up')),
          upcoming.length ? h('div', { class: 'list todo' }, upcoming.slice(0, 6).map((u) => h('div', { class: 'it', onclick: u.go }, h('span', { class: 'num small muted', style: 'width:130px' }, when(u.at)), h('div', { class: 'grow' }, u.text), h('span', { class: 'dim small' }, ago(u.at))))) : h('div', { class: 'muted small' }, 'No upcoming sessions or deadlines.')),
        problems.length ? h('div', { class: 'card', style: 'border-color:rgba(255,107,129,.4)' }, h('div', { class: 'ch' }, h('h2', null, 'Problems'), h('span', { class: 'badge' }, String(problems.length))), h('div', { class: 'list' }, problems.slice(0, 8).map((p) => h('div', { class: 'it small' }, h('span', { class: 'lv block' }), h('div', { class: 'grow' }, p))))) : null)),
    h('div', { class: 'grid g2', style: 'margin-top:12px' },
      h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Handover notes'), h('span', { class: 'muted small' }, 'for the next manager')),
        h('div', { class: 'toolbar', style: 'margin-bottom:8px' }, field('handover', { placeholder: 'Write a note for the other managers…', style: 'flex:1', maxlength: 600, onkeydown: (e) => { if (e.key === 'Enter') saveHandover(); } }), h('button', { class: 'btn', onclick: saveHandover }, 'Add')),
        s.handover.length ? h('div', { class: 'list' }, [...s.handover].reverse().slice(0, 6).map((x) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, x.text, h('div', { class: 'dim tiny' }, `${nameOf(x.by)} · ${ago(x.at)}`))))) : h('div', { class: 'muted small' }, 'No notes yet.')),
      h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Recent activity'), h('span', { class: 'muted small' }, 'Discord and website')),
        h('div', { class: 'list', style: 'max-height:280px;overflow:auto', 'data-scroll': 'log' }, s.log.slice(0, 25).map((l) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, h('b', null, nameOf(l.by)), ' ', l.text), h('span', { class: 'dim tiny nowrap' }, ago(l.at))))))));
}
async function saveHandover() {
  const text = draft('handover').trim();
  if (!text) return;
  if (await act('handover', { text }, { ok: 'Note added.' })) { clearDraft('handover'); render(); }
}
function goTarget(target) {
  const [v, qs] = target.split('?');
  go(v, null, qs ? Object.fromEntries(new URLSearchParams(qs)) : null);
}

// ════════════════════════ APPLICATIONS ════════════════════════
const FILTERS = {
  st: [['review', 'Awaiting review'], ['reviewed', 'Reviewed'], ['changed', 'Updated since review'], ['toinvite', 'Awaiting invitation'], ['invited', 'Invited, not answered'], ['confirmed', 'Confirmed for a tryout'],
    ['reschedule', 'Can\'t make it'], ['checkedin', 'Checked in / attended'], ['notcheckedin', 'Confirmed, not checked in (live)'], ['notrial', 'No trial game yet'], ['dmfail', 'Closed DMs'], ['clash', 'Clashes with another tryout'],
    ['direct', 'Direct Community candidate'], ['short', 'Shortlisted 📌'], ['evald', 'Has an evaluation'], ['pending', 'Decision pending'], ['returning', 'Returning player'], ['unassigned', 'Not on a team'], ['placed', 'On a team'], ['withdrawn', 'Withdrawn']],
};
const STF = {
  review: (a) => a.status === 'submitted', reviewed: (a) => a.status === 'reviewed', changed: (a) => Boolean(a.changed), direct: (a) => a.flags.direct, short: (a) => a.flags.shortlist, evald: (a) => a.evals > 0,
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
  if (k === 'rec') return v === 'none' ? 'No recommendation' : recLabel(v);
  if (k === 'com') return commitText(v);
  if (k === 'day') return `Free on ${DAYS.find((d) => d[0] === v)?.[1] ?? v}`;
  if (k === 'team') return v === 'none' ? 'Not on a team' : `Team: ${s.teamMap[v]?.name ?? '?'}`;
  if (k === 'sess') return `Invited to Session #${s.sessionMap[v]?.no ?? '?'}`;
  if (k === 'rank') return `Rank ${s.game.rankBands.find((b) => String(b.min) === v)?.label ?? v}+`;
  return f;
}
function matches(a, f) {
  const [k, v] = f.split(':');
  if (k === 'st') return STF[v] ? STF[v](a) : true;
  if (k === 'tr') return a.track === v;
  if (k === 'role') return a.primary === v || a.secondary === v;
  if (k === 'rec') return (a.flags.rec ?? 'none') === v;
  if (k === 'com') return a.commitment === v;
  if (k === 'day') return a.days.includes(v);
  if (k === 'team') return v === 'none' ? !a.team : a.team === v;
  if (k === 'sess') return st.snap.sessionMap[v]?.invites[a.uid] && !['replaced', 'cancelled'].includes(st.snap.sessionMap[v].invites[a.uid].status);
  if (k === 'rank') return Math.max(rankScore(a.current), rankScore(a.peak)) >= Number(v);
  return true;
}
const gameKey = () => st.snap?.round.game ?? 'x';
function appFilters() { if (!st.ui.filters) st.ui.filters = LS.get(`filters:${gameKey()}`, []); return st.ui.filters; }
function setFilters(list) { st.ui.filters = [...new Set(list)]; LS.set(`filters:${gameKey()}`, st.ui.filters); render(); }
function applyQueryFilter(f) { st.ui.appliedF = f; st.ui.filters = f ? f.split(',').filter(Boolean) : []; if (st.snap) LS.set(`filters:${gameKey()}`, st.ui.filters); }
function appSort() { return LS.get(`sort:${gameKey()}`, [['submitted', -1]]); }
const COLS = [
  { id: 'name', label: 'Applicant', sort: (a) => (a.name ?? '').toLowerCase(), cell: (a) => h('td', null, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? ' 📌' : '', a.fake ? h('span', { class: 'pill quiet', style: 'margin-left:6px' }, 'test') : null), h('div', { class: 'sub' }, a.username ? `@${a.username}` : '')), always: true },
  { id: 'account', label: 'Game account', sort: (a) => (a.ign ?? '').toLowerCase(), cell: (a) => h('td', null, a.ign ?? '—', a.links.slice(0, 2).map((l) => [' ', h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', onclick: (e) => e.stopPropagation(), class: 'small' }, l.label)])) },
  { id: 'track', label: 'Applied for', sort: (a) => a.track, cell: (a) => h('td', null, trackPill(a.track)) },
  { id: 'current', label: 'Current rank', sort: (a) => rankScore(a.current), cell: (a) => h('td', null, rankCell(a.current)), desc: true },
  { id: 'peak', label: 'Peak', sort: (a) => rankScore(a.peak), cell: (a) => h('td', null, rankCell(a.peak)), desc: true },
  { id: 'roles', label: 'Roles', sort: (a) => a.primary ?? '', cell: (a) => h('td', null, rolesText(a)) },
  { id: 'days', label: 'Free days', sort: (a) => a.days.length, cell: (a) => h('td', null, daysCell(a.days)), desc: true },
  { id: 'commitment', label: 'Commitment', sort: (a) => a.commitment ?? '', cell: (a) => h('td', { class: 'small' }, commitText(a.commitment)) },
  { id: 'stage', label: 'Status', sort: (a) => a.stage.id, cell: (a) => h('td', null, stagePill(a), a.changed ? h('span', { class: 'pill warn', style: 'margin-left:4px', title: `Changed: ${a.changed.fields.join(', ')}` }, 'updated') : null) },
  { id: 'invite', label: 'Invitation', sort: (a) => a.invite?.no ?? 0, cell: (a) => h('td', { class: 'small' }, a.invite ? [`#${a.invite.no} ${a.invite.status}`, a.invite.dm === 'failed' ? h('span', { class: 'badc', title: 'Closed DMs' }, ' 📭') : null, a.clash.length ? h('span', { class: 'warnc', title: `Clash: ${a.clash.join(', ')}` }, ' ⚠') : null] : h('span', { class: 'dim' }, '—')) },
  { id: 'attendance', label: 'Attended', sort: (a) => a.checkedIn.length, cell: (a) => h('td', { class: 'num' }, a.checkedIn.length ? `✓ ${a.checkedIn.length}` : h('span', { class: 'dim' }, '—')), desc: true },
  { id: 'trials', label: 'Trial games', sort: (a) => a.trials.done + a.trials.planned / 10, cell: (a) => h('td', { class: 'num' }, `${a.trials.done}`, a.trials.planned ? h('span', { class: 'dim' }, ` +${a.trials.planned}`) : null) },
  { id: 'rec', label: 'Recommendation', sort: (a) => a.flags.rec ?? '', cell: (a) => h('td', { class: 'small' }, a.flags.rec ? recLabel(a.flags.rec) : h('span', { class: 'dim' }, '—'), a.flags.direct ? h('span', { class: 'pill cool', style: 'margin-left:4px' }, 'direct') : null) },
  { id: 'team', label: 'Team', sort: (a) => st.snap.teamMap[a.team]?.name ?? '', cell: (a) => h('td', { class: 'small' }, a.team ? st.snap.teamMap[a.team]?.name : h('span', { class: 'dim' }, '—')) },
  { id: 'notes', label: 'Notes', sort: (a) => a.notes, cell: (a) => h('td', { class: 'num' }, a.notes ? `${a.notes}${a.evals ? ` · ${a.evals}📋` : ''}` : h('span', { class: 'dim' }, '—')), desc: true },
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
  if (uids?.length) p.set('uids', uids.join(','));
  return `${API}/rounds/${encodeURIComponent(st.cid)}/export.csv?${p}`;
}
function viewApplications(s) {
  const list = filteredApps();
  const cols = visibleCols();
  const sorts = appSort();
  const sel = st.ui.sel;
  for (const u of [...sel]) if (!s.appMap[u]) sel.delete(u);
  const allSel = list.length > 0 && list.every((a) => sel.has(a.uid));
  const f = appFilters();
  const saved = LS.get(`saved:${gameKey()}`, []);
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Applications'), h('span', { class: 'muted' }, `${list.length} of ${s.apps.filter((a) => a.status !== 'withdrawn').length}`), h('div', { class: 'grow' }),
      h('div', { class: 'toolbar' },
        field('q-apps', { type: 'search', placeholder: 'Search name, account, notes…', 'aria-label': 'Search applicants', style: 'width:240px', oninput2: () => render() }),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, filterMenu) }, '⏷ Filters', f.length ? h('span', { class: 'badge' }, String(f.length)) : null),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, columnMenu) }, 'Columns'),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => savedMenu(saved)) }, '★ Saved views'),
        h('button', { class: 'btn', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => exportMenu(list)) }, '⇩ Export'))),
    f.length || sorts.length > 1 ? h('div', { class: 'chips', style: 'margin-bottom:10px' },
      f.map((x) => h('span', { class: 'fchip' }, filterLabel(x), h('button', { 'aria-label': `Remove filter ${filterLabel(x)}`, onclick: () => setFilters(f.filter((y) => y !== x)) }, '×'))),
      f.length ? h('button', { class: 'btn ghost sm', onclick: () => setFilters([]) }, 'Clear filters') : null,
      sorts.length > 1 ? h('span', { class: 'muted small' }, `Sorted by ${sorts.map(([id, d]) => `${COLS.find((c) => c.id === id)?.label} ${d > 0 ? '↑' : '↓'}`).join(', then ')}`) : null) : null,
    sel.size ? bulkBar(s, [...sel]) : null,
    h('div', { class: 'tablewrap', 'data-scroll': 'apps-table' },
      h('table', { class: 't' },
        h('thead', null, h('tr', null,
          h('th', { class: 'cb' }, h('input', { type: 'checkbox', 'aria-label': 'Select all shown', checked: allSel, onchange: (e) => { for (const a of list) e.target.checked ? sel.add(a.uid) : sel.delete(a.uid); render(); } })),
          cols.map((c) => {
            const k = sorts.findIndex((x) => x[0] === c.id);
            return h('th', { scope: 'col', title: 'Click to sort · Shift+click to add a second sort', 'aria-sort': k === 0 ? (sorts[0][1] > 0 ? 'ascending' : 'descending') : null, onclick: (e) => sortBy(c.id, e.shiftKey) }, c.label, k >= 0 ? h('span', { class: 'si' }, `${sorts[k][1] > 0 ? '▲' : '▼'}${sorts.length > 1 ? k + 1 : ''}`) : null);
          }))),
        h('tbody', null, list.length ? list.map((a) => h('tr', { class: [sel.has(a.uid) ? 'sel' : null, st.arg === a.uid ? 'open' : null], tabindex: 0, onclick: () => go('applications', a.uid, st.q), onkeydown: (e) => { if (e.key === 'Enter') go('applications', a.uid, st.q); if (e.key === ' ') { e.preventDefault(); sel.has(a.uid) ? sel.delete(a.uid) : sel.add(a.uid); render(); } } },
          h('td', { class: 'cb', onclick: (e) => e.stopPropagation() }, h('input', { type: 'checkbox', 'aria-label': `Select ${a.name}`, checked: sel.has(a.uid), onchange: (e) => { e.target.checked ? sel.add(a.uid) : sel.delete(a.uid); render(); } })),
          cols.map((c) => c.cell(a))))
          : h('tr', null, h('td', { colspan: cols.length + 1, class: 'empty' }, s.apps.length ? 'No applicants match these filters.' : 'No applications yet.'))))),
    h('div', { class: 'muted tiny', style: 'margin-top:8px' }, 'Tip: Shift+click a column to sort by more than one · J / K moves between applicants in the side panel · Space selects a row'));
}
function filterMenu() {
  const s = st.snap; const f = appFilters();
  const opt = (key, label) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: f.includes(key), onchange: (e) => setFilters(e.target.checked ? [...f, key] : f.filter((x) => x !== key)) }), label);
  return h('div', { class: 'cols' },
    h('div', null, h('h4', null, 'Status'), FILTERS.st.map(([v, l]) => opt(`st:${v}`, l))),
    h('div', null,
      h('h4', null, 'Applied for'), ['competitive', 'community', 'both'].map((t) => opt(`tr:${t}`, trackShort(t))),
      h('h4', null, 'Role (main or second)'), s.game.roles.map((r) => opt(`role:${r.id}`, r.label)),
      s.game.rankBands.length ? [h('h4', null, 'Rank (current or peak)'), s.game.rankBands.map((b) => opt(`rank:${b.min}`, `${b.label}+`))] : null,
      h('h4', null, 'Recommendation'), opt('rec:none', 'None yet'), s.recs.map((r) => opt(`rec:${r.id}`, r.label)),
      h('h4', null, 'Commitment'), s.commitments.map((c) => opt(`com:${c.id}`, c.label)),
      h('h4', null, 'Free on'), DAYS.map(([d, l]) => opt(`day:${d}`, l)),
      s.sessions.length ? [h('h4', null, 'Invited to'), s.sessions.map((x) => opt(`sess:${x.id}`, sessionLabel(x)))] : null,
      s.teams.length ? [h('h4', null, 'Team'), opt('team:none', 'Not on a team'), s.teams.map((t) => opt(`team:${t.id}`, t.name))] : null));
}
function columnMenu() {
  const v = LS.get(`cols:${gameKey()}`, DEFAULT_COLS);
  return h('div', null, h('h4', null, 'Show columns'), COLS.filter((c) => !c.always).map((c) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: v.includes(c.id), onchange: (e) => { LS.set(`cols:${gameKey()}`, e.target.checked ? [...v, c.id] : v.filter((x) => x !== c.id)); render(); } }), c.label)),
    h('div', { class: 'opt', onclick: () => { LS.set(`cols:${gameKey()}`, DEFAULT_COLS); render(); } }, '↺ Default columns'));
}
function savedMenu(saved) {
  const k = 'saved-name';
  return h('div', { style: 'width:280px' },
    h('h4', null, 'Saved views (this browser)'),
    saved.length ? saved.map((x, i) => h('div', { class: 'opt' }, h('span', { style: 'flex:1', onclick: () => { LS.set(`sort:${gameKey()}`, x.sort); st.ui.pop = null; setFilters(x.filters); } }, x.name), h('button', { class: 'btn ghost sm', 'aria-label': `Delete ${x.name}`, onclick: () => { saved.splice(i, 1); LS.set(`saved:${gameKey()}`, saved); render(); } }, '×'))) : h('div', { class: 'muted small', style: 'padding:4px 8px' }, 'Nothing saved yet.'),
    h('h4', null, 'Save the current filters and sort'),
    h('div', { class: 'toolbar', style: 'padding:0 6px 4px' }, field(k, { placeholder: 'Name, e.g. "Mid laners to invite"', style: 'flex:1' }), h('button', { class: 'btn sm', onclick: () => { const n = draft(k).trim(); if (!n) return; saved.push({ name: n.slice(0, 40), filters: appFilters(), sort: appSort() }); LS.set(`saved:${gameKey()}`, saved.slice(-20)); clearDraft(k); render(); } }, 'Save')));
}
function exportMenu(list) {
  const sel = [...st.ui.sel];
  const a = (url, label, sub) => h('a', { class: 'opt', href: url, download: '', style: 'color:inherit;text-decoration:none;flex-direction:column;align-items:flex-start' }, h('span', null, label), sub ? h('span', { class: 'dim tiny' }, sub) : null);
  return h('div', { style: 'width:300px' },
    h('h4', null, 'Spreadsheet (CSV, opens in Excel / Google Sheets)'),
    a(exportUrl({ uids: list.map((x) => x.uid) }), `The ${list.length} shown`, 'Uses the current filters'),
    sel.length ? a(exportUrl({ uids: sel }), `The ${sel.length} selected`) : null,
    a(exportUrl(), 'Everyone (not withdrawn)'),
    isAdmin() ? [h('h4', null, 'Recruitment Admins'), a(exportUrl({ internal: true, uids: list.map((x) => x.uid) }), 'Shown, with internal observations', 'Recommendations and notes: keep it private')] : null);
}

// ── bulk actions (preview first; the bot re-checks everything when you confirm) ──
function bulkBar(s, uids) {
  const inviteable = s.sessions.filter((x) => ['planned', 'live'].includes(x.status));
  return h('div', { class: 'bulkbar' },
    h('b', null, `${uids.length} selected`),
    h('button', { class: 'btn sm', onclick: () => bulkPreview('review', uids) }, '✓ Mark reviewed'),
    inviteable.length ? h('button', { class: 'btn sm', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => h('div', null, h('h4', null, 'Invite to'), inviteable.map((x) => h('div', { class: 'opt', onclick: () => { st.ui.pop = null; bulkPreview('invite', uids, x.id); } }, sessionLabel(x)))) ) }, '✉ Invite to session…') : null,
    h('button', { class: 'btn sm', onclick: () => bulkMark(uids, { shortlist: true }, 'Shortlisted') }, '📌 Shortlist'),
    uids.length >= 2 && uids.length <= 5 ? h('button', { class: 'btn sm', onclick: () => openCompare(uids) }, '⇆ Compare') : null,
    h('div', { class: 'grow', style: 'flex:1' }),
    h('button', { class: 'btn ghost sm', onclick: () => { st.ui.sel.clear(); render(); } }, 'Clear selection'));
}
async function bulkMark(uids, set, label) {
  let n = 0;
  for (const uid of uids) { const r = await act('app.set', { uid, set, expect: null }, { quiet: true }); if (r && !r.failed) n++; }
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
          p2.clashes?.length ? h('p', { class: 'warnc small' }, `⚠ Clash with another game's tryout: ${p2.clashes.map(nameOf).join(', ')}.`) : null,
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
        ['Applied for', (a) => trackShort(a.track)], ['Current rank', (a) => a.current?.text ?? '—'], ['Peak', (a) => a.peak?.text ?? '—'], ['Roles', rolesText], ['Account', (a) => a.ign ?? '—'],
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
const noteText = (n) => (n.kind === 'eval' ? Object.entries(n.fields ?? {}).filter(([, v]) => v).map(([k, v]) => `${n.labels?.[k] ?? k}: ${v}`).join(' · ') : n.text);

// ── applicant side panel ────────────────────────────────────
function drawer(uid) {
  const s = st.snap; const a = appOf(uid);
  if (!a) return h('aside', { class: 'drawer' }, h('div', { class: 'dh' }, h('div', { class: 'grow' }, 'This application no longer exists.'), h('button', { class: 'btn ghost icon', onclick: () => go('applications', null, st.q) }, '✕')));
  loadDetail(uid);
  const d = st.detail[uid]?.data;
  const list = filteredApps(); const idx = list.findIndex((x) => x.uid === uid);
  const set = (k, v) => act('app.set', { uid, set: { [k]: v }, expect: { [k]: a.flags[k] } }, { ok: 'Saved.' });
  const locked = s.round.finalised;
  const openSessions = s.sessions.filter((x) => ['planned', 'live'].includes(x.status));
  return h('aside', { class: 'drawer', role: 'dialog', 'aria-label': `Application of ${a.name}` },
    h('div', { class: 'dh' }, avatar(a.name),
      h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name), h('div', { class: 'muted small' }, a.username ? `@${a.username}` : '', a.ign ? ` · ${a.ign}` : ''),
        h('div', { class: 'chips', style: 'margin-top:6px' }, trackPill(a.track), stagePill(a), a.flags.shortlist ? h('span', { class: 'pill info' }, '📌 Shortlisted') : null, a.returning ? h('span', { class: 'pill cool' }, `Returning · ${a.returning.team}`) : null)),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn ghost icon', title: 'Previous (K)', disabled: idx <= 0, onclick: () => go('applications', list[idx - 1].uid, st.q, { replace: true }) }, '↑'),
        h('button', { class: 'btn ghost icon', title: 'Next (J)', disabled: idx < 0 || idx >= list.length - 1, onclick: () => go('applications', list[idx + 1].uid, st.q, { replace: true }) }, '↓'),
        h('button', { class: 'btn ghost icon', 'aria-label': 'Close', onclick: () => go('applications', null, st.q) }, '✕'))),
    h('div', { class: 'db', 'data-scroll': `drawer-${uid}` },
      h('section', null, h('div', { class: 'actions' },
        a.status !== 'withdrawn' ? h('button', { class: ['btn sm', a.flags.reviewed ? 'go' : null], disabled: locked, onclick: () => set('reviewed', !a.flags.reviewed) }, a.flags.reviewed ? '✓ Reviewed' : 'Mark reviewed') : null,
        a.changed ? h('button', { class: 'btn sm', onclick: () => set('changesChecked', true) }, `✏ Seen the update (${a.changed.fields.join(', ')})`) : null,
        h('button', { class: ['btn sm', a.flags.shortlist ? 'go' : null], onclick: () => set('shortlist', !a.flags.shortlist) }, a.flags.shortlist ? '📌 On shortlist' : '📌 Shortlist'),
        a.track !== 'competitive' ? h('button', { class: ['btn sm', a.flags.direct ? 'go' : null], disabled: locked, title: 'Community applicants can be placed without a tryout', onclick: () => set('direct', !a.flags.direct) }, a.flags.direct ? '🤝 Direct Community candidate' : '🤝 Direct Community') : null,
        h('button', { class: ['btn sm', a.flags.decision === 'pending' ? 'go' : null], disabled: locked || a.status === 'withdrawn', onclick: () => set('decision', a.flags.decision === 'pending' ? null : 'pending') }, '⏳ Decision pending'),
        h('select', { 'aria-label': 'Recommendation', onchange: (e) => set('rec', e.target.value) }, h('option', { value: 'none', selected: !a.flags.rec }, 'No recommendation'), s.recs.map((r) => h('option', { value: r.id, selected: a.flags.rec === r.id }, r.label))),
        a.outcome === 'pending' && s.round.publishedAt ? h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox('Send the final result?', `${a.name} gets a DM that we couldn't offer a spot this round.`, { yes: 'Send', danger: true })) act('app.closePending', { uid }, { ok: 'Final result sent.' }); } }, 'Send final result (not placed)') : null),
      h('div', { class: 'muted tiny', style: 'margin-top:6px' }, `The applicant sees: "${a.applicantSees}". Marks, recommendations and notes are internal.`)),
      a.status !== 'withdrawn' && openSessions.length && !locked ? h('section', null, h('h3', null, 'Invitation'),
        a.invite?.current ? h('div', { class: 'toolbar' }, h('span', null, `Session #${a.invite.no}: `, h('b', null, a.invite.status), a.invite.dm === 'failed' ? h('span', { class: 'badc' }, ' (closed DMs)') : null), h('button', { class: 'btn sm', onclick: async () => { if (await confirmBox('Cancel the invitation?', `${a.name} is told the invitation was withdrawn.`, { yes: 'Cancel invitation', danger: true })) act('session.uninvite', { sid: a.invite.sid, uid }, { ok: 'Invitation cancelled.' }); } }, 'Cancel invitation')) : null,
        h('div', { class: 'toolbar', style: 'margin-top:6px' }, openSessions.filter((x) => !(a.invite?.current && a.invite.sid === x.id)).map((x) => h('button', { class: 'btn sm', onclick: () => bulkPreview('invite', [uid], x.id) }, `✉ ${a.invite?.current ? 'Move to' : 'Invite to'} #${x.no} · ${day(x.start)}`))),
        a.clash.length ? h('div', { class: 'warnc small', style: 'margin-top:4px' }, `⚠ Also in: ${a.clash.join(', ')}`) : null) : null,
      h('section', null, h('h3', null, 'Application'),
        h('dl', { class: 'kv' },
          h('dt', null, 'Account'), h('dd', null, a.ign ?? '—', a.links.map((l) => [' · ', h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.label)])),
          h('dt', null, 'Current rank'), h('dd', null, a.current ? `${a.current.text}${a.current.source ? ` (${a.current.source})` : ''}` : '—'),
          h('dt', null, 'Peak'), h('dd', null, a.peak?.text ?? '—'),
          a.verified ? [h('dt', null, 'Checked by bot'), h('dd', null, a.verified.missing ? 'Account not found' : a.verified.text, a.verified.at ? h('span', { class: 'dim' }, ` · ${ago(a.verified.at)}`) : null)] : null,
          h('dt', null, 'Roles'), h('dd', null, rolesText(a)),
          a.agents ? [h('dt', null, 'Agents'), h('dd', null, a.agents)] : null, a.heroes ? [h('dt', null, 'Heroes'), h('dd', null, a.heroes)] : null,
          h('dt', null, 'Free days'), h('dd', null, daysCell(a.days), ' ', a.days.map((x) => DAYS.find((y) => y[0] === x)?.[1]).join(', ')),
          h('dt', null, 'Commitment'), h('dd', null, commitText(a.commitment)),
          h('dt', null, 'Tryout dates'), h('dd', null, a.sessionAvail.length ? a.sessionAvail.map((sid) => s.sessionMap[sid] ? `#${s.sessionMap[sid].no}` : null).filter(Boolean).join(', ') || '—' : 'Didn\'t tick any'),
          a.experience ? [h('dt', null, 'Experience'), h('dd', { style: 'white-space:pre-wrap' }, a.experience)] : null,
          a.extra ? [h('dt', null, 'Anything else'), h('dd', { style: 'white-space:pre-wrap' }, a.extra)] : null,
          h('dt', null, 'Applied'), h('dd', null, when(a.submittedAt), a.updatedAt && a.updatedAt !== a.submittedAt ? h('span', { class: 'dim' }, ` · updated ${ago(a.updatedAt)}`) : null),
          a.team ? [h('dt', null, 'Draft team'), h('dd', null, h('a', { href: href('teams') }, s.teamMap[a.team]?.name))] : null)),
      d ? h('section', null, h('h3', null, 'Tryouts'),
        h('div', { class: 'chips', style: 'margin-bottom:6px' }, h('span', { class: 'pill' }, `Invited ${d.participation.invited}`), h('span', { class: 'pill' }, `Confirmed ${d.participation.confirmed}`), h('span', { class: 'pill good' }, `Attended ${d.participation.attended}`), d.participation.noShow ? h('span', { class: 'pill bad' }, `No-show ${d.participation.noShow}`) : null, h('span', { class: 'pill' }, `Games ${d.participation.played}${d.participation.planned ? ` +${d.participation.planned}` : ''}`)),
        d.invites.length ? h('div', { class: 'timeline' }, d.invites.map((v) => h('div', { class: ['ev', v.status === 'confirmed' ? 'good' : v.status === 'reschedule' ? 'warn' : null] }, h('b', null, `Session #${v.no}`), ` · ${day(v.start)} · ${v.status}${v.checkedIn ? ' · checked in' : ''}${v.dm === 'failed' ? ' · DM failed' : ''}`, v.note ? h('div', { class: 'muted' }, `"${v.note}"`) : null))) : h('div', { class: 'muted small' }, 'Not invited yet.'),
        d.trials.length ? h('div', { style: 'margin-top:8px' }, d.trials.map((t) => h('div', { class: 'small' }, `S#${t.sno} Game ${pad2(t.no)} · ${s.game.sides[t.side]} · ${t.slotLabel} · ${t.status}`))) : null,
        d.inhouse ? h('div', { class: 'small muted', style: 'margin-top:6px' }, `Inhouse: ${d.inhouse.wins} W · ${d.inhouse.losses} L${d.inhouse.mvps ? ` · ${d.inhouse.mvps} MVP` : ''}`) : null) : h('section', null, h('div', { class: 'muted small' }, st.detail[uid]?.error ?? 'Loading history…')),
      h('section', null, h('h3', null, 'Observations'), observationForms(uid, {}), notesList(uid)),
      d?.updates?.length ? h('section', null, h('h3', null, 'Messages the applicant got'), d.updates.map((x) => h('div', { class: 'small', style: 'margin-bottom:5px' }, h('span', { class: 'dim' }, `${ago(x.at)} · `), x.text))) : null,
      d?.log?.length ? h('section', null, h('h3', null, 'History'), d.log.map((l) => h('div', { class: 'small', style: 'margin-bottom:3px' }, h('span', { class: 'dim' }, `${ago(l.at)} · `), h('b', null, nameOf(l.by)), ' ', l.text))) : null));
}

// ── observations: free text + tags, and the optional structured evaluation ──
function observationForms(uid, ctx = {}) {
  const s = st.snap;
  const kn = `note-${uid}`; const kt = `tags-${uid}`;
  const tags = st.ui.drafts[kt] ?? (st.ui.drafts[kt] = []);
  const evalOpen = st.ui.drafts[`evalopen-${uid}`];
  const save = async () => {
    const text = draft(kn).trim();
    if (!text && !tags.length) return toast('Write something or pick a tag first.', 'warn');
    const r = await act('app.note', { uid, text, tags, sid: ctx.sid ?? null, gno: ctx.gno ?? null }, { ok: 'Observation saved.' });
    if (r && !r.failed) { clearDraft(kn); st.ui.drafts[kt] = []; render(); }
  };
  return h('div', { class: 'card', style: 'padding:10px;margin-bottom:8px' },
    field(kn, { multiline: true, placeholder: ctx.gno ? `Observation for Game ${pad2(ctx.gno)}…` : 'Quick observation…', maxlength: 500, rows: 2, onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); } }),
    h('div', { class: 'chips', style: 'margin:6px 0' }, s.noteTags.map((t) => h('span', { class: ['tag', tags.includes(t) ? 'on' : null], role: 'checkbox', 'aria-checked': String(tags.includes(t)), tabindex: 0,
      onclick: () => { const i = tags.indexOf(t); i >= 0 ? tags.splice(i, 1) : tags.push(t); render(); }, onkeydown: (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); const i = tags.indexOf(t); i >= 0 ? tags.splice(i, 1) : tags.push(t); render(); } } }, t))),
    h('div', { class: 'toolbar' }, h('button', { class: 'btn sm pri', onclick: save }, 'Save observation'), h('span', { class: 'dim tiny' }, 'Ctrl+Enter'), h('div', { style: 'flex:1' }),
      h('button', { class: 'btn sm ghost', onclick: () => { st.ui.drafts[`evalopen-${uid}`] = !evalOpen; render(); } }, evalOpen ? 'Hide evaluation' : '📋 Structured evaluation')),
    evalOpen ? h('div', { style: 'margin-top:8px;display:grid;gap:6px' },
      s.criteria.map((c) => h('label', { class: 'f' }, h('span', null, c.label), field(`ev-${uid}-${c.id}`, { maxlength: 300, placeholder: 'Optional, a few words' }))),
      h('div', { class: 'toolbar' }, h('button', { class: 'btn sm pri', onclick: async () => {
        const values = Object.fromEntries(s.criteria.map((c) => [c.id, draft(`ev-${uid}-${c.id}`)]));
        const r = await act('app.eval', { uid, values, sid: ctx.sid ?? null, gno: ctx.gno ?? null }, { ok: 'Evaluation saved.' });
        if (r && !r.failed) { clearDraft(...s.criteria.map((c) => `ev-${uid}-${c.id}`)); st.ui.drafts[`evalopen-${uid}`] = false; render(); }
      } }, 'Save evaluation'), h('span', { class: 'dim tiny' }, 'Every field is optional. Nothing is scored or added up.'))) : null);
}
function notesList(uid) {
  const notes = [...(st.snap.notes[uid] ?? [])].reverse();
  if (!notes.length) return h('div', { class: 'muted small' }, 'No observations yet.');
  return h('div', null, notes.map((n) => h('div', { class: ['note', n.kind === 'eval' ? 'eval' : null] },
    h('div', { class: 'meta' }, h('b', null, nameOf(n.by)), h('span', null, ago(n.at)), n.where ? h('span', null, `· ${n.where}`) : null, n.kind === 'eval' ? h('span', { class: 'pill cool' }, 'Evaluation') : null, (n.tags ?? []).map((t) => h('span', { class: 'tag' }, t))),
    n.kind === 'eval' ? h('dl', { class: 'kv' }, Object.entries(n.fields ?? {}).filter(([, v]) => v).map(([k, v]) => [h('dt', null, n.labels?.[k] ?? k), h('dd', null, v)])) : h('div', { style: 'white-space:pre-wrap' }, n.text))));
}

// ════════════════════════ SESSIONS ════════════════════════
const INV_ORDER = ['confirmed', 'pending', 'reschedule', 'declined', 'replaced', 'cancelled'];
const INV_LABEL = { confirmed: 'Confirmed', pending: 'Waiting for an answer', reschedule: 'Can\'t make it', declined: 'Declined', replaced: 'Moved to another session', cancelled: 'Cancelled' };
function viewSessions(s) {
  const open = st.arg;
  const canCreate = !s.round.finalised && s.round.status !== 'archived';
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Sessions'), h('span', { class: 'muted small' }, 'Tryout dates are fixed by the club; applicants confirm or tell you they can\'t make it.'), h('div', { class: 'grow' }),
      canCreate ? h('button', { class: 'btn pri', onclick: () => sessionForm(null) }, '+ New session') : null),
    s.sessions.length ? h('div', { class: 'grid' }, s.sessions.map((x) => sessionCard(s, x, open === x.id)))
      : emptyState({ ic: 'sessions', title: 'No sessions yet', text: 'Add the tryout day so you can invite applicants.', actions: canCreate ? h('button', { class: 'btn pri', onclick: () => sessionForm(null) }, '+ New session') : null, steps: ['Add a session with the fixed tryout time.', 'Invite applicants (you see a preview before anything is sent).', 'On the day, start it under Trial Games.'] }));
}
function invCounts(x) {
  const n = { confirmed: 0, pending: 0, reschedule: 0, failed: 0, total: 0 };
  for (const v of Object.values(x.invites)) { if (n[v.status] !== undefined) n[v.status]++; if (['pending', 'confirmed', 'reschedule'].includes(v.status)) n.total++; if (['pending', 'confirmed'].includes(v.status) && v.dm === 'failed') n.failed++; }
  return n;
}
function sessionCard(s, x, open) {
  const n = invCounts(x);
  const live = x.status === 'live';
  const active = ['planned', 'live'].includes(x.status);
  const statusPill = h('span', { class: ['pill', live ? 'good' : x.status === 'planned' ? 'info' : 'quiet'] }, live ? h('span', { class: 'dot live' }) : null, { planned: 'Planned', live: 'Live', ended: 'Ended', cancelled: 'Cancelled' }[x.status] ?? x.status);
  return h('div', { class: 'card' },
    h('div', { class: 'ch' },
      h('h2', null, `Session #${x.no}`), statusPill,
      h('span', { class: 'muted' }, `${when(x.start)}${x.openEnd ? ' (start time only)' : ` – ${clock(x.end)}`}`),
      h('div', { class: 'grow' }),
      active ? h('button', { class: 'btn sm', onclick: () => inviteModal(x) }, '✉ Invite') : null,
      active && n.pending ? h('button', { class: 'btn sm', title: 'Remind everyone who hasn\'t answered (skips anyone reminded in the last 10 minutes)', onclick: () => act('session.remind', { sid: x.id }, { ok: (r) => r.text ?? 'Reminders sent.' }) }, '🔔 Remind') : null,
      x.status === 'planned' ? h('button', { class: 'btn sm go', onclick: async () => { if (await confirmBox(`Start Session #${x.no}?`, 'This opens the session chat and the waiting room and lets confirmed players in.', { yes: 'Start session' })) act('session.start', { sid: x.id }, { ok: (r) => r.text ?? 'Session started.' }); } }, '▶ Start') : null,
      live ? h('button', { class: 'btn sm go', onclick: () => go('games') }, 'Open live tryout') : null,
      h('button', { class: 'btn sm ghost', 'aria-expanded': String(open), onclick: () => go('sessions', open ? null : x.id) }, open ? 'Hide details' : 'Details')),
    h('div', { class: 'chips' },
      h('span', { class: 'pill good' }, `${n.confirmed} confirmed`), h('span', { class: 'pill info' }, `${n.pending} waiting`), n.reschedule ? h('span', { class: 'pill warn' }, `${n.reschedule} can't make it`) : null,
      n.failed ? h('span', { class: 'pill bad' }, `${n.failed} closed DMs`) : null,
      live ? h('span', { class: 'pill good' }, `${Object.keys(x.checkedIn).length} checked in`) : null,
      x.games.length ? h('span', { class: 'pill' }, `${x.games.filter((g) => g.status !== 'cancelled').length} trial games`) : null,
      h('span', { class: ['pill', x.event.error ? 'bad' : x.event.listed ? 'good' : 'quiet'], title: x.event.error ?? '' }, x.event.test ? 'Test: no Discord event' : x.event.error ? 'Discord event problem' : x.event.listed ? 'Discord event listed' : 'No Discord event'),
      live || x.status === 'ended' ? h('span', { class: ['pill', x.channels.text && x.channels.waiting ? 'good' : live ? 'bad' : 'quiet'] }, x.channels.text && x.channels.waiting ? 'Channels ready' : live ? 'Channel missing' : 'Channels closed') : null,
      h('span', { class: 'pill quiet' }, x.managers.length ? `Managers: ${x.managers.map(nameOf).join(', ')}` : 'No managers set')),
    x.problems.length ? h('div', { class: 'warns', style: 'margin-top:8px' }, x.problems.map((p) => h('div', { class: 'warn' }, p))) : null,
    open ? sessionDetail(s, x) : null);
}
function sessionDetail(s, x) {
  const active = ['planned', 'live'].includes(x.status);
  const byStatus = {};
  for (const [uid, v] of Object.entries(x.invites)) (byStatus[v.status] ??= []).push([uid, v]);
  const notInvited = s.apps.filter((a) => a.status !== 'withdrawn' && !x.invites[a.uid] && a.sessionAvail.includes(x.id));
  return h('div', { style: 'margin-top:12px;border-top:1px solid var(--line);padding-top:12px' },
    h('div', { class: 'toolbar', style: 'margin-bottom:10px' },
      active ? h('button', { class: 'btn sm', onclick: () => sessionForm(x) }, '✎ Edit time & notes') : null,
      active ? h('button', { class: 'btn sm', onclick: () => managersModal(x) }, '👥 Responsible managers') : null,
      x.status === 'live' ? h('button', { class: 'btn sm', onclick: () => act('session.repair', { sid: x.id }, { ok: (r) => r.text ?? 'Channels checked.' }) }, '🔧 Repair channels') : null,
      x.status === 'live' ? h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(`End Session #${x.no}?`, 'The session chat and voice channels close. Trial games and observations are kept.', { yes: 'End session', danger: true })) act('session.end', { sid: x.id }, { ok: 'Session ended.' }); } }, '■ End session') : null,
      x.status === 'planned' ? h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(`Cancel Session #${x.no}?`, 'Everyone invited gets a DM that the session is cancelled. This can\'t be undone.', { yes: 'Cancel session', danger: true, typed: `#${x.no}` })) act('session.cancel', { sid: x.id }, { ok: 'Session cancelled.' }); } }, 'Cancel session') : null),
    x.notes ? h('div', { class: 'small', style: 'margin-bottom:10px;white-space:pre-wrap' }, h('b', null, 'Instructions: '), x.notes) : null,
    x.plan.length ? h('div', { class: 'small muted', style: 'margin-bottom:10px' }, `Planned game times: ${x.plan.map(clock).join(', ')}`) : null,
    h('div', { class: 'grid g2' },
      INV_ORDER.filter((k) => byStatus[k]?.length).map((k) => h('div', null, h('h3', { style: 'margin-bottom:6px' }, `${INV_LABEL[k]} (${byStatus[k].length})`),
        h('div', { class: 'list' }, byStatus[k].map(([uid, v]) => {
          const a = appOf(uid);
          return h('div', { class: 'it small' },
            h('div', { class: 'grow' }, h('a', { href: href('applications', uid) }, nameOf(uid)), a ? h('span', { class: 'dim' }, ` · ${rolesText(a)} · ${a.current?.text ?? ''}`) : null,
              v.dm === 'failed' ? h('span', { class: 'badc' }, ' · closed DMs') : null, v.reconfirm ? h('span', { class: 'warnc' }, ' · asked to confirm the new time') : null,
              a?.clash.length ? h('span', { class: 'warnc' }, ` · ⚠ ${a.clash.join(', ')}`) : null,
              v.note ? h('div', { class: 'muted' }, `"${v.note}"`) : null, x.checkedIn[uid] ? h('span', { class: 'good' }, ' · checked in') : null),
            active && ['pending', 'confirmed', 'reschedule'].includes(k) ? h('button', { class: 'btn sm ghost', title: 'Cancel this invitation', onclick: async () => { if (await confirmBox('Cancel the invitation?', `${nameOf(uid)} is told the invitation was withdrawn.`, { yes: 'Cancel invitation', danger: true })) act('session.uninvite', { sid: x.id, uid }, { ok: 'Invitation cancelled.' }); } }, '✕') : null);
        })))),
      notInvited.length && active ? h('div', null, h('h3', { style: 'margin-bottom:6px' }, `Can attend, not invited (${notInvited.length})`), h('div', { class: 'namelist' }, notInvited.map((a) => h('span', null, a.name))), h('button', { class: 'btn sm', onclick: () => bulkPreview('invite', notInvited.map((a) => a.uid), x.id) }, `Invite these ${notInvited.length}`)) : null));
}
function sessionForm(x) {
  const k = x ? `sf-${x.id}` : 'sf-new';
  const s = st.snap;
  if (!(`${k}-start` in st.ui.drafts)) {
    const def = s.round.tryoutAt ?? (Date.now() + 7 * 86_400_000);
    st.ui.drafts[`${k}-start`] = msToOslo(x?.start ?? def);
    st.ui.drafts[`${k}-end`] = msToOslo(x && !x.openEnd ? x.end : (x?.start ?? def) + 3 * 3_600_000).slice(11);
    st.ui.drafts[`${k}-open`] = x ? x.openEnd : true;
    st.ui.drafts[`${k}-plan`] = x?.plan.map(clock).join(', ') ?? '';
    st.ui.drafts[`${k}-notes`] = x?.notes ?? '';
  }
  const base = x?.rev ?? null;
  openModal({
    sticky: true,
    render: () => {
      const cur = x ? st.snap.sessionMap[x.id] : null;
      const moved = x && cur && cur.rev !== base;
      const confirmed = x ? Object.values(cur?.invites ?? {}).filter((v) => v.status === 'confirmed').length : 0;
      return {
        title: x ? `Edit Session #${x.no}` : 'New session',
        body: h('div', { style: 'display:grid;gap:10px' },
          moved ? h('div', { class: 'banner lock', style: 'border-radius:8px' }, 'Another manager changed this session while you were editing. Close and open it again to see their version.') : null,
          h('label', { class: 'f' }, h('span', null, 'Date and start time (Norwegian time)'), field(`${k}-start`, { type: 'datetime-local' })),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(st.ui.drafts[`${k}-open`]), onchange: (e) => { st.ui.drafts[`${k}-open`] = e.target.checked; render(); } }), 'Start time only (no fixed end)'),
          st.ui.drafts[`${k}-open`] ? null : h('label', { class: 'f' }, h('span', null, 'End time'), field(`${k}-end`, { type: 'time' })),
          h('label', { class: 'f' }, h('span', null, 'Planned game times (optional)'), field(`${k}-plan`, { placeholder: 'e.g. 19:15, 20:00, 20:45' })),
          h('label', { class: 'f' }, h('span', null, 'Instructions for the players (optional)'), field(`${k}-notes`, { multiline: true, maxlength: 1000, placeholder: 'e.g. Join the waiting room 10 minutes early with your game updated.' })),
          x && confirmed ? h('p', { class: 'warnc small' }, `Changing the time asks the ${confirmed} confirmed ${confirmed === 1 ? 'player' : 'players'} to confirm again (they get a DM).`) : null),
        foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn pri', disabled: moved, onclick: async () => {
          const start = osloToMs(draft(`${k}-start`));
          if (!start) return toast('Pick a date and start time.', 'warn');
          const openEnd = Boolean(st.ui.drafts[`${k}-open`]);
          let end = null;
          if (!openEnd) { const [hh, mm] = String(draft(`${k}-end`)).split(':').map(Number); end = osloToMs(`${msToOslo(start).slice(0, 11)}${pad2(hh)}:${pad2(mm)}`); if (end && end <= start) end += 86_400_000; }
          const fields = { start, end, openEnd, plan: draft(`${k}-plan`), notes: draft(`${k}-notes`) };
          const r = x ? await act('session.edit', { sid: x.id, fields, rev: base }, { ok: (res) => res.text ?? 'Session updated.' }) : await act('session.create', { fields }, { ok: (res) => `Session #${res.no} created.` });
          if (r && !r.failed) { clearDraft(`${k}-start`, `${k}-end`, `${k}-open`, `${k}-plan`, `${k}-notes`); closeModal(); }
        } }, x ? 'Save changes' : 'Create session')],
      };
    },
  });
}
async function managersModal(x) {
  if (!st.managers) { try { st.managers = (await api(`/rounds/${encodeURIComponent(st.cid)}/managers`)).managers; } catch (err) { toast(err.message, 'bad'); return; } }
  const chosen = new Set(x.managers);
  openModal({
    render: () => ({
      title: `Managers for Session #${x.no}`,
      body: h('div', null, h('p', { class: 'muted small' }, 'They are pinged in the session chat and can see the waiting room.'),
        st.managers.length ? st.managers.map((m) => h('label', { class: 'opt check', style: 'display:flex;padding:4px 0' }, h('input', { type: 'checkbox', checked: chosen.has(m.uid), onchange: (e) => { e.target.checked ? chosen.add(m.uid) : chosen.delete(m.uid); } }), m.name)) : h('p', null, 'No managers found (check the Tryout Manager roles in Setup).')),
      foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn pri', onclick: async () => { const r = await act('session.managers', { sid: x.id, uids: [...chosen] }, { ok: 'Managers saved.' }); if (r && !r.failed) closeModal(); } }, 'Save')],
    }),
  });
}
function inviteModal(x) {
  const k = `inv-${x.id}`;
  const chosen = st.ui.drafts[`${k}-sel`] ?? (st.ui.drafts[`${k}-sel`] = []);
  openModal({
    wide: true, sticky: true,
    render: () => {
      const s = st.snap; const sess = s.sessionMap[x.id];
      if (!sess) return null;
      const q = draft(`${k}-q`).toLowerCase();
      const onlyAvail = st.ui.drafts[`${k}-avail`] ?? false;
      const list = s.apps.filter((a) => a.status !== 'withdrawn' && !['pending', 'confirmed'].includes(sess.invites[a.uid]?.status))
        .filter((a) => !q || `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q))
        .filter((a) => !onlyAvail || a.sessionAvail.includes(x.id))
        .sort((a, b) => (STF.toinvite(b) - STF.toinvite(a)) || (b.sessionAvail.includes(x.id) - a.sessionAvail.includes(x.id)) || (a.name ?? '').localeCompare(b.name ?? ''));
      const toggle = (uid, on) => { const i = chosen.indexOf(uid); if (on && i < 0) chosen.push(uid); if (!on && i >= 0) chosen.splice(i, 1); render(); };
      return {
        title: `Invite to Session #${sess.no} · ${when(sess.start)}`,
        body: h('div', null,
          h('div', { class: 'toolbar', style: 'margin-bottom:8px' }, field(`${k}-q`, { type: 'search', placeholder: 'Search…', style: 'width:220px', oninput2: () => render() }),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: onlyAvail, onchange: (e) => { st.ui.drafts[`${k}-avail`] = e.target.checked; render(); } }), 'Only people who ticked this date'),
            h('button', { class: 'btn sm', onclick: () => { for (const a of list.filter(STF.toinvite)) if (!chosen.includes(a.uid)) chosen.push(a.uid); render(); } }, 'Select everyone awaiting invitation'),
            chosen.length ? h('button', { class: 'btn sm ghost', onclick: () => { chosen.length = 0; render(); } }, 'Clear') : null),
          h('div', { class: 'tablewrap', style: 'max-height:52vh', 'data-scroll': `inv-${x.id}` }, h('table', { class: 't' },
            h('thead', null, h('tr', null, h('th', { class: 'cb nosort' }), ['Applicant', 'Applied for', 'Rank', 'Roles', 'Status', 'This date', 'Other tryouts'].map((l) => h('th', { class: 'nosort' }, l)))),
            h('tbody', null, list.map((a) => h('tr', { onclick: () => toggle(a.uid, !chosen.includes(a.uid)), class: chosen.includes(a.uid) ? 'sel' : null },
              h('td', { class: 'cb' }, h('input', { type: 'checkbox', checked: chosen.includes(a.uid), 'aria-label': `Select ${a.name}`, onclick: (e) => e.stopPropagation(), onchange: (e) => toggle(a.uid, e.target.checked) })),
              h('td', null, h('span', { class: 'nm' }, a.name)), h('td', null, trackPill(a.track)), h('td', null, a.current?.text ?? '—'), h('td', null, rolesText(a)), h('td', null, stagePill(a)),
              h('td', null, a.sessionAvail.includes(x.id) ? h('span', { class: 'good' }, '✓ can attend') : a.sessionAvail.length ? h('span', { class: 'warnc' }, 'ticked another date') : h('span', { class: 'dim' }, 'didn\'t tick')),
              h('td', { class: 'small' }, a.clash.length ? h('span', { class: 'warnc' }, `⚠ ${a.clash.join(', ')}`) : h('span', { class: 'dim' }, '—')))))))),
        foot: [h('span', { class: 'muted small grow' }, `${chosen.length} selected. You'll see a preview before anything is sent.`), h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'),
          h('button', { class: 'btn pri', disabled: !chosen.length, onclick: async () => { const uids = [...chosen]; const r = await act('bulk.preview', { kind: 'invite', uids, sid: x.id }, { quiet: true }); if (r && !r.failed) { chosen.length = 0; showBulk(r); } } }, 'Preview invitations')],
      };
    },
  });
}

// ════════════════════════ TRIAL GAMES (live tryout day) ════════════════════════
function sessionPeople(s, sess) {
  const v = st.voice && st.voice.sid === sess.id ? st.voice : null;
  const waiting = new Set((v?.waiting ?? []).filter((u) => s.appMap[u]));
  const { playing, drafting } = sessionGamesPlayers(sess);
  const invited = Object.entries(sess.invites).filter(([, x]) => !['replaced', 'cancelled'].includes(x.status));
  const all = new Set([...invited.map(([u]) => u), ...Object.keys(sess.checkedIn)]);
  const tabs = { waiting: [], available: [], playing: [], notin: [], absent: [], all: [] };
  for (const u of all) {
    const a = s.appMap[u]; if (!a) continue;
    const inv = sess.invites[u];
    const ci = Boolean(sess.checkedIn[u]);
    tabs.all.push(u);
    if (waiting.has(u)) tabs.waiting.push(u);
    if (playing.has(u)) tabs.playing.push(u);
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
    steps: todo.length ? null : ['Pick a player on the left, or press ✎ on a player in a trial game.', 'Write what you saw and add tags.', 'Fill in the evaluation fields if you like (nothing is scored).'] });
}
function viewGames(s) {
  const sessions = s.sessions.filter((x) => x.status !== 'cancelled');
  const sess = currentSession();
  if (!sess || !sessions.length) return h('div', { class: 'content' }, emptyState({ ic: 'games', title: 'No tryout session yet', text: 'Trial games are built here on the tryout day.', actions: h('a', { class: 'btn pri', href: href('sessions') }, 'Go to Sessions'), steps: ['Create a session under Sessions and invite players.', 'On the day, start it here and check players in.', 'Drag players onto Blue and Red, then publish the game.'] }));
  const P = sessionPeople(s, sess);
  const live = sess.status === 'live';
  const confirmed = Object.values(sess.invites).filter((v) => v.status === 'confirmed').length;
  const games = sess.games.filter((g) => g.status !== 'cancelled');
  const running = games.filter((g) => g.status === 'published').length;
  const doneN = games.filter((g) => g.status === 'done').length;
  const counter = (n, label, tab) => h('div', { class: 'c', style: tab ? 'cursor:pointer' : null, onclick: tab ? () => { st.ui.ptab = tab; render(); } : null }, h('b', { class: 'num' }, String(n)), h('span', null, label));
  const lastGame = [...games].reverse()[0];
  const open = st.arg ? sess.games.find((g) => String(g.no) === st.arg) : null;
  if (open) ensureBuilder(sess, open); else if (st.ui.build) { st.ui.build = null; st.ui.picked = null; }
  return h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' },
    h('div', { class: 'livehead' },
      sessions.length > 1 ? h('select', { 'aria-label': 'Session', onchange: (e) => go('games', null, { s: e.target.value }) }, sessions.map((x) => h('option', { value: x.id, selected: x.id === sess.id }, `${sessionLabel(x)}${x.status === 'live' ? ' · LIVE' : x.status === 'ended' ? ' · ended' : ''}`))) : h('h2', null, `Session #${sess.no}`),
      live ? h('span', { class: 'pill good' }, h('span', { class: 'dot live' }), 'Live') : h('span', { class: 'pill' }, sess.status === 'planned' ? `Starts ${when(sess.start)}` : 'Ended'),
      h('div', { class: 'counters' }, counter(confirmed, 'Confirmed', 'all'), counter(Object.keys(sess.checkedIn).length, 'Checked in', 'available'), counter(P.voice ? P.tabs.waiting.length : '–', 'Waiting room', 'waiting'), counter(P.tabs.playing.length, 'Playing', 'playing'), counter(P.tabs.available.length, 'Available', 'available'), counter(P.tabs.notin.length, 'Not checked in', 'notin'), counter(`${running}/${doneN}`, 'Running / done')),
      h('div', { style: 'flex:1' }),
      sess.status === 'planned' ? h('button', { class: 'btn go', onclick: async () => { if (await confirmBox(`Start Session #${sess.no}?`, 'Opens the session chat and the waiting room and lets confirmed players in.', { yes: 'Start session' })) act('session.start', { sid: sess.id }, { ok: (r) => r.text ?? 'Session started.' }); } }, '▶ Start session') : null,
      live ? h('button', { class: 'btn', title: 'Check in everyone with an invitation who is in the waiting room', onclick: () => act('session.checkinWaiting', { sid: sess.id }, { ok: (r) => `Checked in ${r.added} (${r.inRoom} in the waiting room).` }) }, '✓ Check in waiting room') : null,
      ['planned', 'live'].includes(sess.status) ? h('button', { class: 'btn pri', onclick: () => newGame(sess, null) }, '+ New game') : null,
      ['planned', 'live'].includes(sess.status) && lastGame ? h('button', { class: 'btn', title: `Start a new game with the same teams as Game ${pad2(lastGame.no)}`, onclick: () => newGame(sess, lastGame.no) }, `⧉ Copy Game ${pad2(lastGame.no)}`) : null,
      live ? h('button', { class: 'btn ghost', title: 'Recreate missing channels and fix permissions', onclick: () => act('session.repair', { sid: sess.id }, { ok: (r) => r.text ?? 'Channels checked.' }) }, '🔧') : null,
      live ? h('button', { class: 'btn danger', onclick: async () => { if (await confirmBox(`End Session #${sess.no}?`, 'The session chat and voice channels close. Games and observations are kept.', { yes: 'End session', danger: true })) act('session.end', { sid: sess.id }, { ok: 'Session ended.' }); } }, 'End') : null),
    sess.problems.length ? h('div', { class: 'banner off' }, sess.problems.join(' · ')) : null,
    h('div', { class: 'liveview' },
      playerPanel(s, sess, P),
      h('div', { class: 'colR', 'data-scroll': `games-r-${sess.id}` },
        st.arg && sess.games.some((g) => String(g.no) === st.arg) ? builderView(s, sess, P) : [
          h('div', { class: 'toolbar', style: 'margin-bottom:12px' }, h('div', { class: 'seg', role: 'tablist' },
            h('button', { class: st.ui.rtab === 'games' ? 'on' : null, role: 'tab', onclick: () => { st.ui.rtab = 'games'; render(); } }, 'Games'),
            h('button', { class: st.ui.rtab === 'rotation' ? 'on' : null, role: 'tab', onclick: () => { st.ui.rtab = 'rotation'; render(); } }, 'Rotation')),
          h('span', { class: 'muted small' }, st.ui.rtab === 'games' ? 'Drag players from the left onto a game, or open a game to build its teams.' : 'Who has played which game. Nothing is placed automatically.')),
          st.ui.rtab === 'rotation' ? rotation(s, sess, P) : gameCards(s, sess, P)])));
}
async function newGame(sess, copyFrom) {
  const r = await act('game.new', { sid: sess.id, copyFrom }, { ok: (x) => `Game ${pad2(x.no)} created.` });
  if (r && !r.failed) go('games', String(r.no), st.q);
}
function playerPanel(s, sess, P) {
  const tab = st.ui.ptab in P.tabs ? st.ui.ptab : 'available';
  const q = draft('q-players').toLowerCase();
  const roleF = st.ui.drafts['role-players'] ?? '';
  const sort = st.ui.drafts['sort-players'] ?? 'games';
  const build = st.ui.build && st.arg && String(st.ui.build.no) === st.arg && st.ui.build.sid === sess.id ? st.ui.build : null;
  const inBuild = new Set(build ? [0, 1].flatMap((side) => Object.values(build.teams[side])) : []);
  let list = P.tabs[tab].map((u) => s.appMap[u]).filter(Boolean)
    .filter((a) => !q || `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q))
    .filter((a) => !roleF || a.primary === roleF || a.secondary === roleF);
  list.sort(sort === 'rank' ? (a, b) => rankScore(b.current) - rankScore(a.current) : sort === 'name' ? (a, b) => (a.name ?? '').localeCompare(b.name ?? '') : (a, b) => (a.trials.done - b.trials.done) || ((sess.satOut[b.uid] ?? 0) - (sess.satOut[a.uid] ?? 0)));
  const labels = { waiting: 'Waiting room', available: 'Available', playing: 'Playing', notin: 'Not checked in', absent: 'Can\'t make it', all: 'All' };
  return h('div', { class: 'colL' },
    h('div', { class: 'ptabs', role: 'tablist', 'aria-label': 'Players' }, Object.keys(labels).map((k) => h('button', { class: tab === k ? 'on' : null, role: 'tab', 'aria-selected': String(tab === k), onclick: () => { st.ui.ptab = k; render(); } }, labels[k], h('i', null, k === 'waiting' && !P.voice ? '?' : String(P.tabs[k].length))))),
    h('div', { class: 'toolbar', style: 'padding:8px 10px' },
      field('q-players', { type: 'search', placeholder: 'Search players', style: 'flex:1;min-width:90px', oninput2: () => render() }),
      h('select', { 'aria-label': 'Role filter', onchange: (e) => { st.ui.drafts['role-players'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any role'), s.game.roles.map((r) => h('option', { value: r.id, selected: roleF === r.id }, r.label))),
      h('select', { 'aria-label': 'Sort players', onchange: (e) => { st.ui.drafts['sort-players'] = e.target.value; render(); } }, [['games', 'Fewest games'], ['rank', 'Rank'], ['name', 'Name']].map(([v, l]) => h('option', { value: v, selected: sort === v }, l)))),
    tab === 'waiting' && !P.voice ? h('div', { class: 'muted small', style: 'padding:0 12px 6px' }, sess.status === 'live' ? 'Reading the waiting room from Discord…' : 'The waiting room opens when the session starts.') : null,
    h('div', { class: 'pscroll', 'data-scroll': `pool-${sess.id}-${tab}`, onDragOver: (e) => { if (build) { e.preventDefault(); } }, onDrop: (e) => { if (!build) return; e.preventDefault(); const d = readDrag(e); if (d?.from) builderEdit((t) => { delete t[d.from.side][d.from.slot]; }); } },
      list.length ? h('div', { class: 'pool' }, list.map((a) => playerChip(s, sess, a, P, { build, inBuild, roleF })))
        : h('div', { class: 'empty small' }, { waiting: 'Nobody in the waiting room.', available: sess.status === 'live' ? 'Nobody available. Check people in from the waiting room.' : 'Check-in opens when the session starts.', playing: 'No game is running.', notin: 'Everyone is checked in.', absent: 'Nobody.', all: 'Nobody is invited to this session yet.' }[tab])),
    h('div', { class: 'muted tiny', style: 'padding:6px 12px;border-top:1px solid var(--line)' }, build ? 'Drag onto a slot, or press Enter on a player and then Enter on a slot. Esc cancels.' : 'Open a game to place players.'));
}
function playerChip(s, sess, a, P, { build, inBuild, roleF }) {
  const busyNo = P.playing.get(a.uid);
  const thisGame = build && String(busyNo) === String(build.no);
  const busy = build && busyNo && !thisGame;
  const picked = st.ui.picked?.uid === a.uid;
  const ci = Boolean(sess.checkedIn[a.uid]);
  const sat = sess.satOut[a.uid] ?? 0;
  const chip = h('div', {
    class: ['chip', busy ? 'busy' : null, picked ? 'picked' : null, roleF && a.primary === roleF ? 'prefer' : roleF && a.secondary === roleF ? 'second' : null, inBuild.has(a.uid) ? 'quiet' : null],
    draggable: build && !busy ? 'true' : null, tabindex: 0, role: 'button', 'aria-pressed': picked ? 'true' : 'false', 'data-k': `pchip-${a.uid}`,
    'aria-label': `${a.name}, ${rolesText(a)}, ${a.trials.done} games played${busy ? `, playing Game ${pad2(busyNo)}` : ''}`,
    onDragStart: (e) => { e.dataTransfer.setData('text/plain', JSON.stringify({ uid: a.uid })); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); st.ui.dragUid = a.uid; highlightSlots(a.uid); },
    onDragEnd: (e) => { e.currentTarget.classList.remove('dragging'); st.ui.dragUid = null; highlightSlots(null); },
    onKeydown: (e) => { if (e.key === 'Enter' && build && !busy) { st.ui.picked = picked ? null : { uid: a.uid }; render(); } },
    onClick: (e) => { if (e.target.closest('button')) return; if (build && !busy) { st.ui.picked = picked ? null : { uid: a.uid }; render(); } },
  },
  avatar(a.name),
  h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? ' 📌' : ''), h('div', { class: 'meta' }, `${rolesText(a)} · ${a.current?.text ?? 'no rank'}${busyNo ? ` · ${thisGame ? 'in this game' : `Game ${pad2(busyNo)}`}` : P.drafting.has(a.uid) ? ` · draft G${pad2(P.drafting.get(a.uid))}` : ''}${sat >= 2 ? ` · sat out ${sat}` : ''}`)),
  sess.status === 'live' && !ci ? h('button', { class: 'btn sm go', title: 'Check in', onclick: () => act('session.checkin', { sid: sess.id, uid: a.uid, on: true }, { ok: `${a.name} checked in.` }) }, 'Check in') : null,
  h('button', { class: 'btn sm ghost icon', title: 'Quick observation', 'aria-label': `Quick observation on ${a.name}`, 'data-pop': 1, onclick: (e) => quickNote(e.currentTarget, a.uid, sess, busyNo) }, '✎'),
  h('span', { class: ['gp', a.trials.done ? null : 'zero'], title: `${a.trials.done} games played${a.trials.planned ? `, ${a.trials.planned} planned` : ''}` }, String(a.trials.done)));
  return chip;
}
function quickNote(anchor, uid, sess, gno) {
  openPop(anchor, () => {
    const cur = sess ? st.snap.sessionMap[sess.id] : null;
    const running = cur?.status === 'live' ? cur.games.filter((g) => g.status === 'published') : [];
    const move = (target, label) => h('button', { class: 'btn sm', onclick: () => act('session.move', { sid: cur.id, uid, target }, { ok: `${nameOf(uid)} moved to ${label}.` }) }, label);
    return h('div', { style: 'width:340px' }, h('h4', null, `Observation · ${nameOf(uid)}${gno ? ` · Game ${pad2(gno)}` : ''}`), observationForms(uid, { sid: sess?.id ?? null, gno: gno ?? null }),
      cur?.status === 'live' ? [h('h4', null, 'Move in voice'), h('div', { class: 'actions', style: 'padding:0 6px 6px' }, move('wait', 'Waiting room'), running.map((g) => [0, 1].map((side) => move(`g${g.no}:${side}`, `G${pad2(g.no)} ${st.snap.game.sides[side]}`))))] : null,
      h('a', { class: 'small', href: href('evaluations', uid) }, 'Open full profile →'));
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

// ── game cards ──────────────────────────────────────────────
function gameCards(s, sess, P) {
  const games = sess.games.filter((g) => g.status !== 'cancelled' || st.ui.showCancelled);
  const cancelled = sess.games.filter((g) => g.status === 'cancelled').length;
  if (!games.length) return h('div', { class: 'card empty' }, h('p', null, 'No trial games yet.'), ['planned', 'live'].includes(sess.status) ? h('button', { class: 'btn pri', onclick: () => newGame(sess, null) }, '+ New game') : null);
  return h('div', null, h('div', { class: 'games' }, [...games].reverse().map((g) => gameCard(s, sess, g, P))),
    cancelled ? h('button', { class: 'btn ghost sm', style: 'margin-top:10px', onclick: () => { st.ui.showCancelled = !st.ui.showCancelled; render(); } }, st.ui.showCancelled ? 'Hide cancelled games' : `Show ${cancelled} cancelled`) : null);
}
const GSTATUS = { draft: ['Draft', 'info'], published: ['Running', 'good'], done: ['Completed', 'quiet'], cancelled: ['Cancelled', 'quiet'] };
function gameCard(s, sess, g, P) {
  const teams = g.edit ?? g.teams;
  const vc = P.voice?.games?.[g.no];
  const [label, cls] = GSTATUS[g.status] ?? [g.status, ''];
  const live = sess.status === 'live';
  const canEdit = ['draft', 'published'].includes(g.status) && ['planned', 'live'].includes(sess.status);
  const dropOnSide = (side) => ({
    onDragOver: (e) => { if (canEdit) { e.preventDefault(); e.currentTarget.classList.add('over'); } },
    onDragLeave: (e) => e.currentTarget.classList.remove('over'),
    onDrop: async (e) => {
      e.preventDefault(); e.currentTarget.classList.remove('over');
      const d = readDrag(e); if (!d?.uid) return;
      const next = [{ ...(teams[0] ?? {}) }, { ...(teams[1] ?? {}) }];
      for (const sd of [0, 1]) for (const [k, v] of Object.entries(next[sd])) if (v === d.uid) delete next[sd][k];
      const a = appOf(d.uid);
      const free = s.game.slots.filter((x) => !next[side][x.id]);
      const slot = free.find((x) => x.role && x.role === a?.primary) ?? free.find((x) => x.role && x.role === a?.secondary) ?? free[0];
      if (!slot) return toast(`${s.game.sides[side]} is full. Open the game to swap players.`, 'warn');
      next[side][slot.id] = d.uid;
      await act('game.roster', { sid: sess.id, no: g.no, teams: next, base: g.rev }, { ok: `${a?.name ?? 'Player'} added to ${s.game.sides[side]} (${slot.label}).` });
    },
  });
  return h('div', { class: ['gcard', g.status] },
    h('div', { class: 'gh' }, h('b', null, `Game ${pad2(g.no)}`), h('span', { class: ['pill', cls] }, label), g.unpublished ? h('span', { class: 'pill warn', title: 'Roster changes not published yet' }, 'unpublished changes') : null,
      h('span', { class: 'muted small' }, g.at ? clock(g.at) : ''), h('div', { style: 'flex:1' }),
      canEdit ? h('button', { class: 'btn sm', onclick: () => go('games', String(g.no), st.q) }, 'Edit teams') : null),
    h('div', { class: 'mini' }, [0, 1].map((side) => h('div', { class: [`side${side}`, 'drop'], ...dropOnSide(side) },
      h('div', { class: 'small', style: 'font-weight:700;margin-bottom:2px' }, s.game.sides[side], vc ? h('span', { class: 'dim', title: 'In the team voice channel now' }, ` · 🔊 ${vc[side].length}`) : null),
      s.game.slots.map((sl) => { const u = teams?.[side]?.[sl.id]; return h('div', { class: 'sl' }, h('em', null, sl.label), u ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); quickNote(e.currentTarget, u, sess, g.no); }, 'data-pop': 1, style: 'color:inherit' }, nameOf(u)) : h('span', { class: 'dim' }, '—')); })))),
    g.warnings.filter((w) => w.level !== 'info').length ? h('div', { class: 'warns' }, g.warnings.filter((w) => w.level !== 'info').slice(0, 4).map((w) => h('div', { class: w.level }, w.text))) : null,
    h('div', { class: 'actions' },
      g.status === 'draft' && live ? h('button', { class: 'btn sm pri', onclick: () => publishGameFlow(s, sess, g) }, 'Publish') : null,
      g.status === 'draft' && !live ? h('span', { class: 'muted small' }, 'Publish once the session is live.') : null,
      g.status === 'published' && g.unpublished ? h('button', { class: 'btn sm pri', onclick: () => publishGameFlow(s, sess, g) }, 'Update roster') : null,
      g.status === 'published' ? h('button', { class: 'btn sm', title: 'Move the players into their team voice channels', onclick: () => act('game.voice', { sid: sess.id, no: g.no, to: 'team' }, { ok: voiceText }) }, '🔊 To team voice') : null,
      g.status === 'published' ? h('button', { class: 'btn sm', onclick: () => act('game.voice', { sid: sess.id, no: g.no, to: 'wait' }, { ok: voiceText }) }, '↩ Waiting room') : null,
      g.status === 'published' ? h('button', { class: 'btn sm go', onclick: async () => { if (await confirmBox(`Complete Game ${pad2(g.no)}?`, 'Players go back to the waiting room and the game counts as played.', { yes: 'Complete game' })) act('game.finish', { sid: sess.id, no: g.no }, { ok: `Game ${pad2(g.no)} completed.` }); } }, '✓ Complete') : null,
      canEdit ? h('button', { class: 'btn sm ghost', 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => gameMenu(s, sess, g)) }, '⋯') : null));
}
const voiceText = (r) => `Moved ${r.moved ?? 0}.${r.notInVoice?.length ? ` Not in voice: ${r.notInVoice.join(', ')}.` : ''}${r.failed?.length ? ` Couldn't move: ${r.failed.join(', ')}.` : ''}${r.skipped ? ` ${r.skipped} test players skipped.` : ''}`;
function gameMenu(s, sess, g) {
  const k = `gtime-${g.no}`;
  if (!(k in st.ui.drafts)) st.ui.drafts[k] = g.at ? clock(g.at) : '';
  return h('div', { style: 'width:240px' },
    h('h4', null, 'Game time'), h('div', { class: 'toolbar', style: 'padding:0 6px' }, field(k, { type: 'time', style: 'flex:1' }), h('button', { class: 'btn sm', onclick: () => { st.ui.pop = null; act('game.time', { sid: sess.id, no: g.no, at: draft(k) }, { ok: 'Time saved.' }); } }, 'Save')),
    h('h4', null, 'Game'),
    g.unpublished ? h('div', { class: 'opt', onclick: () => { st.ui.pop = null; act('game.discard', { sid: sess.id, no: g.no }, { ok: 'Unpublished changes discarded.' }); } }, '↺ Discard unpublished changes') : null,
    h('div', { class: 'opt', onclick: () => { st.ui.pop = null; newGame(sess, g.no); } }, '⧉ New game with these teams'),
    h('div', { class: 'opt badc', onclick: async () => { st.ui.pop = null; if (await confirmBox(`Cancel Game ${pad2(g.no)}?`, g.status === 'published' ? 'The game ends now and players go back to the waiting room. It doesn\'t count as played.' : 'The draft is removed.', { yes: 'Cancel game', danger: true })) act('game.cancel', { sid: sess.id, no: g.no }, { ok: 'Game cancelled.' }); } }, '✕ Cancel game'));
}
async function publishGameFlow(s, sess, g) {
  const teams = g.edit ?? g.teams;
  const blocks = g.warnings.filter((w) => w.level === 'block');
  if (blocks.length) return toast(`Fix these first: ${blocks.map((w) => w.text).join(' · ')}`, 'bad', 7000);
  const changes = [];
  if (g.status === 'published') for (const side of [0, 1]) for (const sl of s.game.slots) { const a = g.teams?.[side]?.[sl.id]; const b = g.edit?.[side]?.[sl.id]; if (a !== b) changes.push(`${s.game.sides[side]} ${sl.label}: ${a ? nameOf(a) : 'empty'} → ${b ? nameOf(b) : 'empty'}`); }
  const roster = h('div', { class: 'mini', style: 'margin-top:8px' }, [0, 1].map((side) => h('div', { class: `side${side}` }, h('b', null, s.game.sides[side]), s.game.slots.map((sl) => h('div', { class: 'sl' }, h('em', null, sl.label), teams?.[side]?.[sl.id] ? nameOf(teams[side][sl.id]) : '—')))));
  const ok = await confirmBox(g.status === 'published' ? `Update Game ${pad2(g.no)}?` : `Publish Game ${pad2(g.no)}?`,
    [h('p', null, g.status === 'published' ? 'The game card in the session chat is updated, voice access changes and the players who changed are pinged.' : 'The bot posts the game card, creates the team voice channels and pings the players.'),
      changes.length ? h('div', { class: 'small' }, changes.map((c) => h('div', null, c))) : roster,
      g.warnings.filter((w) => w.level === 'warn').length ? h('div', { class: 'warns', style: 'margin-top:8px' }, g.warnings.filter((w) => w.level === 'warn').map((w) => h('div', { class: 'warn' }, w.text))) : null],
    { yes: g.status === 'published' ? 'Update roster' : 'Publish game' });
  if (!ok) return;
  const r = await act('game.publish', { sid: sess.id, no: g.no, base: g.rev }, { ok: (x) => x.text ?? 'Published.' });
  if (r && !r.failed && r.problems?.length) toast(r.problems.join(' · '), 'warn', 8000);
}

// ── drag-and-drop team builder ──────────────────────────────
const cloneTeams = (t) => [{ ...(t?.[0] ?? {}) }, { ...(t?.[1] ?? {}) }];
function syncBuilder() {
  const b = st.ui.build; const s = st.snap;
  if (!b || !s) return;
  const g = s.sessionMap[b.sid]?.games.find((x) => x.no === b.no);
  if (!g) { st.ui.build = null; return; }
  b.status = g.status;
  if (b.saving) return;
  if (!b.dirty) { b.teams = cloneTeams(g.edit ?? g.teams); b.base = g.rev; b.conflict = false; }
  else if (g.rev !== b.base) b.conflict = true;
}
function ensureBuilder(sess, g) {
  const b = st.ui.build;
  if (b && b.sid === sess.id && b.no === g.no) return b;
  st.ui.build = { sid: sess.id, no: g.no, base: g.rev, teams: cloneTeams(g.edit ?? g.teams), undo: [], redo: [], dirty: false, saving: false, conflict: false, status: g.status };
  st.ui.picked = null;
  return st.ui.build;
}
let saveTimer = null;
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
  clearTimeout(saveTimer); saveTimer = setTimeout(saveBuilder, 350);
}
function undo() { const b = st.ui.build; if (!b?.undo.length) return; b.redo.push(cloneTeams(b.teams)); b.teams = b.undo.pop(); b.dirty = true; render(); clearTimeout(saveTimer); saveTimer = setTimeout(saveBuilder, 350); }
function redo() { const b = st.ui.build; if (!b?.redo.length) return; b.undo.push(cloneTeams(b.teams)); b.teams = b.redo.pop(); b.dirty = true; render(); clearTimeout(saveTimer); saveTimer = setTimeout(saveBuilder, 350); }
async function saveBuilder() {
  const b = st.ui.build; if (!b || !b.dirty || b.saving || b.conflict) return;
  b.saving = true; render();
  const sent = JSON.stringify(b.teams);
  const r = await act('game.roster', { sid: b.sid, no: b.no, teams: b.teams, base: b.base }, { quiet: true, silentCodes: ['conflict'], key: `roster|${b.sid}|${b.no}|${sent}` });
  b.saving = false;
  if (r && !r.failed) { b.base = r.rev; if (JSON.stringify(b.teams) === sent) b.dirty = false; else { clearTimeout(saveTimer); saveTimer = setTimeout(saveBuilder, 200); } }
  else if (r?.code === 'conflict') { b.conflict = true; toast('Another manager changed this game at the same time. Choose whose version to keep.', 'warn', 7000); }
  else if (r?.failed) { b.dirty = true; }
  render();
}
function placeInSlot(uid, side, slot) {
  const s = st.snap; const b = st.ui.build;
  const sess = s.sessionMap[b.sid];
  const { playing } = sessionGamesPlayers(sess);
  const busyNo = playing.get(uid);
  if (busyNo && busyNo !== b.no) { toast(`${nameOf(uid)} is playing Game ${pad2(busyNo)} right now.`, 'bad'); return; }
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
function builderView(s, sess, P) {
  const g = sess.games.find((x) => String(x.no) === st.arg);
  const b = ensureBuilder(sess, g);
  const canEdit = ['draft', 'published'].includes(g.status) && ['planned', 'live'].includes(sess.status);
  const teams = b.teams;
  const previous = sess.games.filter((x) => x.no !== g.no && x.status !== 'cancelled');
  const filled = [0, 1].reduce((n, side) => n + Object.values(teams[side]).filter(Boolean).length, 0);
  const total = s.game.slots.length * 2;
  const live = sess.status === 'live';
  const saveState = b.conflict ? h('span', { class: 'pill warn' }, 'Conflict') : b.saving ? h('span', { class: 'pill' }, 'Saving…') : b.dirty ? h('span', { class: 'pill warn' }, 'Not saved yet') : h('span', { class: 'pill good' }, g.status === 'published' && g.unpublished ? 'Saved privately · not published' : 'Saved');
  const picked = st.ui.picked;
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
    h('span', { class: 'sl' }, sl.label),
    a ? h('div', { class: ['chip', picked?.uid === u ? 'picked' : null], draggable: canEdit ? 'true' : null, style: 'cursor:grab',
      onDragStart: (e) => { e.dataTransfer.setData('text/plain', JSON.stringify({ uid: u, from: { side, slot: sl.id } })); e.currentTarget.classList.add('dragging'); highlightSlots(u); },
      onDragEnd: (e) => { e.currentTarget.classList.remove('dragging'); highlightSlots(null); } },
    avatar(a.name), h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name), h('div', { class: 'meta' }, `${rolesText(a)} · ${a.current?.text ?? 'no rank'}${sess.status === 'live' && !sess.checkedIn[u] ? ' · not checked in' : ''}`)),
    h('span', { class: ['gp', a.trials.done ? null : 'zero'], title: 'Games played' }, String(a.trials.done)))
      : h('div', { class: 'who' }, picked ? `Place ${nameOf(picked.uid)} here` : 'Drop a player'),
    u && canEdit ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Remove ${a?.name ?? 'player'}`, onclick: () => builderEdit((t) => { delete t[side][sl.id]; }) }, '✕') : h('span'));
  };
  const localWarn = [];
  if (filled < total) localWarn.push({ level: 'warn', text: `${total - filled} empty slot${total - filled > 1 ? 's' : ''}` });
  const serverWarn = b.dirty ? [] : g.warnings.filter((w) => !/empty slot/.test(w.text));
  return h('div', null,
    h('div', { class: 'head' },
      h('button', { class: 'btn ghost', onclick: () => { st.ui.build = null; st.ui.picked = null; go('games', null, st.q); } }, '← All games'),
      h('h1', null, `Game ${pad2(g.no)}`), h('span', { class: ['pill', GSTATUS[g.status]?.[1]] }, GSTATUS[g.status]?.[0] ?? g.status), saveState,
      h('div', { class: 'grow' }),
      canEdit ? h('div', { class: 'toolbar' },
        h('button', { class: 'btn sm', disabled: !b.undo.length, title: 'Undo (Ctrl+Z)', onclick: undo }, '↶ Undo'),
        h('button', { class: 'btn sm', disabled: !b.redo.length, title: 'Redo (Ctrl+Shift+Z)', onclick: redo }, '↷ Redo'),
        previous.length ? h('select', { 'aria-label': 'Copy teams from another game', onchange: (e) => { const src = sess.games.find((x) => String(x.no) === e.target.value); e.target.value = ''; if (src) builderEdit((t) => { const c = cloneTeams(src.edit ?? src.teams); t[0] = c[0]; t[1] = c[1]; }); } }, h('option', { value: '' }, '⧉ Copy teams from…'), previous.map((x) => h('option', { value: String(x.no) }, `Game ${pad2(x.no)}`))) : null,
        h('button', { class: 'btn sm', title: 'Swap the two teams', onclick: () => builderEdit((t) => { const x = t[0]; t[0] = t[1]; t[1] = x; }) }, '⇄ Swap sides'),
        h('button', { class: 'btn sm', onclick: () => builderEdit((t) => { t[0] = {}; t[1] = {}; }) }, 'Clear lobby'),
        g.status === 'published' && g.unpublished ? h('button', { class: 'btn sm', onclick: async () => { if (await confirmBox('Discard your changes?', 'The roster goes back to what was published.', { yes: 'Discard', danger: true })) { b.dirty = false; b.undo = []; b.redo = []; act('game.discard', { sid: sess.id, no: g.no }, { ok: 'Changes discarded.' }); } } }, '↺ Discard changes') : null,
        g.status === 'draft' ? h('button', { class: 'btn pri', disabled: !live || b.dirty || b.saving || b.conflict, title: live ? '' : 'Start the session first', onclick: () => publishGameFlow(s, sess, s.sessionMap[sess.id].games.find((x) => x.no === g.no)) }, 'Publish game') : null,
        g.status === 'published' ? h('button', { class: 'btn pri', disabled: !g.unpublished || b.dirty || b.saving || b.conflict, onclick: () => publishGameFlow(s, sess, s.sessionMap[sess.id].games.find((x) => x.no === g.no)) }, 'Update roster') : null) : null),
    b.conflict ? h('div', { class: 'banner lock', style: 'border-radius:8px;margin-bottom:10px' }, 'Another manager changed this game while you were editing.',
      h('button', { class: 'btn sm', onclick: () => { b.dirty = false; b.conflict = false; b.undo = []; b.redo = []; syncBuilder(); render(); } }, 'Use their version'),
      h('button', { class: 'btn sm', onclick: () => { const g2 = st.snap.sessionMap[sess.id].games.find((x) => x.no === g.no); b.base = g2.rev; b.conflict = false; saveBuilder(); } }, 'Keep mine (replace theirs)')) : null,
    g.status === 'published' ? h('p', { class: 'muted small', style: 'margin:-4px 0 10px' }, 'This game is running. Changes here are private until you press Update roster (that\'s how you make a substitution).') : null,
    h('div', { class: 'lobby' }, [0, 1].map((side) => h('div', { class: ['teamcol', `s${side}`] },
      h('div', { class: 'th' }, s.game.sides[side], h('span', { class: 'small muted', style: 'font-family:var(--fb);text-transform:none;letter-spacing:0' }, `${Object.values(teams[side]).filter(Boolean).length}/${s.game.slots.length}`), h('div', { style: 'flex:1' }),
        canEdit ? h('button', { class: 'btn ghost sm', onclick: () => builderEdit((t) => { t[side] = {}; }) }, 'Clear') : null),
      s.game.slots.map((sl) => slotEl(side, sl))))),
    h('div', { class: 'warns', style: 'margin-top:10px' }, [...localWarn, ...serverWarn].map((w) => h('div', { class: w.level }, w.text))),
    h('p', { class: 'muted tiny', style: 'margin-top:10px' }, 'Keyboard: Tab to a player, Enter to pick, Tab to a slot, Enter to place (swaps if taken). Delete empties a slot. Ctrl+Z undoes. Nothing is placed for you.'));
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
      ['planned', 'live'].includes(sess.status) ? h('button', { class: 'btn sm pri', onclick: () => newGame(sess, null) }, '+ Create next game') : null),
    h('div', { class: 'tablewrap', 'data-scroll': 'rotation' }, h('table', { class: 'matrix' },
      h('thead', null, h('tr', null, h('th', { class: 'n' }, 'Player'), h('th', null, 'Here'), h('th', null, 'Played'), cols.map(({ x, g }) => h('th', { title: `Session #${x.no} Game ${pad2(g.no)}` }, `${s.sessions.length > 1 ? `S${x.no}·` : ''}G${pad2(g.no)}`)))),
      h('tbody', null, rows.map((a) => h('tr', { class: sess.checkedIn[a.uid] && a.trials.done === 0 ? 'zero' : sess.checkedIn[a.uid] && a.trials.done < avg - 1 ? 'low' : null },
        h('td', { class: 'n' }, h('a', { href: href('evaluations', a.uid) }, a.name), h('span', { class: 'dim small' }, ` · ${rolesText(a)}`)),
        h('td', null, sess.checkedIn[a.uid] ? h('span', { class: 'good', title: 'Checked in' }, '✓') : P.waiting.has(a.uid) ? h('span', { class: 'warnc', title: 'In the waiting room, not checked in' }, '⌛') : h('span', { class: 'dim' }, '—')),
        h('td', { class: 'num' }, String(a.trials.done), a.trials.planned ? h('span', { class: 'dim' }, `+${a.trials.planned}`) : null),
        cols.map(({ g }) => h('td', null, cellOf(a, g)))))))));
}

// ════════════════════════ PLAYER EVALUATIONS ════════════════════════
function viewEvaluations(s) {
  const sess = liveSession() ?? currentSession();
  const scope = st.ui.drafts['ev-scope'] ?? (liveSession() ? 'here' : 'tried');
  const q = draft('q-eval').toLowerCase();
  let list = s.apps.filter((a) => a.status !== 'withdrawn');
  if (scope === 'here' && sess) list = list.filter((a) => sess.checkedIn[a.uid] || sess.invites[a.uid]?.status === 'confirmed');
  if (scope === 'tried') list = list.filter((a) => a.trials.done + a.trials.planned > 0 || a.checkedIn.length);
  if (scope === 'noeval') list = list.filter((a) => (a.trials.done > 0 || a.checkedIn.length) && !a.notes);
  if (scope === 'short') list = list.filter((a) => a.flags.shortlist);
  if (q) list = list.filter((a) => `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q));
  list.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  const uid = st.arg && s.appMap[st.arg] ? st.arg : null;
  return h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' },
    h('div', { class: 'liveview', style: 'grid-template-columns:300px minmax(0,1fr)' },
      h('div', { class: 'colL' },
        h('div', { class: 'toolbar', style: 'padding:10px' }, field('q-eval', { type: 'search', placeholder: 'Search players', style: 'flex:1', oninput2: () => render() })),
        h('div', { class: 'ptabs' }, [['here', sess ? `Session #${sess.no}` : 'Session'], ['tried', 'Tried out'], ['noeval', 'No notes yet'], ['short', '📌'], ['all', 'All']].map(([k, l]) => h('button', { class: scope === k ? 'on' : null, onclick: () => { st.ui.drafts['ev-scope'] = k; render(); } }, l))),
        h('div', { class: 'pscroll', 'data-scroll': 'eval-list' }, list.length ? h('div', { class: 'pool' }, list.map((a) => h('a', { class: ['chip', uid === a.uid ? 'picked' : null], href: href('evaluations', a.uid), style: 'color:inherit;text-decoration:none;cursor:pointer' },
          avatar(a.name), h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? ' 📌' : ''), h('div', { class: 'meta' }, `${rolesText(a)} · ${a.trials.done} games`)),
          a.notes ? h('span', { class: 'pill quiet' }, `${a.notes}${a.evals ? '📋' : ''}`) : null))) : h('div', { class: 'empty small' }, 'Nobody here.'))),
      h('div', { class: 'colR', 'data-scroll': `eval-${uid ?? 'feed'}` }, uid ? evalProfile(s, uid) : evalFeed(s))));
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
      h('button', { class: ['btn sm', a.flags.shortlist ? 'go' : null], onclick: () => act('app.set', { uid, set: { shortlist: !a.flags.shortlist }, expect: { shortlist: a.flags.shortlist } }, { ok: 'Saved.' }) }, a.flags.shortlist ? '📌 On shortlist' : '📌 Shortlist'),
      h('a', { class: 'btn sm', href: href('applications', uid) }, 'Full application')),
    h('div', { class: 'chips', style: 'margin-bottom:12px' }, trackPill(a.track), stagePill(a), h('span', { class: 'pill' }, rolesText(a)), h('span', { class: 'pill' }, `Current ${a.current?.text ?? '—'}`), h('span', { class: 'pill' }, `Peak ${a.peak?.text ?? '—'}`), h('span', { class: 'pill' }, `${a.trials.done} games played`), a.returning ? h('span', { class: 'pill cool' }, `Returning · ${a.returning.team}`) : null),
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
        h('p', { class: 'muted tiny', style: 'margin-top:10px' }, 'Observations inform the managers. Nothing here accepts, rejects or ranks anyone.'))));
}
function evalFeed(s) {
  const all = [];
  for (const [uid, notes] of Object.entries(s.notes)) for (const n of notes) all.push({ uid, n });
  all.sort((a, b) => (b.n.at ?? 0) - (a.n.at ?? 0));
  return h('div', null, h('div', { class: 'head' }, h('h1', null, 'Player evaluations'), h('span', { class: 'muted small' }, 'Pick a player on the left, or read the latest observations.')),
    all.length ? h('div', null, all.slice(0, 60).map(({ uid, n }) => h('div', { class: ['note', n.kind === 'eval' ? 'eval' : null] }, h('div', { class: 'meta' }, h('a', { href: href('evaluations', uid) }, h('b', null, nameOf(uid))), h('span', null, `by ${nameOf(n.by)}`), h('span', null, ago(n.at)), n.where ? h('span', null, `· ${n.where}`) : null, (n.tags ?? []).map((t) => h('span', { class: 'tag' }, t))), h('div', { style: 'white-space:pre-wrap' }, noteText(n)))))
      : evalsEmpty(s));
}

// ════════════════════════ TEAM FORMATION ════════════════════════
function viewTeams(s) {
  const locked = s.round.rostersLocked || s.round.finalised;
  const q = draft('q-pool').toLowerCase();
  const trF = st.ui.drafts['pool-tr'] ?? ''; const recF = st.ui.drafts['pool-rec'] ?? ''; const roleF = st.ui.drafts['pool-role'] ?? ''; const shortF = st.ui.drafts['pool-short'] ?? false;
  const pool = s.apps.filter((a) => a.status !== 'withdrawn' && !a.team)
    .filter((a) => !trF || a.track === trF).filter((a) => !recF || a.flags.rec === recF).filter((a) => !roleF || a.primary === roleF || a.secondary === roleF).filter((a) => !shortF || a.flags.shortlist)
    .filter((a) => !q || `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q))
    .sort((a, b) => Math.max(rankScore(b.current), rankScore(b.peak)) - Math.max(rankScore(a.current), rankScore(a.peak)));
  const picked = st.ui.picked?.team !== undefined ? st.ui.picked : null;
  const lanes = s.round.tracks.length ? s.round.tracks : ['competitive', 'community'];
  return h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' },
    h('div', { class: 'tf' },
      h('div', { class: 'colL' },
        h('div', { style: 'padding:10px 10px 6px' }, h('h2', null, `Not on a team (${s.apps.filter((a) => a.status !== 'withdrawn' && !a.team).length})`)),
        h('div', { class: 'toolbar', style: 'padding:0 10px 8px' },
          field('q-pool', { type: 'search', placeholder: 'Search', style: 'flex:1;min-width:80px', oninput2: () => render() }),
          h('select', { 'aria-label': 'Applied for', onchange: (e) => { st.ui.drafts['pool-tr'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any type'), ['competitive', 'community', 'both'].map((t) => h('option', { value: t, selected: trF === t }, trackShort(t)))),
          h('select', { 'aria-label': 'Role', onchange: (e) => { st.ui.drafts['pool-role'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any role'), s.game.roles.map((r) => h('option', { value: r.id, selected: roleF === r.id }, r.label))),
          h('select', { 'aria-label': 'Recommendation', onchange: (e) => { st.ui.drafts['pool-rec'] = e.target.value; render(); } }, h('option', { value: '' }, 'Any recommendation'), s.recs.map((r) => h('option', { value: r.id, selected: recF === r.id }, r.label))),
          h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: shortF, onchange: (e) => { st.ui.drafts['pool-short'] = e.target.checked; render(); } }), '📌')),
        h('div', { class: ['pscroll', 'drop'], 'data-scroll': 'tf-pool',
          onDragOver: (e) => { if (!locked) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, onDragLeave: (e) => e.currentTarget.classList.remove('over'),
          onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const d = readDrag(e); if (d?.uid && d.team) placeTeam(d.uid, null, d.team); } },
        picked?.team ? h('button', { class: 'btn sm', style: 'width:100%;margin-bottom:8px', onclick: () => placeTeam(picked.uid, null, picked.team) }, `Take ${nameOf(picked.uid)} off ${s.teamMap[picked.team]?.name}`) : null,
        pool.length ? h('div', { class: 'pool' }, pool.map((a) => teamChip(s, a, null, locked))) : h('div', { class: 'empty small' }, 'Everyone matching is on a team.'))),
      h('div', { class: 'colR', 'data-scroll': 'tf-right' },
        h('div', { class: 'head' }, h('h1', null, 'Team formation'), h('span', { class: 'muted small' }, 'Drafts are private until the teams are announced.'), h('div', { class: 'grow' }),
          !locked ? h('div', { class: 'toolbar' }, field('new-team', { placeholder: 'New team name', style: 'width:180px', maxlength: 40, onkeydown: (e) => { if (e.key === 'Enter') createTeam(lanes[0]); } }),
            lanes.map((t) => h('button', { class: 'btn sm', onclick: () => createTeam(t) }, `+ ${trackShort(t)} team`))) : null,
          s.teams.length >= 2 ? h('button', { class: 'btn sm', onclick: () => compareTeams() }, '⇆ Compare teams') : null),
        s.returningTeams.length ? h('div', { class: 'card', style: 'margin-bottom:14px;padding:10px 12px' }, h('div', { class: 'toolbar' }, h('h3', null, 'Last semester\'s check-in'), s.returningTeams.map((t) => h('span', { class: 'pill' }, `${t.name}: ${t.stay} staying · ${t.leave} leaving${t.open ? ` · ${t.open} unsure` : ''}`)), h('a', { class: 'small', href: href('applications', null, { f: 'st:returning' }) }, 'Returning applicants →'))) : null,
        lanes.map((track) => {
          const teams = s.teams.filter((t) => t.track === track).sort((a, b) => a.name.localeCompare(b.name));
          return h('div', { class: 'tracklane' }, h('h2', null, track === 'competitive' ? '🏆' : '🤝', `${trackShort(track)} teams`, h('span', { class: 'badge q' }, String(teams.length))),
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
async function placeTeam(uid, to, from) {
  st.ui.picked = null;
  await act('team.place', { uid, to, from: from ?? null }, { ok: to ? `${nameOf(uid)} → ${st.snap.teamMap[to]?.name}` : `${nameOf(uid)} taken off the team.` });
}
function teamChip(s, a, t, locked, m = null) {
  const picked = st.ui.picked?.uid === a.uid;
  return h('div', {
    class: ['chip', picked ? 'picked' : null], draggable: locked ? null : 'true', tabindex: 0, role: 'button', 'aria-pressed': String(picked), 'data-k': `tchip-${a.uid}`,
    'aria-label': `${a.name}, ${rolesText(a)}, ${a.current?.text ?? 'no rank'}${t ? `, on ${t.name}` : ''}. Enter picks`,
    onDragStart: (e) => { e.dataTransfer.setData('text/plain', JSON.stringify({ uid: a.uid, team: t?.id ?? null })); e.currentTarget.classList.add('dragging'); },
    onDragEnd: (e) => e.currentTarget.classList.remove('dragging'),
    onKeydown: (e) => { if (e.key === 'Enter' && !locked) { st.ui.picked = picked ? null : { uid: a.uid, team: t?.id ?? null }; render(); } },
    onClick: (e) => { if (e.target.closest('button,select,a')) return; if (!locked) { st.ui.picked = picked ? null : { uid: a.uid, team: t?.id ?? null }; render(); } },
  }, avatar(a.name), h('div', { class: 'grow' }, h('div', { class: 'nm' }, a.name, a.flags.shortlist ? ' 📌' : ''), h('div', { class: 'meta', title: `${trackShort(a.track)} · ${rolesText(a)} · ${a.current?.text ?? 'no rank'}${a.flags.rec ? ` · ${recLabel(a.flags.rec)}` : ''}` }, t ? `${a.current?.text ?? 'no rank'} · ${trackShort(a.track)}${a.returning ? ' · returning' : ''}` : `${trackShort(a.track)} · ${rolesText(a)} · ${a.current?.text ?? 'no rank'}${a.trials.done ? ` · ${a.trials.done} games` : ''}${a.returning ? ` · returning (${a.returning.team})` : ''}${a.flags.rec ? ` · ${recLabel(a.flags.rec)}` : ''}`)),
  h('button', { class: 'btn ghost sm icon', title: 'Profile and observations', 'aria-label': `Profile of ${a.name}`, onclick: () => go('evaluations', a.uid) }, 'ⓘ'));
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
  const dist = bands.length ? bands.map((b, k) => startApps.filter((x) => { const sc = Math.max(rankScore(x.a.current), rankScore(x.a.peak)); return sc >= b.min && (k === bands.length - 1 || sc < bands[k + 1].min); }).length) : [];
  const below = bands.length ? startApps.filter((x) => Math.max(rankScore(x.a.current), rankScore(x.a.peak)) < bands[0].min).length : 0;
  const maxD = Math.max(1, below, ...dist);
  const saveName = () => { const v = draft(kn).trim(); if (v && v !== t.name) act('team.edit', { tid: t.id, name: v, rev: t.rev }, { ok: 'Renamed.' }); };
  return h('div', { class: ['tcard', t.track] },
    h('div', { class: 'tch' },
      field(kn, { 'aria-label': 'Team name', maxlength: 40, disabled: locked, onblur: saveName, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { st.ui.drafts[kn] = t.name; e.target.blur(); } } }),
      h('span', { class: 'pill quiet nowrap' }, `${starters.length}/${s.game.teamSize}${t.members.length > starters.length ? ` +${t.members.length - starters.length}` : ''}`),
      !locked ? h('button', { class: 'btn ghost sm icon', 'aria-label': `More for ${t.name}`, 'data-pop': 1, onclick: (e) => openPop(e.currentTarget, () => teamMenu(s, t)) }, '⋯') : null),
    h('div', { class: ['members', 'drop'],
      onDragOver: (e) => { if (!locked) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, onDragLeave: (e) => e.currentTarget.classList.remove('over'),
      onDrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const d = readDrag(e); if (d?.uid && d.team !== t.id) placeTeam(d.uid, t.id, d.team ?? null); } },
    picked && picked.team !== t.id ? h('button', { class: 'btn sm go', onclick: () => placeTeam(picked.uid, t.id, picked.team ?? null) }, `Place ${nameOf(picked.uid)} here`) : null,
    apps.length ? apps.map(({ m, a }) => h('div', { class: 'member' }, teamChip(s, a, t, locked, m),
      h('div', { class: 'ctl' },
        h('select', { 'aria-label': `Role for ${a.name}`, disabled: locked, onchange: (e) => act('team.member', { tid: t.id, uid: m.uid, fields: { role: e.target.value || null } }, { quiet: true }) }, h('option', { value: '' }, '— role'), s.game.roles.map((r) => h('option', { value: r.id, selected: m.role === r.id }, r.label))),
        h('button', { class: ['tg', m.captain ? 'on' : null], title: 'Captain', 'aria-pressed': String(m.captain), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: m.uid, fields: { captain: !m.captain } }, { quiet: true }) }, 'C'),
        h('button', { class: ['tg', m.sub ? 'on' : null], title: 'Substitute', 'aria-pressed': String(m.sub), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: m.uid, fields: { sub: !m.sub } }, { quiet: true }) }, 'Sub'),
        t.track === 'community' && a.track === 'competitive' ? h('button', { class: ['tg', m.agreed ? 'on' : null], title: 'They agreed to a Community Team', 'aria-pressed': String(m.agreed), disabled: locked, onclick: () => act('team.member', { tid: t.id, uid: m.uid, fields: { agreed: !m.agreed } }, { quiet: true }) }, 'Agreed') : null,
        !locked ? h('button', { class: 'btn ghost sm icon', 'aria-label': `Take ${a.name} off ${t.name}`, onclick: () => placeTeam(m.uid, null, t.id) }, '✕') : null)))
      : h('div', { class: 'muted small', style: 'padding:14px;text-align:center' }, locked ? 'No players.' : 'Drag players here')),
    h('div', { class: 'tf2' },
      h('div', { class: 'cov', 'aria-label': 'Role coverage' }, roleIds.map((r) => h('span', { class: covered.has(r) ? 'y' : 'n' }, roleLabel(r)))),
      told.length ? h('table', { class: 'avm', 'aria-label': 'Free days of the starting players' },
        h('thead', null, h('tr', null, h('th'), DAYS.map(([, l]) => h('th', null, l.slice(0, 2))))),
        h('tbody', null, told.map((x) => h('tr', null, h('td', { class: 'n' }, x.a.name), DAYS.map(([d]) => h('td', null, h('i', { class: x.a.days.includes(d) ? 'on' : null }))))),
          h('tr', { class: 'all' }, h('td', { class: 'n' }, h('b', null, 'Everyone')), DAYS.map(([d]) => h('td', null, h('i', { class: shared.some((y) => y[0] === d) ? 'on' : null }))))))
        : null,
      h('div', { class: 'small' }, shared.length ? `Shared free days: ${shared.map((x) => x[1]).join(', ')}` : told.length >= 2 ? h('span', { class: 'warnc' }, 'No day that every starter is free') : h('span', { class: 'dim' }, 'Free days: not enough answers'),
        Object.keys(coms).length ? h('span', { class: comClash ? 'warnc' : 'dim' }, ` · Commitment: ${Object.entries(coms).map(([k, n]) => `${n}× ${commitText(k).replace(/ a week/, '/wk')}`).join(', ')}`) : null),
      bands.length && startApps.length ? h('div', null, h('div', { class: 'rankdist', title: 'Rank spread of the starters (current or peak)' }, [below, ...dist].map((n, k) => h('i', { style: `height:${Math.round((n / maxD) * 100)}%`, title: `${k === 0 ? 'Below' : bands[k - 1].label}: ${n}` }))), h('div', { class: 'dim tiny' }, `Ranks: ${startApps.map((x) => x.a.current?.text ?? '?').join(', ')}`)) : null,
      t.issues.length ? h('div', { class: 'issues small' }, t.issues.map((x) => h('div', { class: x.level }, `${x.level === 'block' ? '⛔' : '⚠'} ${x.text}`))) : h('div', { class: 'good small' }, '✓ No problems found'),
      Object.values(t.linked).some(Boolean) ? h('div', { class: 'dim tiny' }, `Uses existing: ${Object.entries(t.linked).filter(([, v]) => v).map(([k]) => k).join(', ')}`) : null));
}
function teamMenu(s, t) {
  return h('div', { style: 'width:230px' },
    h('h4', null, 'Team type'),
    ['competitive', 'community'].map((tr) => h('div', { class: 'opt', onclick: () => { st.ui.pop = null; act('team.edit', { tid: t.id, track: tr, rev: t.rev }, { ok: 'Saved.' }); } }, t.track === tr ? '● ' : '○ ', `${trackShort(tr)} team`)),
    isAdmin() ? [h('h4', null, 'Discord'), h('div', { class: 'opt', onclick: () => { st.ui.pop = null; linkModal(t); } }, '🔗 Use existing channels / role…')] : null,
    h('h4', null, 'Danger'),
    h('div', { class: 'opt badc', onclick: async () => { st.ui.pop = null; if (await confirmBox(`Delete ${t.name}?`, `The draft team is removed and its ${t.members.length} players go back to "Not on a team". Existing channels you linked are never deleted.`, { yes: 'Delete team', danger: true })) act('team.delete', { tid: t.id }, { ok: 'Team deleted.' }); } }, '🗑 Delete draft team'));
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
      const ts = [...s.teams].sort((a, b) => (a.track === b.track ? a.name.localeCompare(b.name) : a.track === 'competitive' ? -1 : 1));
      const info = (t) => {
        const st0 = t.members.filter((m) => !m.sub).map((m) => s.appMap[m.uid]).filter(Boolean);
        const scores = st0.map((a) => Math.max(rankScore(a.current), rankScore(a.peak))).filter((x) => x >= 0).sort((a, b) => a - b);
        const told = st0.filter((a) => a.days.length);
        const shared = DAYS.filter(([d]) => told.length && told.every((a) => a.days.includes(d))).map((x) => x[1]);
        const lo = st0.find((a) => Math.max(rankScore(a.current), rankScore(a.peak)) === scores[0]); const hi = st0.find((a) => Math.max(rankScore(a.current), rankScore(a.peak)) === scores[scores.length - 1]);
        return { st0, shared, range: scores.length ? `${(lo?.current ?? lo?.peak)?.text ?? '?'} – ${(hi?.current ?? hi?.peak)?.text ?? '?'}` : '—' };
      };
      const rows = [['Type', (t) => trackShort(t.track)], ['Starters', (t) => `${info(t).st0.length}/${s.game.teamSize}`], ['Subs', (t) => String(t.members.filter((m) => m.sub).length)], ['Players', (t) => info(t).st0.map((a) => a.name).join(', ')],
        ['Roles', (t) => t.members.filter((m) => !m.sub).map((m) => roleLabel(m.role ?? s.appMap[m.uid]?.primary)).join(', ')], ['Rank range', (t) => info(t).range], ['Shared free days', (t) => info(t).shared.join(', ') || '—'],
        ['Captain', (t) => t.members.filter((m) => m.captain).map((m) => nameOf(m.uid)).join(', ') || '—'], ['Problems', (t) => (t.issues.length ? t.issues.map((x) => x.text).join(' · ') : '✓')]];
      return {
        title: 'Compare teams',
        body: h('div', { style: 'overflow:auto' }, h('table', { class: 't' }, h('thead', null, h('tr', null, h('th', { class: 'nosort' }), ts.map((t) => h('th', { class: 'nosort' }, t.name)))),
          h('tbody', null, rows.map(([l, fn]) => h('tr', { style: 'cursor:default' }, h('td', { class: 'muted' }, l), ts.map((t) => h('td', { style: 'white-space:normal;vertical-align:top;min-width:160px' }, fn(t)))))))),
        foot: [h('button', { class: 'btn', onclick: closeModal }, 'Close')],
      };
    },
  });
}

// ════════════════════════ ANNOUNCEMENT (Recruitment Admins) ════════════════════════
function viewAnnouncement(s) {
  if (!isAdmin()) return h('div', { class: 'card empty' }, 'The publication workspace is for Recruitment Admins and the board.');
  const A = st.ann;
  if (!A) { loadAnnouncement(); return h('div', { class: 'empty' }, 'Loading…'); }
  if (A.error) return h('div', { class: 'card empty' }, A.error);
  const p = s.publication;
  const published = Boolean(s.round.publishedAt);
  const blocks = A.issues.filter((x) => x.level === 'block');
  const ki = 'ann-intro'; const ko = 'ann-outro'; const kc = 'ann-confirm';
  if (!(ki in st.ui.drafts)) st.ui.drafts[ki] = A.intro;
  if (!(ko in st.ui.drafts)) st.ui.drafts[ko] = A.outro;
  const textChanged = draft(ki) !== A.intro || draft(ko) !== A.outro;
  const CH = { linked: ['existing', 'cool'], prepared: ['ready', 'good'], new: ['created on publish', ''] };
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Announcement'), published ? h('span', { class: 'pill good' }, `Published ${when(s.round.publishedAt)}`) : p?.running ? h('span', { class: 'pill warn' }, 'Publishing…') : p && s.publication.interrupted ? h('span', { class: 'pill bad' }, 'Interrupted') : h('span', { class: 'pill' }, 'Not published'), h('div', { class: 'grow' }),
      !published ? h('button', { class: 'btn', onclick: async () => { const r = await act('pub.preflight', {}, { quiet: true }); if (r && !r.failed) { st.ui.preflight = r; render(); toast(r.ok ? 'Pre-flight check passed.' : 'Pre-flight found problems.', r.ok ? 'good' : 'warn'); } } }, '✈ Run pre-flight check') : null),
    p && (p.running || p.interrupted || p.errors.length || p.log.length) ? h('div', { class: 'card', style: 'margin-bottom:12px' }, h('div', { class: 'ch' }, h('h2', null, 'Progress'), h('span', { class: 'pill' }, p.stage ?? p.status), h('div', { class: 'grow' }),
      p.interrupted && !p.running ? h('button', { class: 'btn pri sm', onclick: () => act('pub.resume', {}, { ok: 'Publishing resumed.' }) }, 'Resume publishing') : null,
      p.interrupted && !p.running && !published ? h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox('Stop publishing?', 'Nothing more is posted. Channels and roles already prepared stay hidden until you publish again.', { yes: 'Stop', danger: true })) act('pub.stop', {}, { ok: 'Stopped.' }); } }, 'Stop') : null),
    p.errors.length ? h('div', { class: 'warns' }, p.errors.map((e) => h('div', { class: 'block' }, e))) : null,
    p.warnings.length ? h('div', { class: 'warns' }, p.warnings.map((e) => h('div', { class: 'warn' }, e))) : null,
    h('div', { class: 'timeline', style: 'margin-top:8px;max-height:180px;overflow:auto' }, p.log.map((l) => h('div', { class: 'ev' }, typeof l === 'string' ? l : [h('span', { class: 'dim' }, `${clock(l.at)} `), l.text])))) : null,
    s.unresolved.length ? h('div', { class: 'card', style: 'margin-bottom:12px;border-color:rgba(255,200,87,.4)' }, h('div', { class: 'ch' }, h('h2', null, `Team roles still to sort out (${s.unresolved.length})`), h('div', { class: 'grow' }), h('button', { class: 'btn sm', onclick: () => act('pub.resume', {}, { ok: 'Retried.' }) }, 'Retry all')),
      h('div', { class: 'list' }, s.unresolved.map((x) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, h('b', null, nameOf(x.uid)), ` · ${s.teamMap[x.tid]?.name ?? ''} · ${x.why}`, x.detail ? h('span', { class: 'dim' }, ` (${x.detail})`) : null),
        h('button', { class: 'btn sm', onclick: () => act('pub.resume', { only: x.tid }, { ok: 'Retried.' }) }, 'Retry'), h('button', { class: 'btn sm ghost', onclick: () => act('pub.dismiss', { tid: x.tid, uid: x.uid }, { ok: 'Dismissed.' }) }, 'Dismiss'))))) : null,
    h('div', { class: 'grid g2' },
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Before announcing'), h('div', { class: 'list' }, A.checklist.map((x) => h('div', { class: 'it small' }, h('span', { class: x.ok ? 'good' : 'warnc' }, x.ok ? '✓' : '•'), h('div', { class: 'grow' }, x.text, x.hint && !x.ok ? h('div', { class: 'dim tiny' }, x.hint) : null)))),
          A.issues.length ? h('div', { class: 'issues small', style: 'margin-top:8px' }, A.issues.map((x) => h('div', { class: x.level }, `${x.level === 'block' ? '⛔' : '⚠'} ${x.text}`))) : null,
          st.ui.preflight ? h('div', { style: 'margin-top:8px' }, h('h3', null, 'Pre-flight'), st.ui.preflight.errors.length || st.ui.preflight.warnings.length ? h('div', { class: 'warns' }, st.ui.preflight.errors.map((e) => h('div', { class: 'block' }, e)), st.ui.preflight.warnings.map((e) => h('div', { class: 'warn' }, e))) : h('div', { class: 'good small' }, '✓ Permissions, channels and roles look fine.')) : null),
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Discord channels and roles'),
          h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `Announcement channel: ${A.setup.announceChannel ? '✓ set' : '⛔ not set (Setup)'} · Team voice category: ${A.setup.teamVoiceCategory ? '✓ set' : '— not set (voice goes in each team\'s category)'}`),
          A.setup.channels.length ? h('div', { style: 'overflow:auto' }, h('table', { class: 't' }, h('thead', null, h('tr', null, ['Team', 'Category', 'Chat', 'Voice', 'Role'].map((x) => h('th', { class: 'nosort' }, x)))),
            h('tbody', null, A.setup.channels.map((x) => h('tr', { style: 'cursor:default' }, h('td', null, h('div', { class: 'nm' }, x.name), h('div', { class: 'sub' }, `#${x.channelName}`)), ['category', 'text', 'voice', 'role'].map((k) => h('td', null, h('span', { class: ['pill', CH[x[k]]?.[1]] }, CH[x[k]]?.[0] ?? x[k])))))))) : h('div', { class: 'muted small' }, 'No teams yet.'),
          h('p', { class: 'dim tiny' }, 'Each team gets its own private category with a chat, a voice channel and a role. Nothing is deleted or moved for teams announced earlier.')),
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'What applicants get'),
          [['placed', 'Placed on a team'], ['pending', 'Decision pending'], ['notplaced', 'Not placed']].map(([k, l]) => h('div', { style: 'margin-bottom:10px' }, h('h3', null, `${l} (${A.results[k].count})`), h('div', { class: 'note small', style: 'white-space:pre-wrap' }, A.results[k].text))))),
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Public announcement'),
          !published ? h('div', { style: 'display:grid;gap:8px;margin-bottom:10px' }, h('label', { class: 'f' }, h('span', null, 'Intro'), field(ki, { multiline: true, maxlength: 1200, rows: 3, disabled: s.round.rostersLocked })), h('label', { class: 'f' }, h('span', null, 'Closing text'), field(ko, { multiline: true, maxlength: 1000, rows: 2, disabled: s.round.rostersLocked })),
            h('div', { class: 'toolbar' }, h('button', { class: 'btn sm', disabled: !textChanged, onclick: async () => { const r = await act('team.text', { intro: draft(ki), outro: draft(ko) }, { ok: 'Text saved.' }); if (r && !r.failed) { clearDraft(ki, ko); st.annRev = null; } } }, 'Save text'), textChanged ? h('button', { class: 'btn sm ghost', onclick: () => { clearDraft(ki, ko); render(); } }, 'Undo changes') : null)) : null,
          h('div', { class: 'note', style: 'background:#141118' }, h('div', { style: 'font-weight:700;margin-bottom:6px' }, A.title), h('div', { class: 'small', style: 'white-space:pre-wrap;margin-bottom:8px' }, draft(ki) || A.intro),
            A.teams.map((t) => h('div', { style: 'margin-bottom:8px' }, h('div', { style: 'font-weight:700' }, `${t.track === 'competitive' ? '🏆' : '🤝'} ${t.name}`), t.starters.map((m) => h('div', { class: 'small' }, `${m.role ? `${m.role} · ` : ''}${nameOf(m.uid)}${m.captain ? ' (C)' : ''}`)), t.subs.length ? h('div', { class: 'small dim' }, `Subs: ${t.subs.map((m) => nameOf(m.uid)).join(', ')}`) : null)),
            h('div', { class: 'small', style: 'white-space:pre-wrap' }, draft(ko) || A.outro))),
        !published ? h('div', { class: 'card', style: 'border-color:rgba(224,90,208,.45)' }, h('h2', { style: 'margin-bottom:6px' }, 'Publish the teams'),
          h('p', { class: 'small muted' }, 'This posts the announcement, creates or reveals each team\'s category, chat, voice and role, gives players their roles and sends every applicant their result. It can\'t be undone.'),
          blocks.length && !p?.interrupted ? h('p', { class: 'badc small' }, `Fix the ${blocks.length} ⛔ problem${blocks.length > 1 ? 's' : ''} first.`) : null,
          h('label', { class: 'f' }, h('span', null, `Type the round name "${s.round.name}" to confirm`), field(kc, { autocomplete: 'off' })),
          h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('button', { class: 'btn pri', disabled: (blocks.length && !p?.interrupted) || p?.running || draft(kc).trim().toLowerCase() !== s.round.name.trim().toLowerCase() || s.discord === false,
            onclick: async () => { const r = await act('pub.publish', { confirmName: draft(kc) }, { ok: (x) => (x.result?.ok ? 'Teams published! 🎉' : `Publishing stopped: ${(x.result?.errors ?? []).join(' · ') || 'see Progress'}`) }); if (r && !r.failed) clearDraft(kc); } }, '📣 Publish teams'),
          s.discord === false ? h('span', { class: 'badc small' }, 'The bot isn\'t connected to Discord.') : null)) : null)));
}

// ════════════════════════ SETTINGS ════════════════════════
function viewSettings(s) {
  const r = s.round;
  const k = (x) => `set-${x}`;
  const init = { name: r.name, opensAt: msToOslo(r.opensAt), deadline: msToOslo(r.deadline), tryoutAt: msToOslo(r.tryoutAt), announceAt: msToOslo(r.announceAt), requirements: r.requirements ?? '', contact: r.contact ?? '', faq: r.faq ?? '' };
  for (const [x, v] of Object.entries(init)) if (!(k(x) in st.ui.drafts)) st.ui.drafts[k(x)] = v;
  if (!(k('tracks') in st.ui.drafts)) st.ui.drafts[k('tracks')] = [...r.tracks];
  const tracks = st.ui.drafts[k('tracks')];
  const dirty = Object.entries(init).some(([x, v]) => draft(k(x)) !== v) || JSON.stringify([...tracks].sort()) !== JSON.stringify([...r.tracks].sort());
  const ck = 'crit-list';
  if (!(ck in st.ui.drafts)) st.ui.drafts[ck] = s.criteria.map((c) => c.label).join('\n');
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Settings'), h('span', { class: 'muted small' }, `${s.game.name} · ${shortRound(r.name, s.game.name, s.game.short)}`)),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Round'), h('div', { class: 'grow' }), r.editable ? null : h('span', { class: 'pill quiet' }, 'Locked')),
        h('div', { style: 'display:grid;gap:10px' },
          h('label', { class: 'f' }, h('span', null, 'Name'), field(k('name'), { maxlength: 60, disabled: !r.editable })),
          h('div', { class: 'grid g2' },
            h('label', { class: 'f' }, h('span', null, 'Applications open'), field(k('opensAt'), { type: 'datetime-local', disabled: !r.editable })),
            h('label', { class: 'f' }, h('span', null, 'Application deadline'), field(k('deadline'), { type: 'datetime-local', disabled: !r.editable })),
            h('label', { class: 'f' }, h('span', null, 'Tryout day and start time'), field(k('tryoutAt'), { type: 'datetime-local', disabled: !r.editable })),
            h('label', { class: 'f' }, h('span', null, 'Teams announced (planned)'), field(k('announceAt'), { type: 'datetime-local', disabled: !r.editable }))),
          h('div', null, h('div', { class: 'small', style: 'font-weight:600;color:var(--soft);margin-bottom:4px' }, 'Team types'), ['competitive', 'community'].map((t) => h('label', { class: 'check', style: 'margin-right:14px' }, h('input', { type: 'checkbox', disabled: !r.editable, checked: tracks.includes(t), onchange: (e) => { const i = tracks.indexOf(t); if (e.target.checked && i < 0) tracks.push(t); if (!e.target.checked && i >= 0) tracks.splice(i, 1); render(); } }), `${trackShort(t)} teams`))),
          h('label', { class: 'f' }, h('span', null, 'Requirements'), field(k('requirements'), { multiline: true, maxlength: 600, disabled: !r.editable })),
          h('label', { class: 'f' }, h('span', null, 'Contact'), field(k('contact'), { multiline: true, maxlength: 300, disabled: !r.editable })),
          h('label', { class: 'f' }, h('span', null, 'Extra FAQ for this round'), field(k('faq'), { multiline: true, maxlength: 1500, disabled: !r.editable })),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn pri', disabled: !dirty || !r.editable, onclick: async () => {
              const fields = { name: draft(k('name')), tracks, requirements: draft(k('requirements')), contact: draft(k('contact')), faq: draft(k('faq')) };
              for (const x of ['opensAt', 'deadline', 'tryoutAt', 'announceAt']) fields[x] = draft(k(x)) ? osloToMs(draft(k(x))) : null;
              const res = await act('round.edit', { fields }, { ok: 'Round saved. The public panel, website and Discord events update by themselves.' });
              if (res && !res.failed) { clearDraft(...Object.keys(init).map(k), k('tracks')); render(); }
            } }, 'Save round'),
            dirty ? h('button', { class: 'btn ghost', onclick: () => { clearDraft(...Object.keys(init).map(k), k('tracks')); render(); } }, 'Undo changes') : null))),
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Applications'), h('p', { class: 'small muted' }, `Now: ${r.statusLabel}.`),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn go', disabled: !r.canOpen, onclick: async () => { if (await confirmBox('Open applications?', 'The round appears on the Tryouts page and in the Discord panel.', { yes: 'Open applications' })) act('round.applications', { open: true }, { ok: 'Applications are open.' }); } }, 'Open applications'),
            h('button', { class: 'btn', disabled: !r.canClose, onclick: async () => { if (await confirmBox('Close applications?', 'Nobody new can apply. Existing applicants keep their place.', { yes: 'Close applications' })) act('round.applications', { open: false }, { ok: 'Applications closed.' }); } }, 'Close applications'))),
        h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Evaluation criteria'), h('span', { class: 'muted small' }, `for ${s.game.name}`)),
          h('p', { class: 'small muted' }, 'The optional fields of a structured evaluation (one per line, up to 8). Every field is free text; nothing is scored. Discord\'s form shows the first 5.'),
          isAdmin() ? [field(ck, { multiline: true, rows: 6 }), h('div', { class: 'toolbar', style: 'margin-top:6px' },
            h('button', { class: 'btn sm pri', onclick: async () => { const list = draft(ck).split('\n').map((x) => x.trim()).filter(Boolean); const res = await act('settings.criteria', { list }, { ok: 'Criteria saved.' }); if (res && !res.failed) { clearDraft(ck); render(); } } }, 'Save criteria'),
            h('button', { class: 'btn sm ghost', onclick: async () => { const res = await act('settings.criteria', { list: [] }, { ok: 'Back to the default criteria.' }); if (res && !res.failed) { clearDraft(ck); render(); } } }, 'Use defaults'))]
            : h('ul', { class: 'small' }, s.criteria.map((c) => h('li', null, c.label)), h('p', { class: 'dim tiny' }, 'Recruitment Admins can change these.'))),
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Everything else'), h('p', { class: 'small muted' }, 'Roles, channels, the announcement channel and the team voice category are set on Discord: Board Inbox → Recruitment → Setup. Test rounds, copying a round and deleting personal data are also on Discord.')))));
}

// ── start ───────────────────────────────────────────────────
async function boot() {
  await loadMe();
  if (st.me?.manager) {
    const r = parseHash();
    if (!r.cid) {
      const rounds = st.me.rounds ?? [];
      const last = LS.get('lastRound', null);
      const pick = rounds.find((x) => x.id === last && x.status !== 'archived') ?? (rounds.filter((x) => x.status !== 'archived' && !x.test).length === 1 ? rounds.find((x) => x.status !== 'archived' && !x.test) : null);
      if (pick) { history.replaceState(null, '', href('overview', null, null, pick.id)); }
    }
    route();
  }
}
// a sign-in can expire while the page is open: check every 10 minutes
setInterval(() => { if (st.me?.signedIn && !document.hidden) api('/me').then((m) => { if (!m.signedIn || !m.manager) { st.me = m; render(); } else { st.me = { ...st.me, csrf: m.csrf, admin: m.admin, rounds: m.rounds, games: m.games }; } }).catch(() => {}); }, 600_000);
boot();
})();
