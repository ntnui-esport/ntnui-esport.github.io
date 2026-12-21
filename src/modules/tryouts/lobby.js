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
const L = require('./lifecycle');

const Sessions = () => require('./sessions');
const Manage = () => require('./manage');

const GAME_STATUS = { draft: '📝', published: '🔴', done: '✅', cancelled: '✖️' };
const SIDE_EMOJI = ['🔵', '🔴'];
const d = (ms, f = 't') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
const pad = (n) => String(n).padStart(2, '0');

// Each manager's own selected slot and filter, per server, round, session and game: two managers building different
// (or the same) games never change each other's selection. A restart only resets selections, never rosters.
const ui = new Map();
const uiOf = (i, c, s, g) => { const k = `${i.guildId}:${c.id}:${s.id}:${g.no}:${i.user.id}`; if (!ui.has(k)) ui.set(k, { slot: null, filter: s.status === 'live' ? 'in' : 'confirmed' }); if (ui.size > 2000) ui.delete(ui.keys().next().value); return ui.get(k); };

// ── Rosters: published vs. unpublished ─────────────────────
// g.teams is the COMMITTED roster: what players see on their card and what the voice channels allow. While a game is
// published, managers' changes go to g.edit (a private working copy) and only become real with "Update Card", after
// they are checked again. A draft game has no card yet, so its edits go straight to g.teams.
const clone = (teams) => [{ ...(teams?.[0] ?? {}) }, { ...(teams?.[1] ?? {}) }];
const working = (g) => g.edit ?? g.teams;
function editable(g) { if (g.status === 'published' && !g.edit) g.edit = clone(g.teams); return working(g); }
const sameRoster = (a, b) => JSON.stringify([0, 1].map((k) => Object.entries(a?.[k] ?? {}).filter(([, u]) => u).sort())) === JSON.stringify([0, 1].map((k) => Object.entries(b?.[k] ?? {}).filter(([, u]) => u).sort()));
const hasEdits = (g) => Boolean(g.edit && !sameRoster(g.edit, g.teams));

const filled = (c, g) => [0, 1].reduce((n, side) => n + Object.values(working(g)?.[side] ?? {}).filter(Boolean).length, 0);
const slotsOf = (c) => GAMES[c.game].slots;
const sideName = (c, side) => GAMES[c.game].sides[side];
const playersOf = (g, teams = g.teams) => [0, 1].flatMap((side) => Object.values(teams?.[side] ?? {})).filter(Boolean);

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

/**
 * Things worth a second look, for the roster being edited. Never changes anything: managers decide. ⛔ blocks
 * publishing: the same player twice, a withdrawn player, or a player already in another RUNNING game anywhere on the
 * server (other games this session, other sessions, other recruitment rounds).
 */
function warnings(c, s, g, gid = null) {
  const out = [];
  const seen = new Map();
  const teams = working(g);
  for (const side of [0, 1]) for (const [slot, u] of Object.entries(teams[side] ?? {})) {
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
    else if (gid) {
      const other = S.activeGamesOf(gid, u, { cid: c.id, sid: s.id, no: g.no })[0];
      if (other) out.push({ level: 'block', text: `${a.name} is playing ${other.c.id === c.id ? '' : `${GAMES[other.c.game]?.short ?? ''} `}Session #${other.s.no} Game ${pad(other.g.no)} right now` });
    }
    if (s.status === 'live' && !s.checkedIn[u]) out.push({ level: 'warn', text: `${a.name} isn't checked in` });
    if (!['confirmed'].includes(s.invites[u]?.status) && !s.checkedIn[u]) out.push({ level: 'warn', text: `${a.name} hasn't confirmed this session` });
  }
  for (const side of [0, 1]) for (const sl of slotsOf(c)) {
    const u = teams[side]?.[sl.id];
    if (u && sl.role && c.apps[u] && ![c.apps[u].primary, c.apps[u].secondary].includes(sl.role) && c.apps[u].primary !== 'flex') out.push({ level: 'info', text: `${c.apps[u].name} plays ${sl.label} (prefers ${roleLabel(c.game, c.apps[u].primary)})` });
  }
  const empty = [0, 1].reduce((n, side) => n + slotsOf(c).filter((sl) => !teams[side]?.[sl.id]).length, 0);
  if (empty) out.push({ level: 'warn', text: `${empty} empty slot${empty > 1 ? 's' : ''}` });
  return out;
}

/** Who can be picked, with the manager's filter. Already-assigned players stay pickable (to move or swap them). */
/**
 * Rotation indicator (2.1): how many started games in a row this checked-in player has sat out in this session since
 * their last game (or since they checked in). Information only.
 */
function satOut(s, uid) {
  const started = Object.values(s.games ?? {}).filter((g) => ['published', 'done'].includes(g.status)).sort((a, b) => a.no - b.no);
  let n = 0;
  for (let k = started.length - 1; k >= 0; k--) {
    const g = started[k];
    if ([0, 1].some((side) => Object.values(g.teams?.[side] ?? {}).includes(uid))) break;
    const inAt = typeof s.checkedIn?.[uid] === 'number' ? s.checkedIn[uid] : s.checkedIn?.[uid]?.at;
    if (inAt && g.publishedAt && g.publishedAt < inAt) break; // they weren't here yet
    n++;
  }
  return n;
}
function candidates(c, s, g, filter, slot) {
  const counts = playCounts(c);
  const busy = Sessions().busyPlayers(s, g.no);
  const inGame = new Set(playersOf(g, working(g)));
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
  // default: people not yet in this game, not playing right now, FEWEST trial games first (so nobody is left out),
  // then rank. Managers can still pick anyone, in any order.
  const games = (a) => (counts[a.uid]?.done ?? 0) + (counts[a.uid]?.planned ?? 0);
  const sort = sorters[filter] ?? ((a, b) => Number(inGame.has(a.uid)) - Number(inGame.has(b.uid)) || Number(busy.has(a.uid)) - Number(busy.has(b.uid)) || games(a) - games(b) || (b.current?.score ?? -1) - (a.current?.score ?? -1));
  return list.sort(sort).map((a) => ({ a, played: counts[a.uid]?.done ?? 0, planned: counts[a.uid]?.planned ?? 0, busy: busy.get(a.uid), here: inGame.has(a.uid) }));
}
const FILTERS = [
  ['in', 'Checked in'], ['confirmed', 'Confirmed for this session'], ['fresh', 'Hasn\'t played yet'], ['fewest', 'Fewest games first'],
  ['primary', 'Main role = selected slot'], ['secondary', 'Main or second role = selected slot'], ['rank', 'Highest current rank'], ['peak', 'Highest season peak'], ['all', 'Every applicant (also not invited)'],
];

function rosterLines(c, g, side, { links = true, mention = false, teams = g.teams } = {}) {
  const game = GAMES[c.game];
  return slotsOf(c).map((sl) => {
    const u = teams[side]?.[sl.id];
    const a = u ? c.apps[u] : null;
    if (!a) return `\`${sl.label.padEnd(8)}\` —`;
    const who = mention && S.reachable(c, u) ? `<@${u}>` : `**${a.name}**`;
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
  const edits = g.status === 'published' && hasEdits(g);
  if (edits) lines.push('✏️ **Unpublished changes.** Players still see the published roster: press **Update Card** to publish these changes (they are checked again first), or **Discard Changes**.');
  if (g.cardStale) lines.push('⚠️ The card or the voice channels in Discord are behind the roster (Discord refused an update). Press **Update Card** to try again.');
  const warn = warnings(c, s, g, i.guildId);
  if (warn.length) lines.push('', ...warn.slice(0, 8).map((w) => `${w.level === 'block' ? '⛔' : w.level === 'warn' ? '⚠️' : 'ℹ️'} ${w.text}`));
  const sel = st.slot ? `${sideName(c, Number(st.slot[0]))} ${slotsOf(c).find((x) => x.id === st.slot.split(':')[1])?.label}` : null;
  lines.push('', sel ? `🎯 **Selected slot: ${sel}**. Pick a player below to put them there (picking someone already in this game swaps them).` : '🎯 Pick a slot first, then a player.');
  const fields = [0, 1].map((side) => ({ name: `${SIDE_EMOJI[side]} ${sideName(c, side)}${edits ? ' (edited)' : ''}`, value: rosterLines(c, g, side, { links: false, teams: working(g) }), inline: true }));
  const e = U.card({ title: `🎮 Session #${s.no} · Game ${pad(g.no)}${c.test ? ' (TEST)' : ''}`, kind: g.status === 'published' ? 'good' : 'info', lines, fields, note: `${game.name} · nothing changes on its own: every slot is your choice` });
  const locked = g.status === 'done' || g.status === 'cancelled';
  const slotOpts = [0, 1].flatMap((side) => slotsOf(c).map((sl) => {
    const u = working(g)[side]?.[sl.id];
    return { label: `${sideName(c, side)} · ${sl.label}`, value: `${side}:${sl.id}`, emoji: SIDE_EMOJI[side], description: u ? `${c.apps[u]?.name ?? u}` : 'empty', default: st.slot === `${side}:${sl.id}` };
  }));
  const cands = candidates(c, s, g, st.filter, st.slot);
  // 🎮 playing now · 🟢 checked in · ✅ confirmed · ⏳ invited, no answer · ⚪ other
  const playerOpts = cands.map(({ a, played, planned, busy, here }) => {
    const inv = s.invites[a.uid]?.status;
    const out = s.checkedIn[a.uid] && !busy && !here ? satOut(s, a.uid) : 0;
    return {
      label: `${a.name}${here ? ' (in this game)' : ''} · ${played} played${planned ? `, ${planned} upcoming` : ''}${out >= 2 ? ` · sat out ${out}` : ''}`, value: a.uid,
      emoji: busy ? '🎮' : s.checkedIn[a.uid] ? '🟢' : inv === 'confirmed' ? '✅' : inv === 'pending' ? '⏳' : '⚪',
      description: `${S.shortRank(a.current)} · peak ${S.shortRank(a.peak)} · ${roleLabel(c.game, a.primary)}/${roleLabel(c.game, a.secondary)}${busy ? ` · playing G${busy}` : s.checkedIn[a.uid] ? ' · checked in' : inv === 'confirmed' ? ' · confirmed' : ''}`,
    };
  });
  const blocked = warn.some((w) => w.level === 'block');
  const pub = g.status === 'published';
  return U.screen(e, [
    locked ? null : U.menu(`to:gslot:${c.id}:${s.id}:${g.no}`, 'Select a slot', slotOpts),
    locked ? null : (playerOpts.length ? U.pagedMenu(i, `to:gpl:${c.id}:${s.id}:${g.no}`, sel ? `Put a player in ${sel}` : 'Pick a slot first, then a player', playerOpts, { disabled: !st.slot }) : U.menu(`to:gpl:${c.id}:${s.id}:${g.no}`, 'Nobody matches this filter', [{ label: 'Nobody matches this filter', value: 'none' }], { disabled: true })),
    locked ? null : U.menu(`to:gfil:${c.id}:${s.id}:${g.no}`, 'Which players to list', FILTERS.map(([v, l]) => ({ label: `Show: ${l}`, value: v, default: st.filter === v }))),
    locked ? null : U.buttons([[`to:gclr:${c.id}:${s.id}:${g.no}`, 'Clear Slot', null, ButtonStyle.Secondary, !st.slot], [`to:gclrt:${c.id}:${s.id}:${g.no}:0`, `Clear ${sideName(c, 0)}`, null, ButtonStyle.Secondary], [`to:gclrt:${c.id}:${s.id}:${g.no}:1`, `Clear ${sideName(c, 1)}`, null, ButtonStyle.Secondary], [`to:gcopy:${c.id}:${s.id}:${g.no}`, 'Copy Previous', '📄', ButtonStyle.Secondary], [`to:gtime:${c.id}:${s.id}:${g.no}`, 'Set Time', '🕓', ButtonStyle.Secondary]]),
    U.buttons(locked
      ? [[`to:gmore:${c.id}:${s.id}:${g.no}`, 'Observations', '📝', ButtonStyle.Secondary], [`to:s:${c.id}:${s.id}`, 'Back to Session', null, ButtonStyle.Secondary]]
      : edits
        ? [[`to:gpub:${c.id}:${s.id}:${g.no}`, 'Update Card', '📣', ButtonStyle.Success, blocked || !filled(c, g)], [`to:gdisc:${c.id}:${s.id}:${g.no}`, 'Discard Changes', '↩️', ButtonStyle.Secondary], [`to:gmove:${c.id}:${s.id}:${g.no}`, 'Move to Team Voice', '🎧', ButtonStyle.Primary], [`to:gdone:${c.id}:${s.id}:${g.no}`, 'Mark Completed', '✅', ButtonStyle.Secondary], [`to:gmore:${c.id}:${s.id}:${g.no}`, 'More', '⋯', ButtonStyle.Secondary]]
        : [[`to:gpub:${c.id}:${s.id}:${g.no}`, pub ? 'Update Card' : 'Publish Game', '📣', ButtonStyle.Success, blocked || !filled(c, g)], [`to:gmove:${c.id}:${s.id}:${g.no}`, 'Move to Team Voice', '🎧', ButtonStyle.Primary, !pub], [`to:gret:${c.id}:${s.id}:${g.no}`, 'Back to Waiting Room', '⏳', ButtonStyle.Secondary, !pub], [`to:gdone:${c.id}:${s.id}:${g.no}`, 'Mark Completed', '✅', ButtonStyle.Secondary, !pub], [`to:gmore:${c.id}:${s.id}:${g.no}`, 'More', '⋯', ButtonStyle.Secondary]]),
  ]);
}
function moreScreen(i, c, s, g, top) {
  const lines = [];
  if (top) lines.push(top, '');
  lines.push('Observations are private to managers. Preview shows exactly what players see when the game is published.');
  const ps = [...new Set([...playersOf(g), ...playersOf(g, working(g))])];
  return U.screen(U.note(`⋯ Game ${pad(g.no)} · More`, lines), [
    ps.length ? U.menu(`to:gnote:${c.id}:${s.id}:${g.no}`, 'Add an observation about…', ps.slice(0, 25).map((u) => ({ label: c.apps[u]?.name ?? u, value: u }))) : null,
    U.buttons([[`to:gprev:${c.id}:${s.id}:${g.no}`, 'Preview Game Announcement', '👁️', ButtonStyle.Secondary], [`to:gcancel:${c.id}:${s.id}:${g.no}`, 'Cancel Game', null, ButtonStyle.Danger, g.status === 'done' || g.status === 'cancelled'], [`to:g:${c.id}:${s.id}:${g.no}`, 'Back to Game', null, ButtonStyle.Secondary], [`to:s:${c.id}:${s.id}`, 'Back to Session', null, ButtonStyle.Secondary]]),
  ]);
}

/** The card players see (no notes, no recommendations, nothing private). */
function gameCard(gid, c, s, g) {
  const game = GAMES[c.game];
  const fields = [0, 1].map((side) => {
    const ml = game.multiLink?.(Object.values(g.teams[side] ?? {}).map((u) => c.apps[u]?.account)); // always the COMMITTED roster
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
  const problems = [];
  try {
    for (const side of [0, 1]) {
      // exactly the committed team (+ managers): a substitute gets in, the player they replaced loses access
      const team = Object.values(g.teams[side] ?? {}).filter((u) => u && !S.isFake(u));
      const managerIds = new Set(base.map((x) => x.id));
      const ow = [...base, ...team.filter((u) => !managerIds.has(u)).map((id) => ({ id, type: OverwriteType.Member, allow: Sessions().ALLOW_VOICE }))];
      let ch = await Sessions().fetchCh(client, g.voice[side]);
      if (ch) await ch.permissionOverwrites?.set?.(ow, 'Trial game roster').catch((err) => problems.push(`${sideName(c, side)} voice: ${U.fit(err?.message ?? err, 80)}`));
      else {
        ch = await guild.channels.create({ name: `${SIDE_EMOJI[side]} ${c.test ? 'Test ' : ''}#${s.no} G${g.no} ${sideName(c, side)}`, type: ChannelType.GuildVoice, parent, permissionOverwrites: ow });
        g.voice[side] = ch.id;
        if (c.test) (c.testArtifacts ??= []).push({ kind: 'channel', id: ch.id });
      }
    }
    store.save();
    return problems.length ? { problems } : {};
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
      if (!S.reachable(c, u)) { out.skipped++; continue; } // fakes, and real people in a silent test round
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
  const left = [];
  for (const id of g.voice ?? []) { const ch = await Sessions().fetchCh(client, id); if (ch?.delete && !(await ch.delete().then(() => true).catch(() => false))) left.push(id); }
  if (left.length) (s.problems ??= []).push(`couldn't delete the team voice channels of Game ${pad(g.no)}: delete them by hand`);
  g.voice = [null, null];
  delete g.edit; // a completed game keeps the roster that was actually played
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
    const out = s && s.checkedIn?.[x.u] ? satOut(s, x.u) : 0;
    const flag = `${x.games.length === 0 ? '🟠 ' : x.games.length < avg - 1 ? '🟡 ' : ''}${out >= 2 ? `⏳${out} ` : ''}`;
    const gs = x.games.map((t) => `${s ? '' : `#${t.ss.no}`}G${t.g.no}${SIDE_EMOJI[t.side]}${Manage().slotLabel(c, t.slot)}${t.g.status === 'done' ? '✓' : '○'}`).join(' ');
    lines.push(`${flag}**${x.a.name}** · ${S.shortRank(x.a.current)} · ${roleLabel(c.game, x.a.primary)}/${roleLabel(c.game, x.a.secondary)} · ${x.done} played\n-# ${gs || 'no games yet'}`);
  }
  const all = S.sessionsSorted(c);
  return U.screen(U.note(`🔄 Player Rotation · ${s ? `Session #${s.no}` : 'All Sessions'}`, lines, 'info', `✓ played · ○ upcoming · 🟠 no games · 🟡 clearly fewer than average (${avg.toFixed(1)})${s ? ' · ⏳N sat out the last N games' : ''}. Information only: nothing is assigned automatically.`), [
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
  if (action === 'gopen' && U.turnPage(i)) return U.show(i, Sessions().sessionScreen(i, c, s));
  const g = s.games[action === 'gopen' ? U.picked(i)[0] : gno];
  if (!g) return U.show(i, Sessions().sessionScreen(i, c, s, '⚠️ That game no longer exists.'));
  const key = `${gid}:${c.id}:${s.id}:${g.no}`;
  return withLock(key, async () => {
    const st = uiOf(i, c, s, g);
        if (action === 'g' || action === 'gopen') return U.show(i, builderScreen(i, c, s, g));
    if (action === 'gmore') return U.show(i, moreScreen(i, c, s, g));
    if (action === 'gslot') { st.slot = i.values?.[0] ?? null; return U.show(i, builderScreen(i, c, s, g)); }
    if (action === 'gfil') { st.filter = i.values?.[0] ?? 'in'; return U.show(i, builderScreen(i, c, s, g)); }
    const blocked = L.canEditGame(s, g);
    if (blocked && !['gnote', 'gprev'].includes(action)) return U.show(i, builderScreen(i, c, s, g, `⚠️ ${blocked.reason}`));
    if (action === 'gpl') {
      if (U.turnPage(i)) return U.show(i, builderScreen(i, c, s, g));
      const u = U.picked(i)[0];
      if (!st.slot || !u || !c.apps[u]) return U.show(i, builderScreen(i, c, s, g, '⚠️ Pick a slot first.'));
      if (c.apps[u].status === 'withdrawn') return U.show(i, builderScreen(i, c, s, g, `⛔ ${c.apps[u].name} has withdrawn.`));
      const teams = editable(g);
      const [side, slot] = [Number(st.slot[0]), st.slot.slice(2)];
      const prev = teams[side][slot] ?? null;
      let from = null; // is the picked player already in this game? then swap
      for (const sd of [0, 1]) for (const [sl, who] of Object.entries(teams[sd])) if (who === u) from = [sd, sl];
      if (from) teams[from[0]][from[1]] = prev;
      teams[side][slot] = u;
      for (const sd of [0, 1]) for (const k of Object.keys(teams[sd])) if (!teams[sd][k]) delete teams[sd][k];
      if (g.edit && !hasEdits(g)) delete g.edit;
      store.save();
      // move the selection to the next empty slot, so filling a team is quick
      const order = [0, 1].flatMap((sd) => slotsOf(c).map((x) => `${sd}:${x.id}`));
      st.slot = order.slice(order.indexOf(st.slot) + 1).find((k) => !teams[Number(k[0])][k.slice(2)]) ?? st.slot;
      const msg = from ? `🔁 Swapped ${c.apps[u].name}${prev ? ` and ${c.apps[prev]?.name}` : ''}.` : prev ? `🔁 ${c.apps[u].name} replaces ${c.apps[prev]?.name}.` : `➕ ${c.apps[u].name} added.`;
      return U.show(i, builderScreen(i, c, s, g, `${msg}${g.status === 'published' ? ' Not published yet: press **Update Card** to tell the players.' : ''}`));
    }
    if (action === 'gclr') {
      if (st.slot) { const teams = editable(g); delete teams[Number(st.slot[0])][st.slot.slice(2)]; if (g.edit && !hasEdits(g)) delete g.edit; }
      store.save();
      return U.show(i, builderScreen(i, c, s, g, '🧹 Slot cleared.'));
    }
    if (action === 'gclrt') { const teams = editable(g); teams[Number(extra)] = {}; if (g.edit && !hasEdits(g)) delete g.edit; store.save(); return U.show(i, builderScreen(i, c, s, g, `🧹 ${sideName(c, Number(extra))} cleared.`)); }
    if (action === 'gdisc') { delete g.edit; store.save(); return U.show(i, builderScreen(i, c, s, g, '↩️ Changes discarded: back to the published roster.')); }
    if (action === 'gcopy') {
      const prev = Object.values(s.games).filter((x) => x.no !== g.no && x.status !== 'cancelled' && playersOf(x).length).sort((a, b) => b.no - a.no)[0];
      if (!prev) return U.show(i, builderScreen(i, c, s, g, '⚠️ There is no earlier game in this session to copy.'));
      if (g.status === 'published') g.edit = clone(prev.teams); else g.teams = clone(prev.teams);
      store.save();
      return U.show(i, builderScreen(i, c, s, g, `📄 Copied Game ${pad(prev.no)}. Change what you like.`));
    }
    if (action === 'gtime') return i.showModal(U.modal(`to:m:gtime:${c.id}:${s.id}:${g.no}`, `Game ${pad(g.no)} start time`, [U.textField('at', 'Start time', { value: Sessions().hhmm(g.at), placeholder: '19:30', max: 16, hint: 'e.g. 19:30 (same day) or 21.01 19:30' })]));
    if (action === 'gprev') return U.show(i, U.screen(gameCard(gid, c, s, { ...g, teams: working(g) }).setFooter({ text: 'PREVIEW · only you can see this' }), [U.buttons([[`to:g:${c.id}:${s.id}:${g.no}`, 'Back to Game', null, ButtonStyle.Secondary]])]));
    if (action === 'gnote') {
      const u = i.values?.[0];
      return i.showModal(U.modal(`to:m:note:${c.id}:${u}:${s.id}:${g.no}`, `Observation · ${U.fit(c.apps[u]?.name ?? '', 25)}`, [U.textField('text', 'Observation', { long: true, max: 500, hint: `Session #${s.no} · Game ${pad(g.no)}. Short and factual` })]));
    }
    if (action === 'gcancel') {
      if (g.status === 'published') await finishGame(i.client, gid, c, s, g).catch(() => {});
      g.status = 'cancelled';
      delete g.edit;
      store.save();
      return U.show(i, Sessions().sessionScreen(i, c, s, `✖️ Game ${pad(g.no)} cancelled.`));
    }
    if (action === 'gpub') {
      if (s.status !== 'live') return U.show(i, builderScreen(i, c, s, g, '⚠️ Start the session first (session screen → **Start Session**): that opens the session chat and waiting room.'));
      if (warnings(c, s, g, gid).some((x) => x.level === 'block')) return U.show(i, builderScreen(i, c, s, g, '⛔ Fix the ⛔ problems first.'));
      await i.deferUpdate?.().catch(() => {});
      const res = await publishGame(i.client, gid, c, s, g, i.user.id);
      return U.show(i, builderScreen(i, c, s, g, res.text));
    }
    if (action === 'gmove' || action === 'gret') {
      if (g.status !== 'published') return U.show(i, builderScreen(i, c, s, g, '⚠️ Publish the game first.'));
      await i.deferUpdate?.().catch(() => {});
      if (action === 'gmove') { const v = await ensureVoice(i.client, gid, c, s, g); if (v.error) return U.show(i, builderScreen(i, c, s, g, `⚠️ ${v.error}`)); }
      const o = await movePlayers(i.client, gid, c, s, g, action === 'gmove' ? 'team' : 'wait');
      return U.show(i, builderScreen(i, c, s, g, `${moveText(o, action === 'gmove' ? 'their team voice channels' : 'the waiting room')}${hasEdits(g) ? '\n-# Moved by the published roster: your unpublished changes are not live yet.' : ''}`));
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

/**
 * Publish a game, or publish the unpublished changes ("Update Card"). Checked again under a server-wide lock, so two
 * managers can never put the same player in two running games. The roster is committed and saved FIRST (that is
 * what reserves the players); then Discord is brought in line: session access, the voice channels' permissions (a
 * substitute gets in, the replaced player loses access and is moved back to the waiting room) and the card. When
 * Discord refuses something, the game is marked so the screen says so, and pressing Update Card again repairs it.
 */
async function publishGame(client, gid, c, s, g, by) {
  return withLock(`${gid}:trial-commit`, async () => {
    const live = L.canEditGame(s, g);
    if (live) return { text: `⚠️ ${live.reason}` };
    const clash = warnings(c, s, g, gid).filter((x) => x.level === 'block'); // again, under the lock: another manager may have published meanwhile
    if (clash.length) return { text: `⛔ Not published: ${clash.map((x) => x.text).join(' · ')}` };
    if (!playersOf(g, working(g)).length) return { text: '⚠️ Put some players in first.' };
    const ch = await Sessions().ensureSessionChannels(client, gid, c, s);
    if (ch.error) return { text: `⚠️ ${ch.error}` };
    const first = g.status !== 'published';
    const before = { teams: clone(g.teams), edit: g.edit ? clone(g.edit) : null, status: g.status, publishedAt: g.publishedAt };
    const removed = playersOf(g).filter((u) => !playersOf(g, working(g)).includes(u));
    g.teams = clone(working(g));
    delete g.edit;
    g.status = 'published';
    g.publishedAt ??= Date.now();
    try { store.persist('the trial game'); } catch {
      Object.assign(g, { teams: before.teams, status: before.status, publishedAt: before.publishedAt });
      if (before.edit) g.edit = before.edit;
      return { text: '⚠️ Not published: I couldn\'t save it (disk problem?). Nothing changed in Discord. Try again in a minute.' };
    }
    const problems = [];
    const people = playersOf(g).filter((u) => !S.isFake(u));
    const acc = await Sessions().grantSessionAccess(client, gid, c, s, people);
    if (acc.failed.length) problems.push(`${acc.failed.length} player(s) couldn't be given access to the session chat`);
    const v = await ensureVoice(client, gid, c, s, g);
    if (v.error) problems.push(v.error);
    for (const pr of v.problems ?? []) problems.push(pr);
    // players taken out of a running game: back to the waiting room if they're in its team voice
    if (!first && removed.length) {
      const guild = await client.guilds.fetch(gid).catch(() => null);
      for (const u of removed.filter((x) => S.reachable(c, x))) {
        const mem = await guild?.members?.fetch(u).catch(() => null);
        if (mem?.voice?.channelId && (g.voice ?? []).includes(mem.voice.channelId) && s.channels?.waitingId) await mem.voice.setChannel(s.channels.waitingId).catch(() => problems.push(`couldn't move ${c.apps[u]?.name ?? u} back to the waiting room`));
      }
    }
    const card = gameCard(gid, c, s, g);
    const reach = people.filter((u) => S.reachable(c, u));
    const newcomers = first ? reach : reach.filter((u) => !(g.pinged ?? []).includes(u));
    let posted = null;
    if (!first && g.messageId) posted = await ch.text.messages.edit(g.messageId, { embeds: [card], allowedMentions: { parse: [] } }).catch(() => null);
    if (!posted) {
      posted = await ch.text.send({ content: newcomers.length ? newcomers.map((u) => `<@${u}>`).join(' ') : undefined, embeds: [card], allowedMentions: { users: newcomers } }).catch(() => null);
      if (posted?.id) g.messageId = posted.id;
    } else if (newcomers.length) await ch.text.send({ content: `${newcomers.map((u) => `<@${u}>`).join(' ')} you're in Game ${pad(g.no)}: check the card above.`, allowedMentions: { users: newcomers } }).catch(() => problems.push('couldn\'t ping the new players'));
    if (!posted) problems.push('couldn\'t post the card in the session chat');
    g.pinged = [...new Set([...(g.pinged ?? []), ...newcomers])];
    g.cardStale = problems.length ? Date.now() : undefined;
    if (!g.cardStale) delete g.cardStale;
    S.history(c, by, `${first ? 'published' : 'updated'} Session #${s.no} Game ${pad(g.no)}`);
    store.save();
    if (problems.length) return { ok: true, problems, text: `📣 ${first ? 'Published' : 'Updated'} (the roster is saved and the players are reserved), but Discord refused something:\n${problems.map((x) => `⚠️ ${x}`).join('\n')}\nPress **Update Card** to try again.` };
    return { ok: true, text: `📣 ${first ? 'Published' : 'Updated'}: the card is in <#${s.channels.textId}> and the team voice channels match the roster. Only the players in this game were pinged.${removed.length && !first ? ` ${removed.length} replaced player${removed.length > 1 ? 's' : ''} lost access to the team voice.` : ''}` };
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

module.exports = { withLock, clone, satOut, GAME_STATUS, filled, playersOf, working, hasEdits, publishGame, newGame, playCounts, warnings, candidates, builderScreen, gameCard, ensureVoice, movePlayers, finishGame, rotationScreen, onButton, onModal };
