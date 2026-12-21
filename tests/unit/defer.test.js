const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { autoDefer } = require(path.join(__dirname, '..', '..', 'src', 'util', 'defer'));

const fake = () => {
  const calls = [];
  const i = { deferred: false, replied: false };
  i.reply = async (o) => { calls.push(['reply', o]); i.replied = true; };
  i.update = async (o) => { calls.push(['update', o]); i.replied = true; };
  i.deferReply = async (o) => { calls.push(['deferReply', o]); i.deferred = true; };
  i.deferUpdate = async () => { calls.push(['deferUpdate']); i.deferred = true; };
  i.editReply = async (o) => { calls.push(['editReply', o]); i.replied = true; };
  return { i, calls };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a fast click is untouched', async () => {
  const { i, calls } = fake();
  const stop = autoDefer(i, { after: 30 });
  await i.update({ content: 'x' }); stop(); await wait(50);
  assert.deepEqual(calls.map((c) => c[0]), ['update']);
});

test('a slow click says "thinking…" and the screen then edits that message', async () => {
  const { i, calls } = fake();
  const stop = autoDefer(i, { after: 20 });
  await wait(40);
  await i.update({ content: 'late', flags: 64 }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferReply', 'editReply']);
  assert.equal(calls[1][1].flags, undefined);
});

test('a handler that defers by itself after the automatic defer does not crash', async () => {
  const { i, calls } = fake();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.deferUpdate(); await i.deferReply({ flags: 64 }); await i.reply({ content: 'done' }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferReply', 'editReply']);
});
