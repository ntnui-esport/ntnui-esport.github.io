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

test('1.8.0: logs never contain secrets or the body of a failed Discord request', () => {
  const { describe, redact } = require(require('path').join(__dirname, '..', '..', 'src', 'util', 'safe'));
  const err = Object.assign(new Error('Invalid Form Body'), { code: 50035, status: 400, method: 'POST', url: 'https://discord.com/api/v10/channels/1/messages?wait=true', requestBody: { json: { content: 'My private application answer' } } });
  const d = describe(err);
  assert.ok(d.includes('50035') && d.includes('POST') && !d.includes('private application answer') && !d.includes('wait=true'));
  const token = ['MTIzNDU2Nzg5MDEyMzQ1Njc4', 'GaBcDe', 'abcdefghijklmnopqrstuvwxyz0123456789ab'].join('.');
  const r = redact(`login ${token} key RGAPI-12345678-1234-1234-1234-123456789012 TUNNEL_TOKEN=eyJhIjoiYWJjZGVmZ2hpamtsbW5vcCJ9.abcdefghijkl.mnopqrstuvwx`);
  assert.ok(!r.includes(token) && !r.includes('RGAPI-1') && !r.includes('eyJhIjoi'), r);
});
