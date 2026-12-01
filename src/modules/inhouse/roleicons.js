// Official Overwatch role icons (Tank / Damage / Support) as custom emojis.
// Blizzard only publishes them as SVG, and Discord emojis must be PNG, so on start-up the bot:
//   1. asks OverFast (free Overwatch API) where the official icons are,
//   2. downloads the SVGs, turns them into 128×128 PNGs (white, for dark mode),
//   3. saves them as assets/emojis/ow_tank.png etc. — then the normal emoji sync uploads them.
// Only happens once (the files stay). If anything fails, the normal emojis (🛡️ 💥 ➕) are used.

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', '..', 'assets', 'emojis');
const ROLE_FILE = { tank: 'ow_tank.png', damage: 'ow_dps.png', support: 'ow_support.png' };
// Official icon addresses (from OverFast's /roles) — used if OverFast itself is down
const FALLBACK = {
  tank: 'https://blz-contentstack-images.akamaized.net/v3/assets/blt2477dcaf4ebd440c/bltf0889daa1ef606db/6504cff74d2a764cb7973991/Tank.svg',
  damage: 'https://blz-contentstack-images.akamaized.net/v3/assets/blt2477dcaf4ebd440c/blt05d482c88096959a/6504cff7d9caa1285f64b6bd/Damage.svg',
  support: 'https://blz-contentstack-images.akamaized.net/v3/assets/blt2477dcaf4ebd440c/blt3ccd5df488163b33/6504cff7fc2ae4d7c50445c4/Support.svg',
};

async function get(url, type = 'text') {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'NTNUI-Esport-Inhouse-Bot' } });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${url}`);
  return type === 'json' ? res.json() : res.text();
}

/** SVG → white 128×128 PNG (transparent background). */
function toPng(svg) {
  const { Resvg } = require('@resvg/resvg-js');
  const { PNG } = require('pngjs');
  const clean = svg.replace(/currentColor/g, '#ffffff');
  const raw = new Resvg(clean, { fitTo: { mode: 'height', value: 128 }, background: 'rgba(0,0,0,0)' }).render().asPng();
  // Make every visible pixel white (keeps the shape's soft edges) so it shows up on Discord's dark theme
  const img = PNG.sync.read(raw);
  for (let k = 0; k < img.data.length; k += 4) {
    if (img.data[k + 3] > 0) { img.data[k] = 255; img.data[k + 1] = 255; img.data[k + 2] = 255; }
  }
  // Centre it on a square canvas (Discord stretches non-square emojis)
  const size = Math.max(img.width, img.height);
  if (img.width === img.height) return PNG.sync.write(img);
  const sq = new PNG({ width: size, height: size });
  const ox = Math.floor((size - img.width) / 2); const oy = Math.floor((size - img.height) / 2);
  PNG.bitblt(img, sq, 0, 0, img.width, img.height, ox, oy);
  return PNG.sync.write(sq);
}

async function prepare() {
  const missing = Object.entries(ROLE_FILE).filter(([, f]) => !fs.existsSync(path.join(DIR, f)));
  if (!missing.length) return;
  try { require.resolve('@resvg/resvg-js'); require.resolve('pngjs'); } catch {
    console.warn('[emojis] Overwatch role icons skipped — run `npm install` so @resvg/resvg-js and pngjs are installed');
    return;
  }
  let urls = { ...FALLBACK };
  try {
    const roles = await get('https://overfast-api.tekrop.fr/roles', 'json');
    for (const r of roles ?? []) if (r?.key && r?.icon) urls[r.key] = r.icon;
  } catch { /* use the fallback addresses */ }
  fs.mkdirSync(DIR, { recursive: true });
  for (const [key, file] of missing) {
    try {
      fs.writeFileSync(path.join(DIR, file), toPng(await get(urls[key])));
      console.log(`[emojis] downloaded the official Overwatch ${key} icon`);
    } catch (err) {
      console.warn(`[emojis] couldn't get the Overwatch ${key} icon (${err.message}) — using the normal emoji`);
    }
  }
}

module.exports = { prepare, toPng };
