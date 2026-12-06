// Duo queue (rules, invites, picker) and Runback (same teams again).

const {
  ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, UserSelectMenuBuilder,
} = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { ok, fail } = require('../../util/embeds');
const { GAMES, LOL_TIERS, VAL_TIERS, OW_TIERS } = require('./games');
const Core = require('./core');
const Matches = require('./matches');
const Panel = require('./panel');

// ── 👯 Duo queue ────────────────────────────────────────────
const DUO_HOURS = 12;
// Duo rules (all games): Grandmaster+ can't duo · Master needs staff approval · everyone below duos freely.
// Valorant has no Master/GM, so Immortal = needs approval and Radiant = can't duo.
const DUO_TIERS = { lol: ['MASTER', 'GRANDMASTER', LOL_TIERS], val: ['IMMORTAL', 'RADIANT', VAL_TIERS], ow: ['MASTER', 'GRANDMASTER', OW_TIERS] };
const duoRuleText = (game) => (game === 'val' ? 'Radiant can\'t duo · Immortal needs staff approval' : 'Grandmaster+ can\'t duo · Master needs staff approval');
/** 'ok' | 'approve' (needs staff) | 'blocked' */
function duoLevel(gid, uid, game) {
  const prof = Core.profileOf(gid, uid, game);
  if (!prof) return 'ok';
  const [approveAt, blockAt, list] = DUO_TIERS[game];
  const tiers = game === 'ow' ? Object.values(prof.ranks ?? {}).map((r) => r.tier) : [prof.tier];
  const top = Math.max(-1, ...tiers.map((t) => list.indexOf(t)));
  return top >= list.indexOf(blockAt) ? 'blocked' : top >= list.indexOf(approveAt) ? 'approve' : 'ok';
}
const tooHighForDuo = (gid, uid, game) => duoLevel(gid, uid, game) === 'blocked';
const tierWord = (game, lvl) => (lvl === 'blocked' ? (game === 'val' ? 'Radiant' : 'Grandmaster or higher') : (game === 'val' ? 'Immortal' : 'Master'));

/** 🔒 A private thread in the queue channel that only staff can see — duo approvals go here. */
async function staffThread(client, gid, game) {
  const data = Core.ih(gid);
  const cfg = Core.gameCfg(gid, game);
  const known = (data.staffThreads ??= {})[game];
  if (known) {
    const th = await client.channels.fetch(known).catch(() => null);
    if (th) { if (th.archived) await th.setArchived(false).catch(() => {}); return th; }
  }
  const ch = cfg.queueChannelId ? await client.channels.fetch(cfg.queueChannelId).catch(() => null) : null;
  if (!ch?.threads?.create) return null;
  const th = await ch.threads.create({ name: '🔒 Staff · Duo Approvals', type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 10080, reason: 'Duo approvals (staff only)' }).catch((err) => { console.warn('[inhouse] staff thread', err.message); return null; });
  if (!th) return null;
  data.staffThreads[game] = th.id;
  store.save();
  const role = data.staffRoleId ? await ch.guild?.roles?.fetch(data.staffRoleId).catch(() => null) : null;
  try {
    if (role) {
      await ch.guild?.members?.fetch().catch(() => {});
      for (const mem of [...(role.members?.values?.() ?? [])].slice(0, 50)) await th.members.add(mem.id).catch(() => {});
    }
  } catch (err) { console.warn('[inhouse] adding staff to the duo thread', err.message); }
  await th.send({ embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🔒 Staff · Duo Approvals')
    .setDescription(`Only inhouse staff can see this thread.\nWhen a **${game === 'val' ? 'Immortal' : 'Master'}** player wants to duo, the request lands here — approve or deny it with the buttons.`)] }).catch(() => {});
  return th;
}
const duosOf = (gid, game) => ((Core.ih(gid).duos ??= {})[game] ??= []).filter((d) => Date.now() - d.since < DUO_HOURS * 3_600_000);
const duoOfUser = (gid, game, uid) => duosOf(gid, game).find((d) => d.a === uid || d.b === uid);
/** Balance rule: duos stay on the same team (max one duo per team). */
function duoRules(gid, game, entries) {
  const ids = new Set(entries.map((e) => e.userId));
  const active = duosOf(gid, game).filter((d) => ids.has(d.a) && ids.has(d.b)).slice(0, 2);
  const cost = (A) => {
    const inA = new Set(A.map((p) => p.userId));
    let c = 0; let sameA = 0; let sameB = 0;
    for (const d of active) {
      const together = inA.has(d.a) === inA.has(d.b);
      if (d.mode === 'same') { if (!together) c += 100_000; else if (inA.has(d.a)) sameA++; else sameB++; }
      else if (together) c += 100_000;
    }
    if (sameA > 1 || sameB > 1) c += 100_000;
    return c;
  };
  return { active, cost };
}

// ── 🔁 Runback ──────────────────────────────────────────────
function runbackRow(m) {
  const real = m.teams.flat().length; // every player has to agree (10 in a 5v5)
  const n = (m.runback?.votes ?? []).length;
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ih:runback:${m.id}`)
    .setLabel(m.runbackDone ? 'Runback! New match starting…' : `Runback — same teams, sides swapped (${n}/${real})`)
    .setEmoji('🔁').setStyle(ButtonStyle.Success).setDisabled(!!m.runbackDone));
}
async function startRunback(client, gid, m) {
  const data = Core.ih(gid);
  const ids = m.teams.flat().map((p) => p.userId);
  const busy = ids.filter((u) => !Core.isDummy(u) && (Core.liveMatchOf(gid, u) || Core.pendingOf(gid, u)));
  const lobbyCh = await client.channels.fetch(m.channels.lobby).catch(() => null);
  if (busy.length) {
    m.runbackDone = false;
    m.runback = { votes: [], extended: m.runback?.extended };
    store.save();
    await lobbyCh?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`🔁 No runback — ${busy.map((u) => `<@${u}>`).join(', ')} already joined another ready check or match.`)], allowedMentions: { parse: [] } }).catch(() => {});
    return;
  }
  for (const g of Object.keys(GAMES)) data.queues[g] = Core.queueOf(gid, g).filter((e) => !ids.includes(e.userId)); // they're playing again
  m.runbackDone = true;
  const entries = m.teams.flat().map((p) => ({ userId: p.userId, role: p.role ?? null }));
  const swapped = [m.teams[1], m.teams[0]].map((t) => t.map((p) => ({ ...p, sub: false })));
  const m2 = await Matches.createMatch(client, gid, m.game, entries, null, { fixedTeams: swapped, runbackOf: m.id });
  // Move everyone from the old team voice into the new one
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (guild && m2?.channels?.voice?.length === 2) {
    for (const [t, team] of m2.teams.entries()) {
      for (const p of team) {
        if (Core.isDummy(p.userId)) continue;
        const mem = await guild.members.fetch(p.userId).catch(() => null);
        if (mem?.voice?.channelId && (m.channels.voice ?? []).includes(mem.voice.channelId)) await mem.voice.setChannel(m2.channels.voice[t]).catch(() => {});
      }
    }
  }
  m.deleteAt = Date.now() + 5_000;
  store.save();
  Matches.scheduleCleanup(client, gid, m);
  Core.log(client, gid, `🔁 Match **#${m.id}** runback → match **#${m2?.id ?? '?'}** (sides swapped)`);
  await lobbyCh?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`🔁 **Runback!** Match #${m2?.id} is ready${m2?.channels?.lobby ? ` in <#${m2.channels.lobby}>` : ''} — same teams, sides swapped. This lobby closes now.`)], allowedMentions: { parse: [] } }).catch(() => {});
  for (const g of Object.keys(GAMES)) Panel.refreshPanel(client, gid, g).catch(() => {});
}

/** Shared by /duo invite and the 👯 Duo button on the queue panel. */
async function sendDuoInvite(i, game, partner) {
  const mode = 'same';
  const gid = i.guildId;
  const data = Core.ih(gid);
  const def = GAMES[game];
  if (!partner || partner.id === i.user.id || partner.bot) return fail(i, 'Pick a friend, not yourself. 😄');
  for (const u of [i.user.id, partner.id]) {
    if (!Core.profileOf(gid, u, game)) return fail(i, `<@${u}> isn't registered for ${def.name} yet.`);
    if (tooHighForDuo(gid, u, game)) return fail(i, `<@${u}> is **${tierWord(game, 'blocked')}** — they can't duo, so balancing stays fair.`);
    if (duoOfUser(gid, game, u)) return fail(i, `<@${u}> is already in a ${def.name} duo. (\`/duo leave\` first)`);
  }
  const token = Math.random().toString(36).slice(2, 10);
  (data.duoInvites ??= {})[token] = { a: i.user.id, b: partner.id, game, mode, expires: Date.now() + 10 * 60_000 };
  store.save();
  const msg = await i.channel?.send({
    content: `<@${partner.id}>`,
    allowedMentions: { users: [partner.id] },
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`👯 Duo invite — ${def.name}`)
      .setDescription(`<@${i.user.id}> wants to duo with you — you'll be put **🤝 on the same team** for your next match.\n-# Expires <t:${Math.floor((Date.now() + 10 * 60_000) / 1000)}:R>`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:duoyes:${token}`).setLabel('Accept').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`ih:duono:${token}`).setLabel('Decline').setStyle(ButtonStyle.Secondary),
    )],
  }).catch(() => null);
  if (!msg) { delete data.duoInvites[token]; return fail(i, 'I can\'t post the invite in this channel — try `/duo invite` somewhere else.'); }
  Core.deleteLater(gid, msg.channelId, msg.id, 10 * 60_000);
  const needsOk = [i.user.id, partner.id].some((u) => duoLevel(gid, u, game) === 'approve');
  return ok(i, `Invite sent to ${partner}. It expires in 10 minutes.${needsOk ? `\n⏳ Because one of you is **${tierWord(game, 'approve')}**, staff need to approve the duo after ${partner} accepts.` : ''}\n-# One duo per team · ${duoRuleText(game)}.`, '👯 Duo invite sent');
}

/** The private picker shown by the 👯 Duo button. */
function duoPicker(gid, uid, game) {
  const def = GAMES[game];
  const mine = duoOfUser(gid, game, uid);
  if (mine) {
    const other = mine.a === uid ? mine.b : mine.a;
    return {
      embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`👯 Your ${def.name} duo`)
        .setDescription(`You're duo'd with <@${other}> — **🤝 same team** in your next match together.\n-# You both still join the queue as normal. The duo ends after that match (or <t:${Math.floor((mine.since + DUO_HOURS * 3_600_000) / 1000)}:R> if you don't play).`)],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ih:duoleave:${game}`).setLabel('Leave duo').setEmoji('👋').setStyle(ButtonStyle.Danger))],
      flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    };
  }
  return {
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`👯 Duo queue — ${def.name}`)
      .setDescription(`Pick your friend — they get an invite to accept, and you'll always be put on the **same team**.\n\n-# ${duoRuleText(game)[0].toUpperCase() + duoRuleText(game).slice(1)} · one duo per team · lasts one match`)],
    components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`ih:duopick:${game}`).setPlaceholder('🤝 Who do you want on your team?'))],
    flags: MessageFlags.Ephemeral,
  };
}

Object.assign(module.exports, {
  DUO_HOURS, DUO_TIERS, duoRuleText, duoLevel, tooHighForDuo, tierWord, staffThread, duosOf, duoOfUser, duoRules, runbackRow, startRunback, sendDuoInvite, duoPicker,
});
