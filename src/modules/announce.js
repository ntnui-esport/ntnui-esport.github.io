// ─── 📢 Announcement builder (2.0) ───────────────────────────────
// Board Panel → ⚡ Post an Announcement:
//   1. pick a template (built-in or one the board saved)   2. fill in a short form
//   3. see an exact PREVIEW, pick the channel and (optionally) a role to ping   4. Send Now, or Schedule it
// Scheduled posts are kept in the data file and sent by the 30-second scheduler, exactly once: an item is marked
// "sending" (written straight to disk) before the Discord call, and an item found "sending" after a restart is NOT
// sent again: the board is told to check instead (a duplicate announcement is worse than a late one).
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
function listScreen(gid, top) {
  const b = data(gid);
  const list = b.scheduledPosts.filter((x) => ['scheduled', 'failed', 'unknown'].includes(x.status)).sort((a, c) => a.at - c.at);
  const lines = [top].filter(Boolean);
  if (!list.length) lines.push('Nothing is scheduled.');
  for (const x of list.slice(0, 15)) lines.push(`${{ scheduled: '🕓', failed: '⚠️', unknown: '❔' }[x.status]} **${ui.fit(x.title, 60)}** · <#${x.channelId}> · ${ui.ts(x.at, 'f')}${x.status === 'failed' ? ` · failed: ${ui.fit(x.error ?? '', 60)}` : x.status === 'unknown' ? ' · the bot restarted while posting: check the channel' : ''}`);
  return {
    flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '🕓 Scheduled Announcements', lines, note: 'Scheduled posts are sent within 30 seconds of their time, exactly once.' })],
    components: [
      list.length ? TU().menu('an:unsched', 'Remove one from the list (cancel it)', list.slice(0, 25).map((x) => ({ label: ui.fit(x.title, 90), value: x.id, description: x.status }))) : null,
      ui.buttons([['an:new', 'Back', null, ButtonStyle.Secondary]]),
    ].filter(Boolean),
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
  if (action === 'list') return show(i, listScreen(gid));
  if (action === 'tpls') return show(i, templatesScreen(gid));
  if (action === 'deltpl') { delete data(gid).annTemplates[i.values?.[0]]; store.save(); return show(i, templatesScreen(gid, '🗑️ Template deleted.')); }
  if (action === 'unsched') {
    const b = data(gid);
    const x = b.scheduledPosts.find((y) => y.id === i.values?.[0]);
    if (x && x.status !== 'sending') { b.scheduledPosts = b.scheduledPosts.filter((y) => y !== x); store.save(); }
    return show(i, listScreen(gid, x ? (x.status === 'sending' ? '⚠️ That one is being posted right now.' : '🗑️ Removed: it will not be posted.') : 'It was already gone.'));
  }
  if (action === 'tpl') {
    const t = templates(gid).find((x) => x.id === i.values?.[0]) ?? BUILTIN.blank;
    const d = { token: tok(), born: Date.now(), by: i.user.id, gid, at: null, title: t.title, body: t.body, image: null, channelId: null, roleId: null };
    drafts.set(d.token, d);
    return i.showModal(formModal(d));
  }
  const d = drafts.get(a);
  if (!d || d.by !== i.user.id) return show(i, startScreen(gid, '⌛ That draft expired (drafts are kept for 30 minutes). Start again: nothing was posted.'));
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
    const ch = d.channelId ? await i.client.channels.fetch(d.channelId).catch(() => null) : null;
    if (!ch?.send) return show(i, previewScreen(gid, d, '⚠️ I can\'t see that channel. Pick another one.'));
    if (action === 'sched') {
      if (!d.at || d.at < Date.now() + 60_000) return show(i, previewScreen(gid, d, '⚠️ The scheduled time must be at least a minute from now. Press Edit to change it.'));
      data(gid).scheduledPosts.push({ id: tok(), status: 'scheduled', at: d.at, channelId: d.channelId, roleId: d.roleId, title: d.title, body: d.body, image: d.image, by: i.user.id, createdAt: Date.now() });
      store.save();
      drafts.delete(a);
      return show(i, listScreen(gid, `🕓 Scheduled for ${ui.ts(d.at, 'F')} in <#${d.channelId}>.`));
    }
    drafts.delete(a); // one click posts once: a second click finds no draft
    const msg = await ch.send(payloadOf(gid, d)).catch((err) => ({ err }));
    if (!msg || msg.err) { drafts.set(a, d); return show(i, previewScreen(gid, d, `⚠️ I couldn't post in <#${d.channelId}>${require('../util/dc').isDenied(msg?.err) ? ' (I need Send Messages and Embed Links there)' : ''}. Nothing was posted.`)); }
    return show(i, { flags: MessageFlags.Ephemeral, embeds: [ui.card({ title: '✅ Posted', kind: 'good', lines: [`Your announcement is in <#${d.channelId}>.`] })], components: [new ActionRowBuilder().addComponents(TU().linkButton(`https://discord.com/channels/${gid}/${d.channelId}/${msg.id}`, 'Jump to It', '↗️'))] });
  }
  return show(i, startScreen(gid));
}

async function onModal(i) {
  const [, action, a] = i.customId.split(':');
  if (!Board().canPanel(i, 'board')) return require('../util/embeds').fail(i, Board().DENIED.board);
  const d = drafts.get(a);
  if (action !== 'form' || !d || d.by !== i.user.id) return show(i, startScreen(i.guildId, '⌛ That draft expired. Start again: nothing was posted.'));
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
  for (const gid of store.guildIds()) {
    const b = store.guild(gid).board;
    if (!b?.scheduledPosts?.length) continue;
    for (const x of b.scheduledPosts) {
      if (ctx?.alive && !ctx.alive()) return;
      if (x.status === 'sending' && !inFlight.has(x.id)) { // the bot restarted in the middle of posting: never post twice
        x.status = 'unknown';
        store.save();
        require('../util/alerts').alert(client, { key: `ann-unknown-${x.id}`, kind: 'warn', title: '📢 Check a Scheduled Announcement', lines: [`The bot restarted while posting **${ui.fit(x.title, 80)}** in <#${x.channelId}>. Check whether it is there; if not, post it again.`] }).catch(() => {});
        continue;
      }
      if (x.status !== 'scheduled' || x.at > Date.now()) continue;
      x.status = 'sending';
      inFlight.add(x.id);
      store.flush();
      try {
        const oc = await require('../util/dc').fetchChannel(client, x.channelId);
        if (oc.error === 'temporary') { x.status = 'scheduled'; continue; } // Discord hiccup before anything was sent: try again next tick
        const ch = oc.channel;
        const msg = ch?.send ? await ch.send(payloadOf(gid, x)).catch((err) => ({ err })) : { err: new Error('channel not found') };
        if (!msg || msg.err) {
          x.status = 'failed'; x.error = String(msg?.err?.message ?? 'unknown').slice(0, 120);
          require('../util/alerts').alert(client, { key: `ann-failed-${x.id}`, kind: 'bad', title: '📢 A Scheduled Announcement Failed', lines: [`**${ui.fit(x.title, 80)}** couldn't be posted in <#${x.channelId}> (${x.error}). Post it again from Board Panel → Post an Announcement.`] }).catch(() => {});
        } else { x.status = 'sent'; x.messageId = msg.id; x.sentAt = Date.now(); }
      } finally { inFlight.delete(x.id); store.save(); }
    }
    // keep the list short: drop sent posts after a week
    b.scheduledPosts = b.scheduledPosts.filter((x) => x.status !== 'sent' || Date.now() - (x.sentAt ?? 0) < 7 * 86_400_000);
  }
}
const inFlight = new Set();

module.exports = { name: 'announce', prefix: 'an', commands: [], commandNames: [], onButton, onModal, tick, startScreen, previewScreen, payloadOf, BUILTIN, _: { drafts } };
