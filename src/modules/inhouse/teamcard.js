// ─── 🖼️ Team card: both teams with profile pictures ──────────
// A picture for the match lobby: 🔵 Blue on the left, 🔴 Red on the right, each player with their
// Discord profile picture, name, rank emblem and role. It's served by the bot's own draft website
// (draftweb.js → /card/<guild>/<match>.png), so the lobby can show it without re-uploading files.
// If the website isn't running, the lobby just shows the text version.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const I = () => require('./index')._;
const G = () => require('./games');
const ASSETS = path.join(__dirname, '..', '..', '..', 'assets');
const FONTS = ['Poppins-Bold.ttf', 'Poppins-Medium.ttf'].map((f) => path.join(ASSETS, 'fonts', f)).filter((f) => fs.existsSync(f));
const ROLE_ICON = (game, role) => {
  const f = path.join(ASSETS, 'emojis', `${game}_${role}.png`);
  return fs.existsSync(f) ? fs.readFileSync(f).toString('base64') : null;
};

const bufCache = new Map(); // url → base64 (avatars, emblems)
const cards = new Map(); // key → PNG buffer
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
/** Keep characters the font can draw (Latin letters incl. æøå, digits, punctuation); drop emoji etc. */
const clean = (s) => String(s ?? '').replace(/[^ -ɏ]/g, '').replace(/\s+/g, ' ').trim();

async function b64(url) {
  if (!url) return null;
  if (bufCache.has(url)) return bufCache.get(url);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (res.status !== 200) return null;
    const v = Buffer.from(await res.arrayBuffer()).toString('base64');
    if (bufCache.size > 400) bufCache.delete(bufCache.keys().next().value);
    bufCache.set(url, v);
    return v;
  } catch { return null; }
}

/** Changes whenever the teams/captains/ranks change → new picture URL, so Discord fetches it again. */
function keyOf(m) {
  const s = JSON.stringify([m.id, m.teams.map((t) => t.map((p) => [p.userId, p.role])), m.captainPick ? null : m.captains, m.status === 'done' ? m.winner : 0, 2]);
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
}

const WORDS = { I: 'Iron', B: 'Bronze', S: 'Silver', G: 'Gold', P: 'Plat', E: 'Emerald', D: 'Diamond', M: 'Master', GM: 'Grandmaster', C: 'Challenger' };
/** "G3" → "Gold 3", "M 120 LP" → "Master 120 LP". */
const longRank = (s) => String(s).replace(/^(GM|[IBSGPEDMC])\s?(.*)$/, (_, t, rest) => `${WORDS[t]} ${rest}`.trim());

async function playerInfo(client, gid, game, p) {
  const { profileOf, isDummy } = I();
  const { rankText, isUnranked, lolShort } = G();
  const prof = profileOf(gid, p.userId, game);
  let name; let avatar;
  if (isDummy(p.userId)) { name = `Dummy ${Number(String(p.userId).slice(-2))}`; avatar = 'https://cdn.discordapp.com/embed/avatars/0.png'; }
  else {
    const guild = client?.guilds?.cache?.get(gid);
    const mem = guild ? await guild.members.fetch(p.userId).catch(() => null) : null;
    const user = mem?.user ?? await client?.users?.fetch(p.userId).catch(() => null);
    name = clean(mem?.displayName) || clean(user?.globalName) || clean(user?.username) || 'Player';
    avatar = (mem ?? user)?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? 'https://cdn.discordapp.com/embed/avatars/1.png';
  }
  let rank = rankText(game, prof, p.role ?? undefined);
  if (game === 'lol' && prof && !isUnranked(prof)) rank = `Peak ${longRank(lolShort(prof))}`;
  const tier = !prof ? null : game === 'ow' ? (prof.ranks?.[p.role]?.tier ?? null) : (isUnranked(prof) ? null : prof.tier);
  const emoji = tier ? require('./rankicons').rankEmoji(game, tier) : '';
  const emojiId = emoji.match(/:(\d+)>$/)?.[1];
  return { name, avatar, rank: clean(rank), emblem: emojiId ? `https://cdn.discordapp.com/emojis/${emojiId}.png?size=96` : null, role: p.role };
}

async function render(client, gid, m) {
  const key = keyOf(m);
  if (cards.has(key)) return cards.get(key);
  let Resvg;
  try { ({ Resvg } = require('@resvg/resvg-js')); } catch { return null; }
  const game = m.game;
  const teams = await Promise.all(m.teams.map((t) => Promise.all(t.map((p) => playerInfo(client, gid, game, p)))));
  const imgs = {};
  await Promise.all(teams.flat().flatMap((x) => [x.avatar, x.emblem]).filter(Boolean).map(async (u) => { imgs[u] = await b64(u); }));
  // Chunky on purpose: Discord shrinks the picture to the message width, so the faces must start big.
  const W = 1000; const ROW = 128; const GAP = 12; const TOP = 84; const n = Math.max(...m.teams.map((t) => t.length));
  const H = TOP + n * ROW + 24;
  const BL = '#4f8ff7'; const RD = '#f05252'; const GOLD = '#d9b56e'; const AV = 96;
  const parts = [];
  let clip = 0;
  const avg = (t) => Math.round((m.totals?.[t] ?? 0) / Math.max(1, m.teams[t].length));
  const won = (t) => m.status === 'done' && m.winner === t + 1;
  const head = (t) => {
    const x = t ? W - 28 : 28; const anchor = t ? 'end' : 'start'; const color = t ? RD : BL;
    parts.push(`<text x="${x}" y="52" font-family="Poppins" font-weight="700" font-size="30" fill="${color}" text-anchor="${anchor}" letter-spacing="2">${t ? 'RED SIDE' : 'BLUE SIDE'}</text>`);
    parts.push(`<text x="${t ? W - 210 : 210}" y="51" font-family="Poppins" font-weight="500" font-size="19" fill="#a99cc9" text-anchor="${anchor}">avg ${avg(t)}${won(t) ? '  ·  WINNERS' : ''}</text>`);
  };
  head(0); head(1);
  parts.push(`<text x="${W / 2}" y="${TOP + (n * ROW) / 2 + 8}" font-family="Poppins" font-weight="700" font-size="40" fill="#4a3d6b" text-anchor="middle">VS</text>`);
  const capOf = (t) => (m.captainPick ? null : m.captains?.[t]);
  teams.forEach((team, t) => team.forEach((pl, k) => {
    const y = TOP + k * ROW;
    const left = t === 0;
    const x0 = left ? 20 : W / 2 + 34; const x1 = left ? W / 2 - 34 : W - 20;
    const color = left ? BL : RD;
    const h = ROW - GAP;
    parts.push(`<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${h}" rx="18" fill="url(#${left ? 'gb' : 'gr'})" stroke="${left ? 'rgba(79,143,247,0.35)' : 'rgba(240,82,82,0.35)'}" stroke-width="1.5"/>`);
    const ax = left ? x0 + 12 : x1 - 12 - AV; const ay = y + (h - AV) / 2;
    const isCap = capOf(t) === m.teams[t][k].userId;
    clip++;
    const av = imgs[pl.avatar]; const r = AV / 2;
    parts.push(`<clipPath id="a${clip}"><circle cx="${ax + r}" cy="${ay + r}" r="${r}"/></clipPath>` +
      (av ? `<image href="data:image/png;base64,${av}" x="${ax}" y="${ay}" width="${AV}" height="${AV}" clip-path="url(#a${clip})" preserveAspectRatio="xMidYMid slice"/>` : `<circle cx="${ax + r}" cy="${ay + r}" r="${r}" fill="#2a2440"/>`) +
      `<circle cx="${ax + r}" cy="${ay + r}" r="${r + 1.5}" fill="none" stroke="${isCap ? GOLD : color}" stroke-width="${isCap ? 4.5 : 3}"/>`);
    const tx = left ? ax + AV + 18 : ax - 18; const anchor = left ? 'start' : 'end';
    const name = pl.name.length > 16 ? `${pl.name.slice(0, 15)}…` : pl.name;
    const mid = y + h / 2;
    if (isCap) parts.push(`<text x="${tx}" y="${mid - 30}" font-family="Poppins" font-weight="700" font-size="13" fill="${GOLD}" text-anchor="${anchor}" letter-spacing="2">CAPTAIN</text>`);
    parts.push(`<text x="${tx}" y="${mid + 2}" font-family="Poppins" font-weight="700" font-size="26" fill="#f3f0fa" text-anchor="${anchor}">${esc(name)}</text>`);
    const em = pl.emblem && imgs[pl.emblem]; const ES = 30;
    const ex = left ? tx : tx - ES;
    if (em) parts.push(`<image href="data:image/png;base64,${em}" x="${ex}" y="${mid + 10}" width="${ES}" height="${ES}"/>`);
    parts.push(`<text x="${left ? tx + (em ? ES + 7 : 0) : tx - (em ? ES + 7 : 0)}" y="${mid + 32}" font-family="Poppins" font-weight="500" font-size="18" fill="#b9b0d0" text-anchor="${anchor}">${esc(pl.rank)}</text>`);
    const ri = pl.role && ROLE_ICON(game, pl.role);
    if (ri) parts.push(`<image href="data:image/png;base64,${ri}" x="${left ? x1 - 50 : x0 + 16}" y="${mid - 17}" width="34" height="34" opacity="0.85"/>`);
  }));
  const defs = '<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24133f"/><stop offset="0.55" stop-color="#110b1e"/><stop offset="1" stop-color="#07050c"/></linearGradient>' +
    '<radialGradient id="glow" cx="0.5" cy="0" r="0.7"><stop offset="0" stop-color="#8b3eff" stop-opacity="0.35"/><stop offset="1" stop-color="#8b3eff" stop-opacity="0"/></radialGradient>' +
    '<linearGradient id="gb" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4f8ff7" stop-opacity="0.22"/><stop offset="1" stop-color="#4f8ff7" stop-opacity="0.04"/></linearGradient>' +
    '<linearGradient id="gr" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#f05252" stop-opacity="0.22"/><stop offset="1" stop-color="#f05252" stop-opacity="0.04"/></linearGradient></defs>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}<rect width="${W}" height="${H}" rx="22" fill="url(#bg)"/><rect width="${W}" height="${H}" rx="22" fill="url(#glow)"/>${parts.join('')}</svg>`;
  try {
    const opts = { fitTo: { mode: 'width', value: 1500 }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'Poppins' } };
    const rs = require('@resvg/resvg-js');
    const png = rs.renderAsync ? (await rs.renderAsync(svg, opts)).asPng() : new Resvg(svg, opts).render().asPng(); // off the main thread
    if (cards.size > 60) cards.delete(cards.keys().next().value);
    cards.set(key, png);
    return png;
  } catch (err) { console.warn('[teamcard]', err.message); return null; }
}

/** The picture's address for the lobby (null if the website isn't running). */
function urlFor(gid, m) {
  const web = require('./draftweb');
  const base = web.publicBase();
  return base ? `${base}/card/${gid}/${m.id}.png?k=${keyOf(m)}&s=${web.cardSig(gid, m.id)}` : null;
}

module.exports = { render, urlFor, keyOf };
