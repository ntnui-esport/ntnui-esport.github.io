const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { job, background } = require(path.join(__dirname, '..', '..', 'src', 'util', 'safe'));

const logs = { error: [], warn: [] };
console.error = (...a) => logs.error.push(a.join(' '));
console.warn = (...a) => logs.warn.push(a.join(' '));

test('job returns the result, or the fallback after logging the error', async () => {
  assert.equal(await job('x', () => 5), 5);
  assert.equal(await job('x', () => { throw new Error('boom'); }, 'fb'), 'fb');
  assert.ok(logs.error.some((l) => l.includes('[x]')));
});

test('expected Discord errors (deleted message, missing permission) are only a quiet warning', async () => {
  const n = logs.error.length;
  await job('y', async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); });
  assert.equal(logs.error.length, n);
  assert.ok(logs.warn.some((l) => l.includes('Unknown Message')));
});

test('background never throws', async () => {
  background('z', Promise.reject(new Error('later')));
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(logs.error.some((l) => l.includes('[z]')));
});

test('real errors are kept for the health check (newest first); expected Discord ones are not', async () => {
  const safe = require(path.join(__dirname, '..', '..', 'src', 'util', 'safe'));
  safe._resetRecent();
  safe.report('a', new Error('first'));
  safe.report('b', Object.assign(new Error('Unknown Message'), { code: 10008 }));
  safe.report('c', new Error('second\nstack line'));
  const r = safe.recentErrors();
  assert.deepEqual(r.map((x) => x.label), ['c', 'a']);
  assert.equal(r[0].msg, 'second');
});

test('tick state records when each job ran and whether it failed', () => {
  const safe = require(path.join(__dirname, '..', '..', 'src', 'util', 'safe'));
  safe.tickStarted('demo');
  assert.ok(safe.tickState().find((t) => t.name === 'demo').since);
  safe.tickDone('demo', new Error('x'));
  const t = safe.tickState().find((x) => x.name === 'demo');
  assert.equal(t.since, null);
  assert.equal(t.failed, true);
  assert.ok(t.last);
});
