// Spreadsheet exports (CSV that opens cleanly in Excel and Google Sheets) — 2.0.
//
// • UTF-8 with a byte-order mark and CRLF line ends, so Excel shows æ/ø/å correctly.
// • Formula injection is blocked: a cell that starts with = + - @ (or a tab / carriage return) gets a leading ' so the
//   spreadsheet shows it as text instead of running it. Applicants type their own names and notes, so this matters.
// • Exports are snapshots of the bot's data. The bot's data stays the only source of truth: nothing is ever read back.
const { AttachmentBuilder } = require('discord.js');

const RISKY = /^[=+\-@\t\r]/;
/** One cell, safe for spreadsheets. Numbers stay numbers. */
function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  let s = String(v).replace(/\r\n?/g, '\n');
  if (RISKY.test(s)) s = `'${s}`;
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** Rows (arrays) → CSV text with BOM. */
const toCsv = (rows) => `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
/** A safe file name: lower case, a–z, 0–9 and dashes. */
const fileName = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'export';
/** A Discord attachment. */
const attachment = (rows, name) => new AttachmentBuilder(Buffer.from(toCsv(rows), 'utf8'), { name: `${fileName(name)}.csv` });

module.exports = { cell, toCsv, fileName, attachment };
