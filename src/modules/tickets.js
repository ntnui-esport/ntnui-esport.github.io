// ─── 2. Ticket system ───────────────────────────────────────
// Panel embed with one green button per ticket type. Clicking a button opens a
// short form, then creates a private channel only the member + staff (or only the
// board, for board-only types like Applications) can see. Staff can claim and
// close tickets; the board can verify members (gives the member role). A
// transcript is saved to a log channel when a ticket is closed.

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
  AttachmentBuilder,
} = require('discord.js');
const store = require('../store');
const { colors, tickets: cfg } = require('../config');
const { ok, fail, respond, chunk } = require('../util/embeds');
const { BANNER } = require('../util/brand');

const P = PermissionFlagsBits;
const typeById = (id) => cfg.types.find((t) => t.id === id) ?? cfg.types[0];
const pad = (n) => String(n).padStart(4, '0');
const membership = () => require('./membership');
/** With automatic checks on, the Membership Verification button checks NTNUI right away instead of opening a ticket. */
const autoVerify = (t) => t.id === 'verify' && membership().enabled();

function isBoard(member, settings) {
  if (member.permissions.has(P.Administrator)) return true;
  return Boolean(settings.adminRoleId && member.roles.cache.has(settings.adminRoleId));
}

function isStaff(member, settings, boardOnly) {
  if (isBoard(member, settings)) return true;
  return Boolean(!boardOnly && settings.staffRoleId && member.roles.cache.has(settings.staffRoleId));
}

// ── Panel ───────────────────────────────────────────────────
function panelMessage(guild) {
  const sections = cfg.types.filter((t) => !t.hidden).map((t) => `### ${t.emoji} ${t.label}\n${(autoVerify(t) && t.autoDescription) || t.description}`).join('\n\n');
  const embed = new EmbedBuilder()
    .setColor(colors.ticket)
    .setTitle(cfg.panelTitle)
    .setDescription(`${cfg.panelIntro}\n\n## Support Types:\n${sections}`)
    .setImage(BANNER)
    .setFooter({ text: cfg.panelFooter ?? `${guild.name} • Support`, iconURL: guild.iconURL() ?? undefined });

  const buttons = cfg.types.filter((t) => !t.hidden).map((t) =>
    new ButtonBuilder().setCustomId(`ticket:open:${t.id}`).setLabel(t.label).setEmoji(t.emoji).setStyle(ButtonStyle.Primary));
  const rows = chunk(buttons, 5).map((b) => new ActionRowBuilder().addComponents(b));
  return { embeds: [embed], components: rows };
}

// ── Inside-the-ticket message ───────────────────────────────
function answersOf(ticket) {
  // Older tickets stored a single "reason" string.
  return ticket.answers ?? [{ q: 'Reason', a: ticket.reason ?? '—' }];
}

function ticketEmbed(ticket, type) {
  let status = ticket.claimedBy ? `🟡 Claimed by <@${ticket.claimedBy}>` : '🟢 Open — waiting for staff';
  if (ticket.verifiedBy) status += `\n✅ Verified by <@${ticket.verifiedBy}>`;
  const e = new EmbedBuilder()
    .setColor(type.boardOnly ? colors.primary : colors.ticket)
    .setTitle(`${type.emoji} ${type.label} #${pad(ticket.number)}`)
    .setDescription(
      `Hey <@${ticket.ownerId}>, thanks for reaching out! 👋\n` +
      `A member of the ${type.boardOnly ? '**board**' : 'team'} will be with you shortly.\n\n` +
      'Please add any extra details or screenshots below while you wait.' +
      (type.boardOnly ? '\n\n🔒 *Only the board can see this ticket.*' : ''));
  for (const { q, a } of answersOf(ticket)) {
    e.addFields({ name: `📝 ${q}`.slice(0, 256), value: (a || '—').slice(0, 1024) });
  }
  e.addFields(
    { name: '👤 Opened by', value: `<@${ticket.ownerId}>`, inline: true },
    { name: '🕒 Opened', value: `<t:${Math.floor(ticket.openedAt / 1000)}:R>`, inline: true },
    { name: '📌 Status', value: status, inline: true },
  ).setFooter({ text: 'Staff: use the buttons below, or /ticket add to bring someone in' });
  return e;
}

function ticketButtons(ticket, type) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ticket:claim').setLabel(ticket.claimedBy ? 'Claimed' : 'Claim').setEmoji('🙋').setStyle(ButtonStyle.Primary).setDisabled(Boolean(ticket.claimedBy)),
  );
  if (type.verifyButton) {
    row.addComponents(new ButtonBuilder().setCustomId('ticket:verify').setLabel(ticket.verifiedBy ? 'Verified' : 'Verify member').setEmoji('✅').setStyle(ButtonStyle.Primary).setDisabled(Boolean(ticket.verifiedBy)));
  }
  row.addComponents(new ButtonBuilder().setCustomId('ticket:close').setLabel('Close').setEmoji('🔒').setStyle(ButtonStyle.Danger));
  return [row];
}

// ── Commands ────────────────────────────────────────────────
const setupCommand = new SlashCommandBuilder()
  .setName('ticketsetup')
  .setDescription('Set up the ticket system')
  .setDefaultMemberPermissions(P.ManageGuild)
  .addSubcommand((s) => s.setName('config').setDescription('Where tickets go and who can see them')
    .addChannelOption((o) => o.setName('category').setDescription('Category new ticket channels are created in').setRequired(true).addChannelTypes(ChannelType.GuildCategory))
    .addRoleOption((o) => o.setName('staff_role').setDescription('Staff / moderators (see normal tickets)').setRequired(true))
    .addRoleOption((o) => o.setName('board_role').setDescription('The board (sees ALL tickets incl. Applications, can verify members)').setRequired(true))
    .addRoleOption((o) => o.setName('member_role').setDescription('Role given by the "Verify member" button, e.g. @Team Member'))
    .addChannelOption((o) => o.setName('log_channel').setDescription('Where closed-ticket transcripts are saved').addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('panel').setDescription('Post the ticket panel')
    .addChannelOption((o) => o.setName('channel').setDescription('Channel to post in (default: here)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)));

const ticketCommand = new SlashCommandBuilder()
  .setName('ticket')
  .setDescription('Manage the ticket you are in')
  .addSubcommand((s) => s.setName('add').setDescription('Add someone to this ticket')
    .addUserOption((o) => o.setName('user').setDescription('Who to add').setRequired(true)))
  .addSubcommand((s) => s.setName('remove').setDescription('Remove someone from this ticket')
    .addUserOption((o) => o.setName('user').setDescription('Who to remove').setRequired(true)))
  .addSubcommand((s) => s.setName('close').setDescription('Close this ticket')
    .addStringOption((o) => o.setName('reason').setDescription('Why it is being closed').setMaxLength(500)))
  .addSubcommand((s) => s.setName('rename').setDescription('Rename this ticket channel')
    .addStringOption((o) => o.setName('name').setDescription('New name').setRequired(true).setMaxLength(90)));

async function onCommand(i) {
  const settings = store.guild(i.guildId).tickets;

  if (i.commandName === 'ticketsetup') {
    const sub = i.options.getSubcommand();
    if (sub === 'config') {
      settings.categoryId = i.options.getChannel('category', true).id;
      settings.staffRoleId = i.options.getRole('staff_role', true).id;
      settings.adminRoleId = i.options.getRole('board_role', true).id;
      const memberRole = i.options.getRole('member_role');
      if (memberRole) {
        if (!memberRole.editable) return fail(i, `I can't give out ${memberRole} — drag my role **above** it in Server Settings → Roles, then run this again.`);
        settings.memberRoleId = memberRole.id;
      }
      settings.logChannelId = i.options.getChannel('log_channel')?.id ?? null;
      store.save();
      return ok(i,
        `**Category:** <#${settings.categoryId}>\n**Staff:** <@&${settings.staffRoleId}>\n**Board:** <@&${settings.adminRoleId}>\n` +
        `**Member role (Verify button):** ${settings.memberRoleId ? `<@&${settings.memberRoleId}>` : '*not set*'}\n` +
        `**Transcripts:** ${settings.logChannelId ? `<#${settings.logChannelId}>` : '*not saved*'}\n\nNow run **/ticketsetup panel** in your support channel.`,
        '🎫 Tickets configured');
    }
    if (sub === 'panel') {
      const channel = i.options.getChannel('channel') ?? i.channel;
      await channel.send(panelMessage(i.guild));
      return ok(i, `Ticket panel posted in ${channel}.`);
    }
  }

  // /ticket …
  const ticket = settings.open[i.channelId];
  if (!ticket) return fail(i, 'This command only works inside a ticket channel.');
  const type = typeById(ticket.typeId);
  if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can do that.');
  const sub = i.options.getSubcommand();

  if (sub === 'add') {
    const user = i.options.getUser('user', true);
    await i.channel.permissionOverwrites.edit(user.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true });
    return respond(i, `${user} has been added to the ticket by ${i.user}.`, { title: '➕ User added', color: colors.success, ephemeral: false });
  }
  if (sub === 'remove') {
    const user = i.options.getUser('user', true);
    if (user.id === ticket.ownerId) return fail(i, "You can't remove the person who opened the ticket — close it instead.");
    await i.channel.permissionOverwrites.delete(user.id);
    return respond(i, `${user} has been removed from the ticket.`, { title: '➖ User removed', color: colors.warning, ephemeral: false });
  }
  if (sub === 'rename') {
    const name = i.options.getString('name', true).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    await i.channel.setName(name);
    return ok(i, `Channel renamed to **${name}**.`);
  }
  if (sub === 'close') {
    await i.reply({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('🔒 Closing ticket…')] });
    return closeTicket(i, i.options.getString('reason') ?? 'No reason given');
  }
}

// ── Buttons & modals ────────────────────────────────────────
async function onButton(i) {
  const [, action, arg] = i.customId.split(':');
  const settings = store.guild(i.guildId).tickets;

  if (action === 'open' || action === 'manual') { // manual = "Open a ticket instead" after an automatic check
    const type = cfg.types.find((t) => t.id === arg);
    if (!type) return fail(i, 'That ticket type no longer exists.');
    if (action === 'open' && autoVerify(type)) return membership().showVerify(i);
    if (!settings.categoryId) return fail(i, 'Tickets are not set up yet — an admin needs to run **/ticketsetup config**.');

    const mine = Object.entries(settings.open).filter(([, t]) => t.ownerId === i.user.id && t.typeId === type.id);
    if (mine.length >= cfg.maxOpenPerType) {
      return fail(i, `You already have an open ${type.label} ticket: <#${mine[0][0]}>`);
    }

    const modal = new ModalBuilder().setCustomId(`ticket:modal:${type.id}`).setTitle(type.label.slice(0, 45));
    (type.questions ?? [{ label: 'What do you need help with?', style: 'long' }]).slice(0, 5).forEach((q, idx) => {
      const input = new TextInputBuilder()
        .setCustomId(`q${idx}`)
        .setLabel(q.label.slice(0, 45))
        .setStyle(q.style === 'short' ? TextInputStyle.Short : TextInputStyle.Paragraph)
        .setRequired(q.required !== false)
        .setMaxLength(q.style === 'short' ? 200 : 1000);
      if (q.placeholder) input.setPlaceholder(q.placeholder.slice(0, 100));
      modal.addComponents(new ActionRowBuilder().addComponents(input));
    });
    return i.showModal(modal);
  }

  const ticket = settings.open[i.channelId];
  if (!ticket) return fail(i, 'This ticket no longer exists.');
  const type = typeById(ticket.typeId);

  if (action === 'claim') {
    if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can claim tickets.');
    ticket.claimedBy = i.user.id;
    store.save();
    await i.update({ embeds: [ticketEmbed(ticket, type)], components: ticketButtons(ticket, type) });
    return i.followUp({ embeds: [new EmbedBuilder().setColor(colors.primary).setDescription(`🙋 ${i.user} will be handling your ticket, <@${ticket.ownerId}>.`)] });
  }

  if (action === 'verify') {
    if (!isBoard(i.member, settings)) return fail(i, 'Only the board can verify members.');
    if (!settings.memberRoleId) return fail(i, 'No member role is set. Run **/ticketsetup config** and choose a `member_role`.');
    const role = i.guild.roles.cache.get(settings.memberRoleId);
    if (!role) return fail(i, 'The member role no longer exists. Pick a new one with **/ticketsetup config**.');
    if (!role.editable) return fail(i, `I can't give out ${role} — drag my role **above** it in Server Settings → Roles.`);
    const member = await i.guild.members.fetch(ticket.ownerId).catch(() => null);
    if (!member) return fail(i, 'The person who opened this ticket has left the server.');

    await member.roles.add(role, `Verified by ${i.user.tag} in ticket #${pad(ticket.number)}`);
    ticket.verifiedBy = i.user.id;
    store.save();
    await i.update({ embeds: [ticketEmbed(ticket, type)], components: ticketButtons(ticket, type) });
    await i.followUp({
      content: `<@${ticket.ownerId}>`,
      allowedMentions: { users: [ticket.ownerId] },
      embeds: [new EmbedBuilder().setColor(colors.success).setTitle('✅ Membership verified!')
        .setDescription(`Welcome aboard, <@${ticket.ownerId}>! You've been given the ${role} role by ${i.user}. 🎉\n\nThis ticket can be closed when you're all set.`)],
    });
    if (settings.logChannelId) {
      const log = await i.client.channels.fetch(settings.logChannelId).catch(() => null);
      await log?.send({ embeds: [new EmbedBuilder().setColor(colors.success).setDescription(`✅ <@${ticket.ownerId}> was given ${role} by ${i.user} (ticket #${pad(ticket.number)})`).setTimestamp()] }).catch(() => {});
    }
    return;
  }

  if (action === 'close') {
    if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can close tickets. Let us know here when your issue is sorted!');
    return respond(i, 'Are you sure you want to close this ticket? A transcript will be saved.', {
      title: '🔒 Close ticket?', color: colors.danger,
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket:confirmclose').setLabel('Yes, close it').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('ticket:cancelclose').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      )],
    });
  }

  if (action === 'cancelclose') {
    return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('Close cancelled.')], components: [] });
  }

  if (action === 'confirmclose') {
    if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can close tickets.');
    await i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('🔒 Closing ticket…')], components: [] });
    return closeTicket(i, 'Resolved');
  }
}

async function onModal(i) {
  const [, action, typeId] = i.customId.split(':');
  if (action !== 'modal') return;
  const type = cfg.types.find((t) => t.id === typeId);
  const settings = store.guild(i.guildId).tickets;
  if (!type || !settings.categoryId) return fail(i, 'Tickets are not set up correctly — please tell an admin.');

  const questions = (type.questions ?? [{ label: 'What do you need help with?' }]).slice(0, 5);
  const answers = questions.map((q, idx) => ({ q: q.label, a: i.fields.getTextInputValue(`q${idx}`)?.trim() || '—' }));
  return openTicket(i, type, answers);
}

/** Creates a ticket channel for i.user. Used by the panel and by other modules (e.g. inhouse reports). */
async function openTicket(i, type, answers) {
  const settings = store.guild(i.guildId).tickets;
  if (!settings.categoryId) return fail(i, 'Tickets are not set up yet — please tell an admin (`/ticketsetup config`).');
  if (!i.deferred && !i.replied) await i.deferReply({ flags: MessageFlags.Ephemeral });
  const number = ++settings.counter;
  const safeName = i.user.username.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'user';

  const viewer = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
  const overwrites = [
    { id: i.guild.roles.everyone.id, deny: [P.ViewChannel] },
    { id: i.user.id, allow: viewer },
    { id: i.client.user.id, allow: [...viewer, P.ManageChannels, P.ManageMessages] },
  ];
  if (settings.adminRoleId) overwrites.push({ id: settings.adminRoleId, allow: viewer });
  if (!type.boardOnly && settings.staffRoleId) overwrites.push({ id: settings.staffRoleId, allow: viewer });
  const inhouseStaff = store.guild(i.guildId).inhouse?.staffRoleId;
  if (type.inhouseStaff && inhouseStaff) overwrites.push({ id: inhouseStaff, allow: viewer });

  let channel;
  try {
    channel = await i.guild.channels.create({
      name: `${type.id}-${pad(number)}-${safeName}`,
      type: ChannelType.GuildText,
      parent: settings.categoryId,
      topic: `${type.label} opened by ${i.user.tag} (${i.user.id})`,
      permissionOverwrites: overwrites,
    });
  } catch (err) {
    settings.counter--;
    console.error('[tickets] create failed', err);
    return fail(i, "I couldn't create the ticket channel. Make sure I have **Manage Channels** and the category still exists.");
  }

  const ticket = { ownerId: i.user.id, typeId: type.id, number, answers, openedAt: Date.now(), claimedBy: null, verifiedBy: null };
  settings.open[channel.id] = ticket;
  store.save();

  const pingRole = type.boardOnly ? settings.adminRoleId : settings.staffRoleId;
  await channel.send({
    content: `${i.user}${pingRole ? ` <@&${pingRole}>` : ''}`,
    allowedMentions: { users: [i.user.id], roles: pingRole ? [pingRole] : [] },
    embeds: [ticketEmbed(ticket, type)],
    components: ticketButtons(ticket, type),
  });

  if (type.instructions) {
    const ins = type.instructions;
    await channel.send({
      embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(ins.title).setDescription(ins.description)],
      components: ins.button
        ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(ins.button.label).setURL(ins.button.url))]
        : [],
    });
  }

  return ok(i, `Your ticket has been created: ${channel}`, '🎫 Ticket opened');
}

// ── Closing + transcript ────────────────────────────────────
async function buildTranscript(channel) {
  const all = [];
  let before;
  while (all.length < 5000) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch?.size) break;
    all.push(...batch.values());
    before = batch.last().id;
  }
  all.reverse();
  const lines = all.map((m) => {
    const time = new Date(m.createdTimestamp).toISOString().replace('T', ' ').slice(0, 16);
    let text = m.content || '';
    for (const e of m.embeds) {
      text += `\n    [embed] ${e.title ?? ''} ${e.description ?? ''}`.trimEnd();
      for (const f of e.fields ?? []) text += `\n      ${f.name}: ${f.value}`;
    }
    for (const a of m.attachments.values()) text += `\n    [file] ${a.url}`;
    return `[${time} UTC] ${m.author.tag}: ${text}`;
  });
  return `Transcript of #${channel.name}\n${'='.repeat(50)}\n\n${lines.join('\n')}\n`;
}

async function closeTicket(i, reason) {
  const settings = store.guild(i.guildId).tickets;
  const channel = i.channel;
  const ticket = settings.open[channel.id];
  if (!ticket) return;
  const type = typeById(ticket.typeId);
  delete settings.open[channel.id];
  store.save();

  const transcript = await buildTranscript(channel);
  const file = () => new AttachmentBuilder(Buffer.from(transcript, 'utf8'), { name: `transcript-${channel.name}.txt` });
  const firstAnswer = answersOf(ticket)[0];
  const summary = new EmbedBuilder()
    .setColor(colors.danger)
    .setTitle(`🔒 ${type.label} #${pad(ticket.number)} closed`)
    .addFields(
      { name: 'Opened by', value: `<@${ticket.ownerId}>`, inline: true },
      { name: 'Closed by', value: `${i.user}`, inline: true },
      { name: 'Claimed by', value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : '—', inline: true },
      { name: 'Opened', value: `<t:${Math.floor(ticket.openedAt / 1000)}:f>`, inline: true },
      { name: 'Closed', value: `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: true },
      { name: 'Verified', value: ticket.verifiedBy ? `✅ by <@${ticket.verifiedBy}>` : '—', inline: true },
      { name: 'Close reason', value: reason.slice(0, 1024) },
      { name: firstAnswer.q.slice(0, 256), value: (firstAnswer.a || '—').slice(0, 1024) },
    )
    .setTimestamp();

  if (settings.logChannelId) {
    const log = await i.client.channels.fetch(settings.logChannelId).catch(() => null);
    await log?.send({ embeds: [summary], files: [file()] }).catch((e) => console.error('[tickets] log failed', e.message));
  }
  const owner = await i.client.users.fetch(ticket.ownerId).catch(() => null);
  await owner?.send({
    embeds: [EmbedBuilder.from(summary).setDescription(`Your ticket in **${i.guild.name}** has been closed. A copy of the conversation is attached.`)],
    files: [file()],
  }).catch(() => {}); // DMs closed — that's fine

  await channel.send({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription(`🔒 Ticket closed by ${i.user}. This channel will be deleted in **5 seconds**.`)] }).catch(() => {});
  setTimeout(() => channel.delete(`Ticket closed by ${i.user.tag}`).catch(() => {}), 5000);
}

// If someone deletes a ticket channel by hand, forget it.
function init(client) {
  client.on('channelDelete', (ch) => {
    if (!ch.guildId) return;
    const s = store.guild(ch.guildId).tickets;
    if (s.open[ch.id]) {
      delete s.open[ch.id];
      store.save();
    }
  });
}

module.exports = {
  name: 'tickets', commands: [setupCommand, ticketCommand], commandNames: ['ticketsetup', 'ticket'],
  prefix: 'ticket', onCommand, onButton, onModal, init, panelMessage, ticketEmbed, ticketButtons, openTicket,
};
