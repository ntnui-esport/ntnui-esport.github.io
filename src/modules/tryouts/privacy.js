// Team Recruitment: personal data. What is kept, what is deleted, and when.
//
// Where applicant data lives (and what "Delete Personal Data" does with it):
//   c.apps[uid]                 profile links, account names, ranks, availability, answers, observations, recommendation,
//                               updates → deleted. Kept: the Discord id, display name, track, status and outcome (the
//                               team history needs to know who was on which team).
//   c.drafts[uid]               unfinished applications → deleted completely.
//   c.sessions[].invites[uid]   another-time notes and dates → deleted (the invitation status stays, for the counts).
//   c.log                       manager history lines (they name applicants) → replaced by one line with the count.
//   c.staffMessages             the bot's posts in the managers' channel (new applications, applicants' messages) →
//                               deleted from Discord where possible.
//   c.stats                     anonymous numbers (how many applied, per track, placed, sessions, trial games) → kept.
// Not reachable by the bot (documented in docs/PRIVACY.md): DMs already delivered, messages people wrote themselves,
// spreadsheets already downloaded, Discord nightly backups already posted, and the local backups until they rotate out
// (hourly 2 days, daily 30 days, safety copies until 20 newer ones exist).
//
// Retention (Tryouts Setup → Data retention): both OFF until an admin sets them, so nothing is deleted on its own
// without the board deciding it.
//   draftDays   unfinished applications in rounds that no longer take applications are deleted after N days.
//   purgeDays   archived rounds get "Delete Personal Data" automatically N days after they were archived.

const store = require('../../store');
const S = require('./state');

const APP_PERSONAL = ['account', 'experience', 'extra', 'days', 'sessionAvail', 'notes', 'updates', 'verified', 'current', 'peak', 'commitment', 'username', 'rec', 'direct', 'primary', 'secondary', 'contact', 'shortlist'];

/** Anonymous numbers for a round, kept after personal data is gone. */
function aggregate(c) {
  const apps = Object.values(c.apps ?? {});
  const by = (f) => apps.filter(f).length;
  const games = Object.values(c.sessions ?? {}).reduce((n, s) => n + Object.values(s.games ?? {}).filter((g) => g.status === 'done').length, 0);
  return {
    at: Date.now(), applications: apps.length, withdrawn: by((a) => a.status === 'withdrawn'),
    competitive: by((a) => a.track === 'competitive'), community: by((a) => a.track === 'community'), both: by((a) => a.track === 'both'),
    placed: by((a) => a.outcome === 'placed'), teams: Object.keys(c.teams ?? {}).length,
    sessions: Object.values(c.sessions ?? {}).filter((s) => s.status === 'ended').length, trialGames: games,
  };
}

function scrubApp(a) {
  for (const k of APP_PERSONAL) delete a[k];
  a.account = {};
  a.purged = true;
}
function scrubInvites(c, uid = null) {
  for (const s of Object.values(c.sessions ?? {})) {
    for (const [u, v] of Object.entries(s.invites ?? {})) {
      if (uid && u !== uid) continue;
      delete v.note; delete v.canAttend;
    }
  }
}

/** Delete the bot's posts about this round in the managers' channel (best effort). Returns how many went. */
async function deleteStaffMessages(client, c, uid = null) {
  let n = 0;
  const keep = [];
  for (const m of c.staffMessages ?? []) {
    if (uid && m.uid !== uid) { keep.push(m); continue; }
    const ch = client ? await client.channels.fetch(m.channelId).catch(() => null) : null;
    const ok = ch ? await ch.messages?.delete(m.messageId).then(() => true).catch((err) => err?.code === 10008) : false; // 10008 = already gone
    if (ok) n++; else keep.push(m);
  }
  c.staffMessages = keep;
  return n;
}
/** Remember a post in the managers' channel, so it can be deleted with the personal data later. */
function trackStaffMessage(c, msg, uid) {
  if (!msg?.id || !c) return;
  (c.staffMessages ??= []).push({ channelId: msg.channelId ?? msg.channel?.id, messageId: msg.id, uid: uid ?? null, at: Date.now() });
  if (c.staffMessages.length > 3000) c.staffMessages.splice(0, c.staffMessages.length - 3000);
}

/** "Delete Personal Data" for a whole (archived) round. */
async function purgeCampaign(client, c, by) {
  c.stats = { ...(c.stats ?? {}), ...aggregate(c) };
  for (const a of Object.values(c.apps ?? {})) scrubApp(a);
  const drafts = Object.keys(c.drafts ?? {}).length;
  c.drafts = {};
  scrubInvites(c);
  delete c.handover; // free-text notes between managers can name people
  const lines = (c.log ?? []).length;
  c.log = [{ at: Date.now(), by, text: `personal data deleted (${lines} history lines removed)` }];
  const msgs = await deleteStaffMessages(client, c);
  c.purged = Date.now();
  c.purgedBy = by;
  store.flush();
  return { drafts, lines, msgs, left: (c.staffMessages ?? []).length };
}

/**
 * One person asks to be forgotten: their application, draft, notes and history lines, in every round. If they were
 * placed on a team, the roster keeps their Discord id and name (team history), nothing else.
 */
async function forgetApplicant(client, gid, uid, by) {
  const out = { rounds: 0, kept: 0, msgs: 0 };
  for (const c of S.campaigns(gid)) {
    const a = c.apps?.[uid];
    const had = Boolean(a || c.drafts?.[uid]);
    if (!had) continue;
    out.rounds++;
    delete c.drafts?.[uid];
    if (a) {
      const name = a.name;
      if (S.teamOf(c, uid)) { scrubApp(a); out.kept++; } else {
        delete c.apps[uid];
        for (const s of Object.values(c.sessions ?? {})) { delete s.invites?.[uid]; delete s.checkedIn?.[uid]; }
      }
      if (name) for (const l of c.log ?? []) if (l.text.includes(name)) l.text = l.text.split(name).join('(deleted applicant)');
    }
    for (const l of c.log ?? []) if (l.by === uid) l.by = 'deleted';
    if (!S.teamOf(c, uid)) {
      delete c.publication?.dms?.[uid];
      for (const s of Object.values(c.sessions ?? {})) for (const g of Object.values(s.games ?? {})) {
        for (const side of [0, 1]) for (const [slot, who] of Object.entries(g.teams?.[side] ?? {})) if (who === uid) g.teams[side][slot] = 'deleted';
        if (Array.isArray(g.pinged)) g.pinged = g.pinged.filter((x) => x !== uid);
      }
    }
    scrubInvites(c, uid);
    out.msgs += await deleteStaffMessages(client, c, uid);
    S.history(c, by, 'deleted one applicant\'s personal data on request');
  }
  store.flush();
  return out;
}

/** The settings, with their defaults (off). */
const retention = (gid) => ({ draftDays: null, purgeDays: null, ...(S.settings(gid).retention ?? {}) });

/** Every 30 seconds (cheap): apply the retention rules the admins turned on. Returns what it did. */
async function tick(client) {
  const DAY = 86_400_000;
  const done = [];
  for (const gid of store.guildIds()) {
    const r = store.guild(gid).recruitment;
    if (!r?.campaigns) continue;
    const ret = retention(gid);
    for (const c of Object.values(r.campaigns)) {
      if (c.test) continue;
      if (ret.draftDays && !S.acceptsApplications(c)) {
        for (const [uid, dr] of Object.entries(c.drafts ?? {})) {
          if (Date.now() - (dr.updatedAt ?? dr.startedAt ?? c.deadline ?? c.createdAt) > ret.draftDays * DAY) { delete c.drafts[uid]; done.push(`draft ${c.id}`); }
        }
      }
      if (ret.purgeDays && c.status === 'archived' && !c.purged && c.archivedAt && Date.now() - c.archivedAt > ret.purgeDays * DAY) {
        await purgeCampaign(client, c, 'retention');
        done.push(`purged ${c.id}`);
      }
    }
    if (done.length) store.save();
  }
  return done;
}

/**
 * A copy of the database that is safe to post in a Discord channel (the nightly backup): recruitment applications and
 * Team Check-In notes are reduced to what the records need, and anonymous feedback loses its senders and text. The local backups keep everything.
 */
function redactForSharing(db) {
  const copy = JSON.parse(JSON.stringify(db));
  for (const g of Object.values(copy.guilds ?? {})) {
    for (const c of Object.values(g.recruitment?.campaigns ?? {})) {
      for (const a of Object.values(c.apps ?? {})) scrubApp(a);
      c.drafts = {};
      scrubInvites(c);
      c.log = [];
      c.staffMessages = [];
    }
    for (const x of Object.values(g.checkin?.runs ?? {})) for (const t of Object.values(x.teams ?? {})) for (const p of Object.values(t.players ?? {})) delete p.note;
    // Anonymous feedback: this copy is posted in a channel, so who sent what (and the text) must never be in it
    if (g.feedback) {
      for (const item of Object.values(g.feedback.items ?? {})) { delete item.userId; delete item.text; delete item.blocked; }
      g.feedback.last = {};
      g.feedback.blocked = [];
    }
  }
  copy.meta = { ...(copy.meta ?? {}), redacted: 'recruitment personal data, check-in notes and anonymous feedback senders left out (the local backups have everything)' };
  return copy;
}

module.exports = { APP_PERSONAL, aggregate, purgeCampaign, forgetApplicant, deleteStaffMessages, trackStaffMessage, retention, tick, redactForSharing };
