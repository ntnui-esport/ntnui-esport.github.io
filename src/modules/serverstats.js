// ─── 10. Server stats channels ──────────────────────────────
// Locked voice channels at the top of the server that show live numbers,
// e.g. "👥 Members: 2146" and "🟢 Online: 312". Updated every 10 minutes
// (Discord only allows renaming a channel twice per 10 minutes).

const { SlashCommandBuilder, PermissionFlagsBits: P, ChannelType, OverwriteType } = require('discord.js');
const store = require('../store');
const { ok, fail } = require('../util/embeds');

const UPDATE_MS = 10 * 60_000;
const ss = (gid) => (store.guild(gid).serverStats ??= { channels: {}, lastUpdate: 0 });

const COUNTERS = {
  members: { label: (n) => `👥 Members: ${n}`, value: (g) => g.approximateMemberCount ?? g.memberCount },
  online: { label: (n) => `🟢 Online: ${n}`, value: (g) => g.approximatePresenceCount },
};

const command = new SlashCommandBuilder()
  .setName('serverstats')
  .setDescription('Live member counter channels')
  .setDefaultMemberPermissions(P.ManageGuild)
  .addSubcommand((s) => s.setName('setup').setDescription('Create the counter channels')
    .addBooleanOption((o) => o.setName('show_online').setDescription('Also show how many are online? (default no)'))
    .addChannelOption((o) => o.setName('category').setDescription('Put them in this category (default: top of the server)').addChannelTypes(ChannelType.GuildCategory)))
  .addSubcommand((s) => s.setName('off').setDescription('Delete the counter channels'))
  .addSubcommand((s) => s.setName('refresh').setDescription('Update the numbers now'));

async function counts(client, gid) {
  return client.guilds.fetch({ guild: gid, withCounts: true, force: true }).catch(() => null);
}

async function update(client, gid, force = false) {
  const s = ss(gid);
  if (!Object.keys(s.channels).length) return;
  if (!force && Date.now() - s.lastUpdate < UPDATE_MS) return;
  s.lastUpdate = Date.now();
  store.save();
  const g = await counts(client, gid);
  if (!g) return;
  for (const [key, id] of Object.entries(s.channels)) {
    const n = COUNTERS[key]?.value(g);
    if (n == null) continue;
    const ch = await client.channels.fetch(id).catch(() => null);
    const name = COUNTERS[key].label(n);
    if (ch && ch.name !== name) await ch.setName(name).catch((e) => console.error('[serverstats]', e.message));
  }
}

async function onCommand(i) {
  const s = ss(i.guildId);
  const sub = i.options.getSubcommand();
  if (sub === 'setup') {
    if (!i.deferred) await i.deferReply({ flags: 64 });
    for (const id of Object.values(s.channels)) await (await i.client.channels.fetch(id).catch(() => null))?.delete().catch(() => {});
    s.channels = {};
    const g = await counts(i.client, i.guildId);
    const keys = ['members', ...(i.options.getBoolean('show_online') ? ['online'] : [])];
    const parent = i.options.getChannel('category')?.id ?? null;
    for (const [n, key] of keys.entries()) {
      const ch = await i.guild.channels.create({
        name: COUNTERS[key].label(COUNTERS[key].value(g) ?? '…'),
        type: ChannelType.GuildVoice,
        parent,
        position: n,
        permissionOverwrites: [
          { id: i.guild.roles.everyone.id, type: OverwriteType.Role, allow: [P.ViewChannel], deny: [P.Connect] },
          { id: i.client.user.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.Connect, P.ManageChannels] },
        ],
      }).catch((e) => { console.error('[serverstats]', e.message); return null; });
      if (!ch) return fail(i, 'I couldn\'t create the channels — I need **Manage Channels**.');
      s.channels[key] = ch.id;
    }
    s.lastUpdate = Date.now();
    store.save();
    return ok(i, `${Object.values(s.channels).map((id) => `<#${id}>`).join(' ')}\nThey update every 10 minutes. Drag them wherever you like.`, '📊 Server stats created');
  }
  if (sub === 'off') {
    for (const id of Object.values(s.channels)) await (await i.client.channels.fetch(id).catch(() => null))?.delete().catch(() => {});
    s.channels = {};
    store.save();
    return ok(i, 'Counter channels deleted.');
  }
  if (!i.deferred) await i.deferReply({ flags: 64 });
  await update(i.client, i.guildId, true);
  return ok(i, 'Numbers updated.');
}

async function tick(client) {
  for (const gid of store.guildIds()) await update(client, gid);
}

module.exports = { name: 'serverstats', commands: [command], commandNames: ['serverstats'], prefix: 'serverstats', onCommand, tick };
