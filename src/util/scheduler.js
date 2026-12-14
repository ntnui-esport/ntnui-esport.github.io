// The shared background scheduler: every module's 30-second job, each on its own.
//
//   • Never two runs of the same job at once: the next run waits until the previous one has finished.
//   • A stuck job doesn't block its module forever: after `timeoutMs` it is told to stop (ctx.signal is aborted and
//     ctx.alive() turns false, so loops stop at their next step instead of carrying on in the background). If it still
//     hasn't finished after 3× the timeout it is abandoned (its late results are ignored: alive() stays false) and the
//     job starts fresh. Staff are alerted.
//   • A failing job is retried with growing pauses (30 s, 1 min, 2 min … up to 10 min) instead of every 30 seconds,
//     and staff are alerted once it has failed 3 times in a row (and again when it recovers).
//   • Everything is visible in the Bot Health screen (state()).
//
// A job is fn(client, ctx) with ctx = { signal (AbortSignal), alive() }. Jobs with loops check ctx.alive() between
// steps. Discord calls themselves time out on their own (discord.js REST timeout), so a single call can't hang forever.

const { report, tickStarted, tickDone } = require('./safe');

const MAX_BACKOFF = 10 * 60_000;

function createScheduler({ timeoutMs = 3 * 60_000, alert = () => {}, now = () => Date.now() } = {}) {
  const jobs = new Map(); // name → state

  function add(name, fn, opts = {}) {
    jobs.set(name, { name, fn, timeoutMs: opts.timeoutMs ?? timeoutMs, gen: 0, running: null, failures: 0, skipUntil: 0, lastOk: null, lastError: null, stuck: 0, abandoned: 0, runs: 0 });
  }

  function start(client, job) {
    const gen = ++job.gen;
    const controller = new AbortController();
    const ctx = { signal: controller.signal, alive: () => job.gen === gen && !controller.signal.aborted };
    job.running = { gen, controller, startedAt: now(), warned: false };
    job.runs++;
    tickStarted(job.name);
    let failed = null;
    const p = Promise.resolve().then(() => job.fn(client, ctx))
      .then(() => {
        if (job.gen !== gen) return; // abandoned meanwhile: a late result doesn't count
        if (job.failures >= 3) alert({ key: `job:${job.name}`, kind: 'good', title: `✅ ${job.name} works again`, lines: [`The background job **${job.name}** is running normally again after ${job.failures} failed tries.`] });
        job.failures = 0; job.skipUntil = 0; job.lastOk = now();
      })
      .catch((err) => {
        failed = err;
        if (job.gen !== gen) return;
        job.failures++;
        job.lastError = { at: now(), message: String(err?.message ?? err).split('\n')[0].slice(0, 200) };
        job.skipUntil = now() + Math.min(MAX_BACKOFF, 30_000 * 2 ** (job.failures - 1));
        report(`scheduler ${job.name}`, err);
        if (job.failures === 3) alert({ key: `job:${job.name}`, kind: 'bad', title: `⚠️ ${job.name} keeps failing`, lines: [`The background job **${job.name}** failed 3 times in a row. Latest error: ${job.lastError.message}`, 'I keep retrying with longer pauses. Details: Staff Control Centre → Bot Health.'] });
      })
      .finally(() => {
        if (job.running?.gen === gen) job.running = null;
        tickDone(job.name, failed);
      });
    return p;
  }

  /** One scheduler round: start every job that is due. Returns the promises (the tests wait for them). */
  function run(client) {
    const started = [];
    for (const job of jobs.values()) {
      const t = now();
      if (job.running) {
        const age = t - job.running.startedAt;
        if (age > job.timeoutMs && !job.running.warned) {
          job.running.warned = true;
          job.stuck++;
          job.running.controller.abort(new Error(`${job.name} took longer than ${Math.round(job.timeoutMs / 1000)} s`));
          console.warn(`[scheduler ${job.name}] still busy after ${Math.round(age / 1000)} s: asked it to stop`);
          alert({ key: `stuck:${job.name}`, kind: 'warn', title: `⏳ ${job.name} is stuck`, lines: [`The background job **${job.name}** has been busy for ${Math.round(age / 60_000)} min. I asked it to stop; if it doesn't, it's restarted shortly.`] });
        } else if (age > job.timeoutMs * 3) {
          job.abandoned++;
          job.gen++; // the old run's alive() is now false and its result is ignored
          job.running = null;
          console.warn(`[scheduler ${job.name}] abandoned a run that never finished (${Math.round(age / 1000)} s): starting fresh`);
          report(`scheduler ${job.name}`, new Error(`abandoned a stuck run after ${Math.round(age / 1000)} s`));
        } else continue;
        if (job.running) continue;
      }
      if (t < job.skipUntil) continue;
      started.push(start(client, job));
    }
    return started;
  }

  /** For the Bot Health screen. */
  function state() {
    return [...jobs.values()].map((j) => ({
      name: j.name, running: Boolean(j.running), since: j.running?.startedAt ?? null, stuck: Boolean(j.running?.warned), failures: j.failures,
      nextTry: j.skipUntil > now() ? j.skipUntil : null, lastOk: j.lastOk, lastError: j.lastError, stuckCount: j.stuck, abandoned: j.abandoned, runs: j.runs,
    }));
  }

  return { add, run, state, jobs };
}

let shared = null;
/** The bot's one scheduler (set up in index.js). */
const setShared = (s) => { shared = s; };
const sharedState = () => shared?.state() ?? [];

module.exports = { createScheduler, setShared, sharedState, MAX_BACKOFF };
