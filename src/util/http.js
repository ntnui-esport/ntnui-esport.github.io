// ─── Shared HTTP client for outside services (Riot, Twitch, NTNUI, Overwatch, …) ───
// Every request to another website goes through here, so all of them get the same:
//   • timeout (a slow service never hangs the bot)
//   • rate limits per service (requests wait their turn instead of being refused)
//   • retries with exponential backoff for temporary problems (timeouts, 5xx)
//   • respect for "Retry-After" when a service says "slow down" (429)
//   • de-duplication: the same GET asked for twice at once is only sent once
//   • optional short caching of answers
//   • a health record per service, for the staff diagnostics
//
// Answers are never thrown. You always get back an object:
//   { ok, status, body, kind, retryAfterMs }
// where kind is one of:
//   'ok'           – 2xx
//   'not_found'    – 404 (e.g. a Riot ID that doesn't exist)
//   'bad_request'  – other 4xx that retrying won't fix
//   'auth'         – 401/403 (key missing, wrong or expired)
//   'rate_limited' – 429, or our own limiter would make you wait too long
//   'outage'       – 5xx, timeout or network error (temporary)
//
// Secrets: headers are never logged or stored, and URLs are logged without their query string.

const DEFAULT_TIMEOUT = 8000;

/** service name → { limits: [{ max, ms, times: [] }], blockedUntil, health } */
const services = new Map();

function service(name) {
  let s = services.get(name);
  if (!s) {
    s = { limits: [], blockedUntil: 0, health: { ok: 0, failed: 0, rateLimited: 0, lastOkAt: null, lastErrorAt: null, lastError: null, streak: 0 } };
    services.set(name, s);
  }
  return s;
}

/**
 * Set a service's rate limits, e.g. Riot's personal key: [{ max: 20, ms: 1000 }, { max: 100, ms: 120000 }].
 * Safe to call more than once (the last call wins).
 */
function configure(name, { limits = [] } = {}) {
  const s = service(name);
  s.limits = limits.map((l) => ({ max: l.max, ms: l.ms, times: [] }));
  return s;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeUrl = (u) => String(u).split('?')[0];

/** How long until this service may send one more request (0 = now). */
function waitNeeded(s, now = Date.now()) {
  let wait = Math.max(0, s.blockedUntil - now);
  for (const l of s.limits) {
    l.times = l.times.filter((t) => now - t < l.ms);
    if (l.times.length >= l.max) wait = Math.max(wait, l.ms - (now - l.times[0]) + 5);
  }
  return wait;
}
function take(s, now = Date.now()) { for (const l of s.limits) l.times.push(now); }

// Requests wait in line per service, so the limiter hands out slots in order.
const lines = new Map();
function inLine(name, fn) {
  const prev = lines.get(name) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  lines.set(name, tail);
  tail.then(() => { if (lines.get(name) === tail) lines.delete(name); });
  return next;
}

/** Wait for a free slot, or give up if it's longer than maxWaitMs. Returns false when giving up. */
function slot(name, maxWaitMs) {
  const s = service(name);
  return inLine(name, async () => {
    for (;;) {
      const wait = waitNeeded(s);
      if (!wait) { take(s); return true; }
      if (wait > maxWaitMs) return false;
      await sleep(wait);
    }
  });
}

function parseRetryAfter(res) {
  const raw = res?.headers?.get?.('retry-after');
  if (!raw) return null;
  const sec = Number(raw);
  if (Number.isFinite(sec)) return Math.max(0, sec * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

function kindOf(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 404) return 'not_found';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status >= 500 || status === 0) return 'outage';
  return 'bad_request';
}

function record(name, kind, detail) {
  const h = service(name).health;
  if (kind === 'ok' || kind === 'not_found' || kind === 'bad_request') {
    h.ok++; h.lastOkAt = Date.now(); h.streak = 0;
    return;
  }
  if (kind === 'rate_limited') h.rateLimited++;
  h.failed++; h.streak++; h.lastErrorAt = Date.now(); h.lastError = `${kind}${detail ? ` (${detail})` : ''}`;
  // One line per problem, but don't flood: only the 1st, 5th, 25th … failure in a row is printed
  if ([1, 5, 25, 100].includes(h.streak) || h.streak % 500 === 0) console.warn(`[http] ${name}: ${h.lastError}${h.streak > 1 ? ` — ${h.streak} in a row` : ''}`);
}

async function readBody(res, parse) {
  if (parse === 'none') return null;
  try {
    if (parse === 'buffer') return Buffer.from(await res.arrayBuffer());
    if (parse === 'text') return await res.text();
    return await res.json();
  } catch { return null; }
}

const inflight = new Map(); // "service GET url" → Promise
const cache = new Map(); // same key → { until, value }

/**
 * Send a request.
 * @param {string} url
 * @param {object} [o]
 * @param {string} [o.service]   name for rate limits + health (default: the host name)
 * @param {string} [o.method]    default GET
 * @param {object} [o.headers]
 * @param {*}      [o.body]
 * @param {number} [o.timeoutMs] per attempt (default 8 s)
 * @param {number} [o.retries]   extra attempts for timeouts / 5xx / 429 (default 2)
 * @param {number} [o.maxWaitMs] longest we'll wait for a rate-limit slot or Retry-After (default 10 s)
 * @param {number} [o.cacheMs]   keep a good answer this long (GET only)
 * @param {'json'|'text'|'buffer'|'none'} [o.parse] default json
 */
async function request(url, o = {}) {
  const method = (o.method ?? 'GET').toUpperCase();
  const name = o.service ?? (() => { try { return new URL(url).host; } catch { return 'web'; } })();
  const key = method === 'GET' && o.dedupe !== false ? `${name} GET ${url} ${o.parse ?? 'json'} ${o.dedupeKey ?? ''}` : null;
  if (key && o.cacheMs) {
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
  }
  if (key && inflight.has(key)) return inflight.get(key);
  const run = send(url, method, name, o).then((value) => {
    if (key && o.cacheMs && value.ok) {
      cache.set(key, { until: Date.now() + o.cacheMs, value });
      if (cache.size > 500) for (const [k, v] of cache) if (v.until <= Date.now() || cache.size > 400) cache.delete(k);
    }
    return value;
  }).finally(() => { if (key) inflight.delete(key); });
  if (key) inflight.set(key, run);
  return run;
}

async function send(url, method, name, o) {
  const s = service(name);
  const retries = o.retries ?? 2;
  const maxWaitMs = o.maxWaitMs ?? 10_000;
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT;
  const base = Number(process.env.HTTP_BACKOFF_MS) || 500;
  let last = { ok: false, status: 0, body: null, kind: 'outage', retryAfterMs: null };
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (typeof fetch !== 'function') return last;
    if (!(await slot(name, maxWaitMs))) {
      const retryAfterMs = waitNeeded(s);
      record(name, 'rate_limited', 'waiting for our own limit');
      return { ok: false, status: 429, body: null, kind: 'rate_limited', retryAfterMs };
    }
    let res;
    const ctrl = new AbortController(); // our own timer (covers the answer's body too)
    const timer = setTimeout(() => ctrl.abort(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), timeoutMs);
    try {
      res = await fetch(url, {
        method, headers: { 'User-Agent': 'NTNUI-Esport-Bot', ...(o.headers ?? {}) }, body: o.body, signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const why = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network error';
      last = { ok: false, status: 0, body: null, kind: 'outage', retryAfterMs: null, error: why };
      record(name, 'outage', `${why} · ${safeUrl(url)}`);
      if (attempt < retries) { await sleep(base * 2 ** attempt + Math.random() * base); continue; }
      return last;
    }
    const status = res.status ?? 0;
    const kind = kindOf(status);
    const retryAfterMs = parseRetryAfter(res);
    if (kind === 'rate_limited') {
      clearTimeout(timer);
      const wait = retryAfterMs ?? base * 2 ** (attempt + 1);
      s.blockedUntil = Math.max(s.blockedUntil, Date.now() + wait); // everyone else waits too
      record(name, 'rate_limited', `429 · ${safeUrl(url)}`);
      last = { ok: false, status, body: null, kind, retryAfterMs: wait };
      if (attempt < retries && wait <= maxWaitMs) { await sleep(wait); continue; }
      return last;
    }
    const body = await readBody(res, o.parse ?? 'json');
    clearTimeout(timer);
    if (kind === 'outage') {
      record(name, 'outage', `${status} · ${safeUrl(url)}`);
      last = { ok: false, status, body, kind, retryAfterMs };
      if (attempt < retries) { await sleep(Math.min(maxWaitMs, retryAfterMs ?? base * 2 ** attempt + Math.random() * base)); continue; }
      return last;
    }
    record(name, kind, kind === 'auth' ? `${status} · ${safeUrl(url)}` : null);
    return { ok: kind === 'ok', status, body, kind, retryAfterMs, type: res.headers?.get?.('content-type') ?? null };
  }
  return last;
}

/** GET a JSON answer. Throws a short error (no secrets) when it fails — for callers that retry later. */
async function getJson(url, o = {}) {
  const r = await request(url, { ...o, parse: 'json' });
  if (!r.ok) throw new Error(`HTTP ${r.status || r.kind} for ${safeUrl(url)}`);
  return r.body;
}
/** GET a file (picture, …) as a Buffer, or null when it can't be fetched. */
async function getBuffer(url, o = {}) {
  const r = await request(url, { retries: 1, ...o, parse: 'buffer' });
  return r.ok && r.body?.length ? r.body : null;
}

/** Health of every service used since start-up (for staff diagnostics). */
function health() {
  const out = {};
  for (const [name, s] of services) {
    out[name] = { ...s.health, blockedForMs: Math.max(0, s.blockedUntil - Date.now()), up: s.health.streak < 3 };
  }
  return out;
}

/** Tests only: forget limits, caches and health. */
function _reset() { services.clear(); inflight.clear(); cache.clear(); lines.clear(); }

module.exports = { request, getJson, getBuffer, configure, health, _reset, _kindOf: kindOf };
