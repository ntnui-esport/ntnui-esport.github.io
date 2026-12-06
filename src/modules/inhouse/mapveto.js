// ─── 🗺️ Valorant map veto on the draft website ──────────────
// One link per match (the same website as the League draft). The flow:
//   1. The map pool is drawn and shown straight away — teams can look at it and plan, no countdown.
//   2. Both captains press Ready (and can un-ready while they talk).
//   3. 🪙 Coin toss → the winner picks Attack or Defense (random if they don't pick in time).
//   4. The coin-toss loser bans first, then captains alternate until one map is left.
//   5. The last map standing is revealed → the Discord lobby shows the map and the starting sides.
//
// Who is who: players open the veto with 🔑 My Veto Link (a link signed by the bot), so the server knows
// which team they're on. Only a player of a team can take that team's captain seat; the match captain gets
// their seat back on any device. Spectators can only watch. Test matches stay open to everyone (and bots).
// Every change runs one at a time per match (serial) and is checked again at that moment, so double
// clicks, late clicks and old timers can't break the veto. Everything is saved, so a bot restart picks up
// where it left off. The board can switch this off (back to Discord buttons, or a random map).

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
const GRACE_MS = 3000; // hidden extra time after the clock hits 0 (people click on the last second)
const BOT_MS = 1500;
const FIX_MS = 60_000; // a change request waits this long for an answer; a finished veto can be fixed this long
const SIDES = ['attack', 'defense'];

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

const fresh = (key, epoch) => ({ mode: 'web', key, epoch, v: 1, seats: { 1: null, 2: null }, seatWho: { 1: null, 2: null }, ready: { 1: false, 2: false },
  phase: 'ready', coin: null, sides: null, firstBan: null, banBy: [], banAt: [], banAuto: [], endsAt: null, hover: null, fix: null, finishedAt: null });
const other = (t) => (t === 1 ? 2 : 1);
const Side = (t) => (t === 1 ? 'Blue' : 'Red');
const left = (v) => v.pool.filter((x) => !v.banned.includes(x));
const live = (m) => m.status === 'live';
/** Whose move it is: the toss winner during the side pick; in the ban phase the toss loser first, then alternating. */
function turnOf(m) {
  const w = m.veto?.web;
  if (!w) return null;
  if (w.phase === 'side') return w.coin;
  if (w.phase !== 'ban') return null;
  return m.veto.banned.length % 2 === 0 ? w.firstBan : other(w.firstBan);
}
const msFor = (phase) => (phase === 'coin' ? COIN_MS : phase === 'side' ? SIDE_MS : BAN_MS);
/** Which team (1/2) a Discord user plays on in this match, or 0. */
const teamOfPlayer = (m, uid) => (!uid ? 0 : m.teams?.[0]?.some((p) => p.userId === uid) ? 1 : m.teams?.[1]?.some((p) => p.userId === uid) ? 2 : 0);
const fixLive = (w) => !!(w.fix && Date.now() - w.fix.at < FIX_MS);

// ── One change at a time per match ─────────────────────────
const chains = new Map();
function serial(id, fn) {
  const next = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
  const tail = next.catch(() => {});
  chains.set(id, tail);
  tail.then(() => { if (chains.get(id) === tail) chains.delete(id); }); // don't keep finished chains around
  return next;
}
const timers = new Map();
let client = null;

function bump(gid, m) {
  const w = m.veto.web;
  w.v = (w.v ?? 0) + 1;
  store.save();
  WEB().wake?.(w.key, (token, who) => state(m, token, who));
  queueCard(gid, m);
}

/** (Re)arm the turn timer and let bots act. A timer only fires for the exact moment it was set for. */
function schedule(gid, m) {
  clearTimeout(timers.get(m.id));
  timers.delete(m.id);
  const w = m.veto?.web;
  if (!w || !live(m) || !['coin', 'side', 'ban'].includes(w.phase)) return;
  const turn = turnOf(m);
  const bot = turn && w.seats[turn] === 'bot';
  const due = (w.endsAt ?? Date.now()) - Date.now() + (w.phase === 'coin' ? 0 : GRACE_MS);
  const delay = Math.max(0, bot && w.phase !== 'coin' ? Math.min(BOT_MS, due) : due);
  const sig = `${w.epoch}|${w.phase}|${m.veto.banned.length}`;
  timers.set(m.id, setTimeout(() => {
    timers.delete(m.id);
    serial(m.id, () => {
      const now = m.veto?.web;
      if (!now || `${now.epoch}|${now.phase}|${m.veto.banned.length}` !== sig) return null; // stale timer: the veto moved on
      return timeout(gid, m);
    }).catch((err) => console.error('[mapveto] timer', err));
  }, delay));
}

async function timeout(gid, m) {
  const w = m.veto?.web;
  if (!w || !live(m)) return ended(m);
  if (w.phase === 'coin') return toSide(gid, m);
  if (w.phase === 'side') return chooseSide(gid, m, w.coin, SIDES[Math.floor(Math.random() * 2)]);
  if (w.phase === 'ban') {
    const l = left(m.veto);
    const pick = w.hover && l.includes(w.hover) ? w.hover : l[Math.floor(Math.random() * l.length)];
    return ban(gid, m, turnOf(m), pick, w.seats[turnOf(m)] !== 'bot');
  }
  return null;
}

// ── The flow ───────────────────────────────────────────────
function begin(gid, m) {
  const w = m.veto.web;
  if (w.phase !== 'ready' || !w.ready[1] || !w.ready[2]) return;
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
async function ban(gid, m, team, map, auto = false) {
  const v = m.veto;
  const w = v.web;
  v.banned.push(map);
  w.banBy.push(team);
  (w.banAt ??= []).push(Date.now());
  (w.banAuto ??= []).push(!!auto);
  v.turn = v.banned.length;
  w.hover = null;
  if (w.fix) w.fix = null; // a new ban makes an open change request meaningless
  const l = left(v);
  if (l.length <= 1) return finish(gid, m, l[0]);
  w.endsAt = Date.now() + BAN_MS;
  bump(gid, m);
  schedule(gid, m);
  return null;
}
async function finish(gid, m, map) {
  const w = m.veto.web;
  clearTimeout(timers.get(m.id));
  timers.delete(m.id);
  w.phase = 'done';
  w.endsAt = null;
  w.finishedAt = Date.now();
  m.map = map;
  m.mapSides = w.sides;
  const cfg = IH()._.gameCfg(gid, m.game);
  cfg.recentMaps = [...(cfg.recentMaps ?? []), map].slice(-(IH()._.settings.avoidRecentMaps ?? 3));
  bump(gid, m);
  IH()._.log(client, gid, `🗺️ VAL match **#${m.id}**: veto done — **${MAPS.mapLabel(map)}** · Blue ${w.sides?.[1] === 'attack' ? 'attacks' : 'defends'} first`);
  await syncLobby(gid, m);
}
/** Put the lobby message (map + starting sides) in line with the veto. */
async function syncLobby(gid, m) {
  if (!client || !m.lobbyMessageId) return;
  const lobby = await client.channels.fetch(m.channels?.lobby).catch(() => null);
  if (!lobby) return console.warn(`[mapveto] match #${m.id}: lobby channel not found — the lobby message was not updated`);
  try { // the veto itself is already saved — a lobby problem must never undo or block it
    await lobby.messages.edit(m.lobbyMessageId, { ...IH()._.lobbyPayload(gid, m), allowedMentions: { parse: [] } });
  } catch (err) { console.warn(`[mapveto] match #${m.id}: lobby message not updated: ${err.message}`); }
  IH().refreshOngoing?.(client, gid)?.catch?.(() => {});
}

/** ✏️ Undo the last ban (approved by the other captain): the turn goes back to whoever banned it. */
async function applyFix(gid, m) {
  const v = m.veto;
  const w = v.web;
  const f = w.fix;
  w.fix = null;
  if (!f || v.banned.length !== f.n || v.banned[v.banned.length - 1] !== f.map || w.banBy[w.banBy.length - 1] !== f.team) { bump(gid, m); return false; }
  v.banned.pop(); w.banBy.pop(); w.banAt?.pop(); w.banAuto?.pop();
  v.turn = v.banned.length;
  const wasDone = w.phase === 'done';
  if (wasDone) {
    const cfg = IH()._.gameCfg(gid, m.game);
    if (cfg.recentMaps?.[cfg.recentMaps.length - 1] === m.map) cfg.recentMaps.pop();
    m.map = null;
    m.mapSides = null;
    w.finishedAt = null;
    w.phase = 'ban';
  }
  w.hover = null;
  w.endsAt = Date.now() + BAN_MS;
  bump(gid, m);
  schedule(gid, m);
  IH()._.log(client, gid, `✏️ VAL match **#${m.id}**: ${Side(f.team)}'s ban of **${MAPS.mapLabel(f.map)}** was undone (approved by ${Side(other(f.team))})`);
  if (wasDone) await syncLobby(gid, m);
  return true;
}

/** Start over (same link, both seats open, a new map pool). */
function reset(gid, m) {
  const old = m.veto.web;
  Object.assign(m.veto, pool(gid));
  m.veto.web = fresh(old.key, (old.epoch ?? 0) + 1);
  m.veto.web.cardId = old.cardId;
  m.veto.web.cardCh = old.cardCh;
  m.veto.web.v = (old.v ?? 0) + 1;
  const hadMap = !!m.map;
  m.map = null;
  m.mapSides = null;
  clearTimeout(timers.get(m.id));
  timers.delete(m.id);
  bump(gid, m);
  if (hadMap) syncLobby(gid, m).catch(() => {});
}

/** The match is over or cancelled: stop the clock and tell every open page. */
function ended(m) {
  clearTimeout(timers.get(m?.id));
  timers.delete(m?.id);
  const w = m?.veto?.web;
  if (!w) return null;
  w.endsAt = null;
  w.v = (w.v ?? 0) + 1;
  WEB().wake?.(w.key, (token, who) => state(m, token, who));
  bountyCache.delete(m.id);
  return null;
}

// ── Discord card in the lobby ──────────────────────────────
function cardPayload(gid, m) {
  const w = m.veto.web;
  const url = WEB().urlForVeto?.(m);
  const c = new ContainerBuilder();
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const text = (t) => new TextDisplayBuilder().setContent(t);
  const side = (t) => (w.sides?.[t] === 'attack' ? '⚔️ Attack' : '🛡️ Defense');
  const name = (x) => MAPS.mapParts(x).name;
  if (w.phase === 'done' && m.map) {
    const info = MAPS.mapInfo(m.game, m.map);
    c.setAccentColor(colors.success).addTextDisplayComponents(text(`-# ${IH()._.GAMES.val.logo} MAP VETO · MATCH #${m.id}\n# 🗺️ ${name(m.map).toUpperCase()}\n` +
      `🔵 **Blue** starts on **${side(1)}** · 🔴 **Red** starts on **${side(2)}**`));
    if (info.image) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(info.image).setDescription(m.map)));
    const bans = m.veto.banned.map((x, k) => `${w.banBy[k] === 1 ? '🔵' : '🔴'} ~~${name(x)}~~`).join(' · ');
    if (bans) c.addSeparatorComponents(sep()).addTextDisplayComponents(text(`-# ❌ Banned, in order: ${bans}`));
  } else {
    const st = (t) => (w.seats[t] === 'bot' ? '🤖 bot' : w.seats[t] ? (w.ready[t] || w.phase !== 'ready' ? '✅ ready' : '⏳ joined') : '⏳ open');
    const now = { ready: 'The map pool is out — talk it over, then both captains press **Ready**', coin: '🪙 **Coin toss…**',
      side: `🪙 **${Side(w.coin)} won the toss** and is choosing Attack or Defense`,
      ban: `🚫 **${Side(turnOf(m))}** is banning · ${left(m.veto).length} maps left` }[w.phase] ?? '';
    const poolLine = m.veto.pool.map((x) => (m.veto.banned.includes(x) ? `~~${name(x)}~~` : `**${name(x)}**`)).join(' · ');
    c.setAccentColor(IH()._.GAMES.val.color).addTextDisplayComponents(text(`-# ${IH()._.GAMES.val.logo} MAP VETO · MATCH #${m.id}\n## 🗺️ Map Veto on the Website\n` +
      'Players: press **🔑 My Veto Link** — captains are seated automatically. Everyone else can watch with 🌐 **Watch**.\n' +
      '-# The map pool is shown first so you can plan. Then: coin toss → the winner picks Attack or Defense → captains ban maps, coin-toss loser first → the last map standing is played.'))
      .addSeparatorComponents(sep())
      .addTextDisplayComponents(text(`🗺️ ${poolLine}\n🔵 Blue: ${st(1)} · 🔴 Red: ${st(2)}\n${now}\n-# Captains: ${m.captains.map((u, k) => `<@${u}> (${k ? 'Red' : 'Blue'})`).join(' · ')}`));
  }
  const row = new ActionRowBuilder();
  if (url && w.phase !== 'done' && live(m)) row.addComponents(new ButtonBuilder().setCustomId(`mv:mylink:${m.id}`).setLabel('My Veto Link').setEmoji('🔑').setStyle(ButtonStyle.Primary));
  if (url) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(w.phase === 'done' ? 'View Veto' : 'Watch').setEmoji('🌐'));
  if (live(m)) row.addComponents(new ButtonBuilder().setCustomId(`mv:new:${m.id}`).setLabel('New Veto').setEmoji('🔄').setStyle(ButtonStyle.Secondary));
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
    if (!ch) return;
    await ch.messages.edit(w.cardId, cardPayload(gid, m)).catch((err) => console.warn(`[mapveto] match #${m.id}: veto card not updated: ${err.message}`));
  }, 1200));
}

/** Called once both captains are known (instead of the Discord veto buttons). */
async function start(cl, gid, m, lobby) {
  client = cl ?? client;
  if (m.veto.web) return true;
  MAPS.warm('val').catch(() => {});
  m.gid ??= gid;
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
  if (bountyCache.size > 50) bountyCache.delete(bountyCache.keys().next().value);
  IH()._.bountyCards(client, gid, m).then((list) => { bountyCache.set(m.id, list); bump(gid, m); }).catch(() => bountyCache.delete(m.id));
  return [];
}
function teamOf(w, token) { return token ? (w.seats[1] === token ? 1 : w.seats[2] === token ? 2 : 0) : 0; }

function state(m, token, who = null) {
  const v = m.veto;
  const w = v.web;
  const gid = m.gid;
  const seat = (t) => (w.seats[t] === 'bot' ? 'bot' : w.seats[t] ? 'taken' : null);
  const players = WEB().playersOf?.(m) ?? { 1: [], 2: [] };
  const capName = (t) => {
    const k = (m.teams?.[t - 1] ?? []).findIndex((p) => p.userId === m.captains?.[t - 1]);
    return k >= 0 ? players[t]?.[k]?.name ?? null : null;
  };
  const myTeam = teamOfPlayer(m, who);
  const fixOpenUntil = w.phase === 'done' && w.finishedAt ? w.finishedAt + FIX_MS : null;
  return {
    v: w.v ?? 0, epoch: w.epoch ?? 0, matchId: m.id, test: !!m.test,
    phase: !live(m) && w.phase !== 'done' ? 'over' : w.phase, live: live(m),
    seats: { 1: seat(1), 2: seat(2) }, ready: w.ready, you: teamOf(w, token),
    me: who ? { team: myTeam, captain: !!myTeam && m.captains?.[myTeam - 1] === who } : null,
    coin: w.phase === 'ready' ? null : w.coin, sides: w.sides, firstBan: w.firstBan, turn: turnOf(m),
    endsAt: w.endsAt, now: Date.now(), turnMs: msFor(w.phase), hover: w.hover,
    pool: v.pool.map((x) => ({ name: MAPS.mapParts(x).name, id: x, image: MAPS.mapInfo('val', x).image })),
    banned: v.banned, banBy: w.banBy, banAuto: w.banAuto ?? [], map: w.phase === 'done' ? m.map : null,
    step: v.banned.length, total: Math.max(0, v.pool.length - 1),
    watching: WEB().watching?.(w.key) ?? 0, bounties: w.phase === 'done' ? bountiesOf(gid, m) : [],
    players, captains: { 1: capName(1), 2: capName(2) },
    fix: fixLive(w) ? { team: w.fix.team, map: w.fix.map, left: FIX_MS - (Date.now() - w.fix.at) } : null,
    fixUntil: fixOpenUntil && Date.now() < fixOpenUntil ? fixOpenUntil : null,
  };
}

/** POST /api/v/<key>/action — every change is checked and made inside the match's serial chain. */
function act(gid, m, b) {
  m.gid ??= gid;
  return serial(m.id, () => actNow(gid, m, b)).catch((err) => {
    console.error(`[mapveto] match #${m.id} action ${String(b?.action).slice(0, 20)}`, err);
    return { error: 'Something went wrong — try again.' };
  });
}
async function actNow(gid, m, b) {
  const w = m.veto.web;
  const token = typeof b.token === 'string' ? b.token : null;
  const team = Number(b.team) === 2 ? 2 : Number(b.team) === 1 ? 1 : 0;
  const mine = teamOf(w, token);
  const who = typeof b.who === 'string' ? b.who : null;
  const whoTeam = teamOfPlayer(m, who);
  if (fixLive(w) === false && w.fix) w.fix = null;

  if (!live(m)) return { error: 'This match is over — the veto can\'t be changed anymore.' };

  if (b.action === 'restart') {
    if (!m.test && !mine) return { error: 'Only a captain can restart the veto.' };
    if (w.phase === 'done' && !m.test) return { error: 'The veto is finished. Ask inhouse staff to restart it from the Discord lobby.' };
    reset(gid, m);
    IH()._.log(client, gid, `🔄 ${Side(mine || 1)} captain restarted the map veto for VAL match **#${m.id}** on the website`);
    return { ok: true, token: null };
  }

  // ✏️ Fix a mistake: undo your last ban if the other captain agrees (also right after the final ban)
  if (b.action === 'fixask') {
    if (!mine) return { error: 'Only a captain can ask to undo a ban.' };
    if (w.fix) return { error: 'A change is already waiting for an answer.' };
    const n = m.veto.banned.length;
    const canNow = w.phase === 'ban' || (w.phase === 'done' && w.finishedAt && Date.now() - w.finishedAt < FIX_MS);
    if (!canNow || !n) return { error: 'There\'s no ban to undo right now.' };
    if (w.banBy[n - 1] !== mine) return { error: 'You can only undo your own ban, and only the latest one.' };
    w.fix = { team: mine, map: m.veto.banned[n - 1], n, at: Date.now() };
    if (w.seats[other(mine)] === 'bot' || !w.seats[other(mine)]) { await applyFix(gid, m); return { ok: true }; } // nobody to ask
    bump(gid, m);
    return { ok: true };
  }
  if (b.action === 'fixanswer') {
    if (!w.fix) return { error: 'That request already expired.' };
    if (!mine || mine === w.fix.team) return { error: 'Only the other captain can answer this.' };
    if (b.yes) await applyFix(gid, m);
    else { w.fix = null; bump(gid, m); }
    return { ok: true };
  }
  if (b.action === 'fixcancel') {
    if (w.fix && mine === w.fix.team) { w.fix = null; bump(gid, m); }
    return { ok: true };
  }

  if (w.phase === 'done') return { error: 'The veto is already finished.' };

  if (b.action === 'join' || b.action === 'takeover') {
    if (!team) return { error: 'Pick a side.' };
    const taken = w.seats[team];
    if (!m.test) { // real match: only players of that team, recognised from their personal link
      if (!who) return { error: `Open the veto with 🔑 My Veto Link in the Discord lobby to take the ${Side(team)} seat.` };
      if (whoTeam !== team) return { error: whoTeam ? `You're on ${Side(whoTeam)} — only ${Side(team)} players can sit there.` : 'You\'re not playing in this match — you can watch.' };
    }
    if (taken === 'bot' && !m.test) return { error: 'That side is taken.' };
    const reclaim = !!who && m.captains?.[team - 1] === who; // the match captain gets their seat back (new device / lost tab)
    if (taken && taken !== token && b.action !== 'takeover' && !reclaim) return { error: `${Side(team)} already has a captain.` };
    const t = token && (mine === team || !mine) ? token : WEB().newKey(16);
    if (mine && mine !== team) { w.seats[mine] = null; w.seatWho[mine] = null; w.ready[mine] = false; } // switching sides (test matches)
    if (taken !== t && w.phase === 'ready') w.ready[team] = false;
    w.seats[team] = t;
    (w.seatWho ??= { 1: null, 2: null })[team] = who;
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
    if (w.phase === 'ready' && w.ready[1] && w.ready[2]) begin(gid, m);
    else schedule(gid, m);
    return { ok: true };
  }
  if (!mine) return { error: 'Only the captains can do that — you\'re watching.' };
  if (b.action === 'leave') {
    w.seats[mine] = null;
    w.seatWho[mine] = null;
    w.ready[mine] = false;
    bump(gid, m);
    return { ok: true, token: null };
  }
  if (b.action === 'ready' || b.action === 'unready') {
    if (w.phase !== 'ready') return { ok: true };
    w.ready[mine] = b.action === 'ready';
    bump(gid, m);
    if (w.ready[1] && w.ready[2]) begin(gid, m);
    return { ok: true };
  }
  if (b.action === 'side') {
    if (w.phase !== 'side') return { error: w.phase === 'coin' ? 'The coin is still in the air.' : 'It\'s not time to pick a side.' };
    if (w.coin !== mine) return { error: 'The other captain won the coin toss.' };
    if (!SIDES.includes(b.side)) return { error: 'Pick Attack or Defense.' };
    chooseSide(gid, m, mine, b.side);
    return { ok: true };
  }
  if (b.action === 'hover' || b.action === 'ban') {
    if (w.phase !== 'ban' || turnOf(m) !== mine) return { error: 'It\'s not your turn.' };
    if (b.n != null && Number(b.n) !== m.veto.banned.length) return { error: 'Too late — the turn moved on.' };
    const map = m.veto.pool.find((x) => x === b.map);
    if (!map) return { error: 'That map isn\'t in this veto.' };
    if (m.veto.banned.includes(map)) return { error: 'That map is already banned.' };
    if (b.action === 'hover') {
      if (w.hover !== map) { w.hover = map; bump(gid, m); }
      return { ok: true };
    }
    await ban(gid, m, mine, map);
    return { ok: true };
  }
  return { error: 'Unknown action.' };
}

// ── Discord buttons (🔑 My Veto Link · 🔄 New Veto) ─────────
async function onButton(i) {
  const [, action, mid] = i.customId.split(':');
  const gid = i.guildId;
  const list = IH()._.ih(gid).matches;
  const m = Object.hasOwn(list, mid) ? list[mid] : null;
  if (!m?.veto?.web || !live(m)) return fail(i, 'This veto is no longer active.');
  client = i.client;
  const staff = IH()._.isStaff(i.member, gid);
  if (action === 'mylink') {
    const team = teamOfPlayer(m, i.user.id);
    const url = team ? WEB().personalVetoUrl?.(m.veto.web.key, i.user.id) : WEB().urlForVeto?.(m);
    if (!url) return fail(i, 'The veto website isn\'t reachable right now.');
    const captain = team && m.captains?.[team - 1] === i.user.id;
    const text = !team ? 'You\'re not playing in this match, so this is the normal spectator link.'
      : `You're on ${team === 1 ? '🔵 **Blue**' : '🔴 **Red**'}${captain ? ' and you\'re the **captain** — you\'ll be seated automatically' : ' — you can watch, and take over your captain\'s seat if they drop'}.\n-# This link is just for you. Don't share it.`;
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(team === 1 ? 0x3b82f6 : team === 2 ? 0xef4444 : IH()._.GAMES.val.color).setDescription(text)],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(team ? 'Open My Veto' : 'Watch the Veto').setEmoji(team ? '🔑' : '🌐'))] }).catch(() => {});
  }
  if (!m.captains.includes(i.user.id) && !staff) return fail(i, 'Only the captains or inhouse staff can restart the veto.');
  if (m.veto.web.phase === 'done' && !staff && !m.test) return fail(i, 'The veto is finished — only inhouse staff can restart it.');
  if (action === 'new') {
    return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🔄 Start the Veto Over?')
      .setDescription(`Both captain seats open up, a new map pool is drawn and the coin is tossed again. The link stays the same.${m.veto.web.phase === 'done' ? '\n**The map that was picked is cleared.**' : ''}`)],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`mv:new2:${m.id}`).setLabel('Yes, start over').setEmoji('🔄').setStyle(ButtonStyle.Danger))] });
  }
  if (action === 'new2') {
    await serial(m.id, () => reset(gid, m));
    IH()._.log(i.client, gid, `🔄 <@${i.user.id}> restarted the map veto for VAL match **#${m.id}**`);
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🔄 Veto Restarted').setDescription('Same link — a new map pool is out and both captains pick their seat again.')], components: [] });
  }
  return null;
}

/** After a restart of the bot: running vetoes continue with a fresh timer (the map pool, bans and seats were saved). */
function init(cl) {
  client = cl;
  MAPS.warm('val').catch(() => {});
  for (const gid of store.guildIds()) {
    for (const m of Object.values(store.guild(gid).inhouse?.matches ?? {})) {
      const w = m.veto?.web;
      if (!live(m) || !w || w.phase === 'done') continue;
      m.gid ??= gid;
      w.seatWho ??= { 1: null, 2: null };
      if (w.fix && !fixLive(w)) w.fix = null;
      if (w.phase === 'coin') w.phase = 'side'; // the coin already landed while the bot was away
      if (['side', 'ban'].includes(w.phase)) w.endsAt = Date.now() + msFor(w.phase);
      schedule(gid, m);
    }
  }
}

module.exports = {
  name: 'mapveto', prefix: 'mv', commands: [], commandNames: [], onButton, init,
  MODES, mode, useWeb, pool, start, state, act, ended, cardPayload, refreshCard: queueCard,
  _: { turnOf, reset, timeout, serial, schedule, timers, COIN_MS, GRACE_MS, FIX_MS },
};
