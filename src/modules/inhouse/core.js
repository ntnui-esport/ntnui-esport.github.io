// Shared basics for every inhouse file: game/queue/match state helpers, dummy (test) players, the staff log,
// temporary messages, backups to Discord, DM settings and two-step confirmations. Depends on nothing else in inhouse/.

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { GAMES } = require('./games');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');

const QUEUE_SIZE = 10;

// ── Temporary messages (queue channel stays clean) ──
// Remembered in the data file, so they still get deleted if the bot restarts in between.
let CLIENT = null; // set in init — lets deleteLater delete right on time
function setClient(client) { CLIENT = client; }
function deleteLater(gid, channelId, messageId, ms) {
  if (!channelId || !messageId) return;
  const entry = { channelId, messageId, at: Date.now() + ms };
  (ih(gid).cleanup ??= []).push(entry);
  store.save();
  // On time (the 30-second tick is only the backup, e.g. after a restart)
  if (CLIENT) setTimeout(() => runCleanup(CLIENT, gid).then((ch) => ch && store.save()).catch(() => {}), ms + 250);
}
async function runCleanup(client, gid) {
  const data = ih(gid);
  if (!data.cleanup?.length) return false;
  const now = Date.now();
  const due = data.cleanup.filter((x) => x.at <= now);
  if (!due.length) return false;
  data.cleanup = data.cleanup.filter((x) => x.at > now);
  for (const x of due) {
    const ch = await client.channels.fetch(x.channelId).catch(() => null);
    await ch?.messages.delete(x.messageId).catch(() => {});
  }
  return true;
}

// ── Test mode: fake "dummy" players (IDs 900000000000000001–…099) ──
// Dummies never get stats, never touch the leaderboard, auto-ready, auto-vote and auto-ban maps.
const DUMMY_PREFIX = '9000000000000000';
const dummyId = (n) => `${DUMMY_PREFIX}${String(n).padStart(2, '0')}`;
const isDummy = (id) => typeof id === 'string' && id.length === 18 && id.startsWith(DUMMY_PREFIX);

// Runs updates of the same message one after another, so two updates at once can never
// post duplicate leaderboards or create two #ongoing-matches channels.
const locks = new Map();
function serial(key, fn) {
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, next);
  next.finally(() => { if (locks.get(key) === next) locks.delete(key); }).catch(() => {});
  return next;
}
const readyTimers = new Map();

// ── State helpers ───────────────────────────────────────────
const ih = (gid) => store.guild(gid).inhouse;
const gameCfg = (gid, game) => (ih(gid).games[game] ??= { open: true, maps: null, recentMaps: [] });
const queueOf = (gid, game) => (ih(gid).queues[game] ??= []);
const statsOf = (gid, game) => (ih(gid).stats[game] ??= {});
const profileOf = (gid, userId, game) => ih(gid).players[userId]?.[game] ?? null;
const mapsOf = (gid, game) => gameCfg(gid, game).maps ?? GAMES[game].defaultMaps ?? [];

function isStaff(member, gid) {
  if (!member) return false;
  if (member.permissions?.has?.(P.ManageGuild)) return true;
  const role = ih(gid).staffRoleId;
  const roles = member.roles?.cache ?? member.roles; // full member, or the raw role list Discord sometimes sends
  return Boolean(role && (roles?.has?.(role) || (Array.isArray(roles) && roles.includes(role))));
}

function liveMatchOf(gid, userId) {
  return Object.values(ih(gid).matches).find((m) => m.status === 'live' && m.teams.flat().some((p) => p.userId === userId));
}

function queuedGameOf(gid, userId) {
  return Object.keys(GAMES).find((g) => queueOf(gid, g).some((e) => e.userId === userId));
}

// Lobbies that are in their ready check (several can run at once)
const pendingOf = (gid, userId) => Object.entries(ih(gid).ready).find(([, rc]) => rc.entries?.some((e) => e.userId === userId));
const pendingFor = (gid, game) => Object.values(ih(gid).ready).filter((rc) => rc.game === game);
const liveFor = (gid, game) => Object.values(ih(gid).matches).filter((m) => m.status === 'live' && m.game === game);

// 📚 Finished matches: recent ones live in data.matches (with channels, votes, …); after 30 days a compact
// copy moves to data.matchArchive so profiles, Wrapped and season recaps keep the whole history.
function archiveRecord(m) {
  return {
    id: m.id, game: m.game, status: m.status, winner: m.winner ?? null, map: m.map ?? null, createdAt: m.createdAt, endedAt: m.endedAt ?? null,
    teams: (m.teams ?? []).map((t) => t.map((p) => ({ userId: p.userId, role: p.role ?? null, rating: p.rating ?? null, ...(p.filled ? { filled: true } : {}) }))),
    captains: m.captains ?? null,
    mvp: m.mvp?.winners?.length ? { winners: m.mvp.winners, decided: true } : null,
    bountyClaims: (m.bountyClaims ?? []).map((b) => ({ userId: b.userId, streak: b.streak, worth: b.worth, share: b.share, by: b.by })),
    predictions: m.predictions ?? undefined, betResult: m.betResult ?? undefined, learnDelta: m.learnDelta ?? undefined, runbackOf: m.runbackOf ?? undefined,
    ...(m.casual ? { casual: true } : {}), ...(m.voided ? { voided: { at: m.voided.at, by: m.voided.by } } : {}),
    archived: true,
  };
}
/** Every match the bot has, newest data first: live/recent ones plus the archive (no test matches in the archive). */
const allMatches = (gid) => { const d = ih(gid); return [...Object.values(d.matches), ...Object.values(d.matchArchive ?? {}).filter((a) => !d.matches[a.id])]; };
const roleDef = (game, roleId) => GAMES[game].roles.find((r) => r.id === roleId);
const roleLabel = (game, roleId) => {
  if (roleId === 'fill') return `${GAMES[game].fill.emoji} ${GAMES[game].fill.label}`;
  const r = roleDef(game, roleId);
  return r ? `${r.emoji} ${r.label}` : '';
};

// ── Admin log (staff-only channel: registrations, queue activity, matches, staff actions) ──
// Staff log lines are small embeds; the colour on the left shows what kind of event it is
const LOG_COLORS = [
  [/^(➕|🙋|✅|📈|👯)/u, 0x22c55e], // joins, subs in, rank ups, duos → green
  [/^(➖|👋|⏳|💤)/u, 0x6b7280], // leaves, timeouts → grey
  [/^(🏆|🏅|🏁|💰)/u, 0xf5b301], // results, MVPs → gold
  [/^(🔔|🎮|⚔️|🔁|🗺️)/u, 0x8b5cf6], // queue pops, matches, runbacks → purple
  [/^(🗳️|🔮)/u, 0x3b82f6], // votes, predictions → blue
  [/^(🆘|⚠️|⏰|🛠️)/u, 0xf97316], // sub requests, warnings, staff changes → orange
  [/^(❌|🚫|🚩)/u, 0xef4444], // cancels, bans, reports → red
];
const logColor = (text) => LOG_COLORS.find(([re]) => re.test(text.replace(/^<a?:\w+:\d+>\s*/, '')))?.[1] ?? colors.primary;

async function adminLog(client, gid, what) {
  const id = ih(gid).logChannelId;
  if (!id) return;
  const ch = await client.channels.fetch(id).catch(() => null);
  if (!ch) return;
  const payload = typeof what === 'string'
    ? { embeds: [new EmbedBuilder().setColor(logColor(what)).setDescription(`${what} · <t:${Math.floor(Date.now() / 1000)}:t>`.slice(0, 4000))], allowedMentions: { parse: [] }, keepEmbeds: true }
    : { embeds: [what.setTimestamp()], allowedMentions: { parse: [] }, keepEmbeds: true };
  await ch.send(payload).catch(() => {});
}
// 📜 Staff audit history: who did what, when, why, and the value before/after. Shown in the Staff Control Centre.
// Kept in the data file (newest 1000), so it survives restarts and is in every backup.
const AUDIT_MAX = 1000;
function audit(gid, by, action, details = {}) {
  const A = (ih(gid).audit ??= []);
  A.push({ t: Date.now(), by: by ?? null, action, ...details });
  if (A.length > AUDIT_MAX) A.splice(0, A.length - AUDIT_MAX);
}
const log = (client, gid, what) => { adminLog(client, gid, what).catch(() => {}); };
const gTag = (game) => `${GAMES[game].logo} ${GAMES[game].short}`;
const roleTxt = (game, role) => (!role ? '' : role === 'fill' ? ` as ${GAMES[game].fill?.label ?? 'Fill'}` : ` as ${roleLabel(game, role)}`);

// ── Backups ─────────────────────────────────────────────────
async function postBackup(client, gid, reason = 'Nightly backup') {
  const data = ih(gid);
  const id = data.backupChannelId ?? data.logChannelId;
  if (!id) return false;
  const ch = await client.channels.fetch(id).catch(() => null);
  if (!ch) return false;
  const path = require('path');
  const fs = require('fs');
  store.flush(); // the backup must include the latest changes
  const file = store.FILE;
  if (!fs.existsSync(file)) return false;
  const stamp = DateTime.now().setZone(TZ).toFormat('yyyy-LL-dd_HHmm');
  // Discord takes files up to 10 MB: a big database is sent compressed (.json.gz — the bot can restore both)
  // The backup channel is seen by inhouse staff: recruitment applications and check-in notes are left out of this copy
  // (they are board/manager-only). The local backups on the server keep everything. See docs/PRIVACY.md.
  let attachment = Buffer.from(JSON.stringify(require('../tryouts/privacy').redactForSharing(JSON.parse(fs.readFileSync(file, 'utf8')))));
  let name = `ntnui-bot-backup_${stamp}.json`;
  if (attachment.length > 8 * 1024 * 1024) { attachment = require('zlib').gzipSync(attachment); name += '.gz'; }
  const sent = await ch.send({
    content: `💾 **${reason}** · <t:${Math.floor(Date.now() / 1000)}:f>\n-# To restore: see docs/BACKUPS.md, or Backups & Restore in the board panel (the server keeps its own copies too).`,
    files: [{ attachment, name }],
    allowedMentions: { parse: [] },
  }).catch((err) => { console.error('[inhouse] backup failed:', err.message); return null; });
  return !!sent;
}

// ════════════════════════════════════════════════════════════
// Extras: DM settings · confirmations · almost-full ping · auto-close & recap ·
// bounties · predictions · runback · duo queue · Wrapped
// ════════════════════════════════════════════════════════════

// ── 🔔 DM settings ──────────────────────────────────────────
const wantsDm = (gid, uid) => !isDummy(uid) && !ih(gid).players[uid]?.dmOff;

// ── 🔐 Two-step confirmations ───────────────────────────────
const confirmations = new Map();
async function askConfirm(i, title, text, run) {
  const token = Math.random().toString(36).slice(2, 10);
  confirmations.set(token, { userId: i.user.id, run });
  setTimeout(() => confirmations.delete(token), 65_000);
  const payload = {
    embeds: [new EmbedBuilder().setColor(colors.danger).setTitle(`⚠️ ${title}`).setDescription(`${text}\n\n-# Press **Confirm** within 60 seconds. This can't be undone.`)],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ih:confirm:${token}`).setLabel('Confirm').setEmoji('✅').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ih:confirmno:${token}`).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )],
    flags: MessageFlags.Ephemeral,
  };
  return i.deferred || i.replied ? i.editReply(payload) : i.reply(payload);
}

Object.assign(module.exports, {
  QUEUE_SIZE, CLIENT, setClient, deleteLater, runCleanup, DUMMY_PREFIX, dummyId, isDummy, locks, serial, readyTimers, ih, gameCfg, queueOf, statsOf, profileOf, mapsOf, isStaff, liveMatchOf, queuedGameOf, pendingOf, pendingFor, liveFor, archiveRecord, allMatches, roleDef, roleLabel, LOG_COLORS, logColor, adminLog, log, AUDIT_MAX, audit, gTag, roleTxt, postBackup, wantsDm, confirmations, askConfirm,
});
