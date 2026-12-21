// All inhouse button and select-menu clicks (ih:* custom IDs), routed to the feature files.

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, OverwriteType, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('../../store');
const MAPS = require('./maps');
const { colors, inhouse: settings } = require('../../config');
const { ok, fail } = require('../../util/embeds');
const { GAMES, rankText, accountName, cap } = require('./games');
const Core = require('./core');
const Duo = require('./duo');
const Economy = require('./economy');
const Live = require('./live');
const Lobby = require('./lobby');
const Matches = require('./matches');
const Panel = require('./panel');
const Profile = require('./profile');
const Queue = require('./queue');
const Registration = require('./registration');
const Results = require('./results');

// ── Buttons ─────────────────────────────────────────────────
async function onButton(i) {
  const [, action, a, b] = i.customId.split(':');
  // 🏅 MVP vote from a DM (no server attached to the click → the server ID is in the button)
  if (action === 'dmmvp') return Results.castMvpVote(i, a, Core.ih(a).matches[b], i.values?.[0], true);
  const gid = i.guildId;
  const data = Core.ih(gid);

  if (action === 'join') {
    const game = a;
    const role = b === 'any' ? null : b;
    const def = GAMES[game];
    const cfg = Core.gameCfg(gid, game);
    const player = data.players[i.user.id] ?? {};
    const prof = player[game];
    if (prof && !prof.link) return fail(i, `Your registration is missing your profile link. Register again${Core.ih(gid).registrationChannelId ? ` in <#${Core.ih(gid).registrationChannelId}>` : ''} and add your ${game === 'lol' ? '**EUW op.gg**' : game === 'val' ? '**tracker.gg**' : '**tracker.gg**'} link.`, '🔗 Profile link needed');
    if (player.banned) return fail(i, `You're banned from inhouses.${player.banReason ? `\n**Reason:** ${player.banReason}` : ''}`);
    if (!prof) return fail(i, `You need to register first${Core.ih(gid).registrationChannelId ? ` in <#${Core.ih(gid).registrationChannelId}>` : ' — ask inhouse staff where the registration panel is'}.\n\nThis lets the bot balance teams fairly and show your profile link.`, '📝 Not registered');
    if (!cfg.open) return fail(i, 'The queue is closed right now.');
    if (player.cooldownUntil > Date.now()) return fail(i, `You missed several ready checks, so you can queue again <t:${Math.floor(player.cooldownUntil / 1000)}:R>.`, '⏳ Queue cooldown');
    if (Core.pendingOf(gid, i.user.id)) return fail(i, 'You\'re in a ready check right now — press **Ready** on it!');
    if (Core.liveMatchOf(gid, i.user.id)) return fail(i, 'You\'re already in a live match.');
    const other = Core.queuedGameOf(gid, i.user.id);
    if (other && other !== game) return fail(i, `You're already in the ${GAMES[other].name} queue. Leave it first.`);

    const q = Core.queueOf(gid, game).filter((e) => e.userId !== i.user.id); // switching roles is allowed
    if (role === 'fill' && def.fillMinTier) {
      const tiers = def.tiers;
      if (tiers.indexOf(prof.tier) < tiers.indexOf(def.fillMinTier)) return fail(i, `${def.fill.label} is only for ${cap(def.fillMinTier)}+ players. Please pick a specific role.`);
    }
    if (role && role !== 'fill') {
      const r = Core.roleDef(game, role);
      if (q.filter((e) => e.role === role).length >= r.perTeam * 2) return fail(i, `${r.label} is full — pick another role${def.fill ? ` or ${def.fill.label}` : ''}.`);
    }
    if (q.length >= Core.QUEUE_SIZE) return fail(i, 'The queue is full.');
    const full = Core.queueOf(gid, game);
    const at = full.findIndex((e) => e.userId === i.user.id);
    const switched = at >= 0;
    // 2.1: switching role keeps your place in the queue (and when you joined); only a new join goes to the back
    if (switched) q.splice(at, 0, { ...full[at], role, switchedAt: Date.now() });
    else q.push({ userId: i.user.id, role, joinedAt: Date.now() });
    Core.log(i.client, gid, `${switched ? '🔁' : '➕'} <@${i.user.id}> ${switched ? 'switched role in' : 'joined'} the ${Core.gTag(game)} queue${Core.roleTxt(game, role)} — **${q.length}/${Core.QUEUE_SIZE}**`);
    data.queues[game] = q;
    // 📣 Hype horn (bought in the Studiepoeng market): one loud entrance, gone after a minute
    const me = data.players[i.user.id];
    if (!switched && me?.shop?.hype) {
      me.shop.hype = false;
      const hype = await i.channel?.send({ embeds: [new EmbedBuilder().setColor(0xf5c542)
        .setDescription(`## 📣 ${['MAKE SOME NOISE', 'HERE COMES TROUBLE', 'THE MAIN CHARACTER HAS ARRIVED', 'EVERYBODY CALM DOWN'][Math.floor(Math.random() * 4)]}\n<@${i.user.id}> just joined the ${GAMES[game].logo} queue!`)], allowedMentions: { parse: [] } }).catch(() => null);
      if (hype) Core.deleteLater(gid, hype.channelId, hype.id, 60_000);
    }
    store.save();
    if (q.length >= Core.QUEUE_SIZE) { // queue full → the ready check goes out first, the panel catches up in the background
      await i.deferUpdate().catch(() => {});
      return Queue.popQueue(i.client, gid, game);
    }
    await Panel.updatePanel(i, gid, game);
    return;
  }

  if (action === 'leave') {
    const game = a;
    const q = Core.queueOf(gid, game);
    if (Core.pendingOf(gid, i.user.id)) return fail(i, 'You\'re in a ready check — press **Decline** on it instead.');
    if (!q.some((e) => e.userId === i.user.id)) return fail(i, 'You\'re not in this queue.');
    data.queues[game] = q.filter((e) => e.userId !== i.user.id);
    store.save();
    Core.log(i.client, gid, `➖ <@${i.user.id}> left the ${Core.gTag(game)} queue — **${data.queues[game].length}/${Core.QUEUE_SIZE}**`);
    return Panel.updatePanel(i, gid, game);
  }

  if (action === 'help' || action === 'regbtn') {
    const game = a;
    if (Core.queueOf(gid, game).some((e) => e.userId === i.user.id) || Core.liveMatchOf(gid, i.user.id) || Core.pendingOf(gid, i.user.id)) {
      return fail(i, 'You can\'t change your registration while you\'re in a queue, ready check or match.');
    }
    return i.showModal(Registration.registrationModal(game, Core.profileOf(gid, i.user.id, game)));
  }

  if (action === 'report') {
    const m = data.matches[a];
    if (!m) return fail(i, 'That match is too old to report from here — please open a ticket in the support channel instead.');
    return i.showModal(Results.reportModal(m));
  }

  if (action === 'hub') { // 🏠 My Inhouse (2.0)
    const payload = require('./hub').hubMessage(gid, i.user);
    if (i.message?.flags?.has?.(MessageFlags.Ephemeral)) { const { flags, ...rest } = payload; return i.update(rest); }
    return i.reply(payload);
  }
  if (action === 'mystats') {
    const first = Profile.statsGames(gid, i.user.id)[0];
    return i.reply({ ...Profile.statsMessage(gid, i.user, first), flags: MessageFlags.Ephemeral });
  }

  if (action === 'stats') {
    const user = await i.client.users.fetch(a).catch(() => null);
    if (!user) return fail(i, 'Couldn\'t find that user.');
    return i.update(Profile.statsMessage(gid, user, b));
  }

  if (['manage', 'mtoggle', 'mopenping', 'mclear', 'mrefresh', 'mkick', 'mtest', 'mdraft', 'mtestclean', 'msplit', 'msplitdo', 'mduos'].includes(action)) {
    const game = a;
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Only **inhouse staff** can manage the queue.', '🔒 Staff only');
    if (action === 'manage') return i.reply({ ...(await Panel.managePanel(i, gid, game)), flags: MessageFlags.Ephemeral });
    // 👯 Duo requests waiting for staff (Master/Immortal players): approve or deny right here
    if (action === 'mduos') {
      const list = Object.entries(data.duoPending ?? {}).filter(([, x]) => x.game === game).sort((x, y) => (x[1].at ?? 0) - (y[1].at ?? 0));
      const thId = data.staffThreads?.[game];
      const link = thId ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${gid}/${thId}`).setLabel('Open the staff duo thread').setEmoji('🔒'))] : [];
      if (!list.length) return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.muted).setTitle(`👯 ${GAMES[game].name} Duo Requests`).setDescription('No duo requests are waiting right now. 🎉\n-# Requests only need staff when a Master/Immortal player wants to duo.')], components: link });
      const name = async (u) => (await i.guild.members.fetch(u).catch(() => null))?.displayName ?? 'Unknown';
      const shown = list.slice(0, link.length ? 4 : 5);
      const rows = await Promise.all(shown.map(async ([token, x]) => {
        const label = `${await name(x.a)} + ${await name(x.b)}`.slice(0, 60);
        return new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`ih:duook:${token}`).setLabel(`Approve ${label}`.slice(0, 80)).setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`ih:duodeny:${token}`).setLabel('Deny').setEmoji('✖️').setStyle(ButtonStyle.Danger));
      }));
      const lines = shown.map(([, x]) => `• <@${x.a}> · ${rankText(game, Core.profileOf(gid, x.a, game))}\n  <@${x.b}> · ${rankText(game, Core.profileOf(gid, x.b, game))} · <t:${Math.floor((x.at ?? Date.now()) / 1000)}:R>`);
      return i.reply({ flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
        embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`👯 ${GAMES[game].name} Duo Requests · ${list.length}`)
          .setDescription(`${lines.join('\n')}${list.length > shown.length ? `\n\n-# +${list.length - shown.length} more — handle these first, then open this again.` : ''}`)],
        components: [...rows, ...link] });
    }
    // ✂️ Staff split a duo
    if (action === 'msplit') {
      const list = Duo.duosOf(gid, game);
      if (!list.length) return fail(i, `There are no ${GAMES[game].name} duos right now.`);
      const names = async (u) => (await i.guild.members.fetch(u).catch(() => null))?.displayName ?? (Core.isDummy(u) ? `Dummy ${Number(String(u).slice(-2))}` : 'Unknown');
      const options = await Promise.all(list.slice(0, 25).map(async (d) => ({ label: `${await names(d.a)} + ${await names(d.b)}`.slice(0, 100), value: `${d.a}|${d.b}`, emoji: '👯' })));
      return i.reply({ flags: MessageFlags.Ephemeral,
        embeds: [new EmbedBuilder().setColor(GAMES[game].color).setTitle(`✂️ Split a ${GAMES[game].name} Duo`).setDescription('Pick the duo to split. Both players are told, and they can still queue normally.')],
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:msplitdo:${game}`).setPlaceholder('Choose a duo').addOptions(options))] });
    }
    if (action === 'msplitdo') {
      const [ua, ub] = String(i.values?.[0] ?? '').split('|');
      const d = Duo.duosOf(gid, game).find((x) => x.a === ua && x.b === ub);
      if (!d) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('That duo already ended.')], components: [] });
      data.duos[game] = Duo.duosOf(gid, game).filter((x) => x !== d);
      store.save();
      Core.log(i.client, gid, `✂️ <@${i.user.id}> split the duo <@${d.a}> + <@${d.b}> (${Core.gTag(game)})`);
      Panel.refreshPanel(i.client, gid, game).catch(() => {});
      for (const u of [d.a, d.b]) {
        if (Core.isDummy(u)) continue;
        const user = await i.client.users.fetch(u).catch(() => null);
        await user?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`✂️ Staff ended your ${GAMES[game].name} duo with <@${u === d.a ? d.b : d.a}>. You can still queue normally.`)] }).catch(() => {});
      }
      return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`✂️ Split <@${d.a}> + <@${d.b}>. They've been told.`)], components: [], allowedMentions: { parse: [] } });
    }
    if (action === 'mtest') return Panel.quickTest(i, gid, game);
    if (action === 'mdraft') { // 🎯 Practice the draft website: no match, no channels, nothing recorded
      await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const m = await require('./draft').sandbox(gid, i.user.id).catch((err) => { console.error('[inhouse] test draft', err); return null; });
      const url = m && require('./draftweb').urlFor(m.draft.key);
      if (!url) return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('The draft website isn\'t running right now, so there\'s nothing to open. Check the console, or switch the draft to the website in the Board Panel.')] }).catch(() => {});
      return i.editReply({
        embeds: [new EmbedBuilder().setColor(GAMES.lol.color).setTitle('🎯 Test Draft')
          .setDescription('A practice draft on the website, just for trying it out.\n\n• **Solo:** join one side and tap **Let a bot play** for the other.\n• **With someone:** send them the link — one of you takes Blue, the other Red.\n• **Both sides yourself:** open the link in two tabs.\n\n-# Nothing is recorded and no channels are made. The link works for 3 hours, and 🔄 Restart draft on the page starts over.')],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open Test Draft').setURL(url))],
      }).catch(() => {});
    }
    if (action === 'mtestclean') {
      await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const n = await Panel.cleanTests(i.client, gid, i.user.id);
      return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`🧹 Test bots removed${n ? ` and **${n}** test match${n > 1 ? 'es' : ''} cancelled` : ''}. Real players weren't touched.`)] }).catch(() => {});
    }
    await i.deferUpdate().catch(() => {}); // kicking from a ready check etc. can take a moment
    const cfg = Core.gameCfg(gid, game);
    if (action === 'mtoggle') {
      cfg.open = !cfg.open;
      if (!cfg.open) { data.queues[game] = []; await Queue.clearOpenPing(i.client, gid, game); } // closing locks + empties the queue
    }
    if (action === 'mopenping') { cfg.open = true; await Queue.announceOpen(i.client, gid, game); }
    if (action === 'mclear') data.queues[game] = [];
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> ${{ mtoggle: cfg.open ? 'opened 🟢' : 'closed 🔒', mopenping: 'opened 🟢 (with ping)', mclear: 'cleared', mkick: `removed <@${i.values?.[0]}> from`, mrefresh: 'refreshed' }[action]} the ${Core.gTag(game)} queue`);
    if (action === 'mkick') {
      const userId = i.values?.[0];
      const pend = Core.pendingOf(gid, userId);
      if (pend) await Queue.failReadyCheck(i.client, gid, pend[0], [userId], 'was removed by staff');
      data.queues[game] = Core.queueOf(gid, game).filter((e) => e.userId !== userId);
    }
    store.save();
    await i.editReply(await Panel.managePanel(i, gid, game)).catch(() => {});
    return Panel.refreshPanel(i.client, gid, game);
  }

  if (action === 'toggle' || action === 'clear') {
    const game = a;
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can do that.');
    if (action === 'toggle') {
      const cfg = Core.gameCfg(gid, game);
      cfg.open = !cfg.open;
      if (!cfg.open) { data.queues[game] = []; await Queue.clearOpenPing(i.client, gid, game); }
    } else data.queues[game] = [];
    store.save();
    return Panel.updatePanel(i, gid, game);
  }

  if (action === 'forcestart') {
    const pid = a;
    const rc = data.ready[pid];
    if (!rc || rc.messageId !== i.message.id) return fail(i, 'This ready check is over.');
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can force-start. Everyone else: press **Ready**! 😄');
    const slow = rc.entries.map((e) => e.userId).filter((u) => !rc.ready.includes(u));
    rc.ready = rc.entries.map((e) => e.userId);
    Queue.clearPending(gid, pid); // before any waiting: a double click can never start two matches
    store.save();
    await i.update({ ...Queue.readyMessage(rc, pid), components: [] }).catch(() => {});
    Core.log(i.client, gid, `⚡ <@${i.user.id}> force-started a ${Core.gTag(rc.game)} match${slow.length ? ` (not ready yet: ${slow.map((u) => `<@${u}>`).join(', ')})` : ''}`);
    return Matches.createMatch(i.client, gid, rc.game, rc.entries, rc.messageId);
  }

  if (action === 'ready' || action === 'decline') {
    const pid = a;
    const rc = data.ready[pid];
    if (!rc || rc.messageId !== i.message.id) return fail(i, 'This ready check is over.');
    if (!rc.entries.some((e) => e.userId === i.user.id)) return fail(i, 'This ready check isn\'t for you.');
    if (action === 'decline') {
      await i.deferUpdate();
      return Queue.failReadyCheck(i.client, gid, pid, [i.user.id], 'declined');
    }
    if (!rc.ready.includes(i.user.id)) rc.ready.push(i.user.id);
    store.save();
    if (rc.ready.length < rc.entries.length) return i.update(Queue.readyMessage(rc, pid));
    Queue.clearPending(gid, pid); // before any waiting: the last two players clicking at once (or a double click) can never start two matches
    store.save();
    await i.update({ ...Queue.readyMessage(rc, pid), components: [] }).catch(() => {});
    return Matches.createMatch(i.client, gid, rc.game, rc.entries, rc.messageId);
  }

  if (action === 'confirm' || action === 'confirmno') {
    const c = Core.confirmations.get(a);
    if (!c) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('⌛ This confirmation expired. Run the command again.')], components: [] });
    if (c.userId !== i.user.id) return fail(i, 'Only the person who ran the command can confirm it.');
    Core.confirmations.delete(a);
    if (action === 'confirmno') return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('Cancelled — nothing was changed.')], components: [] });
    await i.deferUpdate();
    return c.run(i);
  }

  if (action === 'predict') {
    const m = data.matches[a];
    const team = Number(b);
    if (!m || m.status !== 'live') return fail(i, 'This match is over.');
    if (Results.inMatch(m, i.user.id)) return fail(i, 'You\'re playing in this match — no betting on yourself! 😄');
    if (!Economy.predictionOpen(m)) return fail(i, `Betting closes ${settings.predictionMinutes ?? 8} minutes after a match starts. Catch the next one! 🔮`);
    const bal = Economy.balanceOf(gid, i.user.id);
    if (bal === null) return fail(i, `Register for any inhouse first — you get ${Economy.sp(Economy.START_SP())} Studiepoeng to bet with!`);
    store.save();
    if (bal + (m.bets?.[i.user.id]?.amount ?? 0) < Economy.MIN_BET()) return fail(i, `You're out of Studiepoeng (you have ${Economy.sp(bal)}). Win some back by claiming a 💰 bounty!`);
    return i.showModal(Economy.betModal(gid, m, team, i.user.id));
  }

  if (action === 'runback') {
    const m = data.matches[a];
    if (!m || m.status !== 'done' || m.runbackDone || !m.channels?.lobby) return fail(i, 'Runback isn\'t possible anymore for this match.');
    if (!Results.inMatch(m, i.user.id)) return fail(i, 'Only the players from this match can vote for a runback.');
    m.runback ??= { votes: [] };
    if (!m.runback.votes.includes(i.user.id)) m.runback.votes.push(i.user.id);
    if (m.test) for (const p of m.teams.flat()) if (Core.isDummy(p.userId) && !m.runback.votes.includes(p.userId)) m.runback.votes.push(p.userId);
    // Keep the channels around while people vote (2 minutes from the first vote)
    let embeds;
    if (!m.runback.extended) {
      m.runback.extended = true; m.deleteAt = Math.max(m.deleteAt ?? 0, Date.now() + 120_000); Matches.scheduleCleanup(i.client, gid, m);
      // Show the new closing time, so the old "closes X ago" doesn't confuse anyone
      const old = i.message?.embeds?.[0];
      if (old?.description) {
        const ts = `<t:${Math.floor(m.deleteAt / 1000)}:R>`;
        const desc = /<t:\d+:R>/.test(old.description) ? old.description.replace(/These channels close <t:\d+:R>\./, `⏳ Runback vote open — these channels close ${ts} unless all ${m.teams.flat().length} players agree.`) : old.description;
        embeds = [EmbedBuilder.from(old).setDescription(desc)];
      }
    }
    store.save();
    const everyone = m.teams.flat().map((p) => p.userId).every((u) => m.runback.votes.includes(u));
    if (!everyone) return i.update({ ...(embeds ? { embeds } : {}), components: [Duo.runbackRow(m)], keepEmbeds: true });
    m.runbackDone = true;
    await i.update({ components: [Duo.runbackRow(m)], keepEmbeds: true });
    return Duo.startRunback(i.client, gid, m);
  }

  if (action === 'duobtn') return i.reply(Duo.duoPicker(gid, i.user.id, a));
  if (action === 'duopick') {
    const partner = i.users?.first?.() ?? (i.values?.[0] ? await i.client.users.fetch(i.values[0]).catch(() => null) : null);
    return Duo.sendDuoInvite(i, a, partner);
  }
  if (action === 'duoleave') {
    const d = Duo.duoOfUser(gid, a, i.user.id);
    if (!d) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('You\'re not in a duo anymore.')], components: [] });
    data.duos[a] = Duo.duosOf(gid, a).filter((x) => x !== d);
    store.save();
    Core.log(i.client, gid, `👯 <@${d.a}> + <@${d.b}> split up (${Core.gTag(a)})`);
    for (const g of Object.keys(GAMES)) Panel.refreshPanel(i.client, gid, g).catch(() => {});
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`👋 Duo with <@${d.a === i.user.id ? d.b : d.a}> ended.`)], components: [], allowedMentions: { parse: [] } });
  }

  if (action === 'duook' || action === 'duodeny') {
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can approve duos.');
    const pend = data.duoPending?.[a];
    if (!pend) return i.update({ components: [] }).catch(() => fail(i, 'This request was already handled.'));
    delete data.duoPending[a];
    const def = GAMES[pend.game];
    const yes = action === 'duook' && !Duo.duoOfUser(gid, pend.game, pend.a) && !Duo.duoOfUser(gid, pend.game, pend.b);
    if (yes) {
      data.duos[pend.game] = Duo.duosOf(gid, pend.game);
      data.duos[pend.game].push({ a: pend.a, b: pend.b, mode: pend.mode, since: Date.now(), approvedBy: i.user.id });
    }
    store.save();
    await i.update({ embeds: [new EmbedBuilder().setColor(yes ? colors.success : colors.muted).setTitle(`👯 Duo ${yes ? 'Approved' : 'Denied'} — ${def.name}`)
      .setDescription(`<@${pend.a}> & <@${pend.b}> · ${yes ? '✅ approved' : '✖️ denied'} by <@${i.user.id}>`)], components: [], allowedMentions: { parse: [] } }).catch(() => {});
    Core.log(i.client, gid, `👯 <@${i.user.id}> ${yes ? 'approved' : 'denied'} the ${Core.gTag(pend.game)} duo <@${pend.a}> + <@${pend.b}>`);
    if (pend.inviteMessageId) {
      const ch = await i.client.channels.fetch(pend.inviteChannelId).catch(() => null);
      await ch?.messages.edit(pend.inviteMessageId, { embeds: [new EmbedBuilder().setColor(yes ? colors.success : colors.muted)
        .setTitle(yes ? `👯 Duo approved — ${def.name}` : `👯 Duo not approved — ${def.name}`)
        .setDescription(yes ? `<@${pend.a}> & <@${pend.b}> will be put on **the same team** in your next match together.` : `Staff didn't approve the duo for <@${pend.a}> & <@${pend.b}>. You can still queue normally.`)], components: [] }).catch(() => {});
      Core.deleteLater(gid, pend.inviteChannelId, pend.inviteMessageId, 60_000);
    }
    for (const u of [pend.a, pend.b]) if (Core.wantsDm(gid, u)) i.client.users.fetch(u).then((usr) => usr.send({ embeds: [new EmbedBuilder().setColor(yes ? colors.success : colors.muted).setDescription(yes ? `👯 Your ${def.name} duo with <@${u === pend.a ? pend.b : pend.a}> was **approved** by staff.` : `👯 Your ${def.name} duo request wasn't approved by staff. You can still queue normally.`)] })).catch(() => {});
    if (yes) for (const g of Object.keys(GAMES)) Panel.refreshPanel(i.client, gid, g).catch(() => {});
    return;
  }

  if (action === 'duoyes' || action === 'duono') {
    const inv = data.duoInvites?.[a];
    if (!inv) return fail(i, 'This duo invite expired.');
    if (i.user.id !== inv.b) return fail(i, `Only <@${inv.b}> can answer this invite.`);
    delete data.duoInvites[a];
    if (action === 'duono') {
      store.save();
      await i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`<@${inv.b}> declined the duo invite.`)], components: [] });
      if (i.message) Core.deleteLater(gid, i.channelId, i.message.id, 30_000);
      return;
    }
    const def = GAMES[inv.game];
    for (const u of [inv.a, inv.b]) {
      if (!Core.profileOf(gid, u, inv.game)) return fail(i, `<@${u}> isn't registered for ${def.name}.`);
      if (Duo.tooHighForDuo(gid, u, inv.game)) return fail(i, `<@${u}> is ${Duo.tierWord(inv.game, 'blocked')} — they can't duo.`);
      if (Duo.duoOfUser(gid, inv.game, u)) return fail(i, `<@${u}> is already in a ${def.name} duo.`);
    }
    // Master (Immortal) players: staff approve first
    if ([inv.a, inv.b].some((u) => Duo.duoLevel(gid, u, inv.game) === 'approve')) {
      const token = a;
      (data.duoPending ??= {})[token] = { ...inv, inviteChannelId: i.channelId, inviteMessageId: i.message?.id ?? null, at: Date.now() };
      store.save();
      const th = await Duo.staffThread(i.client, gid, inv.game);
      const rk = (u) => rankText(inv.game, Core.profileOf(gid, u, inv.game));
      const req = { embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`👯 Duo Request — ${def.name}`)
        .setDescription(`<@${inv.a}> · ${rk(inv.a)}\n<@${inv.b}> · ${rk(inv.b)}\n\nOne of them is **${Duo.tierWord(inv.game, 'approve')}**, so this duo needs staff approval.`)],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`ih:duook:${token}`).setLabel('Approve').setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`ih:duodeny:${token}`).setLabel('Deny').setEmoji('✖️').setStyle(ButtonStyle.Danger))],
        ...(data.staffRoleId ? { content: `<@&${data.staffRoleId}> new duo request` } : {}),
        allowedMentions: { parse: [], roles: data.staffRoleId ? [data.staffRoleId] : [] } };
      const sent = th ? await th.send(req).catch(() => null) : null;
      if (!sent) Core.log(i.client, gid, req.embeds[0].data.description ? `👯 Duo request needs approval (couldn't open the staff thread): <@${inv.a}> + <@${inv.b}> — use /duo or ask them to try again later` : '');
      return i.update({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`⏳ Duo waiting for staff — ${def.name}`)
        .setDescription(`<@${inv.a}> & <@${inv.b}> want to duo. Because one of you is **${Duo.tierWord(inv.game, 'approve')}**, inhouse staff need to approve it — you'll see the answer here.`)], components: [] });
    }
    data.duos[inv.game] = Duo.duosOf(gid, inv.game);
    data.duos[inv.game].push({ a: inv.a, b: inv.b, mode: inv.mode, since: Date.now() });
    store.save();
    Core.log(i.client, gid, `👯 <@${inv.a}> + <@${inv.b}> are a ${Core.gTag(inv.game)} duo`);
    for (const g of Object.keys(GAMES)) Panel.refreshPanel(i.client, gid, g).catch(() => {});
    await i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`👯 Duo locked in — ${def.name}`)
      .setDescription(`<@${inv.a}> & <@${inv.b}> will be put on **the same team** in your next match together.\nBoth of you still join the queue as normal. \`/duo leave\` to split up.`)], components: [] });
    if (i.channelId && i.message) Core.deleteLater(gid, i.channelId, i.message.id, 60_000);
    return;
  }

  if (action === 'subreq' || action === 'subcancel') {
    const m = data.matches[a];
    if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
    if (!Results.inMatch(m, i.user.id) && !Core.isStaff(i.member, gid)) return fail(i, 'Only players in this match (or inhouse staff) can do that.');
    if (action === 'subcancel') {
      if (!m.subReq) return fail(i, 'There\'s no open sub request.');
      const who = m.subReq.outId;
      await Live.closeSubRequest(i.client, gid, m);
      const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
      await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
      Core.log(i.client, gid, `🆘 <@${i.user.id}> cancelled the sub request for <@${who}> in match **#${m.id}**`);
      return ok(i, `Sub request for <@${who}> cancelled.`, '🆘 Sub request');
    }
    if (m.subReq) return fail(i, `A sub is already requested for <@${m.subReq.outId}>. Press **Cancel sub request** first if that was a mistake.`);
    const opts = m.teams.flat().filter((p) => p.userId !== i.user.id).map((p) => {
      const prof = Core.profileOf(gid, p.userId, m.game);
      const t = m.teams[0].includes(p) ? 1 : 2;
      return { label: `${prof ? accountName(m.game, prof) : 'Player'}${p.role ? ` · ${Core.roleDef(m.game, p.role)?.label ?? p.role}` : ''}`.slice(0, 100), value: p.userId, emoji: t === 1 ? '🔵' : '🔴' };
    });
    return i.reply({
      embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🆘 Who isn\'t showing up?')
        .setDescription('Pick the missing player. A sub request is posted in the queue channel (pinging the inhouse role), and the first registered volunteer takes their spot.')],
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ih:subpick:${m.id}`).setPlaceholder('Missing player').addOptions(opts.slice(0, 25)))],
      flags: MessageFlags.Ephemeral,
    });
  }

  if (action === 'subpick') {
    const m = data.matches[a];
    const outId = i.values?.[0];
    await i.deferUpdate().catch(() => {});
    i.update = (p) => i.editReply(p); // posting the request takes a moment
    if (!m || m.status !== 'live') return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('This match is already finished.')], components: [] });
    if (m.subReq) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`A sub is already requested for <@${m.subReq.outId}>.`)], components: [] });
    if (!Results.inMatch(m, outId)) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('That player isn\'t in this match anymore.')], components: [] });
    const cfgS = Core.gameCfg(gid, m.game);
    const ch = await i.client.channels.fetch(cfgS.queueChannelId).catch(() => null);
    if (!ch) return i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('I can\'t find the queue channel to post the request in.')], components: [] });
    m.subReq = { outId, by: i.user.id, channelId: ch.id, messageId: null };
    const ping = cfgS.pingRoleId && !m.test ? `<@&${cfgS.pingRoleId}>` : undefined;
    const msg = await ch.send({ content: ping, allowedMentions: { roles: ping ? [cfgS.pingRoleId] : [] }, ...Live.subRequestMessage(gid, m) }).catch(() => null);
    if (!msg) { m.subReq = null; return i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription(`I can't post in ${ch}.`)], components: [] }); }
    m.subReq.messageId = msg.id;
    store.save();
    const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
    await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
    await lobby?.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription(`🆘 <@${i.user.id}> asked for a sub for <@${outId}>. The request is up in ${ch}.\n-# Turned up after all? Press **Cancel sub request**.`)], allowedMentions: { parse: [] } }).catch(() => {});
    if (Core.wantsDm(gid, outId)) {
      i.client.users.fetch(outId).then((u) => u.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`🆘 Your team is looking for you — Match #${m.id}`)
        .setDescription(`A sub was requested because you didn't show up. If you're there, hop into the voice channel and tell your team so they can cancel it in <#${m.channels.lobby}>.`)] })).catch(() => {});
    }
    Core.log(i.client, gid, `🆘 <@${i.user.id}> requested a sub for <@${outId}> in ${Core.gTag(m.game)} match **#${m.id}**`);
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`Sub request posted in ${ch}. You'll see it in the lobby when someone takes the spot.`)], components: [] });
  }

  if (action === 'subvol') {
    const m = data.matches[a];
    if (m?.status === 'live' && Results.inMatch(m, i.user.id)) return ok(i, `You're in this match — head to <#${m.channels.lobby}> and the team voice. 😄`, '🙋 You\'re in');
    if (!m || m.status !== 'live' || !m.subReq) {
      await i.message?.delete?.().catch(() => {});
      return fail(i, 'This sub request is already closed.');
    }
    if (Results.inMatch(m, i.user.id)) return ok(i, `You're already in this match — head to <#${m.channels.lobby}>. 😄`, '🙋 You\'re in');
    if (m.subReq.taking) return fail(i, `<@${m.subReq.taking}> just took this spot. Thanks anyway! 💜`, '🙋 Spot taken');
    m.subReq.taking = i.user.id; // lock straight away so two quick clicks can't both sub in
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const outId = m.subReq.outId;
    const res = await Live.doSub(i.client, gid, m, outId, i.user.id, 'volunteered', { quiet: true });
    if (res.error) { if (m.subReq) m.subReq.taking = null; return fail(i, res.error); }
    await ok(i, `You're in for ${Results.teamLabel(m, res.t + 1)}${res.role}! Head to <#${m.channels.lobby}> and the team voice. Thanks for helping out! 💜`, '🙋 You\'re subbing in').catch(() => {});
    await Live.closeSubRequest(i.client, gid, m).catch(() => {});
    await res.announce();
    const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
    await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
    const mem = await i.guild.members.fetch(i.user.id).catch(() => null);
    if (mem?.voice?.channelId && m.channels.voice?.[res.t]) await mem.voice.setChannel(m.channels.voice[res.t]).catch(() => {});
    Core.log(i.client, gid, `🙋 <@${i.user.id}> subbed in for <@${outId}> in match **#${m.id}** (${Results.sideName(res.t + 1)}${res.role})`);
    return;
  }

  if (action === 'mvp') return Results.castMvpVote(i, gid, data.matches[a], i.values?.[0], false);

  if (action === 'spectate') {
    const m = data.matches[a];
    const t = Number(b);
    if (!m || m.status !== 'live' || !m.channels.voice?.[t]) return fail(i, 'This match is over.');
    if (data.allowSpectators === false) return fail(i, 'Spectating is turned off right now.');
    if (Results.inMatch(m, i.user.id)) return fail(i, 'You\'re playing in this match — join your own team\'s voice. 😄');
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const vc = await i.client.channels.fetch(m.channels.voice[t]).catch(() => null);
    if (!vc) return fail(i, 'Couldn\'t find that voice channel.');
    await vc.permissionOverwrites.edit(i.user.id, { ViewChannel: true, Connect: true, Speak: false, Stream: false, SendMessages: false }, { type: OverwriteType.Member, reason: 'Inhouse spectator' }).catch(() => {});
    // Only one side at a time
    const other = await i.client.channels.fetch(m.channels.voice[1 - t]).catch(() => null);
    if (other?.permissionOverwrites?.cache.get(i.user.id)) {
      const mem0 = await i.guild.members.fetch(i.user.id).catch(() => null);
      if (mem0?.voice?.channelId === other.id) await mem0.voice.setChannel(vc.id).catch(() => {});
      await other.permissionOverwrites.delete(i.user.id).catch(() => {});
    }
    (m.spectators ??= {})[i.user.id] = t;
    store.save();
    // Already in a voice channel? Move them straight in.
    const mem = await i.guild.members.fetch(i.user.id).catch(() => null);
    const moved = mem?.voice?.channelId ? await mem.voice.setChannel(vc.id).then(() => true).catch(() => false) : false;
    Core.log(i.client, gid, `👀 <@${i.user.id}> is spectating ${Results.teamLabel(m, t + 1)} in match **#${m.id}**`);
    return ok(i, moved
      ? `You're now spectating ${Results.teamLabel(m, t + 1)} in ${vc} — you're muted. Enjoy! 🍿`
      : `You can now join ${vc} (click it). You'll be **muted** while spectating. 🍿`, `👀 Spectating Match #${m.id}`);
  }


  if (action === 'veto' || action === 'vetoban') {
    const m = data.matches[a];
    if (!m || m.status !== 'live' || !m.veto || m.map) return fail(i, 'The map is already decided.');
    const captain = m.captains[m.veto.turn % 2];
    if (i.user.id !== captain && !Core.isStaff(i.member, gid)) return fail(i, `It's <@${captain}>'s turn to ban.`);
    const pick = action === 'vetoban' ? m.veto.pool[Number(b)] : i.values?.[0];
    if (!m.veto.pool.includes(pick) || m.veto.banned.includes(pick)) return fail(i, 'That map is already banned.');
    m.veto.banned.push(pick);
    m.veto.turn++;
    const left = m.veto.pool.filter((x) => !m.veto.banned.includes(x));
    if (left.length === 1) {
      m.map = left[0];
      const cfgV = Core.gameCfg(gid, m.game);
      cfgV.recentMaps = [...(cfgV.recentMaps ?? []), m.map].slice(-(settings.avoidRecentMaps ?? 3));
      Core.log(i.client, gid, `🗺️ ${Core.gTag(m.game)} match **#${m.id}**: veto done — **${MAPS.mapLabel(m.map)}**`);
    }
    store.save();
    await i.update(Lobby.vetoMessage(m));
    if (!m.map) Results.autoVeto(i.client, gid, m);
    if (m.map) {
      const lobby = await i.client.channels.fetch(m.channels.lobby).catch(() => null);
      await lobby?.messages.edit(m.lobbyMessageId, Lobby.lobbyPayload(gid, m)).catch(() => {});
      Lobby.refreshOngoing(i.client, gid).catch(() => {});
    }
    return;
  }

  if (action === 'cancel') {
    const m = data.matches[a];
    if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can cancel a match.');
    await i.deferUpdate();
    return Results.cancelMatch(i.client, gid, m, i.user.id);
  }
  // 'win' = buttons on lobbies made before the vote system
  if (action === 'startvote' || action === 'win') return Results.startVote(i, data.matches[a]);
  if (action === 'staffset' || action === 'votenow') {
    const m = data.matches[a];
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Staff Settings are for inhouse staff. Need a sub? Press 🆘 **Request a sub**.');
    if (!m || m.status !== 'live') return fail(i, 'This match is already finished.');
    if (action === 'staffset') return i.reply(Lobby.staffSettings(m));
    if (m.vote?.messageId) return fail(i, 'The winner vote is already open.');
    await i.deferUpdate().catch(() => {});
    const msg = await Lobby.postVotePanel(i.client, gid, m, i.user.id);
    if (msg) Core.log(i.client, gid, `🗳️ <@${i.user.id}> opened the winner vote early for ${Core.gTag(m.game)} match **#${m.id}**`);
    return i.editReply(Lobby.staffSettings(m)).catch(() => {});
  }
  if (action === 'vote') return Results.castVote(i, data.matches[a], Number(b));
  if (action === 'ids') {
    const m = data.matches[a];
    if (!m) return fail(i, 'That match no longer exists.');
    return i.reply(Lobby.idsMessage(gid, m));
  }
}

Object.assign(module.exports, {
  onButton,
});
