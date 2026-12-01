const { DateTime } = require('luxon');

const TZ = process.env.TIMEZONE || 'Europe/Oslo';

const FORMATS = [
  'yyyy-MM-dd HH:mm',
  'yyyy-MM-dd H:mm',
  'dd.MM.yyyy HH:mm',
  'd.M.yyyy H:mm',
  'dd/MM/yyyy HH:mm',
  'd/M/yyyy H:mm',
];

/** Parse "2026-11-10 19:00" or "10.11.2026 19:00" in the server time zone → ms timestamp, or null. */
function parseWhen(input) {
  const s = String(input).trim().replace(/\s+/g, ' ');
  if (/^\d{10}$/.test(s)) return Number(s) * 1000; // raw unix seconds
  for (const f of FORMATS) {
    const dt = DateTime.fromFormat(s, f, { zone: TZ });
    if (dt.isValid) return dt.toMillis();
  }
  return null;
}

const UNIT = { d: 86_400_000, h: 3_600_000, m: 60_000 };

/** "1d,1h,10m" → [86400000, 3600000, 600000] (sorted, biggest first), or null if invalid. */
function parseOffsets(input) {
  const parts = String(input).toLowerCase().split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out = [];
  for (const p of parts) {
    const m = p.match(/^(\d+)\s*([dhm])$/);
    if (!m) return null;
    out.push(Number(m[1]) * UNIT[m[2]]);
  }
  return [...new Set(out)].sort((a, b) => b - a);
}

function humanOffset(ms) {
  if (ms === 0) return 'at start';
  const d = Math.floor(ms / UNIT.d);
  const h = Math.floor((ms % UNIT.d) / UNIT.h);
  const m = Math.floor((ms % UNIT.h) / UNIT.m);
  const bits = [];
  if (d) bits.push(`${d} day${d > 1 ? 's' : ''}`);
  if (h) bits.push(`${h} hour${h > 1 ? 's' : ''}`);
  if (m) bits.push(`${m} minute${m > 1 ? 's' : ''}`);
  return bits.join(' ');
}

/** Discord dynamic timestamp — shows in each reader's own time zone. */
const ts = (ms, style = 'F') => `<t:${Math.floor(ms / 1000)}:${style}>`;

function addInterval(ms, repeat) {
  const dt = DateTime.fromMillis(ms, { zone: TZ });
  if (repeat === 'daily') return dt.plus({ days: 1 }).toMillis();
  if (repeat === 'weekly') return dt.plus({ weeks: 1 }).toMillis();
  return ms;
}

module.exports = { TZ, parseWhen, parseOffsets, humanOffset, ts, addInterval };
