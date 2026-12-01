// ─── 🎯 League tournament draft, inside Discord ─────────────
// When a League match starts, two public messages appear in the lobby:
//   1. The BOARD — bans, picks and whose turn it is. Before the draft: both captains press ✅ Ready.
//      It only changes when something is locked in, so it stays calm to watch.
//      🔍 Browse Champions opens a private (only-you-can-see) picture grid of every champion per lane.
//   2. The PICKER — lane tabs, 20 champion faces per page, ⌨️ Type a Name, 🔒 Lock In.
//      Everyone sees it; only the captain whose turn it is (or staff) can use it.
// Tournament order: 6 bans → 6 picks → 4 bans → 4 picks (Blue starts, Red picks last), 30 seconds per turn.
// At zero: a hovered champion is locked in, otherwise "no ban" / a random champion for the lane they still need.
// Champion data: Riot's Data Dragon (faces) + Meraki Analytics (lanes). If unreachable → old drafter link.

const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, MessageFlags, EmbedBuilder,
} = require('discord.js');
const fs = require('fs');
const path = require('path');

const I = () => require('./index')._;
/** Seconds per turn: 30 on the website (like tournament draft in the League client), 40 in Discord (+10 s for Discord's delays). */
const TURN_MS = (d) => (d?.mode === 'web' ? (I().settings.draftSecondsWeb ?? 30) : (I().settings.draftSeconds ?? 40)) * 1000;
const COUNTDOWN_MS = 3000;
const GRACE_MS = 3000; // hidden extra time after the clock hits 0 (people often lock in right at the end)
const READY_MS = () => (I().settings.draftReadyMinutes ?? 5) * 60_000;
const ROLES = ['top', 'jungle', 'mid', 'adc', 'support'];
const ROLE_LABEL = { top: 'Top', jungle: 'Jungle', mid: 'Mid', adc: 'ADC', support: 'Support' };
const PER_PAGE = 20;
const BLUE = 0x3b82f6; const RED = 0xef4444; const GREEN = 0x22c55e; const GOLD = 0xc8aa6e;
// Tournament draft order: [team (1 = Blue, 2 = Red), 'ban' | 'pick']
const ORDER = [[1, 'ban'], [2, 'ban'], [1, 'ban'], [2, 'ban'], [1, 'ban'], [2, 'ban'],
  [1, 'pick'], [2, 'pick'], [2, 'pick'], [1, 'pick'], [1, 'pick'], [2, 'pick'],
  [2, 'ban'], [1, 'ban'], [2, 'ban'], [1, 'ban'],
  [2, 'pick'], [1, 'pick'], [1, 'pick'], [2, 'pick']];
const phaseName = (k) => (k < 6 ? 'Ban Phase 1' : k < 12 ? 'Pick Phase 1' : k < 16 ? 'Ban Phase 2' : 'Pick Phase 2');

// ── Champion data (Data Dragon + Meraki), cached for a day ──
let DATA = null; // { version, list: [{ id, name, img, roles }], byId }
let loading = null;
const icons = new Map(); // champion id → PNG buffer
const emojis = new Map(); // normalised champion id → { id, name } (the bot's own emoji)
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'NTNUI-Esport-Inhouse-Bot' } });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

async function warm() {
  if (DATA && Date.now() - DATA.at < 24 * 3_600_000) return DATA;
  if (loading) return loading;
  loading = (async () => {
    try {
      const versions = await getJson('https://ddragon.leagueoflegends.com/api/versions.json');
      const version = versions[0];
      const champs = (await getJson(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/champion.json`)).data;
      let positions = {};
      try {
        const meraki = await getJson('https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/champions.json');
        for (const [key, c] of Object.entries(meraki ?? {})) positions[norm(key)] = positions[norm(c?.name)] = c?.positions ?? [];
      } catch (err) { console.warn(`[draft] lane roles unavailable (${err.message}) — using champion classes instead`); positions = {}; }
      const POS = { TOP: 'top', JUNGLE: 'jungle', MIDDLE: 'mid', BOTTOM: 'adc', SUPPORT: 'support', UTILITY: 'support' };
      const list = Object.values(champs).map((c) => {
        let roles = [...new Set((positions[norm(c.id)] ?? positions[norm(c.name)] ?? []).map((p) => POS[p]).filter(Boolean))];
        if (!roles.length) { // fallback from champion classes
          const t = c.tags ?? [];
          if (t.includes('Marksman')) roles.push('adc');
          if (t.includes('Support')) roles.push('support');
          if (t.includes('Mage') || t.includes('Assassin')) roles.push('mid');
          if (t.includes('Fighter') || t.includes('Tank')) roles.push('top');
          if (!roles.length) roles = ['mid'];
        }
        return { id: c.id, key: Number(c.key) || null, name: c.name, img: `https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${c.image?.full ?? `${c.id}.png`}`, roles };
      }).sort((a, b) => a.name.localeCompare(b.name));
      DATA = { at: Date.now(), version, list, byId: Object.fromEntries(list.map((c) => [c.id, c])) };
      grids.clear();
      return DATA;
    } catch (err) {
      console.warn(`[draft] champion data unavailable (${err.message}) — matches use the drafter link instead`);
      return null;
    } finally { loading = null; }
  })();
  return loading;
}

async function icon(id) {
  if (icons.has(id)) return icons.get(id);
  const c = DATA?.byId[id];
  if (!c) return null;
  try {
    const res = await fetch(c.img, { signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    icons.set(id, buf);
    return buf;
  } catch { return null; }
}
const b64cache = new Map();
const iconB64 = (id) => { if (!b64cache.has(id) && icons.has(id)) b64cache.set(id, icons.get(id).toString('base64')); return b64cache.get(id); };
/** Fetch many faces, 12 at a time. */
async function iconsFor(ids) {
  const todo = ids.filter((id) => !icons.has(id));
  for (let k = 0; k < todo.length; k += 12) await Promise.all(todo.slice(k, k + 12).map(icon));
}

/** Upload every champion face as the bot's own emoji (once; new champions are added automatically). */
async function syncChampionEmojis(client) {
  if (!DATA || !client.application) return;
  try {
    await client.application.fetch();
    const existing = await client.application.emojis.fetch();
    for (const e of existing.values()) if (e.name?.startsWith('ch_')) emojis.set(e.name.slice(3), { id: e.id, name: e.name });
    let added = 0;
    for (const c of DATA.list) {
      const name = `ch_${norm(c.id)}`.slice(0, 32);
      if (emojis.has(norm(c.id))) continue;
      const buf = await icon(c.id);
      if (!buf) continue;
      const e = await client.application.emojis.create({ attachment: buf, name }).catch((err) => { console.warn(`[draft] emoji ${c.name}: ${err.message}`); return null; });
      if (e) { emojis.set(norm(c.id), { id: e.id, name: e.name }); added++; }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (added) console.log(`[draft] uploaded ${added} champion face emojis`);
    await iconsFor(DATA.list.map((c) => c.id)); // faces for the pictures, ready before anyone asks
  } catch (err) { console.warn(`[draft] champion emojis skipped: ${err.message}`); }
}

// ── Pictures (resvg + the Poppins font shipped in assets/fonts) ──
const ASSETS = path.join(__dirname, '..', '..', '..', 'assets');
const FONT_FILES = ['Poppins-Bold.ttf', 'Poppins-Medium.ttf'].map((f) => path.join(ASSETS, 'fonts', f)).filter((f) => fs.existsSync(f));
const ROLE_ICONS = Object.fromEntries(ROLES.map((r) => {
  const f = path.join(ASSETS, 'emojis', `lol_${r}.png`);
  return [r, fs.existsSync(f) ? fs.readFileSync(f).toString('base64') : null];
}));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const HAS_FONT = FONT_FILES.length > 0;
/** Text that shrinks to fit a width (Poppins is ~0.6 em per character). */
const label = (txt, x, y, { size = 13, max = 90, weight = 500, color = '#e8eaf0', anchor = 'middle', spacing = 0 } = {}) => {
  if (!HAS_FONT) return '';
  const fit = Math.max(8, Math.min(size, Math.floor(max / Math.max(1, String(txt).length * (0.6 + spacing / 20)))));
  return `<text x="${x}" y="${y}" font-family="Poppins" font-weight="${weight}" font-size="${fit}" fill="${color}" text-anchor="${anchor}"${spacing ? ` letter-spacing="${spacing}"` : ''}>${esc(txt)}</text>`;
};
/** Drawn on a worker thread (renderAsync), so the bot — and the draft website — never freeze while a picture is made. */
async function toPng(svg, width) {
  let rs;
  try { rs = require('@resvg/resvg-js'); } catch { return null; }
  const opts = { fitTo: { mode: 'width', value: width }, font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Poppins' } };
  try {
    if (rs.renderAsync) return (await rs.renderAsync(svg, opts)).asPng();
    return new rs.Resvg(svg, opts).render().asPng();
  } catch (err) { console.warn('[draft] picture', err.message); return null; }
}
const DEFS = '<defs><filter id="grey"><feColorMatrix type="saturate" values="0"/></filter>' +
  '<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#141824"/><stop offset="1" stop-color="#0b0e15"/></linearGradient>' +
  '<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.85"/></linearGradient></defs>';

/** A champion face with rounded corners (or an empty slot). */
function face(b64, x, y, s, { grey = false, dim = 1, clipId, r = 10 } = {}) {
  if (!b64) return `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${r}" fill="#1b2130"/>`;
  return `<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${s}" height="${s}" rx="${r}"/></clipPath>` +
    `<image href="data:image/png;base64,${b64}" x="${x}" y="${y}" width="${s}" height="${s}" clip-path="url(#${clipId})"${grey ? ' filter="url(#grey)"' : ''}${dim < 1 ? ` opacity="${dim}"` : ''}/>`;
}

/** The draft board: bans on top, picks with names and lanes, the active slot glowing. */
async function boardImage(d) {
  const W = 1040; const H = 262;
  const BL = '#3b82f6'; const RD = '#ef4444';
  const cur = d.phase === 'live' ? turnOf(d) : null;
  const ids = [...d.bans[1], ...d.bans[2], ...d.picks[1].map((p) => p.id), ...d.picks[2].map((p) => p.id), d.hover?.id].filter(Boolean);
  if (ids.some((id) => !icons.has(id))) await iconsFor(ids);
  const b64 = (id) => iconB64(id);
  const name = (id) => DATA?.byId[id]?.name ?? id;
  const parts = [];
  let n = 0;
  // header: side labels + phase in the middle
  parts.push(`<rect x="20" y="16" width="4" height="22" rx="2" fill="${BL}"/>` + label('BLUE SIDE', 32, 34, { size: 17, weight: 700, color: BL, anchor: 'start', max: 200, spacing: 1.5 }));
  parts.push(`<rect x="${W - 24}" y="16" width="4" height="22" rx="2" fill="${RD}"/>` + label('RED SIDE', W - 32, 34, { size: 17, weight: 700, color: RD, anchor: 'end', max: 200, spacing: 1.5 }));
  const mid = d.phase === 'ready' ? 'WAITING FOR CAPTAINS' : cur ? `${phaseName(d.step).toUpperCase()} · ${d.step + 1}/20` : 'DRAFT COMPLETE';
  parts.push(label(mid, W / 2, 33, { size: 14, weight: 700, color: cur ? '#c8aa6e' : d.phase === 'ready' ? '#8b93a7' : '#22c55e', max: 300, spacing: 2 }));
  // bans
  const banRow = (team, x0) => {
    for (let k = 0; k < 5; k++) {
      const s = 46; const x = x0 + k * (s + 8); const y = 54;
      const id = d.bans[team][k];
      const active = cur && cur[0] === team && cur[1] === 'ban' && k === d.bans[team].length;
      const color = team === 1 ? BL : RD;
      if (id === undefined) {
        parts.push(`<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="8" fill="#161b27" stroke="${active ? color : '#262d3d'}" stroke-width="${active ? 3 : 1.5}"${active ? '' : ' stroke-dasharray="4 4"'}/>`);
        if (active && d.hover) parts.push(face(b64(d.hover.id), x + 3, y + 3, s - 6, { dim: 0.6, clipId: `h${++n}`, r: 6 }));
      }
      else if (id === null) parts.push(`<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="8" fill="#161b27" stroke="#262d3d" stroke-width="1.5"/><line x1="${x + 14}" y1="${y + s / 2}" x2="${x + s - 14}" y2="${y + s / 2}" stroke="#4b5266" stroke-width="3" stroke-linecap="round"/>`);
      else parts.push(face(b64(id), x, y, s, { grey: true, dim: 0.75, clipId: `b${++n}`, r: 8 }) + `<line x1="${x + s - 7}" y1="${y + 7}" x2="${x + 7}" y2="${y + s - 7}" stroke="#e5484d" stroke-width="3.5" stroke-linecap="round"/>`);
    }
  };
  banRow(1, 20); banRow(2, W - 20 - (5 * 46 + 4 * 8));
  // picks
  const pickRow = (team, x0) => {
    for (let k = 0; k < 5; k++) {
      const s = 88; const x = x0 + k * (s + 8); const y = 116;
      const p = d.picks[team][k];
      const color = team === 1 ? BL : RD;
      const active = cur && cur[0] === team && cur[1] === 'pick' && k === d.picks[team].length;
      if (p) {
        parts.push(face(b64(p.id), x, y, s, { clipId: `p${++n}` }) +
          `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="10" fill="none" stroke="${color}" stroke-width="2.5"/>`);
        parts.push(label(name(p.id), x + s / 2, y + s + 22, { size: 14, max: s + 6, weight: 700 }));
      } else {
        parts.push(`<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="10" fill="#161b27" stroke="${active ? color : '#262d3d'}" stroke-width="${active ? 3.5 : 1.5}"/>`);
        if (active) {
          parts.push(`<rect x="${x - 4}" y="${y - 4}" width="${s + 8}" height="${s + 8}" rx="13" fill="none" stroke="${color}" stroke-opacity="0.35" stroke-width="2"/>`);
          if (d.hover) parts.push(face(b64(d.hover.id), x + 4, y + 4, s - 8, { dim: 0.6, clipId: `h${++n}`, r: 7 }) + label(name(d.hover.id), x + s / 2, y + s + 22, { size: 14, max: s + 6, weight: 500, color }));
          else parts.push(label('PICKING', x + s / 2, y + s / 2 + 5, { size: 12, weight: 700, color, spacing: 1.5 }));
        }
      }
    }
  };
  pickRow(1, 20); pickRow(2, W - 20 - (5 * 88 + 4 * 8));
  parts.push(label('VS', W / 2, 168, { size: 22, weight: 700, color: '#3a4256', max: 60 }));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${DEFS}` +
    `<rect width="${W}" height="${H}" rx="18" fill="url(#bg)"/>${parts.join('')}</svg>`;
  return toPng(svg, W);
}

/** 🔍 Browser picture: every champion of one lane, with names; banned/picked ones greyed out. Cached per state. */
const grids = new Map();
async function gridImage(d, role) {
  const u = usage(d);
  const key = `${role}|${[...u.entries()].map(([k, v]) => k + v).sort().join(',')}`;
  if (grids.has(key)) return grids.get(key);
  const list = pool(role);
  await iconsFor(list.map((c) => c.id));
  const COLS = 8; const CELL = 112; const S = 84; const ROW = 128; const TOP = 70;
  const W = COLS * CELL + 32; const rows = Math.max(1, Math.ceil(list.length / COLS)); const H = TOP + rows * ROW + 12;
  const parts = [];
  const free = list.filter((c) => !u.has(c.id)).length;
  if (ROLE_ICONS[role]) parts.push(`<image href="data:image/png;base64,${ROLE_ICONS[role]}" x="22" y="18" width="34" height="34"/>`);
  parts.push(label(`${ROLE_LABEL[role].toUpperCase()}`, 66, 46, { size: 24, weight: 700, color: '#c8aa6e', anchor: 'start', max: 300, spacing: 2 }));
  parts.push(label(`${free} available · ${list.length - free} taken`, W - 22, 44, { size: 15, color: '#8b93a7', anchor: 'end', max: 300 }));
  list.forEach((c, k) => {
    const x = 16 + (k % COLS) * CELL + (CELL - S) / 2; const y = TOP + Math.floor(k / COLS) * ROW;
    const state = u.get(c.id); // 'ban' | 'b1' | 'b2' | undefined
    parts.push(face(iconB64(c.id), x, y, S, { grey: !!state, dim: state ? 0.35 : 1, clipId: `g${k}` }));
    if (state) {
      const [txt, col] = state === 'ban' ? ['BANNED', '#e5484d'] : state === 'b1' ? ['BLUE', '#3b82f6'] : ['RED', '#ef4444'];
      parts.push(`<rect x="${x + 8}" y="${y + S / 2 - 11}" width="${S - 16}" height="22" rx="11" fill="${col}"/>` + label(txt, x + S / 2, y + S / 2 + 5, { size: 11, weight: 700, color: '#fff', spacing: 1 }));
    }
    parts.push(label(c.name, x + S / 2, y + S + 20, { size: 13, max: CELL - 6, color: state ? '#5b6378' : '#e8eaf0' }));
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${DEFS}` +
    `<rect width="${W}" height="${H}" rx="18" fill="url(#bg)"/>${parts.join('')}</svg>`;
  const png = await toPng(svg, W);
  if (grids.size > 30) grids.delete(grids.keys().next().value);
  if (png) grids.set(key, png);
  return png;
}

// ── State helpers ──────────────────────────────────────────
function usage(d) { // champion id → 'ban' | 'b1' | 'b2'
  const u = new Map();
  for (const t of [1, 2]) { for (const id of d.bans[t]) if (id) u.set(id, 'ban'); for (const p of d.picks[t]) if (p.id) u.set(p.id, `b${t}`); }
  return u;
}
const used = (d) => new Set(usage(d).keys());
const pool = (role) => (DATA?.list ?? []).filter((c) => c.roles.includes(role));
const nextRole = (d, team) => ROLES.find((r) => !d.picks[team].some((p) => p.role === r)) ?? 'mid';
const turnOf = (d) => (d.phase === 'live' && d.step < ORDER.length ? ORDER[d.step] : null);
const sideName = (t) => (t === 1 ? '🔵 Blue' : '🔴 Red');
const captainOf = (m, team) => m.captains[team - 1];
/** Which lane a pick goes in: the tab they picked from if it fits, otherwise a free lane the champion plays. */
function pickRole(d, team, champId, tab) {
  const free = (r) => !d.picks[team].some((p) => p.role === r);
  const plays = DATA?.byId[champId]?.roles ?? [];
  if (tab && free(tab) && (plays.includes(tab) || !plays.some(free))) return tab;
  return plays.find(free) ?? (tab && free(tab) ? tab : nextRole(d, team));
}
const buttonEmoji = (e) => { const x = String(e || '🎮').match(/^<(a?):(\w+):(\d+)>$/); return x ? { id: x[3], name: x[2], animated: !!x[1] } : (e || '🎮'); };
const roleEmoji = (r) => I().GAMES.lol.roles.find((x) => x.id === r)?.emoji ?? '';

const ALIASES = {
  j4: 'JarvanIV', jarvan: 'JarvanIV', mf: 'MissFortune', tf: 'TwistedFate', asol: 'AurelionSol', ww: 'Warwick', mundo: 'DrMundo',
  kog: 'KogMaw', cait: 'Caitlyn', ez: 'Ezreal', naut: 'Nautilus', leo: 'Leona', wukong: 'MonkeyKing', yi: 'MasterYi', lb: 'Leblanc',
  xin: 'XinZhao', tk: 'TahmKench', tahm: 'TahmKench', gp: 'Gangplank', heimer: 'Heimerdinger', blitz: 'Blitzcrank', fiddle: 'Fiddlesticks',
  vel: 'Velkoz', cho: 'Chogath', kha: 'Khazix', kass: 'Kassadin', kat: 'Katarina', voli: 'Volibear', morg: 'Morgana', malz: 'Malzahar',
  mord: 'Mordekaiser', noc: 'Nocturne', sej: 'Sejuani', trist: 'Tristana', trynd: 'Tryndamere', vlad: 'Vladimir', ali: 'Alistar',
  nid: 'Nidalee', panth: 'Pantheon', rek: 'RekSai', ksante: 'KSante', nunu: 'Nunu', ori: 'Orianna', liss: 'Lissandra', lee: 'LeeSin',
};
function lev(a, b) {
  const m = Array.from({ length: a.length + 1 }, (_, k) => [k]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let k = 1; k <= a.length; k++) for (let j = 1; j <= b.length; j++) m[k][j] = Math.min(m[k - 1][j] + 1, m[k][j - 1] + 1, m[k - 1][j - 1] + (a[k - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length];
}
/** "j4" → Jarvan IV, "cait" → Caitlyn, "kaisa" → Kai'Sa, small typos are fine. */
function findChampion(text) {
  const q = norm(text);
  if (!q || !DATA) return null;
  const list = DATA.list;
  return (ALIASES[q] && DATA.byId[ALIASES[q]])
    ?? list.find((c) => norm(c.name) === q || norm(c.id) === q)
    ?? list.find((c) => norm(c.name).startsWith(q))
    ?? list.find((c) => norm(c.name).includes(q))
    ?? list.map((c) => [c, lev(q, norm(c.name))]).filter(([, dist]) => dist <= 2).sort((a, b) => a[1] - b[1])[0]?.[0]
    ?? null;
}

// ── Messages ───────────────────────────────────────────────
const V2 = MessageFlags.IsComponentsV2;
const boardFile = (m) => `draft-${m.id}-${m.draft.phase}-${m.draft.step}${m.draft.hover ? `-${norm(m.draft.hover.id)}` : ''}.png`;

/** 1. The board (public). Changes only when the phase changes or something is locked in. */
async function boardPayload(gid, m) {
  const d = m.draft;
  if (d.mode === 'web') return webBoardPayload(gid, m);
  const def = I().GAMES.lol;
  const cur = turnOf(d);
  const png = await boardImage(d);
  const file = png ? boardFile(m) : null;
  const accent = d.phase === 'ready' ? GOLD : !cur ? GREEN : cur[0] === 1 ? BLUE : RED;
  const c = new ContainerBuilder().setAccentColor(accent);
  let head;
  if (d.phase === 'ready') {
    const st = (t) => `${t === 1 ? '🔵' : '🔴'} <@${captainOf(m, t)}> — ${d.ready[t] ? '✅ **Ready**' : '⏳ not ready yet'}`;
    head = `-# ${def.logo} TOURNAMENT DRAFT · MATCH #${m.id}\n## 🎯 Captains, Ready Up!\n${st(1)}\n${st(2)}\n` +
      `-# The draft starts when both captains are ready — or by itself <t:${Math.floor(d.readyBy / 1000)}:R>.`;
  } else if (cur) {
    head = `-# ${def.logo} TOURNAMENT DRAFT · MATCH #${m.id}\n## ${cur[0] === 1 ? '🔵' : '🔴'} <@${captainOf(m, cur[0])}> is ${cur[1] === 'ban' ? 'Banning' : 'Picking'}\n` +
      `⏱️ <t:${Math.floor(d.endsAt / 1000)}:R> · ${phaseName(d.step)} · turn ${d.step + 1} of ${ORDER.length}` +
      (d.hover ? `\n👀 Hovering **${DATA?.byId[d.hover.id]?.name ?? d.hover.id}**` : '');
  } else {
    head = `-# ${def.logo} TOURNAMENT DRAFT · MATCH #${m.id}\n## ✅ Draft Complete — Good Luck, Have Fun!`;
  }
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));
  if (file) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${file}`).setDescription('Draft board')));
  else { // no picture possible → names in text
    const name = (id) => DATA?.byId[id]?.name ?? id;
    const line = (t) => `${sideName(t)} · 🚫 ${d.bans[t].map((id) => (id ? `~~${name(id)}~~` : '*no ban*')).join(' · ') || '—'}\n${d.picks[t].map((p) => `**${name(p.id)}**`).join(' · ') || '—'}`;
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`${line(1)}\n${line(2)}`));
  }
  const row = new ActionRowBuilder();
  if (d.phase === 'ready') {
    row.addComponents(
      new ButtonBuilder().setCustomId(`dr:ready:${m.id}:1`).setLabel(d.ready[1] ? 'Blue Ready' : 'Blue: Ready').setEmoji(d.ready[1] ? '✅' : '🔵').setStyle(ButtonStyle.Primary).setDisabled(!!d.ready[1]),
      new ButtonBuilder().setCustomId(`dr:ready:${m.id}:2`).setLabel(d.ready[2] ? 'Red Ready' : 'Red: Ready').setEmoji(d.ready[2] ? '✅' : '🔴').setStyle(ButtonStyle.Danger).setDisabled(!!d.ready[2]),
      new ButtonBuilder().setCustomId(`dr:force:${m.id}`).setLabel('Start Now (Staff)').setEmoji('▶️').setStyle(ButtonStyle.Secondary),
    );
  }
  if (d.phase === 'live') row.addComponents(new ButtonBuilder().setCustomId(`dr:open:${m.id}`).setLabel('Captain Picker').setEmoji('🎯').setStyle(ButtonStyle.Success));
  if (d.phase !== 'done') row.addComponents(new ButtonBuilder().setCustomId(`dr:browse:${m.id}`).setLabel('Browse Champions').setEmoji('🔍').setStyle(ButtonStyle.Primary));
  if (row.components.length) {
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addActionRowComponents(row);
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(d.phase === 'ready'
      ? '-# 🎯 Captains: ✅ Ready opens your **private picker** — only you see what you click.\n-# 👀 Everyone else: 🔍 **Browse Champions** gives you your own champion list that updates as the draft goes.'
      : '-# 🎯 Captains: picker gone? Press **Captain Picker** to get it back.\n-# 👀 Everyone else: 🔍 **Browse Champions** gives you your own champion list that updates as the draft goes.'));
  }
  const ping = d.phase === 'ready' ? [1, 2].filter((t) => !d.ready[t]).map((t) => captainOf(m, t)) : cur ? [captainOf(m, cur[0])] : [];
  return { components: [c], files: png ? [{ attachment: png, name: file }] : [], attachments: [], flags: V2, allowedMentions: { users: ping.filter((u) => !I().isDummy(u)) } };
}

/** 🌐 Website drafts: the Discord message shows the board picture + a link to the website. */
async function webBoardPayload(gid, m) {
  const d = m.draft;
  const def = I().GAMES.lol;
  const cur = turnOf(d);
  const png = d.phase === 'ready' ? null : await boardImage(d);
  const file = png ? boardFile(m) : null;
  const link = require('./draftweb').urlFor(d.key);
  const c = new ContainerBuilder().setAccentColor(d.phase === 'ready' ? GOLD : !cur ? GREEN : cur[0] === 1 ? BLUE : RED);
  const seat = (t) => (d.seats?.[t] === 'bot' ? '🤖 bot' : d.seats?.[t] ? (d.ready[t] ? '✅ ready' : '👤 joined') : '⏳ open');
  let head;
  if (d.phase === 'ready') {
    head = `-# ${def.logo} TOURNAMENT DRAFT · MATCH #${m.id}
## 🎯 Draft on the Website
` +
      `Players: press **🔑 My Draft Link** for your own link — captains are seated automatically. Everyone else can watch with 🌐 **Watch**. The draft starts when both captains are ready.
` +
      `🔵 Blue: ${seat(1)} · 🔴 Red: ${seat(2)}
-# Captains for this match: <@${m.captains[0]}> (Blue) · <@${m.captains[1]}> (Red)`;
  } else if (cur) {
    head = `-# ${def.logo} TOURNAMENT DRAFT · MATCH #${m.id}
## ${cur[0] === 1 ? '🔵 Blue' : '🔴 Red'} is ${cur[1] === 'ban' ? 'Banning' : 'Picking'}
` +
      `⏱️ <t:${Math.floor(d.endsAt / 1000)}:R> · ${phaseName(d.step)} · turn ${d.step + 1} of ${ORDER.length} · watch it live on the website`;
  } else head = `-# ${def.logo} TOURNAMENT DRAFT · MATCH #${m.id}
## ✅ Draft Complete — Good Luck, Have Fun!`;
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(head));
  if (file) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${file}`).setDescription('Draft board')));
  const row = new ActionRowBuilder();
  if (link && d.phase !== 'done') row.addComponents(new ButtonBuilder().setCustomId(`dr:mylink:${m.id}`).setLabel('My Draft Link').setEmoji('🔑').setStyle(ButtonStyle.Primary));
  if (link) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(link).setLabel(d.phase === 'done' ? 'View Draft' : 'Watch').setEmoji('🌐'));
  if (d.phase !== 'done') row.addComponents(new ButtonBuilder().setCustomId(`dr:webnew:${m.id}`).setLabel('New Draft').setEmoji('🔄').setStyle(ButtonStyle.Secondary));
  if (row.components.length) {
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addActionRowComponents(row);
  }
  return { components: [c], files: png ? [{ attachment: png, name: file }] : [], attachments: [], flags: V2, allowedMentions: { parse: [] } };
}

/** 2. The captain's PRIVATE picker (only that captain sees it). Text and buttons only — fast to update. */
const viewOf = (d, team) => ((d.view ??= { 1: { tab: 'top', page: 0 }, 2: { tab: 'top', page: 0 } })[team]);
const turnsUntil = (d, team) => { for (let k = d.step; k < ORDER.length; k++) if (ORDER[k][0] === team) return k - d.step; return null; };
const teamOfUser = (m, uid) => (m.captains[0] === uid ? 1 : m.captains[1] === uid ? 2 : 0);
function pickerPayload(gid, m, team) {
  const d = m.draft;
  const cur = turnOf(d);
  const c = new ContainerBuilder().setAccentColor(team === 2 ? RED : BLUE);
  if (d.phase === 'done' || !stillOn(m)) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ✅ Draft Complete\nGood luck, have fun! The final draft is on the board.`));
    return { components: [c], flags: V2, allowedMentions: { parse: [] } };
  }
  const v = viewOf(d, team);
  const mine = !!cur && cur[0] === team;
  const list = pool(v.tab);
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  v.page = Math.min(Math.max(0, v.page ?? 0), pages - 1);
  const name = (id) => DATA?.byId[id]?.name ?? id;
  const verb = cur?.[1] === 'ban' ? 'ban' : 'pick';
  let head;
  if (d.phase === 'ready') head = `### ${sideName(team)} Captain Picker\n⏳ Waiting for both captains to press ✅ Ready — have a look around meanwhile.`;
  else if (mine) head = `### ${sideName(team)} — Your ${verb === 'ban' ? 'Ban' : 'Pick'}! ⏱️ <t:${Math.floor(d.endsAt / 1000)}:R>\n` +
    (d.hover ? `👀 Hovering **${name(d.hover.id)}** — press 🔒 Lock In to ${verb} it` : `Pick a face to hover it, then 🔒 Lock In.`);
  else {
    const n = turnsUntil(d, team);
    head = `### ⏳ ${sideName(cur[0])} is ${verb === 'ban' ? 'banning' : 'picking'}…\n${n === 1 ? 'You\'re up **next**' : `You're up in **${n} turns**`} — look around meanwhile.`;
  }
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`${head}\n-# ${roleEmoji(v.tab)} ${ROLE_LABEL[v.tab]} · page ${v.page + 1}/${pages} · 🔒 only you can see this picker`));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(ROLES.map((r) => new ButtonBuilder().setCustomId(`dr:tab:${m.id}:${r}`)
    .setLabel(ROLE_LABEL[r]).setStyle(r === v.tab ? ButtonStyle.Primary : ButtonStyle.Secondary).setEmoji(buttonEmoji(roleEmoji(r))))));
  const u = used(d);
  const shown = list.slice(v.page * PER_PAGE, (v.page + 1) * PER_PAGE);
  for (let k = 0; k < shown.length; k += 5) {
    c.addActionRowComponents(new ActionRowBuilder().addComponents(shown.slice(k, k + 5).map((ch) => {
      const b = new ButtonBuilder().setCustomId(`dr:c:${m.id}:${ch.id}`).setLabel(ch.name.slice(0, 80))
        .setStyle(mine && d.hover?.id === ch.id ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(u.has(ch.id) || !mine);
      const e = emojis.get(norm(ch.id));
      if (e) b.setEmoji({ id: e.id, name: e.name });
      return b;
    })));
  }
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`dr:pg:${m.id}:-1`).setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(v.page === 0),
    new ButtonBuilder().setCustomId(`dr:pg:${m.id}:1`).setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(v.page >= pages - 1),
    new ButtonBuilder().setCustomId(`dr:type:${m.id}`).setLabel('Type a Name').setEmoji('⌨️').setStyle(ButtonStyle.Secondary).setDisabled(!mine),
    new ButtonBuilder().setCustomId(`dr:none:${m.id}`).setLabel(verb === 'ban' ? 'No Ban' : 'Random').setEmoji(verb === 'ban' ? '🚫' : '🎲').setStyle(ButtonStyle.Secondary).setDisabled(!mine),
    new ButtonBuilder().setCustomId(`dr:lock:${m.id}`).setLabel('Lock In').setEmoji('🔒').setStyle(ButtonStyle.Success).setDisabled(!mine || !d.hover),
  ));
  return { components: [c], flags: V2, allowedMentions: { parse: [] } };
}

/** Each captain's private picker stays live: the bot re-draws it after every turn (Discord allows ~15 min per click). */
const pickers = new Map(); // match id → { 1: { i, uid, until }, 2: … }
function keepPicker(m, team, i) {
  const all = pickers.get(m.id) ?? {};
  all[team] = { i, uid: i.user.id, until: Date.now() + 14 * 60_000 };
  pickers.set(m.id, all);
}
function refreshPickers(m, except = null) {
  const all = pickers.get(m.id);
  if (!all) return;
  for (const team of [1, 2]) {
    const p = all[team];
    if (!p || team === except) continue;
    if (Date.now() > p.until || p.uid !== captainOf(m, team)) { delete all[team]; continue; }
    p.i.editReply(pickerPayload(m.draft.gid, m, team)).catch(() => { delete all[team]; });
  }
  if (m.draft.phase === 'done') pickers.delete(m.id);
}

/** 🔍 Private browser (ephemeral). */
async function browsePayload(m, role) {
  const png = await gridImage(m.draft, role);
  const file = `champions-${role}.png`;
  const c = new ContainerBuilder().setAccentColor(GOLD);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 🔍 Champion Browser · ${roleEmoji(role)} ${ROLE_LABEL[role]}\n-# Only you can see this · greyed out = banned or picked · ${m.draft.phase === 'done' ? 'the draft is done' : 'updates by itself after every ban and pick'}`));
  if (png) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${file}`).setDescription(`${ROLE_LABEL[role]} champions`)));
  else c.addTextDisplayComponents(new TextDisplayBuilder().setContent(pool(role).map((ch) => (used(m.draft).has(ch.id) ? `~~${ch.name}~~` : ch.name)).join(' · ').slice(0, 3800)));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(ROLES.map((r) => new ButtonBuilder().setCustomId(`dr:bt:${m.id}:${r}`)
    .setLabel(ROLE_LABEL[r]).setStyle(r === role ? ButtonStyle.Primary : ButtonStyle.Secondary).setEmoji(buttonEmoji(roleEmoji(r))))));
  return { components: [c], files: png ? [{ attachment: png, name: file }] : [], attachments: [], flags: V2 | MessageFlags.Ephemeral };
}

// ── Live browsers: everyone who opened 🔍 gets their picture redrawn after each ban/pick ──
const viewers = new Map(); // match id → Map(user id → { i, role, until })
function refreshViewers(m, last = false) {
  const list = viewers.get(m.id);
  if (!list?.size) return;
  if (last) viewers.delete(m.id);
  (async () => {
    for (const [uid, v] of list) {
      if (Date.now() > v.until) { list.delete(uid); continue; }
      await v.i.editReply(await browsePayload(m, v.role)).catch(() => list.delete(uid));
    }
  })().catch(() => {});
}

// ── Updating messages: one edit at a time per message, newest state wins (no pile-ups) ──
const live = new Map(); // message id → Message object (saves a lookup per edit)
const renders = new Map();
function queueEdit(client, m, which) {
  const key = `${m.id}:${which}`;
  const r = renders.get(key) ?? { busy: null, again: false };
  renders.set(key, r);
  if (r.busy) { r.again = true; return r.busy; }
  r.busy = (async () => {
    do {
      r.again = false;
      const d = m.draft;
      const id = d.boardId; // (the old shared picker message is no longer used)
      if (!id) break;
      try {
        let msg = live.get(id);
        if (!msg) { const ch = await client.channels.fetch(d.channelId).catch(() => null); msg = await ch?.messages.fetch(id).catch(() => null); if (msg) live.set(id, msg); }
        if (!msg) break;
        const payload = await boardPayload(d.gid, m);
        const edited = await msg.edit(payload);
        if (edited?.id) live.set(id, edited);
      } catch (err) { if (err?.code !== 10008) console.error(`[draft] update ${which}`, err); }
    } while (r.again);
    r.busy = null;
  })();
  return r.busy;
}

// ── Running the draft ──────────────────────────────────────
const timers = new Map(); // match id → timeout
const locks = new Map(); // match id → promise chain (one action at a time)
const serial = (key, fn) => { const p = (locks.get(key) ?? Promise.resolve()).then(fn, fn); locks.set(key, p.catch(() => {})); return p; };
const stillOn = (m) => m.status === 'live' && m.draft && m.draft.phase !== 'done';

function schedule(client, gid, m) {
  clearTimeout(timers.get(m.id));
  timers.delete(m.id);
  const d = m.draft;
  if (!stillOn(m)) return;
  if (d.phase === 'ready') {
    if (d.mode === 'web') return; // the website waits for both captains to press Ready
    timers.set(m.id, setTimeout(() => serial(m.id, () => (d.phase === 'ready' && stillOn(m) ? begin(client, gid, m) : null)).catch((err) => console.error('[draft] auto-start', err)), Math.max(0, d.readyBy - Date.now()) + 250));
    return;
  }
  const step = d.step;
  timers.set(m.id, setTimeout(() => serial(m.id, () => (d.step === step && stillOn(m) ? timeout(client, gid, m) : null)).catch((err) => console.error('[draft] timeout', err)), Math.max(0, d.endsAt - Date.now()) + GRACE_MS + 250)); // the clock shows 0, but there's a quiet extra moment to lock in
  // Test matches: dummy captains draft by themselves
  const cur = turnOf(d);
  const botTurn = cur && (d.mode === 'web' ? d.seats?.[cur[0]] === 'bot' : I().isDummy(captainOf(m, cur[0])));
  if (botTurn) {
    setTimeout(() => serial(m.id, async () => {
      if (d.step !== step || !stillOn(m)) return;
      const role = cur[1] === 'pick' ? nextRole(d, cur[0]) : ROLES[d.step % 5];
      const pick = randomFor(d, role);
      if (pick) await apply(client, gid, m, pick.id, role);
    }).catch(() => {}), Math.max(1500, (d.startsAt ?? 0) - Date.now() + 1200));
  }
}

function randomFor(d, role) {
  const u = used(d);
  const options = pool(role).filter((c) => !u.has(c.id));
  const list = options.length ? options : (DATA?.list ?? []).filter((c) => !u.has(c.id));
  return list[Math.floor(Math.random() * list.length)] ?? null;
}

/** Both captains ready (or staff / the 5 minutes ran out): the first turn begins and the picker appears. */
async function begin(client, gid, m) {
  const d = m.draft;
  if (d.phase !== 'ready') return;
  d.phase = 'live';
  d.step = 0;
  d.startsAt = d.mode === 'web' ? Date.now() + COUNTDOWN_MS : null; // website: 3-2-1 before the first ban
  d.endsAt = (d.startsAt ?? Date.now()) + TURN_MS(d);
  viewOf(d, 1); // (keeps whatever tab they were looking at during the ready check)
  d.hover = null;
  refreshPickers(m);
  I().store.save();
  bump(m);
  await queueEdit(client, m, 'board');
  schedule(client, gid, m);
}

/** Lock in a ban/pick (champion id, or null = no ban). `i` = the captain's click (answered with their updated picker). */
async function apply(client, gid, m, champId, role, i = null) {
  const d = m.draft;
  const cur = turnOf(d);
  if (!cur) return;
  const team = cur[0];
  if (cur[1] === 'ban') d.bans[team].push(champId ?? null);
  else d.picks[team].push({ id: champId, role: pickRole(d, team, champId, role ?? viewOf(d, team).tab) });
  d.step++;
  d.hover = null;
  const next = turnOf(d);
  if (next) {
    d.endsAt = Date.now() + TURN_MS(d);
    if (next[1] === 'pick' && next[0] !== team) Object.assign(viewOf(d, next[0]), { tab: nextRole(d, next[0]), page: 0 }); // jump to the lane they still need
    if (next[1] === 'pick' && next[0] === team) Object.assign(viewOf(d, team), { tab: nextRole(d, team), page: 0 });
    I().store.save();
    schedule(client, gid, m);
  } else { // Draft complete
    d.phase = 'done';
    d.endsAt = null;
    if (d.mode === 'web') d.confirm = { 1: d.seats?.[1] === 'bot' || !d.seats?.[1], 2: d.seats?.[2] === 'bot' || !d.seats?.[2] }; // captains confirm roles on the page
    clearTimeout(timers.get(m.id)); timers.delete(m.id);
    const name = (id) => DATA?.byId[id]?.name ?? id;
    m.draftResult = {
      bans: { 1: d.bans[1].map((x) => (x ? name(x) : null)), 2: d.bans[2].map((x) => (x ? name(x) : null)) },
      picks: { 1: d.picks[1].map((p) => ({ name: name(p.id), role: p.role })), 2: d.picks[2].map((p) => ({ name: name(p.id), role: p.role })) },
    };
    I().store.save();
  }
  bump(m);
  queueEdit(client, m, 'board').catch(() => {}); // the picture follows in the background
  if (i) await answer(i, pickerPayload(gid, m, team));
  refreshPickers(m, i ? team : null);
  refreshViewers(m, !next);
  if (next || m.sandbox) return;
  if (d.pickerId) { const pid = d.pickerId; d.pickerId = null; client.channels.fetch(d.channelId).then((ch) => ch?.messages.delete(pid)).catch(() => {}); } // old versions
  await refreshLobby(client, gid, m);
  I().log(client, gid, `🎯 ${I().GAMES.lol.logo} match **#${m.id}** draft done — 🔵 ${m.draftResult.picks[1].map((p) => p.name).join(', ')} vs 🔴 ${m.draftResult.picks[2].map((p) => p.name).join(', ')}`);
}
async function refreshLobby(client, gid, m) {
  const lobby = await client?.channels?.fetch(m.channels?.lobby).catch(() => null);
  lobby?.messages.edit(m.lobbyMessageId, { ...I().lobbyPayload(gid, m), allowedMentions: { parse: [] } }).catch(() => {});
}
/** ✏️ The other captain allowed a change: swap the champion in that slot (and in the saved result, if the draft is done). */
async function fixApplied(client, gid, m) {
  const d = m.draft; const f = d.fix; if (!f) return;
  if (f.kind === 'ban') d.bans[f.team][f.index] = f.to;
  else if (d.picks[f.team][f.index]) d.picks[f.team][f.index].id = f.to;
  if (d.hover?.id === f.to) d.hover = null;
  const name = (id) => DATA?.byId[id]?.name ?? id;
  I().log(client, gid, `✏️ Draft #${m.id}: ${f.team === 1 ? 'Blue' : 'Red'} changed a ${f.kind} — ${f.from ? name(f.from) : 'nothing'} → ${name(f.to)}`);
  d.fix = null;
  if (m.draftResult) {
    m.draftResult.bans = { 1: d.bans[1].map((x) => (x ? name(x) : null)), 2: d.bans[2].map((x) => (x ? name(x) : null)) };
    m.draftResult.picks = { 1: d.picks[1].map((p) => ({ name: name(p.id), role: p.role })), 2: d.picks[2].map((p) => ({ name: name(p.id), role: p.role })) };
  }
  I().store.save();
  bump(m);
  queueEdit(client, m, 'board').catch(() => {});
  if (d.phase === 'done' && !m.sandbox) await refreshLobby(client, gid, m);
}
/** ✅ A captain confirmed their team's roles after the draft: update the saved result, the board and the lobby. */
async function rolesConfirmed(client, gid, m, team) {
  const name = (id) => DATA?.byId[id]?.name ?? id;
  if (m.draftResult?.picks) m.draftResult.picks[team] = m.draft.picks[team].map((p) => ({ name: name(p.id), role: p.role }));
  I().store.save();
  bump(m);
  queueEdit(client, m, 'board').catch(() => {});
  if (!m.sandbox) await refreshLobby(client, gid, m);
}
/** Answer a picker click with the new picker in one call (falls back to a normal edit). */
async function answer(i, payload) {
  if (i.replied || i.deferred) return i.editReply(payload).catch(() => {});
  return i.update(payload).catch(async () => { await i.deferUpdate().catch(() => {}); return i.editReply(payload).catch(() => {}); });
}

async function timeout(client, gid, m) {
  const d = m.draft;
  const cur = turnOf(d);
  if (!cur || !stillOn(m)) return;
  if (d.hover && !used(d).has(d.hover.id)) return apply(client, gid, m, d.hover.id, cur[1] === 'pick' ? viewOf(d, cur[0]).tab : null);
  if (cur[1] === 'ban') return apply(client, gid, m, null);
  const role = nextRole(d, cur[0]);
  return apply(client, gid, m, randomFor(d, role)?.id ?? null, role);
}

/** 'discord' (draft in Discord), 'web' (the bot's draft website) or 'link' (drafter.lol) — switched in the board panel. */
const draftMode = (gid) => I().ih(gid).draftMode ?? I().settings.draftMode ?? 'discord';

/** Called when a League match is created. Returns true if the Discord draft was posted. */
async function start(client, gid, m, lobby) {
  const mode = draftMode(gid);
  if (mode === 'link') return false;
  if (!(await warm())) return false;
  const web = require('./draftweb');
  if (mode === 'web' && web.running()) {
    m.draft = { gid, mode: 'web', key: web.newKey(), epoch: 0, v: 0, phase: 'ready', ready: { 1: false, 2: false }, seats: { 1: null, 2: null }, step: 0, bans: { 1: [], 2: [] }, picks: { 1: [], 2: [] }, hover: null, endsAt: null, channelId: lobby.id };
    const msg = await lobby.send(await boardPayload(gid, m)).catch((err) => { console.error('[draft] post', err); return null; });
    if (msg) { m.draft.boardId = msg.id; live.set(msg.id, msg); I().store.save(); return true; }
    m.draft = null; // couldn't post → fall back to the Discord draft below
  } else if (mode === 'web') console.warn('[draft] website draft is selected but the draft website isn\'t running — using the Discord draft');
  m.draft = { gid, phase: 'ready', ready: { 1: false, 2: false }, readyBy: Date.now() + READY_MS(), step: 0, bans: { 1: [], 2: [] }, picks: { 1: [], 2: [] }, hover: null, tab: 'top', page: 0, endsAt: null, channelId: lobby.id };
  for (const t of [1, 2]) if (I().isDummy(captainOf(m, t))) m.draft.ready[t] = true; // test matches
  const msg = await lobby.send(await boardPayload(gid, m)).catch((err) => { console.error('[draft] post', err); return null; });
  if (!msg) { m.draft = null; return false; }
  m.draft.boardId = msg.id;
  live.set(msg.id, msg);
  I().store.save();
  if (m.draft.ready[1] && m.draft.ready[2]) await serial(m.id, () => begin(client, gid, m));
  else schedule(client, gid, m);
  return true;
}

// ── 🧪 Practice drafts (Manage queue → Test Draft): the website only, no match, no channels, nothing recorded ──
const SANDBOX_MS = 3 * 3600_000; // a practice link lives 3 hours
const sandboxes = (gid) => (I().ih(gid).sandbox ??= {});
/** Start (or reuse) a practice draft for this staff member. Returns the pretend match, or null if the website is off. */
async function sandbox(gid, by) {
  const web = require('./draftweb');
  if (!web.running() || !(await warm())) return null;
  const list = sandboxes(gid);
  const old = Object.values(list).find((s) => s.by === by && Date.now() - s.createdAt < SANDBOX_MS - 30 * 60_000);
  if (old) { if (old.draft.phase === 'done') await serial(old.id, () => reset(null, gid, old)); return old; }
  const id = `sb${Date.now().toString(36)}`;
  const m = { id, gid, game: 'lol', status: 'live', test: true, sandbox: true, by, createdAt: Date.now(), captains: [null, null], teams: [[], []],
    draft: { gid, mode: 'web', key: web.newKey(), epoch: 0, v: 0, phase: 'ready', ready: { 1: false, 2: false }, seats: { 1: null, 2: null }, step: 0, bans: { 1: [], 2: [] }, picks: { 1: [], 2: [] }, hover: null, endsAt: null } };
  list[id] = m;
  I().store.save();
  return m;
}

/** Every minute: pick up drafts after a restart; tidy up drafts of matches that ended. */
function tick(client, gid) {
  for (const [id, m] of Object.entries(sandboxes(gid))) {
    if (Date.now() - (m.createdAt ?? 0) > SANDBOX_MS) { clearTimeout(timers.get(id)); timers.delete(id); m.status = 'done'; bump(m); delete sandboxes(gid)[id]; I().store.save(); continue; }
    if (m.draft?.phase === 'live' && !timers.has(id)) { if (!DATA) warm().then((ok) => ok && schedule(client, gid, m)).catch(() => {}); else schedule(client, gid, m); }
  }
  for (const m of Object.values(I().ih(gid).matches)) {
    if (!m.draft || m.draft.phase === 'done') continue;
    if (!m.draft.phase) { m.draft.phase = 'done'; I().store.save(); continue; } // a draft from the first version — retire it
    if (m.status !== 'live') { // match ended or was cancelled mid-draft
      clearTimeout(timers.get(m.id)); timers.delete(m.id);
      const d = m.draft; d.phase = 'done';
      client.channels.fetch(d.channelId).then((ch) => { if (d.pickerId) ch?.messages.delete(d.pickerId).catch(() => {}); }).catch(() => {});
      I().store.save();
      continue;
    }
    if (timers.has(m.id)) continue;
    m.draft.gid ??= gid;
    if (!DATA) { warm().then((ok) => ok && schedule(client, gid, m)).catch(() => {}); continue; }
    schedule(client, gid, m);
  }
}

// ── Buttons ────────────────────────────────────────────────
const note = (i, text, color = 0x5b3cc4) => i.reply({ embeds: [new EmbedBuilder().setColor(color).setDescription(text)], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});

async function onButton(i) {
  const [, action, mid, arg] = i.customId.split(':');
  const gid = i.guildId;
  const { ih, isStaff } = I();
  const m = ih(gid).matches[mid];
  const d = m?.draft;
  // 🔄 New draft (website drafts): players in the match or staff, with a confirm step
  if ((action === 'webnew' || action === 'webnew2') && d?.mode === 'web') {
    const inMatch = m.teams?.some((t) => t.some((p) => p.userId === i.user.id));
    if (!inMatch && !isStaff(i.member, gid)) return note(i, 'Only players in this match (or staff) can restart the draft.');
    if (!stillOn(m)) return note(i, 'This draft is already finished.');
    if (action === 'webnew') {
      return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(0xf59e0b).setTitle('🔄 Start the Draft Over?')
        .setDescription('All bans and picks so far are wiped and both captain spots open up again. The link stays the same.')],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`dr:webnew2:${m.id}`).setLabel('Yes, New Draft').setEmoji('🔄').setStyle(ButtonStyle.Danger))] }).catch(() => {});
    }
    await i.update({ embeds: [new EmbedBuilder().setColor(0x22c55e).setDescription('🔄 Fresh draft — open the link again and pick your side.')], components: [] }).catch(() => {});
    await serial(m.id, () => reset(i.client, gid, m));
    return I().log(i.client, gid, `🔄 <@${i.user.id}> restarted the website draft for match **#${m.id}**`);
  }
  if (action === 'mylink' && d?.mode === 'web') { // 🔑 a personal draft link: tells the website who you are
    const web = require('./draftweb');
    const team = m.teams?.[0]?.some((p) => p.userId === i.user.id) ? 1 : m.teams?.[1]?.some((p) => p.userId === i.user.id) ? 2 : 0;
    const url = team ? web.personalUrl(d.key, i.user.id) : web.urlFor(d.key);
    if (!url) return note(i, 'The draft website isn\'t reachable right now.');
    const captain = team && m.captains?.[team - 1] === i.user.id;
    const text = !team ? 'You\'re not playing in this match, so this is the normal spectator link.'
      : `You're on ${team === 1 ? '🔵 **Blue**' : '🔴 **Red**'}${captain ? ' and you\'re the **captain** — you\'ll be seated automatically' : ' — you can watch, and take over your captain\'s spot if they drop'}.\n-# This link is just for you. Don't share it.`;
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(team === 1 ? BLUE : team === 2 ? RED : GOLD).setDescription(text)],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(team ? 'Open My Draft' : 'Watch the Draft').setEmoji(team ? '🔑' : '🌐'))] }).catch(() => {});
  }
  if (!m || !d || !stillOn(m)) {
    if (action === 'bt' && d) { await i.deferUpdate().catch(() => {}); return i.editReply(await browsePayload(m, ROLES.includes(arg) ? arg : 'top')).catch(() => {}); }
    return note(i, 'This draft is over.');
  }
  d.gid ??= gid;
  const staff = isStaff(i.member, gid);

  // Anyone: the private champion browser
  if (action === 'browse' || action === 'bt') {
    if (action === 'browse') await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    else await i.deferUpdate().catch(() => {});
    if (!DATA) await warm();
    const cur = turnOf(d);
    const role = ROLES.includes(arg) ? arg : cur?.[1] === 'pick' ? nextRole(d, cur[0]) : 'top';
    await i.editReply(await browsePayload(m, role)).catch((err) => console.error('[draft] browse', err));
    // Keep it live: after every ban/pick the bot redraws this person's browser by itself (Discord allows ~15 min)
    if (d.phase !== 'done') (viewers.get(m.id) ?? viewers.set(m.id, new Map()).get(m.id)).set(i.user.id, { i, role, until: Date.now() + 14 * 60_000 });
    return;
  }

  // Ready check — a captain's ✅ Ready opens their private picker
  if (action === 'ready' || action === 'force') {
    if (d.phase !== 'ready') return note(i, 'The draft has already started — press 🎯 **Captain Picker** on the board.');
    if (action === 'force' && !staff) return note(i, 'Only staff can start the draft early — or both captains press Ready.');
    const team = Number(arg);
    if (action === 'ready' && i.user.id !== captainOf(m, team) && !staff) return note(i, `Only the ${sideName(team)} captain <@${captainOf(m, team)}> can ready up for ${team === 1 ? 'Blue' : 'Red'}.`);
    if (action === 'ready' && i.user.id === captainOf(m, team)) {
      await i.reply({ ...pickerPayload(gid, m, team), flags: V2 | MessageFlags.Ephemeral }).catch((err) => console.error('[draft] picker', err));
      keepPicker(m, team, i);
    } else await i.deferUpdate().catch(() => {});
    return serial(m.id, async () => {
      if (d.phase !== 'ready') return;
      if (action === 'ready') d.ready[team] = true;
      if (action === 'force' || (d.ready[1] && d.ready[2])) return begin(i.client, gid, m);
      I().store.save();
      return queueEdit(i.client, m, 'board');
    });
  }

  // 🎯 The captains' private pickers
  const team = teamOfUser(m, i.user.id);
  if (!team) return note(i, staff
    ? 'The pickers are private to the two captains. To take over for a captain, use 👑 **Captain (staff)** on the lobby — then press 🎯 Captain Picker.'
    : 'Only the two captains have a picker — you can watch along! 👀\n-# Press 🔍 **Browse Champions** on the board to look through the champions yourself.');
  if (action === 'open') {
    await i.reply({ ...pickerPayload(gid, m, team), flags: V2 | MessageFlags.Ephemeral }).catch((err) => console.error('[draft] picker', err));
    return keepPicker(m, team, i);
  }
  keepPicker(m, team, i);
  const v = viewOf(d, team);
  if (action === 'tab' || action === 'pg') { // looking around: allowed any time
    if (action === 'tab') { if (ROLES.includes(arg)) { v.tab = arg; v.page = 0; } } else v.page = (v.page ?? 0) + (Number(arg) || 0);
    return answer(i, pickerPayload(gid, m, team));
  }
  const cur = turnOf(d);
  if (!cur || cur[0] !== team) return answer(i, pickerPayload(gid, m, team)); // not your turn (old button) — just refresh
  if (action === 'c') {
    if (!used(d).has(arg) && DATA?.byId[arg] && d.hover?.id !== arg) { d.hover = { id: arg }; queueEdit(i.client, m, 'board').catch(() => {}); }
    return answer(i, pickerPayload(gid, m, team));
  }
  if (action === 'type') {
    return i.showModal(new ModalBuilder().setCustomId(`dr:typed:${mid}`).setTitle(`${cur[1] === 'ban' ? 'Ban' : 'Pick'} a Champion`).addLabelComponents(
      new LabelBuilder().setLabel('Champion name').setDescription('Nicknames and small typos are fine: j4, cait, mundo, kaisa…')
        .setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMaxLength(30).setPlaceholder('graves')))).catch(() => {});
  }
  const step = d.step;
  return serial(m.id, async () => {
    if (d.step !== step || !stillOn(m)) return answer(i, pickerPayload(gid, m, team)); // the timer ran out meanwhile
    if (action === 'lock') {
      if (!d.hover || used(d).has(d.hover.id)) return answer(i, pickerPayload(gid, m, team));
      return apply(i.client, gid, m, d.hover.id, cur[1] === 'pick' ? v.tab : null, i);
    }
    if (action === 'none') {
      if (cur[1] === 'ban') return apply(i.client, gid, m, null, null, i);
      return apply(i.client, gid, m, randomFor(d, v.tab)?.id ?? null, v.tab, i);
    }
    return answer(i, pickerPayload(gid, m, team));
  });
}

async function onModal(i) {
  const [, , mid] = i.customId.split(':');
  const gid = i.guildId;
  const m = I().ih(gid).matches[mid];
  const d = m?.draft;
  if (!d || !stillOn(m) || !turnOf(d)) return note(i, 'This draft is over.');
  const cur = turnOf(d);
  const team = teamOfUser(m, i.user.id);
  if (team !== cur[0]) return note(i, 'It\'s not your turn.');
  const c = findChampion(i.fields.getTextInputValue('name'));
  if (!c) return note(i, 'I couldn\'t find that champion — try another spelling.', 0xef4444);
  if (used(d).has(c.id)) return note(i, `**${c.name}** is already banned or picked.`, 0xef4444);
  const step = d.step;
  keepPicker(m, team, i);
  if (d.step !== step) return answer(i, pickerPayload(gid, m, team));
  d.hover = { id: c.id };
  queueEdit(i.client, m, 'board').catch(() => {});
  const v = viewOf(d, team);
  if (!c.roles.includes(v.tab)) v.tab = c.roles[0] ?? v.tab;
  v.page = Math.floor(Math.max(0, pool(v.tab).findIndex((x) => x.id === c.id)) / PER_PAGE); // show the page it's on
  return answer(i, pickerPayload(gid, m, team));
}

/** Captain changed by staff: show it on the board/picker. */
function refresh(client, m) {
  if (!m.draft || m.draft.phase === 'done') return;
  queueEdit(client, m, 'board').catch(() => {});
  refreshPickers(m);
}

/** Something changed: wake up everyone watching on the website. */
function bump(m) {
  if (m.draft?.mode !== 'web') return;
  m.draft.v = (m.draft.v ?? 0) + 1;
  try { require('./draftweb').notify(m); } catch { /* website off */ }
}
/** 🔄 New draft (website): wipe picks and seats, same link. */
async function reset(client, gid, m) {
  const d = m.draft;
  if (!d || d.mode !== 'web') return;
  clearTimeout(timers.get(m.id)); timers.delete(m.id);
  Object.assign(d, { startsAt: null, confirm: null, fix: null, epoch: (d.epoch ?? 0) + 1, phase: 'ready', ready: { 1: false, 2: false }, seats: { 1: null, 2: null }, step: 0, bans: { 1: [], 2: [] }, picks: { 1: [], 2: [] }, hover: null, endsAt: null });
  delete m.draftResult;
  I().store.save();
  bump(m);
  await queueEdit(client, m, 'board');
}
const webBoard = (client, m) => { I().store.save(); queueEdit(client, m, 'board').catch(() => {}); };

function init(client) {
  warm().then((ok) => ok && syncChampionEmojis(client)).catch(() => {});
  try { require('./draftweb').start(client); } catch (err) { console.error('[draftweb] start', err); }
}

module.exports = {
  name: 'draft', prefix: 'dr', commands: [], commandNames: [], onButton, onModal, init, start, tick, refresh, draftMode, warm, findChampion,
  sandbox, boardPayload, pickerPayload, browsePayload, boardImage, gridImage, ORDER, _data: () => DATA, _timeout: timeout,
  _web: { fixApplied, rolesConfirmed, turnOf, used, apply, begin, serial, schedule, timeout, randomFor, nextRole, phaseName, TURN_MS, bump, reset, board: webBoard },
};
