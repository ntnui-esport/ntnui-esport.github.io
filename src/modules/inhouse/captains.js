// ─── 👑 Captains + ⚙️ My Preferences ─────────────────────────
// Who captains each team:
//   1. Real people before dummies. "🚫 Never make me captain" players are skipped (unless the whole team said never).
//   2. Someone who picked "👑 I want to captain" gets it straight away (several → the one who captained least recently).
//   3. Otherwise a 👑 I'll Captain button appears in the lobby for 30 seconds — first to press it captains.
//   4. Nobody pressed → the player who captained least recently; ties → hottest win streak, then highest rating.
//   Staff can always change a captain with 👑 Captain (staff) on the lobby.
// The map veto (Overwatch/Valorant) and the draft (League) start once both captains are known.
// ⚙️ My Preferences (on every queue panel): DMs on/off and the captain preference, saved for every game.

const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, MessageFlags, EmbedBuilder,
} = require('discord.js');

const I = () => require('./index')._;
const VOLUNTEER_MS = () => (I().settings.captainVolunteerSeconds ?? 30) * 1000;
const V2 = MessageFlags.IsComponentsV2;
const PREFS = {
  want: { label: 'I Want to Captain', emoji: '👑', text: '👑 **I want to captain** — you get it whenever possible' },
  neutral: { label: 'No Preference', emoji: '🤷', text: '🤷 **No preference** — you might be asked, or picked if nobody volunteers' },
  never: { label: 'Never Captain', emoji: '🚫', text: '🚫 **Never make me captain** — unless your whole team says never' },
};
const prefOf = (gid, uid) => I().ih(gid).players[uid]?.captainPref ?? 'neutral';
const sideOf = (t) => (t === 0 ? '🔵 Blue' : '🔴 Red');

/** Candidates for captain, best first. */
function rank(gid, game, team) {
  const { isDummy, ih, statsOf } = I();
  const real = team.filter((p) => !isDummy(p.userId));
  let pool = real.length ? real : team;
  const willing = pool.filter((p) => prefOf(gid, p.userId) !== 'never');
  if (willing.length) pool = willing;
  const players = ih(gid).players;
  const stats = statsOf(gid, game);
  const key = (p) => [prefOf(gid, p.userId) === 'want' ? 0 : 1, players[p.userId]?.lastCaptain ?? 0, -(stats[p.userId]?.streak ?? 0), -(p.rating ?? 0)];
  return pool.slice().sort((a, b) => { const x = key(a); const y = key(b); for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] - y[k]; return Math.random() - 0.5; });
}

/** For a new match: the captain of each team, and whether it's settled already or waits for volunteers. */
function plan(gid, game, teams) {
  const { isDummy } = I();
  const out = teams.map((t) => {
    const list = rank(gid, game, t);
    const best = list[0];
    const realCount = list.filter((p) => !isDummy(p.userId)).length;
    const wants = prefOf(gid, best.userId) === 'want' && !isDummy(best.userId);
    return { id: best.userId, settled: wants || realCount <= 1, how: wants ? 'wants to captain' : null }; // a wanter, or nobody to ask
  });
  return { captains: out.map((x) => x.id), settled: out.map((x) => x.settled), how: out.map((x) => x.how) };
}

/** After a sub/swap: keep a captain who's still on the team, otherwise the best candidate. */
function keepOrPick(gid, game, teams, current = []) {
  return teams.map((t, k) => (t.some((p) => p.userId === current[k]) ? current[k] : rank(gid, game, t)[0].userId));
}

// ── The "Who's captain?" card in the lobby ─────────────────
function cardPayload(m, doneHow = null) {
  const cp = m.captainPick;
  const def = I().GAMES[m.game];
  const c = new ContainerBuilder().setAccentColor(0xc8aa6e);
  const line = (t) => {
    if (!cp) return `${sideOf(t)} · 👑 <@${m.captains[t]}>${doneHow?.[t] ? ` *(${doneHow[t]})*` : ''}`;
    if (cp.settled[t]) return `${sideOf(t)} · ✅ <@${m.captains[t]}>${cp.how?.[t] ? ` *(${cp.how[t]})*` : ''}`;
    return `${sideOf(t)} · ⏳ waiting for a volunteer…`;
  };
  const what = m.game === 'lol' ? 'the draft' : m.veto ? 'the map veto' : 'the match';
  if (cp) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${def.logo} MATCH #${m.id}\n## 👑 Who's Captain?\n${line(0)}\n${line(1)}\n` +
      `-# First on the team to press their button captains${m.game === 'lol' ? ' and drafts' : m.veto ? ' and vetoes maps' : ''}. Nobody by <t:${Math.floor(cp.until / 1000)}:R> → the player who captained least recently.`));
    c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
    c.addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`cp:vol:${m.id}:0`).setLabel(cp.settled[0] ? 'Blue Has a Captain' : 'I\'ll Captain Blue').setEmoji('👑').setStyle(ButtonStyle.Primary).setDisabled(!!cp.settled[0]),
      new ButtonBuilder().setCustomId(`cp:vol:${m.id}:1`).setLabel(cp.settled[1] ? 'Red Has a Captain' : 'I\'ll Captain Red').setEmoji('👑').setStyle(ButtonStyle.Danger).setDisabled(!!cp.settled[1]),
    ));
  } else {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${def.logo} MATCH #${m.id}\n## 👑 Captains Picked\n${line(0)}\n${line(1)}\n-# On to ${what}! Change your captain preference with ⚙️ My Preferences on the queue.`));
  }
  return { components: [c], flags: V2, allowedMentions: { parse: [] } };
}

const timers = new Map();
/** Called by createMatch: post the card (if a team still needs a captain), otherwise go straight on. */
async function begin(client, gid, m, lobby) {
  if (!m.captainPick) return finish(client, gid, m, lobby);
  const msg = await lobby.send(cardPayload(m)).catch((err) => { console.error('[captains] card', err); return null; });
  if (!msg) { // couldn't post — just use the fallback captains
    delete m.captainPick;
    return finish(client, gid, m, lobby);
  }
  m.captainPick.messageId = msg.id;
  I().store.save();
  schedule(client, gid, m);
}

function schedule(client, gid, m) {
  clearTimeout(timers.get(m.id));
  if (!m.captainPick) return;
  timers.set(m.id, setTimeout(() => timeUp(client, gid, m).catch((err) => console.error('[captains] time up', err)), Math.max(0, m.captainPick.until - Date.now()) + 250));
}

async function timeUp(client, gid, m) {
  const cp = m.captainPick;
  if (!cp || m.status !== 'live') return;
  for (const t of [0, 1]) {
    if (cp.settled[t]) continue;
    m.captains[t] = rank(gid, m.game, m.teams[t])[0].userId; // re-rank: teams may have changed meanwhile
    cp.settled[t] = true;
    (cp.how ??= [null, null])[t] = 'nobody volunteered';
  }
  return finish(client, gid, m);
}

/** Captains are known: remember who captained, update the lobby, start the veto/draft. */
let finishing = new Set();
async function finish(client, gid, m, lobbyArg) {
  if (finishing.has(m.id)) return;
  finishing.add(m.id);
  try {
    clearTimeout(timers.get(m.id)); timers.delete(m.id);
    const { ih, isDummy, store } = I();
    const cardId = m.captainPick?.messageId;
    const how = m.captainPick?.how;
    delete m.captainPick;
    m.captainsSet = true;
    m.lobby.hostId = m.captains[0];
    const now = Date.now();
    for (const uid of m.captains) if (!isDummy(uid)) (ih(gid).players[uid] ??= {}).lastCaptain = now;
    store.save();
    const lobby = lobbyArg ?? await client.channels.fetch(m.channels?.lobby).catch(() => null);
    if (cardId && lobby) {
      await lobby.messages.edit(cardId, cardPayload(m, how)).catch(() => {});
    }
    if (lobby) {
      await lobby.messages.edit(m.lobbyMessageId, { ...I().lobbyPayload(gid, m), allowedMentions: { parse: [] } }).catch(() => {});
      await I().afterCaptains(client, gid, m, lobby);
    }
  } finally { finishing.delete(m.id); }
}

/** Every minute: finish picks whose time ran out (also after a restart). */
function tick(client, gid) {
  for (const m of Object.values(I().ih(gid).matches)) {
    if (!m.captainPick) continue;
    if (m.status !== 'live') { delete m.captainPick; continue; }
    if (Date.now() >= m.captainPick.until + 1000) timeUp(client, gid, m).catch((err) => console.error('[captains] tick', err));
    else if (!timers.has(m.id)) schedule(client, gid, m);
  }
}

// ── ⚙️ My Preferences ──────────────────────────────────────
function prefsPayload(gid, uid) {
  const p = I().ih(gid).players[uid] ?? {};
  const pref = p.captainPref ?? 'neutral';
  const c = new ContainerBuilder().setAccentColor(0x5b3cc4);
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    '## ⚙️ My Preferences\n-# Only you can see this · saved for every game and every match\n\n' +
    `**📬 DMs from the bot**\n${p.dmOff ? '🔕 **Off** — no DMs; keep an eye on the queue channel when it pops' : '🔔 **On** — ready checks, MVP votes, bounty news and other important things'}\n\n` +
    `**👑 Captain**\n${PREFS[pref].text}`));
  c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('cp:dm:on').setLabel('DMs On').setEmoji('🔔').setStyle(p.dmOff ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder().setCustomId('cp:dm:off').setLabel('DMs Off').setEmoji('🔕').setStyle(p.dmOff ? ButtonStyle.Danger : ButtonStyle.Secondary),
  ));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(Object.entries(PREFS).map(([k, v]) =>
    new ButtonBuilder().setCustomId(`cp:cap:${k}`).setLabel(v.label).setEmoji(v.emoji).setStyle(k === pref ? ButtonStyle.Primary : ButtonStyle.Secondary))));
  return { components: [c], flags: V2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

// ── Buttons ────────────────────────────────────────────────
const note = (i, text, color = 0x5b3cc4) => i.reply({ embeds: [new EmbedBuilder().setColor(color).setDescription(text)], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});

async function onButton(i) {
  const [, action, a, b] = i.customId.split(':');
  const gid = i.guildId;
  const { ih, isStaff, store, isDummy, log, GAMES } = I();

  // ⚙️ Preferences
  if (action === 'prefs') return i.reply(prefsPayload(gid, i.user.id)).catch((err) => console.error('[prefs]', err));
  if (action === 'dm' || action === 'cap') {
    const p = (ih(gid).players[i.user.id] ??= {});
    if (action === 'dm') p.dmOff = a === 'off';
    else if (PREFS[a]) p.captainPref = a;
    store.save();
    return i.update(prefsPayload(gid, i.user.id)).catch((err) => console.error('[prefs]', err));
  }

  const m = ih(gid).matches[a];
  if (!m || m.status !== 'live') return note(i, 'This match is over.');

  // 👑 Volunteering
  if (action === 'vol') {
    const t = Number(b);
    const cp = m.captainPick;
    if (!cp) return note(i, 'Both captains are already picked.');
    if (cp.settled[t]) return note(i, `${sideOf(t)} already has a captain: <@${m.captains[t]}>.`);
    if (!m.teams[t]?.some((p) => p.userId === i.user.id)) return note(i, `Only players on ${sideOf(t)} can captain ${t ? 'Red' : 'Blue'}.`);
    m.captains[t] = i.user.id;
    cp.settled[t] = true;
    (cp.how ??= [null, null])[t] = 'volunteered';
    store.save();
    await i.deferUpdate().catch(() => {});
    if (cp.settled[0] && cp.settled[1]) return finish(i.client, gid, m);
    return i.editReply(cardPayload(m)).catch(() => {});
  }

  // 👑 Staff: change a captain
  if (action === 'chg') {
    if (!isStaff(i.member, gid)) return note(i, 'Only staff can change a captain. Captains come from ⚙️ My Preferences, volunteers, and who captained least recently.');
    const nameOf = (uid) => (isDummy(uid) ? `Dummy ${Number(uid.slice(-2))}` : i.guild?.members?.cache?.get(uid)?.displayName ?? I().accountName?.(m.game, I().profileOf(gid, uid, m.game)) ?? 'Player');
    const options = [0, 1].flatMap((t) => m.teams[t].map((p) => ({
      label: `${t ? 'Red' : 'Blue'} · ${nameOf(p.userId)}`.slice(0, 100), value: `${t}:${p.userId}`, emoji: t ? '🔴' : '🔵',
      description: m.captains[t] === p.userId ? 'Captain right now' : undefined, default: false,
    })));
    return i.reply({
      embeds: [new EmbedBuilder().setColor(0xc8aa6e).setTitle(`👑 Change a Captain — Match #${m.id}`).setDescription(`Now: 🔵 <@${m.captains[0]}> · 🔴 <@${m.captains[1]}>\nPick the new captain:`)],
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`cp:set:${m.id}`).setPlaceholder('New captain…').addOptions(options))],
      flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    }).catch((err) => console.error('[captains] change', err));
  }
  if (action === 'set') {
    if (!isStaff(i.member, gid)) return note(i, 'Only staff can change a captain.');
    const [t, uid] = String(i.values?.[0] ?? '').split(':');
    const team = Number(t);
    if (!m.teams[team]?.some((p) => p.userId === uid)) return note(i, 'That player isn\'t in this match anymore.');
    m.captains[team] = uid;
    m.lobby.hostId = m.captains[0];
    if (!isDummy(uid)) (ih(gid).players[uid] ??= {}).lastCaptain = Date.now();
    store.save();
    await i.update({ embeds: [new EmbedBuilder().setColor(0x22c55e).setDescription(`✅ ${sideOf(team)} captain is now <@${uid}>.`)], components: [] }).catch(() => {});
    log(i.client, gid, `👑 ${GAMES[m.game].logo} match **#${m.id}**: <@${i.user.id}> made <@${uid}> the ${sideOf(team)} captain`);
    const cp = m.captainPick;
    if (cp) {
      cp.settled[team] = true;
      (cp.how ??= [null, null])[team] = 'picked by staff';
      store.save();
      if (cp.settled[0] && cp.settled[1]) return finish(i.client, gid, m);
      const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
      return lobby?.messages.edit(cp.messageId, cardPayload(m)).catch(() => {});
    }
    const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
    await lobby?.messages.edit(m.lobbyMessageId, { ...I().lobbyPayload(gid, m), allowedMentions: { parse: [] } }).catch(() => {});
    if (m.veto && !m.map) I().refreshVeto?.(i.client, gid, m);
    if (m.draft) require('./draft').refresh(i.client, m);
    return;
  }
  return note(i, 'That button is out of date.');
}

module.exports = { name: 'captains', prefix: 'cp', commands: [], commandNames: [], onButton, plan, rank, keepOrPick, begin, tick, prefsPayload, cardPayload, PREFS };
