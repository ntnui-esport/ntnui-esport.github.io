// ─── 🧭 Feature panels ───────────────────────────────────────
// Posted entry messages for the teams that run a feature, so they don't have to go through the Board Panel:
//
//   🎮 Inhouse Staff Panel   (inhouse staff + the board)   live matches, queues, results & players, Control Centre, ⚙️ Settings, 🧰 Setup
//   🏃 aktivHverdag Panel    (Manage Events + the board)   teams & sign-ups, shifts, game approvals, event sync, 🧰 Setup
//   🏆 Tryouts Panel         (Tryout Managers + the board) team recruitment: rounds, applications, sessions, team formation
//
// The buttons open the same private screens and step-by-step actions as the Board Panel (they live in board.js,
// SECTIONS with panel 'inhouse' / 'aktiv'), so every permission check, audit log and confirmation stays the same.
//
// Posting: Board Panel → 🧰 Setup → "Post or Move the … Panel", or the panel's own 🧰 Setup screen → pick a channel.
// Posting in the channel it's already in refreshes it in place; posting somewhere else moves it (the old one is removed).
// Posting or refreshing only touches the panel message itself — never any feature data.

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, EmbedBuilder, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { fail } = require('../util/embeds');
const { BANNER } = require('../util/brand');

const Board = () => require('./board');

const btn = (id, label, emoji, style = ButtonStyle.Primary) => new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);

const PANELS = {
  inhouse: {
    title: '🎮 Inhouse Staff Panel',
    who: 'For inhouse staff and the board',
    status: ['ihlive', 'ihqueue'],
    rows: () => [
      [btn('bd:open:ihlive', 'Live Matches', '🔴'), btn('bd:open:ihqueue', 'Queues', '🕹️'), btn('bd:open:ihplayers', 'Results & Players', '🧾'), btn('cc:open', 'Control Centre', '🎛️', ButtonStyle.Success)],
      [btn('bd:open:ihset', 'Settings', '⚙️', ButtonStyle.Secondary), btn('bd:open:ihsetup', 'Setup', '🧰', ButtonStyle.Secondary)],
    ],
    foot: (gid) => {
      try { const st = require('./inhouse/season').status(gid); return `🏁 ${st.name}${st.startedAt ? ` · started <t:${Math.floor(st.startedAt / 1000)}:D>` : ''}`; } catch { return null; }
    },
  },
  aktiv: {
    title: '🏃 aktivHverdag Panel',
    who: 'For aktivHverdag organisers (Manage Events) and the board',
    status: ['aktiv', 'akgames', 'akshifts'],
    rows: () => [
      [btn('bd:open:akteams', 'Teams & Sign-Ups', '👥'), btn('bd:open:akshifts', 'Shifts', '🗓️'), btn('bd:open:akgames', 'Game Approvals', '🎮'), btn('pn:sync', 'Sync Discord Events', '🔄', ButtonStyle.Success)],
      [btn('bd:open:aksetup', 'Setup', '🧰', ButtonStyle.Secondary)],
    ],
    foot: () => '-# Wednesdays at Arkaden · every team hosts one night per semester',
  },
  tryouts: {
    title: '🏆 Tryouts Panel',
    who: 'For Tryout Managers and the board',
    status: ['tryouts'],
    rows: () => [
      [btn('to:dash', 'Dashboard', '📊'), btn('to:games', 'Games', '🎮'), btn('to:rounds', 'Recruitment Rounds', '📋'), btn('to:newtest', 'Test Mode', '🧪', ButtonStyle.Secondary)],
      [btn('to:setup', 'Setup', '🧰', ButtonStyle.Secondary)],
    ],
    foot: () => '-# Team Recruitment: applications, tryout sessions, trial games, team formation and the joint announcement',
  },
};

const rec = (gid) => (store.guild(gid).panels ??= {});
const statusLines = (gid, kind) => PANELS[kind].status.map((id) => Board().statusOf(gid, id)).filter(Boolean);

/** The posted entry message (Discord "Components V2", like the Board Panel). */
function entryMessage(gid, kind) {
  const p = PANELS[kind];
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const c = new ContainerBuilder().setAccentColor(colors.primary)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BANNER)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${p.title}\nEach button opens a **private menu only you can see**.\n-# ${p.who}. For anyone else the buttons do nothing.`))
    .addSeparatorComponents(sep());
  const st = statusLines(gid, kind);
  if (st.length) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(st.join('\n'))).addSeparatorComponents(sep());
  for (const r of p.rows()) c.addActionRowComponents(new ActionRowBuilder().addComponents(r));
  const foot = p.foot(gid);
  if (foot) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(foot.startsWith('-#') ? foot : `-# ${foot}`));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** The same buttons as a private message (the Board Panel's shortcuts open this). */
function hubMessage(gid, kind) {
  const p = PANELS[kind];
  const where = rec(gid)[kind];
  const lines = [...statusLines(gid, kind), '', where?.channelId ? `-# The posted panel is in <#${where.channelId}>.` : '-# Not posted anywhere yet: 🧰 Setup → "Post or Move the Panel".'];
  return { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(p.title).setDescription(lines.join('\n').trim())],
    components: p.rows().map((r) => new ActionRowBuilder().addComponents(r)) };
}

/**
 * Put a panel message in `channel`, never leaving two behind:
 * same channel as before → edit it in place ("refreshed"); somewhere else → post, pin, then remove the old one ("moved").
 * One at a time per message, so a double click can't post twice.
 */
const placing = new Map();
async function placeMessage(client, old, channel, payload) {
  const key = `${channel?.guildId ?? channel?.guild?.id ?? ''}:${old?.messageId ?? channel?.id}`;
  while (placing.has(key)) await placing.get(key).catch(() => {});
  const job = (async () => {
    if (!channel?.send) return null;
    if (old?.messageId && old.channelId === channel.id) {
      const msg = await channel.messages?.edit(old.messageId, payload).catch(() => null);
      if (msg) return { message: { ...msg, id: msg.id ?? old.messageId }, how: 'refreshed' };
    }
    const msg = await channel.send(payload).catch(() => null);
    if (!msg) return null;
    await msg.pin?.().catch(() => {});
    let how = 'posted';
    if (old?.messageId && old.channelId !== channel.id) {
      const oc = await client.channels.fetch(old.channelId).catch(() => null);
      await oc?.messages?.delete(old.messageId).catch(() => {});
      how = 'moved';
    }
    return { message: msg, how };
  })();
  placing.set(key, job);
  try { return await job; } finally { placing.delete(key); }
}

async function post(client, gid, kind, channel) {
  const res = await placeMessage(client, rec(gid)[kind], channel, entryMessage(gid, kind));
  if (!res) return null;
  rec(gid)[kind] = { channelId: channel.id, messageId: res.message.id };
  store.save();
  return res;
}

/** Update the posted panels' status lines (never posts a new message). */
async function refresh(client, gid) {
  for (const kind of Object.keys(PANELS)) {
    const r = rec(gid)[kind];
    if (!r?.messageId) continue;
    const ch = await client.channels.fetch(r.channelId).catch(() => null);
    await ch?.messages?.edit(r.messageId, entryMessage(gid, kind)).catch(() => {});
  }
}

async function onButton(i) {
  const [, action, kind] = i.customId.split(':');
  const gid = i.guildId;
  const B = Board();

  if (action === 'sync') { // 🔄 aktivHverdag: create or fix the Discord events now
    const act = B.findAction('aktivhverdag syncevents');
    if (!B.canPanel(i, 'aktiv') || !act) return fail(i, B.DENIED.aktiv);
    return B.startAction(i, act);
  }

  if (!PANELS[kind]) return fail(i, 'That panel no longer exists.');
  if (!B.canPanel(i, kind)) return fail(i, B.DENIED[kind]);

  if (action === 'hub') return i.reply(hubMessage(gid, kind));

  if (action === 'post') {
    const where = rec(gid)[kind];
    return i.reply({ flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
      embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`📌 Post the ${PANELS[kind].title.slice(3)}`)
        .setDescription([
          'Pick the channel the panel should live in (e.g. the staff channel).',
          where?.channelId ? `It's in <#${where.channelId}> now. Pick that channel again to **refresh** it, or another one to **move** it there.` : 'It isn\'t posted anywhere yet.',
          '-# Posting never changes any settings or data, and there\'s only ever one panel.',
        ].join('\n'))],
      components: [new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`pn:postpick:${kind}`).setChannelTypes(0).setPlaceholder('Pick a channel'))] });
  }

  if (action === 'postpick') {
    const id = i.channels?.first()?.id ?? i.values?.[0];
    const ch = id ? await i.client.channels.fetch(id).catch(() => null) : null;
    if (!ch) return fail(i, 'I can\'t see that channel.');
    await i.deferUpdate?.().catch(() => {});
    const res = await post(i.client, gid, kind, ch);
    const text = !res ? `I couldn't post in ${ch} — check that I can send messages there.`
      : res.how === 'refreshed' ? `The panel in ${ch} is refreshed. Nothing else was changed.`
        : `The panel is ${res.how === 'moved' ? 'moved to' : 'posted and pinned in'} ${ch}.${res.how === 'moved' ? ' The old one was removed.' : ''}`;
    const payload = { embeds: [new EmbedBuilder().setColor(res ? colors.success : colors.danger).setDescription(`${res ? '✅' : '⚠️'} ${text}`)], components: [] };
    return i.deferred ? i.editReply(payload) : i.update(payload);
  }
  return fail(i, 'That button is from an older version. Open the panel again.');
}

let lastRefresh = 0;
async function tick(client) {
  if (Date.now() - lastRefresh < 5 * 60_000) return;
  lastRefresh = Date.now();
  for (const gid of store.guildIds()) if (Object.keys(store.guild(gid).panels ?? {}).length) await refresh(client, gid).catch(() => {});
}

module.exports = { name: 'panels', prefix: 'pn', commands: [], commandNames: [], onButton, tick, entryMessage, hubMessage, placeMessage, post, refresh, PANELS };
