// ─── 2. Ticket system ───────────────────────────────────────
// Panel embed with one green button per ticket type. Clicking a button opens a
// short form, then creates a private channel only the member + staff (or only the
// board, for board-only types like Applications) can see. Staff can claim and
// close tickets; the board can verify members (gives the member role). A
// transcript is saved to a log channel when a ticket is closed.

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
  AttachmentBuilder, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('../store');
const { colors, tickets: cfg } = require('../config');
const { ok, fail, respond, chunk } = require('../util/embeds');
const { bannerFor } = require('../util/brand');

const P = PermissionFlagsBits;
const CLOSE_REASONS = [['resolved', 'Resolved', '✅'], ['answered', 'Question answered', '💬'], ['noreply', 'No reply from the member', '⏳'], ['duplicate', 'Duplicate ticket', '📑'], ['other', 'Other (type a reason)', '✏️']];
/** Update the ticket card on the message the button is on (falls back to an ephemeral confirmation). */
async function updateCard(i, ticket, type) {
  return i.update({ embeds: [ticketEmbed(ticket, type)], components: ticketButtons(ticket, type) }).catch(() => i.deferUpdate?.().catch(() => {}));
}

// ── 2.0: the staff ticket inbox (Board Panel → Members & Support, and the Board Inbox) ──
const age = (ms) => { const h = Math.floor((Date.now() - ms) / 3_600_000); return h < 1 ? 'under 1 h' : h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`; };
function inboxScreen(gid, viewer, filter = 'all') {
  const settings = store.guild(gid).tickets ?? { open: {} };
  const all = Object.entries(settings.open ?? {}).map(([ch, t]) => ({ ch, ...t, type: typeById(t.typeId) }));
  const pick = { all: () => true, unclaimed: (t) => !t.claimedBy, waiting: (t) => t.waiting, mine: (t) => t.claimedBy === viewer }[filter] ?? (() => true);
  const list = all.filter(pick).sort((a, b) => Number(!!a.claimedBy) - Number(!!b.claimedBy) || (a.openedAt ?? 0) - (b.openedAt ?? 0));
  const lines = [];
  const unclaimed = all.filter((t) => !t.claimedBy).length;
  lines.push(all.length ? `**${all.length}** open · ${unclaimed ? `🟢 **${unclaimed} unclaimed**` : 'all claimed'} · ⏳ ${all.filter((t) => t.waiting).length} waiting on the member` : '✅ **No open tickets.**');
  if (all.length) lines.push('');
  for (const t of list.slice(0, 20)) {
    lines.push(`${t.claimedBy ? (t.waiting ? '⏳' : '🟡') : '🟢'} <#${t.ch}> · ${t.type.emoji} ${t.type.label} #${pad(t.number)} · <@${t.ownerId}> · open ${age(t.openedAt ?? Date.now())}${t.claimedBy ? ` · <@${t.claimedBy}>` : ' · **nobody yet**'}`);
  }
  if (list.length > 20) lines.push(`-# …and ${list.length - 20} more.`);
  if (all.length && !list.length) lines.push('Nothing matches this filter.');
  const btn = (f, label, emoji) => new ButtonBuilder().setCustomId(`bd:tickets:${f}`).setLabel(label).setEmoji(emoji).setStyle(filter === f ? ButtonStyle.Primary : ButtonStyle.Secondary);
  return { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [new EmbedBuilder().setColor(unclaimed ? colors.warning : colors.success).setTitle('🎫 Ticket Inbox').setDescription(lines.join('\n').slice(0, 4000))
      .setFooter({ text: 'Open a ticket channel to claim, take over, mark "waiting on member" or close it.' })],
    components: [new ActionRowBuilder().addComponents(btn('all', 'All', '📋'), btn('unclaimed', 'Unclaimed', '🟢'), btn('waiting', 'Waiting on Member', '⏳'), btn('mine', 'Mine', '🙋'))] };
}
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
    .setImage(bannerFor('support'))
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
  if (ticket.waiting) status += `\n⏳ Waiting for <@${ticket.ownerId}> to reply`;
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
  // 2.0: claim → unclaim or take over (reassign), "waiting on member", and closing asks for a resolution reason
  const row = new ActionRowBuilder();
  if (!ticket.claimedBy) row.addComponents(new ButtonBuilder().setCustomId('ticket:claim').setLabel('Claim').setEmoji('🙋').setStyle(ButtonStyle.Primary));
  else {
    row.addComponents(new ButtonBuilder().setCustomId('ticket:unclaim').setLabel('Unclaim').setEmoji('↩️').setStyle(ButtonStyle.Secondary));
    row.addComponents(new ButtonBuilder().setCustomId('ticket:claim').setLabel('Take Over').setEmoji('🙋').setStyle(ButtonStyle.Secondary));
  }
  row.addComponents(new ButtonBuilder().setCustomId('ticket:waiting').setLabel(ticket.waiting ? 'Member Replied' : 'Waiting on Member').setEmoji(ticket.waiting ? '💬' : '⏳').setStyle(ButtonStyle.Secondary));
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
      const Pn = require('./panels');
      // Same channel = refresh in place, another channel = move (2.0: never two ticket panels)
      const res = await Pn.placeMessage(i.client, () => store.guild(i.guildId).tickets.panel, channel, panelMessage(i.guild), { lockKey: `panel:${i.guildId}:tickets` });
      if (res.failed) return fail(i, Pn.placeText(res, channel));
      settings.panel = { channelId: channel.id, messageId: res.message.id, updatedAt: Date.now() };
      store.save();
      return ok(i, Pn.placeText(res, channel).replace('The panel', 'The ticket panel'));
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
    if (ticket.claimedBy === i.user.id) return fail(i, 'You already handle this ticket.');
    const before = ticket.claimedBy;
    ticket.claimedBy = i.user.id;
    ticket.claimedAt = Date.now();
    store.save();
    await updateCard(i, ticket, type);
    return i.followUp({ embeds: [new EmbedBuilder().setColor(colors.primary).setDescription(before ? `🙋 ${i.user} took over this ticket from <@${before}>.` : `🙋 ${i.user} will be handling your ticket, <@${ticket.ownerId}>.`)], allowedMentions: { parse: [] } });
  }
  if (action === 'unclaim') {
    if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can do that.');
    if (ticket.claimedBy !== i.user.id && !isBoard(i.member, settings)) return fail(i, `Only <@${ticket.claimedBy}> (or the board) can unclaim this. You can **Take Over** instead.`);
    ticket.claimedBy = null;
    store.save();
    await updateCard(i, ticket, type);
    return i.followUp({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`↩️ ${i.user} unclaimed this ticket. Another staff member will pick it up.`)], allowedMentions: { parse: [] } });
  }
  if (action === 'waiting') {
    const staff = isStaff(i.member, settings, type.boardOnly);
    if (!staff && !(ticket.waiting && i.user.id === ticket.ownerId)) return fail(i, 'Only staff can change this.');
    ticket.waiting = ticket.waiting ? null : Date.now();
    store.save();
    await updateCard(i, ticket, type);
    return null;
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
    return respond(i, 'Why is it being closed? The reason goes in the transcript and the DM to the member. A transcript is saved first; if that fails, the channel is kept.', {
      title: '🔒 Close ticket?', color: colors.danger,
      components: [
        new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('ticket:closewhy').setPlaceholder('Pick a reason to close').addOptions(
          CLOSE_REASONS.map(([value, label, emoji]) => ({ label, value, emoji })))),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:cancelclose').setLabel('Cancel').setStyle(ButtonStyle.Secondary)),
      ],
    });
  }
  if (action === 'closewhy') {
    if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can close tickets.');
    const v = i.values?.[0];
    if (v === 'other') {
      return i.showModal(new ModalBuilder().setCustomId('ticket:closeform').setTitle('Close ticket').addComponents(new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId('reason').setLabel('Reason').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true))));
    }
    const r = CLOSE_REASONS.find((x) => x[0] === v);
    await i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('🔒 Closing ticket…')], components: [] });
    return closeTicket(i, r?.[1] ?? 'Resolved');
  }

  if (action === 'archive') {
    if (!isStaff(i.member, settings, type.boardOnly)) return fail(i, 'Only staff can archive tickets.');
    return archiveTicket(i, settings, ticket);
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
  if (action === 'closeform') {
    const settings = store.guild(i.guildId).tickets;
    const ticket = settings.open[i.channelId];
    if (!ticket) return fail(i, 'This ticket no longer exists.');
    if (!isStaff(i.member, settings, typeById(ticket.typeId).boardOnly)) return fail(i, 'Only staff can close tickets.');
    await respond(i, '🔒 Closing ticket…', { color: colors.danger });
    return closeTicket(i, i.fields.getTextInputValue('reason')?.trim() || 'Other');
  }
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
// 2.1 rules: a ticket channel is only ever deleted when its COMPLETE transcript is saved in the log channel AND the
// "closed" state is saved to disk. A failed history fetch is retried and never mistaken for the start of the
// conversation; a conversation longer than the limit, a missing log channel or a failed upload keeps the channel (staff
// can then archive it: closed, member removed, nothing deleted). A channel that couldn't be deleted (missing
// permission, Discord down, or a restart during the 5-second countdown) is retried by the tick and reported.
const MAX_MESSAGES = 10_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** → { text, complete, count, problem } (complete = every message from the very first one is in the text) */
async function buildTranscript(channel, { tries = 3, pause = 1500 } = {}) {
  const all = [];
  let before;
  let complete = false;
  let problem = null;
  while (all.length < MAX_MESSAGES) {
    let batch = null;
    let lastErr = null;
    for (let t = 0; t < tries && !batch; t++) {
      batch = await channel.messages.fetch({ limit: 100, before }).catch((err) => { lastErr = err; return null; });
      if (!batch && t < tries - 1) await wait(pause * (t + 1));
    }
    if (!batch) { problem = `couldn't read the message history (${String(lastErr?.message ?? 'no answer from Discord').slice(0, 80)})`; break; }
    if (!batch.size) { complete = true; break; } // Discord said: nothing older. That's the real start.
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) { complete = true; break; }
  }
  if (!complete && !problem) problem = `the conversation is longer than ${MAX_MESSAGES} messages`;
  all.reverse();
  const lines = all.map((m) => {
    const time = new Date(m.createdTimestamp).toISOString().replace('T', ' ').slice(0, 16);
    let text = m.content || '';
    for (const e of m.embeds ?? []) {
      text += `\n    [embed] ${e.title ?? ''} ${e.description ?? ''}`.trimEnd();
      for (const f of e.fields ?? []) text += `\n      ${f.name}: ${f.value}`;
    }
    for (const a of m.attachments?.values?.() ?? []) text += `\n    [file] ${a.url}`;
    return `[${time} UTC] ${m.author?.tag ?? m.author?.username ?? '?'}: ${text}`;
  });
  const head = `Transcript of #${channel.name}\n${'='.repeat(50)}\n${complete ? '' : `⚠️ INCOMPLETE: ${problem}. Only the newest ${all.length} messages are below.\n`}\n`;
  return { text: `${head}${lines.join('\n')}\n`, complete, count: all.length, problem };
}

const closing = new Set();
async function closeTicket(i, reason) {
  const settings = store.guild(i.guildId).tickets;
  const channel = i.channel;
  const ticket = settings.open[channel.id];
  if (!ticket || closing.has(channel.id)) return; // two quick clicks close (and log) only once
  closing.add(channel.id);
  try { await closeNow(i, settings, channel, ticket, reason); } finally { closing.delete(channel.id); }
}
const keepButtons = () => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId('ticket:close').setLabel('Try Closing Again').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  new ButtonBuilder().setCustomId('ticket:archive').setLabel('Archive Instead (Keep the Channel)').setEmoji('🗄️').setStyle(ButtonStyle.Secondary))];
async function keepOpen(channel, why) {
  await channel.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('⚠️ Ticket Not Closed').setDescription(`${why}\n\nSo I kept this channel and nothing was deleted. Fix it and press **Try Closing Again**, or **Archive** the ticket: it's marked closed, the member loses access, and the channel stays as the record.`)], components: keepButtons() }).catch(() => {});
}
async function closeNow(i, settings, channel, ticket, reason) {
  const type = typeById(ticket.typeId);
  if (!settings.logChannelId) return keepOpen(channel, 'There is no transcript channel set (Board Panel → 🧰 Setup → Ticket Settings → log channel), so a transcript can\'t be saved.');
  const log = await i.client.channels.fetch(settings.logChannelId).catch(() => null);
  if (!log?.send) return keepOpen(channel, `I can't use the transcript channel <#${settings.logChannelId}> (deleted, or I'm missing View Channel / Send Messages / Attach Files there).`);
  const tr = await buildTranscript(channel);
  if (!tr.complete) return keepOpen(channel, `The transcript would be incomplete: ${tr.problem}.`);
  const file = () => new AttachmentBuilder(Buffer.from(tr.text, 'utf8'), { name: `transcript-${channel.name}.txt` });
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
      ...(firstAnswer ? [{ name: firstAnswer.q.slice(0, 256), value: (firstAnswer.a || '—').slice(0, 1024) }] : []),
      { name: 'Messages', value: String(tr.count), inline: true },
    )
    .setTimestamp();

  // 1. the transcript is saved BEFORE anything is deleted, and the upload is checked
  const sent = await log.send({ embeds: [summary], files: [file()] }).catch((e) => { console.warn('[tickets] transcript not saved', e.message); return null; });
  if (!sent || (sent.attachments && sent.attachments.size === 0)) return keepOpen(channel, `I couldn't save the transcript in <#${settings.logChannelId}> (I need View Channel, Send Messages and Attach Files there).`);
  // 2. the closed state must be on disk before the channel goes (a restart can then finish the deletion)
  const was = settings.open[channel.id];
  delete settings.open[channel.id];
  settings.closing ??= {};
  settings.closing[channel.id] = { number: ticket.number, at: Date.now() + 5000, by: i.user.id, logMessageId: sent.id, tries: 0 };
  try { store.persist('the closed ticket'); } catch (err) {
    settings.open[channel.id] = was; delete settings.closing[channel.id]; store.save();
    return keepOpen(channel, `The transcript is saved in <#${settings.logChannelId}>, but I couldn't save my own data (${err.message}).`);
  }
  const owner = await i.client.users.fetch(ticket.ownerId).catch(() => null);
  const dmOk = owner ? await owner.send({
    embeds: [EmbedBuilder.from(summary).setDescription(`Your ticket in **${i.guild.name}** has been closed. A copy of the conversation is attached.`)],
    files: [file()],
  }).then(() => true).catch(() => false) : false;
  if (!dmOk) await sent.edit({ embeds: [EmbedBuilder.from(summary).setFooter({ text: 'The member\'s DMs are closed: they did not get a copy.' })] }).catch(() => {});

  await channel.send({ embeds: [new EmbedBuilder().setColor(colors.danger).setDescription(`🔒 Ticket closed by ${i.user}. This channel will be deleted in **5 seconds**.`)] }).catch(() => {});
  setTimeout(() => finishDelete(i.client, i.guildId, channel.id).catch(() => {}), 5000);
}
/** Delete a closed ticket's channel (the transcript is already saved). Failures are kept and retried by the tick. */
async function finishDelete(client, gid, channelId) {
  const settings = store.guild(gid).tickets;
  const job = settings.closing?.[channelId];
  if (!job) return;
  const Dc = require('../util/dc');
  const oc = await Dc.fetchChannel(client, channelId);
  let done = oc.error === 'gone';
  let why = oc.error ?? null;
  if (oc.channel) {
    try { await oc.channel.delete(`Ticket #${pad(job.number)} closed (transcript saved)`); done = true; } catch (err) { done = Dc.isGone(err); why = Dc.kind(err); }
  }
  if (done) { delete settings.closing[channelId]; store.save(); return true; }
  job.tries = (job.tries ?? 0) + 1;
  job.at = Date.now() + Math.min(60 * 60_000, 60_000 * 2 ** job.tries);
  job.problem = why === 'denied' ? 'I\'m missing Manage Channels' : why === 'temporary' ? 'Discord didn\'t answer' : 'unknown problem';
  store.save();
  if (job.tries === 2 && oc.channel) await oc.channel.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription(`⚠️ This ticket is closed and its transcript is saved, but I couldn't delete the channel (${job.problem}). I'll keep trying; staff can also delete it by hand.`)] }).catch(() => {});
  if (job.tries === 3) require('../util/alerts').alert(client, { key: `ticket-del-${channelId}`, kind: 'warn', title: '🎫 A Closed Ticket Channel Wasn\'t Deleted', lines: [`Ticket #${pad(job.number)} (<#${channelId}>) is closed and its transcript is saved, but I can't delete the channel (${job.problem}). Delete it by hand, or give me **Manage Channels** in the ticket category.`] }).catch(() => {});
  return false;
}
/** Archive: closed, the member loses access, the channel stays as the record (when a transcript can't be saved). */
async function archiveTicket(i, settings, ticket) {
  const ch = i.channel;
  const errors = [];
  await ch.permissionOverwrites?.edit?.(ticket.ownerId, { ViewChannel: false, SendMessages: false }).catch((e) => errors.push(`member access (${e.code ?? e.message})`));
  await ch.setName?.(`closed-${pad(ticket.number)}`).catch(() => {});
  const was = settings.open[ch.id];
  delete settings.open[ch.id];
  settings.archived ??= {};
  settings.archived[ch.id] = { number: ticket.number, ownerId: ticket.ownerId, typeId: ticket.typeId, at: Date.now(), by: i.user.id };
  try { store.persist('the archived ticket'); } catch (err) { settings.open[ch.id] = was; delete settings.archived[ch.id]; store.save(); return fail(i, `Not archived: ${err.message}.`); }
  if (settings.logChannelId) {
    const log = await i.client.channels.fetch(settings.logChannelId).catch(() => null);
    await log?.send({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription(`🗄️ Ticket #${pad(ticket.number)} (<@${ticket.ownerId}>) was archived by ${i.user} without a transcript upload. The channel <#${ch.id}> is kept as the record.`).setTimestamp()] }).catch(() => {});
  }
  return respond(i, `🗄️ Archived. The ticket is closed${errors.length ? `, but I couldn't remove the member's access (${errors.join(', ')}): do it by hand` : ' and the member can no longer see it'}. Nothing was deleted: this channel is the record. Delete it by hand when you no longer need it.`, { title: '🗄️ Ticket Archived', color: colors.muted });
}
let lastSweep = 0;
async function tick(client) {
  if (Date.now() - lastSweep < 60_000) return;
  lastSweep = Date.now();
  for (const gid of store.guildIds()) {
    const jobs = store.guild(gid).tickets?.closing ?? {};
    for (const [cid, job] of Object.entries(jobs)) if (Date.now() >= (job.at ?? 0)) await finishDelete(client, gid, cid).catch(() => {});
  }
}

// If someone deletes a ticket channel by hand, forget it.
function init(client) {
  client.on('channelDelete', (ch) => {
    if (!ch.guildId) return;
    const s = store.guild(ch.guildId).tickets;
    if (s.open[ch.id] || s.closing?.[ch.id] || s.archived?.[ch.id]) {
      delete s.open[ch.id];
      if (s.closing) delete s.closing[ch.id];
      if (s.archived) delete s.archived[ch.id];
      store.save();
    }
  });
}

module.exports = {
  name: 'tickets', commands: [setupCommand, ticketCommand], commandNames: ['ticketsetup', 'ticket'],
  prefix: 'ticket', onCommand, onButton, onModal, init, tick, panelMessage, buildTranscript, finishDelete, ticketEmbed, ticketButtons, openTicket, inboxScreen, CLOSE_REASONS,
};
