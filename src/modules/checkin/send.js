// Team Check-In: everything that talks to Discord — reading who is on a team, posting the question in team chats,
// DMs, reminders, keeping the team messages and the overview up to date, and closing a check-in.
//
// Team messages and the overview are refreshed a moment after an answer (bundled), so ten quick clicks = one edit.

const { GatewayIntentBits } = require('discord.js');
const store = require('../../store');
const S = require('./state');
const R = require('./render');

const HOUR = 3_600_000;

// ── Bundled refreshes ────────────────────────────────────────
const timers = new Map(); // key → { timer, fn }
function later(key, fn, ms = 1500) {
  if (timers.has(key)) return;
  const timer = setTimeout(() => { timers.delete(key); Promise.resolve().then(fn).catch((err) => console.error('[checkin refresh]', err?.message ?? err)); }, ms);
  timer.unref?.();
  timers.set(key, { timer, fn });
}
/** Run every waiting refresh now (shutdown, tests). */
async function flushRefreshes() {
  const jobs = [...timers.values()];
  for (const [k, v] of timers) { clearTimeout(v.timer); timers.delete(k); }
  for (const j of jobs) await Promise.resolve().then(j.fn).catch(() => {});
}

async function fetchCh(client, id) {
  if (!id) return null;
  return client.channels.fetch(id).catch(() => null);
}

// ── Who is on a team ─────────────────────────────────────────
const fetchedAt = new Map(); // gid → when all members were last loaded
/** The people with a team role right now: [{ id, name }], or null when the role is gone. Bots are skipped. */
async function roleMembers(client, gid, roleId) {
  const guild = await client.guilds.fetch(gid).catch(() => null);
  if (!guild) return null;
  const role = guild.roles?.cache?.get?.(roleId) ?? await guild.roles?.fetch?.(roleId).catch(() => null);
  if (!role) return null;
  const canLoadAll = client.options?.intents?.has?.(GatewayIntentBits.GuildMembers);
  if (canLoadAll && Date.now() - (fetchedAt.get(gid) ?? 0) > 60_000) {
    await guild.members.fetch({ time: 30_000 }).then(() => fetchedAt.set(gid, Date.now())).catch(() => {});
  }
  return [...(role.members?.values?.() ?? [])].filter((m) => !m.user?.bot)
    .map((m) => ({ id: m.id, name: m.displayName ?? m.user?.globalName ?? m.user?.username ?? m.id }));
}
async function roleName(client, gid, roleId) {
  const guild = await client.guilds.fetch(gid).catch(() => null);
  const role = guild?.roles?.cache?.get?.(roleId) ?? await guild?.roles?.fetch?.(roleId).catch(() => null);
  return role?.name ?? null;
}

// ── Posting and refreshing ───────────────────────────────────
/** Post (or re-post) a team's question in its team chat. */
async function postTeam(client, x, t) {
  const ch = await fetchCh(client, t.channelId);
  if (!ch?.send) return false;
  const msg = await ch.send(R.teamMessage(x, t, { ping: true })).catch(() => null);
  if (!msg) return false;
  t.messageId = msg.id;
  if (x.test) x.testArtifacts.push({ channelId: ch.id, messageId: msg.id });
  store.save();
  return true;
}
async function refreshTeamNow(client, x, t) {
  if (!t.messageId) return;
  const ch = await fetchCh(client, t.channelId);
  await ch?.messages?.edit(t.messageId, R.teamMessage(x, t)).catch(() => {});
}
const refreshTeam = (client, gid, x, t) => later(`team:${gid}:${x.id}:${t.key}`, () => refreshTeamNow(client, x, t));

/** Put the live overview in its channel: edits the messages it already has, adds or removes messages when it grows or shrinks. */
async function refreshOverviewNow(client, gid, x) {
  const ch = await fetchCh(client, x.overview?.channelId);
  if (!ch?.send) return false;
  const payloads = R.overviewMessages(x);
  const ids = [...(x.overview.messageIds ?? [])];
  const kept = [];
  for (let k = 0; k < payloads.length; k++) {
    let id = ids[k];
    if (id) {
      const ok = await ch.messages?.edit(id, payloads[k]).then(() => true).catch(() => false);
      if (!ok) { await ch.messages?.delete(id).catch(() => {}); id = null; } // deleted by hand, or the layout changed: post it again
    }
    if (!id) {
      const msg = await ch.send(payloads[k]).catch(() => null);
      if (!msg) break;
      id = msg.id;
      if (x.test) x.testArtifacts.push({ channelId: ch.id, messageId: id });
    }
    kept.push(id);
  }
  for (const id of ids.slice(payloads.length)) await ch.messages?.delete(id).catch(() => {});
  x.overview.messageIds = kept;
  store.save();
  return kept.length > 0;
}
const refreshOverview = (client, gid, x) => later(`ov:${gid}:${x.id}`, () => refreshOverviewNow(client, gid, x));

/** Move the overview to another channel (the old messages are removed). */
async function moveOverview(client, gid, x, channelId) {
  if (x.overview.channelId && x.overview.channelId !== channelId) {
    const old = await fetchCh(client, x.overview.channelId);
    for (const id of x.overview.messageIds ?? []) await old?.messages?.delete(id).catch(() => {});
    x.overview.messageIds = [];
  }
  x.overview.channelId = channelId;
  return refreshOverviewNow(client, gid, x);
}

/** After an answer: the team's message and the overview catch up a moment later. */
function changed(client, gid, x, t) {
  if (t) refreshTeam(client, gid, x, t);
  refreshOverview(client, gid, x);
  later(`panel:${gid}`, () => require('../board').refreshPanel?.(client, gid), 15_000); // the Board Panel's status line
}

// ── DMs ──────────────────────────────────────────────────────
/** DM one player about one team. Fake (test) players never get DMs. */
async function dm(client, gid, x, t, uid, opts = {}) {
  if (S.isFake(uid)) return 'skipped';
  const p = t.players[uid];
  const user = await client.users.fetch(uid).catch(() => null);
  const ok = user ? await user.send(R.dmMessage(gid, x, t, uid, opts)).then(() => true).catch(() => false) : false;
  if (p) p.dm = ok ? 'sent' : (p.dm === 'sent' ? 'sent' : 'failed');
  return ok ? 'sent' : 'failed';
}
/** Does this team need DMs? Always when it has no team chat (else nobody would see the question). */
const needsDm = (x, t) => x.dm || !t.channelId || !t.messageId;

/** Start: post in every team chat, then DM the players. Returns what happened, for the board's summary. */
async function ask(client, gid, x) {
  const out = { posted: 0, chatFailed: [], dmSent: 0, dmFailed: 0, players: 0 };
  for (const t of Object.values(x.teams)) {
    if (t.channelId) { if (await postTeam(client, x, t)) out.posted++; else out.chatFailed.push(t.name); }
  }
  for (const t of Object.values(x.teams)) {
    for (const [uid, p] of S.activePlayers(t)) {
      out.players++;
      if (!needsDm(x, t) || p.answer) continue;
      const r = await dm(client, gid, x, t, uid);
      if (r === 'sent') out.dmSent++; else if (r === 'failed') out.dmFailed++;
    }
  }
  store.save();
  await refreshOverviewNow(client, gid, x);
  return out;
}

/**
 * Remind everyone who hasn't answered: a DM each, and one message per team chat that mentions them.
 * Every reminder is written down per player and per team chat as it goes out (automatic ones: '72h', '24h'), so after
 * a restart in the middle nobody gets the same reminder twice. A manual "Remind Now" always goes out again.
 */
async function remind(client, gid, x, kind = 'manual', ctx = null) {
  const out = { dms: 0, failed: 0, chats: 0, waiting: 0, skipped: 0 };
  const auto = kind !== 'manual';
  if (auto) {
    const was = x.reminders[kind];
    x.reminders[kind] = was && was !== 'sending' ? was : 'sending';
    if (!store.flush()) { x.reminders[kind] = was; return { ...out, error: 'saving failed, so no reminders were sent (they go out once saving works again)' }; }
  }
  for (const t of Object.values(x.teams)) {
    if (ctx && !ctx.alive()) { store.save(); return out; } // stopped by the scheduler: the rest goes out on the next run
    const waiting = S.activePlayers(t).filter(([, p]) => !p.answer).map(([uid]) => uid);
    if (!waiting.length) continue;
    out.waiting += waiting.length;
    const real = waiting.filter((u) => !S.isFake(u));
    t.reminded ??= {};
    if (auto && t.reminded[kind]) out.skipped++;
    else if (t.messageId && real.length) {
      const ch = await fetchCh(client, t.channelId);
      const link = ch?.guildId ? ` (https://discord.com/channels/${ch.guildId}/${ch.id}/${t.messageId})` : '';
      const msg = await ch?.send?.({ content: `⏰ ${real.map((u) => `<@${u}>`).join(' ')}: are you staying on **${t.name}** for ${x.name}? Press a button on the check-in message above${link}. It closes <t:${Math.floor(x.deadline / 1000)}:R>.`,
        allowedMentions: { users: real } }).catch(() => null);
      if (msg) { out.chats++; if (x.test) x.testArtifacts.push({ channelId: ch.id, messageId: msg.id }); }
      if (auto) { t.reminded[kind] = Date.now(); store.flush(); }
    }
    if (needsDm(x, t)) {
      for (const uid of real) {
        const p = t.players[uid];
        if (auto && p?.reminded?.[kind]) { out.skipped++; continue; }
        const r = await dm(client, gid, x, t, uid, { reminder: true });
        if (r === 'sent') out.dms++; else out.failed++;
        if (auto && p) { (p.reminded ??= {})[kind] = Date.now(); store.save(); }
      }
    }
  }
  x.reminders[kind] = Date.now();
  store.save();
  return out;
}

/**
 * Bring the teams up to date with their roles: new people on a team are added (and asked),
 * people who lost the role are taken off (their answer is kept, in case they come back).
 */
async function syncMembers(client, gid, x) {
  const out = { added: [], removed: [], missing: [] };
  for (const t of Object.values(x.teams)) {
    if (!t.roleId || x.test) continue;
    const now = await roleMembers(client, gid, t.roleId);
    if (!now) { out.missing.push(t.name); continue; }
    const ids = new Set(now.map((m) => m.id));
    for (const m of now) {
      const p = t.players[m.id];
      if (p && !p.gone) { p.name = m.name; continue; }
      if (p) { p.gone = false; p.name = m.name; } else t.players[m.id] = { name: m.name, answer: null, note: null, at: null, by: null, dm: null, gone: false };
      out.added.push(`${m.name} (${t.name})`);
      if (x.status === 'open' && needsDm(x, t) && !t.players[m.id].answer) await dm(client, gid, x, t, m.id);
    }
    // without the Server Members intent Discord only tells me about members it has cached: then nobody is taken off
    // (they'd look "gone" just because they weren't online), only new people are added
    if (client.options?.intents?.has?.(GatewayIntentBits.GuildMembers)) {
      for (const [uid, p] of Object.entries(t.players)) if (!p.gone && !ids.has(uid)) { p.gone = true; out.removed.push(`${p.name} (${t.name})`); }
    } else out.partial = true;
    refreshTeam(client, gid, x, t);
  }
  store.save();
  refreshOverview(client, gid, x);
  return out;
}

/** Close a check-in: the buttons stop working, the messages say it's closed. Answers are kept. */
async function close(client, gid, x) {
  if (x.status === 'closed') return;
  x.status = 'closed';
  x.closedAt = Date.now();
  store.save();
  for (const t of Object.values(x.teams)) await refreshTeamNow(client, x, t);
  await refreshOverviewNow(client, gid, x);
}
async function reopen(client, gid, x) {
  x.status = 'open';
  x.closedAt = null;
  store.save();
  for (const t of Object.values(x.teams)) await refreshTeamNow(client, x, t);
  await refreshOverviewNow(client, gid, x);
}

/** Remove every message a test check-in posted. */
async function cleanUpMessages(client, x) {
  let n = 0;
  for (const a of x.testArtifacts ?? []) {
    const ch = await fetchCh(client, a.channelId);
    if (await ch?.messages?.delete(a.messageId).then(() => true).catch(() => false)) n++;
  }
  return n;
}

// ── Every 30 seconds ─────────────────────────────────────────
const AUTO = [['72h', 72 * HOUR], ['24h', 24 * HOUR]];
const SYNC_EVERY = 6 * HOUR;
async function tick(client, ctx) {
  for (const gid of store.guildIds()) {
    const all = Object.values(store.guild(gid).checkin?.runs ?? {});
    for (const x of all) {
      if (ctx && !ctx.alive()) return;
      if (x.status !== 'open') continue;
      const now = Date.now();
      if (now >= x.deadline) { await close(client, gid, x); continue; }
      // people who joined or left a team meanwhile (role given or taken): kept up to date a few times a day
      if (!x.test && now - (x.syncedAt ?? x.createdAt) > SYNC_EVERY) {
        x.syncedAt = now;
        store.save();
        await syncMembers(client, gid, x).catch((err) => console.error('[checkin sync]', err?.message ?? err));
      }
      if (x.test || !x.autoRemind) continue;
      for (const [k, before] of AUTO) {
        if (x.reminders[k] && x.reminders[k] !== 'sending') continue; // 'sending' = interrupted by a restart: finish it (nobody gets it twice)
        const at = x.deadline - before;
        if (now < at) continue;
        if (at - x.createdAt < 12 * HOUR) { x.reminders[k] = 'skipped'; store.save(); continue; } // too soon after the start to nag
        await remind(client, gid, x, k, ctx);
        await refreshOverviewNow(client, gid, x);
        break; // one reminder per tick
      }
    }
  }
}

module.exports = {
  later, flushRefreshes, fetchCh, roleMembers, roleName, postTeam, refreshTeamNow, refreshTeam, refreshOverviewNow, refreshOverview, moveOverview,
  changed, dm, needsDm, ask, remind, syncMembers, close, reopen, cleanUpMessages, tick, AUTO,
};
