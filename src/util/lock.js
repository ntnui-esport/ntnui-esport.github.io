// One-at-a-time locks, keyed by a string (2.0).
//
// withLock('panel:G:board', fn) runs fn only after every earlier call with the same key has finished, so two quick
// clicks (or a click and the 30-second refresh) can never post the same message twice. Re-read anything that decides
// what to do (stored message ids, settings) INSIDE fn: the value read before waiting may already be out of date.
// A failing fn never blocks the next one. Locks live in memory only; a restart clears them, which is fine because
// nothing can still be running after a restart.

const chains = new Map(); // key → promise of the last queued job

async function withLock(key, fn) {
  const before = chains.get(key) ?? Promise.resolve();
  let release;
  const mine = new Promise((r) => { release = r; });
  const tail = before.then(() => mine);
  chains.set(key, tail);
  await before.catch(() => {});
  try { return await fn(); } finally {
    // Let the caller finish storing what fn returned (e.g. the new message id) before the next job re-reads it:
    // the caller's code after `await withLock(...)` runs in microtasks, and setImmediate waits for all of them.
    setImmediate(release);
    if (chains.get(key) === tail) chains.delete(key);
  }
}

/** Is something holding this lock right now? (for tests and the health screen) */
const busy = (key) => chains.has(key);

module.exports = { withLock, busy };
