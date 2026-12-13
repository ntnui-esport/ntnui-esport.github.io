// Team Recruitment: the manual trial lobby builder, trial game cards, team voice channels and the rotation overview.
//
// Managers decide every slot themselves. The bot never fills, balances or changes a composition by itself; it only
// warns (same player twice, someone in another running game, not checked in, withdrawn, empty slots, off-role).
// Players can play as many games in a session as the managers want (Maja: Game 1 Blue, sits out Game 2, Game 3 Red…).
//
// Trial games live ONLY in the recruitment data. They are not inhouse matches: no rating, stats, Studiepoeng, MVP,
// bounties, predictions, streaks, Wrapped or season standings, and nobody is put in an inhouse queue.

const { ChannelType, PermissionFlagsBits: P, OverwriteType, ButtonStyle } = require('discord.js');
const store = require('../../store');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');

const Sessions = () => require('./sessions');
const Manage = () => require('./manage');

const GAME_STATUS = { draft: '📝', published: '🔴', done: '✅', cancelled: '✖️' };
const SIDE_EMOJI = ['🔵', '🔴'];
const d = (ms, f = 't') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
const pad = (n) => String(n).padStart(2, '0');

const ui = new Map(); // `${userId}:${cid}:${sid}:${no}` → { slot: '0:top', filter } (a restart only resets the selection)
const uiOf = (i, c, s, g) => { const k = `${i.user.id}:${c.id}:${s.id}:${g.no}`; if (!ui.has(k)) ui.set(k, { slot: null, filter: s.status === 'live' ? 'in' : 'confirmed' }); return ui.get(k); };

const filled = (c, g) => [0, 1].reduce((n, side) => n + Object.values(g.teams?.[side] ?? {}).filter(Boolean).length, 0);
const slotsOf = (c) => GAMES[c.game].slots;
const sideName = (c, side) => GAMES[c.game].sides[side];
const playersOf = (g) => [0, 1].flatMap((side) => Object.values(g.teams?.[side] ?? {})).filter(Boolean);

function newGame(c, s, by) {
  const no = ++s.gameCounter;
  const done = Object.values(s.games).filter((g) => g.status !== 'cancelled').length;
  const last = Object.values(s.games).filter((g) => g.status !== 'cancelled').sort((a, b) => b.at - a.at)[0];
  const at = s.plan?.[done] ?? (last ? last.at + 3_600_000 : Math.max(s.start, Date.now()));
  const g = { no, at, status: 'draft', teams: [{}, {}], voice: [null, null], createdAt: Date.now(), createdBy: by };
  s.games[no] = g;
  return g;
}

/** How many trial games each player has played / is down for in this campaign. */
function playCounts(c) {
  const out = {};
  for (const s of Object.values(c.sessions)) for (const g of Object.values(s.games)) {
    if (g.status === 'cancelled') continue;
    for (const u of playersOf(g)) { out[u] ??= { done: 0, planned: 0 }; out[u][g.status === 'done' ? 'done' : 'planned']++; }
  }
  return out;
}

/** Things worth a second look. Never changes anything: managers decide. */
function warnings(c, s, g) {
  const out = [];
  const seen = new Map();
  for (const side of [0, 1]) for (const [slot, u] of Object.entries(g.teams[side] ?? {})) {
    if (!u) continue;
    if (seen.has(u)) out.push({ level: 'block', text: `${S.displayName(c.apps[u])} is in two slots` });
    seen.set(u, `${side}:${slot}`);
  }
  const busy = Sessions().busyPlayers(s, g.no);
  for (const u of seen.keys()) {
    const a = c.apps[u];
    if (!a) { out.push({ level: 'block', text: 'A player is no longer an applicant' }); continue; }
    if (a.status === 'withdrawn') out.push({ level: 'block', text: `${a.name} has withdrawn` });
    if (busy.has(u)) out.push({ level: 'block', text: `${a.name} is playing Game ${pad(busy.get(u))} right now` });
    if (s.status === 'live' && !s.checkedIn[u]) out.push({ level: 'warn', text: `${a.name} isn't checked in` });
    if (!['confirmed'].includes(s.invites[u]?.status) && !s.checkedIn[u]) out.push({ level: 'warn', text: `${a.name} hasn't confirmed this session` });
  }
  for (const side of [0, 1]) for (const sl of slotsOf(c)) {
    const u = g.teams[side]?.[sl.id];
    if (u && sl.role && c.apps[u] && ![c.apps[u].primary, c.apps[u].secondary].includes(sl.role) && c.apps[u].primary !== 'flex') out.push({ level: 'info', text: `${c.apps[u].name} plays ${sl.label} (prefers ${roleLabel(c.game, c.apps[u].primary)})` });
  }
  const empty = [0, 1].reduce((n, side) => n + slotsOf(c).filter((sl) => !g.teams[side]?.[sl.id]).length, 0);
  if (empty) out.push({ level: 'warn', text: `${empty} empty slot${empty > 1 ? 's' : ''}` });
  return out;
}

/** Who can be picked, with the manager's filter. Already-assigned players stay pickable (to move or swap them). */
function candidates(c, s, g, filter, slot) {
  const counts = playCounts(c);
  const busy = Sessions().busyPlayers(s, g.no);
  const inGame = new Set(playersOf(g));
  let list = S.activeApps(c).filter((a) => s.invites[a.uid] || s.checkedIn[a.uid]);
  if (filter === 'all') list = S.activeApps(c);
  if (filter === 'in') list = list.filter((a) => s.checkedIn[a.uid]);
  if (filter === 'confirmed') list = list.filter((a) => s.invites[a.uid]?.status === 'confirmed' || s.checkedIn[a.uid]);
  if (filter === 'fresh') list = list.filter((a) => !(counts[a.uid]?.done));
  const role = slot ? slotsOf(c).find((x) => x.id === slot.split(':')[1])?.role : null;
  if (filter === 'primary' && role) list = list.filter((a) => a.primary === role);
  if (filter === 'secondary' && role) list = list.filter((a) => a.secondary === role || a.primary === role);
  const sorters = {
    fewest: (a, b) => (counts[a.uid]?.done ?? 0) + (counts[a.uid]?.planned ?? 0) - ((counts[b.uid]?.done ?? 0) + (counts[b.uid]?.planned ?? 0)),
    rank: (a, b) => (b.current?.score ?? -1) - (a.current?.score ?? -1),
    peak: (a, b) => (b.peak?.score ?? -1) - (a.peak?.score ?? -1),
  };
  const sort = sorters[filter] ?? ((a, b) => Number(inGame.has(a.uid)) - Number(inGame.has(b.uid)) || Number(busy.has(a.uid)) - Number(busy.has(b.uid)) || (b.current?.score ?? -1) - (a.current?.score ?? -1));
  return list.sort(sort).map((a) => ({ a, played: counts[a.uid]?.done ?? 0, planned: counts[a.uid]?.planned ?? 0, busy: busy.get(a.uid), here: inGame.has(a.uid) }));
}
const FILTERS = [
  ['in', 'Checked in'], ['confirmed', 'Confirmed for this session'], ['fresh', 'Hasn\'t played yet'], ['fewest', 'Fewest games first'],
  ['primary', 'Main role = selected slot'], ['secondary', 'Main or second role = selected slot'], ['rank', 'Highest current rank'], ['peak', 'Highest season peak'], ['all', 'Every applicant (also not invited)'],
];

function rosterLines(c, g, side, { links = true, mention = false } = {}) {
  const game = GAMES[c.game];
  return slotsOf(c).map((sl) => {
    const u = g.teams[side]?.[sl.id];
    const a = u ? c.apps[u] : null;
    if (!a) return `\`${sl.label.padEnd(8)}\` —`;
    const who = mention && !S.isFake(u) ? `<@${u}>` : `**${a.name}**`;
    const link = links ? game.links(a.account)[0] : null;
    return `\`${sl.label.padEnd(8)}\` ${who} · ${S.shortRank(a.current)}${link ? ` · [${link.label}](${link.url})` : ''}`;
  }).join('\n');
}

function builderScreen(i, c, s, g, top) {
  const st = uiOf(i, c, s, g);
  const game = GAMES[c.game];
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${GAME_STATUS[g.status]} **${{ draft: 'Draft: only managers can see this', published: 'Published: players have their card and voice channels', done: 'Completed', cancelled: 'Cancelled' }[g.status]}** · starts ${d(g.at, 'f')}`);
  const warn = warnings(c, s, g);
  if (warn.length) lines.push('', ...warn.slice(0, 8).map((w) => `${w.level === 'block' ? '⛔' : w.level === 'warn' ? '⚠️' : 'ℹ️'} ${w.text}`));
  const sel = st.slot ? `${sideName(c, Number(st.slot[0]))} ${slotsOf(c).find((x) => x.id === st.slot.split(':')[1])?.label}` : null;
  lines.push('', sel ? `🎯 **Selected slot: ${sel}**. Pick a player below to put them there (picking someone already in this game swaps them).` : '🎯 Pick a slot first, then a player.');
  const fields = [0, 1].map((side) => ({ name: `${SIDE_EMOJI[side]} ${sideName(c, side)}`, value: rosterLines(c, g, side, { links: false }), inline: true }));
  const e = U.card({ title: `🎮 Session #${s.no} · Game ${pad(g.no)}${c.test ? ' (TEST)' : ''}`, kind: g.status === 'published' ? 'good' : 'info', lines, fields, note: `${game.name} · nothing changes on its own: every slot is your choice` });
  const locked = g.status === 'done' || g.status === 'cancelled';
  const slotOpts = [0, 1].flatMap((side) => slotsOf(c).map((sl) => {
    const u = g.teams[side]?.[sl.id];
    return { label: `${sideName(c, side)} · ${sl.label}`, value: `${side}:${sl.id}`, emoji: SIDE_EMOJI[side], description: u ? `${c.apps[u]?.name ?? u}` : 'empty', default: st.slot === `${side}:${sl.id}` };
  }));
  const cands = candidates(c, s, g, st.filter, st.slot);
  const playerOpts = cands.map(({ a, played, planned, busy, here }) => ({
    label: `${a.name}${here ? ' (in this game)' : ''}`, value: a.uid,
    emoji: busy ? '🎮' : s.checkedIn[a.uid] ? '🟢' : '⚪',
    description: `${S.shortRank(a.current)} · peak ${S.shortRank(a.peak)} · ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)} · ${played} played${planned ? ` +${planned}` : ''}${busy ? ` · in G${busy}` : ''}`,
  }));
  const blocked = warn.some((w) => w.level === 'block');
  const pub = g.status === 'published';
  return U.screen(e, [
    locked ? null : U.menu(`to:gslot:${c.id}:${s.id}:${g.no}`, 'Select a slot', slotOpts),
    locked ? null : (playerOpts.length ? U.pagedMenu(i, `to:gpl:${c.id}:${s.id}:${g.no}`, sel ? `Put a player in ${sel}` : 'Pick a slot first, then a player', playerOpts, { disabled: !st.slot }) : U.menu(`to:gpl:${c.id}:${s.id}:${g.no}`, 'Nobody matches this filter', [{ label: 'Nobody matches this filter', value: 'none' }], { disabled: true })),
    locked ? null : U.menu(`to:gfil:${c.id}:${s.id}:${g.no}`, 'Which players to list', FILTERS.map(([v, l]) => ({ label: `Show: ${l}`, value: v, default: st.filter === v }))),
    locked ? null : U.buttons([[`to:gclr:${c.id}:${s.id}:${g.no}`, 'Clear Slot', null, ButtonStyle.Secondary, !st.slot], [`to:gclrt:${c.id}:${s.id}:${g.no}:0`, `Clear ${sideName(c, 0)}`, null, ButtonStyle.Secondary], [`to:gclrt:${c.id}:${s.id}:${g.no}:1`, `Clear ${sideName(c, 1)}`, null, ButtonStyle.Secondary], [`to:gcopy:${c.id}:${s.id}:${g.no}`, 'Copy Previous', '📄', ButtonStyle.Secondary], [`to:gtime:${c.id}:${s.id}:${g.no}`, 'Set Time', '🕓', ButtonStyle.Secondary]]),
    U.buttons(locked
      ? [[`to:gmore:${c.id}:${s.id}:${g.no}`, 'Observations', '📝', ButtonStyle.Secondary], [`to:s:${c.id}:${s.id}`, 'Back to Session', null, ButtonStyle.Secondary]]
      : [[`to:gpub:${c.id}:${s.id}:${g.no}`, pub ? 'Update Card' : 'Publish Game', '📣', ButtonStyle.Success, blocked || !filled(c, g)], [`to:gmove:${c.id}:${s.id}:${g.no}`, 'Move to Team Voice', '🎧', ButtonStyle.Primary, !pub], [`to:gret:${c.id}:${s.id}:${g.no}`, 'Back to Waiting Room', '⏳', ButtonStyle.Secondary, !pub], [`to:gdone:${c.id}:${s.id}:${g.no}`, 'Mark Completed', '✅', ButtonStyle.Secondary, !pub], [`to:gmore:${c.id}:${s.id}:${g.no}`, 'More', '⋯', ButtonStyle.Secondary]]),
  ]);
}
function moreScreen(i, c, s, g, top) {
  const lines = [];
  if (top) lines.push(top, '');
  lines.push('Observations are private to managers. Preview shows exactly what players see when the game is published.');
  const ps = playersOf(g);
  return U.screen(U.note(`⋯ Game ${pad(g.no)} · More`, lines), [
    ps.length ? U.menu(`to:gnote:${c.id}:${s.id}:${g.no}`, 'Add an observation about…', ps.slice(0, 25).map((u) => ({ label: c.apps[u]?.name ?? u, value: u }))) : null,
    U.buttons([[`to:gprev:${c.id}:${s.id}:${g.no}`, 'Preview Game Announcement', '👁️', ButtonStyle.Secondary], [`to:gcancel:${c.id}:${s.id}:${g.no}`, 'Cancel Game', null, ButtonStyle.Danger, g.status === 'done' || g.status === 'cancelled'], [`to:g:${c.id}:${s.id}:${g.no}`, 'Back to Game', null, ButtonStyle.Secondary], [`to:s:${c.id}:${s.id}`, 'Back to Session', null, ButtonStyle.Secondary]]),
  ]);
}

/** The card players see (no notes, no recommendations, nothing private). */
function gameCard(gid, c, s, g) {
  const game = GAMES[c.game];
  const fields = [0, 1].map((side) => {
    const ml = game.multiLink?.(Object.values(g.teams[side] ?? {}).map((u) => c.apps[u]?.account));
    return { name: `${SIDE_EMOJI[side]} ${sideName(c, side)} Team${g.voice?.[side] ? ` · <#${g.voice[side]}>` : ''}`, value: `${rosterLines(c, g, side, { mention: true })}${ml ? `\n[${ml.label}](${ml.url})` : ''}`, inline: false };
  });
  const how = {
    lol: 'Blue side creates a custom game (Summoner\'s Rift, Tournament Draft) and invites everyone. Play your assigned role.',
    val: 'One player creates a custom game and invites everyone. Play your assigned role if you can.',
    cs2: 'Join the server or lobby the managers share in this channel. Use your assigned role as a starting point.',
    ow: 'One player creates a custom game (5v5 Role Queue rules) and invites everyone. Play your assigned role.',
    deadlock: 'One player creates a private lobby and invites everyone.',
  }[c.game];
  return U.card({
    title: `🎮 Tryout Session #${s.no} · Game ${pad(g.no)}${c.test ? ' (TEST)' : ''}`, kind: 'info',
    lines: [`**${game.name}** · starts ${d(g.at, 'f')}`, s.managers.length ? `Tryout Manager${s.managers.length > 1 ? 's' : ''}: ${s.managers.map((u) => `<@${u}>`).join(', ')}` : null, '', how, s.notes ? `-# ${U.fit(s.notes, 300)}` : null],
    fields, note: 'Join your team voice channel when the managers say so. Not in this game? Stay in the waiting room.',
  });
}

// ── Team voice channels ──────────────────────────────────────
/** Make (or reuse) the two team voice channels for a published game, with only that team (+ managers) allowed in. */
async function ensureVoice(client, gid, c, s, g) {
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return { error: 'I can\'t see the server.' };
  const parent = S.settings(gid).categoryId ?? undefined;
  const base = [{ id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel, P.Connect] }, { id: client.user.id, type: OverwriteType.Member, allow: [...Sessions().MANAGE, P.ManageChannels] }, ...Sessions().managerOverwrites(gid, c, s)];
  g.voice ??= [null, null];
  try {
    for (const side of [0, 1]) {
      const team = Object.values(g.teams[side] ?? {}).filter((u) => u && !S.isFake(u));
      const ow = [...base, ...team.map((id) => ({ id, type: OverwriteType.Member, allow: Sessions().ALLOW_VOICE }))];
      let ch = await Sessions().fetchCh(client, g.voice[side]);
      if (ch) await ch.permissionOverwrites?.set?.(ow).catch(() => {});
      else {
        ch = await guild.channels.create({ name: `${SIDE_EMOJI[side]} ${c.test ? 'Test ' : ''}#${s.no} G${g.no} ${sideName(c, side)}`, type: ChannelType.GuildVoice, parent, permissionOverwrites: ow });
        g.voice[side] = ch.id;
      }
    }
    store.save();
    return {};
  } catch (err) {
    store.save();
    return { error: /Missing Permissions|50013/.test(String(err?.message ?? err?.code)) ? 'I\'m missing the **Manage Channels** permission (or can\'t use the tryout category).' : `Discord said no: ${U.fit(err?.message ?? err, 150)}` };
  }
}
/** Move players. to = 'team' (each into their team channel) or 'wait' (back to the waiting room). → { moved, notInVoice: [], failed: [] } */
async function movePlayers(client, gid, c, s, g, to) {
  const out = { moved: 0, notInVoice: [], failed: [], skipped: 0 };
  const guild = await client.guilds.fetch(gid).catch(() => null);
  const ours = new Set([s.channels?.waitingId, ...(g.voice ?? []), ...Object.values(s.games).flatMap((x) => x.voice ?? [])].filter(Boolean));
  for (const side of [0, 1]) {
    for (const u of Object.values(g.teams[side] ?? {})) {
      if (!u) continue;
      if (S.isFake(u)) { out.skipped++; continue; }
      const target = to === 'team' ? g.voice?.[side] : s.channels?.waitingId;
      const mem = await guild?.members?.fetch(u).catch(() => null);
      const name = c.apps[u]?.name ?? u;
      if (!mem?.voice?.channelId) { out.notInVoice.push(name); continue; }
      if (to === 'wait' && !ours.has(mem.voice.channelId)) { out.notInVoice.push(name); continue; }
      if (!target) { out.failed.push(name); continue; }
      if (mem.voice.channelId === target) { out.moved++; continue; }
      const okMove = await mem.voice.setChannel(target).then(() => true).catch(() => false);
      if (okMove) out.moved++; else out.failed.push(name);
    }
  }
  return out;
}
const moveText = (o, where) => [`🎧 Moved **${o.moved}** to ${where}.`, o.notInVoice.length ? `Not in a voice channel: ${o.notInVoice.join(', ')}.` : null, o.failed.length ? `⚠️ Couldn't move: ${o.failed.join(', ')} (missing Move Members permission, or the channel is gone: try Update Card).` : null, o.skipped ? `-# ${o.skipped} test players skipped.` : null].filter(Boolean).join('\n');

/** Mark a game completed: players back to the waiting room, team voice channels removed, card updated. */
async function finishGame(client, gid, c, s, g) {
  if (g.status !== 'published') return null;
  const moved = await movePlayers(client, gid, c, s, g, 'wait').catch(() => null);
  for (const id of g.voice ?? []) { const ch = await Sessions().fetchCh(client, id); await ch?.delete?.().catch(() => {}); }
  g.voice = [null, null];
  g.status = 'done';
  g.doneAt = Date.now();
  if (g.messageId && s.channels?.textId) {
    const ch = await Sessions().fetchCh(client, s.channels.textId);
    await ch?.messages?.edit(g.messageId, { embeds: [gameCard(gid, c, s, g).setTitle(`✅ Session #${s.no} · Game ${pad(g.no)} · Completed`)], allowedMentions: { parse: [] } }).catch(() => {});
  }
  store.save();
  return moved;
}

// ── Rotation overview ───────────────────────────────────────
function rotationScreen(i, c, sid, page = 0) {
  const s = sid ? c.sessions[sid] : null;
  const sessions = s ? [s] : S.sessionsSorted(c);
  const rows = {};
  for (const ss of sessions) {
    for (const u of Object.keys(ss.invites ?? {}).filter((x) => ['confirmed', 'pending'].includes(ss.invites[x].status) || ss.checkedIn?.[x])) rows[u] ??= [];
    for (const g of Object.values(ss.games).sort((a, b) => a.no - b.no)) {
      if (g.status === 'cancelled') continue;
      for (const side of [0, 1]) for (const [slot, u] of Object.entries(g.teams[side] ?? {})) if (u) (rows[u] ??= []).push({ ss, g, side, slot });
    }
  }
  const list = Object.entries(rows).map(([u, games]) => ({ u, a: c.apps[u], games, done: games.filter((x) => x.g.status === 'done').length })).filter((x) => x.a);
  const avg = list.length ? list.reduce((n, x) => n + x.games.length, 0) / list.length : 0;
  list.sort((x, y) => x.games.length - y.games.length || String(x.a.name).localeCompare(String(y.a.name)));
  const PER = 15;
  const pages = Math.max(1, Math.ceil(list.length / PER));
  page = Math.max(0, Math.min(page, pages - 1));
  const lines = [];
  if (!list.length) lines.push('Nobody has been put in a game yet.');
  for (const x of list.slice(page * PER, (page + 1) * PER)) {
    const flag = x.games.length === 0 ? '🟠 ' : x.games.length < avg - 1 ? '🟡 ' : '';
    const gs = x.games.map((t) => `${s ? '' : `#${t.ss.no}`}G${t.g.no}${SIDE_EMOJI[t.side]}${Manage().slotLabel(c, t.slot)}${t.g.status === 'done' ? '✓' : '○'}`).join(' ');
    lines.push(`${flag}**${x.a.name}** · ${S.shortRank(x.a.current)} · ${roleLabel(c.game, x.a.primary)}/${roleLabel(c.game, x.a.secondary)} · ${x.done} played\n-# ${gs || 'no games yet'}`);
  }
  const all = S.sessionsSorted(c);
  return U.screen(U.note(`🔄 Player Rotation · ${s ? `Session #${s.no}` : 'All Sessions'}`, lines, 'info', `✓ played · ○ upcoming · 🟠 no games · 🟡 clearly fewer than average (${avg.toFixed(1)}). Information only: nothing is assigned automatically.`), [
    all.length ? U.menu(`to:rotpick:${c.id}`, 'Which session?', [{ label: 'All sessions', value: 'all', default: !s }, ...all.slice(-24).map((x) => ({ label: `Session #${x.no} · ${Sessions().fmtDate(x.start)}`, value: x.id, default: s?.id === x.id }))]) : null,
    U.buttons([[`to:rotpage:${c.id}:${s?.id ?? 'all'}:${page - 1}`, 'Previous', '◀️', ButtonStyle.Secondary, page <= 0], [`to:rotpage:${c.id}:${s?.id ?? 'all'}:${page + 1}`, 'Next', '▶️', ButtonStyle.Secondary, page >= pages - 1], s ? [`to:s:${c.id}:${s.id}`, 'Back to Session', null, ButtonStyle.Secondary] : [`to:dash:${c.id}`, 'Back', null, ButtonStyle.Secondary]]),
  ]);
}

// ── Buttons ──────────────────────────────────────────────────
const locks = new Map(); // one change at a time per game (two managers clicking at once)
async function withLock(key, fn) {
  while (locks.has(key)) await locks.get(key).catch(() => {});
  const p = Promise.resolve().then(fn);
  locks.set(key, p);
  try { return await p; } finally { if (locks.get(key) === p) locks.delete(key); }
}

async function onButton(i, parts) {
  const [, action, cid, sid, gno, extra] = parts;
  const gid = i.guildId;
  const r = Manage().guard(i, cid);
  if (r.error) return U.say(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  if (action === 'rot') return U.show(i, rotationScreen(i, c, sid));
  if (action === 'rotpick') return U.show(i, rotationScreen(i, c, i.values?.[0] === 'all' ? null : i.values?.[0]));
  if (action === 'rotpage') return U.show(i, rotationScreen(i, c, sid === 'all' ? null : sid, Number(gno) || 0));
  const s = c.sessions[sid];
  if (!s) return U.say(i, '⚠️ Hold up', 'That session no longer exists.', 'bad');
  if (action === 'gnew') {
    if (!['planned', 'live'].includes(s.status)) return U.show(i, Sessions().sessionScreen(i, c, s, '⚠️ This session is over.'));
    const g = newGame(c, s, i.user.id);
    store.save();
    return U.show(i, builderScreen(i, c, s, g, `➕ Game ${pad(g.no)} created as a draft. Fill the slots, then **Publish Game**.`));
  }
  const g = s.games[action === 'gopen' ? i.values?.[0] : gno];
  if (!g) return U.show(i, Sessions().sessionScreen(i, c, s, '⚠️ That game no longer exists.'));
  const key = `${gid}:${c.id}:${s.id}:${g.no}`;
  return withLock(key, async () => {
    const st = uiOf(i, c, s, g);
    const editable = g.status === 'draft' || g.status === 'published';
    if (action === 'g' || action === 'gopen') return U.show(i, builderScreen(i, c, s, g));
    if (action === 'gmore') return U.show(i, moreScreen(i, c, s, g));
    if (action === 'gslot') { st.slot = i.values?.[0] ?? null; return U.show(i, builderScreen(i, c, s, g)); }
    if (action === 'gfil') { st.filter = i.values?.[0] ?? 'in'; return U.show(i, builderScreen(i, c, s, g)); }
    if (!editable && !['gnote', 'gprev'].includes(action)) return U.show(i, builderScreen(i, c, s, g, '⚠️ This game is finished and can\'t be changed.'));
    if (action === 'gpl') {
      if (U.turnPage(i)) return U.show(i, builderScreen(i, c, s, g));
      const u = U.picked(i)[0];
      if (!st.slot || !u || !c.apps[u]) return U.show(i, builderScreen(i, c, s, g, '⚠️ Pick a slot first.'));
      const [side, slot] = [Number(st.slot[0]), st.slot.slice(2)];
      const prev = g.teams[side][slot] ?? null;
      let from = null; // is the picked player already in this game? then swap
      for (const sd of [0, 1]) for (const [sl, who] of Object.entries(g.teams[sd])) if (who === u) from = [sd, sl];
      if (from) g.teams[from[0]][from[1]] = prev;
      g.teams[side][slot] = u;
      for (const sd of [0, 1]) for (const k of Object.keys(g.teams[sd])) if (!g.teams[sd][k]) delete g.teams[sd][k];
      store.save();
      // move the selection to the next empty slot, so filling a team is quick
      const order = [0, 1].flatMap((sd) => slotsOf(c).map((x) => `${sd}:${x.id}`));
      st.slot = order.slice(order.indexOf(st.slot) + 1).find((k) => !g.teams[Number(k[0])][k.slice(2)]) ?? st.slot;
      const msg = from ? `🔁 Swapped ${c.apps[u].name}${prev ? ` and ${c.apps[prev]?.name}` : ''}.` : prev ? `🔁 ${c.apps[u].name} replaces ${c.apps[prev]?.name}.` : `➕ ${c.apps[u].name} added.`;
      return U.show(i, builderScreen(i, c, s, g, `${msg}${g.status === 'published' ? ' Press **Update Card** to tell the players.' : ''}`));
    }
    if (action === 'gclr') {
      if (st.slot) delete g.teams[Number(st.slot[0])][st.slot.slice(2)];
      store.save();
      return U.show(i, builderScreen(i, c, s, g, '🧹 Slot cleared.'));
    }
    if (action === 'gclrt') { g.teams[Number(extra)] = {}; store.save(); return U.show(i, builderScreen(i, c, s, g, `🧹 ${sideName(c, Number(extra))} cleared.`)); }
    if (action === 'gcopy') {
      const prev = Object.values(s.games).filter((x) => x.no !== g.no && x.status !== 'cancelled' && filled(c, x)).sort((a, b) => b.no - a.no)[0];
      if (!prev) return U.show(i, builderScreen(i, c, s, g, '⚠️ There is no earlier game in this session to copy.'));
      g.teams = [{ ...prev.teams[0] }, { ...prev.teams[1] }];
      store.save();
      return U.show(i, builderScreen(i, c, s, g, `📄 Copied Game ${pad(prev.no)}. Change what you like.`));
    }
    if (action === 'gtime') return i.showModal(U.modal(`to:m:gtime:${c.id}:${s.id}:${g.no}`, `Game ${pad(g.no)} start time`, [U.textField('at', 'Start time', { value: Sessions().hhmm(g.at), placeholder: '19:30', max: 16, hint: 'e.g. 19:30 (same day) or 21.01 19:30' })]));
    if (action === 'gprev') return U.show(i, U.screen(gameCard(gid, c, s, g).setFooter({ text: 'PREVIEW · only you can see this' }), [U.buttons([[`to:g:${c.id}:${s.id}:${g.no}`, 'Back to Game', null, ButtonStyle.Secondary]])]));
    if (action === 'gnote') {
      const u = i.values?.[0];
      return i.showModal(U.modal(`to:m:note:${c.id}:${u}:${s.id}:${g.no}`, `Observation · ${U.fit(c.apps[u]?.name ?? '', 25)}`, [U.textField('text', 'Observation', { long: true, max: 500, hint: `Session #${s.no} · Game ${pad(g.no)}. Short and factual` })]));
    }
    if (action === 'gcancel') {
      if (g.status === 'published') await finishGame(i.client, gid, c, s, g).catch(() => {});
      g.status = 'cancelled';
      store.save();
      return U.show(i, Sessions().sessionScreen(i, c, s, `✖️ Game ${pad(g.no)} cancelled.`));
    }
    if (action === 'gpub') {
      const w = warnings(c, s, g);
      if (w.some((x) => x.level === 'block')) return U.show(i, builderScreen(i, c, s, g, '⛔ Fix the ⛔ problems first.'));
      if (s.status !== 'live') return U.show(i, builderScreen(i, c, s, g, '⚠️ Start the session first (session screen → **Start Session**): that opens the session chat and waiting room.'));
      await i.deferUpdate?.().catch(() => {});
      const ch = await Sessions().ensureSessionChannels(i.client, gid, c, s);
      if (ch.error) return U.show(i, builderScreen(i, c, s, g, `⚠️ ${ch.error}`));
      const v = await ensureVoice(i.client, gid, c, s, g);
      if (v.error) return U.show(i, builderScreen(i, c, s, g, `⚠️ ${v.error}`));
      const clash = warnings(c, s, g).filter((x) => x.level === 'block'); // checked again: another manager may have published a game with the same player meanwhile
      if (clash.length) return U.show(i, builderScreen(i, c, s, g, `⛔ Not published: ${clash.map((x) => x.text).join(' · ')}`));
      if (g.publishing && Date.now() - g.publishing < 60_000) return U.show(i, builderScreen(i, c, s, g, '⏳ Another manager is publishing this game right now.'));
      // reserve the players straight away (no waiting in between), so another game can't take them while this one posts
      const first = g.status !== 'published';
      g.status = 'published';
      g.publishedAt ??= Date.now();
      g.publishing = Date.now();
      store.save();
      const people = playersOf(g).filter((u) => !S.isFake(u));
      await Sessions().grantSessionAccess(i.client, gid, c, s, people).catch(() => {});
      const card = gameCard(gid, c, s, g);
      const newcomers = first ? people : people.filter((u) => !(g.pinged ?? []).includes(u));
      let posted = null;
      if (!first && g.messageId) posted = await ch.text.messages.edit(g.messageId, { embeds: [card], allowedMentions: { parse: [] } }).catch(() => null);
      if (!posted) {
        posted = await ch.text.send({ content: newcomers.length ? newcomers.map((u) => `<@${u}>`).join(' ') : undefined, embeds: [card], allowedMentions: { users: newcomers } }).catch(() => null);
        if (posted?.id) g.messageId = posted.id;
      } else if (newcomers.length) await ch.text.send({ content: `${newcomers.map((u) => `<@${u}>`).join(' ')} you're in Game ${pad(g.no)}: check the card above.`, allowedMentions: { users: newcomers } }).catch(() => {});
      g.pinged = [...new Set([...(g.pinged ?? []), ...people])];
      delete g.publishing;
      S.history(c, i.user.id, `${first ? 'published' : 'updated'} Session #${s.no} Game ${pad(g.no)}`);
      store.save();
      return U.show(i, builderScreen(i, c, s, g, posted ? `📣 ${first ? 'Published' : 'Updated'}: the card is in <#${s.channels.textId}> and the team voice channels are ready. Only the players in this game were pinged.` : '⚠️ The voice channels are ready, but I couldn\'t post the card in the session chat.'));
    }
    if (action === 'gmove' || action === 'gret') {
      if (g.status !== 'published') return U.show(i, builderScreen(i, c, s, g, '⚠️ Publish the game first.'));
      await i.deferUpdate?.().catch(() => {});
      if (action === 'gmove') { const v = await ensureVoice(i.client, gid, c, s, g); if (v.error) return U.show(i, builderScreen(i, c, s, g, `⚠️ ${v.error}`)); }
      const o = await movePlayers(i.client, gid, c, s, g, action === 'gmove' ? 'team' : 'wait');
      return U.show(i, builderScreen(i, c, s, g, moveText(o, action === 'gmove' ? 'their team voice channels' : 'the waiting room')));
    }
    if (action === 'gdone') {
      await i.deferUpdate?.().catch(() => {});
      const o = await finishGame(i.client, gid, c, s, g);
      S.history(c, i.user.id, `completed Session #${s.no} Game ${pad(g.no)}`);
      store.save();
      return U.show(i, Sessions().sessionScreen(i, c, s, `✅ Game ${pad(g.no)} completed. ${o ? moveText(o, 'the waiting room') : ''} Create the next one with **New Game**.`));
    }
    return null;
  });
}

async function onModal(i, parts) {
  const [, , kind, cid, sid, gno] = parts;
  const r = Manage().guard(i, cid);
  if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
  const c = r.c;
  const s = c.sessions[sid];
  const g = s?.games?.[gno];
  if (!g) return U.sayNew(i, '⚠️ Hold up', 'That game no longer exists.', 'bad');
  if (kind === 'gtime') {
    const at = Sessions().timeOnDay(s.start, U.text(i, 'at'));
    if (!at) return U.show(i, builderScreen(i, c, s, g, '⚠️ Write the time like 19:30.'));
    const later = at > g.at;
    g.at = at;
    store.save();
    if (g.status === 'published' && g.messageId) {
      const ch = await Sessions().fetchCh(i.client, s.channels?.textId);
      await ch?.messages?.edit(g.messageId, { embeds: [gameCard(i.guildId, c, s, g)], allowedMentions: { parse: [] } }).catch(() => {});
    }
    return U.show(i, builderScreen(i, c, s, g, `🕓 Game ${pad(g.no)} now starts ${d(at, 'f')}${later ? ' (delayed)' : ''}.`));
  }
  return null;
}

module.exports = { GAME_STATUS, filled, playersOf, newGame, playCounts, warnings, candidates, builderScreen, gameCard, ensureVoice, movePlayers, finishGame, rotationScreen, onButton, onModal };
