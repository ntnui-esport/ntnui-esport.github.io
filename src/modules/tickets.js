// ─── 2. Ticket system ───────────────────────────────────────
// The public support panel has one button per ticket type, plus anonymous feedback
// (feedback.js) in the same message. Clicking a ticket button opens a
// short form, then creates a private channel only the member + staff (or only the
// board, for board-only types like Applications) can see. Staff can claim and
// close tickets; the board can verify members (gives the member role). A
// transcript is saved to a log channel when a ticket is closed.

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
  AttachmentBuilder, StringSelectMenuBuilder, ContainerBuilder, SectionBuilder, TextDisplayBuilder, SeparatorBuilder,
  SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const store = require('../store');
const { colors, tickets: cfg } = require('../config');
const { ok, fail, respond } = require('../util/embeds');
const { ownBanner } = require('../util/brand');
const { emoji, custom, synced } = require('../util/emojis');
const { withLock } = require('../util/lock');
const Dc = require('../util/dc');

const P = PermissionFlagsBits;
const CLOSE_REASONS = [['resolved', 'Resolved', '✅'], ['answered', 'Question answered', '💬'], ['noreply', 'No reply from the member', '⏳'], ['duplicate', 'Duplicate ticket', '📑'], ['other', 'Other (type a reason)', '✏️']];
/** Update the ticket card on the message the button is on (falls back to an ephemeral confirmation). */
async function updateCard(i, ticket, type) {
  return i.update(ticketCard(ticket, type)).catch(() => i.deferUpdate?.().catch(() => {}));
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
const Pn = () => require('./panels');
const feedbackOn = (gid) => require('./feedback').isOn(gid);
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

// ── The public support panel (2.4) ──────────────────────────
// One message, two boxes: tickets (a line and a button per type) and anonymous feedback (only when it's set up).
const LOOK = 1; // raise this when the layout below changes: posted panels then update themselves after a restart
const icon = (name, fallback) => (name ? emoji(name, fallback) : fallback);
function panelMessage(guild, { test = false } = {}) {
  const gid = guild.id;
  const box = (accent, kind, alt) => {
    const c = new ContainerBuilder().setAccentColor(accent);
    const picture = ownBanner(kind);
    if (picture) c.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(picture).setDescription(alt)));
    return c;
  };
  const text = (content) => new TextDisplayBuilder().setContent(content);
  const line = (content, id, label, style) => new SectionBuilder().addTextDisplayComponents(text(content))
    .setButtonAccessory(new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style));

  const help = box(colors.support, 'support', 'How can we help?')
    .addTextDisplayComponents(text(`## 🎫 ${cfg.panelTitle}\n${cfg.panelIntro}`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  for (const t of cfg.types.filter((x) => !x.hidden)) {
    help.addSectionComponents(line(`### ${icon(t.icon, t.emoji)} ${t.panelLabel ?? t.label}\n${(autoVerify(t) && t.autoShort) || t.short}`,
      `ticket:${test ? 'try' : 'open'}:${t.id}`, t.button, ButtonStyle.Primary));
  }
  help.addTextDisplayComponents(text(`-# ${cfg.panelFooter}`));

  const boxes = [help];
  if (feedbackOn(gid)) {
    boxes.push(box(colors.feedback, 'feedback', 'Speak freely, no name attached')
      .addTextDisplayComponents(text(`### ${icon('sup_anon', '📬')} ${cfg.feedbackTitle}\n${cfg.feedbackText}\n-# ${cfg.feedbackNote}`))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(test ? 'fb:try' : 'fb:open').setLabel(cfg.feedbackButton).setEmoji('✉️').setStyle(ButtonStyle.Secondary))));
  }
  return { components: boxes, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** Everything that changes how the panel looks. A posted panel remembers this; when it differs, tick() updates it. */
const lookOf = (gid) => [LOOK, feedbackOn(gid) ? 'fb' : '-', membership().enabled() ? 'auto' : '-', custom.sup_general ? 'icons' : '-'].join('|');
/** Up to date? A panel that already has our icons isn't downgraded because Discord didn't give us the icon list this time. */
const upToDate = (gid, look) => look === lookOf(gid) || (!custom.sup_general && look === lookOf(gid).replace(/-$/, 'icons'));

/** Post, move or refresh the support panel (never two). The old separate feedback panel is removed once this one shows feedback. */
async function placePanel(client, guild, channel) {
  const res = await Pn().placeMessage(client, () => store.guild(guild.id).tickets.panel, channel, panelMessage(guild), { lockKey: `panel:${guild.id}:tickets` });
  if (res.failed) return res;
  store.guild(guild.id).tickets.panel = { channelId: channel.id, messageId: res.message.id, updatedAt: Date.now(), look: lookOf(guild.id) };
  store.save();
  res.feedbackPanel = await retireFeedbackPanel(client, guild.id);
  return res;
}

/** Update the posted panel in place; never posts a new one. → 'ok' | 'none' | 'later' (Discord didn't answer) | 'broken' */
async function refreshPanel(client, gid) {
  const state = await withLock(`panel:${gid}:tickets`, async () => {
    const p = store.guild(gid).tickets.panel;
    if (!p?.messageId) return 'none';
    const look = lookOf(gid);
    const broken = (reason) => { p.broken = { at: Date.now(), reason }; p.look = look; store.save(); return 'broken'; }; // shown in the Panel Directory
    const oc = await Dc.fetchChannel(client, p.channelId);
    if (!oc.channel) return oc.error === 'temporary' ? 'later' : broken(oc.error === 'gone' ? 'channel deleted' : 'no access to the channel');
    try { await oc.channel.messages.edit(p.messageId, panelMessage({ id: gid })); } catch (err) {
      if (Dc.kind(err) === 'temporary') return 'later';
      return broken(Dc.isGone(err) ? 'message deleted' : Dc.isDenied(err) ? 'no permission to edit it' : 'can\'t be edited (post it again)');
    }
    Object.assign(p, { updatedAt: Date.now(), look });
    delete p.broken;
    store.save();
    return 'ok';
  });
  if (state === 'ok') await retireFeedbackPanel(client, gid);
  return state;
}

/** Before 2.4 anonymous feedback had its own message. Remove it, but only when the support panel shows the button. */
async function retireFeedbackPanel(client, gid) {
  if (!feedbackOn(gid) || !store.guild(gid).feedback?.panel?.messageId) return null;
  return withLock(`panel:${gid}:feedback`, async () => {
    const d = store.guild(gid).feedback;
    const old = d.panel;
    if (!old?.messageId) return null;
    const oc = await Dc.fetchChannel(client, old.channelId);
    let done = oc.error === 'gone';
    if (oc.channel) { try { await oc.channel.messages.delete(old.messageId); done = true; } catch (err) { done = Dc.isGone(err); } }
    if (!done) Pn().addStale(gid, { channelId: old.channelId, messageId: old.messageId, name: 'feedback' }); // retried every hour
    delete d.panel;
    store.save();
    return done ? 'removed' : 'left';
  });
}

/** 🧪 Test mode: the panel as members see it, privately. Its buttons open the real forms, but nothing is created or sent. */
function testPanel(guild) {
  const p = panelMessage(guild, { test: true });
  const note = `🧪 **Test the support panel.** Only you see this. Try every button: no ticket is made, nobody is pinged and nothing is saved.${feedbackOn(guild.id) ? '' : '\n-# Anonymous feedback is not set up, so it isn\'t shown (🧰 Setup → Set Up Anonymous Feedback).'}`;
  return { ...p, components: [new TextDisplayBuilder().setContent(note), ...p.components], flags: p.flags | MessageFlags.Ephemeral };
}
function ticketForm(type, test = false) {
  const modal = new ModalBuilder().setCustomId(`ticket:${test ? 'trymodal' : 'modal'}:${type.id}`).setTitle(`${test ? 'Test: ' : ''}${type.label}`.slice(0, 45));
  questionsOf(type).forEach((q, idx) => {
    const input = new TextInputBuilder()
      .setCustomId(`q${idx}`)
      .setLabel(q.label.slice(0, 45))
      .setStyle(q.style === 'short' ? TextInputStyle.Short : TextInputStyle.Paragraph)
      .setRequired(q.required !== false)
      .setMaxLength(q.style === 'short' ? 200 : 1000);
    if (q.placeholder) input.setPlaceholder(q.placeholder.slice(0, 100));
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  });
  return modal;
}
const questionsOf = (type) => (type.questions?.length ? type.questions : [{ label: 'What do you need help with?', style: 'long' }]).slice(0, 5);
const answersFrom = (i, type) => questionsOf(type).map((q, idx) => ({ q: q.label, a: i.fields.getTextInputValue(`q${idx}`)?.trim() || '—' }));

// ── Inside-the-ticket message ───────────────────────────────
function answersOf(ticket) {
  // Older tickets stored a single "reason" string.
  return ticket.answers ?? [{ q: 'Reason', a: ticket.reason ?? '—' }];
}

/** The first message in a ticket: the type's header picture, the answers, the status and the staff buttons. */
const ticketCard = (ticket, type) => ({ embeds: [ticketEmbed(ticket, type)], components: ticketButtons(ticket, type), bannerTop: true });
function ticketEmbed(ticket, type) {
  let status = ticket.claimedBy ? `🟡 Claimed by <@${ticket.claimedBy}>` : '🟢 Open — waiting for staff';
  if (ticket.waiting) status += `\n⏳ Waiting for <@${ticket.ownerId}> to reply`;
  if (ticket.verifiedBy) status += `\n✅ Verified by <@${ticket.verifiedBy}>`;
  const e = new EmbedBuilder()
    .setColor(type.boardOnly ? colors.primary : colors.ticket)
    .setTitle(`${type.emoji} ${type.label} #${pad(ticket.number)}`)
    .setDescription(
      `Hey <@${ticket.ownerId}>, thanks for reaching out! 👋 ${type.boardOnly ? 'The **board**' : 'Someone from the team'} will reply here.\n` +
      'Add more details or screenshots below while you wait.' +
      (type.boardOnly ? '\n\n🔒 *Only you and the board can see this ticket.*' : ''));
  const picture = ownBanner(`ticket-${type.id}`);
  if (picture) e.setImage(picture).setThumbnail('attachment://plain'); // the header replaces the logo in the corner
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
  .addSubcommand((s) => s.setName('panel').setDescription('Post the support panel (tickets + anonymous feedback)')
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
        `**Transcripts:** ${settings.logChannelId ? `<#${settings.logChannelId}>` : '*not saved*'}\n\nNext: **Post the Support Panel** in your support channel.`,
        '🎫 Tickets configured');
    }
    if (sub === 'panel') {
      const channel = i.options.getChannel('channel') ?? i.channel;
      // Same channel = refresh in place, another channel = move (never two support panels)
      const res = await placePanel(i.client, i.guild, channel);
      if (res.failed) return fail(i, Pn().placeText(res, channel));
      return ok(i, [Pn().placeText(res, channel).replace('The panel', 'The support panel'),
        res.feedbackPanel === 'removed' ? 'The old separate feedback panel was removed: anonymous feedback is on this panel now.' : null,
        res.feedbackPanel === 'left' ? '⚠️ I couldn\'t remove the old separate feedback panel. I\'ll keep trying, or delete it by hand.' : null,
        feedbackOn(i.guildId) ? null : '-# Anonymous feedback isn\'t set up, so it isn\'t shown yet (🧰 Setup → Set Up Anonymous Feedback).'].filter(Boolean).join('\n'));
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

  if (action === 'test' || action === 'try') { // 🧪 Board Panel → Setup → Test the Support Panel
    if (!require('./board').isBoard(i)) return fail(i, 'Only the board can test the support panel.');
    if (action === 'test') return i.reply(testPanel(i.guild));
    const type = cfg.types.find((t) => t.id === arg);
    return type ? i.showModal(ticketForm(type, true)) : fail(i, 'That ticket type no longer exists.');
  }

  if (action === 'open' || action === 'manual') { // manual = "Open a ticket instead" after an automatic check
    const type = cfg.types.find((t) => t.id === arg);
    if (!type) return fail(i, 'That ticket type no longer exists.');
    if (action === 'open' && autoVerify(type)) return membership().showVerify(i);
    if (!settings.categoryId) return fail(i, 'Tickets are not set up yet — an admin needs to run **/ticketsetup config**.');

    const mine = Object.entries(settings.open).filter(([, t]) => t.ownerId === i.user.id && t.typeId === type.id);
    if (mine.length >= cfg.maxOpenPerType) {
      return fail(i, `You already have an open ${type.label} ticket: <#${mine[0][0]}>`);
    }

    return i.showModal(ticketForm(type));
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
    await i.update(ticketCard(ticket, type));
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
  const type = cfg.types.find((t) => t.id === typeId);
  if (action === 'trymodal') { // 🧪 what the ticket would look like
    if (!type || !require('./board').isBoard(i)) return fail(i, 'Only the board can test the support panel.');
    const card = ticketCard({ ownerId: i.user.id, typeId, number: 0, answers: answersFrom(i, type), openedAt: Date.now(), claimedBy: null, verifiedBy: null }, type);
    card.components.forEach((r) => r.components.forEach((b) => b.setDisabled(true)));
    const seen = type.boardOnly ? 'you and the board' : 'you, the staff role and the board';
    return i.reply({ ...card, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
      content: `🧪 **Test.** A real ticket would open a private channel for ${seen}, starting with this message. Nothing was created and nobody was pinged.` });
  }
  if (action !== 'modal') return;
  const settings = store.guild(i.guildId).tickets;
  if (!type || !settings.categoryId) return fail(i, 'Tickets are not set up correctly — please tell an admin.');
  return openTicket(i, type, answersFrom(i, type));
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
    ...ticketCard(ticket, type),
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
    // A new layout after an update, or feedback / automatic checks switched on or off: the posted panel follows by itself
    const panel = store.guild(gid).tickets?.panel;
    if (synced() && panel?.messageId && !upToDate(gid, panel.look)) await refreshPanel(client, gid).catch((err) => console.warn('[tickets] panel refresh failed', err.message));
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
  prefix: 'ticket', onCommand, onButton, onModal, init, tick, panelMessage, placePanel, refreshPanel, testPanel, buildTranscript, finishDelete, ticketEmbed, ticketButtons, openTicket, inboxScreen, CLOSE_REASONS,
};
