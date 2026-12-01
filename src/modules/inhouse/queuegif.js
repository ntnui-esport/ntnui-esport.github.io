// ─── 🎞️ Animated queue banner (League) ────────────────────────
// The League queue panel's banner: 6 champion splash arts a day, a new one every minute.
// Discord doesn't play animated GIFs in panels reliably (it shows the first frame), so the bot swaps a plain
// picture itself once a minute while the queue is open. Between swaps the picture is *kept* on every
// edit (no re-upload), so joining and leaving stay instant. If anything fails, the NTNUI banner shows.

const fs = require('fs');
const path = require('path');
const store = require('../../store');

const ASSETS = path.join(__dirname, '..', '..', '..', 'assets');
const FONTS = ['Poppins-Bold.ttf', 'Poppins-Medium.ttf'].map((f) => path.join(ASSETS, 'fonts', f)).filter((f) => fs.existsSync(f));
const DIR = () => path.join(path.dirname(store.FILE), 'banners');
const W = 600; const H = 240;
const CHAMPS = 6; const SLOT_MS = 60_000; const SCALE = 1.5; // drawn at 900 px wide: sharp in Discord, still a small upload
const NAME = 'queue-lol.png';

let current = null; // { day, gifs: [Buffer], names: [string] } — one picture per champion
let building = null;
let failedUntil = 0; // after a failed try, wait a while before trying again
let source = null; // tests can swap where the art comes from

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo' }).format(new Date()); // 2026-11-27
const logo = (() => { const f = path.join(ASSETS, 'ntnui-logo.png'); return fs.existsSync(f) ? fs.readFileSync(f).toString('base64') : null; })();

async function splash(id) {
  if (source) return source(id);
  try {
    const res = await fetch(`https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(id)}_0.jpg`, { signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return null;
    return Buffer.from(await res.arrayBuffer()).toString('base64');
  } catch { return null; }
}

/** One frame: champion A, champion B fading in on top (t = 0…1), and the NTNUI overlay. */
function frameSvg(a, b, t) {
  const art = (c, op) => `<image href="data:image/jpeg;base64,${c.img}" x="0" y="-62" width="${W}" height="${Math.round(W * 717 / 1215)}" preserveAspectRatio="xMidYMid slice" opacity="${op}"/>`;
  const name = (c, op) => `<text x="26" y="${H - 30}" font-family="Poppins" font-weight="700" font-size="44" fill="#ffffff" opacity="${op}" letter-spacing="1">${esc(c.name.toUpperCase())}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
<linearGradient id="l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#07040d" stop-opacity="0.92"/><stop offset="0.55" stop-color="#07040d" stop-opacity="0.15"/><stop offset="1" stop-color="#07040d" stop-opacity="0"/></linearGradient>
<linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="#1a0b33" stop-opacity="0"/><stop offset="1" stop-color="#12071f" stop-opacity="0.9"/></linearGradient>
</defs>
<rect width="${W}" height="${H}" fill="#0b0712"/>
${art(a, 1)}${b && t > 0 ? art(b, t) : ''}
<rect width="${W}" height="${H}" fill="#5b2a9e" opacity="0.18"/>
<rect width="${W}" height="${H}" fill="url(#l)"/><rect width="${W}" height="${H}" fill="url(#b)"/>
${logo ? `<image href="data:image/png;base64,${logo}" x="22" y="20" width="34" height="34"/>` : ''}
<text x="${logo ? 64 : 24}" y="43" font-family="Poppins" font-weight="700" font-size="17" fill="#ffffff" letter-spacing="2">NTNUI E-SPORT</text>
<text x="27" y="${H - 84}" font-family="Poppins" font-weight="700" font-size="13" fill="#F28BE6" letter-spacing="3">LEAGUE OF LEGENDS INHOUSE</text>
${name(a, b ? Math.max(0, 1 - 2 * t) : 1)}${b && t > 0.5 ? name(b, 2 * t - 1) : ''}
<rect x="27" y="${H - 22}" width="56" height="4" rx="2" fill="#E05AD0"/>
</svg>`;
}

async function build() {
  let Resvg;
  try { ({ Resvg } = require('@resvg/resvg-js')); } catch { return null; }
  if (!FONTS.length) return null;
  const draft = require('./draft');
  const data = draft._data() ?? await draft.warm().then(() => draft._data()).catch(() => null);
  const list = data?.list ?? [];
  if (list.length < CHAMPS) return null;
  // the day's champions: random, but the same all day (so a restart doesn't reshuffle them)
  const key = today();
  let seed = [...key].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pool = [...list]; const picks = [];
  while (picks.length < CHAMPS + 4 && pool.length) picks.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  const champs = [];
  for (const c of picks) { if (champs.length >= CHAMPS) break; const img = await splash(c.id); if (img) champs.push({ name: c.name, img }); }
  if (champs.length < 2) return null;

  const gifs = champs.map((c) => new Resvg(frameSvg(c, null, 0), { fitTo: { mode: 'width', value: W * SCALE }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'Poppins' } }).render().asPng());
  try {
    fs.mkdirSync(DIR(), { recursive: true });
    gifs.forEach((g, k) => fs.writeFileSync(path.join(DIR(), `lol-${key}-${k}-${champs[k].name.replace(/[^\w]/g, '')}.png`), g));
    for (const f of fs.readdirSync(DIR())) if (f.startsWith('lol-') && (!f.startsWith(`lol-${key}-`) || f.endsWith('.gif'))) fs.unlinkSync(path.join(DIR(), f));
  } catch { /* fine, just not saved */ }
  return { day: key, gifs, names: champs.map((c) => c.name) };
}

/**
 * The banner to show right now: { key, buf } (key changes every minute), or null (→ normal banner).
 * Never waits: if today's set isn't ready, it's made in the background and `onReady` is called once it is.
 */
function get(onReady) {
  const day = today();
  if (current?.day !== day) { // after a restart: today's set may already be on disk
    try {
      const files = fs.existsSync(DIR()) ? fs.readdirSync(DIR()).filter((f) => f.startsWith(`lol-${day}-`) && f.endsWith('.png')).sort() : [];
      if (files.length >= 2) current = { day, gifs: files.map((f) => fs.readFileSync(path.join(DIR(), f))), names: files.map((f) => f.split('-').pop().replace('.png', '')) };
    } catch { /* make a new set */ }
  }
  if (current?.day !== day && !building && Date.now() > failedUntil) {
    building = build().then((r) => { if (r) { current = r; onReady?.(); } else failedUntil = Date.now() + 30 * 60_000; })
      .catch((err) => { failedUntil = Date.now() + 30 * 60_000; console.warn('[queuegif]', err.message); }).finally(() => { building = null; });
  }
  if (!current) return null;
  const k = Math.floor(Date.now() / SLOT_MS) % current.gifs.length;
  return { key: `${current.day}:${k}`, buf: current.gifs[k], name: current.names?.[k] ?? '' }; // (yesterday's set keeps showing until today's is ready)
}

module.exports = { get, NAME, _build: build, _setSource: (fn) => { source = fn; current = null; } };
