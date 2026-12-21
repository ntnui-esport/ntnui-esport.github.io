// ─── 6. EVOLLEY sign-ups (weekly) ───────────────────────────
// Posts a live sign-up board: players tap "I'm in" / "Maybe" / "Can't make it",
// the embed updates instantly with names, a progress bar and a waitlist.
// When someone drops out, the first person on the waitlist is moved up and pinged.
// Everyone who's "in" gets pinged shortly before the game.
// Weekly boards automatically post next week's board after each game — or, with post_at,
// at a fixed day and time every week (e.g. every Monday 12:00).

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
} = require('discord.js');
const store = require('../store');
const { colors, volleyball: cfg } = require('../config');
const { ok, fail, isUrl, rolePing } = require('../util/embeds');
const { parseWhen, ts, TZ, addInterval } = require('../util/time');
const { bannerFor } = require('../util/brand');
const { DateTime } = require('luxon');

const HOUR = 3_600_000;
const FINISH_MS = (cfg.finishedAfterHours ?? 3) * HOUR;

function progressBar(n, max, size = 12) {
  const filled = Math.min(size, Math.round((n / max) * size));
  return '🟪'.repeat(filled) + '⬛'.repeat(size - filled);
}

function list(ids, numbered) {
  if (!ids.length) return '*nobody yet*';
  const lines = ids.map((id, idx) => (numbered ? `\`${String(idx + 1).padStart(2, ' ')}\` <@${id}>` : `<@${id}>`));
  const text = lines.join('\n');
  return text.length > 1024 ? `${lines.slice(0, 30).join('\n')}\n…and ${lines.length - 30} more` : text;
}

function status(game) {
  if (game.cancelled) return { text: '🚫 **This week\'s session is cancelled.**', color: colors.danger };
  if (game.finished) return { text: '🏁 **This session has been played — GG everyone!**', color: colors.muted };
  if (game.locked) return { text: '🔒 **Sign-ups are closed.**', color: colors.muted };
  if (game.in.length >= game.spots) return { text: '🔴 **FULL!** Tap *Join waitlist* to get in line.', color: colors.danger };
  const left = game.spots - game.in.length;
  if (left <= 2) return { text: `🟡 **Only ${left} spot${left > 1 ? 's' : ''} left — be quick!**`, color: colors.warning };
  return { text: '🟢 **Sign-ups are open — tap a button below!**', color: colors.volleyball };
}

function render(game) {
  const st = status(game);
  const notes = game.notes ?? cfg.defaultNotes;
  const desc = [
    notes ? `> ${notes.replace(/\n/g, '\n> ')}` : null,
    '',
    `**📅 When:** ${ts(game.start, 'F')} • ${ts(game.start, 'R')}`,
    `**📍 Where:** ${game.location}`,
    `**🎯 Spots:** ${Math.min(game.in.length, game.spots)} / ${game.spots}`,
    progressBar(game.in.length, game.spots),
    '',
    st.text,
  ].filter((l) => l !== null).join('\n');

  const embed = new EmbedBuilder()
    .setColor(st.color)
    .setAuthor({ name: game.repeat ? '🏐  WEEKLY SIGN-UPS  🏐' : '🏐  SIGN-UPS  🏐' })
    .setTitle(`🏐 ${game.title} 🏐`)
    .setDescription(desc)
    .addFields(
      { name: `✅ In (${game.in.length})`, value: list(game.in, true), inline: true },
      { name: `🤔 Maybe (${game.maybe.length})`, value: list(game.maybe), inline: true },
      { name: `❌ Can't (${game.out.length})`, value: list(game.out), inline: true },
    )
    .setFooter({ text: `Hosted by ${game.hostName}${game.repeat ? ' • 🔁 New board every week' : ''} • Tap again to remove yourself` })
    .setTimestamp(game.start);
  if (game.waitlist.length) embed.addFields({ name: `⏳ Waitlist (${game.waitlist.length})`, value: list(game.waitlist, true) });
  if (cfg.thumbnail) embed.setThumbnail(cfg.thumbnail);
  embed.setImage(game.image || bannerFor('evolley'));

  const closed = game.locked || game.finished || game.cancelled;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('vb:in').setLabel(game.in.length >= game.spots ? 'Join waitlist' : "I'm in!").setEmoji('🏐').setStyle(ButtonStyle.Primary).setDisabled(closed),
    new ButtonBuilder().setCustomId('vb:maybe').setLabel('Maybe').setEmoji('🤔').setStyle(ButtonStyle.Primary).setDisabled(closed),
    new ButtonBuilder().setCustomId('vb:out').setLabel("Can't make it").setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(closed),
    new ButtonBuilder().setCustomId('vb:lock').setLabel(game.locked ? 'Reopen' : 'Lock').setEmoji(game.locked ? '🔓' : '🔒').setStyle(ButtonStyle.Primary).setDisabled(Boolean(game.finished || game.cancelled)),
  );
  return { embeds: [embed], components: [row] };
}

// ── Commands ────────────────────────────────────────────────
const boardIdOption = (o) => o.setName('board').setDescription('Message link or ID of the sign-up board (see /volleyball list)').setRequired(true);

const command = new SlashCommandBuilder()
  .setName('volleyball')
  .setDescription('EVOLLEY sign-ups')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
  .addSubcommand((s) => s.setName('create').setDescription('Post a volleyball sign-up board')
    .addChannelOption((o) => o.setName('channel').setDescription('Where to post').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('when').setDescription('When the SESSION starts, e.g. 2026-11-21 20:00').setRequired(true))
    .addStringOption((o) => o.setName('location').setDescription('Where you play').setRequired(true).setMaxLength(200))
    .addStringOption((o) => o.setName('post_at').setDescription('When the BOARD goes up, e.g. 2026-11-18 20:00 (empty = now). Weekly: same time each week'))
    .addBooleanOption((o) => o.setName('weekly').setDescription(`Post a new board every week automatically? (default ${cfg.repeatWeeklyByDefault ? 'yes' : 'no'})`))
    .addIntegerOption((o) => o.setName('spots').setDescription(`Max players (default ${cfg.defaultSpots})`).setMinValue(2).setMaxValue(60))
    .addRoleOption((o) => o.setName('ping_role').setDescription('Role to ping (pick @everyone to ping everyone)'))
    .addStringOption((o) => o.setName('title').setDescription(`Headline (default "${cfg.defaultTitle}")`).setMaxLength(100))
    .addStringOption((o) => o.setName('notes').setDescription(`Top line (default "${cfg.defaultNotes}"). Use \\n for new lines`).setMaxLength(1000))
    .addStringOption((o) => o.setName('image').setDescription('Banner image URL')))
  .addSubcommand((s) => s.setName('edit').setDescription('Change a board — also applies to the following weeks')
    .addStringOption(boardIdOption)
    .addStringOption((o) => o.setName('when').setDescription('New SESSION date & time, e.g. 2026-11-19 19:00'))
    .addStringOption((o) => o.setName('post_at').setDescription('When future BOARDS go up, e.g. 2026-11-18 20:00 ("none" = right after each session)'))
    .addStringOption((o) => o.setName('location').setDescription('New location').setMaxLength(200))
    .addIntegerOption((o) => o.setName('spots').setDescription('New max players').setMinValue(2).setMaxValue(60))
    .addStringOption((o) => o.setName('title').setDescription('New headline').setMaxLength(100))
    .addStringOption((o) => o.setName('notes').setDescription('New top line (use \\n for new lines, "none" to remove)').setMaxLength(1000))
    .addStringOption((o) => o.setName('image').setDescription('New banner image URL ("none" to remove)'))
    .addRoleOption((o) => o.setName('ping_role').setDescription('New role to ping for future weeks'))
    .addBooleanOption((o) => o.setName('weekly').setDescription('Keep repeating every week? (False = stop after this one)')))
  .addSubcommand((s) => s.setName('cancel').setDescription("Cancel this week's session (the weekly series continues)")
    .addStringOption(boardIdOption)
    .addStringOption((o) => o.setName('reason').setDescription('Why, e.g. "Hall is closed"').setMaxLength(300)))
  .addSubcommand((s) => s.setName('delete').setDescription('Remove a board completely (and stop its weekly series)')
    .addStringOption(boardIdOption)
    .addBooleanOption((o) => o.setName('notify').setDescription('Tell the people who signed up that it won\'t happen? (default yes)')))
  .addSubcommand((s) => s.setName('list').setDescription('Show active sign-up boards and their IDs'))
  .addSubcommand((s) => s.setName('remind').setDescription('Ping everyone who is "in" on a board right now')
    .addStringOption(boardIdOption));

const boardIdFrom = (i) => i.options.getString('board', true).trim().split('/').pop();

// ── Scheduled posting ───────────────────────────────────────
// A board waiting to be posted is kept under a "sched-…" ID (works with /volleyball list, edit and cancel).
// game.postOffset = how long before the session the board is posted (e.g. Monday 12:00 for a Thursday game).
const MAX_OFFSET = 7 * 24 * HOUR - HOUR;
function checkPostAt(postAt, start) {
  if (!postAt) return 'I couldn\'t read the posting time. Use **YYYY-MM-DD HH:mm** (e.g. `2026-11-16 12:00`).';
  if (postAt >= start) return 'The board has to be posted **before** the session starts.';
  if (start - postAt > MAX_OFFSET) return 'The board can be posted at most 6 days and 23 hours before the session.';
  return null;
}
function schedule(guildId, game, postAt) {
  const games = store.guild(guildId).volleyball;
  const id = `sched-${postAt}-${Math.floor(Math.random() * 1000)}`;
  games[id] = { ...game, scheduled: true, postAt };
  store.save();
  return id;
}

async function postBoard(client, guildId, game) {
  const channel = await client.channels.fetch(game.channelId).catch(() => null);
  if (!channel) return null;
  const msg = await channel.send({ ...rolePing(guildId, game.roleId), ...render(game) }).catch((e) => {
    console.error('[volleyball] could not post board', e.message);
    return null;
  });
  if (msg) {
    store.guild(guildId).volleyball[msg.id] = game;
    store.save();
  }
  return msg;
}

async function refreshBoard(client, game, messageId) {
  const channel = await client.channels.fetch(game.channelId).catch(() => null);
  await channel?.messages.edit(messageId, render(game)).catch(() => {});
}

async function onCommand(i) {
  const games = store.guild(i.guildId).volleyball;
  const sub = i.options.getSubcommand();

  if (sub === 'create') {
    const start = parseWhen(i.options.getString('when', true));
    if (!start) return fail(i, 'I couldn\'t read that date. Use **YYYY-MM-DD HH:mm** (e.g. `2026-11-12 18:30`) or **DD.MM.YYYY HH:mm**.');
    if (start < Date.now()) return fail(i, 'That time is in the past.');
    const image = i.options.getString('image');
    if (image && !isUrl(image)) return fail(i, 'The image must be a full https:// link.');
    const channel = i.options.getChannel('channel', true);

    const game = {
      channelId: channel.id,
      title: (i.options.getString('title') ?? cfg.defaultTitle).toUpperCase(),
      start,
      location: i.options.getString('location', true),
      spots: i.options.getInteger('spots') ?? cfg.defaultSpots,
      notes: i.options.getString('notes')?.replace(/\\n/g, '\n') ?? cfg.defaultNotes,
      image,
      roleId: i.options.getRole('ping_role')?.id ?? null,
      repeat: i.options.getBoolean('weekly') ?? cfg.repeatWeeklyByDefault,
      hostId: i.user.id,
      hostName: i.member.displayName,
      in: [], maybe: [], out: [], waitlist: [],
      locked: false, cancelled: false, finished: false,
      reminded: start - cfg.remindMinutesBefore * 60_000 < Date.now(),
    };
    const postAtText = i.options.getString('post_at');
    if (postAtText) {
      const postAt = parseWhen(postAtText);
      const bad = checkPostAt(postAt, start);
      if (bad) return fail(i, bad);
      if (postAt < Date.now()) return fail(i, 'That posting time is in the past.');
      game.postOffset = start - postAt;
      const sid = schedule(i.guildId, game, postAt);
      return ok(i,
        `The board will be posted in ${channel} **${ts(postAt, 'F')}** (${ts(postAt, 'R')}).\n**Board ID:** \`${sid}\` — use it with \`/volleyball edit\` or \`/volleyball cancel\` until it's posted.\n` +
        (game.repeat ? `🔁 After that, a new board is posted **every ${DateTime.fromMillis(postAt, { zone: TZ }).toFormat('cccc')} at ${DateTime.fromMillis(postAt, { zone: TZ }).toFormat('HH:mm')}**.` : 'One-off session (not repeating).'),
        '⏰ EVOLLEY scheduled');
    }
    const msg = await postBoard(i.client, i.guildId, game);
    if (!msg) return fail(i, `I couldn't post in ${channel} — check my permissions there.`);
    return ok(i,
      `Sign-up board posted in ${channel} — [jump to it](${msg.url})\n**Board ID:** \`${msg.id}\`\n` +
      (game.repeat ? `🔁 A new board will be posted automatically every week, ${cfg.finishedAfterHours ?? 3}h after each session starts.\n-# Want it posted at a set day & time instead? Use \`/volleyball edit post_at:\`` : 'One-off session (not repeating).'),
      '🏐 EVOLLEY posted');
  }

  if (sub === 'list') {
    const active = Object.entries(games).filter(([, g]) => !g.finished).sort((a, b) => a[1].start - b[1].start);
    const lines = active.map(([id, g]) =>
      `\`${id}\` **${g.title}** — ${ts(g.start, 'f')} @ ${g.location} • ${g.scheduled ? `⏰ posts ${ts(g.postAt, 'R')}` : `${g.in.length}/${g.spots}`}${g.repeat ? ' 🔁' : ''}${g.postOffset ? ' 📅' : ''}${g.cancelled ? ' 🚫 cancelled' : ''} — <#${g.channelId}>`);
    return ok(i, (lines.join('\n') || '*No active boards.*').slice(0, 3900) + (lines.length ? '\n\n-# ⏰ = waiting to be posted · 🔁 weekly · 📅 posted at a set day & time' : ''), '🏐 Active boards');
  }

  const id = boardIdFrom(i);
  const game = games[id];
  if (!game) return fail(i, 'No volleyball board with that ID. Use `/volleyball list` to find it.');

  if (sub === 'delete') {
    const notify = i.options.getBoolean('notify') ?? true;
    const people = [...new Set([...(game.in ?? []), ...(game.maybe ?? []), ...(game.waitlist ?? [])])];
    const payload = {
      embeds: [new EmbedBuilder().setColor(colors.danger).setTitle(`🗑️ Delete ${game.title}?`)
        .setDescription(`**📅 ${ts(game.start, 'F')}** · 📍 ${game.location}\n\n` +
          `${game.scheduled ? '• It won\'t be posted.' : '• The sign-up board message is removed.'}\n` +
          `${game.repeat ? '• The **weekly series stops** — no more boards after this.\n' : ''}` +
          `${!game.scheduled && people.length ? (notify ? `• The **${people.length}** people who signed up get a ping that it won't happen.` : `• The ${people.length} people who signed up are **not** told.`) : ''}`)
        .setFooter({ text: 'This can\'t be undone.' })],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`vb:del:${id}:${notify ? 1 : 0}`).setLabel('Delete It').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('vb:delno').setLabel('Keep It').setStyle(ButtonStyle.Secondary),
      )],
      flags: MessageFlags.Ephemeral,
    };
    if (i.deferred || i.replied) return i.editReply(payload);
    return i.reply(payload);
  }

  if (game.scheduled && sub === 'remind') return fail(i, 'That board isn\'t posted yet.');
  if (game.scheduled && sub === 'cancel') {
    delete games[id];
    store.save();
    return ok(i, `The scheduled board for ${ts(game.start, 'F')} won't be posted.${game.repeat ? '\n-# That also stops the weekly series — make a new board with `/volleyball create` to start again.' : ''}`, '🚫 Scheduled board removed');
  }

  if (sub === 'remind') {
    if (!game.in.length) return fail(i, 'Nobody has signed up yet.');
    await sendReminder(i.client, game, id, true);
    return ok(i, `Reminder sent to ${game.in.length} player(s).`);
  }

  if (sub === 'cancel') {
    if (game.finished) return fail(i, 'That session is already over.');
    game.cancelled = true;
    game.cancelReason = i.options.getString('reason');
    store.save();
    await refreshBoard(i.client, game, id);
    const channel = await i.client.channels.fetch(game.channelId).catch(() => null);
    const pingIds = [...game.in, ...game.maybe, ...game.waitlist];
    await channel?.send({
      content: pingIds.map((u) => `<@${u}>`).join(' ') || undefined,
      allowedMentions: { users: pingIds },
      embeds: [new EmbedBuilder().setColor(colors.danger).setTitle(`🚫 ${game.title} on ${ts(game.start, 'D')} is cancelled`)
        .setDescription(`${game.cancelReason ? `**Reason:** ${game.cancelReason}\n\n` : ''}${game.repeat ? 'See you next week — a new sign-up board will be posted as usual! 🏐' : 'Sorry for the inconvenience!'}`)],
    }).catch(() => {});
    return ok(i, `This week's session is cancelled.${game.repeat ? ' The weekly series continues next week.' : ''}`, '🚫 Session cancelled');
  }

  if (sub === 'edit') {
    const changes = [];
    const when = i.options.getString('when');
    if (when) {
      const start = parseWhen(when);
      if (!start) return fail(i, 'I couldn\'t read that date. Use **YYYY-MM-DD HH:mm** or **DD.MM.YYYY HH:mm**.');
      if (start < Date.now()) return fail(i, 'That time is in the past.');
      game.start = start;
      game.reminded = start - cfg.remindMinutesBefore * 60_000 < Date.now();
      game.finished = false;
      if (game.scheduled && game.postOffset) game.postAt = Math.max(Date.now() + 60_000, start - game.postOffset);
      changes.push(`📅 When → ${ts(start, 'F')}`);
    }
    const location = i.options.getString('location');
    if (location) { game.location = location; changes.push(`📍 Where → ${location}`); }
    const title = i.options.getString('title');
    if (title) { game.title = title.toUpperCase(); changes.push(`🏷️ Headline → ${game.title}`); }
    const notes = i.options.getString('notes');
    if (notes) { game.notes = notes === 'none' ? '' : notes.replace(/\\n/g, '\n'); changes.push('📝 Top line updated'); }
    const image = i.options.getString('image');
    if (image) {
      if (image !== 'none' && !isUrl(image)) return fail(i, 'The image must be a full https:// link (or "none").');
      game.image = image === 'none' ? null : image;
      changes.push('🖼️ Image updated');
    }
    const role = i.options.getRole('ping_role');
    if (role) { game.roleId = role.id; changes.push(`🔔 Ping role → ${role}`); }
    const weekly = i.options.getBoolean('weekly');
    if (weekly !== null) { game.repeat = weekly; changes.push(weekly ? '🔁 Repeats weekly' : '⏹️ Stops after this session'); }
    const postAtText = i.options.getString('post_at');
    if (postAtText) {
      if (postAtText.trim().toLowerCase() === 'none') {
        if (game.scheduled) return fail(i, 'This board is still waiting to be posted — use `/volleyball cancel` to remove it instead.');
        delete game.postOffset;
        changes.push(`📅 Future boards → posted ${cfg.finishedAfterHours ?? 3}h after each session starts`);
      } else {
        const postAt = parseWhen(postAtText);
        // The time picks the weekday & clock time; it's applied to this board's session (or the next week's)
        let start = game.start;
        const bad = postAt ? null : checkPostAt(null, start);
        if (bad) return fail(i, bad);
        const dt = DateTime.fromMillis(postAt, { zone: TZ });
        let offset = (start - postAt) % (7 * 24 * HOUR);
        if (offset <= 0) offset += 7 * 24 * HOUR;
        if (offset > MAX_OFFSET) return fail(i, 'The board has to be posted at least 1 hour before the session.');
        game.postOffset = offset;
        if (game.scheduled) game.postAt = Math.max(Date.now() + 60_000, start - offset);
        changes.push(`📅 Boards are posted every **${dt.toFormat('cccc')} at ${dt.toFormat('HH:mm')}**${game.scheduled ? ` (this one ${ts(game.postAt, 'R')})` : ' from next week'}`);
        if (!game.repeat && !game.scheduled) changes.push('-# This board isn\'t weekly, so this only matters if you turn `weekly` on.');
      }
    }

    const spots = i.options.getInteger('spots');
    const promoted = [];
    if (spots) {
      game.spots = spots;
      while (game.in.length > spots) game.waitlist.unshift(game.in.pop()); // last to join → front of waitlist
      while (game.in.length < spots && game.waitlist.length) {
        const u = game.waitlist.shift();
        game.in.push(u);
        promoted.push(u);
      }
      changes.push(`🎯 Spots → ${spots}`);
    }
    if (!changes.length) return fail(i, 'Nothing to change — pick at least one option.');
    store.save();
    if (game.scheduled) return ok(i, `${changes.join('\n')}\n\n-# Not posted yet — it goes up ${ts(game.postAt, 'R')}.`, '✏️ Scheduled board updated');
    await refreshBoard(i.client, game, id);
    if (promoted.length) {
      const channel = await i.client.channels.fetch(game.channelId).catch(() => null);
      await channel?.send({
        content: promoted.map((u) => `<@${u}>`).join(' '),
        allowedMentions: { users: promoted },
        embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🎉 More spots opened up!').setDescription(`You've been moved off the waitlist and you're **IN** for **${game.title}** ${ts(game.start, 'R')}! 🏐`)],
      }).catch(() => {});
    }
    // Let people know if the time or place changed
    if (when || location) {
      const pingIds = [...game.in, ...game.maybe, ...game.waitlist];
      const channel = await i.client.channels.fetch(game.channelId).catch(() => null);
      if (pingIds.length) {
        await channel?.send({
          content: pingIds.map((u) => `<@${u}>`).join(' '),
          allowedMentions: { users: pingIds },
          embeds: [new EmbedBuilder().setColor(colors.warning).setTitle(`📢 ${game.title} has been updated`)
            .setDescription(`**📅 When:** ${ts(game.start, 'F')} (${ts(game.start, 'R')})\n**📍 Where:** ${game.location}`)],
        }).catch(() => {});
      }
    }
    return ok(i, `${changes.join('\n')}${game.repeat ? '\n\n*These settings carry over to the following weeks.*' : ''}`, '✏️ Board updated');
  }
}

// ── Buttons ─────────────────────────────────────────────────
async function onButton(i) {
  const action = i.customId.split(':')[1];
  if (action === 'delno') return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('👍 Kept — nothing was deleted.')], components: [] });
  if (action === 'del') return deleteBoard(i);
  const games = store.guild(i.guildId).volleyball;
  const game = games[i.message.id];
  if (!game) return fail(i, 'This sign-up board is no longer active.');

  if (action === 'lock') {
    const canManage = i.user.id === game.hostId || i.member.permissions.has(PermissionFlagsBits.ManageEvents);
    if (!canManage) return fail(i, 'Only the host or event managers can lock sign-ups.');
    game.locked = !game.locked;
    store.save();
    return i.update(render(game));
  }

  if (game.locked || game.finished || game.cancelled) return fail(i, 'Sign-ups are closed.');

  const uid = i.user.id;
  const wasIn = game.in.includes(uid);
  const current = ['in', 'maybe', 'out', 'waitlist'].find((k) => game[k].includes(uid));
  for (const k of ['in', 'maybe', 'out', 'waitlist']) game[k] = game[k].filter((x) => x !== uid);

  let note = null;
  // Tapping the same button again removes you.
  const toggledOff = current === action || (action === 'in' && current === 'waitlist');
  if (!toggledOff) {
    if (action === 'in') {
      if (game.in.length < game.spots) game.in.push(uid);
      else {
        game.waitlist.push(uid);
        note = `It's full — you're **#${game.waitlist.length}** on the waitlist. I'll ping you if a spot opens up! ⏳`;
      }
    } else game[action].push(uid);
  }

  // Someone left a confirmed spot → promote from the waitlist.
  let promoted = null;
  if (wasIn && game.waitlist.length && game.in.length < game.spots) {
    promoted = game.waitlist.shift();
    game.in.push(promoted);
  }
  store.save();
  await i.update(render(game));

  if (note) await i.followUp({ embeds: [new EmbedBuilder().setColor(colors.warning).setDescription(note)], flags: MessageFlags.Ephemeral });
  if (promoted) {
    await i.channel.send({
      content: `<@${promoted}>`,
      allowedMentions: { users: [promoted] },
      embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🎉 A spot opened up!')
        .setDescription(`<@${promoted}> you've been moved off the waitlist and you're **IN** for **${game.title}** ${ts(game.start, 'R')}! 🏐`)],
    }).catch(() => {});
  }
}

/** 🗑️ Remove a board completely: the message, the weekly series, and (optionally) tell the people who signed up. */
async function deleteBoard(i) {
  const [, , id, notify] = i.customId.split(':');
  if (!i.member?.permissions?.has(PermissionFlagsBits.ManageEvents) && !i.member?.permissions?.has(PermissionFlagsBits.Administrator)) {
    const board = require('./board');
    if (!board.isBoard?.(i)) return fail(i, 'Only the board or event managers can delete boards.');
  }
  const games = store.guild(i.guildId).volleyball;
  const game = games[id];
  if (!game) return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setDescription('That board is already gone.')], components: [] });
  delete games[id];
  store.save();
  const channel = await i.client.channels.fetch(game.channelId).catch(() => null);
  if (!game.scheduled) {
    await channel?.messages.delete(id).catch(() => {});
    const people = [...new Set([...(game.in ?? []), ...(game.maybe ?? []), ...(game.waitlist ?? [])])];
    if (notify === '1' && people.length && !game.finished) {
      await channel?.send({
        content: people.map((u) => `<@${u}>`).join(' '),
        allowedMentions: { users: people },
        embeds: [new EmbedBuilder().setColor(colors.danger).setTitle(`🚫 ${game.title} on ${ts(game.start, 'D')} won't happen`)
          .setDescription('The sign-up board has been removed. Sorry for the inconvenience! 🏐')],
      }).catch(() => {});
    }
  }
  return i.update({ components: [], embeds: [new EmbedBuilder().setColor(colors.success).setTitle('🗑️ Board Deleted')
    .setDescription(`**${game.title}** (${ts(game.start, 'F')}) is gone${game.repeat ? ', and its weekly series is stopped' : ''}.`)] });
}

/** Board panel: pick a board from a list instead of typing its ID. */
function panelChoices(gid, optionName, action) {
  if (optionName !== 'board' || action?.cmd !== 'volleyball') return null;
  const games = store.guild(gid).volleyball ?? {};
  return Object.entries(games).filter(([, g]) => !g.finished).sort((a, b) => a[1].start - b[1].start).map(([id, g]) => {
    const when = DateTime.fromMillis(g.start, { zone: TZ }).setLocale('en-GB').toFormat('ccc d LLL, HH:mm');
    return {
      value: id,
      label: `${g.title} · ${when}`,
      emoji: g.cancelled ? '🚫' : g.scheduled ? '⏰' : '🏐',
      description: g.scheduled
        ? `Not posted yet — goes up ${DateTime.fromMillis(g.postAt, { zone: TZ }).setLocale('en-GB').toFormat('ccc d LLL, HH:mm')}${g.repeat ? ' · weekly' : ''}`
        : `${g.cancelled ? 'Cancelled · ' : ''}${g.in.length}/${g.spots} signed up · ${g.location}${g.repeat ? ' · weekly' : ''}`,
    };
  });
}

async function sendReminder(client, game, messageId, manual = false) {
  const channel = await client.channels.fetch(game.channelId).catch(() => null);
  if (!channel || !game.in.length) return;
  const link = `https://discord.com/channels/${channel.guildId}/${channel.id}/${messageId}`;
  await channel.send({
    content: game.in.map((id) => `<@${id}>`).join(' '),
    allowedMentions: { users: game.in },
    embeds: [new EmbedBuilder()
      .setColor(colors.volleyball)
      .setTitle(`🏐 ${game.title} — ${manual ? 'reminder' : 'starting soon'}!`)
      .setDescription(`We start ${ts(game.start, 'R')} at **${game.location}**.\n\nCan't make it anymore? Update your spot on the [sign-up board](${link}) so someone from the waitlist can join. 🙏`)
      .setThumbnail(cfg.thumbnail || null)],
  }).catch((e) => console.error('[volleyball] reminder failed', e.message));
}

// Runs every 30 seconds from index.js
const vbInFlight = new Set();
async function tick(client) {
  const now = Date.now();
  let changed = false;
  for (const gid of store.guildIds()) {
    const games = store.guild(gid).volleyball;
    for (const [messageId, game] of Object.entries(games)) {
      // ⏰ Waiting to be posted
      if (game.scheduled) {
        if (now < game.postAt || game.postStuck) continue;
        // 2.1: never post twice. The "posting" mark is on disk before posting; one found after a restart means the
        // post may already be out, so staff are asked to check instead of the bot posting it again.
        if (game.posting && !vbInFlight.has(messageId)) {
          game.postStuck = true; changed = true;
          require('../util/alerts').alert(client, { key: `vb-stuck-${messageId}`, kind: 'warn', title: '🏐 Check a Scheduled EVOLLEY Board', lines: [`The bot restarted while posting the EVOLLEY board for <t:${Math.floor(game.start / 1000)}:f> in <#${game.channelId}>. Check whether it is there; if not, create it again with /volleyball create.`] }).catch(() => {});
          continue;
        }
        game.posting = Date.now();
        try { store.persist('the EVOLLEY board'); } catch { delete game.posting; continue; } // can't save: try again next tick
        vbInFlight.add(messageId);
        const { scheduled, postAt, posting, ...fresh } = game;
        fresh.reminded = fresh.start - cfg.remindMinutesBefore * 60_000 < now;
        const msg = await postBoard(client, gid, fresh).finally(() => vbInFlight.delete(messageId));
        if (msg) delete games[messageId]; else delete game.posting;
        changed = true;
        continue;
      }
      if (!game.reminded && !game.cancelled && now >= game.start - cfg.remindMinutesBefore * 60_000) {
        game.reminded = true;
        changed = true;
        if (now < game.start) await sendReminder(client, game, messageId);
      }

      if (!game.finished && now > game.start + FINISH_MS) {
        game.finished = true;
        changed = true;
        await refreshBoard(client, game, messageId);

        // Weekly: post next week's board with the same settings and empty lists.
        if (game.repeat && !game.nextId) {
          let next = game.start;
          while (next + FINISH_MS < now) next = addInterval(next, 'weekly');
          const nextGame = {
            ...game,
            start: next,
            in: [], maybe: [], out: [], waitlist: [],
            locked: false, cancelled: false, cancelReason: null, finished: false, nextId: null,
            reminded: next - cfg.remindMinutesBefore * 60_000 < now,
          };
          // Set day & time → wait for it (posted right away if that time has already passed)
          if (game.postOffset && next - game.postOffset > now) {
            game.nextId = schedule(gid, nextGame, next - game.postOffset);
          } else if (game.nextPosting && !vbInFlight.has(`${messageId}:next`)) {
            game.nextId = 'unknown'; // restarted while posting next week's board: never post a second one
            require('../util/alerts').alert(client, { key: `vb-next-${messageId}`, kind: 'warn', title: '🏐 Check Next Week\'s EVOLLEY Board', lines: [`The bot restarted while posting next week's EVOLLEY board in <#${game.channelId}>. Check that it is there; if not, create it with /volleyball create.`] }).catch(() => {});
          } else {
            game.nextPosting = Date.now();
            let saved = true;
            try { store.persist('next week\'s EVOLLEY board'); } catch { saved = false; }
            if (!saved) { delete game.nextPosting; game.finished = false; continue; } // try again next tick
            vbInFlight.add(`${messageId}:next`);
            const msg = await postBoard(client, gid, nextGame).finally(() => vbInFlight.delete(`${messageId}:next`));
            delete game.nextPosting;
            if (msg) game.nextId = msg.id;
            else game.finished = false; // try again next tick
          }
        }
      }

      if (game.finished && now > game.start + 14 * 24 * HOUR) {
        delete games[messageId];
        changed = true;
      }
    }
  }
  if (changed) store.save();
}

module.exports = { name: 'volleyball', commands: [command], commandNames: ['volleyball'], prefix: 'vb', onCommand, onButton, tick, render, panelChoices };
