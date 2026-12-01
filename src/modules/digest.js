// ─── 📊 Weekly board digest ─────────────────────────────────
// Every Monday morning (default 09:00) the bot posts ONE summary in a private board channel:
//   ⚠️ Needs attention — only what actually needs someone (short aktivHverdag teams, waiting tickets,
//      unanswered feedback, shoutouts to approve, stuck inhouse matches, EVOLLEY with few sign-ups)
//   📈 Last week — members, moderation, inhouses, EVOLLEY, feedback
//   📅 This week — aktivHverdag, EVOLLEY, team events
//   🩺 Bot health — restarts, data size
// Read-only: it never changes anything. Set up in /panel → Server → 📊 Weekly Digest.

const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ChannelSelectMenuBuilder, MessageFlags, EmbedBuilder, Events,
} = require('discord.js');
const fs = require('fs');
const { DateTime } = require('luxon');
const store = require('../store');
const { colors } = require('../config');
const { TZ } = require('../util/time');

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const cfg = () => ({ day: 1, time: '09:00', ...(require('../config').digest ?? {}) }); // day: 1 = Monday … 7 = Sunday
const dg = (gid) => (store.guild(gid).digest ??= { channelId: null, joins: [], leaves: [], bans: [], restarts: [], lastWeek: null, hp: null });
const ts = (ms, f = 'R') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const plural = (n, w, many = null) => `${n} ${n === 1 ? w : many ?? `${w}s`}`;
const prune = (arr) => (arr ?? []).filter((t) => t > Date.now() - 35 * DAY);

// ── Counting things that aren't stored anywhere else ───────
function init(client) {
  const bump = (gid, key) => { const d = dg(gid); d[key] = prune(d[key]); d[key].push(Date.now()); store.save(); };
  client.on(Events.GuildMemberAdd, (m) => { try { bump(m.guild.id, 'joins'); } catch { /* ignore */ } });
  client.on(Events.GuildMemberRemove, (m) => { try { bump(m.guild.id, 'leaves'); } catch { /* ignore */ } });
  client.on(Events.GuildBanAdd, (b) => { try { bump(b.guild.id, 'bans'); } catch { /* ignore */ } });
  for (const gid of store.guildIds()) { try { bump(gid, 'restarts'); } catch { /* ignore */ } }
}

// ── Gathering the numbers ──────────────────────────────────
const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };

function gather(client, gid) {
  const now = Date.now();
  const from = now - WEEK; const to = now + WEEK;
  const g = store.guild(gid);
  const d = dg(gid);
  const guild = client.guilds.cache.get(gid);
  const out = { attention: [], last: [], next: [], health: [], links: [] };
  const link = (label, emoji, channelId, messageId) => { if (channelId && out.links.length < 5) out.links.push({ label, emoji, url: `https://discord.com/channels/${gid}/${channelId}${messageId ? `/${messageId}` : ''}` }); };

  // aktivHverdag
  safe(() => {
    const ak = g.aktiv;
    if (!ak?.shifts) return;
    const s = { ...require('../config').aktivHverdag, ...(ak.settings ?? {}) };
    const startOf = (sh) => DateTime.fromISO(`${sh.date}T${sh.time ?? s.time}`, { zone: TZ }).toMillis();
    const soon = Object.values(ak.shifts).filter((sh) => !sh.finished && startOf(sh) > now && startOf(sh) < to).sort((a, b) => startOf(a) - startOf(b));
    for (const sh of soon) {
      const n = sh.joining?.length ?? 0;
      const line = `**${DateTime.fromMillis(startOf(sh), { zone: TZ }).setLocale('en-GB').toFormat('ccc d LLL, HH:mm')}** · <@&${sh.roleId}> · ${n}/${s.minPerTeam} joining`;
      if (n < s.minPerTeam) { out.attention.push(`🧹 aktivHverdag ${line} — **short!**`); link('Short aktivHverdag', '🧹', sh.channelId, sh.messageId); }
      out.next.push(`🧹 aktivHverdag ${line}${n >= s.minPerTeam ? ' ✅' : ''}`);
    }
  });

  // Tickets
  safe(() => {
    const open = Object.entries(g.tickets?.open ?? {});
    if (!open.length) return;
    const unclaimed = open.filter(([, t]) => !t.claimedBy);
    const oldest = open.slice().sort((a, b) => (a[1].openedAt ?? now) - (b[1].openedAt ?? now))[0];
    const waitingDays = Math.floor((now - (oldest[1].openedAt ?? now)) / DAY);
    if (unclaimed.length || waitingDays >= 2) {
      out.attention.push(`🎫 **${plural(open.length, 'ticket')} open**${unclaimed.length ? ` · ${unclaimed.length} not claimed by anyone` : ''}${waitingDays >= 1 ? ` · oldest opened ${ts(oldest[1].openedAt)}` : ''}`);
      link('Oldest ticket', '🎫', oldest[0]);
    } else out.last.push(`🎫 ${plural(open.length, 'ticket')} open, all claimed`);
  });

  // Feedback
  safe(() => {
    const fb = g.feedback;
    if (!fb?.items) return;
    const items = Object.values(fb.items);
    const week = items.filter((x) => x.at >= from).length;
    const unanswered = items.filter((x) => x.at >= now - 14 * DAY && !x.replies).length;
    if (week) out.last.push(`💬 ${plural(week, 'new feedback message')}`);
    if (unanswered) { out.attention.push(`💬 **${unanswered} feedback message${unanswered > 1 ? 's' : ''}** from the last 2 weeks without a reply`); link('Feedback', '💬', fb.channelId); }
  });

  // Studiepoeng market: shoutouts waiting for approval
  safe(() => {
    const so = Object.keys(g.inhouse?.shop?.shoutouts ?? g.inhouse?.shopData?.shoutouts ?? {}).length;
    if (so) out.attention.push(`🎤 **${plural(so, 'shoutout')}** waiting for the board to approve or decline (check the staff log)`);
  });

  // Inhouses
  safe(() => {
    const ih = g.inhouse;
    if (!ih?.matches) return;
    const GAMES = safe(() => require('./inhouse/games').GAMES ?? require('./inhouse/games'), {});
    const all = Object.values(ih.matches).filter((m) => !m.test);
    const stuck = all.filter((m) => m.status === 'live' && now - m.createdAt > 3 * 3_600_000);
    for (const m of stuck) out.attention.push(`🎮 Inhouse match **#${m.id}** has been open for ${Math.floor((now - m.createdAt) / 3_600_000)} h — set a result or cancel it`);
    const done = all.filter((m) => m.status === 'done' && m.endedAt >= from);
    const cancelled = all.filter((m) => m.status === 'cancelled' && (m.endedAt ?? m.createdAt) >= from).length;
    if (!done.length && !cancelled) return;
    const per = {};
    for (const m of done) per[m.game] = (per[m.game] ?? 0) + 1;
    const games = Object.entries(per).map(([k, n]) => `${GAMES[k]?.name ?? k} ${n}`).join(' · ');
    const count = {}; const mvps = {};
    for (const m of done) {
      for (const t of m.teams ?? []) for (const p of t) if (!/^9{4}/.test(p.userId)) count[p.userId] = (count[p.userId] ?? 0) + 1;
      for (const u of m.mvp?.winners ?? []) mvps[u] = (mvps[u] ?? 0) + 1;
    }
    const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
    const mvp = Object.entries(mvps).sort((a, b) => b[1] - a[1])[0];
    out.last.push(`🎮 **${plural(done.length, 'inhouse match', 'inhouse matches')}** played${games ? ` (${games})` : ''}${cancelled ? ` · ${cancelled} cancelled` : ''} · ${Object.keys(count).length} different players`);
    if (top) out.last.push(`　Most games: <@${top[0]}> (${top[1]})${mvp ? ` · Most MVPs: <@${mvp[0]}> (${mvp[1]}×)` : ''}`);
  });

  // EVOLLEY
  safe(() => {
    const vb = Object.values(g.volleyball ?? {});
    const played = vb.filter((x) => x.finished && x.start >= from && x.start < now && !x.cancelled);
    for (const x of played) out.last.push(`🏐 ${x.title} ${DateTime.fromMillis(x.start, { zone: TZ }).setLocale('en-GB').toFormat('ccc d LLL')}: ${x.in.length}/${x.spots} signed up`);
    const upcoming = vb.filter((x) => !x.finished && !x.cancelled && x.start > now && x.start < to).sort((a, b) => a.start - b.start);
    for (const x of upcoming) {
      const when = DateTime.fromMillis(x.start, { zone: TZ }).setLocale('en-GB').toFormat('ccc d LLL, HH:mm');
      out.next.push(`🏐 ${x.title} **${when}** · ${x.scheduled ? 'board not posted yet' : `${x.in.length}/${x.spots} signed up`}`);
      if (!x.scheduled && x.start - now < 3 * DAY && x.in.length < Math.ceil(x.spots / 2)) out.attention.push(`🏐 ${x.title} **${when}** has only ${x.in.length}/${x.spots} signed up — maybe give it a push?`);
    }
  });

  // Team events
  safe(() => {
    const evs = Object.values(g.events ?? {}).filter((e) => e.start > now && e.start < to).sort((a, b) => a.start - b.start);
    for (const e of evs.slice(0, 6)) out.next.push(`📣 ${e.title} · ${e.roleId ? `<@&${e.roleId}> · ` : ''}${DateTime.fromMillis(e.start, { zone: TZ }).setLocale('en-GB').toFormat('ccc d LLL, HH:mm')}`);
    if (evs.length > 6) out.next.push(`　…and ${evs.length - 6} more team events`);
  });

  // Members & moderation
  safe(() => {
    const joins = (d.joins ?? []).filter((t) => t >= from).length;
    const leaves = (d.leaves ?? []).filter((t) => t >= from).length;
    const total = guild?.memberCount;
    const counting = (d.joins?.length || d.leaves?.length) || (d.restarts ?? []).some((t) => t < from);
    if (total) out.last.unshift(`👥 **${total.toLocaleString('en-US')} members**${counting ? ` (+${joins} joined · −${leaves} left)` : ' · joins/leaves are counted from now on'}`);
    const warns = Object.values(g.board?.warnings ?? {}).flat().filter((w) => w.at >= from).length;
    const bans = (d.bans ?? []).filter((t) => t >= from).length;
    const hpNow = g.honeypot?.count ?? 0;
    const hp = d.hp != null ? Math.max(0, hpNow - d.hp) : 0;
    const mod = [warns && plural(warns, 'warning'), bans && plural(bans, 'ban'), hp && `${hp} spam bot${hp === 1 ? '' : 's'} caught by the trap`].filter(Boolean);
    if (mod.length) out.last.push(`🛡️ ${mod.join(' · ')}`);
  });

  // Bot health
  safe(() => {
    const restarts = (d.restarts ?? []).filter((t) => t >= from).length;
    const size = fs.existsSync(store.FILE) ? fs.statSync(store.FILE).size : 0;
    const mb = (size / 1_048_576).toFixed(1);
    out.health.push(`🔄 ${plural(restarts, 'restart')} this week${restarts > 5 ? ' — **more than usual**, check the console for errors' : ''} · 💾 data file ${mb} MB${size > 50 * 1_048_576 ? ' — **getting big**' : ''}`);
    const season = safe(() => require('./inhouse/season').status(gid));
    const weeks = season?.startedAt ? Math.floor((now - season.startedAt) / WEEK) : 0;
    if (weeks >= 1) {
      out.health.push(`🏁 ${season.name} has been running for ${plural(weeks, 'week')}${weeks >= 16 ? ' — time to think about ending the season?' : ''}`);
    }
  });
  return out;
}

function digestMessage(client, gid, { preview = false } = {}) {
  const x = gather(client, gid);
  const now = DateTime.now().setZone(TZ).setLocale('en-GB');
  const range = `${now.minus({ days: 7 }).toFormat('d LLL')} – ${now.minus({ days: 1 }).toFormat('d LLL')}`;
  const c = new ContainerBuilder().setAccentColor(x.attention.length ? colors.warning ?? 0xf59e0b : colors.primary);
  const sep = () => c.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# NTNUI E-SPORT · BOARD ONLY${preview ? ' · PREVIEW' : ''}\n# 📊 Weekly Board Digest\n-# Last week: ${range}`));
  sep();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(x.attention.length
    ? `## ⚠️ Needs Attention\n${x.attention.map((l) => `• ${l}`).join('\n')}`
    : '## ✅ Nothing Needs Attention\nAll aktivHverdag shifts are covered, no tickets or feedback are waiting. Nice!'));
  if (x.last.length) { sep(); c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 📈 Last Week\n${x.last.join('\n')}`)); }
  sep();
  c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## 📅 This Week\n${x.next.length ? x.next.join('\n') : '*Nothing scheduled in the next 7 days.*'}`));
  if (x.health.length) { sep(); c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# 🩺 ${x.health.join('\n-# ')}`)); }
  if (x.links.length) c.addActionRowComponents(new ActionRowBuilder().addComponents(x.links.map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(l.url).setLabel(l.label).setEmoji(l.emoji))));
  for (const t of c.components) if (t.data?.content?.length > 3900) t.setContent(`${t.data.content.slice(0, 3890)}…`);
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

async function post(client, gid, { preview = false, channel = null } = {}) {
  const d = dg(gid);
  const ch = channel ?? (d.channelId ? await client.channels.fetch(d.channelId).catch(() => null) : null);
  if (!ch) return null;
  const msg = await ch.send(digestMessage(client, gid, { preview })).catch((err) => { console.error('[digest] post', err.message); return null; });
  if (msg && !preview) {
    d.hp = store.guild(gid).honeypot?.count ?? 0; // spam-trap catches are counted from here
    for (const k of ['joins', 'leaves', 'bans', 'restarts']) d[k] = prune(d[k]);
    store.save();
  }
  return msg;
}

// ── Monday morning ─────────────────────────────────────────
async function tick(client) {
  const { day, time } = cfg();
  const now = DateTime.now().setZone(TZ);
  const [h, mi] = String(time).split(':').map(Number);
  if (now.weekday !== day || now.hour < h || (now.hour === h && now.minute < (mi || 0))) return;
  const week = now.toFormat('kkkk-WW');
  for (const gid of store.guildIds()) {
    const d = dg(gid);
    if (!d.channelId || d.lastWeek === week) continue;
    d.lastWeek = week; // set first, so a failing post doesn't repeat every 30 seconds
    store.save();
    if (d.hp == null) d.hp = store.guild(gid).honeypot?.count ?? 0;
    await post(client, gid);
  }
}

// ── Board panel: 📊 Weekly Digest ──────────────────────────
function menu(gid) {
  const d = dg(gid);
  const { day, time } = cfg();
  const dayName = DateTime.fromObject({ weekday: day }).setLocale('en-GB').toFormat('cccc');
  return {
    flags: MessageFlags.Ephemeral,
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('📊 Weekly Board Digest')
      .setDescription(`Every **${dayName} at ${time}** the bot posts one summary for the board: what needs attention, how last week went, and what's coming up this week.\n\n` +
        `**Status:** ${d.channelId ? `✅ On — posted in <#${d.channelId}>` : '⏸️ Off — pick a channel to turn it on'}\n-# Pick a private board channel. It never changes anything — it only reads.`)],
    components: [
      new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId('dg:ch').setChannelTypes(0).setPlaceholder(d.channelId ? 'Move it to another channel' : 'Pick the board channel')),
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('dg:now').setLabel('Preview Now').setEmoji('👀').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('dg:off').setLabel('Turn Off').setEmoji('⏸️').setStyle(ButtonStyle.Secondary).setDisabled(!d.channelId),
      ),
    ],
  };
}

async function onButton(i) {
  const action = i.customId.split(':')[1];
  const board = require('./board');
  if (!board.isBoard(i)) return i.reply({ flags: MessageFlags.Ephemeral, embeds: [new EmbedBuilder().setColor(colors.danger).setDescription('Only the board can use this.')] });
  const gid = i.guildId;
  const d = dg(gid);
  if (action === 'menu') return i.reply(menu(gid));
  if (action === 'ch') {
    const ch = i.channels?.first();
    if (!ch) return i.update(menu(gid));
    d.channelId = ch.id;
    if (d.hp == null) d.hp = store.guild(gid).honeypot?.count ?? 0;
    store.save();
    return i.update(menu(gid));
  }
  if (action === 'off') { d.channelId = null; store.save(); return i.update(menu(gid)); }
  if (action === 'now') {
    await i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    if (!d.channelId) return i.editReply({ ...digestMessage(i.client, gid, { preview: true }), flags: MessageFlags.IsComponentsV2 }).catch((err) => console.error('[digest] preview', err));
    const msg = await post(i.client, gid, { preview: true });
    return i.editReply({ embeds: [new EmbedBuilder().setColor(msg ? colors.success : colors.danger).setDescription(msg ? `👀 Preview posted in <#${d.channelId}> — [jump to it](${msg.url}).\n-# The real one still comes on schedule.` : 'I couldn\'t post there — check my permissions in that channel.')] });
  }
  return null;
}

module.exports = { name: 'digest', prefix: 'dg', commands: [], commandNames: [], init, tick, onButton, digestMessage, gather, post };
