const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const ui = require(path.join(__dirname, '..', '..', 'src', 'util', 'ui'));

test('small helpers', () => {
  assert.equal(ui.signed(5), '+5');
  assert.equal(ui.signed(-3), '-3');
  assert.equal(ui.num(12345.6), '12 346');
  assert.equal(ui.bar(5, 10, 4), '▰▰▱▱');
  assert.equal(ui.bar(50, 10, 3), '▰▰▰');
  assert.equal(ui.fit('abcdef', 4), 'abc…');
  assert.equal(ui.ts(1_700_000_000_000, 'R'), '<t:1700000000:R>');
  assert.equal(ui.ts(null), '—');
});

test('card: colour by kind, skips empty lines and fields, keeps Discord limits', () => {
  const e = ui.card({ title: 'x'.repeat(300), kind: 'money', lines: ['a', null, false, 'b'], fields: [{ name: 'n', value: '' }, { name: 'm', value: 'y'.repeat(2000) }], note: 'small' }).toJSON();
  assert.equal(e.color, ui.tone.money);
  assert.equal(e.title.length, 256);
  assert.equal(e.description, 'a\nb\n\n-# small');
  assert.equal(e.fields.length, 1);
  assert.equal(e.fields[0].value.length, 1024);
});

test('buttons: at most 5, disabled flag kept', () => {
  const row = ui.buttons([...Array(7).keys()].map((k) => [`id${k}`, `L${k}`, null, ui.ButtonStyle.Secondary, k === 1])).toJSON();
  assert.equal(row.components.length, 5);
  assert.equal(row.components[1].disabled, true);
});
