// Official map pictures for the map card.
//  • Valorant: valorant-api.com (community mirror of the game's own files, no key)
//  • Overwatch: OverFast API (community Overwatch API, no key)
// Looked up once a day and kept in memory. If a site is down the card just has no picture.

const SOURCES = {
  val: { url: 'https://valorant-api.com/v1/maps', list: (j) => (j?.data ?? []).map((m) => ({ name: m.displayName, image: m.splash ?? m.premierBackgroundImage ?? null, competitive: !!m.tacticalDescription })) },
  ow: { url: 'https://overfast-api.tekrop.fr/maps', list: (j) => (Array.isArray(j) ? j : []).map((m) => ({ name: m.name, image: m.screenshot ?? null, location: m.location ?? null, competitive: true })) },
};
const DAY = 24 * 3_600_000;
const cache = {}; // game → { at, byName: Map }
const loading = {};

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'NTNUI-Esport-Inhouse-Bot' } });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Load the map list for a game (at most once a day; failures retry after 10 minutes). */
async function warm(game) {
  const src = SOURCES[game];
  if (!src) return;
  const c = cache[game];
  if (c && Date.now() - c.at < (c.failed ? 600_000 : DAY)) return;
  if (loading[game]) return loading[game];
  loading[game] = (async () => {
    try {
      const byName = new Map();
      for (const m of src.list(await getJson(src.url))) {
        if (!m.name || !m.image) continue;
        const k = norm(m.name);
        if (!byName.has(k) || (m.competitive && !byName.get(k).competitive)) byName.set(k, m);
      }
      cache[game] = { at: Date.now(), byName, failed: byName.size === 0 };
    } catch (err) {
      cache[game] = { at: Date.now(), byName: c?.byName ?? new Map(), failed: true };
      console.warn(`[inhouse] map pictures for ${game} unavailable: ${err.message}`);
    } finally { loading[game] = null; }
  })();
  return loading[game];
}

/** "Control: Nepal" → { mode: 'Control', name: 'Nepal' } · "Ascent" → { mode: null, name: 'Ascent' } */
function mapParts(map) {
  const m = String(map ?? '').match(/^([^:]+):\s*(.+)$/);
  return m ? { mode: m[1].trim(), name: m[2].trim() } : { mode: null, name: String(map ?? '').trim() };
}

const MODE_EMOJI = { control: '🏳️', escort: '🚚', hybrid: '🔀', push: '🤖', flashpoint: '⚡', clash: '⚔️', assault: '🚩' };
const modeEmoji = (mode) => MODE_EMOJI[norm(mode)] ?? '🎮';

/** Short label for inline text: "Nepal (Control)" or "Ascent". */
function mapLabel(map) {
  const { mode, name } = mapParts(map);
  return mode ? `${name} (${mode})` : name;
}

/** Picture + location for a map, from the cache (null if not known yet). */
function mapInfo(game, map) {
  const { name } = mapParts(map);
  const hit = cache[game]?.byName.get(norm(name));
  return { image: hit?.image ?? null, location: hit?.location ?? null };
}

/** Every standard map we know for a game (Valorant: competitive maps, not the Range or Team Deathmatch maps). */
function allMaps(game) {
  return [...(cache[game]?.byName.values() ?? [])].filter((m) => m.competitive).map((m) => m.name).sort();
}

module.exports = { warm, mapParts, mapLabel, mapInfo, modeEmoji, allMaps };
