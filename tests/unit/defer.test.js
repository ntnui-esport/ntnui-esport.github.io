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

// ── 2.1: buttons/menus are acknowledged with deferUpdate; forms are never pre-empted ──
const fakeClick = ({ privateSource = false } = {}) => {
  const { i, calls } = fake();
  i.isButton = () => true;
  i.isChatInputCommand = () => false;
  i.message = { flags: { has: (f) => privateSource && f === 64 } };
  i.followUp = async (o) => { calls.push(['followUp', o]); return { id: `f${calls.length}` }; };
  i.showModal = async (m) => { calls.push(['showModal', m]); i.replied = true; };
  return { i, calls };
};

test('slow button on a PUBLIC panel: deferUpdate, then a private reply never overwrites the panel', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.reply({ content: 'only you', flags: 64 }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferUpdate', 'followUp']);
  assert.equal(calls[1][1].flags & 64, 64);
});

test('slow button: U.show-style editReply on a public panel becomes a new private message', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.editReply({ content: 'dashboard', flags: 64 });
  await i.editReply({ content: 'dashboard v2' }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferUpdate', 'followUp', 'editReply']);
  assert.equal(calls[1][1].flags & 64, 64);
  assert.equal(calls[2][1].message, 'f2', 'the second edit changes the private follow-up, not the panel');
});

test('slow button on a public panel that asks for update() edits the public message (for everyone)', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.update({ content: 'queue: 5 players' }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferUpdate', 'editReply']);
  assert.equal(calls[1][1].message, undefined);
});

test('slow button on a PRIVATE screen updates that screen in place', async () => {
  const { i, calls } = fakeClick({ privateSource: true });
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.editReply({ content: 'next screen', flags: 64 }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferUpdate', 'editReply']);
  assert.equal(calls[1][1].flags, undefined, 'private flag dropped for the edit');
});

test('handler deferReply after the automatic deferUpdate: later editReply goes to a new private message', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.deferReply({ flags: 64 });
  await i.editReply({ content: 'result' }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferUpdate', 'followUp']);
  assert.equal(calls[1][1].flags & 64, 64);
});

test('the Components V2 flag survives the translation', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.editReply({ components: [], flags: (1 << 15) | 64 }); stop();
  assert.equal(calls[1][1].flags, (1 << 15) | 64);
});

test('a form opened in time is never pre-empted, even when the handler keeps working after it', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 20 });
  await wait(5);
  await i.showModal({ id: 'form' });
  await wait(40); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['showModal']);
});

test('a form requested after the automatic acknowledgement: private "press again" note, no crash', async () => {
  const { i, calls } = fakeClick();
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.showModal({ id: 'form' }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferUpdate', 'followUp']);
  assert.match(calls[1][1].content, /press the button again/i);
});

test('race: handler starts replying before the timer fires → no second acknowledgement', async () => {
  const { i, calls } = fakeClick();
  i.update = async (o) => { calls.push(['update', o]); await wait(30); i.replied = true; };
  const stop = autoDefer(i, { after: 10 });
  await i.update({ content: 'slow network' }); await wait(20); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['update']);
});

test('a slash command still gets a private "thinking…" and later answers edit it', async () => {
  const { i, calls } = fake();
  i.isChatInputCommand = () => true;
  const stop = autoDefer(i, { after: 10 });
  await wait(30);
  await i.reply({ content: 'done', flags: 64 }); stop();
  assert.deepEqual(calls.map((c) => c[0]), ['deferReply', 'editReply']);
  assert.equal(calls[0][1].flags, 64);
});
