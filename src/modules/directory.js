// ─── 🧭 Panel Directory & Setup Checklist (2.0) ─────────────────
// One private screen for the board that lists EVERY posted panel the bot looks after: what it is for, where it is
// (with a jump link), whether it still exists, whether the bot has the permissions it needs there, when it was last
// updated, and Refresh / Repair buttons. Plus a Setup Checklist so a new board member can see what is missing without
// reading any technical documentation.
//
// Checking never changes anything. Repair only re-posts a panel whose message or channel is really gone (a temporary
// Discord failure is shown as "couldn't check right now" and never leads to a second panel). Prefix: pd.

const { PermissionFlagsBits: PF, ButtonStyle } = require('discord.js');
const store = require('../store');
const ui = require('../util/ui');
const Dc = require('../util/dc');
const { bannerStatus } = require('../util/brand');

const Board = () => require('./board');
const Panels = () => require('./panels');
const IH = () => require('./inhouse/core');
const safe = (fn, d = null) => { try { return fn(); } catch { return d; } };

const NEED = [['ViewChannel', 'View Channel'], ['SendMessages', 'Send Messages'], ['EmbedLinks', 'Embed Links'], ['AttachFiles', 'Attach Files'], ['ReadMessageHistory', 'Read Message History']];

/**
 * Every panel this server could have. loc() returns { channelId, messageId, updatedAt } or null (not posted).
 * refresh(client, gid) updates it in place; repair(client, gid, channel) posts it again in its channel.
 */
function entries(gid) {
  const g = store.guild(gid);
  const out = [];
  const add = (e) => out.push(e);
  const b = g.board ?? {};
  add({ id: 'board', name: '🛠️ Board Panel', what: 'Everything the board does, private menus', who: 'Board',
    loc: () => (b.panelChannelId ? { channelId: b.panelChannelId, messageId: b.panelMessageId, updatedAt: b.panelUpdatedAt, broken: b.panelBroken } : null),
    where: 'Type /panel in the board channel',
    refresh: (client) => Board().refreshPanel(client, gid),
    repair: async (client, _gid, ch) => {
      const P = Panels();
      const res = await P.placeMessage(client, () => { const x = store.guild(gid).board ?? {}; return x.panelChannelId ? { channelId: x.panelChannelId, messageId: x.panelMessageId } : null; }, ch, Board().panelMessage(gid), { lockKey: `panel:${gid}:board` });
      if (!res.failed) Object.assign(store.guild(gid).board, { panelChannelId: ch.id, panelMessageId: res.message.id, panelUpdatedAt: Date.now(), panelBroken: null });
      return res;
    } });
  for (const [kind, p] of Object.entries(Panels().PANELS)) {
    add({ id: `fp-${kind}`, name: p.title, what: p.who, who: 'Staff',
      loc: () => g.panels?.[kind] ?? null,
      where: `Board Panel → 🧰 Setup → "Post or Move the ${p.title.slice(3)}"`,
      refresh: (client) => Panels().refresh(client, gid),
      repair: (client, _gid, ch) => Panels().post(client, gid, kind, ch) });
  }
  const rec = g.recruitment?.panel;
  add({ id: 'recruit', name: '🏆 Team Recruitment (public)', what: 'Members apply for teams here', who: 'Everyone',
    loc: () => rec ?? null, where: 'Tryouts Panel → 🧰 Setup → "Post or move the public recruitment panel"',
    refresh: (client) => require('./tryouts/apply').refreshPanel(client, gid, true),
    repair: async (client, _gid, ch) => {
      const P = Panels();
      const res = await P.placeMessage(client, () => store.guild(gid).recruitment?.panel, ch, require('./tryouts/apply').panelMessage(gid), { lockKey: `panel:${gid}:recruit` });
      if (!res.failed) store.guild(gid).recruitment.panel = { channelId: ch.id, messageId: res.message.id, updatedAt: Date.now() };
      return res;
    } });
  const ih = g.inhouse ?? {};
  add({ id: 'register', name: '📝 Inhouse Registration', what: 'Members register their game accounts', who: 'Everyone',
    loc: () => ih.registrationPanel ?? (ih.registrationChannelId ? { channelId: ih.registrationChannelId, messageId: null } : null),
    where: 'Inhouse Staff Panel → 🧰 Setup → "Post the Registration Panel"',
    repair: async (client, _gid, ch) => {
      const P = Panels();
      const res = await P.placeMessage(client, () => store.guild(gid).inhouse.registrationPanel, ch, require('./inhouse/registration').registrationPanel(), { lockKey: `panel:${gid}:registration` });
      if (!res.failed) store.guild(gid).inhouse.registrationPanel = { channelId: ch.id, messageId: res.message.id, updatedAt: Date.now() };
      return res;
    } });
  const GAMES = safe(() => require('./inhouse/games').GAMES, {});
  for (const [k, def] of Object.entries(GAMES)) {
    const cfg = ih.games?.[k];
    if (!cfg?.queueChannelId) continue;
    add({ id: `queue-${k}`, name: `🕹️ ${def.short} Queue`, what: `Join the ${def.name} inhouse queue`, who: 'Everyone',
      loc: () => ({ channelId: cfg.queueChannelId, messageId: cfg.panelMessageId, updatedAt: cfg.panelUpdatedAt, broken: cfg.panelBroken }),
      where: 'Inhouse Staff Panel → 🧰 Setup → "Set Up a Game"',
      refresh: (client) => require('./inhouse/panel').refreshPanel(client, gid, k) });
    if (cfg.leaderboardChannelId) {
      add({ id: `lb-${k}`, name: `🏆 ${def.short} Leaderboard`, what: 'Updates after every match', who: 'Everyone',
        loc: () => ({ channelId: cfg.leaderboardChannelId, messageId: cfg.leaderboardMessageId }),
        where: 'Inhouse Staff Panel → 🧰 Setup → "Set Up a Game"',
        refresh: (client) => require('./inhouse/leaderboard').refreshLeaderboard(client, gid, k) });
    }
  }
  add({ id: 'market', name: '🛒 Studiepoeng Market', what: 'Members spend Studiepoeng', who: 'Everyone',
    loc: () => (ih.shop?.channelId ? { channelId: ih.shop.channelId, messageId: ih.shop.messageId } : null),
    where: 'Inhouse Staff Panel → 🧰 Setup → "Post the Studiepoeng Market"',
    refresh: (client) => require('./inhouse/shop').refreshShop(client, gid) });
  if (ih.predBoard?.channelId) add({ id: 'pred', name: '🔮 Prediction Leaderboard', what: 'Best predictors', who: 'Everyone', loc: () => ih.predBoard, where: 'Inhouse Staff Panel → 🧰 Setup → "Prediction Leaderboard Channel"' });
  const t = g.tickets ?? {};
  add({ id: 'tickets', name: '🎫 Support Tickets', what: 'Members open a private ticket', who: 'Everyone',
    loc: () => t.panel ?? null, where: 'Board Panel → 🧰 Setup → "Post the Ticket Panel"',
    repair: async (client, _gid, ch) => {
      const P = Panels();
      const res = await P.placeMessage(client, () => store.guild(gid).tickets.panel, ch, require('./tickets').panelMessage(ch.guild ?? { name: 'NTNUI E-Sport', iconURL: () => null }), { lockKey: `panel:${gid}:tickets` });
      if (!res.failed) store.guild(gid).tickets.panel = { channelId: ch.id, messageId: res.message.id, updatedAt: Date.now() };
      return res;
    } });
  const f = g.feedback ?? {};
  add({ id: 'feedback', name: '📬 Anonymous Feedback', what: 'Members send anonymous feedback', who: 'Everyone', loc: () => f.panel ?? null, where: 'Board Panel → 🧰 Setup → "Set Up Anonymous Feedback" (with a panel channel)' });
  const a = g.aktiv ?? {};
  add({ id: 'aksignup', name: '🏃 aktivHverdag Sign-Up', what: 'Teams sign up for a night', who: 'Teams', loc: () => a.panel ?? null, where: 'aktivHverdag Panel → 🧰 Setup → "Sign-Up Panel (Post, Open, Close)"' });
  const gl = g.guidelines ?? {};
  add({ id: 'guidelines', name: '📜 Server Guidelines', what: 'The rules', who: 'Everyone', loc: () => (gl.channelId ? gl : null), where: 'Board Panel → 🧰 Setup → "Post or Update the Guidelines"' });
  const hp = g.honeypot ?? {};
  if (hp.channelId) add({ id: 'honeypot', name: '🍯 Spam Trap', what: 'Catches spam bots', who: 'Everyone', loc: () => hp, where: 'Board Panel → 🧰 Setup → "Set Up the Spam Trap"' });
  return out;
}

/** Check one panel: { state: 'ok'|'warn'|'bad'|'none'|'unknown', text, url, missing: [] } */
async function check(client, gid, e) {
  const loc = e.loc();
  if (!loc?.channelId) return { state: 'none', text: `Not posted. ${e.where}.` };
  const oc = await Dc.fetchChannel(client, loc.channelId);
  if (!oc.channel) {
    if (oc.error === 'temporary') return { state: 'unknown', text: 'Couldn\'t check right now (Discord didn\'t answer). Nothing was changed.' };
    return { state: 'bad', text: oc.error === 'gone' ? 'The channel was deleted.' : 'I can\'t see the channel any more (permissions).', missing: oc.error === 'denied' ? ['View Channel'] : [] };
  }
  const ch = oc.channel;
  const perms = safe(() => ch.permissionsFor?.(client.user));
  const missing = perms ? NEED.filter(([k]) => !perms.has(PF[k])).map(([, label]) => label) : [];
  const url = loc.messageId ? `https://discord.com/channels/${gid}/${ch.id}/${loc.messageId}` : `https://discord.com/channels/${gid}/${ch.id}`;
  if (!loc.messageId) return { state: 'warn', text: `In <#${ch.id}>, but I don't know which message (posted before 2.0). Post it again once to track it.`, url, missing };
  const om = await Dc.fetchMessage(ch, loc.messageId);
  if (om.error === 'gone') return { state: 'bad', text: `The message in <#${ch.id}> was deleted.`, url: `https://discord.com/channels/${gid}/${ch.id}`, missing, gone: true };
  if (om.error === 'temporary') return { state: 'unknown', text: `In <#${ch.id}>. Couldn't check the message right now.`, url, missing };
  if (om.error === 'denied') return { state: 'bad', text: `In <#${ch.id}>, but I can't read the channel's messages.`, url, missing };
  const when = loc.updatedAt ? ` · updated ${ui.ts(loc.updatedAt, 'R')}` : '';
  if (missing.length) return { state: 'warn', text: `In <#${ch.id}>${when}. Missing permissions: ${missing.join(', ')}.`, url, missing };
  if (loc.broken) return { state: 'warn', text: `In <#${ch.id}>. The last update failed (${loc.broken.reason}) ${ui.ts(loc.broken.at, 'R')}.`, url, missing };
  return { state: 'ok', text: `In <#${ch.id}>${when}.`, url, missing };
}
const ICON = { ok: '🟢', warn: '🟡', bad: '🔴', none: '⚪', unknown: '❔' };

async function directoryScreen(client, gid, top, who = null) {
  const list = entries(gid);
  const res = await Promise.all(list.map((e) => check(client, gid, e).catch(() => ({ state: 'unknown', text: 'Couldn\'t check.' }))));
  const lines = [];
  if (top) lines.push(top, '');
  const bad = res.filter((r) => r.state === 'bad').length;
  const warn = res.filter((r) => r.state === 'warn').length;
  lines.push(bad || warn ? `**${bad ? `🔴 ${bad} broken` : ''}${bad && warn ? ' · ' : ''}${warn ? `🟡 ${warn} need a look` : ''}** · ${res.filter((r) => r.state === 'ok').length} working` : `🟢 **All ${res.filter((r) => r.state === 'ok').length} posted panels are working.**`, '');
  list.forEach((e, k) => {
    const r = res[k];
    lines.push(`${ICON[r.state]} **${r.url ? `[${e.name}](${r.url})` : e.name}** · ${e.what}\n-# ${r.text}`);
  });
  const stale = store.guild(gid).staleMessages ?? [];
  if (stale.length) lines.push('', `🧹 **${stale.length} old panel cop${stale.length === 1 ? 'y' : 'ies'} couldn't be removed** when a panel was moved or replaced (${[...new Set(stale.map((x) => x.problem).filter(Boolean))].join(', ') || 'I\'ll keep trying every hour'}). Press **Remove Old Copies**, or delete ${stale.length === 1 ? 'it' : 'them'} by hand: ${stale.slice(0, 5).map((x) => `[here](https://discord.com/channels/${gid}/${x.channelId}/${x.messageId})`).join(' · ')}${stale.length > 5 ? ` … and ${stale.length - 5} more` : ''}`);
  const opts = list.map((e, k) => ({ label: e.name.replace(/^\S+\s/, ''), value: e.id, emoji: ICON[res[k].state], description: ui.fit(res[k].text.replace(/<#\d+>/g, 'its channel').replace(/[*]/g, ''), 100) }));
  return { flags: 64, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '🧭 Panel Directory', kind: bad ? 'bad' : warn ? 'warn' : 'good', lines, note: 'Checked just now. Checking never changes anything. Pick a panel for Refresh / Repair.' })],
    components: [
      require('./tryouts/ui').pagedMenu(who, 'pd:open', 'Open a panel: refresh, repair or jump to it', opts),
      ui.buttons([['pd:list', 'Check Again', '🔄', ButtonStyle.Primary], ['pd:setup', 'Setup Checklist', '✅', ButtonStyle.Secondary], stale.length ? ['pd:stale', `Remove Old Copies (${stale.length})`, '🧹', ButtonStyle.Danger] : null, ['bd:open:health', 'Back', null, ButtonStyle.Secondary]].filter(Boolean)),
    ].filter(Boolean) };
}

async function panelScreen(client, gid, id, top) {
  const e = entries(gid).find((x) => x.id === id);
  if (!e) return directoryScreen(client, gid, '⚠️ That panel is no longer in the list.');
  const r = await check(client, gid, e).catch(() => ({ state: 'unknown', text: 'Couldn\'t check.' }));
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${ICON[r.state]} ${r.text}`, '', `**What it's for:** ${e.what} (${e.who})`, `**Where to post it:** ${e.where}`);
  if (r.missing?.length) lines.push(`**Give the bot these permissions in that channel:** ${r.missing.join(', ')}`);
  const canRepair = Boolean(e.repair) && (r.gone || (r.state === 'warn' && !e.loc()?.messageId));
  if (r.gone && !e.repair) lines.push('', `To repair it, post it again: ${e.where}.`);
  const rowBtns = [];
  if (e.refresh) rowBtns.push([`pd:refresh:${e.id}`, 'Refresh', '🔄', ButtonStyle.Primary, r.state === 'none' || r.state === 'bad']);
  if (e.repair) rowBtns.push([`pd:repair:${e.id}`, 'Repair (Post Again Here)', '🔧', ButtonStyle.Success, !canRepair]);
  rowBtns.push(['pd:list', 'Back', null, ButtonStyle.Secondary]);
  const comps = [ui.buttons(rowBtns)];
  if (r.url) comps.push(new (require('discord.js').ActionRowBuilder)().addComponents(require('./tryouts/ui').linkButton(r.url, 'Jump to It', '↗️')));
  return { flags: 64, allowedMentions: { parse: [] }, embeds: [ui.card({ title: e.name, kind: { ok: 'good', warn: 'warn', bad: 'bad' }[r.state] ?? 'info', lines, note: canRepair ? 'Repair posts the panel again in the same channel. It is only possible when the old one is really gone.' : null })], components: comps };
}

// ── ✅ Setup Checklist ─────────────────────────────────────────
function checklist(gid, guild) {
  const g = store.guild(gid);
  const ih = g.inhouse ?? {};
  const t = g.tickets ?? {};
  const rs = g.recruitment?.settings ?? {};
  const items = [];
  const add = (area, done, label, how, optional = false) => items.push({ area, done: Boolean(done), label, how, optional });
  add('Board', g.board?.roleId, 'Board role', 'Board Panel → 🧰 Setup → Set Board Role');
  add('Board', g.board?.panelChannelId, 'Board Panel posted', '/panel in the board channel');
  add('Board', g.board?.channelId ?? ih.logChannelId, 'Board channel for alerts and replies', 'Post the Board Panel there (/panel)');
  add('Support', t.categoryId && t.staffRoleId && t.adminRoleId, 'Tickets: category, staff and board roles', 'Board Panel → 🧰 Setup → Ticket Settings');
  add('Support', t.panel?.channelId, 'Ticket panel posted', 'Board Panel → 🧰 Setup → Post the Ticket Panel');
  add('Support', t.logChannelId, 'Ticket transcripts channel', 'Board Panel → 🧰 Setup → Ticket Settings (log channel)', true);
  add('Support', t.memberRoleId, 'Member role (for verification)', 'Board Panel → 🧰 Setup → Ticket Settings (member role)');
  add('Support', g.feedback?.channelId, 'Anonymous feedback', 'Board Panel → 🧰 Setup → Set Up Anonymous Feedback', true);
  add('Support', safe(() => require('./membership').enabled()), 'Automatic membership checks', 'Needs NTNUI_API_KEY and NTNUI_API_URL in bot.env (ask whoever hosts the bot)', true);
  add('Server', g.guidelines?.messageId, 'Guidelines posted', 'Board Panel → 🧰 Setup → Post or Update the Guidelines', true);
  add('Server', g.modlog?.channelId, 'Moderation log', 'Board Panel → 🧰 Setup → Set Up the Moderation Log', true);
  add('Inhouse', ih.staffRoleId, 'Inhouse staff role', 'Inhouse Staff Panel → 🧰 Setup → Set the Inhouse Staff Role');
  add('Inhouse', Object.values(ih.games ?? {}).some((c) => c?.queueChannelId), 'At least one inhouse game set up', 'Inhouse Staff Panel → 🧰 Setup → Set Up a Game');
  add('Inhouse', ih.logChannelId, 'Inhouse staff log channel', 'Inhouse Staff Panel → 🧰 Setup → Set the Staff Log Channel');
  add('Inhouse', ih.registrationPanel?.channelId ?? ih.registrationChannelId, 'Registration panel posted', 'Inhouse Staff Panel → 🧰 Setup → Post the Registration Panel');
  add('Inhouse', ih.shop?.channelId, 'Studiepoeng Market posted', 'Inhouse Staff Panel → 🧰 Setup → Post the Studiepoeng Market', true);
  add('Inhouse', g.panels?.inhouse, 'Inhouse Staff Panel posted', 'Board Panel → 🧰 Setup → Post or Move the Inhouse Panel');
  add('aktivHverdag', g.aktiv?.semester, 'Semester started', 'aktivHverdag Panel → 🧰 Setup → Start a New aktivHverdag Semester', true);
  add('aktivHverdag', g.panels?.aktiv, 'aktivHverdag Panel posted', 'Board Panel → 🧰 Setup → Post or Move the aktivHverdag Panel', true);
  add('Recruitment', rs.managerRoleId || Object.values(rs.gameRoles ?? {}).some(Boolean), 'Tryout Manager role', 'Tryouts Panel → 🧰 Setup');
  add('Recruitment', rs.staffChannelId, 'Managers\' channel', 'Tryouts Panel → 🧰 Setup');
  add('Recruitment', rs.announceChannelId, 'Team announcement channel', 'Tryouts Panel → 🧰 Setup');
  add('Recruitment', rs.categoryId, 'Category for tryout sessions', 'Tryouts Panel → 🧰 Setup');
  add('Recruitment', g.recruitment?.panel?.channelId, 'Public recruitment panel posted', 'Tryouts Panel → 🧰 Setup');
  add('Recruitment', g.panels?.tryouts, 'Tryouts Panel posted', 'Board Panel → 🧰 Setup → Post or Move the Tryouts Panel');
  const me = guild?.members?.me;
  const has = (p) => safe(() => me?.permissions?.has?.(p), null);
  if (me?.permissions?.has) {
    for (const [p, label, why] of [[PF.ManageRoles, 'Manage Roles', 'team roles, member role'], [PF.ManageChannels, 'Manage Channels', 'tickets, matches, tryout and team channels'], [PF.MoveMembers, 'Move Members', 'moving players to voice'], [PF.ManageEvents, 'Manage Events', 'tryout days and aktivHverdag events'], [PF.ManageMessages, 'Manage Messages', 'pinning panels, the spam trap']]) {
      add('Bot permissions', has(p), `Bot has ${label}`, `Server Settings → Roles → the bot's role → ${label} (${why})`);
    }
  }
  const st = store.status();
  add('Data', !st.failingSince, 'Data is saving normally', 'Check the disk space in SparkedHost, then restart the bot');
  return items;
}
function setupScreen(i, top) {
  const items = checklist(i.guildId, i.guild);
  const needed = items.filter((x) => !x.optional);
  const doneN = needed.filter((x) => x.done).length;
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`**${doneN}/${needed.length}** required steps done${items.some((x) => x.optional && !x.done) ? ' · optional steps are marked ○' : ''}.`, '');
  const areas = [...new Set(items.map((x) => x.area))];
  for (const a of areas) {
    lines.push(`**${a}**`);
    for (const x of items.filter((y) => y.area === a)) lines.push(x.done ? `✅ ${x.label}` : `${x.optional ? '○' : '❌'} ${x.label}\n-# ${x.how}`);
  }
  const banners = bannerStatus();
  lines.push('', `-# Feature banners: ${banners.filter((b) => b.custom).length}/${banners.length} custom pictures in place (the club banner is used for the rest). See docs/ASSETS.md.`);
  return { flags: 64, allowedMentions: { parse: [] },
    embeds: [ui.card({ title: '✅ Setup Checklist', kind: doneN === needed.length ? 'good' : 'warn', lines, note: 'For new board members: everything the bot needs, and where to set it. Nothing here changes anything.' })],
    components: [ui.buttons([['pd:setup', 'Check Again', '🔄', ButtonStyle.Primary], ['pd:list', 'Panel Directory', '🧭', ButtonStyle.Secondary], ['bd:open:setup', 'Open Setup', '🧰', ButtonStyle.Secondary]])] };
}

async function onButton(i) {
  const [, action, id] = i.customId.split(':');
  const B = Board();
  if (!B.canPanel(i, 'board')) return require('../util/embeds').fail(i, B.DENIED.board);
  const gid = i.guildId;
  const canUpdate = i.message?.flags?.has?.(64);
  const send = async (payload) => {
    if (i.deferred || i.replied) { const { flags, ...rest } = payload; return i.editReply(rest); }
    if (canUpdate) { const { flags, ...rest } = payload; return i.update(rest); }
    return i.reply(payload);
  };
  if (action === 'setup') return send(setupScreen(i));
  // checking every panel talks to Discord, which can take a few seconds
  if (canUpdate) await i.deferUpdate?.().catch(() => {}); else await i.deferReply?.({ flags: 64 }).catch(() => {});
  if (action === 'list') return send(await directoryScreen(i.client, gid, null, i));
  if (action === 'stale') {
    const r = await Panels().removeStale(i.client, gid);
    return send(await directoryScreen(i.client, gid, r.left ? `🧹 Removed ${r.removed}. ⚠️ ${r.left} still couldn't be removed: delete ${r.left === 1 ? 'it' : 'them'} by hand (links below), or give me **Manage Messages** there.` : `🧹 Removed ${r.removed} old cop${r.removed === 1 ? 'y' : 'ies'}.`, i));
  }
  if (action === 'open') {
    const TU = require('./tryouts/ui');
    if (TU.turnPage(i)) return send(await directoryScreen(i.client, gid, null, i));
    return send(await panelScreen(i.client, gid, TU.picked(i)[0]));
  }
  const e = entries(gid).find((x) => x.id === id);
  if (!e) return send(await directoryScreen(i.client, gid, '⚠️ That panel is no longer in the list.'));
  if (action === 'refresh') {
    if (!e.refresh) return send(await panelScreen(i.client, gid, id, '⚠️ This panel refreshes by itself.'));
    await e.refresh(i.client, gid);
    store.save();
    return send(await panelScreen(i.client, gid, id, '🔄 Refreshed (if Discord accepted the edit, the panel now shows the latest).'));
  }
  if (action === 'repair') {
    const r = await check(i.client, gid, e);
    if (!e.repair || !(r.gone || (r.state === 'warn' && !e.loc()?.messageId))) return send(await panelScreen(i.client, gid, id, '⚠️ Repair is only possible when the old panel is really gone. Nothing was changed.'));
    const oc = await Dc.fetchChannel(i.client, e.loc().channelId);
    if (!oc.channel) return send(await panelScreen(i.client, gid, id, `⚠️ The channel is gone. ${e.where}.`));
    const res = await e.repair(i.client, gid, oc.channel);
    store.save();
    return send(await panelScreen(i.client, gid, id, res.failed ? `⚠️ ${Panels().placeText(res, oc.channel)}` : `🔧 ${Panels().placeText(res, oc.channel)}`));
  }
  return send(await directoryScreen(i.client, gid));
}

module.exports = { name: 'directory', prefix: 'pd', commands: [], commandNames: [], onButton, entries, check, checklist, directoryScreen, setupScreen };
