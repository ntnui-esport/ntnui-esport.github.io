// The /inhouse staff command (used by the board panel): queues, matches, players, maps, backups, resets.

const { SlashCommandBuilder, ChannelType, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const store = require('../../store');
const MAPS = require('./maps');
const { colors, inhouse: settings } = require('../../config');
const { ok, fail, respond } = require('../../util/embeds');
const { GAMES, rankText, profileUrl, accountName } = require('./games');
const { balance } = require('./balance');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');
const Core = require('./core');
const Leaderboard = require('./leaderboard');
const Legacy = require('./legacy');
const Live = require('./live');
const Lobby = require('./lobby');
const Options = require('./options');
const Panel = require('./panel');
const Profile = require('./profile');
const Queue = require('./queue');
const Registration = require('./registration');
const Results = require('./results');

// ── Staff command ───────────────────────────────────────────
const matchOpt = (o) => o.setName('match').setDescription('Match number').setRequired(true).setMinValue(1);
const staffCommand = new SlashCommandBuilder()
  .setName('inhouse').setDescription('Inhouse staff tools')
  .addSubcommand((s) => s.setName('staffrole').setDescription('(Admin) Set which role is inhouse staff')
    .addRoleOption((o) => o.setName('role').setDescription('Inhouse staff role').setRequired(true)))
  .addSubcommand((s) => s.setName('setup').setDescription('Set the channels for a game and post its queue + leaderboard')
    .addStringOption(Options.gameChoice)
    .addChannelOption((o) => o.setName('queue_channel').setDescription('Where the queue panel goes').setRequired(true).addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('leaderboard_channel').setDescription('Where the leaderboard goes').setRequired(true).addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('ongoing_category').setDescription('Category for live match channels, e.g. "LoL - Ongoing"').setRequired(true).addChannelTypes(ChannelType.GuildCategory))
    .addChannelOption((o) => o.setName('history_channel').setDescription('Where match results are posted').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('waiting_voice').setDescription('Waiting room — players here get moved into their team voice').addChannelTypes(ChannelType.GuildVoice))
    .addRoleOption((o) => o.setName('ping_role').setDescription('Inhouse role: given on registration + pinged when the queue opens'))
    .addChannelOption((o) => o.setName('announce_channel').setDescription('Where the "queue is open" ping goes, e.g. #general (default: the queue channel)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('registerpanel').setDescription('Post the registration panel (buttons + forms)')
    .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (default: here)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('open').setDescription('Open a queue').addStringOption(Options.gameChoice)
    .addBooleanOption((o) => o.setName('ping').setDescription('Ping the inhouse role? (default yes)')))
  .addSubcommand((s) => s.setName('close').setDescription('Close (lock) a queue — it starts empty next time').addStringOption(Options.gameChoice))
  .addSubcommand((s) => s.setName('schedule').setDescription('Open & close a queue automatically every week')
    .addStringOption(Options.gameChoice)
    .addIntegerOption((o) => o.setName('day').setDescription('Day of the session')
      .addChoices(...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d, n) => ({ name: d, value: n + 1 }))))
    .addStringOption((o) => o.setName('time').setDescription('Session start, e.g. 19:00'))
    .addIntegerOption((o) => o.setName('every_weeks').setDescription('1 = every week, 2 = every other week').setMinValue(1).setMaxValue(4))
    .addStringOption((o) => o.setName('first_date').setDescription('For every-other-week: date of a session, e.g. 14.11.2026'))
    .addIntegerOption((o) => o.setName('open_minutes_before').setDescription('Open the queue this many minutes early (default 5)').setMinValue(0).setMaxValue(180))
    .addIntegerOption((o) => o.setName('close_after_hours').setDescription('Close the queue this many hours after start (default 4)').setMinValue(1).setMaxValue(12))
    .addBooleanOption((o) => o.setName('off').setDescription('Turn the schedule off')))
  .addSubcommand((s) => s.setName('clear').setDescription('Remove everyone from a queue').addStringOption(Options.gameChoice))
  .addSubcommand((s) => s.setName('dequeue').setDescription('Remove a player from a queue or ready check')
    .addStringOption(Options.gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('matches').setDescription('List live matches'))
  .addSubcommand((s) => s.setName('sub').setDescription('Replace a player in a live match (e.g. they readied up but can\'t play)')
    .addIntegerOption(matchOpt)
    .addUserOption((o) => o.setName('out').setDescription('Player to take out').setRequired(true))
    .addUserOption((o) => o.setName('in').setDescription('Registered player to bring in').setRequired(true)))
  .addSubcommand((s) => s.setName('swap').setDescription('Swap two players between the teams (same role)')
    .addIntegerOption(matchOpt)
    .addUserOption((o) => o.setName('player1').setDescription('A player on one team').setRequired(true))
    .addUserOption((o) => o.setName('player2').setDescription('A player on the other team').setRequired(true)))
  .addSubcommand((s) => s.setName('rebalance').setDescription('Re-make the teams of a live match from the same 10 players')
    .addIntegerOption(matchOpt))
  .addSubcommand((s) => s.setName('result').setDescription('Set the winner of a match')
    .addIntegerOption(matchOpt)
    .addIntegerOption((o) => o.setName('winner').setDescription('Winning team').setRequired(true).addChoices({ name: '🔵 Blue', value: 1 }, { name: '🔴 Red', value: 2 })))
  .addSubcommand((s) => s.setName('cancel').setDescription('Cancel a match (no stats are recorded)').addIntegerOption(matchOpt))
  .addSubcommand((s) => s.setName('adjust').setDescription('Fine-tune a player\'s balance rating (e.g. smurfs or outdated peaks)')
    .addStringOption(Options.gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addIntegerOption((o) => o.setName('points').setDescription('+/- points. 100 ≈ one division. 0 = reset').setRequired(true).setMinValue(-3000).setMaxValue(3000)))
  .addSubcommand((s) => s.setName('unregister').setDescription('Delete someone\'s registration for a game')
    .addStringOption(Options.gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('ban').setDescription('Ban someone from all inhouse queues')
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Why').setMaxLength(300)))
  .addSubcommand((s) => s.setName('unban').setDescription('Unban someone from inhouses')
    .addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('maps').setDescription('View or edit the map pool (Overwatch / Valorant)')
    .addStringOption((o) => o.setName('game').setDescription('Which game').setRequired(true).addChoices({ name: 'Overwatch', value: 'ow' }, { name: 'Valorant', value: 'val' }))
    .addStringOption((o) => o.setName('action').setDescription('What to do').setRequired(true)
      .addChoices({ name: 'List', value: 'list' }, { name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }, { name: 'Reset to default', value: 'reset' },
        { name: 'How maps are chosen: random pick', value: 'mode-random' }, { name: 'How maps are chosen: captain veto', value: 'mode-veto' }))
    .addStringOption((o) => o.setName('map').setDescription('Map name (for Add/Remove). Overwatch: "Mode: Map", e.g. "Control: Busan"').setMaxLength(60)))
  .addSubcommand((s) => s.setName('logchannel').setDescription('Staff log: registrations, queue activity, matches, votes and staff actions')
    .addChannelOption((o) => o.setName('channel').setDescription('Staff-only text channel (leave empty to turn the log off)').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('spectators').setDescription('Let non-players join team voice channels (muted) to spectate')
    .addBooleanOption((o) => o.setName('enabled').setDescription('On = anyone can listen in, Off = team voice is private').setRequired(true)))
  .addSubcommand((s) => s.setName('resetstats').setDescription('Reset a leaderboard (new season)')
    .addStringOption(Options.gameChoice)
    .addBooleanOption((o) => o.setName('confirm').setDescription('Yes, I really want to wipe this leaderboard').setRequired(true))
    .addStringOption((o) => o.setName('season_name').setDescription('Name for the Hall of Fame post, e.g. "Autumn 2026"').setMaxLength(60)))
  .addSubcommand((s) => s.setName('test').setDescription('Test mode: fill the queue with dummy players so you can try a whole match alone')
    .addStringOption(Options.gameChoice)
    .addStringOption((o) => o.setName('action').setDescription('What to do').setRequired(true)
      .addChoices({ name: 'Fill the queue with dummies (leaves 1 spot for you)', value: 'fill' }, { name: 'Remove all dummies + cancel test matches', value: 'clean' }))
    .addStringOption((o) => o.setName('my_role').setDescription('Role you\'ll join as (LoL / OW) — its spot is left open for you').setRequired(false)
      .addChoices({ name: 'Top', value: 'top' }, { name: 'Jungle', value: 'jungle' }, { name: 'Mid', value: 'mid' }, { name: 'ADC', value: 'adc' }, { name: 'Support', value: 'support' }, { name: 'Tank', value: 'tank' }, { name: 'DPS', value: 'dps' })))
  .addSubcommand((s) => s.setName('rankcheck').setDescription('Compare a player\'s registered peak with their current rank (LoL / OW)')
    .addStringOption(Options.gameChoice).addUserOption((o) => o.setName('user').setDescription('Who').setRequired(true)))
  .addSubcommand((s) => s.setName('backup').setDescription('Post a backup of all bot data now (and choose where nightly backups go)')
    .addChannelOption((o) => o.setName('channel').setDescription('Staff-only channel for backups (default: the inhouse log channel)').addChannelTypes(ChannelType.GuildText)));

async function onStaff(i) {
  const gid = i.guildId;
  const sub = i.options.getSubcommand();
  const data = Core.ih(gid);

  if (sub === 'staffrole') {
    if (!i.member.permissions.has(P.ManageGuild)) return fail(i, 'Only admins (Manage Server) can set the inhouse staff role.');
    data.staffRoleId = i.options.getRole('role', true).id;
    store.save();
    return ok(i, `<@&${data.staffRoleId}> can now run everything inhouse: queues, matches, results, maps, bans and setup.`, '🛡️ Inhouse staff set');
  }
  if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can use this.');
  // 🔐 Dangerous actions need a second click
  if (!i.confirmed) {
    const g = i.options.getString('game');
    const gname = g ? GAMES[g]?.name : '';
    const who = i.options.getUser?.('user');
    const danger = {
      resetstats: ['Reset the leaderboard?', `This wipes the **${gname}** leaderboard for everyone (a Hall of Fame is posted first).`],
      unregister: ['Delete this registration?', `${who ?? 'This player'}'s **${gname}** registration will be deleted.`],
      clear: ['Clear the queue?', `Everyone in the **${gname}** queue will be removed.`],
      cancel: ['Cancel the match?', `Match **#${i.options.getInteger?.('match') ?? '?'}** will be cancelled — no stats recorded.`],
      ban: ['Ban from inhouses?', `${who ?? 'This player'} will be removed from queues and can't join inhouses until unbanned.`],
    }[sub] ?? (sub === 'test' && i.options.getString('action') === 'clean' ? ['Remove all dummies?', 'All test dummies are removed and test matches cancelled.'] : null);
    if (danger) return Core.askConfirm(i, danger[0], danger[1], rerunStaff(i));
  }
  if (['setup', 'registerpanel', 'open', 'close', 'clear', 'dequeue', 'unregister', 'ban', 'unban', 'maps', 'resetstats', 'schedule', 'sub', 'swap', 'rebalance'].includes(sub) && !i.deferred) {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const game = i.options.getString('game');
  const def = GAMES[game];

  if (sub === 'setup') {
    const cfg = Core.gameCfg(gid, game);
    const queueCh = i.options.getChannel('queue_channel', true);
    const lbCh = i.options.getChannel('leaderboard_channel', true);
    cfg.categoryId = i.options.getChannel('ongoing_category', true).id;
    cfg.pingRoleId = i.options.getRole('ping_role')?.id ?? cfg.pingRoleId ?? null;
    cfg.historyChannelId = i.options.getChannel('history_channel')?.id ?? cfg.historyChannelId ?? null;
    cfg.waitingVoiceId = i.options.getChannel('waiting_voice')?.id ?? cfg.waitingVoiceId ?? null;
    cfg.announceChannelId = i.options.getChannel('announce_channel')?.id ?? cfg.announceChannelId ?? null;
    // Remove the old panel if it moved
    if (cfg.panelMessageId && cfg.queueChannelId) {
      const old = await i.client.channels.fetch(cfg.queueChannelId).catch(() => null);
      await old?.messages.delete(cfg.panelMessageId).catch(() => {});
    }
    cfg.queueChannelId = queueCh.id;
    const pp = await Panel.panelPayload(i.client, gid, game, true);
    const panel = await queueCh.send(Panel.noMeta(pp)).catch(() => null);
    if (panel) Panel.rememberGif(gid, game, pp, panel);
    if (!panel) return fail(i, `I can't post in ${queueCh}.`);
    cfg.panelMessageId = panel.id;
    if (cfg.leaderboardChannelId !== lbCh.id) cfg.leaderboardMessageId = null;
    cfg.leaderboardChannelId = lbCh.id;
    Legacy.importLegacy(gid);
    store.save();
    await Leaderboard.refreshLeaderboard(i.client, gid, game);
    await Lobby.refreshOngoing(i.client, gid).catch(() => {});
    return ok(i,
      `**Queue:** ${queueCh}\n**Leaderboard:** ${lbCh}\n**Live match channels in:** <#${cfg.categoryId}>\n**Ping on open:** ${cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : '*nobody*'}\n` +
      `**Results:** ${cfg.historyChannelId ? `<#${cfg.historyChannelId}>` : '*not posted*'}\n**Waiting room:** ${cfg.waitingVoiceId ? `<#${cfg.waitingVoiceId}>` : '*none*'}\n` +
      `**"Queue open" ping in:** <#${cfg.announceChannelId ?? queueCh.id}> (removed again when the queue closes)` +
      (cfg.historyChannelId && Object.values(Core.ih(gid).ongoing ?? {}).some((o) => o.channelId === cfg.historyChannelId)
        ? '\n\n⚠️ **Results are set to an ongoing-matches channel.** Run this again with `history_channel` set to your match-history channel.' : ''),
      `${def.logo} ${def.name} inhouse is set up`);
  }

  if (sub === 'open' || sub === 'close') {
    Core.gameCfg(gid, game).open = sub === 'open';
    if (sub === 'close') { data.queues[game] = []; await Queue.clearOpenPing(i.client, gid, game); } // closing locks + empties the queue, and removes the ping
    store.save();
    await Panel.refreshPanel(i.client, gid, game);
    if (sub === 'open' && (i.options.getBoolean('ping') ?? true)) await Queue.announceOpen(i.client, gid, game);
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> ${sub === 'open' ? 'opened 🟢' : 'closed 🔒'} the ${Core.gTag(game)} queue`);
    return ok(i, sub === 'open' ? `${def.name} queue is now **open 🟢**.` : `${def.name} queue is now **closed 🔒** — locked and emptied, ready for next time. Live matches keep going.`);
  }

  if (sub === 'registerpanel') {
    const ch = i.options.getChannel('channel') ?? i.channel;
    const P = require('../panels');
    // Same channel = refresh in place, another channel = move (2.0: posting twice no longer leaves two panels)
    const res = await P.placeMessage(i.client, () => Core.ih(gid).registrationPanel, ch, Registration.registrationPanel(), { lockKey: `panel:${gid}:registration` });
    if (res.failed) return fail(i, P.placeText(res, ch));
    data.registrationChannelId = ch.id;
    data.registrationPanel = { channelId: ch.id, messageId: res.message.id, updatedAt: Date.now() };
    store.save();
    return ok(i, P.placeText(res, ch).replace('The panel', 'The registration panel'), '📝 Registration panel');
  }

  if (sub === 'schedule') {
    const cfg = Core.gameCfg(gid, game);
    if (i.options.getBoolean('off')) {
      cfg.schedule = null;
      store.save();
      await Panel.refreshPanel(i.client, gid, game);
      return ok(i, `Automatic opening for ${def.name} is **off**.`, '📅 Schedule');
    }
    const day = i.options.getInteger('day');
    const time = i.options.getString('time');
    if (day || time) {
      if (!day || !time) return fail(i, 'Give both `day` and `time` (e.g. Friday, 19:00).');
      if (!/^([01]?\d|2[0-3])[:.][0-5]\d$/.test(time.trim())) return fail(i, 'Time should look like `19:00`.');
      const every = i.options.getInteger('every_weeks') ?? 1;
      const sch = { day, time: time.trim().replace('.', ':').padStart(5, '0'), every, openBefore: i.options.getInteger('open_minutes_before') ?? 5, closeAfter: i.options.getInteger('close_after_hours') ?? 4, anchor: null };
      if (every > 1) {
        const raw = i.options.getString('first_date');
        let d = null;
        if (raw) {
          for (const f of ['dd.MM.yyyy', 'd.M.yyyy', 'yyyy-MM-dd', 'dd/MM/yyyy']) { const x = DateTime.fromFormat(raw.trim(), f, { zone: TZ }); if (x.isValid) { d = x; break; } }
          if (!d) return fail(i, 'Couldn\'t read `first_date`. Use e.g. `14.11.2026`.');
          if (d.weekday !== day) return fail(i, `${d.toFormat('dd.MM.yyyy')} is a ${Queue.DAYS[d.weekday - 1]}, not a ${Queue.DAYS[day - 1]}.`);
        } else {
          d = DateTime.now().setZone(TZ).set({ weekday: day });
          if (d < DateTime.now().setZone(TZ).startOf('day')) d = d.plus({ weeks: 1 });
        }
        sch.anchor = d.toISODate();
      }
      cfg.schedule = sch;
      cfg.autoOpened = null;
      cfg.autoClosed = null;
      store.save();
      await Panel.refreshPanel(i.client, gid, game);
    }
    const sch = cfg.schedule;
    if (!sch) return ok(i, `No schedule for ${def.name}. Example:\n\`/inhouse schedule game:${def.name} day:Friday time:19:00\``, '📅 Schedule');
    return ok(i,
      `**${def.name}:** ${sch.every > 1 ? `every ${sch.every} weeks on` : 'every'} **${Queue.DAYS[sch.day - 1]} at ${sch.time}**\n` +
      `Opens **${sch.openBefore} min** before (pinging ${cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : '*nobody — set ping_role in /inhouse setup*'}), closes **${sch.closeAfter} h** after start.\n\n${Queue.nextSessionText(sch) ?? ''}`,
      '📅 Schedule');
  }

  if (sub === 'clear') {
    data.queues[game] = [];
    store.save();
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> cleared the ${Core.gTag(game)} queue`);
    await Panel.refreshPanel(i.client, gid, game);
    return ok(i, `${def.name} queue cleared.`);
  }

  if (sub === 'dequeue') {
    const user = i.options.getUser('user', true);
    const q = Core.queueOf(gid, game);
    const pend = Core.pendingOf(gid, user.id);
    if (pend && pend[1].game === game) {
      await Queue.failReadyCheck(i.client, gid, pend[0], [user.id], 'was removed by staff');
      return ok(i, `${user} removed from the ready check.`);
    }
    if (!q.some((e) => e.userId === user.id)) return fail(i, `${user} isn't in the ${def.name} queue.`);
    data.queues[game] = q.filter((e) => e.userId !== user.id);
    store.save();
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> removed <@${user.id}> from the ${Core.gTag(game)} queue`);
    await Panel.refreshPanel(i.client, gid, game);
    return ok(i, `${user} removed from the ${def.name} queue.`);
  }

  if (sub === 'matches') {
    const live = Object.values(data.matches).filter((m) => m.status === 'live');
    const lines = live.map((m) => `**#${m.id}** ${GAMES[m.game].logo} ${GAMES[m.game].name} — <#${m.channels.lobby}> • started <t:${Math.floor(m.createdAt / 1000)}:R>${m.map ? ` • ${MAPS.mapLabel(m.map)}` : ''}`);
    return ok(i, lines.join('\n') || '*No live matches.*', '⚔️ Live matches');
  }

  if (sub === 'sub' || sub === 'swap' || sub === 'rebalance') {
    const m = data.matches[i.options.getInteger('match', true)];
    if (!m || m.status !== 'live') return fail(i, 'No live match with that number. See `/inhouse matches`.');
    const mdef = GAMES[m.game];
    const teamOf = (u) => m.teams.findIndex((t) => t.some((p) => p.userId === u));

    if (sub === 'sub') {
      const out = i.options.getUser('out', true);
      const inn = i.options.getUser('in', true);
      if (teamOf(out.id) < 0) return fail(i, `${out} isn't in match #${m.id}.`);
      if (teamOf(inn.id) >= 0) return fail(i, `${inn} is already in this match — use \`/inhouse swap\` instead.`);
      const res = await Live.doSub(i.client, gid, m, out.id, inn.id, `by <@${i.user.id}>`);
      if (res.error) return fail(i, res.error);
      Core.audit(gid, i.user.id, 'player subbed', { match: m.id, game: m.game, before: out.id, after: inn.id });
      if (m.subReq?.outId === out.id) await Live.closeSubRequest(i.client, gid, m);
      return ok(i, `${inn} replaced ${out} in match #${m.id} (${Results.sideName(res.t + 1)}${res.role}). Channels and teams are updated.`, '🔄 Player subbed');
    }

    if (sub === 'swap') {
      const a = i.options.getUser('player1', true);
      const b = i.options.getUser('player2', true);
      const [ta, tb] = [teamOf(a.id), teamOf(b.id)];
      if (ta < 0 || tb < 0) return fail(i, 'Both players must be in this match.');
      if (ta === tb) return fail(i, 'They\'re on the same team — pick one player from each team.');
      const ia = m.teams[ta].findIndex((p) => p.userId === a.id);
      const ib = m.teams[tb].findIndex((p) => p.userId === b.id);
      const [pa, pb] = [m.teams[ta][ia], m.teams[tb][ib]];
      if (mdef.roles.length && pa.role !== pb.role) {
        return fail(i, `They play different roles (${Core.roleLabel(m.game, pa.role)} vs ${Core.roleLabel(m.game, pb.role)}). Swap two players with the same role, or use \`/inhouse rebalance\`.`);
      }
      m.teams[ta][ia] = pb;
      m.teams[tb][ib] = pa;
      Live.recalcMatch(m);
      Core.audit(gid, i.user.id, 'players swapped', { match: m.id, game: m.game, before: a.id, after: b.id });
      await Live.announceMatchChange(i.client, gid, m, `🔀 **Swap:** ${a} ➜ ${Results.sideName(tb + 1)} • ${b} ➜ ${Results.sideName(ta + 1)}`, [a.id, b.id]);
      return ok(i, `${a} and ${b} swapped teams in match #${m.id}.`, '🔀 Players swapped');
    }

    // rebalance: same 10 players, same queued roles, fresh teams
    const entries = m.teams.flat().map((p) => ({ userId: p.userId, role: mdef.roles.length ? (p.filled ? 'fill' : p.role) : null }));
    const profiles = Object.fromEntries(entries.map((e) => [e.userId, Core.profileOf(gid, e.userId, m.game)]));
    const before = Math.abs(m.totals[0] - m.totals[1]);
    m.teams = balance(mdef, entries, profiles, { extraCost: Profile.duoCost(gid, m.game) }).teams;
    Live.recalcMatch(m);
    const after = Math.abs(m.totals[0] - m.totals[1]);
    Core.audit(gid, i.user.id, 'teams rebalanced', { match: m.id, game: m.game, before: `gap ${before}`, after: `gap ${after}` });
    await Live.announceMatchChange(i.client, gid, m, `⚖️ **Teams rebalanced** (rating gap ${before} ➜ ${after}).`, m.teams.flat().map((p) => p.userId));
    return ok(i, `Match #${m.id} rebalanced. Rating gap went from **${before}** to **${after}**. Players were moved to their new voice channels.`, '⚖️ Rebalanced');
  }

  if (sub === 'test') {
    const action = i.options.getString('action', true);
    if (action === 'clean') {
      const cancelled = await Panel.cleanTests(i.client, gid, i.user.id);
      return ok(i, `All dummies removed${cancelled ? ` and **${cancelled}** test match${cancelled > 1 ? 'es' : ''} cancelled` : ''}. Real players weren't touched.`, '🧪 Test mode');
    }
    const cfgT = Core.gameCfg(gid, game);
    if (!cfgT.queueChannelId) return fail(i, `Set up ${def.name} first with \`/inhouse setup\`.`);
    if (!cfgT.open) return fail(i, `Open the ${def.name} queue first (\`/inhouse open ping:False\`), so you can join it. Tip: do this at a quiet time — dummies show in the public queue.`);
    const q = Core.queueOf(gid, game);
    const myRole = i.options.getString('my_role');
    if (def.roles.length && myRole && !def.roles.some((r) => r.id === myRole)) return fail(i, `**${myRole}** isn't a ${def.name} role.`);
    const iAmIn = q.some((e) => e.userId === i.user.id);
    const want = Core.QUEUE_SIZE - q.length - (iAmIn ? 0 : 1);
    if (want <= 0) return fail(i, 'The queue is already (almost) full.');
    // Open role slots, minus one spot of the tester's role
    const slots = [];
    if (def.roles.length) {
      for (const r of def.roles) for (let n = q.filter((e) => e.role === r.id).length; n < r.perTeam * 2; n++) slots.push(r.id);
      if (!iAmIn) {
        const keep = slots.indexOf(myRole ?? slots[0]);
        if (keep === -1) return fail(i, `There's no open **${Core.roleLabel(game, myRole)}** spot left — pick another \`my_role\`.`);
        slots.splice(keep, 1);
      }
    }
    const added = [];
    for (const id of Panel.makeDummies(gid, game, def.roles.length ? slots.slice(0, want) : Array(want).fill(null))) {
      q.push({ userId: id, role: data.players[id][game].roles?.[0] ?? null, joinedAt: Date.now() });
      added.push(id);
    }
    data.queues[game] = q;
    store.save();
    Core.log(i.client, gid, `🧪 <@${i.user.id}> added ${added.length} test dummies to the ${Core.gTag(game)} queue`);
    await Panel.refreshPanel(i.client, gid, game);
    if (q.length >= Core.QUEUE_SIZE) await Queue.popQueue(i.client, gid, game);
    return ok(i,
      `Added **${added.length} dummies** to the ${def.name} queue.\n\n` +
      (iAmIn ? 'You\'re already in, so the queue popped — press **Ready**!' : `**Now join the queue${def.roles.length ? ` as ${Core.roleLabel(game, def.roles.find((r) => q.filter((x) => x.role === r.id).length < r.perTeam * 2)?.id)}` : ''}** to pop it.`) +
      '\n\n**What happens:** dummies are ready instantly → match channels are made (only you can see them) → dummy captains ban maps on their own → press 🗳️ **Vote for the winner** and vote; dummies follow your vote until 6. ' +
      'Nothing is recorded: no stats, no leaderboard, no rating changes. The history post goes to the staff log.\n-# Clean up any time with `/inhouse test action: Remove all dummies`.',
      '🧪 Test mode');
  }

  if (sub === 'rankcheck') {
    const user = i.options.getUser('user', true);
    const prof = Core.profileOf(gid, user.id, game);
    if (!prof) return fail(i, `${user} isn't registered for ${def.name}.`);
    if (game === 'val') return fail(i, 'Valorant ranks can\'t be checked automatically — Riot doesn\'t share them with small bots. Check their tracker.gg link by hand.');
    if (game === 'lol' && !process.env.RIOT_API_KEY) return fail(i, 'League rank checks need a **RIOT_API_KEY** in `bot.env` (a free personal key from developer.riotgames.com).');
    if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
    const check = await Registration.rankCheck(game, prof).catch(() => null);
    return ok(i, `**${user}** · [${accountName(game, prof)}](${profileUrl(game, prof)})\nRegistered peak: **${rankText(game, prof)}**\n\n${check?.text ?? 'Couldn\'t check right now.'}`, '🔍 Rank check');
  }

  if (sub === 'backup') {
    const ch = i.options.getChannel('channel');
    if (ch) data.backupChannelId = ch.id;
    store.save();
    if (!data.backupChannelId && !data.logChannelId) return fail(i, 'Pick a `channel` for backups (or set up `/inhouse logchannel` first).');
    if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
    const local = store.snapshot(`manual-${i.user.username}`); // 💾 a copy on the server too
    const okSent = await Core.postBackup(i.client, gid, `Manual backup by ${i.user.username}`);
    const more = { components: [require('../backups').controls()] };
    return okSent
      ? respond(i, `Backup posted in <#${data.backupChannelId ?? data.logChannelId}>${local ? ' and saved on the server' : ''}. A new one is posted there **every night at ${String(settings.backupHour ?? 4).padStart(2, '0')}:00**, and the server keeps its own hourly and daily copies.\n-# Keep that channel staff-only — it contains everyone's registrations.`, { title: '💾 Backup', color: colors.success, ...more })
      : respond(i, `I couldn't post the backup in Discord. Check that I can send messages and files in that channel.${local ? '\nA copy was saved on the server.' : ''}`, { title: '⚠️ Hold up', color: colors.danger, ...more });
  }

  if (sub === 'logchannel') {
    const ch = i.options.getChannel('channel');
    data.logChannelId = ch?.id ?? null;
    store.save();
    if (ch) Core.log(i.client, gid, `📋 Inhouse log turned on by <@${i.user.id}>. Registrations, queue activity, ready checks, matches, votes and staff actions will show up here.`);
    return ok(i, ch ? `Inhouse activity will be logged in ${ch}.\n-# Make sure only staff can see that channel — it shows everyone's accounts and ranks.` : 'Inhouse log turned off.', '📋 Inhouse log');
  }

  if (sub === 'spectators') {
    data.allowSpectators = i.options.getBoolean('enabled', true);
    store.save();
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> turned spectating ${data.allowSpectators ? 'on 👀' : 'off 🔒'}`);
    // Apply to matches that are already running
    for (const m of Object.values(data.matches).filter((x) => x.status === 'live')) {
      for (const vid of m.channels.voice ?? []) {
        const vc = await i.client.channels.fetch(vid).catch(() => null);
        const o = Lobby.spectatorOverwrite(gid, i.guild);
        if (vc) await vc.permissionOverwrites.set([...vc.permissionOverwrites.cache.filter((x) => x.id !== o.id).values(), o]).catch(() => {});
      }
    }
    await Lobby.refreshOngoing(i.client, gid);
    return ok(i, data.allowSpectators
      ? 'Team voice channels are visible again, and **👀 Spectate Blue / Red** buttons are shown in #ongoing-matches (spectators are muted).'
      : 'Team voice channels are now **private** to the players.', data.allowSpectators ? '👀 Spectating on' : '🔒 Spectating off');
  }

  if (sub === 'result' || sub === 'cancel') {
    const m = data.matches[i.options.getInteger('match', true)];
    if (!m || m.status !== 'live') return fail(i, 'No live match with that number. See `/inhouse matches`.');
    if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (sub === 'result') {
      await Results.finalizeMatch(i.client, gid, m, i.options.getInteger('winner', true), i.user.id);
      Core.audit(gid, i.user.id, 'result set', { match: m.id, game: m.game, after: `${Results.sideName(m.winner)} won` });
      return ok(i, `Match #${m.id} recorded — ${Results.sideName(m.winner)} wins.`);
    }
    await Results.cancelMatch(i.client, gid, m, i.user.id);
    Core.audit(gid, i.user.id, 'match cancelled', { match: m.id, game: m.game });
    return ok(i, `Match #${m.id} cancelled. No stats recorded.`);
  }

  if (sub === 'adjust') {
    const user = i.options.getUser('user', true);
    const prof = Core.profileOf(gid, user.id, game);
    if (!prof) return fail(i, `${user} isn't registered for ${def.name}.`);
    const oldAdjust = prof.adjust ?? 0;
    prof.adjust = i.options.getInteger('points', true);
    store.save();
    Core.audit(gid, i.user.id, 'rating adjusted', { target: user.id, game, before: oldAdjust, after: prof.adjust });
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> set <@${user.id}>'s ${Core.gTag(game)} rating adjustment ${oldAdjust} ➜ **${prof.adjust > 0 ? '+' : ''}${prof.adjust}**`);
    return ok(i, `${user}'s ${def.name} balance rating adjustment is now **${prof.adjust > 0 ? '+' : ''}${prof.adjust}** (100 ≈ one division).`, '⚖️ Rating adjusted');
  }

  if (sub === 'unregister') {
    const user = i.options.getUser('user', true);
    if (data.players[user.id]) delete data.players[user.id][game];
    data.queues[game] = Core.queueOf(gid, game).filter((e) => e.userId !== user.id);
    const roleId = Core.gameCfg(gid, game).pingRoleId;
    if (roleId) await (await i.guild.members.fetch(user.id).catch(() => null))?.roles.remove(roleId).catch(() => {});
    store.save();
    Core.audit(gid, i.user.id, 'registration deleted', { target: user.id, game });
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> deleted <@${user.id}>'s ${Core.gTag(game)} registration`);
    await Panel.refreshPanel(i.client, gid, game);
    return ok(i, `${user}'s ${def.name} registration was deleted.`);
  }

  if (sub === 'ban' || sub === 'unban') {
    const user = i.options.getUser('user', true);
    const p = (data.players[user.id] ??= {});
    p.banned = sub === 'ban';
    p.banReason = sub === 'ban' ? i.options.getString('reason') ?? null : null;
    if (sub === 'unban') { p.cooldownUntil = null; p.missed = []; } // unban also lifts a no-show cooldown
    Core.audit(gid, i.user.id, sub === 'ban' ? 'banned' : 'unbanned', { target: user.id, reason: p.banReason ?? undefined });
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> ${sub === 'ban' ? '⛔ banned' : '✅ unbanned'} <@${user.id}>${p.banReason ? ` — ${p.banReason}` : ''}`);
    if (p.banned) {
      const pend = Core.pendingOf(gid, user.id);
      if (pend) await Queue.failReadyCheck(i.client, gid, pend[0], [user.id], 'was removed by staff');
      for (const g of Object.keys(GAMES)) {
        data.queues[g] = Core.queueOf(gid, g).filter((e) => e.userId !== user.id);
        await Panel.refreshPanel(i.client, gid, g);
      }
    }
    store.save();
    return ok(i, sub === 'ban' ? `${user} is banned from inhouses.${p.banReason ? `\n**Reason:** ${p.banReason}` : ''}` : `${user} can join inhouses again.`, sub === 'ban' ? '⛔ Inhouse ban' : '✅ Unbanned');
  }

  if (sub === 'maps') {
    const cfg = Core.gameCfg(gid, game);
    const action = i.options.getString('action', true);
    const map = i.options.getString('map')?.trim();
    const pool = Core.mapsOf(gid, game).slice();
    if (action === 'add') {
      if (!map) return fail(i, 'Add the `map` name.');
      if (!pool.some((x) => x.toLowerCase() === map.toLowerCase())) pool.push(map);
      cfg.maps = pool;
    } else if (action === 'remove') {
      if (!map) return fail(i, 'Add the `map` name.');
      const next = pool.filter((x) => x.toLowerCase() !== map.toLowerCase() && !x.toLowerCase().endsWith(`: ${map.toLowerCase()}`));
      if (next.length === pool.length) return fail(i, `**${map}** isn't in the pool.`);
      if (!next.length) return fail(i, 'The pool can\'t be empty.');
      cfg.maps = next;
    } else if (action === 'reset') cfg.maps = null;
    else if (action === 'mode-random' || action === 'mode-veto') {
      cfg.mapMode = action === 'mode-veto' ? 'veto' : 'random';
      store.save();
      Core.log(i.client, gid, `🛠️ <@${i.user.id}> set ${Core.gTag(game)} maps to **${cfg.mapMode === 'veto' ? 'captain veto' : 'random pick'}**`);
      return ok(i, cfg.mapMode === 'veto'
        ? `New ${def.name} matches start with a **captain veto**: ${Math.min(settings.vetoPoolSize ?? 7, Core.mapsOf(gid, game).length)} random maps from the pool, captains take turns banning until one is left.`
        : `New ${def.name} matches get a **random map** from the pool (no repeats of the last ${settings.avoidRecentMaps} maps).`, '🗺️ Map selection');
    }
    store.save();
    await Panel.refreshPanel(i.client, gid, game);
    return ok(i, `${Core.mapsOf(gid, game).map((x) => `• ${x}`).join('\n')}\n\n-# Chosen by: **${cfg.mapMode === 'veto' ? 'captain veto' : 'random pick'}**`, `🗺️ ${def.name} map pool (${Core.mapsOf(gid, game).length})`);
  }

  if (sub === 'resetstats') {
    if (!i.options.getBoolean('confirm', true)) return fail(i, 'Set `confirm` to True to wipe the leaderboard.');
    const seasonName = i.options.getString('season_name')?.trim() || `Season ending ${DateTime.now().setZone(TZ).toFormat('d LLL yyyy')}`;
    const cfgR = Core.gameCfg(gid, game);
    // 1) Hall of Fame post + archive, 2) wipe, 3) fresh leaderboard posted below the Hall of Fame
    const hof = Leaderboard.hallOfFame(gid, game, seasonName);
    if (hof) {
      (data.seasons ??= {})[game] ??= [];
      data.seasons[game].push(hof.archive);
      const lbCh = cfgR.leaderboardChannelId ? await i.client.channels.fetch(cfgR.leaderboardChannelId).catch(() => null) : null;
      if (lbCh) {
        await lbCh.send(hof.message).catch(() => {});
        if (cfgR.leaderboardMessageId) await lbCh.messages.delete(cfgR.leaderboardMessageId).catch(() => {});
        cfgR.leaderboardMessageId = null;
      }
    }
    // The hidden learned rating is halved, not wiped — new peaks get entered for the new season anyway
    for (const p of Object.values(data.players)) if (p[game]?.learned) p[game].learned = Math.round(p[game].learned / 2);
    // 📚 Keep every player's full stats from before the reset (nothing is thrown away)
    (data.statResets ??= []).push({ game, name: seasonName, at: Date.now(), by: i.user.id, stats: JSON.parse(JSON.stringify(data.stats[game] ?? {})) });
    data.stats[game] = {};
    store.save();
    Core.audit(gid, i.user.id, 'leaderboard reset', { game, after: seasonName });
    Core.log(i.client, gid, `🛠️ <@${i.user.id}> **reset** the ${Core.gTag(game)} leaderboard`);
    await Leaderboard.refreshLeaderboard(i.client, gid, game);
    return ok(i, `${def.name} leaderboard has been reset${hof ? ' — the **Hall of Fame** was posted in the leaderboard channel' : ''}. New season, new glory! 🏆`);
  }
}
/** Runs a staff command again after the button press, using the original command's options. */
const rerunStaff = (orig) => async (bi) => {
  const proxy = Object.create(bi);
  proxy.options = orig.options;
  proxy.confirmed = true;
  await onStaff(proxy);
};

Object.assign(module.exports, {
  matchOpt, staffCommand, onStaff, rerunStaff,
});
