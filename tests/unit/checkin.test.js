const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-ci-unit-'));
const S = require(path.join(__dirname, '..', '..', 'src', 'modules', 'checkin', 'state'));
const R = require(path.join(__dirname, '..', '..', 'src', 'modules', 'checkin', 'render'));

test('game guess from role names (all five games)', () => {
  assert.equal(S.guessGame('LoL Academy'), 'lol');
  assert.equal(S.guessGame('NTNUI League Black'), 'lol');
  assert.equal(S.guessGame('Valorant Purple'), 'val');
  assert.equal(S.guessGame('Valo Main'), 'val');
  assert.equal(S.guessGame('CS2 Main'), 'cs2');
  assert.equal(S.guessGame('Counter-Strike Casual'), 'cs2');
  assert.equal(S.guessGame('Overwatch 2 Team'), 'ow');
  assert.equal(S.guessGame('OW Casual'), 'ow');
  assert.equal(S.guessGame('Deadlock Squad'), 'deadlock');
  assert.equal(S.guessGame('Rocket Crew'), 'other');
  assert.equal(S.guessGame('Lollipop'), 'other');
});

test('semester names and deadlines', () => {
  const dec = Date.UTC(2026, 11, 10, 12);
  const feb = Date.UTC(2027, 1, 10, 12);
  assert.equal(S.nextSemesterName(dec), 'Spring 2027');
  assert.equal(S.nextSemesterName(feb), 'Autumn 2027');
  assert.ok(S.parseDeadline('7', dec) > dec + 6 * 86_400_000);
  assert.equal(S.parseDeadline('0', dec), null);
  assert.equal(S.parseDeadline('banana', dec), null);
  const d = S.parseDeadline('17.12', dec);
  assert.equal(new Date(d).toISOString().slice(0, 10), '2026-12-17');
  assert.equal(new Date(S.parseDeadline('5.1', dec)).getUTCFullYear(), 2027); // a date that has passed means next year
  assert.equal(S.parseDeadline('17.12.2025', dec), null); // in the past
});

test('counting skips people who left the team', () => {
  const t = { players: { a: { answer: 'stay' }, b: { answer: 'leave' }, c: { answer: null }, d: { answer: 'stay', gone: true } } };
  assert.deepEqual(S.countTeam(t), { stay: 1, leave: 1, unsure: 0, none: 1, total: 3 });
});

test('overview packs into messages that fit', () => {
  const { EmbedBuilder } = require('discord.js');
  const cards = Array.from({ length: 9 }, (_, k) => new EmbedBuilder().setTitle(`T${k}`).setDescription('x'.repeat(1500)));
  const packed = R.pack(cards);
  assert.ok(packed.length >= 3);
  for (const m of packed) assert.ok(m.length <= 6);
});

test('fake test players are recognised', () => {
  assert.ok(S.isFake(S.fakeId(3)));
  assert.ok(!S.isFake('300000000000000001'));
  assert.equal(S.who(S.fakeId(1), { name: 'Maja' }), 'Maja');
  assert.equal(S.who('123', { name: 'x' }), '<@123>');
});
