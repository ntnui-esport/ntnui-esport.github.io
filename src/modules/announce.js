// ─── 📢 Announcement builder (2.0) ───────────────────────────────
// Board Panel → ⚡ Post an Announcement:
//   1. pick a template (built-in or one the board saved)   2. fill in a short form
//   3. see an exact PREVIEW, pick the channel and (optionally) a role to ping   4. Send Now, or Schedule it
// Scheduled posts are kept in the data file and sent by the 30-second scheduler, exactly once: an item is marked
// "sending" (written straight to disk) before the Discord call, and an item found "sending" after a restart is NOT
// sent again: the board is told to check instead (a duplicate announcement is worse than a late one).
// 2.1: the "sending" mark must really be on disk (store.persist) before posting, otherwise the post waits for the next
// tick. A Discord answer that is ambiguous (timeout / 5xx: the post may or may not be there) is checked by looking at
// the channel, and never re-sent blindly. Drafts are claimed before any waiting, so a double click posts or schedules
// once. Scheduled posts can be opened, edited (the edit replaces the old one only if it hasn't gone out yet) and
// cancelled; failed or unclear ones can be sent again after checking.
// Prefix: an. Board only.

const {
  ActionRowBuilder, ButtonStyle, ChannelSelectMenuBuilder, RoleSelectMenuBuilder, ChannelType, EmbedBuilder, MessageFlags,
} = require('discord.js');
const store = require('../store');
const ui = require('../util/ui');
const { parseWhen } = require('../util/time');
const { colors } = require('../config');
const TU = () => require('./tryouts/ui');
const Board = () => require('./board');

const BUILTIN = {
  general: { label: 'General News', emoji: '📢', title: '📢 ', body: 'Hi everyone!\n\n' },
  event: { label: 'Event', emoji: '📅', title: '📅 ', body: '**When:** \n**Where:** \n\nWhat we\'ll do: \n\nEveryone is welcome!' },
  recruitment: { label: 'Team Recruitment', emoji: '🏆', title: '🏆 Team Recruitment Is Open', body: 'Want to play for NTNUI E-Sport? Applications are open now. With Competitive and Community Teams, we\'ll try to find a place for every rank.\n\nApply in the recruitment channel or on ntnuiesport.com/tryouts.' },
  inhouse: { label: 'Inhouse Night', emoji: '🎮', title: '🎮 Inhouse Night', body: 'In-houses are free for everyone in the Discord.\n\n**League:** Fridays 19:00\n**Valorant:** Sundays 19:00\n\nRegister and join the queue in the inhouse channels.' },
  reminder: { label: 'Reminder', emoji: '⏰', title: '⏰ Reminder: ', body: '' },
  blank: { label: 'Blank', emoji: '✉️', title: '', body: '' },
};
const data = (gid) => { const b = (store.guild(gid).board ??= { warnings: {} }); b.annTemplates ??= {}; b.scheduledPosts ??= []; return b; };
const drafts = new Map(); // token → draft (15 minutes)
const tok = () => Math.random().toString(36).slice(2, 10);
const sweep = () => { for (const [k, v] of drafts) if (Date.now() - (v.touched ?? v.born) > 30 * 60_000) drafts.delete(k); };

function templates(gid) {
  const own = Object.entries(data(gid).annTemplates).map(([id, t]) => ({ id: `own-${id}`, label: `⭐ ${t.label}`, emoji: '⭐', title: t.title, body: t.body }));
  return [...Object.entries(BUILTIN).map(([id, t]) => ({ id, ...t })), ...own];
}
function embedOf(d) {
  const e = new EmbedBuilder().setColor(colors.primary).setTitle(ui.fit(d.title || 'Announcement', 256)).setDescription(ui.fit(d.body || '\u200b', 4096));
  if (d.image) e.setImage(d.image);
  return e;
}
function payloadOf(gid, d) {
  const ping = d.roleId ? (d.roleId === gid ? '@everyone' : `<@&${d.roleId}>`) : undefined;
  return { content: ping, embeds: [embedOf(d)], allowedMentions: d.roleId ? (d.roleId === gid ? { parse: ['everyone'] } : { roles: [d.roleId] }) : { parse: [] } };
}

function startScreen(gid, top) {
  const list = templates(gid);
  const sched = data(gid).scheduledPosts.filter((x) => x.status === 'scheduled');
  return {
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '📢 Post an Announcement', lines: [top, 'Pick a template to start from. You\'ll see a **preview** before anything is posted, and you can post it now or schedule it.', sched.length ? `\n🕓 **${sched.length} scheduled**: ${sched.slice(0, 3).map((x) => `${ui.fit(x.title, 40)} ${ui.ts(x.at, 'R')}`).join(' · ')}` : null].filter(Boolean), note: 'Templates marked ⭐ were saved by the board.' })],
    components: [
      TU().menu('an:tpl', 'Pick a template', list.map((t) => ({ label: t.label.replace(/^⭐ /, ''), value: t.id, emoji: t.emoji }))),
      ui.buttons([['an:list', `Scheduled (${sched.length})`, '🕓', ButtonStyle.Secondary], ['an:tpls', 'Manage Saved Templates', '⭐', ButtonStyle.Secondary]]),
    ].filter(Boolean),
  };
}
function formModal(d) {
  return TU().modal(`an:form:${d.token}`, 'Announcement', [
    TU().textField('title', 'Title', { value: d.title, max: 200, required: true, placeholder: 'e.g. 📅 Sukkerhuset Night' }),
    TU().textField('body', 'Message', { value: d.body, max: 3500, long: true, required: true }),
    TU().textField('image', 'Picture link (optional)', { value: d.image, max: 400, required: false, placeholder: 'https://…png' }),
    TU().textField('when', 'Schedule for (optional)', { value: d.at ? require('./tryouts/sessions').fmtInput(d.at) : '', max: 20, required: false, placeholder: 'DD.MM.YYYY HH:MM, empty = post now', hint: 'Norwegian time. Leave empty to post right away.' }),
  ]);
}
function previewScreen(gid, d, top) {
  const where = d.channelId ? `<#${d.channelId}>` : '**pick a channel below**';
  const ping = d.roleId ? (d.roleId === gid ? '@everyone' : `<@&${d.roleId}>`) : 'nobody';
  const lines = [top, `**Channel:** ${where} · **Ping:** ${ping} · **When:** ${d.at ? `${ui.ts(d.at, 'F')} (${ui.ts(d.at, 'R')})` : 'right away'}`, '', 'This is exactly how it will look:'].filter((x) => x !== null && x !== undefined);
  return {
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '👁️ Preview', kind: 'quiet', lines }), embedOf(d)],
    components: [
      new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId(`an:ch:${d.token}`).setPlaceholder(d.channelId ? 'Change the channel' : 'Pick the channel to post in').setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
      new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`an:role:${d.token}`).setPlaceholder('Ping a role (optional)').setMinValues(0).setMaxValues(1)),
      ui.buttons([
        d.at ? [`an:sched:${d.token}`, 'Schedule', '🕓', ButtonStyle.Success, !d.channelId] : [`an:send:${d.token}`, 'Post Now', '📢', ButtonStyle.Success, !d.channelId],
        [`an:edit:${d.token}`, 'Edit', '✏️', ButtonStyle.Secondary], [`an:save:${d.token}`, 'Save as Template', '⭐', ButtonStyle.Secondary],
        [`an:noping:${d.token}`, 'No Ping', '🔕', ButtonStyle.Secondary, !d.roleId], ['an:new', 'Cancel', null, ButtonStyle.Danger]]),
    ],
  };
}
const STATUS_ICON = { scheduled: '🕓', failed: '⚠️', unknown: '❔', sending: '📤' };
function listScreen(gid, top, i = null) {
  const b = data(gid);
  const list = b.scheduledPosts.filter((x) => ['scheduled', 'failed', 'unknown', 'sending'].includes(x.status)).sort((a, c) => a.at - c.at);
  const lines = [top].filter(Boolean);
  if (!list.length) lines.push('Nothing is scheduled.');
  const rows = list.map((x) => `${STATUS_ICON[x.status]} **${ui.fit(x.title, 60)}** · <#${x.channelId}> · ${ui.ts(x.at, 'f')}${x.status === 'failed' ? ` · failed: ${ui.fit(x.error ?? '', 60)}` : x.status === 'unknown' ? ' · unclear whether it was posted: check the channel' : x.status === 'sending' ? ' · being posted right now' : ''}`);
  lines.push(...TU().capLines(rows, 20, (n) => `-# … and ${n} more: use the list below (it has pages).`));
  return {
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '🕓 Scheduled Announcements', lines, note: 'Scheduled posts are sent within 30 seconds of their time, exactly once.' })],
    components: [
      list.length ? TU().pagedMenu(i, 'an:open', 'Open one to edit, cancel or post it again', list.map((x) => ({ label: ui.fit(x.title || 'Announcement', 90), value: x.id, emoji: STATUS_ICON[x.status], description: ui.fit(`${x.status} · ${require('./tryouts/sessions').fmtDate(x.at)}`, 100) }))) : null,
      ui.buttons([['an:new', 'Back', null, ButtonStyle.Secondary]]),
    ].filter(Boolean),
  };
}
function itemScreen(gid, x, top) {
  const lines = [top, `**Status:** ${STATUS_ICON[x.status] ?? ''} ${x.status}${x.error ? ` (${ui.fit(x.error, 100)})` : ''}`, `**Channel:** <#${x.channelId}> · **Ping:** ${x.roleId ? (x.roleId === gid ? '@everyone' : `<@&${x.roleId}>`) : 'nobody'} · **When:** ${ui.ts(x.at, 'F')}`,
    x.status === 'unknown' ? '\n❔ The bot couldn\'t tell whether this was posted (it restarted, or Discord didn\'t answer clearly). **Check the channel first.** Post it again only if it isn\'t there.' : null,
    x.status === 'sending' ? '\n📤 This is being posted right now. It can\'t be changed.' : null].filter((l) => l !== null && l !== undefined);
  const can = x.status === 'scheduled';
  const again = ['failed', 'unknown'].includes(x.status);
  return {
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '🕓 Scheduled Announcement', kind: 'quiet', lines }), embedOf(x)],
    components: [ui.buttons([
      can ? [`an:iedit:${x.id}`, 'Edit', '✏️', ButtonStyle.Primary] : again ? [`an:iedit:${x.id}`, x.status === 'unknown' ? 'Not There: Post Again…' : 'Post Again…', '🔁', ButtonStyle.Primary] : null,
      can || again ? [`an:icancel:${x.id}`, can ? 'Cancel It' : 'Remove From List', '🗑️', ButtonStyle.Danger] : null,
      ['an:list', 'Back', null, ButtonStyle.Secondary]].filter(Boolean))],
  };
}
function templatesScreen(gid, top) {
  const own = Object.entries(data(gid).annTemplates);
  return {
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '⭐ Saved Templates', lines: [top, own.length ? own.map(([, t]) => `⭐ **${t.label}** · ${ui.fit(t.title, 60)}`).join('\n') : 'No saved templates yet. Use **Save as Template** on a preview.'].filter(Boolean) })],
    components: [
      own.length ? TU().menu('an:deltpl', 'Delete a saved template', own.map(([id, t]) => ({ label: t.label, value: id }))) : null,
      ui.buttons([['an:new', 'Back', null, ButtonStyle.Secondary]]),
    ].filter(Boolean),
  };
}

const show = (i, p) => { if (i.deferred || i.replied) { const { flags, ...r } = p; return i.editReply(r); } if (i.message?.flags?.has?.(MessageFlags.Ephemeral) && !i.isChatInputCommand?.()) { const { flags, ...r } = p; return i.update(r).catch(() => i.reply(p)); } return i.reply(p); };

async function onButton(i) {
  const [, action, a] = i.customId.split(':');
  if (!Board().canPanel(i, 'board')) return require('../util/embeds').fail(i, Board().DENIED.board);
  const gid = i.guildId;
  sweep();
  if (action === 'new') return show(i, startScreen(gid));
  if (action === 'list') return show(i, listScreen(gid, null, i));
  if (action === 'tpls') return show(i, templatesScreen(gid));
  if (action === 'deltpl') { delete data(gid).annTemplates[i.values?.[0]]; store.save(); return show(i, templatesScreen(gid, '🗑️ Template deleted.')); }
  if (action === 'open' || action === 'unsched') { // (unsched: the 2.0 list's menu, kept so old screens still work)
    if (TU().turnPage(i)) return show(i, listScreen(gid, null, i));
    const x = data(gid).scheduledPosts.find((y) => y.id === TU().picked(i)[0]);
    return show(i, x ? itemScreen(gid, x) : listScreen(gid, 'It was already gone.', i));
  }
  if (action === 'icancel') {
    const b = data(gid);
    const x = b.scheduledPosts.find((y) => y.id === a);
    if (!x) return show(i, listScreen(gid, 'It was already gone.', i));
    if (x.status === 'sending' || x.status === 'sent') return show(i, itemScreen(gid, x, x.status === 'sent' ? '✅ Too late: it was already posted.' : '⚠️ That one is being posted right now.'));
    b.scheduledPosts = b.scheduledPosts.filter((y) => y !== x);
    try { store.persist('the cancellation'); } catch (err) { b.scheduledPosts.push(x); store.save(); return show(i, itemScreen(gid, x, `⚠️ Not cancelled: ${err.message}. It may still be posted; try again.`)); }
    return show(i, listScreen(gid, `🗑️ ${x.status === 'scheduled' ? 'Cancelled: it will not be posted.' : 'Removed from the list.'}`, i));
  }
  if (action === 'iedit') {
    const x = data(gid).scheduledPosts.find((y) => y.id === a);
    if (!x || !['scheduled', 'failed', 'unknown'].includes(x.status)) return show(i, listScreen(gid, x ? '⚠️ That one can\'t be changed any more (it is being posted or was posted).' : 'It was already gone.', i));
    // a draft that REPLACES the scheduled item when it is scheduled or posted (only if the item is still unsent)
    const d = { token: tok(), born: Date.now(), by: i.user.id, gid, at: x.status === 'scheduled' ? x.at : null, title: x.title, body: x.body, image: x.image, channelId: x.channelId, roleId: x.roleId, replaces: x.id };
    drafts.set(d.token, d);
    return i.showModal(formModal(d));
  }
  if (action === 'tpl') {
    const t = templates(gid).find((x) => x.id === i.values?.[0]) ?? BUILTIN.blank;
    const d = { token: tok(), born: Date.now(), by: i.user.id, gid, at: null, title: t.title, body: t.body, image: null, channelId: null, roleId: null };
    drafts.set(d.token, d);
    return i.showModal(formModal(d));
  }
  const d = drafts.get(a);
  if (!d || d.by !== i.user.id || d.gid !== gid) return show(i, startScreen(gid, '⌛ That draft expired (drafts are kept for 30 minutes). Start again: nothing was posted.'));
  if (d.busy) return show(i, previewScreen(gid, d, '⏳ Already on it: that announcement is being posted or scheduled.'));
  d.touched = Date.now();
  if (action === 'edit') return i.showModal(formModal(d));
  if (action === 'ch') { d.channelId = i.values?.[0] ?? i.channels?.first?.()?.id ?? null; return show(i, previewScreen(gid, d)); }
  if (action === 'role') { d.roleId = i.values?.[0] ?? i.roles?.first?.()?.id ?? null; return show(i, previewScreen(gid, d)); }
  if (action === 'noping') { d.roleId = null; return show(i, previewScreen(gid, d)); }
  if (action === 'save') {
    const b = data(gid);
    if (Object.keys(b.annTemplates).length >= 10) return show(i, previewScreen(gid, d, '⚠️ You already have 10 saved templates. Delete one first (Manage Saved Templates).'));
    b.annTemplates[tok()] = { label: ui.fit((d.title || 'Template').replace(/^\W+/, ''), 60) || 'Template', title: d.title, body: d.body, by: i.user.id, at: Date.now() };
    store.save();
    return show(i, previewScreen(gid, d, '⭐ Saved as a template.'));
  }
  if (action === 'send' || action === 'sched') {
    d.busy = true; // claimed BEFORE any waiting: a double click (or a second open copy of this preview) does nothing
    try { return await sendOrSchedule(i, gid, d, action); } finally { d.busy = false; }
  }
  return show(i, startScreen(gid));
}

/** The item a draft replaces must still be unsent; returns an error text or null. Removes it when `take`. */
function takeReplaced(gid, d, take) {
  if (!d.replaces) return null;
  const b = data(gid);
  const x = b.scheduledPosts.find((y) => y.id === d.replaces);
  if (!x) return null; // cancelled meanwhile: nothing to replace
  if (!['scheduled', 'failed', 'unknown'].includes(x.status)) return x.status === 'sent' ? 'The original scheduled post went out in the meantime, so this edit was NOT posted (it would be a duplicate). Check the channel.' : 'The original scheduled post is being posted right now, so this edit was NOT used.';
  if (take) b.scheduledPosts = b.scheduledPosts.filter((y) => y !== x);
  return null;
}
async function sendOrSchedule(i, gid, d, action) {
  const ch = d.channelId ? await i.client.channels.fetch(d.channelId).catch(() => null) : null;
  if (!ch?.send) return show(i, previewScreen(gid, d, '⚠️ I can\'t see that channel. Pick another one.'));
  const clash = takeReplaced(gid, d, false);
  if (clash) { drafts.delete(d.token); return show(i, startScreen(gid, `⚠️ ${clash}`)); }
  if (action === 'sched') {
    if (!d.at || d.at < Date.now() + 60_000) return show(i, previewScreen(gid, d, '⚠️ The scheduled time must be at least a minute from now. Press Edit to change it.'));
    const b = data(gid);
    const before = [...b.scheduledPosts];
    takeReplaced(gid, d, true);
    b.scheduledPosts.push({ id: tok(), status: 'scheduled', at: d.at, channelId: d.channelId, roleId: d.roleId, title: d.title, body: d.body, image: d.image, by: i.user.id, createdAt: Date.now(), ...(d.replaces ? { edited: Date.now() } : {}) });
    try { store.persist('the scheduled announcement'); } catch (err) { b.scheduledPosts = before; store.save(); return show(i, previewScreen(gid, d, `⚠️ Not scheduled: ${err.message}. Try again.`)); }
    drafts.delete(d.token);
    return show(i, listScreen(gid, `🕓 ${d.replaces ? 'Updated: s' : 'S'}cheduled for ${ui.ts(d.at, 'F')} in <#${d.channelId}>.`, i));
  }
  // Post now: an edited scheduled item is taken off the list first (and saved), so it can never ALSO go out later
  if (d.replaces) {
    const b = data(gid);
    const before = [...b.scheduledPosts];
    takeReplaced(gid, d, true);
    try { store.persist('removing the scheduled copy'); } catch (err) { b.scheduledPosts = before; store.save(); return show(i, previewScreen(gid, d, `⚠️ Nothing was posted: ${err.message}.`)); }
  }
  drafts.delete(d.token); // one click posts once: a second click finds no draft
  const msg = await ch.send(payloadOf(gid, d)).catch((err) => ({ err }));
  if (!msg || msg.err) {
    const Dc = require('../util/dc');
    if (Dc.kind(msg?.err) === 'temporary') { // ambiguous: the post may be there. Look before saying anything.
      const found = await findPosted(ch, d, Date.now() - 2 * 60_000);
      if (found) return show(i, postedScreen(gid, d, found));
      return show(i, startScreen(gid, `❔ Discord didn't answer clearly, and I can't see the post in <#${d.channelId}>. **Check the channel** before posting again, so it doesn't appear twice.`));
    }
    drafts.set(d.token, d);
    return show(i, previewScreen(gid, d, `⚠️ I couldn't post in <#${d.channelId}>${Dc.isDenied(msg?.err) ? ' (I need Send Messages and Embed Links there)' : ''}. Nothing was posted.`));
  }
  return show(i, postedScreen(gid, d, msg));
}
const postedScreen = (gid, d, msg) => ({ flags: MessageFlags.Ephemeral, embeds: [ui.card({ title: '✅ Posted', kind: 'good', lines: [`Your announcement is in <#${d.channelId}>.`] })], components: [new ActionRowBuilder().addComponents(TU().linkButton(`https://discord.com/channels/${gid}/${d.channelId}/${msg.id}`, 'Jump to It', '↗️'))] });
/** After an unclear Discord answer: is a post with this title from the bot in the channel already? */
async function findPosted(ch, x, since) {
  const recent = await ch.messages?.fetch?.({ limit: 20 }).catch(() => null);
  if (!recent) return null;
  const me = ch.client?.user?.id;
  const title = ui.fit(x.title || 'Announcement', 256);
  for (const m of recent.values?.() ?? []) {
    if (me && m.author?.id !== me) continue;
    if ((m.createdTimestamp ?? 0) < since) continue;
    const text = JSON.stringify([m.embeds?.map((e) => e.title ?? e.data?.title), m.components?.map?.((c) => c.toJSON?.() ?? c)]);
    if (text.includes(JSON.stringify(title).slice(1, -1))) return m;
  }
  return null;
}

async function onModal(i) {
  const [, action, a] = i.customId.split(':');
  if (!Board().canPanel(i, 'board')) return require('../util/embeds').fail(i, Board().DENIED.board);
  const d = drafts.get(a);
  if (action !== 'form' || !d || d.by !== i.user.id || d.gid !== i.guildId) return show(i, startScreen(i.guildId, '⌛ That draft expired. Start again: nothing was posted.'));
  const T = TU();
  d.title = T.text(i, 'title'); d.body = T.text(i, 'body');
  const img = T.text(i, 'image');
  d.image = img && /^https:\/\/\S+$/i.test(img) ? img : null;
  const when = T.text(i, 'when');
  let top = img && !d.image ? '⚠️ The picture link must start with https://, so it was left out.' : null;
  if (when) { const at = parseWhen(when); if (!at) top = `⚠️ I couldn't read the time "${ui.fit(when, 30)}". Write it like 18.01.2027 12:00. It will post right away unless you fix it.`; d.at = at ?? null; } else d.at = null;
  return show(i, previewScreen(i.guildId, d, top));
}

// ── Sending scheduled posts (exactly once) ──
async function tick(client, ctx) {
  const Dc = require('../util/dc');
  const alerts = require('../util/alerts');
  for (const gid of store.guildIds()) {
    const b = store.guild(gid).board;
    if (!b?.scheduledPosts?.length) continue;
    for (const x of [...b.scheduledPosts]) {
      if (ctx?.alive && !ctx.alive()) return;
      if (x.status === 'sending' && !inFlight.has(x.id)) { // the bot restarted in the middle of posting: never post twice
        const oc = await Dc.fetchChannel(client, x.channelId);
        const found = oc.channel ? await findPosted(oc.channel, x, (x.sendingAt ?? x.at) - 60_000) : null;
        if (found) { x.status = 'sent'; x.messageId = found.id; x.sentAt = found.createdTimestamp ?? Date.now(); x.recovered = true; store.save(); continue; }
        x.status = 'unknown';
        store.save();
        alerts.alert(client, { key: `ann-unknown-${x.id}`, kind: 'warn', title: '📢 Check a Scheduled Announcement', lines: [`The bot restarted while posting **${ui.fit(x.title, 80)}** in <#${x.channelId}>, and I can't see it there. Check the channel; if it isn't there, open Board Panel → Post an Announcement → Scheduled → it → Post Again.`] }).catch(() => {});
        continue;
      }
      if (x.status !== 'scheduled' || x.at > Date.now()) continue;
      x.status = 'sending';
      x.sendingAt = Date.now();
      inFlight.add(x.id);
      // the "sending" mark MUST be on disk before posting: otherwise a crash right after posting would post it again
      try { store.persist('the scheduled announcement\'s "sending" mark'); } catch (err) {
        x.status = 'scheduled'; delete x.sendingAt; inFlight.delete(x.id);
        alerts.alert(client, { key: `ann-nosave-${gid}`, kind: 'bad', title: '📢 Scheduled Announcements Are Waiting', lines: [`I can't save to disk (${ui.fit(err.message, 120)}), so I'm not posting **${ui.fit(x.title, 80)}** yet (it could otherwise be posted twice). It goes out as soon as saving works again.`] }).catch(() => {});
        continue;
      }
      try {
        const oc = await Dc.fetchChannel(client, x.channelId);
        if (oc.error === 'temporary') { x.status = 'scheduled'; delete x.sendingAt; continue; } // Discord hiccup before anything was sent: try again next tick
        const ch = oc.channel;
        const msg = ch?.send ? await ch.send(payloadOf(gid, x)).catch((err) => ({ err })) : { err: new Error(oc.error === 'denied' ? 'no access to the channel' : 'channel not found') };
        if (msg && !msg.err) { x.status = 'sent'; x.messageId = msg.id; x.sentAt = Date.now(); continue; }
        if (ch && Dc.kind(msg?.err) === 'temporary') { // ambiguous: it may have gone out. Look, never re-send blindly.
          const found = await findPosted(ch, x, x.sendingAt - 60_000);
          if (found) { x.status = 'sent'; x.messageId = found.id; x.sentAt = Date.now(); continue; }
          x.status = 'unknown'; x.error = `Discord didn't answer clearly (${String(msg?.err?.message ?? 'timeout').slice(0, 80)})`;
          alerts.alert(client, { key: `ann-unknown-${x.id}`, kind: 'warn', title: '📢 Check a Scheduled Announcement', lines: [`Discord didn't answer clearly while I posted **${ui.fit(x.title, 80)}** in <#${x.channelId}>, and I can't see it there. Check the channel; Post Again from the Scheduled list if it's missing.`] }).catch(() => {});
          continue;
        }
        x.status = 'failed'; x.error = String(msg?.err?.message ?? 'unknown').slice(0, 120);
        alerts.alert(client, { key: `ann-failed-${x.id}`, kind: 'bad', title: '📢 A Scheduled Announcement Failed', lines: [`**${ui.fit(x.title, 80)}** couldn't be posted in <#${x.channelId}> (${x.error}). Nothing was posted. Fix the channel, then Board Panel → Post an Announcement → Scheduled → it → Post Again.`] }).catch(() => {});
      } finally { inFlight.delete(x.id); store.save(); }
    }
    // keep the list short: drop sent posts after a week
    b.scheduledPosts = b.scheduledPosts.filter((x) => x.status !== 'sent' || Date.now() - (x.sentAt ?? 0) < 7 * 86_400_000);
  }
}
const inFlight = new Set();

module.exports = { name: 'announce', prefix: 'an', commands: [], commandNames: [], onButton, onModal, tick, startScreen, previewScreen, listScreen, itemScreen, payloadOf, findPosted, BUILTIN, _: { drafts, inFlight: () => inFlight } };
