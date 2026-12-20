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
const { bannerFor } = require('../util/brand');
const { withLock } = require('../util/lock');
const Dc = require('../util/dc');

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
    banner: 'tryouts-staff',
    title: '🏆 Tryouts Panel',
    who: 'For Tryout Managers and the board',
    status: ['tryouts'],
    rows: () => [
      [btn('to:dash', 'Dashboard', '📊'), btn('to:games', 'Games', '🎮'), btn('to:rounds', 'Recruitment Rounds', '📋'), btn('to:newtest', 'Test Mode', '🧪', ButtonStyle.Secondary)],
      [btn('to:guide:0', 'Manager Guide', '📘', ButtonStyle.Secondary), btn('to:setup', 'Setup', '🧰', ButtonStyle.Secondary)],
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
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bannerFor(p.banner ?? kind))))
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
 * Put a panel message in `channel`, never leaving two behind (2.0: locked and honest about what happened):
 *   same channel as before → edit it in place ("refreshed"); if that message was deleted → post a new one ("reposted");
 *   somewhere else → post, pin, then remove the old one ("moved").
 * `old` may be a function: it is called INSIDE the lock, so a second click sees what the first one stored.
 * A temporary Discord failure while editing never posts a duplicate: it returns { failed: true, reason: 'temporary' }.
 * The result says whether pinning and removing the old message really worked (pinned / oldRemoved).
 * lockKey: one lock per panel (e.g. 'panel:<guild>:board'); defaults to the channel.
 */
async function placeMessage(client, old, channel, payload, { lockKey } = {}) {
  const gid = channel?.guildId ?? channel?.guild?.id ?? '';
  return withLock(lockKey ?? `place:${gid}:${channel?.id}`, async () => {
    const prev = typeof old === 'function' ? old() : old;
    if (!channel?.send) return { failed: true, reason: 'gone' };
    let how = 'posted';
    if (prev?.messageId && prev.channelId === channel.id) {
      try {
        const msg = await channel.messages.edit(prev.messageId, payload);
        return { message: { ...msg, id: msg?.id ?? prev.messageId }, how: 'refreshed', pinned: null, oldRemoved: null };
      } catch (err) {
        const k = Dc.kind(err);
        if (k === 'temporary' || k === 'denied') return { failed: true, reason: k, error: Dc.code(err) || String(err?.message ?? err).slice(0, 120) };
        how = k === 'gone' ? 'reposted' : 'replaced'; // deleted by someone → post a fresh one; can't be edited (old layout) → replace it
      }
    }
    let msg;
    try { msg = await channel.send(payload); } catch (err) { return { failed: true, reason: Dc.kind(err), error: Dc.code(err) || String(err?.message ?? err).slice(0, 120) }; }
    if (!msg) return { failed: true, reason: 'temporary' };
    const pinned = msg.pin ? await msg.pin().then(() => true).catch(() => false) : false;
    let oldRemoved = null;
    if (how === 'replaced') { try { await channel.messages.delete(prev.messageId); oldRemoved = true; } catch (err) { oldRemoved = Dc.isGone(err); } }
    if (prev?.messageId && prev.channelId !== channel.id) {
      how = 'moved';
      const oc = await Dc.fetchChannel(client, prev.channelId);
      if (oc.channel) {
        try { await oc.channel.messages.delete(prev.messageId); oldRemoved = true; } catch (err) { oldRemoved = Dc.isGone(err); }
      } else oldRemoved = oc.error === 'gone'; // the old channel is gone, so the old panel is gone too
    }
    return { message: msg, how, pinned, oldRemoved };
  });
}
/** A short, honest sentence about what placeMessage did. */
function placeText(res, ch) {
  if (!res || res.failed) {
    return res?.reason === 'denied' ? `I'm not allowed to post in ${ch}. Give me **View Channel**, **Send Messages**, **Embed Links** and **Attach Files** there.`
      : res?.reason === 'temporary' ? `Discord didn't answer just now, so I changed nothing (no second panel was posted). Try again in a minute.`
        : `I couldn't post in ${ch}.`;
  }
  const pin = res.pinned === false ? ' I couldn\'t pin it (I need **Pin Messages**); it works fine unpinned.' : '';
  if (res.how === 'refreshed') return `The panel in ${ch} is refreshed. Nothing else was changed.`;
  if (res.how === 'replaced') return `The panel in ${ch} is replaced with the new layout.${res.oldRemoved ? '' : ' ⚠️ I couldn\'t remove the old one: delete it by hand.'}${pin}`;
  if (res.how === 'reposted') return `The old panel in ${ch} had been deleted, so I posted a new one.${pin}`;
  if (res.how === 'moved') return `The panel is moved to ${ch}.${res.oldRemoved ? ' The old one was removed.' : ' ⚠️ I couldn\'t remove the old one: delete it by hand.'}${pin}`;
  return `The panel is posted in ${ch}.${res.pinned ? ' It\'s pinned.' : pin}`;
}

async function post(client, gid, kind, channel) {
  const res = await placeMessage(client, () => rec(gid)[kind], channel, entryMessage(gid, kind), { lockKey: `panel:${gid}:${kind}` });
  if (res.failed) return res;
  rec(gid)[kind] = { channelId: channel.id, messageId: res.message.id, updatedAt: Date.now() };
  store.save();
  return res;
}

/**
 * Update the posted panels' status lines (never posts a new message). A panel whose message or channel was deleted
 * is marked broken (the Panel Directory shows it with a Repair button); a temporary failure changes nothing.
 */
async function refresh(client, gid) {
  for (const kind of Object.keys(PANELS)) {
    const r = rec(gid)[kind];
    if (!r?.messageId) continue;
    await withLock(`panel:${gid}:${kind}`, async () => {
      const cur = rec(gid)[kind];
      if (!cur?.messageId) return;
      const oc = await Dc.fetchChannel(client, cur.channelId);
      if (!oc.channel) { if (oc.error !== 'temporary') cur.broken = { at: Date.now(), reason: oc.error === 'gone' ? 'channel deleted' : 'no access to the channel' }; store.save(); return; }
      try {
        await oc.channel.messages.edit(cur.messageId, entryMessage(gid, kind));
        cur.updatedAt = Date.now();
        if (cur.broken) delete cur.broken;
      } catch (err) {
        if (Dc.kind(err) !== 'temporary') cur.broken = { at: Date.now(), reason: Dc.isGone(err) ? 'message deleted' : Dc.isDenied(err) ? 'no permission to edit it' : 'can\'t be edited (post it again)' };
      }
      store.save();
    });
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
    const text = placeText(res, ch);
    const okay = !res.failed;
    const payload = { embeds: [new EmbedBuilder().setColor(okay ? colors.success : colors.danger).setDescription(`${okay ? '✅' : '⚠️'} ${text}`)], components: [] };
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

module.exports = { name: 'panels', prefix: 'pn', commands: [], commandNames: [], onButton, tick, entryMessage, hubMessage, placeMessage, placeText, post, refresh, PANELS };
