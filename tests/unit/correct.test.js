const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { streakFrom } = require(path.join(__dirname, '..', '..', 'src', 'modules', 'inhouse', 'correct'));

const R = (...w) => w.map((won, k) => ({ id: k, won }));

test('streak is counted from the newest game', () => {
  assert.equal(streakFrom(R(true, true, false), 0), 2);
  assert.equal(streakFrom(R(false, true), 0), -1);
  assert.equal(streakFrom([], 5), 0);
});

test('when every remembered game agrees, a longer old streak in the same direction is kept', () => {
  assert.equal(streakFrom(R(true, true, true), 7), 7);
  assert.equal(streakFrom(R(true, true, true), -4), 3);
  assert.equal(streakFrom(R(false, false), -6), -6);
});
