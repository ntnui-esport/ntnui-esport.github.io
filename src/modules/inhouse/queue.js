// Queue flow: almost-full pings, session open/close and tonight's recap, ready checks, scheduled opening/closing.

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../../store');
const { colors, inhouse: settings } = require('../../config');
const { GAMES } = require('./games');
const { hasAsset } = require('../../util/brand');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');
const Core = require('./core');
const Economy = require('./economy');
const Matches = require('./matches');
const Panel = require('./panel');
const Results = require('./results');

// ── 📣 "Almost full" ping ───────────────────────────────────
async function clearAlmostFull(client, gid, game, resetDone = true) {
  const st = Core.gameCfg(gid, game).almostFull;
  if (!st) return;
  if (st.msg) {
    const ch = await client.channels.fetch(st.msg.channelId).catch(() => null);
    await ch?.messages.delete(st.msg.messageId).catch(() => {});
    st.msg = null;
  }
  st.since = null;
  if (resetDone) st.done = false;
}
function almostFullEmbed(gid, game, n) {
  const def = GAMES[game];
  const cfg = Core.gameCfg(gid, game);
  return new EmbedBuilder().setColor(def.color)
    .setTitle(`${def.logo} ${def.name} queue is ${n}/${Core.QUEUE_SIZE} — ${Core.QUEUE_SIZE - n} more and it pops!`)
    .setDescription(`\`${'▰'.repeat(n)}${'▱'.repeat(Core.QUEUE_SIZE - n)}\`\nJump in at <#${cfg.queueChannelId}> 🎮`);
}
async function almostFullTick(client, gid, game) {
  const cfg = Core.gameCfg(gid, game);
  const st = (cfg.almostFull ??= {});
  const n = Core.queueOf(gid, game).filter((e) => !Core.isDummy(e.userId)).length; // dummies never trigger pings
  const at = settings.almostFullAt ?? 8;
  if (!cfg.open || Core.ih(gid).almostFullOff) return clearAlmostFull(client, gid, game, true);
  if (n < at || n >= Core.QUEUE_SIZE) { if (st.msg) await clearAlmostFull(client, gid, game, false); st.since = null; return; }
  st.since ??= Date.now();
  if (st.msg) {
    if (st.msg.count !== n) {
      const ch = await client.channels.fetch(st.msg.channelId).catch(() => null);
      await ch?.messages.edit(st.msg.messageId, { embeds: [almostFullEmbed(gid, game, n)] }).catch(() => {});
      st.msg.count = n;
    }
    return;
  }
  if (st.done || Date.now() - st.since < (settings.almostFullAfterSeconds ?? 60) * 1000) return;
  const ch = await client.channels.fetch(cfg.announceChannelId ?? cfg.queueChannelId).catch(() => null);
  if (!ch) return;
  const msg = await ch.send({
    content: cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : undefined,
    allowedMentions: { roles: cfg.pingRoleId ? [cfg.pingRoleId] : [] },
    embeds: [almostFullEmbed(gid, game, n)],
  }).catch(() => null);
  if (msg) { st.msg = { channelId: ch.id, messageId: msg.id, count: n }; st.done = true; store.save(); }
}

// ── 🏁 Open/close tracking, auto-close and 🌙 tonight's recap ──
async function sessionTick(client, gid, game, now) {
  const data = Core.ih(gid);
  const cfg = Core.gameCfg(gid, game);
  if (!cfg.queueChannelId) return false;
  let changed = false;
  // Auto-close a scheduled session that has gone quiet
  if (cfg.open && cfg.autoOpened && !data.autoCloseOff) {
    const busy = Core.queueOf(gid, game).some((e) => !Core.isDummy(e.userId))
      || Object.values(data.ready).some((rc) => rc.game === game)
      || Object.values(data.matches).some((m) => m.game === game && m.status === 'live');
    if (busy) cfg.emptySince = null;
    else {
      cfg.emptySince ??= now;
      if (now - cfg.emptySince >= (settings.autoCloseMinutes ?? 45) * 60_000) {
        cfg.open = false;
        data.queues[game] = [];
        await clearOpenPing(client, gid, game);
        Core.log(client, gid, `🏁 ${Core.gTag(game)} queue closed automatically — empty for ${settings.autoCloseMinutes ?? 45} minutes`);
        await Panel.refreshPanel(client, gid, game);
        changed = true;
      }
    }
  }
  // Opened / closed since the last check?
  if (cfg.open && !cfg.wasOpen) { cfg.wasOpen = true; cfg.openedAt = now; changed = true; }
  if (!cfg.open && cfg.wasOpen) {
    cfg.wasOpen = false;
    cfg.autoOpened = false;
    cfg.emptySince = null;
    await clearAlmostFull(client, gid, game, true);
    await postRecap(client, gid, game, cfg.openedAt ?? now - 6 * 3_600_000).catch((err) => console.error('[inhouse] recap', err));
    changed = true;
  }
  await almostFullTick(client, gid, game);
  return changed;
}

async function postRecap(client, gid, game, since) {
  const data = Core.ih(gid);
  const def = GAMES[game];
  const cfg = Core.gameCfg(gid, game);
  // Recaps go to general (the channel the "queue open" ping uses), not match history
  const chId = cfg.announceChannelId ?? data.recapChannelId ?? cfg.historyChannelId;
  if (!chId) return;
  const ms = Object.values(data.matches).filter((m) => m.game === game && m.status === 'done' && !m.test && m.endedAt >= since);
  if (!ms.length) return;
  const rec = {};
  const add = (u, won) => { if (Core.isDummy(u)) return; const r = (rec[u] ??= { w: 0, l: 0, mvps: 0 }); if (won) r.w++; else r.l++; };
  for (const m of ms) m.teams.forEach((team, t) => team.forEach((p) => add(p.userId, m.winner === t + 1)));
  for (const m of ms) for (const u of m.mvp?.winners ?? []) if (rec[u]) rec[u].mvps++;
  const players = Object.entries(rec);
  const by = (f) => players.slice().sort(f)[0];
  const mvp = by((a, b) => b[1].mvps - a[1].mvps);
  const hot = by((a, b) => (b[1].w - b[1].l) - (a[1].w - a[1].l) || b[1].w - a[1].w);
  const grinder = by((a, b) => (b[1].w + b[1].l) - (a[1].w + a[1].l));
  const upset = ms.map((m) => {
    const win = m.totals[m.winner - 1]; const lose = m.totals[2 - m.winner];
    return { m, gap: lose > win ? ((lose - win) / ((lose + win) / 2)) * 100 : 0 };
  }).sort((a, b) => b.gap - a.gap)[0];
  const longest = ms.slice().sort((a, b) => (b.endedAt - b.createdAt) - (a.endedAt - a.createdAt))[0];
  const bounties = ms.flatMap((m) => m.bountyClaims ?? []);
  const predictors = {};
  for (const m of ms) for (const [u, t] of Object.entries(m.predictions ?? {})) { const p = (predictors[u] ??= { c: 0, t: 0 }); p.t++; if (t === m.winner) p.c++; }
  const bestPred = Object.entries(predictors).sort((a, b) => b[1].c - a[1].c || a[1].t - b[1].t)[0];
  const day = DateTime.fromMillis(since).setZone(TZ).toFormat('cccc');
  const lines = [
    mvp && mvp[1].mvps ? `🏅 **Most MVPs tonight:** <@${mvp[0]}> (${mvp[1].mvps})` : null,
    hot ? `🔥 **Hot hand:** <@${hot[0]}> went **${hot[1].w}–${hot[1].l}**` : null,
    upset?.gap >= 2 ? `😱 **Biggest upset:** ${Results.sideName(upset.m.winner)} won Match #${upset.m.id} despite a ${upset.gap.toFixed(1)}% rating gap` : null,
    grinder ? `🏃 **Most games:** <@${grinder[0]}> (${grinder[1].w + grinder[1].l})` : null,
    `⏱️ **Longest game:** Match #${longest.id} · ${Math.round((longest.endedAt - longest.createdAt) / 60000)} min`,
    bounties.length ? `💰 **Bounties claimed:** ${bounties.map((b) => `<@${b.userId}>'s ${b.streak}-win streak`).join(', ')}` : null,
    bestPred && bestPred[1].c ? `🔮 **Best predictor:** <@${bestPred[0]}> (${bestPred[1].c}/${bestPred[1].t} correct)` : null,
    (() => {
      const wins = ms.flatMap((m) => m.betResult?.results ?? []).sort((a, b) => b.profit - a.profit)[0];
      return wins?.profit > 0 ? `⭐ **Biggest bet win:** <@${wins.u}> **+${Economy.spNum(wins.profit)}** Studiepoeng` : null;
    })(),
  ].filter(Boolean);
  const e = new EmbedBuilder().setColor(def.color ?? 0x5b3cc4)
    .setTitle(`🌙 ${day} ${def.logo} ${def.name} Inhouse Recap`)
    .setDescription(`**${ms.length}** match${ms.length > 1 ? 'es' : ''} · **${players.length}** players\n\n${lines.join('\n')}\n\n-# GG everyone — see you next time! 💜`);
  if (hasAsset(`logo-${game}.png`)) e.setThumbnail(`attachment://logo-${game}.png`);
  const ch = await client.channels.fetch(chId).catch(() => null);
  await ch?.send({ embeds: [e], allowedMentions: { parse: [] } }).catch(() => {});
}

// ── Ready check (one per lobby — several can run at once) ───
function readyMessage(rc, pid) {
  const def = GAMES[rc.game];
  const lines = rc.entries.map((e) => `${rc.ready.includes(e.userId) ? '✅' : '⏳'} <@${e.userId}>`);
  return {
    embeds: [new EmbedBuilder().setColor(def.color)
      .setTitle(`${def.logo} ${def.name} — lobby found!`)
      .setDescription(`Press **Ready** <t:${Math.floor(rc.expiresAt / 1000)}:R> or you'll be removed.\n\n${lines.join('\n')}\n\n**${rc.ready.length} / ${rc.entries.length} ready**`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:ready:${pid}`).setLabel('Ready').setEmoji('✅').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`ih:decline:${pid}`).setLabel('Decline').setEmoji('✖️').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ih:forcestart:${pid}`).setLabel('Force start (staff)').setEmoji('⚡').setStyle(ButtonStyle.Secondary),
    )],
  };
}

/** The queue is full: send these 10 to a ready check and open a fresh queue right away. */
async function popQueue(client, gid, game) {
  const data = Core.ih(gid);
  const q = Core.queueOf(gid, game);
  if (q.length < Core.QUEUE_SIZE) return;
  const entries = q.slice(0, Core.QUEUE_SIZE);
  data.queues[game] = q.slice(Core.QUEUE_SIZE);
  clearAlmostFull(client, gid, game, true).catch(() => {}); // tidy-up, nobody waits for it
  await startReadyCheck(client, gid, game, entries);
}

async function startReadyCheck(client, gid, game, entries) {
  const data = Core.ih(gid);
  const cfg = Core.gameCfg(gid, game);
  const pid = `${game}${Date.now().toString(36)}`;
  const t0 = Date.now();
  const rc = { game, entries, ready: entries.filter((e) => Core.isDummy(e.userId)).map((e) => e.userId), expiresAt: Date.now() + settings.readySeconds * 1000, messageId: null };
  data.ready[pid] = rc;
  store.save();
  Panel.refreshPanel(client, gid, game).catch(() => {}); // the panel updates in the background — the ready check goes out right away
  const ch = client.channels.cache?.get?.(cfg.queueChannelId) ?? await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  const ids = entries.map((e) => e.userId);
  const msg = await ch?.send({ content: ids.map((u) => `<@${u}>`).join(' '), allowedMentions: { users: ids }, ...readyMessage(rc, pid) }).catch(() => null);
  if (!msg) { // couldn't post → put everyone back
    clearPending(gid, pid);
    data.queues[game] = [...entries, ...Core.queueOf(gid, game)];
    store.save();
    return Panel.refreshPanel(client, gid, game);
  }
  rc.messageId = msg.id;
  store.save();
  console.log(`[inhouse] ${game} ready check posted in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (rc.ready.length >= rc.entries.length) { // only dummies → start right away
    clearPending(gid, pid);
    store.save();
    return Matches.createMatch(client, gid, game, entries, msg.id);
  }
  Core.log(client, gid, `🔔 ${Core.gTag(game)} queue popped — ready check for ${ids.map((u) => `<@${u}>`).join(' ')}`);
  dmPopped(client, game, ids, msg, rc.expiresAt, gid).catch(() => {}); // not awaited — don't slow down the ready check
  Core.readyTimers.set(pid, setTimeout(() => expireReady(client, gid, pid).catch((err) => console.error('[inhouse] ready check', err)), settings.readySeconds * 1000 + 500));
}

async function dmPopped(client, game, ids, readyMsg, expiresAt, gid) {
  const def = GAMES[game];
  await Promise.all(ids.filter((u) => Core.wantsDm(gid, u)).map(async (u) => {
    const user = await client.users.fetch(u).catch(() => null);
    await user?.send({
      embeds: [new EmbedBuilder().setColor(def.color)
        .setTitle(`${def.logo} Your ${def.name} inhouse is ready!`)
        .setDescription(`The queue just filled up. Press **✅ Ready** in <#${readyMsg.channelId}> <t:${Math.floor(expiresAt / 1000)}:R> — otherwise you'll be removed from the queue.`)],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Go to the ready check').setEmoji('✅').setURL(readyMsg.url),
      )],
    }).catch(() => {}); // DMs closed — they still get pinged in the channel
  }));
}

function clearPending(gid, pid) {
  clearTimeout(Core.readyTimers.get(pid));
  Core.readyTimers.delete(pid);
  delete Core.ih(gid).ready[pid];
}

async function expireReady(client, gid, pid) {
  const rc = Core.ih(gid).ready[pid];
  if (!rc || Date.now() < rc.expiresAt) return;
  const missing = rc.entries.map((e) => e.userId).filter((u) => !rc.ready.includes(u));
  if (!missing.length) return;
  const now = Date.now();
  for (const u of missing) {
    const p = (Core.ih(gid).players[u] ??= {});
    p.noShows = (p.noShows ?? 0) + 1;
    // Repeated no-shows in one evening → short queue cooldown
    p.missed = [...(p.missed ?? []).filter((t) => now - t < (settings.noShowWindowMinutes ?? 180) * 60_000), now];
    if (p.missed.length >= (settings.noShowLimit ?? 2)) {
      p.cooldownUntil = now + (settings.noShowCooldownMinutes ?? 10) * 60_000;
      p.missed = [];
      Core.log(client, gid, `⏳ <@${u}> missed ${settings.noShowLimit ?? 2} ready checks — queue cooldown until <t:${Math.floor(p.cooldownUntil / 1000)}:t>`);
      if (Core.wantsDm(gid, u)) client.users.fetch(u).then((usr) => usr.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('⏳ Short queue cooldown')
        .setDescription(`You missed **${settings.noShowLimit ?? 2} ready checks** in a row, so you can queue again <t:${Math.floor(p.cooldownUntil / 1000)}:R>.\nIf you need to leave, press **Decline** or **Leave Queue** instead — that never gives a cooldown. 💜`)] })).catch(() => {});
    }
  }
  await failReadyCheck(client, gid, pid, missing, 'did not ready up');
}

function fits(game, q, entry) {
  if (q.length >= Core.QUEUE_SIZE) return false;
  if (!entry.role || entry.role === 'fill') return true;
  const r = Core.roleDef(game, entry.role);
  return q.filter((e) => e.role === entry.role).length < r.perTeam * 2;
}

async function failReadyCheck(client, gid, pid, removeIds, why) {
  const data = Core.ih(gid);
  const rc = data.ready[pid];
  if (!rc) return;
  const game = rc.game;
  clearPending(gid, pid);

  // Everyone who was ready goes back to the FRONT of the queue (if their role still has room).
  const q = Core.queueOf(gid, game).slice();
  const back = rc.entries.filter((e) => !removeIds.includes(e.userId));
  const bumped = [];
  const front = [];
  for (const e of back) {
    if (fits(game, [...front, ...q], e)) front.push(e);
    else bumped.push(e.userId);
  }
  data.queues[game] = [...front, ...q];
  store.save();
  Core.log(client, gid, `❌ ${Core.gTag(game)} ready check failed — ${removeIds.map((u) => `<@${u}>`).join(', ')} ${why}. ${front.length} player(s) put back at the front${bumped.length ? `, ${bumped.length} bumped (role full)` : ''}.`);

  const cfg = Core.gameCfg(gid, game);
  const ch = await client.channels.fetch(cfg.queueChannelId).catch(() => null);
  await ch?.messages.edit(rc.messageId, {
    embeds: [new EmbedBuilder().setColor(colors.muted).setTitle('❌ Ready check failed')
      .setDescription(
        `${removeIds.map((u) => `<@${u}>`).join(', ')} ${why} and ${removeIds.length > 1 ? 'were' : 'was'} removed.\n` +
        'Everyone who was ready is back at the **front** of the queue. 🔁' +
        (bumped.length ? `\n${bumped.map((u) => `<@${u}>`).join(', ')}: your role filled up in the meantime — please join again.` : ''))],
    components: [],
  }).catch(() => {});
  Core.deleteLater(gid, ch?.id, rc.messageId, 45_000); // "Ready check failed" disappears after 45 s
  if (Core.queueOf(gid, game).length >= Core.QUEUE_SIZE) await popQueue(client, gid, game);
  await Panel.refreshPanel(client, gid, game);
}

// ── Schedule (auto open / close) ────────────────────────────
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function sessionStarts(sch, now = Date.now()) {
  if (!sch) return [];
  const base = DateTime.fromMillis(now, { zone: TZ });
  const [h, mi] = sch.time.split(':').map(Number);
  const anchor = sch.anchor ? DateTime.fromISO(sch.anchor, { zone: TZ }).startOf('day') : null;
  const out = [];
  for (const k of [-1, 0, 1, 2]) {
    const d = base.plus({ weeks: k }).set({ weekday: sch.day, hour: h, minute: mi, second: 0, millisecond: 0 });
    if (sch.every > 1 && anchor) {
      const weeks = Math.round(d.startOf('day').diff(anchor, 'weeks').weeks);
      if (((weeks % sch.every) + sch.every) % sch.every !== 0) continue;
    }
    out.push(d.toMillis());
  }
  return out;
}

function nextSessionMs(sch) {
  if (!sch) return null;
  return sessionStarts(sch).find((t) => t > Date.now()) ?? null;
}
function nextSessionText(sch) {
  if (!sch) return null;
  const next = sessionStarts(sch).find((t) => t > Date.now() - (sch.closeAfter ?? 4) * 3_600_000);
  if (!next) return null;
  return `Next session: <t:${Math.floor(next / 1000)}:F> (<t:${Math.floor(next / 1000)}:R>)`;
}

async function announceOpen(client, gid, game, startMs) {
  const cfg = Core.gameCfg(gid, game);
  const def = GAMES[game];
  await clearOpenPing(client, gid, game); // never two at once
  const chId = cfg.announceChannelId ?? cfg.queueChannelId;
  const ch = await client.channels.fetch(chId).catch(() => null);
  if (!ch) return;
  const elsewhere = chId !== cfg.queueChannelId;
  const msg = await ch.send({
    content: cfg.pingRoleId ? `<@&${cfg.pingRoleId}>` : undefined,
    allowedMentions: { roles: cfg.pingRoleId ? [cfg.pingRoleId] : [] },
    embeds: [new EmbedBuilder().setColor(def.color).setTitle(`🟢 ${def.name} inhouse queue is open!`)
      .setDescription(`${startMs ? `Games start <t:${Math.floor(startMs / 1000)}:t>. ` : ''}Pick your role on the queue panel ${elsewhere ? `in <#${cfg.queueChannelId}>` : 'above'}. Have fun! 🎮`)],
  }).catch(() => null);
  if (msg) { cfg.openPing = { channelId: ch.id, messageId: msg.id }; store.save(); }
}

/** Removes the "queue is open" ping (called whenever the queue closes). */
async function clearOpenPing(client, gid, game) {
  const cfg = Core.gameCfg(gid, game);
  if (!cfg.openPing) return;
  const { channelId, messageId } = cfg.openPing;
  cfg.openPing = null;
  store.save();
  const ch = await client.channels.fetch(channelId).catch(() => null);
  await ch?.messages.delete(messageId).catch(() => {});
}

async function runSchedules(client, gid) {
  const now = Date.now();
  let changed = false;
  for (const game of Object.keys(GAMES)) {
    const cfg = Core.gameCfg(gid, game);
    const sch = cfg.schedule;
    if (!sch || !cfg.queueChannelId) continue;
    for (const start of sessionStarts(sch, now)) {
      const key = String(start);
      const openAt = start - (sch.openBefore ?? 5) * 60_000;
      const closeAt = start + (sch.closeAfter ?? 4) * 3_600_000;
      if (now >= openAt && now < closeAt && cfg.autoOpened !== key) {
        cfg.autoOpened = key;
        changed = true;
        if (!cfg.open) {
          cfg.open = true;
          cfg.autoOpened = true;
          Core.log(client, gid, `📅 ${Core.gTag(game)} queue opened automatically (schedule)`);
          await Panel.refreshPanel(client, gid, game);
          await announceOpen(client, gid, game, start);
        }
      }
      if (now >= closeAt && now < closeAt + 3_600_000 && cfg.autoClosed !== key) {
        cfg.autoClosed = key;
        changed = true;
        if (cfg.open) {
          cfg.open = false;
          Core.ih(gid).queues[game] = [];
          await clearOpenPing(client, gid, game);
          Core.log(client, gid, `📅 ${Core.gTag(game)} queue closed automatically (schedule)`);
          await Panel.refreshPanel(client, gid, game);
        }
      }
    }
  }
  if (changed) store.save();
}

Object.assign(module.exports, {
  clearAlmostFull, almostFullEmbed, almostFullTick, sessionTick, postRecap, readyMessage, popQueue, startReadyCheck, dmPopped, clearPending, expireReady, fits, failReadyCheck, DAYS, sessionStarts, nextSessionMs, nextSessionText, announceOpen, clearOpenPing, runSchedules,
});
