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

/** "Manager Dashboard" link (the web dashboard, 2.2), only when the website is set up (RECRUIT_PUBLIC_URL). */
function dashLink() {
  let url = null;
  try { url = require('./tryouts/web/manage-api').dashboardUrl(); } catch { /* web part not loaded */ }
  return url ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel('Manager Dashboard').setEmoji('🌐')] : [];
}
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
      [btn('to:guide:0', 'Manager Guide', '📘', ButtonStyle.Secondary), btn('to:setup', 'Setup', '🧰', ButtonStyle.Secondary), ...dashLink()],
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

// ── Where each posted panel's message is remembered (2.1) ──
// placeMessage records the new message id INSIDE the lock (and saves it to disk) as soon as Discord confirms it, so a
// second click, a refresh, a restart or a crash right after posting can never lose track of it and post a second one.
const REFS = {
  board: { get: (gid) => { const b = store.guild(gid).board ?? {}; return b.panelChannelId ? { channelId: b.panelChannelId, messageId: b.panelMessageId } : null; },
    set: (gid, r) => Object.assign((store.guild(gid).board ??= { warnings: {} }), { panelChannelId: r.channelId, panelMessageId: r.messageId, panelUpdatedAt: Date.now(), panelBroken: null }) },
  recruit: { get: (gid) => store.guild(gid).recruitment?.panel ?? null, set: (gid, r) => { (store.guild(gid).recruitment ??= {}).panel = { ...r, updatedAt: Date.now() }; } },
  registration: { get: (gid) => store.guild(gid).inhouse?.registrationPanel ?? null, set: (gid, r) => { store.guild(gid).inhouse.registrationPanel = { ...r, updatedAt: Date.now() }; } },
  tickets: { get: (gid) => store.guild(gid).tickets?.panel ?? null, set: (gid, r) => { store.guild(gid).tickets.panel = { ...r, updatedAt: Date.now() }; } },
  feedback: { get: (gid) => store.guild(gid).feedback?.panel ?? null, set: (gid, r) => { (store.guild(gid).feedback ??= {}).panel = { ...r, updatedAt: Date.now() }; } },
};
for (const kind of ['inhouse', 'aktiv', 'tryouts']) REFS[kind] = { get: (gid) => rec(gid)[kind] ?? null, set: (gid, r) => { rec(gid)[kind] = { ...r, updatedAt: Date.now() }; } };
const refOf = (lockKey) => { const m = /^panel:([^:]+):([^:]+)$/.exec(lockKey ?? ''); return m && REFS[m[2]] ? { gid: m[1], name: m[2], ...REFS[m[2]] } : null; };

/** The custom ids in a payload: used to recognise copies of the same panel in a channel. */
function signature(payload) {
  const ids = new Set();
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { const j = typeof o.toJSON === 'function' ? o.toJSON() : o; if (j !== o) return walk(j); if (typeof o.custom_id === 'string') ids.add(o.custom_id); for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v); } };
  walk(payload?.components ?? []);
  return [...ids].slice(0, 6);
}
const sameSignature = (msg, sig) => {
  if (!sig?.length) return false;
  const have = new Set(signature({ components: msg?.components ?? [] }));
  return sig.slice(0, 3).every((id) => have.has(id));
};

// Old panel messages that couldn't be removed (missing permission, Discord down): kept here, retried by the tick,
// listed in the Panel Directory with a "Remove Old Copies" button. Never forgotten silently.
const staleList = (gid) => (store.guild(gid).staleMessages ??= []);
function addStale(gid, entry) {
  const list = staleList(gid);
  if (!list.some((x) => x.messageId === entry.messageId)) list.push({ tries: 0, at: Date.now(), ...entry });
  if (list.length > 50) list.splice(0, list.length - 50);
}
/** Try to remove every old copy now. → { removed, left } */
async function removeStale(client, gid) {
  const list = staleList(gid);
  let removed = 0;
  for (const x of [...list]) {
    const oc = await Dc.fetchChannel(client, x.channelId);
    let gone = oc.error === 'gone';
    if (oc.channel) { try { await oc.channel.messages.delete(x.messageId); gone = true; } catch (err) { gone = Dc.isGone(err); x.problem = Dc.isDenied(err) ? 'missing Manage Messages' : 'Discord didn\'t answer'; } }
    else if (!gone) x.problem = oc.error === 'denied' ? 'no access to the channel' : 'Discord didn\'t answer';
    x.tries = (x.tries ?? 0) + 1;
    x.lastTry = Date.now();
    if (gone) { list.splice(list.indexOf(x), 1); removed++; }
  }
  store.save();
  return { removed, left: list.length };
}

/**
 * Put a panel message in `channel`, never leaving two behind (2.0: locked and honest about what happened):
 *   same channel as before → edit it in place ("refreshed"); if that message was deleted → post a new one ("reposted");
 *   somewhere else → post, pin, then remove the old one ("moved").
 * `old` may be a function: it is called INSIDE the lock, so a second click sees what the first one stored.
 * A temporary Discord failure while editing never posts a duplicate: it returns { failed: true, reason: 'temporary' }.
 * The result says whether pinning and removing the old message really worked (pinned / oldRemoved).
 * lockKey: one lock per panel (e.g. 'panel:<guild>:board'); defaults to the channel.
 *
 * 2.1: for the known panels (lockKey 'panel:<guild>:<name>', see REFS) the new message id is recorded and saved inside
 * the lock. Before posting, a journal entry is saved to disk; if the bot dies while Discord is posting, the next
 * start finds the journal and removes the extra copy (recoverJournal). Old messages that can't be removed are kept in
 * the stale list and retried.
 */
async function placeMessage(client, old, channel, payload, { lockKey } = {}) {
  const gid = channel?.guildId ?? channel?.guild?.id ?? '';
  const key = lockKey ?? `place:${gid}:${channel?.id}`;
  return withLock(key, async () => {
    const ref = refOf(key);
    const prev = typeof old === 'function' ? old() : (old ?? ref?.get(gid) ?? null);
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
    // write-ahead: if we die while Discord is posting, the next start knows to look for (and remove) the extra copy
    const journal = (store.guild(gid).panelJournal ??= {});
    journal[key] = { channelId: channel.id, startedAt: Date.now(), sig: signature(payload), keepId: prev?.channelId === channel.id ? prev.messageId ?? null : null };
    try { store.persist('the panel journal'); } catch (err) { delete journal[key]; return { failed: true, reason: 'save', error: err.message }; }
    let msg;
    try { msg = await channel.send(payload); } catch (err) {
      const k = Dc.kind(err);
      if (k !== 'temporary') { delete journal[key]; store.save(); } // definitely not posted; a timeout may have posted it: recovery checks
      return { failed: true, reason: k, error: Dc.code(err) || String(err?.message ?? err).slice(0, 120) };
    }
    if (!msg) return { failed: true, reason: 'temporary' };
    if (ref) { ref.set(gid, { channelId: channel.id, messageId: msg.id }); }
    delete journal[key];
    store.save(); // (best effort: if this save fails, the journal on disk lets the next start clean up)
    const pinned = msg.pin ? await msg.pin().then(() => true).catch(() => false) : false;
    let oldRemoved = null;
    if (how === 'replaced') {
      try { await channel.messages.delete(prev.messageId); oldRemoved = true; } catch (err) { oldRemoved = Dc.isGone(err); }
      if (!oldRemoved) addStale(gid, { channelId: channel.id, messageId: prev.messageId, name: ref?.name ?? key });
    }
    if (prev?.messageId && prev.channelId !== channel.id) {
      how = 'moved';
      const oc = await Dc.fetchChannel(client, prev.channelId);
      if (oc.channel) {
        try { await oc.channel.messages.delete(prev.messageId); oldRemoved = true; } catch (err) { oldRemoved = Dc.isGone(err); }
      } else oldRemoved = oc.error === 'gone'; // the old channel is gone, so the old panel is gone too
      if (!oldRemoved) addStale(gid, { channelId: prev.channelId, messageId: prev.messageId, name: ref?.name ?? key });
    }
    if (oldRemoved === false) store.save();
    return { message: msg, how, pinned, oldRemoved };
  });
}
/**
 * After a restart: a journal entry means the bot stopped while posting a panel. Copies of that panel posted by the
 * bot after that moment, other than the one it remembers, are removed (or listed as stale when that fails).
 * When the remembered one is gone, the newest copy is adopted instead of posting yet another.
 */
async function recoverJournal(client, gid) {
  const journal = store.guild(gid).panelJournal ?? {};
  const out = { checked: 0, removed: 0, adopted: 0, stale: 0 };
  for (const [key, j] of Object.entries(journal)) {
    if (require('../util/lock').busy(key)) continue; // still posting right now
    out.checked++;
    const oc = await Dc.fetchChannel(client, j.channelId);
    if (oc.error === 'temporary' || oc.error === 'denied') continue; // try again later
    if (!oc.channel) { delete journal[key]; continue; }
    const recent = await oc.channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!recent) continue;
    const me = client.user?.id;
    const ref = refOf(key);
    const keep = ref?.get(gid);
    const copies = [...recent.values()].filter((m) => (!me || m.author?.id === me) && (m.createdTimestamp ?? 0) >= j.startedAt - 5000 && sameSignature(m, j.sig))
      .sort((a, b) => (b.createdTimestamp ?? 0) - (a.createdTimestamp ?? 0));
    let keepId = keep?.channelId === j.channelId ? keep.messageId : null;
    const keptExists = keepId && (recent.has?.(keepId) || (await Dc.fetchMessage(oc.channel, keepId)).message);
    if (!keptExists && copies.length && ref) { keepId = copies[0].id; ref.set(gid, { channelId: j.channelId, messageId: keepId }); out.adopted++; }
    for (const m of copies) {
      if (m.id === keepId) continue;
      try { await oc.channel.messages.delete(m.id); out.removed++; } catch (err) { if (!Dc.isGone(err)) { addStale(gid, { channelId: j.channelId, messageId: m.id, name: ref?.name ?? key }); out.stale++; } }
    }
    delete journal[key];
  }
  if (out.checked) store.save();
  return out;
}
/** A short, honest sentence about what placeMessage did. */
function placeText(res, ch) {
  if (!res || res.failed) {
    return res?.reason === 'denied' ? `I'm not allowed to post in ${ch}. Give me **View Channel**, **Send Messages**, **Embed Links** and **Attach Files** there.`
      : res?.reason === 'temporary' ? `Discord didn't answer just now, so I changed nothing (no second panel was posted). Try again in a minute.`
        : res?.reason === 'save' ? `I can't save to disk right now (${res.error}), so I didn't post anything. Check the disk space in SparkedHost.`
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
  rec(gid)[kind] = { ...(rec(gid)[kind] ?? {}), channelId: channel.id, messageId: res.message.id, updatedAt: Date.now() };
  delete rec(gid)[kind].broken;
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
let lastStale = 0;
async function tick(client) {
  // restart recovery first (cheap when there's nothing in the journal)
  for (const gid of store.guildIds()) if (Object.keys(store.guild(gid).panelJournal ?? {}).length) await recoverJournal(client, gid).catch(() => {});
  if (Date.now() - lastStale > 60 * 60_000) { // old copies that couldn't be removed: retry hourly
    lastStale = Date.now();
    for (const gid of store.guildIds()) if (store.guild(gid).staleMessages?.length) await removeStale(client, gid).catch(() => {});
  }
  if (Date.now() - lastRefresh < 5 * 60_000) return;
  lastRefresh = Date.now();
  for (const gid of store.guildIds()) if (Object.keys(store.guild(gid).panels ?? {}).length) await refresh(client, gid).catch(() => {});
}

module.exports = { name: 'panels', prefix: 'pn', commands: [], commandNames: [], onButton, tick, entryMessage, hubMessage, placeMessage, placeText, post, refresh, recoverJournal, addStale, removeStale, staleList, signature, REFS, PANELS };
