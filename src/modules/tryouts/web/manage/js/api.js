/* NTNUI E-Sport · Tryout Manager dashboard · API client, actions, loading data and live updates
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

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
// When a change got no clear answer (connection dropped, the bot restarted), pressing the button again sends the SAME
// Idempotency-Key for 10 minutes: if the first attempt did reach the bot, it answers with that result instead of
// doing it twice.
const retryKeys = new Map();
function keyFor(lockKey) {
  const k = retryKeys.get(lockKey);
  if (k && Date.now() - k.at < 600_000) return k.key;
  const key = newKey(); retryKeys.set(lockKey, { key, at: Date.now() });
  return key;
}
// Every response that carries round data is numbered when its request STARTS: an answer that arrives after a newer one
// (a slow request, a sync racing an action) is ignored instead of overwriting newer state.
let reqNo = 0; let appliedNo = 0;
/**
 * Run a change. Every change is checked again by the bot; the answer carries the new data (applied at once).
 * → the result, or null when it failed (a toast explains why).
 * cid: the round the change is for (defaults to the open round; lobbies saved while switching rounds pass theirs).
 */
async function act(op, body = {}, { ok = null, quiet = false, key = null, silentCodes = [], cid = st.cid } = {}) {
  if (st.conn === 'off') { toast('You\'re offline: nothing was sent. Wait until the dashboard is connected again.', 'bad'); return null; }
  const lockKey = `${cid}|${key ?? `${op}|${JSON.stringify(body)}`}`;
  if (pending.has(lockKey)) return null;
  pending.add(lockKey);
  document.body.classList.add('busy');
  const no = ++reqNo;
  try {
    const r = await api(`/rounds/${encodeURIComponent(cid)}/action?op=${encodeURIComponent(op)}`, { method: 'POST', body, headers: { 'Idempotency-Key': keyFor(lockKey) } });
    retryKeys.delete(lockKey);
    if (r?.snapshot) applySnap(r.snapshot, no);
    if (!quiet) toast(typeof ok === 'function' ? ok(r) : ok ?? r?.text ?? 'Saved.', 'good');
    return r;
  } catch (err) {
    // a clear "no" from the bot: the next press is a new attempt. No answer: keep the key so a retry can't double up.
    if (err.status && err.status < 500) retryKeys.delete(lockKey);
    if (err.body?.snapshot) applySnap(err.body.snapshot, no);
    if (err.code === 'forbidden' && err.body?.reload) { toast(err.message, 'bad'); await loadMe(); return null; }
    if (!silentCodes.includes(err.code)) toast(!err.status || err.status >= 500 ? `${err.message} If you try again, it won't be done twice.` : err.message, err.code === 'conflict' ? 'warn' : 'bad');
    return err.body ? { ...err.body, failed: true } : { failed: true, code: err.code };
  } finally {
    pending.delete(lockKey);
    if (!pending.size) document.body.classList.remove('busy');
  }
}
/** Admin area changes (rounds, test rounds, Discord setup): not tied to the open round. */
async function adminAct(op, body = {}, { ok = null } = {}) {
  if (st.conn === 'off') { toast('You\'re offline: nothing was sent.', 'bad'); return null; }
  const lockKey = `admin|${op}|${JSON.stringify(body)}`;
  if (pending.has(lockKey)) return null;
  pending.add(lockKey);
  try {
    const r = await api(`/admin/action?op=${encodeURIComponent(op)}`, { method: 'POST', body, headers: { 'Idempotency-Key': keyFor(lockKey) } });
    retryKeys.delete(lockKey);
    toast(typeof ok === 'function' ? ok(r) : ok ?? r?.text ?? 'Saved.', 'good');
    await Promise.all([loadMe(), loadAdmin()]);
    return r;
  } catch (err) {
    if (err.status && err.status < 500) retryKeys.delete(lockKey);
    toast(err.message, 'bad');
    return { failed: true, code: err.code };
  } finally { pending.delete(lockKey); }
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
function applySnap(s, no = ++reqNo) {
  if (!s || !s.round || s.round.id !== st.cid) return;
  // an older answer than what is shown (a slow request, a sync racing an action): ignored. seq counts every saved
  // change on the bot; boot tells a restart apart (then seq starts again).
  const cur = st.snap?.round?.id === s.round.id ? st.snap : null;
  if (cur && s.boot === cur.boot && typeof s.seq === 'number' && s.seq < cur.seq) return;
  if (cur && s.boot === cur.boot && s.seq === cur.seq && no < appliedNo) return;
  appliedNo = Math.max(appliedNo, no);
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
  const no = ++reqNo;
  try {
    const r = await api(`/rounds/${encodeURIComponent(cid)}${!force && st.snap?.round?.id === cid ? `?have=${st.snap.rev}` : ''}`);
    if (cid !== st.cid) return;
    if (r.same) return;
    applySnap(r, no);
  } catch (err) {
    if (err.status === 404) { st.snap = null; st.cid = null; toast(err.message, 'bad'); go(''); return; }
    throw err;
  }
}
async function loadDetail(uid) {
  const key = `${uid}|${st.snap?.rev}`;
  if (st.detail[uid]?.key === key || st.detail[uid]?.loading === key) return;
  st.detail[uid] = { ...(st.detail[uid] ?? {}), loading: key };
  const cid = st.cid; const detail = st.detail;
  try {
    const d = await api(`/rounds/${encodeURIComponent(cid)}/apps/${encodeURIComponent(uid)}`);
    if (cid !== st.cid || detail !== st.detail) return; // the round changed while this was loading
    st.detail[uid] = { key, data: d };
  } catch (err) { if (cid === st.cid && detail === st.detail) st.detail[uid] = { key, error: err.message }; }
  render();
}
async function loadAnnouncement() {
  if (st.annRev === st.snap?.rev && st.ann) return;
  const rev = st.snap?.rev; const cid = st.cid;
  try { const a = await api(`/rounds/${encodeURIComponent(cid)}/announcement`); if (cid !== st.cid) return; st.ann = a; st.annRev = rev; } catch (err) { if (cid === st.cid) st.ann = { error: err.message }; }
  render();
}
// Voice: always the session the manager is LOOKING at (2.3 fix: it used to read the first live session, so with two
// live sessions the waiting room of the wrong one was shown).
async function loadVoice() {
  const s = currentSession();
  if (!s || s.status !== 'live') { if (st.voice) { st.voice = null; render(); } return; }
  const cid = st.cid; const sid = s.id;
  try {
    const v = await api(`/rounds/${encodeURIComponent(cid)}/sessions/${encodeURIComponent(sid)}/voice`);
    if (cid !== st.cid || currentSession()?.id !== sid) return; // the manager switched session meanwhile
    const before = JSON.stringify({ ...st.voice, at: 0 });
    st.voice = { ...v, sid, at: Date.now() };
    if (before !== JSON.stringify({ ...st.voice, at: 0 }) && ['games', 'overview'].includes(st.view)) render();
  } catch { if (st.voice?.sid === sid) st.voice = { ...st.voice, stale: true }; }
}
async function loadAdmin() {
  try { st.admin = await api('/admin'); } catch (err) { st.admin = { error: err.message }; }
  render();
}
async function loadAll() {
  if (!isAdmin()) return;
  try { st.all = await api('/overview'); } catch (err) { st.all = { error: err.message }; }
  render();
}
async function logout() {
  if (unsavedWork().length && !(await confirmBox('Log out with unsaved work?', `Not saved yet: ${unsavedWork().join(', ')}.`, { yes: 'Log out anyway', danger: true }))) return;
  try { await fetch('/api/recruit/v1/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch { /* signed out locally anyway */ }
  location.href = '/manage/tryouts/';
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
// leaving the page with a lobby that isn't saved yet, or a half-written observation: the browser asks first
window.addEventListener('beforeunload', (e) => { flushBuilders(); if (unsavedWork().length) { e.preventDefault(); e.returnValue = ''; } });
setInterval(() => { if (!document.hidden && st.snap) { const bar = $('.ticks'); if (bar) render(); } }, 60_000);
