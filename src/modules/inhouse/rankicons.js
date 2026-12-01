// ─── 🏅 Rank emblems next to players ─────────────────────────
// On start-up the bot fetches the official rank emblems and uploads them once as its own emojis
// (named rk2_lol_gold, rk2_val_diamond, …; trimmed so every emblem is the same visual size), then shows them next to each player in match lobbies.
//   • League:   Community Dragon (Riot's own client images)
//   • Valorant: valorant-api.com (official tier icons)
//   • Overwatch: no public source — drop PNGs named rank_ow_gold.png, rank_ow_master.png … into
//     assets/emojis and they're used automatically (the normal emoji sync uploads them).
// If anything can't be fetched, the lobby simply shows the rank text without an emblem.

const I = () => require('./index')._;
const { LOL_TIERS, VAL_TIERS } = require('./games');

const emojis = new Map(); // 'lol:gold' → '<:rk_lol_gold:123>'
const CDRAGON = 'https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/images';

async function getBuf(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'NTNUI-Esport-Inhouse-Bot' } });
    if (res.status !== 200) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch { return null; }
}
async function getJson(url) {
  try { const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }); return res.status === 200 ? res.json() : null; } catch { return null; }
}

/** Cut away empty (transparent) edges, so every emblem fills its emoji the same way (Emerald's source has lots of padding). */
function trim(buf) {
  try {
    const { PNG } = require('pngjs');
    const img = PNG.sync.read(buf);
    const { width: w, height: h, data } = img;
    let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return buf;
    const cw = x1 - x0 + 1; const ch = y1 - y0 + 1; const side = Math.max(cw, ch);
    const out = new PNG({ width: side, height: side });
    out.data.fill(0);
    const ox = Math.floor((side - cw) / 2); const oy = Math.floor((side - ch) / 2);
    for (let y = 0; y < ch; y++) data.copy(out.data, ((oy + y) * side + ox) * 4, ((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + cw) * 4);
    return PNG.sync.write(out);
  } catch { return buf; }
}

/** Trim, then shrink to a 128 px square PNG (emojis must be < 256 KB). */
function toEmojiPng(raw) {
  const buf = trim(raw);
  try {
    const { Resvg } = require('@resvg/resvg-js');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><image href="data:image/png;base64,${buf.toString('base64')}" x="0" y="0" width="128" height="128" preserveAspectRatio="xMidYMid meet"/></svg>`;
    return new Resvg(svg, { fitTo: { mode: 'width', value: 128 } }).render().asPng();
  } catch { return buf.length < 250_000 ? buf : null; }
}

async function sources() {
  const out = []; // [game, tier, () => Promise<Buffer|null>]
  for (const t of LOL_TIERS) {
    const low = t.toLowerCase();
    out.push(['lol', low, async () => (await getBuf(`${CDRAGON}/ranked-mini-crests/${low}.png`)) ?? getBuf(`${CDRAGON}/ranked-emblem/emblem-${low}.png`)]);
  }
  const val = await getJson('https://valorant-api.com/v1/competitivetiers');
  const tiers = val?.data?.[val.data.length - 1]?.tiers ?? [];
  for (const t of VAL_TIERS) {
    const hit = tiers.find((x) => String(x.divisionName ?? '').toUpperCase() === t && x.smallIcon);
    if (hit) out.push(['val', t.toLowerCase(), () => getBuf(hit.smallIcon)]);
  }
  return out;
}

async function sync(client) {
  if (!client.application) return;
  try {
    await client.application.fetch();
    const existing = await client.application.emojis.fetch();
    for (const e of existing.values()) {
      if (/^rk_(lol|val)_/.test(e.name ?? '')) { await e.delete().catch(() => {}); continue; } // first version (untrimmed) — replaced below
      const m = /^(?:rk2|rank)_(lol|val|ow)_([a-z]+)$/.exec(e.name ?? '');
      if (m) emojis.set(`${m[1]}:${m[2]}`, `<:${e.name}:${e.id}>`);
    }
    let added = 0;
    for (const [game, tier, fetchIt] of await sources()) {
      if (emojis.has(`${game}:${tier}`)) continue;
      const raw = await fetchIt();
      const png = raw && toEmojiPng(raw);
      if (!png) continue;
      const e = await client.application.emojis.create({ attachment: png, name: `rk2_${game}_${tier}` }).catch((err) => { console.warn(`[ranks] emoji ${game} ${tier}: ${err.message}`); return null; });
      if (e) { emojis.set(`${game}:${tier}`, `<:${e.name}:${e.id}>`); added++; }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (added) console.log(`[ranks] uploaded ${added} rank emblem emojis`);
  } catch (err) { console.warn(`[ranks] rank emblems skipped: ${err.message}`); }
}

/** The emblem emoji for a tier ('' if there isn't one). */
function rankEmoji(game, tier) {
  if (!tier) return '';
  return emojis.get(`${game}:${String(tier).toLowerCase()}`) ?? '';
}

function init(client) { setTimeout(() => sync(client).catch(() => {}), 20_000); } // after the other emoji uploads

module.exports = { name: 'rankicons', commands: [], commandNames: [], init, rankEmoji, _sync: sync, _set: (k, v) => emojis.set(k, v) };
