// ─── 🗺️ Valorant map veto on the draft website ──────────────
// One link per match (the same website as the League draft): pick Blue captain, Red captain or spectator.
//   1. Both captains press Ready
//   2. 🪙 Coin flip — the coin is blue on one side and red on the other
//   3. The winner picks Attack or Defense (random if they don't pick in time)
//   4. A random set of maps (default 7, from ALL Valorant maps) — captains take turns banning, the coin-flip loser first
//   5. The last map standing is played → the lobby shows the map and who starts on which side
// Bots play in test matches. "🔄 New Veto" starts over. The board can switch this off (back to Discord buttons, or a random map).

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, EmbedBuilder,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { fail } = require('../../util/embeds');
const MAPS = require('./maps');

const IH = () => require('./index');
const WEB = () => require('./draftweb');
const COIN_MS = 4200;
const SIDE_MS = 20_000;
const BAN_MS = 30_000;
const BOT_MS = 1500;

const MODES = { web: ['Website', '🌐'], discord: ['In Discord', '🎯'], off: ['Off · random map', '🎲'] };
/** How Valorant picks its map: 'web' (this), 'discord' (veto buttons in the lobby) or 'off' (random map). */
const mode = (gid) => store.guild(gid).inhouse?.valVeto ?? 'web';
const useWeb = (gid) => mode(gid) === 'web' && WEB().running();

/** A random set of maps from every standard Valorant map (falls back to the board's map pool). */
function pool(gid) {
  const all = MAPS.allMaps?.('val') ?? [];
  const list = all.length >= 3 ? all : IH()._.gameCfg(gid, 'val').maps ?? IH()._.GAMES.val.defaultMaps ?? [];
  const p = list.slice();
  for (let k = p.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [p[k], p[j]] = [p[j], p[k]]; }
  const size = Math.max(2, Math.min(IH()._.settings.vetoPoolSize ?? 7, p.length));
  return { pool: p.slice(0, size), banned: [], turn: 0 };
}

const fresh = (key, epoch) => ({ mode: 'web', key, epoch, v: 1, seats: { 1: null, 2: null }, ready: { 1: false, 2: false },
  phase: 'ready', coin: null, sides: null, firstBan: null, banBy: [], endsAt: null, hover: null });
const other = (t) => (t === 1 ? 2 : 1);
const left = (v) => v.pool.filter((x) => !v.banned.includes(x));
/** Whose ban it is: the coin-flip loser first, then alternating. */
function turnOf(m) {
  const w = m.veto?.web;
  if (!w) return null;
  if (w.phase === 'side') return w.coin;
  if (w.phase !== 'ban') return null;
  return m.veto.banned.length % 2 === 0 ? w.firstBan : other(w.firstBan);
}
const msFor = (phase) => (phase === 'coin' ? COIN_MS : phase === 'side' ? SIDE_MS : BAN_MS);

// ── Serial actions & timers ────────────────────────────────
const chains = new Map();
function serial(id, fn) {
  const next = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
  chains.set(id, next.catch(() => {}));
  return next;
}
const timers = new Map();
let client = null;

function bump(gid, m) {
  const w = m.veto.web;
  w.v = (w.v ?? 0) + 1;
  store.save();
  WEB().wake?.(w.key, (token) => state(m, token));
  queueCard(gid, m);
}

/** (Re)arm the turn timer and let bots act. */
function schedule(gid, m) {
  clearTimeout(timers.get(m.id));
  const w = m.veto?.web;
  if (!w || m.status !== 'live' || !['coin', 'side', 'ban'].includes(w.phase)) return;
  const turn = turnOf(m);
  const bot = turn && w.seats[turn] === 'bot';
  const delay = Math.max(0, Math.min(bot && w.phase !== 'coin' ? BOT_MS : Infinity, (w.endsAt ?? Date.now()) - Date.now()));
  timers.set(m.id, setTimeout(() => serial(m.id, () => timeout(gid, m)).catch((err) => console.error('[mapveto] timer', err)), delay));
}

async function timeout(gid, m) {
  const w = m.veto?.web;
  if (!w || m.status !== 'live') return;
  if (w.phase === 'coin') return toSide(gid, m);
  if (w.phase === 'side') return chooseSide(gid, m, w.coin, Math.random() < 0.5 ? 'attack' : 'defense');
  if (w.phase === 'ban') {
    const l = left(m.veto);
    const pick = w.hover && l.includes(w.hover) ? w.hover : l[Math.floor(Math.random() * l.length)];
    return ban(gid, m, turnOf(m), pick);
  }
}

// ── The flow ───────────────────────────────────────────────
function begin(gid, m) {
  const w = m.veto.web;
  w.phase = 'coin';
  w.coin = Math.random() < 0.5 ? 1 : 2;
  w.endsAt = Date.now() + COIN_MS;
  bump(gid, m);
  schedule(gid, m);
}
function toSide(gid, m) {
  const w = m.veto.web;
  w.phase = 'side';
  w.endsAt = Date.now() + SIDE_MS;
  bump(gid, m);
  schedule(gid, m);
}
function chooseSide(gid, m, team, choice) {
  const w = m.veto.web;
  w.sides = { [team]: choice, [other(team)]: choice === 'attack' ? 'defense' : 'attack' };
  w.firstBan = other(w.coin);
  w.phase = 'ban';
  w.hover = null;
  w.endsAt = Date.now() + BAN_MS;
  bump(gid, m);
  schedule(gid, m);
}
async function ban(gid, m, team, map) {
  const v = m.veto;
  const w = v.web;
  v.banned.push(map);
  w.banBy.push(team);
  v.turn = v.banned.length;
  w.hover = null;
  const l = left(v);
  if (l.length <= 1) return finish(gid, m, l[0]);
  w.endsAt = Date.now() + BAN_MS;
  bump(gid, m);
  schedule(gid, m);
}
async function finish(gid, m, map) {
  const w = m.veto.web;
  clearTimeout(timers.get(m.id));
  w.phase = 'done';
  w.endsAt = null;
  m.map = map;
  m.mapSides = w.sides;
  const cfg = IH()._.gameCfg(gid, m.game);
  cfg.recentMaps = [...(cfg.recentMaps ?? []), map].slice(-(IH()._.settings.avoidRecentMaps ?? 3));
  bump(gid, m);
  IH()._.log(client, gid, `🗺️ VAL match **#${m.id}**: veto done — **${MAPS.mapLabel(map)}** · Blue ${w.sides?.[1] === 'attack' ? 'attacks' : 'defends'} first`);
  const lobby = await client?.channels.fetch(m.channels.lobby).catch(() => null);
  await lobby?.messages.edit(m.lobbyMessageId, { ...IH()._.lobbyPayload(gid, m), allowedMentions: { parse: [] } }).catch(() => {});
  IH().refreshOngoing?.(client, gid).catch?.(() => {});
}

/** Start over (same link, both seats open, new maps). */
function reset(gid, m) {
  const old = m.veto.web;
  Object.assign(m.veto, pool(gid));
  m.veto.web = fresh(old.key, (old.epoch ?? 0) + 1);
  m.veto.web.cardId = old.cardId;
  m.veto.web.cardCh = old.cardCh;
  m.veto.web.v = (old.v ?? 0) + 1;
  m.map = null;
  m.mapSides = null;
  clearTimeout(timers.get(m.id));
  bump(gid, m);
}

// ── Discord card in the lobby ──────────────────────────────
function cardPayload(gid, m) {
  const w = m.veto.web;
  const url = WEB().urlForVeto?.(m);
  const c = new ContainerBuilder();
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const text = (t) => new TextDisplayBuilder().setContent(t);
  const side = (t) => (w.sides?.[t] === 'attack' ? '⚔️ Attack' : '🛡️ Defense');
  if (w.phase === 'done' && m.map) {
    const info = MAPS.mapInfo(m.game, m.map);
    c.setAccentColor(colors.success).addTextDisplayComponents(text(`-# ${IH()._.GAMES.val.logo} MAP VETO · MATCH #${m.id}\n# 🗺️ ${MAPS.mapParts(m.map).name.toUpperCase()}\n` +
      `🔵 **Blue** starts on **${side(1)}** · 🔴 **Red** starts on **${side(2)}**`));
    if (info.image) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(info.image).setDescription(m.map)));
    const bans = m.veto.banned.map((x, k) => `${w.banBy[k] === 1 ? '🔵' : '🔴'} ~~${MAPS.mapParts(x).name}~~`).join(' · ');
    if (bans) c.addSeparatorComponents(sep()).addTextDisplayComponents(text(`-# ❌ Banned: ${bans}`));
  } else {
    const st = (t) => (w.seats[t] === 'bot' ? '🤖 bot' : w.seats[t] ? (w.ready[t] || w.phase !== 'ready' ? '✅ ready' : '⏳ joined') : '⏳ open');
    const now = { ready: 'Waiting for both captains to press **Ready**', coin: '🪙 **Flipping the coin…**',
      side: `🪙 **${w.coin === 1 ? 'Blue' : 'Red'} won the toss** and is choosing Attack or Defense`,
      ban: `🚫 **${turnOf(m) === 1 ? 'Blue' : 'Red'}** is banning · ${left(m.veto).length} maps left` }[w.phase] ?? '';
    c.setAccentColor(IH()._.GAMES.val.color).addTextDisplayComponents(text(`-# ${IH()._.GAMES.val.logo} MAP VETO · MATCH #${m.id}\n## 🗺️ Map Veto on the Website\n` +
      'Open the link and pick your side: 🔵 **Blue captain**, 🔴 **Red captain** or 👀 **spectator**.\n' +
      '-# 🪙 Coin flip → the winner picks Attack or Defense → captains ban maps, coin-flip loser first → the last map standing is played.'))
      .addSeparatorComponents(sep())
      .addTextDisplayComponents(text(`🔵 Blue: ${st(1)} · 🔴 Red: ${st(2)}\n${now}\n-# Captains for this match: ${m.captains.map((u, k) => `<@${u}> (${k ? 'Red' : 'Blue'})`).join(' · ')}`));
  }
  const row = new ActionRowBuilder();
  if (url) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(w.phase === 'done' ? 'View Veto' : 'Open Veto').setEmoji('🌐'));
  if (w.phase !== 'done' && m.status === 'live') row.addComponents(new ButtonBuilder().setCustomId(`mv:new:${m.id}`).setLabel('New Veto').setEmoji('🔄').setStyle(ButtonStyle.Secondary));
  if (row.components.length) c.addActionRowComponents(row);
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
const cardTimers = new Map();
function queueCard(gid, m) {
  const w = m.veto?.web;
  if (!w?.cardId || cardTimers.has(m.id)) return;
  cardTimers.set(m.id, setTimeout(async () => {
    cardTimers.delete(m.id);
    const ch = await client?.channels.fetch(w.cardCh).catch(() => null);
    await ch?.messages.edit(w.cardId, cardPayload(gid, m)).catch(() => {});
  }, 1200));
}

/** Called once both captains are known (instead of the Discord veto buttons). */
async function start(cl, gid, m, lobby) {
  client = cl ?? client;
  if (m.veto.web) return true;
  m.veto.web = fresh(WEB().newKey(10), 0);
  const msg = await lobby.send(cardPayload(gid, m)).catch((err) => { console.error('[mapveto] card', err.message); return null; });
  if (!msg) { delete m.veto.web; return false; }
  m.veto.web.cardId = msg.id;
  m.veto.web.cardCh = lobby.id;
  store.save();
  return true;
}

// ── The website ────────────────────────────────────────────
const bountyCache = new Map();
function bountiesOf(gid, m) {
  if (!m.bounties?.length) return [];
  const hit = bountyCache.get(m.id);
  if (hit) return hit;
  bountyCache.set(m.id, []);
  IH()._.bountyCards(client, gid, m).then((list) => { bountyCache.set(m.id, list); bump(gid, m); }).catch(() => bountyCache.delete(m.id));
  return [];
}
function teamOf(w, token) { return token ? (w.seats[1] === token ? 1 : w.seats[2] === token ? 2 : 0) : 0; }

function state(m, token) {
  const v = m.veto;
  const w = v.web;
  const gid = m.gid;
  const seat = (t) => (w.seats[t] === 'bot' ? 'bot' : w.seats[t] ? 'taken' : null);
  return {
    v: w.v ?? 0, epoch: w.epoch ?? 0, matchId: m.id, test: !!m.test,
    phase: m.status !== 'live' && w.phase !== 'done' ? 'over' : w.phase,
    seats: { 1: seat(1), 2: seat(2) }, ready: w.ready, you: teamOf(w, token),
    coin: w.phase === 'ready' ? null : w.coin, sides: w.sides, firstBan: w.firstBan, turn: turnOf(m),
    endsAt: w.endsAt, now: Date.now(), turnMs: msFor(w.phase), hover: w.hover,
    pool: v.pool.map((x) => ({ name: MAPS.mapParts(x).name, id: x, image: MAPS.mapInfo('val', x).image })),
    banned: v.banned, banBy: w.banBy, map: w.phase === 'done' ? m.map : null,
    watching: WEB().watching?.(w.key) ?? 0, bounties: w.phase === 'done' ? bountiesOf(gid, m) : [],
  };
}

/** POST /api/v/<key>/action */
async function act(gid, m, b) {
  const w = m.veto.web;
  const token = typeof b.token === 'string' ? b.token : null;
  const team = Number(b.team) === 2 ? 2 : Number(b.team) === 1 ? 1 : 0;
  const mine = teamOf(w, token);
  if (b.action === 'restart') {
    if (!m.test && !mine) return { error: 'Only a captain can restart the veto.' };
    await serial(m.id, () => reset(gid, m)); return { ok: true };
  }
  if (m.status !== 'live') return { error: 'This match is over.' };
  if (w.phase === 'done') return { error: 'The veto is already finished.' };

  if (b.action === 'join' || b.action === 'takeover') {
    if (!team) return { error: 'Pick a side.' };
    const taken = w.seats[team];
    if (taken && taken !== token && b.action !== 'takeover') return { error: `${team === 1 ? 'Blue' : 'Red'} already has a captain.` };
    const t = token && (mine === team || !mine) ? token : WEB().newKey(16);
    if (mine && mine !== team) { w.seats[mine] = null; w.ready[mine] = false; }
    w.seats[team] = t;
    if (w.phase === 'ready' && b.action === 'takeover') w.ready[team] = false;
    bump(gid, m);
    schedule(gid, m);
    return { ok: true, token: t };
  }
  if (b.action === 'bot') {
    if (!m.test) return { error: 'Bots can only play in test matches.' };
    if (!team || (w.seats[team] && w.seats[team] !== 'bot')) return { error: 'That side is taken.' };
    w.seats[team] = 'bot';
    w.ready[team] = true;
    bump(gid, m);
    if (w.phase === 'ready' && w.ready[1] && w.ready[2]) await serial(m.id, () => begin(gid, m));
    else schedule(gid, m);
    return { ok: true };
  }
  if (!mine) return { error: 'Join as Blue or Red captain first.' };
  if (b.action === 'leave') {
    w.seats[mine] = null;
    w.ready[mine] = false;
    bump(gid, m);
    return { ok: true, token: null };
  }
  if (b.action === 'ready') {
    if (w.phase !== 'ready') return { ok: true };
    w.ready[mine] = true;
    bump(gid, m);
    if (w.ready[1] && w.ready[2]) await serial(m.id, () => begin(gid, m));
    return { ok: true };
  }
  if (b.action === 'side') {
    if (w.phase !== 'side') return { error: 'It\'s not time to pick a side.' };
    if (w.coin !== mine) return { error: 'The other captain won the coin flip.' };
    if (!['attack', 'defense'].includes(b.side)) return { error: 'Pick Attack or Defense.' };
    let err = null;
    await serial(m.id, () => { if (w.phase !== 'side') { err = 'Too late — the time ran out.'; return; } chooseSide(gid, m, mine, b.side); });
    return err ? { error: err } : { ok: true };
  }
  if (b.action === 'hover' || b.action === 'ban') {
    if (w.phase !== 'ban' || turnOf(m) !== mine) return { error: 'It\'s not your turn.' };
    const map = m.veto.pool.find((x) => x === b.map);
    if (!map || m.veto.banned.includes(map)) return { error: 'That map is already banned.' };
    if (b.action === 'hover') { w.hover = map; bump(gid, m); return { ok: true }; }
    const count = m.veto.banned.length;
    let err = null;
    await serial(m.id, () => {
      if (m.veto.banned.length !== count || turnOf(m) !== mine) { err = 'Too late — the turn moved on.'; return; }
      return ban(gid, m, mine, map);
    });
    return err ? { error: err } : { ok: true };
  }
  return { error: 'Unknown action.' };
}

// ── Discord buttons (🔄 New Veto) ──────────────────────────
async function onButton(i) {
  const [, action, mid] = i.customId.split(':');
  const gid = i.guildId;
  const m = IH()._.ih(gid).matches[mid];
  if (!m?.veto?.web || m.status !== 'live') return fail(i, 'This veto is no longer active.');
  if (!m.captains.includes(i.user.id) && !IH()._.isStaff(i.member, gid)) return fail(i, 'Only the captains or inhouse staff can restart the veto.');
  if (action === 'new') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🔄 Start the Veto Over?')
      .setDescription('Both captain spots open up, a new set of maps is drawn and the coin is flipped again. The link stays the same.')],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mv:new2:${m.id}`).setLabel('Yes, start over').setEmoji('🔄').setStyle(ButtonStyle.Danger))] });
  }
  if (action === 'new2') {
    client = i.client;
    await serial(m.id, () => reset(gid, m));
    IH()._.log(i.client, gid, `🔄 <@${i.user.id}> restarted the map veto for VAL match **#${m.id}**`);
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🔄 Veto Restarted').setDescription('Same link — both captains pick their side again.')], components: [] });
  }
}

/** After a restart of the bot: running vetoes continue with a fresh timer. */
function init(cl) {
  client = cl;
  for (const gid of store.guildIds()) {
    for (const m of Object.values(store.guild(gid).inhouse?.matches ?? {})) {
      const w = m.veto?.web;
      if (m.status !== 'live' || !w || w.phase === 'done') continue;
      m.gid ??= gid;
      if (w.phase === 'coin') { w.phase = 'side'; }
      if (['side', 'ban'].includes(w.phase)) w.endsAt = Date.now() + msFor(w.phase);
      schedule(gid, m);
    }
  }
}

module.exports = {
  name: 'mapveto', prefix: 'mv', commands: [], commandNames: [], onButton, init,
  MODES, mode, useWeb, pool, start, state, act, cardPayload, _: { turnOf, reset, timeout, serial, COIN_MS },
};
