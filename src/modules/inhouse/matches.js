// Creating a match (teams, captains, roles, channels, lobby) and cleaning its channels up afterwards.

const { ChannelType, EmbedBuilder, PermissionFlagsBits: P, OverwriteType } = require('discord.js');
const store = require('../../store');
const MAPS = require('./maps');
const { colors, inhouse: settings } = require('../../config');
const { GAMES, rating } = require('./games');
const { balance } = require('./balance');
const Core = require('./core');
const Duo = require('./duo');
const Economy = require('./economy');
const Live = require('./live');
const Lobby = require('./lobby');
const Panel = require('./panel');
const Profile = require('./profile');
const Results = require('./results');

async function createMatch(client, gid, game, entries, readyMsgId, opts = {}) {
  if (GAMES[game].hasMaps) await MAPS.warm(game).catch(() => {}); // map pictures (cached for a day)
  const data = Core.ih(gid);
  const def = GAMES[game];
  const cfg = Core.gameCfg(gid, game);

  const profiles = Object.fromEntries(entries.map((e) => [e.userId, Core.profileOf(gid, e.userId, game)]));
  const duo = Duo.duoRules(gid, game, entries);
  const variety = Profile.duoCost(gid, game);
  let teams; let totals; let mm;
  if (opts.fixedTeams) { // runback: same teams
    teams = opts.fixedTeams.map((t) => t.map((p) => ({ ...p, rating: rating(game, profiles[p.userId], p.role ?? undefined) || p.rating })));
    totals = teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0));
    mm = { how: 'runback' };
  } else {
    let res;
    ({ teams, totals, ...res } = balance(def, entries, profiles, { extraCost: (A, B) => (variety ? variety(A, B) : 0) + duo.cost(A, B) }));
    const duoBroken = !!(duo.active.length && duo.cost(teams[0]));
    if (duoBroken) Core.log(client, gid, `👯 Couldn't follow every duo rule in this match (probably both on the same role) — balanced as well as possible.`);
    mm = { how: 'balanced', considered: res.considered, fair: res.fair, duos: duo.active.length, duoBroken, variety: !!variety };
  }
  if (!opts.fixedTeams && Live.splitRealPlayers(teams)) totals = teams.map((t) => t.reduce((sum, p) => sum + p.rating, 0));
  // 🧮 Why these teams — kept on the match so staff can see it in the Control Centre
  Object.assign(mm, {
    totals: totals.slice(), gap: Math.abs(totals[0] - totals[1]),
    filled: teams.flat().filter((p) => p.filled).map((p) => ({ u: p.userId, role: p.role })),
    queuedAt: Object.fromEntries(entries.map((e) => [e.userId, e.role ?? null])),
  });
  const id = ++data.counter;
  const capPlan = require('./captains').plan(gid, game, teams); // preferences → volunteers → least recent captain
  const captains = capPlan.captains;
  // 🗺️ Valorant: the map veto setting (website / Discord / off); Overwatch: the map mode from Map Pool
  const VETO = require('./mapveto');
  const vetoOn = def.hasMaps && (game === 'val' ? VETO.mode(gid) !== 'off' : cfg.mapMode === 'veto');
  if (duo.active.length) { // 👯 duos last ONE match — this one uses them up
    const used = new Set(duo.active.map((d) => `${d.a}|${d.b}`));
    data.duos[game] = Duo.duosOf(gid, game).filter((d) => !used.has(`${d.a}|${d.b}`));
  }
  const m = {
    id, game, status: 'live', createdAt: Date.now(), teams, totals, captains,
    map: def.hasMaps && !vetoOn ? Lobby.pickMap(gid, game) : null,
    veto: vetoOn ? (game === 'val' ? VETO.pool(gid) : Lobby.vetoPool(gid, game)) : null,
    lobby: { hostId: captains[0] },
    reports: { 1: null, 2: null }, channels: {},
    duos: duo.active.length ? duo.active : undefined, // 👯 a duo lasts one match: it's used up here
    casual: data.offseason ? true : undefined, // 🌙 offseason: played for fun, not ranked
    bounties: data.offseason ? [] : Economy.bountiesFor(gid, game, entries),
    runbackOf: opts.runbackOf,
    mm,
    test: entries.some((e) => Core.isDummy(e.userId)) || undefined,
    gid,
    captainPick: capPlan.settled.every(Boolean) ? undefined
      : { until: Date.now() + (settings.captainVolunteerSeconds ?? 30) * 1000, settled: capPlan.settled, how: capPlan.how },
  };
  data.matches[id] = m;
  store.save();
  Panel.refreshPanel(client, gid, game).catch(() => {}); // in the background — the lobby doesn't wait for the queue panel
  const startedAt = Date.now();

  const guild = await client.guilds.fetch(gid);
  const staffRole = data.staffRoleId;
  const textAllow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks, P.AttachFiles];
  const voiceAllow = [P.ViewChannel, P.Connect, P.Speak, P.UseVAD, P.Stream];
  const tag = def.short.toLowerCase();
  const parent = cfg.categoryId;
  const realIds = (team) => team.map((p) => p.userId).filter((u) => !Core.isDummy(u));

  try {
    // 1) A role per team ("🔵 Blue #12" / "🔴 Red #12"): only players can join their team voice, and staff can @ping a team.
    //    If the bot can't make roles (no Manage Roles), it falls back to per-person permissions.
    m.roleIds = null;
    // (everything below runs side by side where possible — one step after another took ages)
    const made = await Promise.all([0, 1].map((t) => guild.roles.create({ name: `${t ? '🔴 Red' : '🔵 Blue'} #${id}`, color: t ? 0xef4444 : 0x3b82f6, mentionable: true, reason: `Inhouse match #${id}` }).catch(() => null)));
    const roles = made.filter(Boolean);
    let giving = Promise.resolve();
    if (roles.length === 2) {
      m.roleIds = roles.map((r) => r.id);
      store.save();
      // hand out the team roles while the channels are being made (no need to look each player up first)
      giving = Promise.all([0, 1].flatMap((t) => realIds(teams[t]).map((u) =>
        guild.members.addRole({ user: u, role: m.roleIds[t], reason: `Inhouse match #${id}` }).catch(() => {}))));
    } else {
      await Promise.all(roles.map((r) => r.delete().catch(() => {})));
    }
    const who = (t, allow) => (m.roleIds
      ? [{ id: m.roleIds[t], type: OverwriteType.Role, allow }]
      : realIds(teams[t]).map((u) => ({ id: u, type: OverwriteType.Member, allow })));
    const bot = (allow) => ({ id: client.user.id, type: OverwriteType.Member, allow: [...allow, P.ManageChannels, P.MoveMembers] });
    const staff = (allow) => (staffRole ? [{ id: staffRole, type: OverwriteType.Role, allow }] : []);

    // 2) One shared lobby: everyone can read it, only players + staff can write · 3) team voice (all three at once)
    const lobbyP = guild.channels.create({
      name: `${tag}-${id}-lobby`, type: ChannelType.GuildText, parent,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads] },
        bot(textAllow), ...staff(textAllow), ...who(0, textAllow), ...who(1, textAllow),
      ],
    });
    // 3) Team voice: only that team (and staff) can join. Others see it, and use 👀 Spectate in #ongoing-matches (muted).
    const [lobby, ...voice] = await Promise.all([lobbyP, ...[0, 1].map((t) => guild.channels.create({
      name: `${t ? '🔴' : '🔵'} ${def.short} #${id} ${t ? 'Red' : 'Blue'}`, type: ChannelType.GuildVoice, parent,
      permissionOverwrites: [Lobby.spectatorOverwrite(gid, guild), bot(voiceAllow), ...staff(voiceAllow), ...who(t, voiceAllow)],
    }))]);
    m.channels = { lobby: lobby.id, text: [], voice: voice.map((c) => c.id) };
    store.save();

    const all = teams.flat().map((p) => p.userId);
    m.gid = gid;
    // the team card is drawn now so it's ready when Discord asks for it — but the lobby never waits more than 3 s for it
    await Promise.race([require('./teamcard').render(client, gid, m).catch(() => null), new Promise((r) => setTimeout(r, 3000))]);
    const lobbyMsg = await lobby.send({ ...Lobby.lobbyPayload(gid, m), allowedMentions: { parse: [] } });
    m.lobbyMessageId = lobbyMsg.id;
    m.lobbyV2 = true;
    await require('./captains').begin(client, gid, m, lobby); // 👑 captains first, then the veto / draft (afterCaptains)
    store.save();
    giving.catch(() => {});
    console.log(`[inhouse] match #${id} lobby ready in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    Lobby.refreshOngoing(client, gid).catch(() => {});
    Core.log(client, gid, new EmbedBuilder().setColor(def.color).setTitle(`⚔️ Match #${id} created — ${def.name}`)
      .setDescription(`${m.map ? `🗺️ ${MAPS.mapLabel(m.map)}\n` : ''}Rating ${m.totals[0]} vs ${m.totals[1]} • <#${lobby.id}>${m.roleIds ? '' : '\n-# ⚠️ Couldn\'t create team roles (give the bot **Manage Roles**) — used per-person permissions instead.'}`)
      .addFields([0, 1].map((t) => ({
        name: Results.teamLabel(m, t + 1),
        value: m.teams[t].map((p) => `${p.role ? `${Core.roleDef(game, p.role)?.emoji ?? ''} ` : ''}<@${p.userId}> · ${p.rating}${p.filled ? ' (fill)' : ''}`).join('\n'),
        inline: true,
      }))));

    // Move players from the waiting room into their team voice
    if (cfg.waitingVoiceId) {
      for (const t of [0, 1]) {
        for (const p of teams[t]) {
          const mem = await guild.members.fetch(p.userId).catch(() => null);
          if (mem?.voice?.channelId === cfg.waitingVoiceId) await mem.voice.setChannel(voice[t].id).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.error('[inhouse] could not create match channels', err);
    const qch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
    const errMsg = await qch?.send({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription(`⚠️ Match #${id} was made but I couldn't create its channels (I need **Manage Channels**, **Manage Roles** and **Move Members**). Staff can cancel it with \`/inhouse cancel match:${id}\`.`)] }).catch(() => null);
    if (errMsg) Core.deleteLater(gid, qch.id, errMsg.id, 10 * 60_000);
    Core.log(client, gid, `⚠️ Match **#${id}**: couldn't create the channels — ${String(err.message).slice(0, 200)}`);
  }

  // Short public note in the queue channel
  const qch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  if (m.channels.lobby && qch) {
    const note = await qch.send({ embeds: [new EmbedBuilder().setColor(def.color).setDescription(`⚔️ **Match #${id}** is live! Teams and links in <#${m.channels.lobby}>.`)] }).catch(() => null);
    if (note) Core.deleteLater(gid, qch.id, note.id, 2 * 60_000); // gone after 2 minutes
  }
  // The ready-check message has been replaced by the match
  if (readyMsgId && qch) Core.deleteLater(gid, qch.id, readyMsgId, 10_000);
  return m;
}

/** Delete a finished match's channels right on time (the 30-second tick is only the backup). */
function scheduleCleanup(client, gid, m) {
  const ms = Math.max(1000, (m.deleteAt ?? Date.now()) - Date.now());
  setTimeout(() => {
    if (!m.deleteAt) return;
    if (Date.now() < m.deleteAt - 1000) return; // extended (runback vote) — a newer timer handles it
    cleanupMatch(client, gid, m).then(() => store.save()).catch((err) => console.error('[inhouse] cleanup', err));
  }, ms);
}

async function cleanupMatch(client, gid, m) {
  if (m.cleaning) return;
  m.cleaning = true;
  try { await cleanupMatchNow(client, gid, m); } finally { m.cleaning = false; }
}

async function cleanupMatchNow(client, gid, m) {
  const cfg = Core.gameCfg(gid, m.game);
  const guild = await client.guilds.fetch(gid).catch(() => null);
  // Move people back to the waiting room before deleting the voice channels
  if (guild && cfg.waitingVoiceId) {
    for (const vid of m.channels.voice ?? []) {
      const vc = await client.channels.fetch(vid).catch(() => null);
      for (const mem of vc?.members?.values() ?? []) await mem.voice.setChannel(cfg.waitingVoiceId).catch(() => {});
    }
  }
  for (const cid of [m.channels.lobby, ...(m.channels.text ?? []), ...(m.channels.voice ?? [])].filter(Boolean)) {
    const ch = await client.channels.fetch(cid).catch(() => null);
    await ch?.delete(`Inhouse match #${m.id} finished`).catch(() => {});
  }
  for (const rid of m.roleIds ?? []) await guild?.roles.delete(rid, `Inhouse match #${m.id} finished`).catch(() => {});
  m.roleIds = null;
  m.channels = {};
  m.deleteAt = null;
}

Object.assign(module.exports, {
  createMatch, scheduleCleanup, cleanupMatch, cleanupMatchNow,
});
