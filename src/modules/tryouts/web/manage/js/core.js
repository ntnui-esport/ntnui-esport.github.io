/* NTNUI E-Sport · Tryout Manager dashboard · core: DOM helper, icons, time and small helpers
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ── tiny DOM helper ─────────────────────────────────────────
// Special props: class (string or list), style (CSSOM: the CSP blocks style attributes), on<event>, tip (tooltip),
// w (a WRITE button: disabled while offline; while its click's promise runs it stays disabled, so a second press
// can't send the same change again).
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'w') continue;
    else if (k === 'tip') { el.title = String(v); if (!el.hasAttribute('aria-label') && !props['aria-label'] && tag === 'button' && !kids.some((x) => typeof x === 'string' && x.trim())) el.setAttribute('aria-label', String(v)); }
    else if (k.startsWith('on') && typeof v === 'function') {
      const ev = k.slice(2).toLowerCase();
      if (ev === 'click' && props.w) {
        el.addEventListener('click', (e) => {
          if (el.disabled) return;
          const r = v(e);
          if (r && typeof r.then === 'function') { el.disabled = true; el.classList.add('working'); r.finally(() => { el.disabled = false; el.classList.remove('working'); }); }
        });
      } else el.addEventListener(ev, v);
    } else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden' || k === 'open') el[k] = Boolean(v);
    else if (k === 'html') throw new Error('no html');
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  if (props?.w && typeof writeBlocked === 'function') { const why = writeBlocked(); if (why) { el.disabled = true; el.title = why; } }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false || k === true) continue;
    if (Array.isArray(k)) add(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
const $ = (sel, root = document) => root.querySelector(sel);
const svgNS = 'http://www.w3.org/2000/svg';
// Line icons (24×24, drawn for this dashboard). Replace emojis everywhere in the interface.
const ICONS = {
  overview: 'M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z',
  apps: 'M4 6h16M4 12h16M4 18h10',
  sessions: 'M7 3v3m10-3v3M4 8h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1z',
  games: 'M6 11h4M8 9v4m7-1h.01M18 10h.01M7 6h10a5 5 0 015 5v1a4 4 0 01-7 2.6L14 14h-4l-1 .6A4 4 0 012 12v-1a5 5 0 015-5z',
  evals: 'M9 5h6M9 3h6v4H9zM6 5H5a1 1 0 00-1 1v14a1 1 0 001 1h14a1 1 0 001-1V6a1 1 0 00-1-1h-1M8 12h8M8 16h5',
  teams: 'M17 20v-2a4 4 0 00-3-3.9M7 20v-2a4 4 0 013-3.9M12 11a3 3 0 100-6 3 3 0 000 6zm6 1a2.5 2.5 0 100-5M6 12a2.5 2.5 0 110-5',
  announce: 'M3 11v2a1 1 0 001 1h2l5 4V6L6 10H4a1 1 0 00-1 1zm13-3a5 5 0 010 8m3-11a9 9 0 010 14',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zm7.4-3a7.4 7.4 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 00-2-1.2L14.5 3h-5l-.4 2.6a7.6 7.6 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 000 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 002 1.2l.4 2.6h5l.4-2.6a7.6 7.6 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z',
  admin: 'M12 3l8 3v6c0 4.4-3.4 8.4-8 9-4.6-.6-8-4.6-8-9V6zm-3 9l2 2 4-4',
  pin: 'M9 4h6l-1 5 3 3H7l3-3zM12 12v8',
  mail: 'M4 6h16v12H4zm0 0l8 7 8-7',
  bell: 'M6 16V11a6 6 0 1112 0v5l2 2H4zm4 3a2 2 0 004 0',
  wrench: 'M14.5 6.5a4 4 0 005 5L13 18a2.1 2.1 0 01-3-3zM6 21l4-4',
  volume: 'M4 10v4h3l5 4V6L7 10zm11-1a4 4 0 010 6',
  check: 'M5 12l5 5 9-10',
  x: 'M6 6l12 12M18 6L6 18',
  alert: 'M12 4l9 16H3zm0 6v4m0 3h.01',
  plus: 'M12 5v14M5 12h14',
  copy: 'M8 8h11v11H8zM5 16V5h11',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  redo: 'M15 14l5-5-5-5m5 5H10a6 6 0 000 12h3',
  swap: 'M7 7h13l-4-4m4 14H4l4 4',
  play: 'M7 5l12 7-12 7z',
  stop: 'M6 6h12v12H6z',
  clock: 'M12 7v5l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zm-7 9a7 7 0 0114 0',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zm-6 9a6 6 0 0112 0m3-9a3 3 0 100-6m1 9a5 5 0 013 6',
  link: 'M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1m-2 4a4 4 0 00-6 0l-3 3a4 4 0 006 6l1-1',
  external: 'M14 4h6v6m0-6l-9 9M18 14v5H5V6h5',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  columns: 'M4 5h16v14H4zm6 0v14m4-14v14',
  star: 'M12 4l2.5 5 5.5.8-4 3.9.9 5.5L12 16.6 7.1 19.2 8 13.7 4 9.8 9.5 9z',
  download: 'M12 4v11m-5-5l5 5 5-5M5 20h14',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zm5-2l5 5',
  chevL: 'M15 6l-6 6 6 6', chevR: 'M9 6l6 6-6 6', chevD: 'M6 9l6 6 6-6', chevU: 'M6 15l6-6 6 6',
  menu: 'M4 7h16M4 12h16M4 17h16',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4m-4-4h11',
  flag: 'M5 21V4h11l-2 4 2 4H5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zm10 3a3 3 0 100-6 3 3 0 000 6z',
  edit: 'M4 20h4L19 9l-4-4L4 16zm9-13l4 4',
  trash: 'M5 7h14M10 7V4h4v3m-7 0l1 13h8l1-13',
  trophy: 'M8 4h8v5a4 4 0 01-8 0zm0 2H5a3 3 0 003 4m8-4h3a3 3 0 01-3 4m-4 3v4m-4 3h8',
  handshake: 'M3 12l4-4 4 2 3-2 3 1 4 3-5 5-3-2-2 2-3-2zm6 1l3 3',
  calendar: 'M7 3v3m10-3v3M4 8h16M5 5h14v15H5zm3 7h3v3H8z',
  sparkle: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 15l1 2 2 1-2 1-1 2-1-2-2-1 2-1z',
  coffee: 'M5 9h11v5a5 5 0 01-5 5h-1a5 5 0 01-5-5zm11 1h2a2 2 0 010 4h-2M8 3v3m4-3v3',
  msg: 'M4 5h16v11H9l-5 4z',
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 5v6h-6',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  grid: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
  crown: 'M4 18h16l1-11-5 4-4-6-4 6-5-4z',
  lock: 'M6 11h12v9H6zm3 0V8a3 3 0 016 0v3',
  info: 'M12 21a9 9 0 100-18 9 9 0 000 18zm0-5v-5m0-3h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  arrowR: 'M5 12h14m-5-5l5 5-5 5',
  arrowL: 'M19 12H5m5-5l-5 5 5 5',
  timer: 'M10 2h4m-2 6v5l3 2m6 0a9 9 0 11-18 0 9 9 0 0118 0z',
  standby: 'M12 3a9 9 0 100 18 9 9 0 000-18zm-3 6v6m6-6v6',
  shield: 'M12 3l8 3v6c0 4.4-3.4 8.4-8 9-4.6-.6-8-4.6-8-9V6z',
  compare: 'M8 4v16M16 4v16M4 8h4m8 0h4M4 16h4m8 0h4',
  sub: 'M7 7h10v10H7zm-3 3v-6h6',
  door: 'M6 3h10v18H6zm7 9h.01',
};
function icon(name, cls = null) {
  const s = document.createElementNS(svgNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', ['ic', cls].filter(Boolean).join(' '));
  const p = document.createElementNS(svgNS, 'path'); p.setAttribute('d', ICONS[name] ?? ICONS.info); s.appendChild(p);
  return s;
}
const ASSET = '/manage/tryouts/assets/';
const GAME_IMG = { lol: 'game-lol.png', val: 'game-val.png', ow: 'game-ow.png' };
const GAME_TAG = { cs2: 'CS2', deadlock: 'DL', lol: 'LoL', val: 'VAL', ow: 'OW' };
/** The game's own logo where the bot has one (LoL, Valorant, Overwatch), else a small lettered badge. */
function gameIcon(game, size = 18) {
  return GAME_IMG[game] ? h('img', { class: 'gicon', src: ASSET + GAME_IMG[game], alt: '', width: size, height: size })
    : h('span', { class: 'gicon txt', 'aria-hidden': 'true', style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px` }, GAME_TAG[game] ?? '?');
}
const LOL_ROLES = ['top', 'jungle', 'mid', 'adc', 'support', 'fill'];
/** League of Legends positions use the bot's role icons; other games get none (their roles are shown as text). */
function roleIcon(game, role, size = 16) {
  if (game !== 'lol' || !LOL_ROLES.includes(role)) return null;
  return h('img', { class: 'ricon', src: `${ASSET}role-${role}.png`, alt: '', width: size, height: size });
}
/**
 * Empty screens: a small icon, what this page is for, the next step as a button, and (optional) how it works.
 * steps: short lines shown as a numbered list so a first-time manager knows what to do.
 */
function emptyState({ ic, title, text, actions = null, steps = null, extra = null }) {
  return h('div', { class: 'card empty' },
    h('div', { class: 'eicon' }, icon(ic)),
    h('h2', null, title), text ? h('p', null, text) : null,
    actions ? h('div', { class: 'toolbar center' }, actions) : null,
    steps ? h('ol', { class: 'esteps' }, steps.map((x) => h('li', null, x))) : null,
    extra);
}
/** A button with an icon and a label. */
const ib = (ic, label) => [icon(ic), label ? h('span', null, label) : null];

// ── time (always shown in Norwegian time, like the bot) ──────
const TZ = 'Europe/Oslo';
const fmt = {
  dt: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
  d: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }),
  t: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }),
};
const when = (ms) => (ms ? fmt.dt.format(new Date(ms)) : '—');
const day = (ms) => (ms ? fmt.d.format(new Date(ms)) : '—');
const clock = (ms) => (ms ? fmt.t.format(new Date(ms)) : '—');
/** "12 min", "1 h 05 min" (for timers). */
function dur(ms) {
  if (ms == null || ms < 0) return '—';
  const m = Math.floor(ms / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
function ago(ms) {
  if (!ms) return '—';
  const d = Date.now() - ms; const a = Math.abs(d);
  const u = a < 60_000 ? 'just now' : a < 3_600_000 ? `${Math.round(a / 60_000)} min` : a < 86_400_000 ? `${Math.round(a / 3_600_000)} h` : `${Math.round(a / 86_400_000)} d`;
  return u === 'just now' ? u : d >= 0 ? `${u} ago` : `in ${u}`;
}
function tzOffset(ms) { // Oslo offset from UTC (ms) at this moment
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
/** "2027-01-16T19:00" (Oslo) → ms */
function osloToMs(v) {
  const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let ms = guess - tzOffset(guess);
  ms = guess - tzOffset(ms);
  return ms;
}
function msToOslo(ms) {
  if (!ms) return '';
  const d = new Date(ms + tzOffset(ms));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A round's name without the game in front when the name already starts with it ("League of Legends - Spring 2027" → "Spring 2027"). */
function shortRound(name, ...games) {
  let n = String(name ?? '');
  for (const g of games.filter(Boolean)) { const re = new RegExp(`^${String(g).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-–·:|]?\\s*`, 'i'); if (re.test(n) && n.replace(re, '').trim()) { n = n.replace(re, ''); break; } }
  return n;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pad2 = (n) => String(n).padStart(2, '0');
const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
