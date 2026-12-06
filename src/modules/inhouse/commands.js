// Member slash commands (/stats, /settings, /wrapped, /duo, /profile, /win, /leaderboard, /inhousesettings).

const { SlashCommandBuilder, ChannelType } = require('discord.js');
const store = require('../../store');
const { inhouse: settings } = require('../../config');
const { ok, fail } = require('../../util/embeds');
const { GAMES } = require('./games');
const Core = require('./core');
const Duo = require('./duo');
const Economy = require('./economy');
const Options = require('./options');
const Panel = require('./panel');
const Profile = require('./profile');
const Riot = require('./riot');

const statsCommand = new SlashCommandBuilder()
  .setName('stats').setDescription('Show inhouse stats')
  .addUserOption((o) => o.setName('user').setDescription('Whose stats (default: yours)'));

const settingsCommand = new SlashCommandBuilder()
  .setName('settings').setDescription('Your inhouse bot settings')
  .addStringOption((o) => o.setName('dms').setDescription('Get DMs from the bot (ready checks, cooldowns, "your team needs you")?')
    .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }));

const wrappedCommand = new SlashCommandBuilder()
  .setName('wrapped').setDescription('🎁 Your NTNUI inhouse semester, Spotify-Wrapped style')
  .addUserOption((o) => o.setName('user').setDescription('Whose Wrapped (default: yours)'));

const duoGame = (o) => o.setName('game').setDescription('Which game').setRequired(true)
  .addChoices(...Object.values(GAMES).map((g) => ({ name: g.name, value: g.key })));
const duoCommand = new SlashCommandBuilder()
  .setName('duo').setDescription('Duo queue: always get put on the same team as a friend')
  .addSubcommand((s) => s.setName('invite').setDescription('Invite a friend to duo (Grandmaster+ can\'t · Master needs staff approval)')
    .addStringOption(duoGame)
    .addUserOption((o) => o.setName('partner').setDescription('Your duo partner').setRequired(true)))
  .addSubcommand((s) => s.setName('leave').setDescription('Stop duo queueing').addStringOption(duoGame))
  .addSubcommand((s) => s.setName('status').setDescription('Show your duos'));

const inhouseSettingsCommand = new SlashCommandBuilder()
  .setName('inhousesettings').setDescription('More inhouse settings (staff)')
  .addSubcommand((s) => s.setName('predictions').setDescription('Channel for the 🔮 prediction leaderboard (LoL / Val / OW in one post)')
    .addChannelOption((o) => o.setName('channel').setDescription('Leave empty to turn the board off').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('recap').setDescription('Channel for the 🌙 tonight\'s recap (default: the results channel)')
    .addChannelOption((o) => o.setName('channel').setDescription('Leave empty to use each game\'s results channel').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('almostfull').setDescription('📣 "Queue is 8/10" ping on or off')
    .addBooleanOption((o) => o.setName('enabled').setDescription('On or off').setRequired(true)))
  .addSubcommand((s) => s.setName('rankups').setDescription('🎉 Channel for League rank-up celebrations (needs the Riot API key)')
    .addChannelOption((o) => o.setName('channel').setDescription('Leave empty to turn rank-up posts off').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('autoclose').setDescription('🏁 Close scheduled queues that are empty for 45 minutes')
    .addBooleanOption((o) => o.setName('enabled').setDescription('On or off').setRequired(true)));

async function onExtraCommand(i) {
  const gid = i.guildId;
  const data = Core.ih(gid);
  if (i.commandName === 'settings') {
    const p = (data.players[i.user.id] ??= {});
    const v = i.options.getString('dms');
    if (v) { p.dmOff = v === 'off'; store.save(); }
    return ok(i, `**DMs from the bot:** ${p.dmOff ? '🔕 Off' : '🔔 On'}\n-# ${p.dmOff ? 'You won\'t get ready-check DMs — keep an eye on the queue channel when it pops!' : 'You\'ll get a DM when your queue pops and a few other important things.'}\n\nChange with \`/settings dms:On\` or \`/settings dms:Off\` — or press 🎛️ **My Preferences** on any queue (also for your 👑 captain preference).`, '⚙️ Your settings');
  }
  if (i.commandName === 'wrapped') {
    const user = i.options.getUser('user') ?? i.user;
    const member = i.options.getMember?.('user') ?? (user.id === i.user.id ? i.member : null);
    return i.reply(Profile.wrappedMessage(gid, user, member?.displayName));
  }
  if (i.commandName === 'duo') {
    const sub = i.options.getSubcommand();
    if (sub === 'status') {
      const mine = Object.keys(GAMES).flatMap((g) => Duo.duosOf(gid, g).filter((d) => d.a === i.user.id || d.b === i.user.id).map((d) => ({ ...d, g })));
      return ok(i, mine.length
        ? mine.map((d) => `${GAMES[d.g].logo} with <@${d.a === i.user.id ? d.b : d.a}> — 🤝 same team · ends <t:${Math.floor((d.since + Duo.DUO_HOURS * 3_600_000) / 1000)}:R>`).join('\n')
        : 'You\'re not in a duo. Use `/duo invite` to team up with a friend.', '👯 Your duos');
    }
    const game = i.options.getString('game', true);
    const def = GAMES[game];
    if (sub === 'leave') {
      const d = Duo.duoOfUser(gid, game, i.user.id);
      if (!d) return fail(i, `You're not in a ${def.name} duo.`);
      data.duos[game] = Duo.duosOf(gid, game).filter((x) => x !== d);
      store.save();
      Core.log(i.client, gid, `👯 <@${d.a}> + <@${d.b}> split up (${Core.gTag(game)})`);
      for (const g of Object.keys(GAMES)) Panel.refreshPanel(i.client, gid, g).catch(() => {});
      return ok(i, `Duo with <@${d.a === i.user.id ? d.b : d.a}> ended.`, '👯 Duo ended');
    }
    // invite
    return Duo.sendDuoInvite(i, game, i.options.getUser('partner', true));
  }
  if (i.commandName === 'inhousesettings') {
    if (!Core.isStaff(i.member, gid)) return fail(i, 'Only inhouse staff can use this.');
    const sub = i.options.getSubcommand();
    if (sub === 'predictions') {
      const ch = i.options.getChannel('channel');
      if (!ch) { data.predBoard = null; store.save(); return ok(i, 'Prediction leaderboard turned off (predictions still work).', '🔮 Predictions'); }
      data.predBoard = { channelId: ch.id, messageId: null };
      store.save();
      await Economy.refreshPredictionBoard(i.client, gid);
      return ok(i, `The 🔮 prediction leaderboard (League, Valorant and Overwatch in one post) is in ${ch}. It updates after every match.`, '🔮 Predictions');
    }
    if (sub === 'recap') {
      const ch = i.options.getChannel('channel');
      data.recapChannelId = ch?.id ?? null;
      store.save();
      return ok(i, ch ? `🌙 Tonight's recap will be posted in ${ch} when a queue closes.` : '🌙 Tonight\'s recap will be posted in each game\'s results channel.', '🌙 Recap');
    }
    if (sub === 'almostfull') {
      data.almostFullOff = !i.options.getBoolean('enabled', true);
      store.save();
      return ok(i, data.almostFullOff ? '"Almost full" pings are **off**.' : `When a queue sits at **${settings.almostFullAt ?? 8}/10** for a minute, the inhouse role is pinged once in the announce channel (deleted when it pops).`, '📣 Almost full');
    }
    if (sub === 'rankups') {
      const ch = i.options.getChannel('channel');
      data.rankupChannelId = ch?.id ?? null;
      store.save();
      return ok(i, ch
        ? `🎉 When a registered League player reaches a **new tier** (e.g. Diamond ➜ Master), it's posted in ${ch}.\n-# Ranks are checked about every ${Riot.RIOT_RECHECK_HOURS} hours.${process.env.RIOT_API_KEY ? '' : '\n⚠️ Needs **RIOT_API_KEY** in bot.env.'}`
        : 'Rank-up posts are off. (Current ranks are still tracked for /profile.)', '🎉 Rank-ups');
    }
    if (sub === 'autoclose') {
      data.autoCloseOff = !i.options.getBoolean('enabled', true);
      store.save();
      return ok(i, data.autoCloseOff ? 'Auto-close is **off**.' : `Queues opened by the **schedule** close themselves after **${settings.autoCloseMinutes ?? 45} minutes** with nobody queuing or playing.`, '🏁 Auto-close');
    }
  }
}

const profileCommand = new SlashCommandBuilder()
  .setName('profile').setDescription('Your inhouse profile across League, Overwatch and Valorant')
  .addUserOption((o) => o.setName('user').setDescription('Whose profile (default: yours)'));

const winCommand = new SlashCommandBuilder()
  .setName('win').setDescription('Start the vote for who won your inhouse match')
  .addIntegerOption((o) => o.setName('match').setDescription('Match number (only needed outside the match channels)').setMinValue(1));

const leaderboardCommand = new SlashCommandBuilder()
  .setName('leaderboard').setDescription('Show an inhouse leaderboard')
  .addStringOption(Options.gameChoice)
  .addStringOption((o) => o.setName('season').setDescription('An earlier season (e.g. 1), or "all" for all time. Empty = this season').setMaxLength(40));

Object.assign(module.exports, {
  statsCommand, settingsCommand, wrappedCommand, duoGame, duoCommand, inhouseSettingsCommand, onExtraCommand, profileCommand, winCommand, leaderboardCommand,
});
