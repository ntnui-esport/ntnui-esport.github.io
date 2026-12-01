// ─── 9. Honeypot (spam-bot trap) ────────────────────────────
// A channel nobody should post in. Real people read the warning; spam bots and
// hacked accounts post everywhere. Anyone who posts here (except staff) is
// SOFTBANNED: banned + recent messages deleted across the server, then unbanned
// right away so a real person can simply rejoin.

const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail } = require('../util/embeds');

const hp = (gid) => (store.guild(gid).honeypot ??= { channelId: null, messageId: null, logChannelId: null, deleteHours: 24, count: 0 });

function panel(h) {
  return {
    embeds: [new EmbedBuilder()
      .setColor(colors.danger)
      .setTitle('🍯 DO NOT SEND MESSAGES IN THIS CHANNEL')
      .setDescription(
        'This channel is used to catch **spam bots** and hacked accounts.\n' +
        'Any message sent here will result in a **softban** — you are removed from the server and your recent messages are deleted.\n\n' +
        '*Real person who slipped? You can rejoin right away with an invite link.*')],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('honeypot:count').setLabel(`Kicks: ${h.count}`).setEmoji('🍯').setStyle(ButtonStyle.Primary).setDisabled(true),
    )],
  };
}

const command = new SlashCommandBuilder()
  .setName('honeypot')
  .setDescription('Spam-bot trap channel')
  .setDefaultMemberPermissions(P.ManageGuild)
  .addSubcommand((s) => s.setName('setup').setDescription('Turn a channel into a honeypot and post the warning')
    .addChannelOption((o) => o.setName('channel').setDescription('The trap channel (make a new, empty one)').setRequired(true).addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('log_channel').setDescription('Where to log who got caught').addChannelTypes(ChannelType.GuildText))
    .addIntegerOption((o) => o.setName('delete_hours').setDescription('Delete their messages from the last X hours (default 24, max 168)').setMinValue(0).setMaxValue(168)))
  .addSubcommand((s) => s.setName('off').setDescription('Turn the honeypot off'))
  .addSubcommand((s) => s.setName('status').setDescription('Show honeypot settings'));

async function onCommand(i) {
  const h = hp(i.guildId);
  const sub = i.options.getSubcommand();
  if (sub === 'setup') {
    const ch = i.options.getChannel('channel', true);
    const me = await i.guild.members.fetchMe();
    if (!me.permissions.has(P.BanMembers)) return fail(i, 'I need the **Ban Members** permission to softban spam bots.');
    h.channelId = ch.id;
    h.logChannelId = i.options.getChannel('log_channel')?.id ?? h.logChannelId ?? null;
    h.deleteHours = i.options.getInteger('delete_hours') ?? h.deleteHours ?? 24;
    const msg = await ch.send(panel(h)).catch(() => null);
    if (!msg) return fail(i, `I can't post in ${ch}.`);
    h.messageId = msg.id;
    store.save();
    return ok(i,
      `${ch} is now a honeypot. Anyone who posts there gets softbanned (messages from the last **${h.deleteHours} h** deleted).\n` +
      'Staff (Manage Messages) are never banned — their messages are just removed.\n\n' +
      '**Tip:** put the channel near the top of the server so spam bots find it first, and make sure my role is above regular members.',
      '🍯 Honeypot ready');
  }
  if (sub === 'off') {
    h.channelId = null;
    store.save();
    return ok(i, 'Honeypot is off. You can delete the channel.');
  }
  return ok(i,
    `**Channel:** ${h.channelId ? `<#${h.channelId}>` : '*off*'}\n**Log:** ${h.logChannelId ? `<#${h.logChannelId}>` : '*none*'}\n` +
    `**Deletes messages from the last:** ${h.deleteHours} h\n**Caught so far:** ${h.count}`, '🍯 Honeypot');
}

async function onMessage(msg) {
  if (!msg.guild || msg.author.bot || msg.webhookId) return;
  const h = hp(msg.guild.id);
  if (!h.channelId || msg.channelId !== h.channelId) return;

  const member = msg.member ?? await msg.guild.members.fetch(msg.author.id).catch(() => null);
  if (member?.permissions.has(P.ManageMessages)) { // staff: never ban, just tidy up
    await msg.delete().catch(() => {});
    return;
  }

  const preview = (msg.content || '[no text]').slice(0, 300);
  await msg.author.send({ embeds: [new EmbedBuilder().setColor(colors.danger).setTitle(`You were removed from ${msg.guild.name}`)
    .setDescription('You posted in a channel that is used to catch spam bots, so you were automatically **softbanned** (kicked and your recent messages deleted).\n\n' +
      'If your account was hacked, please change your password. If it was a mistake, you\'re welcome to rejoin with an invite link.')] }).catch(() => {});

  let caught = true;
  try {
    await msg.guild.members.ban(msg.author.id, { deleteMessageSeconds: h.deleteHours * 3600, reason: 'Honeypot: posted in the spam-bot trap channel (softban)' });
    await msg.guild.members.unban(msg.author.id, 'Honeypot softban — unbanned right away');
  } catch (err) {
    caught = false;
    console.error('[honeypot] could not softban', msg.author.tag, err.message);
    await msg.delete().catch(() => {});
  }

  if (caught) {
    h.count++;
    store.save();
    const ch = await msg.client.channels.fetch(h.channelId).catch(() => null);
    await ch?.messages.edit(h.messageId, panel(h)).catch(() => {});
  }
  if (h.logChannelId) {
    const log = await msg.client.channels.fetch(h.logChannelId).catch(() => null);
    await log?.send({ embeds: [new EmbedBuilder().setColor(caught ? colors.warning : colors.danger)
      .setTitle(caught ? '🍯 Caught in the honeypot' : '⚠️ Honeypot: could not softban')
      .addFields(
        { name: 'User', value: `${msg.author.tag} (<@${msg.author.id}>)\n\`${msg.author.id}\``, inline: true },
        { name: 'Account created', value: `<t:${Math.floor(msg.author.createdTimestamp / 1000)}:R>`, inline: true },
        { name: 'Message', value: preview },
      )
      .setFooter({ text: caught ? `Softbanned • messages from the last ${h.deleteHours} h deleted` : 'Check that my role is above theirs and that I have Ban Members' })
      .setTimestamp()] }).catch(() => {});
  }
}

function init(client) {
  client.on('messageCreate', (msg) => onMessage(msg).catch((e) => console.error('[honeypot]', e)));
}

module.exports = { name: 'honeypot', commands: [command], commandNames: ['honeypot'], prefix: 'honeypot', onCommand, init };
