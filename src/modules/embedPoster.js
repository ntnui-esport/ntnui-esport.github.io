// ─── 4. Post (and edit) announcements as embeds ─────────────
// /embed post → pick channel/colour/image, then a pop-up form for title & text.
// /embed edit → change an embed the bot posted earlier.

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { colors } = require('../config');
const { ok, fail, parseColor, isUrl, rolePing } = require('../util/embeds');

// Options chosen in the slash command, waiting for the pop-up form to be submitted.
const pending = new Map();

const command = new SlashCommandBuilder()
  .setName('embed')
  .setDescription('Post or edit an embed message')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .addSubcommand((s) => s.setName('post').setDescription('Post a new embed (a form pops up for the text)')
    .addChannelOption((o) => o.setName('channel').setDescription('Where to post').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('color').setDescription('Hex colour, e.g. #ff8800'))
    .addStringOption((o) => o.setName('image').setDescription('Big image URL (bottom of the embed)'))
    .addStringOption((o) => o.setName('thumbnail').setDescription('Small image URL (top-right)'))
    .addRoleOption((o) => o.setName('ping_role').setDescription('Role to ping with the post'))
    .addStringOption((o) => o.setName('button_label').setDescription('Optional link button text').setMaxLength(80))
    .addStringOption((o) => o.setName('button_url').setDescription('Optional link button URL'))
    .addBooleanOption((o) => o.setName('timestamp').setDescription('Show the time in the footer?')))
  .addSubcommand((s) => s.setName('edit').setDescription('Edit an embed the bot posted')
    .addStringOption((o) => o.setName('message').setDescription('Message link or ID (right-click → Copy Message Link)').setRequired(true))
    .addChannelOption((o) => o.setName('channel').setDescription('Channel it is in (not needed if you paste a link)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('color').setDescription('New hex colour'))
    .addStringOption((o) => o.setName('image').setDescription('New big image URL ("none" to remove)')));

function modal(customId, heading, prefill = {}) {
  const input = (id, label, style, max, required, value) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(required);
    if (value) t.setValue(value.slice(0, max));
    return new ActionRowBuilder().addComponents(t);
  };
  return new ModalBuilder().setCustomId(customId).setTitle(heading).addComponents(
    input('title', 'Title', TextInputStyle.Short, 256, false, prefill.title),
    input('description', 'Text (supports **bold**, # headers, lists…)', TextInputStyle.Paragraph, 4000, true, prefill.description),
    input('author', 'Small line above the title (optional)', TextInputStyle.Short, 256, false, prefill.author),
    input('footer', 'Footer (optional)', TextInputStyle.Short, 2048, false, prefill.footer),
  );
}

async function onCommand(i) {
  const sub = i.options.getSubcommand();
  for (const key of ['image', 'thumbnail', 'button_url']) {
    const v = i.options.getString(key);
    if (v && v !== 'none' && !isUrl(v)) return fail(i, `\`${key}\` must be a full link starting with https://`);
  }

  if (sub === 'post') {
    const label = i.options.getString('button_label');
    const url = i.options.getString('button_url');
    if (Boolean(label) !== Boolean(url)) return fail(i, 'For a button you need both `button_label` and `button_url`.');
    pending.set(i.user.id, {
      channelId: i.options.getChannel('channel', true).id,
      color: parseColor(i.options.getString('color'), colors.primary),
      image: i.options.getString('image'),
      thumbnail: i.options.getString('thumbnail'),
      roleId: i.options.getRole('ping_role')?.id ?? null,
      button: label ? { label, url } : null,
      timestamp: i.options.getBoolean('timestamp') ?? false,
    });
    return i.showModal(modal('embed:post', 'New embed post'));
  }

  if (sub === 'edit') {
    const raw = i.options.getString('message', true).trim();
    const parts = raw.split('/');
    const messageId = parts.pop();
    const channelId = parts.length >= 2 ? parts.pop() : i.options.getChannel('channel')?.id ?? i.channelId;
    const channel = await i.client.channels.fetch(channelId).catch(() => null);
    const message = await channel?.messages.fetch(messageId).catch(() => null);
    if (!message) return fail(i, "I couldn't find that message. Paste the full message link (right-click → Copy Message Link).");
    if (message.author.id !== i.client.user.id || !message.embeds.length) return fail(i, 'I can only edit embeds that I posted.');
    const e = message.embeds[0];
    pending.set(i.user.id, {
      channelId, messageId,
      color: parseColor(i.options.getString('color'), null),
      image: i.options.getString('image'),
    });
    return i.showModal(modal('embed:edit', 'Edit embed', {
      title: e.title, description: e.description, author: e.author?.name, footer: e.footer?.text,
    }));
  }
}

function buildEmbed(i, base, opts) {
  const f = (id) => i.fields.getTextInputValue(id)?.trim() || null;
  const e = base ? EmbedBuilder.from(base) : new EmbedBuilder();
  e.setTitle(f('title')).setDescription(f('description'));
  e.setAuthor(f('author') ? { name: f('author') } : null);
  e.setFooter(f('footer') ? { text: f('footer') } : null);
  if (opts.color != null) e.setColor(opts.color);
  if (opts.image === 'none') e.setImage(null);
  else if (opts.image) e.setImage(opts.image);
  if (opts.thumbnail) e.setThumbnail(opts.thumbnail);
  if (opts.timestamp) e.setTimestamp();
  return e;
}

async function onModal(i) {
  const opts = pending.get(i.user.id);
  pending.delete(i.user.id);
  if (!opts) return fail(i, 'That form expired — please run the command again.');
  const channel = await i.client.channels.fetch(opts.channelId).catch(() => null);
  if (!channel) return fail(i, "I can't access that channel.");

  try {
    if (i.customId === 'embed:post') {
      const components = opts.button
        ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(opts.button.label).setURL(opts.button.url))]
        : [];
      const msg = await channel.send({ ...rolePing(i.guildId, opts.roleId), embeds: [buildEmbed(i, null, opts)], components, keepEmbeds: true });
      return ok(i, `Posted in ${channel} — [jump to message](${msg.url})`, '📣 Embed posted');
    }
    if (i.customId === 'embed:edit') {
      const message = await channel.messages.fetch(opts.messageId);
      await message.edit({ embeds: [buildEmbed(i, message.embeds[0], opts)], keepEmbeds: true });
      return ok(i, `[Message](${message.url}) updated.`, '✏️ Embed edited');
    }
  } catch (err) {
    console.error('[embed]', err);
    return fail(i, `Discord rejected the embed:\n\`${err.message}\``);
  }
}

module.exports = { name: 'embed', commands: [command], commandNames: ['embed'], prefix: 'embed', onCommand, onModal };
