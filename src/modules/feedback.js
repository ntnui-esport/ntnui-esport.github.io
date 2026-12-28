// ─── Anonymous feedback ─────────────────────────────────────
// Members send feedback with /feedback or "Write Anonymously" on the support panel (tickets.js; one panel since 2.4).
// It's posted in a staff channel WITHOUT their name. Staff can:
//   • ↩️ Reply anonymously — the bot DMs the sender (staff still don't see who it is)
//   • ✅ Mark handled / reopen — case status, optionally tells the sender (still anonymous)
//   • 🚫 Block sender — stops that (still hidden) person from sending more
// The bot keeps the link "feedback #12 → sender" only so replies and blocks work,
// and forgets it after 30 days.

const {
  SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, StringSelectMenuBuilder, MessageFlags,
} = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail } = require('../util/embeds');

const KEEP_DAYS = 30;
const COOLDOWN_MS = 5 * 60_000;
const TOPICS = [
  { value: 'general', label: 'General', emoji: '💬' },
  { value: 'inhouse', label: 'Inhouses', emoji: '🎮' },
  { value: 'events', label: 'Events', emoji: '📅' },
  { value: 'staff', label: 'Staff / board', emoji: '🛡️' },
  { value: 'idea', label: 'Idea / suggestion', emoji: '💡' },
  { value: 'problem', label: 'Something wrong', emoji: '⚠️' },
];
const topicOf = (v) => TOPICS.find((t) => t.value === v) ?? TOPICS[0];

const fb = (gid) => {
  const d = (store.guild(gid).feedback ??= {});
  d.next ??= 1; d.items ??= {}; d.blocked ??= []; d.last ??= {};
  return d;
};
const isStaff = (i) => i.member?.permissions?.has?.(P.ManageGuild) || (fb(i.guildId).staffRoleId && i.member?.roles?.cache?.has?.(fb(i.guildId).staffRoleId));

const commands = [
  new SlashCommandBuilder().setName('feedback').setDescription('Send anonymous feedback to the board — your name is never shown'),
  new SlashCommandBuilder().setName('feedback-setup').setDescription('Set up anonymous feedback')
    .setDefaultMemberPermissions(P.ManageGuild)
    .addChannelOption((o) => o.setName('staff_channel').setDescription('Private channel where feedback is posted').addChannelTypes(ChannelType.GuildText).setRequired(true))
    .addRoleOption((o) => o.setName('staff_role').setDescription('Optional: role that can reply / block (admins always can)')),
];

function feedbackModal(test = false) {
  return new ModalBuilder().setCustomId(test ? 'fb:trysend' : 'fb:send').setTitle(test ? 'Test: Anonymous Feedback' : 'Anonymous Feedback').addLabelComponents(
    new LabelBuilder().setLabel('What is it about?').setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId('topic')
      .addOptions(TOPICS.map((t) => ({ label: t.label, value: t.value, emoji: t.emoji, default: t.value === 'general' })))),
    new LabelBuilder().setLabel('Your feedback').setDescription('The board does not see your name. Be honest, be kind.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMinLength(5).setMaxLength(1500).setRequired(true)),
  );
}

function staffCard(n, topic, text, state = {}) {
  const t = topicOf(topic);
  const e = new EmbedBuilder().setColor(state.blocked || state.resolved ? colors.muted : colors.primary)
    .setTitle(`📬 Anonymous feedback #${n}`)
    .setDescription(`${t.emoji} **${t.label}**\n\n${text}`)
    .setTimestamp();
  if (state.replies) e.addFields({ name: '↩️ Replies sent', value: String(state.replies), inline: true });
  if (state.blocked) e.addFields({ name: '🚫', value: 'Sender blocked', inline: true });
  e.addFields({ name: 'Status', value: state.resolved ? `✅ Handled by <@${state.resolvedBy}>${state.resolvedAt ? ` <t:${Math.floor(state.resolvedAt / 1000)}:R>` : ''}` : state.replies ? '↩️ Replied, still open' : '🆕 Open', inline: true });
  return {
    embeds: [e], allowedMentions: { parse: [] }, keepEmbeds: true,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`fb:reply:${n}`).setLabel('Reply anonymously').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`fb:done:${n}`).setLabel(state.resolved ? 'Reopen' : 'Mark Handled').setEmoji(state.resolved ? '↩️' : '✅').setStyle(state.resolved ? ButtonStyle.Secondary : ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`fb:block:${n}`).setLabel(state.blocked ? 'Unblock sender' : 'Block sender').setEmoji('🚫').setStyle(state.blocked ? ButtonStyle.Secondary : ButtonStyle.Danger),
    )],
  };
}

async function onCommand(i) {
  const d = fb(i.guildId);
  if (i.commandName === 'feedback') {
    if (!d.channelId) return fail(i, 'Anonymous feedback isn\'t set up yet. Ask an admin to run `/feedback-setup`.');
    return i.showModal(feedbackModal());
  }
  // /feedback-setup
  d.channelId = i.options.getChannel('staff_channel', true).id;
  d.staffRoleId = i.options.getRole('staff_role')?.id ?? d.staffRoleId ?? null;
  store.save();
  const T = require('./tickets');
  const shown = await T.refreshPanel(i.client, i.guildId); // the button appears on the support panel right away
  const where = shown === 'ok' ? '\n**Button:** on the support panel' : store.guild(i.guildId).tickets.panel?.messageId
    ? '\n⚠️ I couldn\'t update the support panel just now. Post it again (Board Panel → 🧰 Setup → Post the Support Panel).'
    : '\n**Button:** post the support panel to show it (Board Panel → 🧰 Setup → Post the Support Panel)';
  return ok(i, `**Feedback goes to:** <#${d.channelId}> (keep this channel private to the board)\n**Can reply / block:** admins${d.staffRoleId ? ` and <@&${d.staffRoleId}>` : ''}${where}\n\nMembers use **/feedback** or the button. The board never sees their names.`, '📬 Anonymous feedback is on');
}

async function onButton(i) {
  const [, action, arg] = i.customId.split(':');
  const d = fb(i.guildId);
  if (action === 'open') {
    if (!d.channelId) return fail(i, 'Anonymous feedback isn\'t set up yet.');
    return i.showModal(feedbackModal());
  }
  if (!isStaff(i) && !(action === 'try' && require('./board').isBoard(i))) return fail(i, 'Only the board can do that.');
  if (action === 'try') return i.showModal(feedbackModal(true)); // 🧪 the test panel (tickets.js testPanel)
  const item = d.items[arg];
  if (action === 'reply') {
    if (!item?.userId) return fail(i, `I no longer know who sent #${arg} (links are forgotten after ${KEEP_DAYS} days), so I can't reply.`);
    return i.showModal(new ModalBuilder().setCustomId(`fb:replysend:${arg}`).setTitle(`Reply to feedback #${arg}`).addLabelComponents(
      new LabelBuilder().setLabel('Your reply').setDescription('Sent by the bot as "the NTNUI E-Sport board". They still stay anonymous.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setMaxLength(1500).setRequired(true))));
  }
  if (action === 'done') {
    if (!item) return fail(i, `Feedback #${arg} is no longer stored.`);
    if (item.resolved) { delete item.resolved; delete item.resolvedBy; delete item.resolvedAt; } else Object.assign(item, { resolved: true, resolvedBy: i.user.id, resolvedAt: Date.now() });
    store.save();
    await i.update(staffCard(arg, item.topic, item.text ?? '*(text forgotten after 30 days)*', item)).catch(() => {});
    if (!item.resolved || !item.userId) return null;
    // Optional: let the (still anonymous) sender know it was handled
    return i.followUp({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`#${arg} is marked as handled. Want to let the sender know? They stay anonymous.`)],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`fb:tell:${arg}`).setLabel('Tell the Sender It Was Handled').setEmoji('📨').setStyle(ButtonStyle.Secondary))] }).catch(() => {});
  }
  if (action === 'tell') {
    if (!item?.userId) return fail(i, `I no longer know who sent #${arg}.`);
    if (item.told) return fail(i, `The sender of #${arg} was already told.`);
    item.told = true; store.save();
    const user = await i.client.users.fetch(item.userId).catch(() => null);
    const sent = await user?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`✅ Your feedback #${arg} was handled`)
      .setDescription('Thanks for telling us. The board has looked at your feedback and followed it up.\n\n-# You\'re still anonymous. To add something, send new feedback with /feedback.').setFooter({ text: i.guild?.name ?? 'NTNUI E-Sport' })] }).catch(() => null);
    if (!sent) { item.told = false; store.save(); }
    return i.update({ embeds: [new EmbedBuilder().setColor(sent ? colors.success : colors.muted).setDescription(sent ? `The sender of #${arg} was told it was handled. They're still anonymous.` : 'I couldn\'t DM them (DMs closed). They\'re still anonymous.')], components: [] }).catch(() => {});
  }
  if (action === 'block') {
    if (!item?.userId) return fail(i, `I no longer know who sent #${arg}, so I can't block them.`);
    const blocked = d.blocked.includes(item.userId);
    d.blocked = blocked ? d.blocked.filter((u) => u !== item.userId) : [...d.blocked, item.userId];
    item.blocked = !blocked;
    store.save();
    await i.update(staffCard(arg, item.topic, item.text ?? '*(text forgotten after 30 days)*', item)).catch(() => {});
    return i.followUp({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(blocked ? `The sender of #${arg} can send feedback again.` : `The sender of #${arg} can't send more feedback. They're still anonymous — press again to undo.`)], flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}

async function onModal(i) {
  const [, action, arg] = i.customId.split(':');
  const d = fb(i.guildId);
  if (action === 'trysend') { // 🧪 shows what the board would get; nothing is sent, counted or saved
    if (!isStaff(i) && !require('./board').isBoard(i)) return fail(i, 'Only the board can do that.');
    const card = staffCard('0', i.fields.getStringSelectValues?.('topic')?.[0] ?? 'general', i.fields.getTextInputValue('text').trim());
    return i.reply({ ...card, flags: MessageFlags.Ephemeral, content: '🧪 **Test.** This is the card the board would get. Nothing was sent or saved.',
      components: card.components.map((r) => { r.components.forEach((b) => b.setDisabled(true)); return r; }) });
  }
  if (action === 'send') {
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    if (d.blocked.includes(i.user.id)) return fail(i, 'You can\'t send anonymous feedback right now. Talk to a board member directly if something is wrong.');
    const wait = (d.last[i.user.id] ?? 0) + COOLDOWN_MS - Date.now();
    if (wait > 0) return fail(i, `Please wait ${Math.ceil(wait / 60_000)} more minute(s) before sending more feedback.`);
    const ch = await i.client.channels.fetch(d.channelId).catch(() => null);
    if (!ch) return fail(i, 'I can\'t find the feedback channel. Tell an admin to run `/feedback-setup` again.');
    const topic = i.fields.getStringSelectValues?.('topic')?.[0] ?? 'general';
    const text = i.fields.getTextInputValue('text').trim();
    const n = d.next++;
    const msg = await ch.send(staffCard(n, topic, text)).catch(() => null);
    if (!msg) { d.next--; return fail(i, 'I couldn\'t post your feedback. Please tell an admin.'); }
    d.items[n] = { userId: i.user.id, topic, text: text.slice(0, 1500), at: Date.now(), messageId: msg.id };
    d.last[i.user.id] = Date.now();
    store.save();
    return ok(i, `Thanks! Your feedback (#${n}) was sent to the board **anonymously**.\nIf they reply, you'll get a DM from me — make sure your DMs are open for this server.`, '📬 Feedback sent');
  }
  if (action === 'replysend') {
    if (!isStaff(i)) return fail(i, 'Only the board can do that.');
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    const item = d.items[arg];
    if (!item?.userId) return fail(i, 'I no longer know who sent that feedback.');
    const text = i.fields.getTextInputValue('text').trim();
    const user = await i.client.users.fetch(item.userId).catch(() => null);
    const sent = await user?.send({ embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`↩️ The board replied to your feedback #${arg}`)
      .setDescription(`> ${item.text.slice(0, 300).replace(/\n/g, '\n> ')}${item.text.length > 300 ? '…' : ''}\n\n${text}\n\n-# You're still anonymous to the board. To answer, send new feedback with /feedback.`)
      .setFooter({ text: i.guild?.name ?? 'NTNUI E-Sport' })] }).catch(() => null);
    if (!sent) return fail(i, 'I couldn\'t DM them — they probably have DMs closed. They\'re still anonymous.');
    item.replies = (item.replies ?? 0) + 1;
    store.save();
    const ch = await i.client.channels.fetch(d.channelId).catch(() => null);
    await ch?.messages.edit(item.messageId, staffCard(arg, item.topic, item.text, item)).catch(() => {});
    await ch?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`↩️ <@${i.user.id}> replied to **#${arg}**:\n${text.slice(0, 1000)}`)], allowedMentions: { parse: [] }, keepEmbeds: true }).catch(() => {});
    return ok(i, `Reply sent to the sender of #${arg}. They still don't know who you are either unless you said so.`, '↩️ Reply sent');
  }
}

function init(client) {
  // Forget who sent old feedback (and old cooldowns) every few hours
  setInterval(() => {
    const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
    for (const gid of store.guildIds()) {
      const d = store.guild(gid).feedback;
      if (!d?.items) continue;
      let changed = false;
      for (const item of Object.values(d.items)) if (item.userId && item.at < cutoff) { delete item.userId; delete item.text; changed = true; }
      for (const [u, t] of Object.entries(d.last ?? {})) if (t < Date.now() - COOLDOWN_MS) { delete d.last[u]; changed = true; }
      if (changed) store.save();
    }
  }, 6 * 3_600_000).unref?.();
}

module.exports = { name: 'feedback', isOn: (gid) => Boolean(store.guild(gid).feedback?.channelId), commands, commandNames: ['feedback', 'feedback-setup'], prefix: 'fb', onCommand, onButton, onModal, init };
