// Shared error handling: one place that decides how failures are logged, so every module behaves the same.
//
//   await job('inhouse:schedules', () => runSchedules(...))   → runs it; an error is logged and returns undefined
//   background('inhouse:ongoing', refreshOngoing(...))        → fire-and-forget promise with the same logging
//
// Discord answers like "Unknown Message" (a message someone already deleted) are expected and logged quietly.

const EXPECTED = new Set([10003, 10008, 10062, 50001, 50013]); // unknown channel/message/interaction, no access, missing permissions
const quietCounts = new Map();
// The last 50 real errors (not the expected Discord ones), for the health check in the Staff Control Centre.
const RECENT_MAX = 50;
const recent = [];
function remember(label, err) {
  recent.push({ t: Date.now(), label, msg: redact(String(err?.message ?? err).split('\n')[0]).slice(0, 200) });
  if (recent.length > RECENT_MAX) recent.shift();
}
/** Recent errors, newest first. */
const recentErrors = (limit = RECENT_MAX) => recent.slice(-limit).reverse();

// ── Safe logging ─────────────────────────────────────────────
// Errors are logged as name, code, message and stack only. Discord's error objects also carry the request that failed
// (requestBody: message text, embeds, form answers …) and printing the whole object would put applicants' answers or
// members' messages in the SparkedHost console. Anything that looks like a secret is blanked out as well.
const SECRET_PATTERNS = [
  [/[MNO][A-Za-z\d_-]{23,25}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}/g, '[discord token]'], // bot tokens
  [/RGAPI-[0-9a-f-]{36}/gi, '[riot key]'],
  [/(Bearer|Bot)\s+[A-Za-z0-9._~+/-]{20,}=*/g, '$1 [secret]'],
  [/(token|secret|password|api[_-]?key|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]{8,}/gi, '$1$2[secret]'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[jwt]'], // e.g. a Cloudflare tunnel token
];
function redact(text) {
  let t = String(text ?? '');
  for (const [re, by] of SECRET_PATTERNS) t = t.replace(re, by);
  return t;
}
/** A one-glance description of an error that never includes request bodies, form answers or secrets. */
function describe(err) {
  if (!(err instanceof Error) && typeof err !== 'object') return redact(String(err));
  const head = [err?.name && err.name !== 'Error' ? err.name : null, err?.code != null ? `code ${err.code}` : null, err?.status ? `HTTP ${err.status}` : null, err?.method && err?.url ? `${err.method} ${String(err.url).replace(/\?.*$/, '')}` : null].filter(Boolean).join(' · ');
  const stack = String(err?.stack ?? '').split('\n').slice(1, 6).join('\n');
  return redact(`${head ? `${head}: ` : ''}${err?.message ?? String(err)}${stack ? `\n${stack}` : ''}`);
}

function report(label, err) {
  if (EXPECTED.has(err?.code)) {
    const n = (quietCounts.get(label) ?? 0) + 1;
    quietCounts.set(label, n);
    if (n === 1 || n % 50 === 0) console.warn(`[${label}] Discord said: ${redact(err.message)} (${n}×, usually a deleted message or a missing permission)`);
    return;
  }
  remember(label, err);
  console.error(`[${label}] ${describe(err)}`);
}

/** Run fn; on error log it under the label and return fallback. Never throws. */
async function job(label, fn, fallback = undefined) {
  try { return await fn(); } catch (err) { report(label, err); return fallback; }
}

/** Let a promise run on its own, logging (not throwing) its error. */
function background(label, promise) {
  Promise.resolve(promise).catch((err) => report(label, err));
}

// Each module's 30-second job: when it last finished, how long it took, and whether it's running right now.
const ticks = new Map();
function tickStarted(name) { const t = ticks.get(name) ?? {}; t.since = Date.now(); ticks.set(name, t); }
function tickDone(name, err) { const t = ticks.get(name) ?? {}; t.ms = Date.now() - (t.since ?? Date.now()); t.last = Date.now(); t.since = null; t.failed = !!err; ticks.set(name, t); }
const tickState = () => [...ticks.entries()].map(([name, t]) => ({ name, ...t }));

module.exports = { job, background, report, redact, describe, recentErrors, tickStarted, tickDone, tickState, _resetRecent: () => { recent.length = 0; } };
