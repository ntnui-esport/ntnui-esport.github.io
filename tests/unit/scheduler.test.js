// The shared scheduler (1.8.0): no overlapping runs, stuck jobs stopped and restarted, retries with pauses, alerts.
// Run: npm run test:unit
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createScheduler } = require(path.join(__dirname, '..', '..', 'src', 'util', 'scheduler'));

const quiet = () => { console.warn = () => {}; console.error = () => {}; };
const settle = () => new Promise((r) => setImmediate(r));

test('a job never runs twice at the same time', async () => {
  quiet();
  let t = 0; let running = 0; let max = 0; let release;
  const s = createScheduler({ now: () => t });
  s.add('slow', async () => { running++; max = Math.max(max, running); await new Promise((r) => { release = r; }); running--; });
  s.run(null); s.run(null); await settle(); t += 30_000; s.run(null); await settle();
  assert.equal(max, 1);
  release(); await settle(); await settle();
  s.run(null); await settle();
  assert.equal(s.state()[0].runs, 2);
});

test('a stuck job is told to stop, then abandoned and restarted; its late result is ignored', async () => {
  quiet();
  let t = 0; const alerts = []; let ctx1; let steps = 0;
  const s = createScheduler({ now: () => t, timeoutMs: 60_000, alert: (a) => alerts.push(a) });
  let first = true;
  s.add('stuck', async (client, ctx) => {
    if (first) { first = false; ctx1 = ctx; await new Promise(() => {}); } // never finishes
    steps++;
  });
  s.run(null); await settle();
  t = 61_000; s.run(null);
  assert.equal(ctx1.signal.aborted, true, 'not asked to stop');
  assert.equal(ctx1.alive(), false);
  assert.ok(alerts.some((a) => /stuck/.test(a.title)), 'no staff alert');
  assert.equal(s.state()[0].stuck, true);
  t = 200_000; s.run(null); await settle(); await settle();
  assert.equal(steps, 1, 'the job did not start fresh after being abandoned');
  assert.equal(s.state()[0].abandoned, 1);
  assert.equal(ctx1.alive(), false, 'the abandoned run could still act');
});

test('failures are retried with growing pauses and staff are alerted after 3 in a row, and when it works again', async () => {
  quiet();
  let t = 0; let fail = true; let calls = 0; const alerts = [];
  const s = createScheduler({ now: () => t, alert: (a) => alerts.push(a) });
  s.add('flaky', async () => { calls++; if (fail) throw new Error('Discord is down'); });
  const go = async () => { await Promise.all(s.run(null)); await settle(); };
  await go(); assert.equal(calls, 1);
  t += 10_000; await go(); assert.equal(calls, 1, 'retried before the pause');
  t += 30_000; await go(); assert.equal(calls, 2);
  t += 60_000; await go(); assert.equal(calls, 3);
  assert.ok(alerts.some((a) => /keeps failing/.test(a.title)), 'no alert after 3 failures');
  assert.ok(s.state()[0].nextTry > t);
  for (let k = 0; k < 10; k++) { t += 10 * 60_000; await go(); }
  assert.ok(s.state()[0].nextTry - t <= 10 * 60_000, 'pause grew past 10 minutes');
  fail = false; t += 10 * 60_000; await go();
  assert.equal(s.state()[0].failures, 0);
  assert.ok(alerts.some((a) => /works again/.test(a.title)));
});

test('one job failing or stuck never stops the others', async () => {
  quiet();
  let t = 0; let ok = 0;
  const s = createScheduler({ now: () => t });
  s.add('a-stuck', () => new Promise(() => {}));
  s.add('b-broken', () => { throw new Error('x'); });
  s.add('c-fine', () => { ok++; });
  for (let k = 0; k < 3; k++) { s.run(null); await settle(); t += 30_000; }
  assert.equal(ok, 3);
});
