// Shared error handling: one place that decides how failures are logged, so every module behaves the same.
//
//   await job('inhouse:schedules', () => runSchedules(...))   → runs it; an error is logged and returns undefined
//   background('inhouse:ongoing', refreshOngoing(...))        → fire-and-forget promise with the same logging
//
// Discord answers like "Unknown Message" (a message someone already deleted) are expected and logged quietly.

const EXPECTED = new Set([10003, 10008, 10062, 50001, 50013]); // unknown channel/message/interaction, no access, missing permissions
const quietCounts = new Map();

function report(label, err) {
  if (EXPECTED.has(err?.code)) {
    const n = (quietCounts.get(label) ?? 0) + 1;
    quietCounts.set(label, n);
    if (n === 1 || n % 50 === 0) console.warn(`[${label}] Discord said: ${err.message} (${n}×, usually a deleted message or a missing permission)`);
    return;
  }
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

module.exports = { job, background, report };
