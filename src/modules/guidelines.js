// ─── 11. #guidelines post (Norwegian + English) ─────────────
// /guidelines post → posts the rules as embeds. Running it again UPDATES the
// same message, so edits to src/content/guidelines.js are easy to publish.

const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail } = require('../util/embeds');
const { BANNER } = require('../util/brand');
const content = require('../content/guidelines');

const gl = (gid) => (store.guild(gid).guidelines ??= { channelId: null, messageId: null, boardRoleId: null, supportChannelId: null });

function fill(text, g) {
  return text
    .replaceAll('{board}', g.boardRoleId ? `<@&${g.boardRoleId}>` : '**the Board**')
    .replaceAll('{support}', g.supportChannelId ? `<#${g.supportChannelId}>` : '**#support**');
}

function languageEmbed(lang, g, color) {
  const rules = lang.rules.map((r, n) => `**${n + 1}.** ${fill(r, g)}`).join('\n\n');
  const sections = lang.sections.map((s) => `### ${s.title}\n${fill(s.text, g)}`).join('\n');
  return new EmbedBuilder().setColor(color).setTitle(lang.title).setDescription(`${rules}\n${sections}`);
}

function message(g) {
  return {
    embeds: [
      new EmbedBuilder().setColor(colors.primary).setImage(BANNER)
        .setDescription('🇳🇴 Norsk versjon først — 🇬🇧 English version below.'),
      languageEmbed(content.norwegian, g, colors.primary),
      languageEmbed(content.english, g, colors.primary),
    ],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(content.linkLabel).setEmoji('🔗').setURL(content.NIF_URL),
    )],
    allowedMentions: { parse: [] },
  };
}

const command = new SlashCommandBuilder()
  .setName('guidelines')
  .setDescription('Post or update the server guidelines')
  .setDefaultMemberPermissions(P.ManageGuild)
  .addSubcommand((s) => s.setName('post').setDescription('Post the guidelines (or update the existing post)')
    .addChannelOption((o) => o.setName('channel').setDescription('Where (default: same channel as last time, or here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addRoleOption((o) => o.setName('board_role').setDescription('The board role mentioned in the rules, e.g. @The Board'))
    .addChannelOption((o) => o.setName('support_channel').setDescription('The support/ticket channel linked in the rules').addChannelTypes(ChannelType.GuildText))
    .addBooleanOption((o) => o.setName('new_message').setDescription('Post a NEW message instead of updating the old one')));

async function onCommand(i) {
  const g = gl(i.guildId);
  g.boardRoleId = i.options.getRole('board_role')?.id ?? g.boardRoleId;
  g.supportChannelId = i.options.getChannel('support_channel')?.id ?? g.supportChannelId;
  const target = i.options.getChannel('channel') ?? (g.channelId ? await i.client.channels.fetch(g.channelId).catch(() => null) : null) ?? i.channel;
  const payload = message(g);

  if (!i.options.getBoolean('new_message') && g.messageId && g.channelId === target.id) {
    const edited = await target.messages.edit(g.messageId, payload).catch(() => null);
    if (edited) {
      store.save();
      return ok(i, `Guidelines in ${target} updated. [Jump to post](${edited.url})`, '📜 Guidelines updated');
    }
  }
  const msg = await target.send(payload).catch((e) => { console.error('[guidelines]', e.message); return null; });
  if (!msg) return fail(i, `I can't post in ${target}.`);
  g.channelId = target.id;
  g.messageId = msg.id;
  store.save();
  const hint = !g.boardRoleId || !g.supportChannelId ? '\n\nTip: add `board_role` and `support_channel` so those become clickable.' : '';
  return ok(i, `Guidelines posted in ${target}. [Jump to post](${msg.url})${hint}`, '📜 Guidelines posted');
}

module.exports = { name: 'guidelines', commands: [command], commandNames: ['guidelines'], prefix: 'guidelines', onCommand, message };
