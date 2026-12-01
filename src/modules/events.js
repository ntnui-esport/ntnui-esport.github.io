// ─── 5. Team event reminders ────────────────────────────────
// /event create → announce an event in a team's chat and ping that team's role
// with reminder embeds before it starts (e.g. 1 day, 1 hour, 10 min before).
// Events can repeat daily or weekly (great for practice nights).

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder } = require('discord.js');
const store = require('../store');
const { colors, events: cfg } = require('../config');
const { ok, fail, isUrl, rolePing } = require('../util/embeds');
const { parseWhen, parseOffsets, humanOffset, ts, addInterval, TZ } = require('../util/time');
const { BANNER } = require('../util/brand');

const newId = () => Math.random().toString(36).slice(2, 8);

function roleColor(guild, roleId) {
  const c = guild?.roles.cache.get(roleId)?.color;
  return c || colors.primary;
}

function eventFields(ev) {
  const fields = [{ name: '🕒 When', value: `${ts(ev.start, 'F')}\n${ts(ev.start, 'R')}`, inline: true }];
  if (ev.location) fields.push({ name: '📍 Where', value: ev.location, inline: true });
  fields.push({ name: '👥 Team', value: `<@&${ev.roleId}>`, inline: true });
  return fields;
}

function announceEmbed(guild, ev) {
  const e = new EmbedBuilder()
    .setColor(roleColor(guild, ev.roleId))
    .setTitle(`📅 ${ev.title}`)
    .setDescription(ev.description || 'Mark your calendars!')
    .addFields(
      ...eventFields(ev),
      { name: '🔔 Reminders', value: ev.offsets.map((o) => humanOffset(o) + (o ? ' before' : '')).join(' • ') || 'None', inline: false },
    )
    .setFooter({ text: `Event ID: ${ev.id}${ev.repeat !== 'none' ? ` • Repeats ${ev.repeat}` : ''}` });
  e.setImage(ev.image || BANNER);
  return e;
}

function reminderEmbed(guild, ev, offset) {
  const when = offset === 0 ? 'is starting NOW!' : `starts in ${humanOffset(offset)}!`;
  return new EmbedBuilder()
    .setColor(offset <= 15 * 60_000 ? colors.danger : roleColor(guild, ev.roleId))
    .setAuthor({ name: '⏰ Event reminder' })
    .setTitle(`${ev.title} ${when}`)
    .setDescription(ev.description || null)
    .addFields(eventFields(ev))
    .setFooter({ text: `Event ID: ${ev.id}` });
}

const command = new SlashCommandBuilder()
  .setName('event')
  .setDescription('Team event reminders')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
  .addSubcommand((s) => s.setName('create').setDescription('Schedule an event with automatic reminders for a team')
    .addRoleOption((o) => o.setName('team_role').setDescription('The team role to ping').setRequired(true))
    .addStringOption((o) => o.setName('title').setDescription('e.g. "Scrim vs Team Phoenix"').setRequired(true).setMaxLength(200))
    .addStringOption((o) => o.setName('when').setDescription(`Date & time, e.g. 2026-11-10 19:00 or 10.11.2026 19:00 (${TZ})`).setRequired(true))
    .addChannelOption((o) => o.setName('channel').setDescription("The team's chat (leave empty = the channel you're typing in)").addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread))
    .addStringOption((o) => o.setName('reminders').setDescription(`When to remind, e.g. 1d,1h,10m,0m (default ${cfg.defaultReminders})`))
    .addStringOption((o) => o.setName('description').setDescription('Details (use \\n for new lines)').setMaxLength(2000))
    .addStringOption((o) => o.setName('location').setDescription('Where (place, voice channel, link…)').setMaxLength(200))
    .addStringOption((o) => o.setName('repeat').setDescription('Repeat the event?').addChoices(
      { name: 'No', value: 'none' }, { name: 'Daily', value: 'daily' }, { name: 'Weekly', value: 'weekly' }))
    .addStringOption((o) => o.setName('image').setDescription('Optional image URL'))
    .addBooleanOption((o) => o.setName('announce_now').setDescription('Post an announcement right away? (default yes)')))
  .addSubcommand((s) => s.setName('list').setDescription('Show upcoming events')
    .addRoleOption((o) => o.setName('team_role').setDescription('Only show this team')))
  .addSubcommand((s) => s.setName('delete').setDescription('Cancel an event')
    .addStringOption((o) => o.setName('id').setDescription('Event ID (see /event list)').setRequired(true)))
  .addSubcommand((s) => s.setName('test').setDescription('Send a test reminder for an event right now')
    .addStringOption((o) => o.setName('id').setDescription('Event ID').setRequired(true)));

async function onCommand(i) {
  const events = store.guild(i.guildId).events;
  const sub = i.options.getSubcommand();

  if (sub === 'create') {
    const start = parseWhen(i.options.getString('when', true));
    if (!start) return fail(i, 'I couldn\'t read that date. Use **YYYY-MM-DD HH:mm** (e.g. `2026-11-10 19:00`) or **DD.MM.YYYY HH:mm**.');
    if (start < Date.now()) return fail(i, `That time is in the past (${ts(start)}).`);
    const offsets = parseOffsets(i.options.getString('reminders') ?? cfg.defaultReminders);
    if (!offsets) return fail(i, 'Reminders should look like `1d,1h,10m` (d = days, h = hours, m = minutes; `0m` = at start).');
    const image = i.options.getString('image');
    if (image && !isUrl(image)) return fail(i, 'The image must be a full https:// link.');

    const role = i.options.getRole('team_role', true);
    const channel = i.options.getChannel('channel') ?? i.channel;
    const ev = {
      id: newId(), roleId: role.id, channelId: channel.id,
      title: i.options.getString('title', true),
      description: i.options.getString('description')?.replace(/\\n/g, '\n') ?? null,
      location: i.options.getString('location'),
      repeat: i.options.getString('repeat') ?? 'none',
      image, start, offsets,
      // Reminders whose time has already passed (e.g. "1d" for an event tomorrow morning) are skipped.
      sent: offsets.filter((o) => start - o < Date.now()).map(String),
      createdBy: i.user.id,
    };
    events[ev.id] = ev;
    store.save();

    let warning = '';
    if (i.options.getBoolean('announce_now') ?? true) {
      await channel.send({ ...rolePing(i.guildId, role.id), embeds: [announceEmbed(i.guild, ev)] })
        .catch(() => { warning = `\n\n⚠️ I couldn't post in ${channel} — check my permissions there, or reminders will fail too.`; });
    }
    const upcoming = offsets.filter((o) => !ev.sent.includes(String(o)));
    return ok(i,
      `**${ev.title}** for ${role} in ${channel}\n${ts(start)} (${ts(start, 'R')})\n\n` +
      `**Reminders:** ${upcoming.map((o) => humanOffset(o) + (o ? ' before' : '')).join(', ') || 'none left (all were in the past)'}\n**ID:** \`${ev.id}\`${warning}`,
      '📅 Event scheduled');
  }

  if (sub === 'list') {
    const filter = i.options.getRole('team_role');
    const list = Object.values(events).filter((e) => !filter || e.roleId === filter.id).sort((a, b) => a.start - b.start);
    const lines = list.map((e) => `\`${e.id}\` **${e.title}** — <@&${e.roleId}> • ${ts(e.start, 'f')} (${ts(e.start, 'R')})${e.repeat !== 'none' ? ` 🔁 ${e.repeat}` : ''}`);
    return ok(i, lines.join('\n').slice(0, 4000) || '*No upcoming events.*', `📅 Upcoming events (${list.length})`);
  }

  const id = i.options.getString('id', true).trim();
  const ev = events[id];
  if (!ev) return fail(i, `No event with ID \`${id}\`. See \`/event list\`.`);

  if (sub === 'delete') {
    delete events[id];
    store.save();
    return ok(i, `**${ev.title}** cancelled — no more reminders will be sent.`, '🗑️ Event deleted');
  }

  if (sub === 'test') {
    const channel = await i.client.channels.fetch(ev.channelId).catch(() => null);
    if (!channel) return fail(i, "I can't reach that event's channel anymore.");
    await channel.send({ embeds: [reminderEmbed(i.guild, ev, ev.offsets[0] ?? 0).setFooter({ text: `TEST reminder • Event ID: ${ev.id}` })] });
    return ok(i, `Test reminder sent to ${channel} (without pinging the role).`);
  }
}

// Runs every 30 seconds from index.js
async function tick(client) {
  const now = Date.now();
  let changed = false;

  for (const gid of store.guildIds()) {
    const events = store.guild(gid).events;
    const guild = client.guilds.cache.get(gid);

    for (const ev of Object.values(events)) {
      for (const offset of ev.offsets) {
        const key = String(offset);
        if (ev.sent.includes(key)) continue;
        const due = ev.start - offset;
        if (now < due) continue;
        ev.sent.push(key);
        changed = true;
        if (now - due > 15 * 60_000) continue; // bot was offline — too late to send this one
        const channel = await client.channels.fetch(ev.channelId).catch(() => null);
        await channel?.send({ ...rolePing(gid, ev.roleId), embeds: [reminderEmbed(guild, ev, offset)] })
          .catch((e) => console.error('[events] reminder failed', e.message));
      }

      // Clean up an hour after the event, or roll it forward if it repeats.
      if (now > ev.start + 60 * 60_000) {
        changed = true;
        if (ev.repeat === 'none') {
          delete events[ev.id];
        } else {
          while (ev.start + 60 * 60_000 < now) ev.start = addInterval(ev.start, ev.repeat);
          ev.sent = ev.offsets.filter((o) => ev.start - o < now).map(String);
        }
      }
    }
  }
  if (changed) store.save();
}

module.exports = { name: 'event', commands: [command], commandNames: ['event'], prefix: 'event', onCommand, tick, announceEmbed, reminderEmbed };
