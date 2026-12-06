// ─── 🖼️ aktivHverdag event covers ───────────────────────────
// A branded 1600×640 cover for every aktivHverdag Discord event (Discord shows it at 800×320, the club website
// gets it through the event's image). Game art in the background, "aktivHverdag", the game, date and time on top.
//
// Where the art comes from, in order:
//   1. A picture the board uploaded for that game (kept in data/covers/, reused every time the game comes up)
//   2. Official art for games the bot already knows: League (champion splash), Valorant & Overwatch (map art)
//   3. Nothing → the purple NTNUI aktivHverdag background

const fs = require('fs');
const path = require('path');
const { DateTime } = require('luxon');
const store = require('../store');
const { TZ } = require('../util/time');

const ASSETS = path.join(__dirname, '..', '..', 'assets');
const FONTS = ['Poppins-Bold.ttf', 'Poppins-Medium.ttf'].map((f) => path.join(ASSETS, 'fonts', f)).filter((f) => fs.existsSync(f));
const COVERS = path.join(path.dirname(store.FILE), 'covers');
const W = 1600;
const H = 640;

/** "League of Legends!" → "league-of-legends" (how a game's picture is stored). */
const slug = (game) => String(game ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'game';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── Pictures the board uploaded ─────────────────────────────
const pics = (gid) => (store.guild(gid).aktiv.pictures ??= {});
const picFile = (gid, game) => { const p = pics(gid)[slug(game)]; return p ? path.join(COVERS, p.file) : null; };
/** Version stamp for a game's picture, so events refresh when the board changes it. */
const picVersion = (gid, game) => pics(gid)[slug(game)]?.at ?? 0;

async function savePicture(gid, game, url) {
  const res = await require('../util/http').request(url, { service: 'pictures', timeoutMs: 15_000, retries: 1, parse: 'buffer' });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status ? `HTTP ${res.status}` : 'no answer'})`);
  const type = res.type ?? '';
  if (!/image\/(png|jpe?g|webp)/.test(type)) throw new Error('that file isn\'t a PNG, JPG or WebP picture');
  const buf = res.body;
  if (buf.length > 8 * 1024 * 1024) throw new Error('the picture is bigger than 8 MB');
  fs.mkdirSync(COVERS, { recursive: true });
  const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg';
  const file = `${gid}-${slug(game)}.${ext}`;
  for (const old of fs.readdirSync(COVERS)) if (old.startsWith(`${gid}-${slug(game)}.`)) fs.rmSync(path.join(COVERS, old), { force: true });
  fs.writeFileSync(path.join(COVERS, file), buf);
  pics(gid)[slug(game)] = { file, game, at: Date.now() };
  store.save();
}
function removePicture(gid, game) {
  const f = picFile(gid, game);
  if (f) fs.rmSync(f, { force: true });
  delete pics(gid)[slug(game)];
  store.save();
}
const listPictures = (gid) => Object.values(pics(gid));

// ── Built-in art for games the bot knows ────────────────────
const KNOWN = [
  { re: /league of legends|^\s*(lol|league)\s*$/i, kind: 'lol' }, // not "Rocket League"
  { re: /valorant|^\s*val\s*$/i, kind: 'val' },
  { re: /overwatch|^\s*ow2?\s*$/i, kind: 'ow' },
];
const pick = (list, seed) => list[Math.abs([...String(seed)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % list.length];
async function builtInArt(game, seed) {
  const k = KNOWN.find((x) => x.re.test(game ?? ''))?.kind;
  if (!k) return null;
  try {
    if (k === 'lol') {
      const D = require('./inhouse/draft');
      const data = D._data() ?? await D.warm();
      const c = data?.list?.length ? pick(data.list, seed) : null;
      return c ? `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${encodeURIComponent(c.id)}_0.jpg` : null;
    }
    const MAPS = require('./inhouse/maps');
    await MAPS.warm(k);
    const all = MAPS.allMaps(k);
    return all.length ? MAPS.mapInfo(k, pick(all, seed)).image : null;
  } catch { return null; }
}
const artCache = new Map(); // url → base64 (keeps the last few)
async function fetchB64(url) {
  if (artCache.has(url)) return artCache.get(url);
  const buf = await require('../util/http').getBuffer(url, { service: 'pictures', timeoutMs: 15_000 });
  if (!buf) return null;
  const b64 = buf.toString('base64');
  artCache.set(url, b64);
  if (artCache.size > 12) artCache.delete(artCache.keys().next().value);
  return b64;
}
async function artFor(gid, game, seed) {
  const f = game && picFile(gid, game);
  if (f && fs.existsSync(f)) {
    const ext = path.extname(f).slice(1);
    return { b64: fs.readFileSync(f).toString('base64'), mime: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' };
  }
  const url = await builtInArt(game, seed);
  const b64 = url ? await fetchB64(url).catch(() => null) : null;
  return b64 ? { b64, mime: url.endsWith('.png') ? 'image/png' : 'image/jpeg' } : null;
}

// ── The cover ──────────────────────────────────────────────
/** Shrink a title's font size until it fits the width (rough Poppins Bold width ≈ 0.62 em per character). */
function fit(text, max, width) {
  let size = max;
  while (size > 44 && text.length * size * 0.62 > width) size -= 4;
  return size;
}

/**
 * @param {{ gid, game?, team, start (ms), minutes, location, seed }} o
 * @returns {Promise<Buffer|null>} PNG
 */
async function render(o) {
  let Resvg;
  try { ({ Resvg } = require('@resvg/resvg-js')); } catch { return null; }
  const art = await artFor(o.gid, o.game, o.seed ?? o.start);
  const logoFile = path.join(ASSETS, 'ntnui-logo.png');
  const logo = fs.existsSync(logoFile) ? fs.readFileSync(logoFile).toString('base64') : null;
  const when = DateTime.fromMillis(o.start, { zone: TZ }).setLocale('en-GB');
  const end = when.plus({ minutes: o.minutes ?? 90 });
  const title = (o.game ?? 'Game to be announced').toUpperCase();
  const size = fit(title, 120, 1020);
  const dateLine = `${when.toFormat('cccc d LLLL').toUpperCase()}  ·  ${when.toFormat('HH:mm')}–${end.toFormat('HH:mm')}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a1550"/><stop offset=".55" stop-color="#130a26"/><stop offset="1" stop-color="#07050c"/></linearGradient>
  <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0d0718" stop-opacity=".96"/><stop offset=".48" stop-color="#140a28" stop-opacity=".78"/><stop offset="1" stop-color="#1c0f33" stop-opacity=".15"/></linearGradient>
  <linearGradient id="bottom" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#07050c" stop-opacity="0"/><stop offset="1" stop-color="#07050c" stop-opacity=".75"/></linearGradient>
  <radialGradient id="glow" cx=".18" cy=".1" r=".7"><stop offset="0" stop-color="#8b3eff" stop-opacity=".45"/><stop offset="1" stop-color="#8b3eff" stop-opacity="0"/></radialGradient>
  <clipPath id="lc"><rect x="${W - 150}" y="40" width="110" height="110" rx="22"/></clipPath>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
${art ? `<image href="data:${art.mime};base64,${art.b64}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>` : `<circle cx="1300" cy="260" r="330" fill="#8b3eff" opacity=".10"/><circle cx="1420" cy="520" r="210" fill="#c084fc" opacity=".08"/>`}
<rect width="${W}" height="${H}" fill="url(#fade)"/>
<rect width="${W}" height="${H}" fill="url(#bottom)"/>
<rect width="${W}" height="${H}" fill="url(#glow)"/>
<rect x="80" y="92" width="8" height="${size + 230}" rx="4" fill="#a78bfa"/>
<text x="116" y="128" font-family="Poppins" font-weight="500" font-size="30" letter-spacing="7" fill="#c4b5fd">NTNUI E-SPORT  ·  AKTIVHVERDAG</text>
<text x="112" y="${150 + size}" font-family="Poppins" font-weight="700" font-size="${size}" fill="#ffffff" letter-spacing="2">${esc(title)}</text>
<text x="116" y="${220 + size}" font-family="Poppins" font-weight="700" font-size="38" fill="#f3e8ff" letter-spacing="3">${esc(dateLine)}</text>
<text x="116" y="${272 + size}" font-family="Poppins" font-weight="500" font-size="30" fill="#c9bfe0">${esc(o.location ?? '')}</text>
<rect x="116" y="${H - 116}" width="430" height="58" rx="29" fill="#a78bfa"/>
<text x="331" y="${H - 77}" text-anchor="middle" font-family="Poppins" font-weight="700" font-size="25" letter-spacing="3" fill="#1c0f33">FREE · OPEN FOR EVERYONE</text>
<text x="${W - 80}" y="${H - 76}" text-anchor="end" font-family="Poppins" font-weight="500" font-size="28" fill="#d8cdf0">Hosted by ${esc(o.team ?? 'NTNUI E-Sport')}</text>
${logo ? `<image href="data:image/png;base64,${logo}" x="${W - 150}" y="40" width="110" height="110" clip-path="url(#lc)"/>` : ''}
</svg>`;
  try {
    return new Resvg(svg, { fitTo: { mode: 'width', value: W }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'Poppins' } }).render().asPng();
  } catch (err) { console.warn('[aktivcover]', err.message); return null; }
}

module.exports = { render, savePicture, removePicture, listPictures, picVersion, slug, KNOWN };
