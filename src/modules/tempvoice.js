// ─── Join-to-create voice channels ──────────────────────────
// Join "➕ Create channel" → the bot makes "<name>'s channel", moves you in and posts a
// small control panel in the channel's chat (lock / unlock / rename / limit / claim).
// The channel is deleted as soon as it's empty.

const {
  SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, OverwriteType, Events, MessageFlags,
} = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail } = require('../util/embeds');

const tv = (gid) => (store.guild(gid).tempvoice ??= { hubId: null, channels: {} });
const lastCreate = new Map(); // userId → time (stops create-spam)

const command = new SlashCommandBuilder()
  .setName('tempvoice')
  .setDescription('Join-to-create voice channels')
  .setDefaultMemberPermissions(P.ManageGuild)
  .addSubcommand((s) => s.setName('setup').setDescription('Create (or pick) the "➕ Create channel" voice channel')
    .addChannelOption((o) => o.setName('category').setDescription('Category for the hub and the new channels').addChannelTypes(ChannelType.GuildCategory))
    .addChannelOption((o) => o.setName('hub').setDescription('Use an existing voice channel as the hub instead').addChannelTypes(ChannelType.GuildVoice)))
  .addSubcommand((s) => s.setName('off').setDescription('Turn join-to-create off (existing temp channels stay until empty)'));

async function onCommand(i) {
  const data = tv(i.guildId);
  if (i.options.getSubcommand() === 'off') {
    data.hubId = null;
    store.save();
    return ok(i, 'Join-to-create is off. You can delete the hub channel.', '🔊 Temp voice');
  }
  let hub = i.options.getChannel('hub');
  if (!hub) {
    const cat = i.options.getChannel('category');
    hub = await i.guild.channels.create({ name: '➕ Create channel', type: ChannelType.GuildVoice, parent: cat?.id ?? null }).catch(() => null);
    if (!hub) return fail(i, 'I couldn\'t create the hub channel — I need **Manage Channels**.');
  }
  data.hubId = hub.id;
  store.save();
  return ok(i, `Join ${hub} to get your own voice channel. It's deleted when everyone leaves.\n-# I need **Manage Channels** and **Move Members** in that category.`, '🔊 Temp voice ready');
}

function controls(ownerId, locked) {
  return {
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🔊 Your voice channel')
      .setDescription(`Owner: <@${ownerId}>\nUse the buttons to manage it. It's deleted automatically when it's empty.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('tv:lock').setLabel(locked ? 'Unlock' : 'Lock').setEmoji(locked ? '🔓' : '🔒').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tv:rename').setLabel('Rename').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tv:limit').setLabel('Limit').setEmoji('👥').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('tv:claim').setLabel('Claim').setEmoji('👑').setStyle(ButtonStyle.Secondary),
    )],
    allowedMentions: { parse: [] },
  };
}

async function createFor(member, hub) {
  const data = tv(member.guild.id);
  if (Date.now() - (lastCreate.get(member.id) ?? 0) < 10_000) return; // one per 10 s
  lastCreate.set(member.id, Date.now());
  const name = `${member.displayName}'s channel`.slice(0, 100);
  const ch = await member.guild.channels.create({
    name, type: ChannelType.GuildVoice, parent: hub.parentId ?? null,
    permissionOverwrites: [
      ...(hub.parent?.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })) ?? []),
      { id: member.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.Connect, P.Speak, P.Stream, P.MoveMembers, P.PrioritySpeaker] },
      { id: member.client.user.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.Connect, P.ManageChannels, P.MoveMembers, P.SendMessages] },
    ],
  }).catch((err) => { console.error('[tempvoice] create', err.message); return null; });
  if (!ch) return;
  data.channels[ch.id] = { ownerId: member.id, locked: false };
  store.save();
  const moved = await member.voice.setChannel(ch).then(() => true).catch(() => false);
  if (!moved) { await ch.delete().catch(() => {}); delete data.channels[ch.id]; store.save(); return; }
  await ch.send(controls(member.id, false)).catch(() => {});
}

async function removeIfEmpty(guild, channelId) {
  const data = tv(guild.id);
  if (!data.channels[channelId]) return;
  const ch = guild.channels.cache.get(channelId) ?? await guild.channels.fetch(channelId).catch(() => null);
  if (ch && ch.members.size > 0) return;
  delete data.channels[channelId];
  store.save();
  await ch?.delete('Temp voice channel empty').catch(() => {});
}

function init(client) {
  client.on(Events.VoiceStateUpdate, (before, after) => {
    (async () => {
      const guild = after.guild ?? before.guild;
      const data = tv(guild.id);
      if (after.channelId && after.channelId === data.hubId && after.member && !after.member.user.bot) {
        const hub = after.channel ?? await guild.channels.fetch(after.channelId).catch(() => null);
        if (hub) await createFor(after.member, hub);
      }
      if (before.channelId && before.channelId !== after.channelId) await removeIfEmpty(guild, before.channelId);
    })().catch((err) => console.error('[tempvoice]', err.message));
  });
  // After a restart: clean up temp channels that emptied while the bot was offline (init runs once the bot is ready)
  {
    setTimeout(async () => {
      for (const gid of store.guildIds()) {
        const data = store.guild(gid).tempvoice;
        if (!data?.channels) continue;
        const guild = await client.guilds.fetch(gid).catch(() => null);
        if (!guild) continue;
        for (const cid of Object.keys(data.channels)) await removeIfEmpty(guild, cid).catch(() => {});
      }
    }, 10_000);
  }
}

async function onButton(i) {
  const data = tv(i.guildId);
  const info = data.channels[i.channelId];
  if (!info) return fail(i, 'This isn\'t a temporary voice channel anymore.');
  const action = i.customId.split(':')[1];
  const ch = i.channel;
  const isOwner = info.ownerId === i.user.id || i.member.permissions.has(P.ManageChannels);
  if (action === 'claim') {
    if (info.ownerId === i.user.id) return fail(i, 'You already own this channel.');
    if (ch.members?.has(info.ownerId)) return fail(i, `<@${info.ownerId}> is still here — only an empty owner seat can be claimed.`);
    if (!ch.members?.has(i.user.id)) return fail(i, 'Join the channel first.');
    await ch.permissionOverwrites.delete(info.ownerId).catch(() => {});
    await ch.permissionOverwrites.edit(i.user.id, { ViewChannel: true, Connect: true, Speak: true, Stream: true, MoveMembers: true, PrioritySpeaker: true }).catch(() => {});
    info.ownerId = i.user.id;
    store.save();
    await i.message.edit(controls(info.ownerId, info.locked)).catch(() => {});
    return ok(i, 'You own this channel now. 👑', '🔊 Temp voice');
  }
  if (!isOwner) return fail(i, `Only the owner (<@${info.ownerId}>) can do that.`);
  if (action === 'lock') {
    info.locked = !info.locked;
    store.save();
    await ch.permissionOverwrites.edit(i.guild.roles.everyone.id, { Connect: info.locked ? false : null }).catch(() => {});
    if (info.locked) for (const id of ch.members.keys()) await ch.permissionOverwrites.edit(id, { Connect: true }).catch(() => {}); // people inside can rejoin
    await i.update(controls(info.ownerId, info.locked));
    return;
  }
  if (action === 'rename' || action === 'limit') {
    const input = new TextInputBuilder().setCustomId('v').setStyle(TextInputStyle.Short).setRequired(true)
      .setMaxLength(action === 'rename' ? 100 : 2).setValue(action === 'rename' ? ch.name : String(ch.userLimit || 0));
    return i.showModal(new ModalBuilder().setCustomId(`tv:${action}`).setTitle(action === 'rename' ? 'Rename channel' : 'User limit')
      .addLabelComponents(new LabelBuilder().setLabel(action === 'rename' ? 'New name' : 'Max people (0 = no limit)').setTextInputComponent(input)));
  }
}

async function onModal(i) {
  const data = tv(i.guildId);
  const info = data.channels[i.channelId];
  if (!info) return fail(i, 'This isn\'t a temporary voice channel anymore.');
  if (info.ownerId !== i.user.id && !i.member.permissions.has(P.ManageChannels)) return fail(i, 'Only the owner can do that.');
  const v = i.fields.getTextInputValue('v').trim();
  // Answer first: Discord only allows 2 renames per 10 minutes, and a rate-limited rename can take minutes
  if (i.customId === 'tv:rename') {
    await ok(i, `Renaming to **${v.slice(0, 100)}**… (Discord allows 2 renames per 10 minutes, so it may take a moment.)`, '✏️ Rename');
    i.channel.setName(v.slice(0, 100)).catch(() => {});
    return;
  }
  const n = Math.max(0, Math.min(99, Number.parseInt(v, 10) || 0));
  await ok(i, n ? `Limit set to **${n}** people.` : 'No limit.', '👥 Limit');
  i.channel.setUserLimit(n).catch(() => {});
}

module.exports = { name: 'tempvoice', commands: [command], commandNames: ['tempvoice'], prefix: 'tv', onCommand, onButton, onModal, init };
