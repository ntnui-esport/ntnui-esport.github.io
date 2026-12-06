// ─── 1. Twitch live announcements ───────────────────────────
// Polls Twitch's Helix "Get Streams" endpoint. When a tracked streamer goes live
// the bot posts an embed (pinging the chosen role). When they go offline, the
// embed is deleted again.

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail, info, rolePing } = require('../util/embeds');

const CLIENT_ID = process.env.TWITCH_CLIENT_ID;
const CLIENT_SECRET = process.env.TWITCH_CLIENT_SECRET;
const POLL_MS = Math.max(30, Number(process.env.TWITCH_POLL_SECONDS) || 60) * 1000;
// Twitch occasionally reports a live stream as offline for one check. Require this
// many offline checks in a row before deleting the announcement.
const OFFLINE_CHECKS_BEFORE_DELETE = 2;
// Refresh viewer count / title on the live embed at most this often.
const REFRESH_MS = 5 * 60_000;

let token = null;
let tokenExpires = 0;

const http = require('../util/http');
http.configure('twitch', { limits: [{ max: 700, ms: 60_000 }] }); // Twitch allows 800 per minute per app

async function getToken() {
  if (token && Date.now() < tokenExpires - 60_000) return token;
  const res = await http.request('https://id.twitch.tv/oauth2/token', {
    service: 'twitch', method: 'POST', retries: 1,
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, grant_type: 'client_credentials' }),
  });
  if (!res.ok || !res.body?.access_token) throw new Error(`Twitch token request failed (${res.status || res.kind})${res.kind === 'auth' || res.kind === 'bad_request' ? ' — check TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET' : ''}`);
  token = res.body.access_token;
  tokenExpires = Date.now() + (Number(res.body.expires_in) || 3600) * 1000;
  return token;
}

async function helix(endpoint, params, retry = true) {
  const url = new URL(`https://api.twitch.tv/helix/${endpoint}`);
  for (const [k, v] of params) url.searchParams.append(k, v);
  const res = await http.request(url.toString(), { service: 'twitch', dedupe: false, retries: 1, headers: { 'Client-Id': CLIENT_ID, Authorization: `Bearer ${await getToken()}` } });
  if (res.status === 401 && retry) {
    token = null;
    return helix(endpoint, params, false);
  }
  if (!res.ok) throw new Error(`Twitch API ${endpoint} → ${res.status || res.kind}`);
  return res.body?.data ?? [];
}

const configured = () => Boolean(CLIENT_ID && CLIENT_SECRET);

// ── Embeds ──────────────────────────────────────────────────
function liveEmbed(streamer, stream) {
  const thumb = stream.thumbnail_url.replace('{width}x{height}', '1280x720') + `?t=${Date.now()}`;
  const url = `https://twitch.tv/${streamer.login}`;
  const e = new EmbedBuilder()
    .setColor(colors.twitch)
    .setAuthor({ name: `${streamer.displayName} is now LIVE on Twitch!`, iconURL: streamer.avatar || undefined, url })
    .setTitle(stream.title?.slice(0, 256) || 'Live now!')
    .setURL(url)
    .addFields(
      { name: '🎮 Playing', value: stream.game_name || 'Just Chatting', inline: true },
      { name: '👀 Viewers', value: String(stream.viewer_count ?? 0), inline: true },
      { name: '⏱️ Started', value: `<t:${Math.floor(new Date(stream.started_at).getTime() / 1000)}:R>`, inline: true },
    )
    .setImage(thumb)
    .setFooter({ text: 'This announcement disappears when the stream ends' })
    .setTimestamp(new Date(stream.started_at));
  if (streamer.avatar) e.setThumbnail(streamer.avatar);
  if (streamer.discordUserId) e.setDescription(`<@${streamer.discordUserId}> just went live — come say hi! 💜`);
  return e;
}

function watchButton(login) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Watch Stream').setEmoji('📺').setURL(`https://twitch.tv/${login}`),
  );
}

// ── Polling ─────────────────────────────────────────────────
let polling = false;

async function poll(client) {
  if (!configured() || polling) return;
  polling = true;
  try {
    const ids = new Set();
    for (const gid of store.guildIds()) {
      for (const s of Object.values(store.guild(gid).twitch.streamers)) ids.add(s.userId);
    }
    if (!ids.size) return;

    const liveNow = new Map();
    const all = [...ids];
    for (let i = 0; i < all.length; i += 100) {
      const batch = all.slice(i, i + 100);
      const data = await helix('streams', [...batch.map((id) => ['user_id', id]), ['first', '100']]);
      for (const s of data) if (s.type === 'live') liveNow.set(s.user_id, s);
    }

    for (const gid of store.guildIds()) {
      const t = store.guild(gid).twitch;
      if (!t.channelId) continue;

      for (const streamer of Object.values(t.streamers)) {
        const stream = liveNow.get(streamer.userId);
        const posted = t.live[streamer.userId];

        if (stream && (!posted || posted.streamId !== stream.id)) {
          if (posted) await deleteMessage(client, posted);
          const channel = await client.channels.fetch(t.channelId).catch(() => null);
          if (!channel) continue;
          const msg = await channel.send({
            ...rolePing(gid, t.roleId),
            embeds: [liveEmbed(streamer, stream)],
            components: [watchButton(streamer.login)],
          }).catch((e) => console.error('[twitch] could not post', e.message));
          if (msg) {
            t.live[streamer.userId] = { channelId: channel.id, messageId: msg.id, streamId: stream.id, misses: 0, lastEdit: Date.now(), title: stream.title, game: stream.game_name };
          }
        } else if (stream && posted) {
          posted.misses = 0;
          const changed = posted.title !== stream.title || posted.game !== stream.game_name;
          if (changed || Date.now() - posted.lastEdit > REFRESH_MS) {
            const channel = await client.channels.fetch(posted.channelId).catch(() => null);
            await channel?.messages.edit(posted.messageId, { embeds: [liveEmbed(streamer, stream)], components: [watchButton(streamer.login)] }).catch(() => {});
            Object.assign(posted, { lastEdit: Date.now(), title: stream.title, game: stream.game_name });
          }
        } else if (!stream && posted) {
          posted.misses = (posted.misses || 0) + 1;
          if (posted.misses >= OFFLINE_CHECKS_BEFORE_DELETE) {
            await deleteMessage(client, posted);
            delete t.live[streamer.userId];
          }
        }
      }
    }
    store.save();
  } catch (err) {
    console.error('[twitch] poll failed:', err.message);
  } finally {
    polling = false;
  }
}

async function deleteMessage(client, posted) {
  const channel = await client.channels.fetch(posted.channelId).catch(() => null);
  await channel?.messages.delete(posted.messageId).catch(() => {});
}

// ── Commands ────────────────────────────────────────────────
const command = new SlashCommandBuilder()
  .setName('twitch')
  .setDescription('Twitch live announcements')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((s) => s.setName('setup').setDescription('Choose where live announcements go and which role gets pinged')
    .addChannelOption((o) => o.setName('channel').setDescription('Announcement channel').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addRoleOption((o) => o.setName('ping_role').setDescription('Role to ping when someone goes live')))
  .addSubcommand((s) => s.setName('add').setDescription('Track a Twitch streamer')
    .addStringOption((o) => o.setName('twitch_name').setDescription('Their Twitch username').setRequired(true))
    .addUserOption((o) => o.setName('member').setDescription('Their Discord account (optional, shown in the alert)')))
  .addSubcommand((s) => s.setName('remove').setDescription('Stop tracking a streamer')
    .addStringOption((o) => o.setName('twitch_name').setDescription('Their Twitch username').setRequired(true)))
  .addSubcommand((s) => s.setName('list').setDescription('Show tracked streamers'));

async function onCommand(i) {
  const t = store.guild(i.guildId).twitch;
  const sub = i.options.getSubcommand();

  if (sub === 'setup') {
    const channel = i.options.getChannel('channel', true);
    const role = i.options.getRole('ping_role');
    t.channelId = channel.id;
    t.roleId = role?.id ?? null;
    store.save();
    return ok(i, `Live alerts will be posted in ${channel}${role ? ` and ping ${role}` : ' (no role ping)'}.`, '📺 Twitch alerts set up');
  }

  if (!configured()) return fail(i, 'Add `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` to the `.env` file and restart the bot first.');

  if (sub === 'add') {
    const login = i.options.getString('twitch_name', true).toLowerCase().replace(/^@/, '').replace(/.*twitch\.tv\//, '').trim();
    const member = i.options.getUser('member');
    if (!i.deferred) await i.deferReply({ flags: 64 });
    let user;
    try {
      [user] = await helix('users', [['login', login]]);
    } catch (e) {
      return fail(i, `Couldn't reach Twitch: ${e.message}`);
    }
    if (!user) return fail(i, `No Twitch user called **${login}** exists.`);
    t.streamers[user.id] = {
      userId: user.id, login: user.login, displayName: user.display_name,
      avatar: user.profile_image_url, discordUserId: member?.id ?? null,
    };
    store.save();
    poll(i.client);
    return ok(i, `Now tracking **[${user.display_name}](https://twitch.tv/${user.login})**${member ? ` (${member})` : ''}.`, '💜 Streamer added');
  }

  if (sub === 'remove') {
    const login = i.options.getString('twitch_name', true).toLowerCase().trim();
    const entry = Object.values(t.streamers).find((s) => s.login === login);
    if (!entry) return fail(i, `**${login}** isn't on the list.`);
    if (t.live[entry.userId]) {
      await deleteMessage(i.client, t.live[entry.userId]);
      delete t.live[entry.userId];
    }
    delete t.streamers[entry.userId];
    store.save();
    return ok(i, `Stopped tracking **${entry.displayName}**.`, '🗑️ Streamer removed');
  }

  if (sub === 'list') {
    const list = Object.values(t.streamers);
    const lines = list.map((s) => `${t.live[s.userId] ? '🔴' : '⚫'} [${s.displayName}](https://twitch.tv/${s.login})${s.discordUserId ? ` — <@${s.discordUserId}>` : ''}`);
    return info(i,
      `**Channel:** ${t.channelId ? `<#${t.channelId}>` : '*not set — use /twitch setup*'}\n**Ping:** ${t.roleId ? `<@&${t.roleId}>` : '*none*'}\n\n${lines.join('\n') || '*No streamers yet — use /twitch add*'}`,
      `📺 Tracked streamers (${list.length})`);
  }
}

function init(client) {
  if (!configured()) {
    console.warn('[twitch] TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET not set — live alerts disabled.');
    return;
  }
  poll(client);
  setInterval(() => poll(client), POLL_MS);
}

module.exports = { name: 'twitch', commands: [command], commandNames: ['twitch'], prefix: 'twitch', onCommand, init };
