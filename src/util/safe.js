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
  recent.push({ t: Date.now(), label, msg: String(err?.message ?? err).split('\n')[0].slice(0, 200) });
  if (recent.length > RECENT_MAX) recent.shift();
}
/** Recent errors, newest first. */
const recentErrors = (limit = RECENT_MAX) => recent.slice(-limit).reverse();

function report(label, err) {
  if (EXPECTED.has(err?.code)) {
    const n = (quietCounts.get(label) ?? 0) + 1;
    quietCounts.set(label, n);
    if (n === 1 || n % 50 === 0) console.warn(`[${label}] Discord said: ${err.message} (${n}×, usually a deleted message or a missing permission)`);
    return;
  }
  remember(label, err);
  console.error(`[${label}]`, err);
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

module.exports = { job, background, report, recentErrors, tickStarted, tickDone, tickState, _resetRecent: () => { recent.length = 0; } };
