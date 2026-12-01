// ─── Moderation log ─────────────────────────────────────────
// A staff-only channel that records deleted and edited messages, joins and leaves,
// bans, timeouts, nickname changes and role changes.
//
// Needs the "Server Members Intent" switched on in the Discord Developer Portal
// (Bot → Privileged Gateway Intents) for joins/leaves/role changes. Without it the bot
// still starts; only those member events are missing.

const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, EmbedBuilder, Events, AuditLogEvent } = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok } = require('../util/embeds');

const cfg = (gid) => (store.guild(gid).modlog ??= { channelId: null });
// Temporary inhouse team roles ("🔵 Blue #12") change all the time — not worth logging
const NOISY_ROLE = /^((🔵 Blue|🔴 Red) #\d+|⭐ \w+|🏆 Season .+)$/; // team roles, market colors and champion roles
const cut = (s, n = 1000) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const quote = (s) => (s ? cut(s).split('\n').map((l) => `> ${l}`).join('\n') : '*(no text)*');

async function send(guild, embed) {
  const id = guild && cfg(guild.id).channelId;
  if (!id) return;
  const ch = guild.channels.cache.get(id) ?? await guild.channels.fetch(id).catch(() => null);
  if (!ch) return;
  await ch.send({ embeds: [embed.setTimestamp()], allowedMentions: { parse: [] } }).catch(() => {});
}

const command = new SlashCommandBuilder()
  .setName('modlog')
  .setDescription('Moderation log: deleted/edited messages, joins, leaves, bans and role changes')
  .setDefaultMemberPermissions(P.ManageGuild)
  .addChannelOption((o) => o.setName('channel').setDescription('Staff-only channel for the log (leave empty to turn it off)').addChannelTypes(ChannelType.GuildText));

async function onCommand(i) {
  const ch = i.options.getChannel('channel');
  cfg(i.guildId).channelId = ch?.id ?? null;
  store.save();
  if (!ch) return ok(i, 'The moderation log is turned off.', '📋 Moderation log');
  const membersOn = i.client.options.intents.has?.('GuildMembers');
  return ok(i,
    `Logging to ${ch}: deleted & edited messages, joins & leaves, bans, timeouts, nicknames and role changes.\n` +
    '-# Keep that channel staff-only.' +
    (membersOn ? '' : '\n\n⚠️ **Joins, leaves and role changes are off** — turn on **Server Members Intent** in the Discord Developer Portal (Bot → Privileged Gateway Intents) and restart the bot.'),
    '📋 Moderation log');
}

function init(client) {
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((err) => console.error('[modlog]', err.message));

  client.on(Events.MessageDelete, safe(async (msg) => {
    if (!msg.guild || msg.author?.bot || msg.channelId === cfg(msg.guild.id).channelId) return;
    if (msg.partial && !msg.content) {
      return send(msg.guild, new EmbedBuilder().setColor(colors.danger).setTitle('🗑️ Message deleted')
        .setDescription(`In <#${msg.channelId}> — it was sent before the bot started, so the text isn't known.`));
    }
    const files = [...(msg.attachments?.values() ?? [])].map((a) => a.name).join(', ');
    // Who deleted it? (only visible if a moderator deleted someone else's message)
    let by = '';
    const logs = await msg.guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 1 }).catch(() => null);
    const entry = logs?.entries.first();
    if (entry && entry.target?.id === msg.author?.id && Date.now() - entry.createdTimestamp < 10_000) by = `\n**Deleted by:** <@${entry.executor?.id}>`;
    await send(msg.guild, new EmbedBuilder().setColor(colors.danger).setTitle('🗑️ Message deleted')
      .setDescription(`**Author:** <@${msg.author?.id}> (${msg.author?.username ?? '?'})\n**Channel:** <#${msg.channelId}>${by}\n\n${quote(msg.content)}${files ? `\n📎 ${cut(files, 300)}` : ''}`));
  }));

  client.on(Events.MessageBulkDelete, safe(async (msgs, channel) => {
    if (!channel.guild) return;
    await send(channel.guild, new EmbedBuilder().setColor(colors.danger).setTitle('🧹 Messages bulk-deleted')
      .setDescription(`**${msgs.size}** messages removed in <#${channel.id}>.`));
  }));

  client.on(Events.MessageUpdate, safe(async (before, after) => {
    if (!after.guild || after.author?.bot || before.content == null || before.content === after.content) return;
    if (after.channelId === cfg(after.guild.id).channelId) return;
    await send(after.guild, new EmbedBuilder().setColor(colors.warning).setTitle('✏️ Message edited')
      .setDescription(`**Author:** <@${after.author?.id}> (${after.author?.username ?? '?'})\n**Channel:** <#${after.channelId}> · [jump](${after.url})\n\n**Before**\n${quote(before.content)}\n\n**After**\n${quote(after.content)}`));
  }));

  client.on(Events.GuildMemberAdd, safe(async (m) => {
    const days = Math.floor((Date.now() - m.user.createdTimestamp) / 86_400_000);
    await send(m.guild, new EmbedBuilder().setColor(colors.success).setTitle('📥 Member joined')
      .setThumbnail(m.user.displayAvatarURL({ size: 64 }))
      .setDescription(`<@${m.id}> (${m.user.username})\nAccount created <t:${Math.floor(m.user.createdTimestamp / 1000)}:R>${days < 7 ? '\n⚠️ **New account** (less than a week old)' : ''}`));
  }));

  client.on(Events.GuildMemberRemove, safe(async (m) => {
    const roles = m.roles?.cache?.filter((r) => r.id !== m.guild.id && !NOISY_ROLE.test(r.name)).map((r) => r.name).join(', ');
    // Kicked by someone?
    let how = 'left';
    const logs = await m.guild.fetchAuditLogs({ type: AuditLogEvent.MemberKick, limit: 1 }).catch(() => null);
    const e = logs?.entries.first();
    if (e && e.target?.id === m.id && Date.now() - e.createdTimestamp < 10_000) how = `was kicked by <@${e.executor?.id}>${e.reason ? ` — ${cut(e.reason, 200)}` : ''}`;
    await send(m.guild, new EmbedBuilder().setColor(colors.muted).setTitle('📤 Member left')
      .setThumbnail(m.user?.displayAvatarURL({ size: 64 }) ?? null)
      .setDescription(`<@${m.id}> (${m.user?.username ?? '?'}) ${how}${m.joinedTimestamp ? `\nJoined <t:${Math.floor(m.joinedTimestamp / 1000)}:R>` : ''}${roles ? `\n**Roles:** ${cut(roles, 500)}` : ''}`));
  }));

  client.on(Events.GuildBanAdd, safe(async (ban) => {
    const full = await ban.guild.bans.fetch(ban.user.id).catch(() => null);
    const logs = await ban.guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanAdd, limit: 1 }).catch(() => null);
    const e = logs?.entries.first();
    const by = e && e.target?.id === ban.user.id ? `\n**By:** <@${e.executor?.id}>` : '';
    await send(ban.guild, new EmbedBuilder().setColor(colors.danger).setTitle('🔨 Member banned')
      .setDescription(`<@${ban.user.id}> (${ban.user.username})${by}\n**Reason:** ${cut(full?.reason ?? e?.reason ?? 'none given', 500)}`));
  }));

  client.on(Events.GuildBanRemove, safe(async (ban) => {
    await send(ban.guild, new EmbedBuilder().setColor(colors.success).setTitle('🕊️ Member unbanned')
      .setDescription(`<@${ban.user.id}> (${ban.user.username})`));
  }));

  client.on(Events.GuildMemberUpdate, safe(async (before, after) => {
    if (before.partial) return; // we don't know what it was before
    const lines = [];
    const added = after.roles.cache.filter((r) => !before.roles.cache.has(r.id) && !NOISY_ROLE.test(r.name));
    const removed = before.roles.cache.filter((r) => !after.roles.cache.has(r.id) && !NOISY_ROLE.test(r.name));
    if (added.size) lines.push(`➕ **Roles added:** ${added.map((r) => `<@&${r.id}>`).join(' ')}`);
    if (removed.size) lines.push(`➖ **Roles removed:** ${removed.map((r) => `<@&${r.id}>`).join(' ')}`);
    if (before.nickname !== after.nickname) lines.push(`🏷️ **Nickname:** ${before.nickname ?? '*none*'} ➜ ${after.nickname ?? '*none*'}`);
    const tb = before.communicationDisabledUntilTimestamp ?? 0;
    const ta = after.communicationDisabledUntilTimestamp ?? 0;
    if (ta !== tb) lines.push(ta > Date.now() ? `🔇 **Timed out** until <t:${Math.floor(ta / 1000)}:f>` : '🔊 **Timeout removed**');
    if (!lines.length) return;
    let by = '';
    if (added.size || removed.size || ta !== tb) {
      const type = added.size || removed.size ? AuditLogEvent.MemberRoleUpdate : AuditLogEvent.MemberUpdate;
      const logs = await after.guild.fetchAuditLogs({ type, limit: 1 }).catch(() => null);
      const e = logs?.entries.first();
      if (e && e.target?.id === after.id && Date.now() - e.createdTimestamp < 10_000 && e.executor?.id !== after.id) by = `\n-# by <@${e.executor?.id}>`;
    }
    await send(after.guild, new EmbedBuilder().setColor(colors.primary).setTitle('👤 Member updated')
      .setDescription(`<@${after.id}> (${after.user.username})\n${lines.join('\n')}${by}`));
  }));
}

module.exports = { name: 'modlog', commands: [command], commandNames: ['modlog'], prefix: 'modlog', onCommand, init };
