// Outside services: timeouts, retries, Retry-After, rate limits, de-duplication and clear error kinds.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.HTTP_BACKOFF_MS = '5';
const http = require(path.join(__dirname, '..', '..', 'src', 'util', 'http'));
const rankcheck = require(path.join(__dirname, '..', '..', 'src', 'modules', 'inhouse', 'rankcheck'));

const res = (status, body = {}, headers = {}) => ({ status, ok: status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
let calls = [];
function fake(handler) { calls = []; global.fetch = async (url, opts) => { calls.push({ url: String(url), opts }); return handler(String(url), opts, calls.length); }; }
const warnings = [];
console.warn = (...a) => warnings.push(a.join(' '));
test.beforeEach(() => { http._reset(); warnings.length = 0; });

test('404 is "not_found" and is not retried', async () => {
  fake(() => res(404));
  const r = await http.request('https://x.test/a', { service: 't' });
  assert.equal(r.kind, 'not_found');
  assert.equal(calls.length, 1);
});

test('5xx is retried with backoff, then reported as an outage', async () => {
  fake(() => res(503));
  const r = await http.request('https://x.test/b', { service: 't', retries: 2 });
  assert.equal(r.kind, 'outage');
  assert.equal(calls.length, 3);
});

test('429 waits for Retry-After, then succeeds', async () => {
  fake((u, o, n) => (n === 1 ? res(429, null, { 'retry-after': '0.2' }) : res(200, { fine: true })));
  const t0 = Date.now();
  const r = await http.request('https://x.test/c', { service: 't' });
  assert.equal(r.kind, 'ok');
  assert.deepEqual(r.body, { fine: true });
  assert.ok(Date.now() - t0 >= 190, 'waited for Retry-After');
});

test('a Retry-After longer than we may wait comes back as rate_limited straight away, and blocks the service', async () => {
  fake(() => res(429, null, { 'retry-after': '120' }));
  const r = await http.request('https://x.test/d', { service: 't', maxWaitMs: 1000 });
  assert.equal(r.kind, 'rate_limited');
  assert.ok(r.retryAfterMs >= 119_000);
  const t0 = Date.now();
  const r2 = await http.request('https://x.test/other', { service: 't', maxWaitMs: 1000 });
  assert.equal(r2.kind, 'rate_limited');
  assert.equal(calls.length, 1, 'the second request was not even sent');
  assert.ok(Date.now() - t0 < 200);
});

test('a hanging service times out instead of hanging the bot', async () => {
  global.fetch = (url, opts) => new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('t'), { name: 'TimeoutError' }))));
  const r = await http.request('https://x.test/slow', { service: 't', timeoutMs: 100, retries: 0 });
  assert.equal(r.kind, 'outage');
  assert.equal(r.error, 'timeout');
});

test('the same GET asked twice at once is sent once', async () => {
  fake(async () => { await new Promise((r) => setTimeout(r, 50)); return res(200, { n: 1 }); });
  const [a, b] = await Promise.all([http.request('https://x.test/same', { service: 't' }), http.request('https://x.test/same', { service: 't' })]);
  assert.deepEqual(a.body, b.body);
  assert.equal(calls.length, 1);
});

test('the rate limiter spaces requests instead of failing them', async () => {
  http.configure('lim', { limits: [{ max: 2, ms: 300 }] });
  fake(() => res(200, {}));
  const t0 = Date.now();
  const all = await Promise.all([1, 2, 3].map((k) => http.request(`https://x.test/${k}`, { service: 'lim' })));
  assert.ok(all.every((r) => r.ok));
  assert.ok(Date.now() - t0 >= 280, 'the third request waited for the window');
});

test('health is tracked per service and keys never appear in warnings', async () => {
  fake(() => res(503));
  await http.request('https://x.test/k?api_key=SECRET123', { service: 'h', retries: 0, headers: { 'X-Riot-Token': 'RGAPI-SECRET' } });
  const h = http.health().h;
  assert.equal(h.failed, 1);
  assert.ok(warnings.length >= 1);
  assert.ok(warnings.every((w) => !w.includes('SECRET')), 'no key or query string in the console');
});

test('Riot: wrong Riot ID, rate limit, bad key and outage are told apart', async () => {
  process.env.RIOT_API_KEY = 'RGAPI-test';
  fake(() => res(404));
  assert.deepEqual(await rankcheck.lolAccount('Nobody#EUW'), { notFound: true });
  http._reset(); http.configure('riot', { limits: [] });
  fake(() => res(429, null, { 'retry-after': '60' }));
  assert.equal((await rankcheck.lolAccount('A#B', { background: true })).kind, 'rate_limited');
  http._reset();
  fake(() => res(403));
  assert.equal((await rankcheck.lolAccount('A#B')).kind, 'auth');
  http._reset();
  fake(() => res(500));
  const out = await rankcheck.lolAccount('A#B', { background: true });
  assert.equal(out.kind, 'outage');
  assert.ok(!JSON.stringify(out).includes('RGAPI'), 'the key is never in an error');
});

test('Riot: several people registering at the same time all get an answer', async () => {
  process.env.RIOT_API_KEY = 'RGAPI-test';
  http.configure('riot', { limits: [{ max: 3, ms: 200 }] });
  fake((u) => res(200, { puuid: 'P-' + u.split('/').slice(-2).join('-'), gameName: 'x', tagLine: 'y' }));
  const all = await Promise.all([...Array(8).keys()].map((k) => rankcheck.lolAccount(`Player${k}#EUW`)));
  assert.ok(all.every((a) => a.puuid), 'nobody failed because of the rate limit');
});
