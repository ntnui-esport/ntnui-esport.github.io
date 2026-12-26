// Team Recruitment: the data, who may do what, and the small calculations every screen shares.
// Depends on nothing else in tryouts/ except games.js, so every other file can use it.
//
// Data (store.guild(gid).recruitment):
//   settings   { adminRoleId, managerRoleId, gameRoles: { lol: roleId, … }, staffChannelId, announceChannelId,
//                categoryId (tryout session channels), reminders (each permanent team gets its own category: see publish.js): [ms…], teamNaming }
//   panel      { channelId, messageId }   the public Team Recruitment panel (one per server)
//   staffPanel { channelId, messageId }   the posted 🏆 Tryouts Panel
//   counter    campaign number
//   campaigns  { c1: Campaign, … }        one recruitment round for one game
//
// Campaign: { id, name, game, status (draft · open · closed · completed · archived), test, opensAt, deadline, announceAt,
//   tryoutAt (the game's fixed tryout day + planned start time, set on the round; sessions can refine it), tracks, requirements, contact, faq, createdAt, createdBy,
//   apps { userId: Application }, drafts { userId: unfinished application }, sessions { s1: Session }, teams { t1: Team },
//   counters { session, team }, announcement { intro, outro, publishedAt, … } }
//
// Everything about trial games lives here, NEVER in the inhouse data: trial games can't touch inhouse ratings,
// stats, Studiepoeng, MVPs, bounties, predictions, streaks, Wrapped or the season (tests check this).

const { PermissionFlagsBits: PF } = require('discord.js');
const store = require('../../store');
const { GAMES } = require('./games');
const { DateTime } = require('luxon');
const { TZ } = require('../../util/time');

const TRACKS = {
  competitive: { label: 'Competitive Teams', short: 'Competitive', emoji: '🏆', blurb: 'Organised competition and structured practice.' },
  community: { label: 'Community Teams', short: 'Community', emoji: '🤝', blurb: 'Organised team play with more flexible commitments.' },
  both: { label: 'Open to Both', short: 'Open to Both', emoji: '🔀', blurb: 'Happy to join either type of team.' },
};
const COMMITMENT = [
  { id: '1', label: 'About 1 practice a week' },
  { id: '2', label: '2 practices a week' },
  { id: '3', label: '3 or more practices a week' },
  { id: 'flex', label: 'Flexible, depends on the week' },
];
const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const REC = {
  further: { label: 'Further Review Needed', emoji: '🔍' },
  competitive: { label: 'Consider for Competitive', emoji: '🏆' },
  community: { label: 'Consider for Community', emoji: '🤝' },
  ready: { label: 'Ready for Team Formation', emoji: '✅' },
};
const CAMPAIGN_STATUS = {
  draft: { label: 'Not open yet', dot: '⚪' },
  open: { label: 'Applications open', dot: '🟢' },
  closed: { label: 'Applications closed', dot: '🟡' },
  completed: { label: 'Teams announced', dot: '🏁' },
  archived: { label: 'Archived', dot: '🗄️' },
};
const SOURCE = { verified: '✅ verified', inhouse: '🗂️ from inhouse profile', self: '✍️ self-reported' };

/** The standard recruitment FAQ: shown in Discord (FAQ button) and on the website's Tryouts page (one source). */
const FAQ = [
  { q: 'Who are the teams for?', a: 'Mainly NTNU students. Not at NTNU, not a student, or an alumnus? Contact us (open a ticket on Discord) before you apply and we\'ll see what we can do.' },
  { q: 'Do I need to be good to apply?', a: 'No. We have Competitive and Community Teams, so we\'ll try to find a place for every rank, from beginners to top players.' },
  { q: 'What is the difference?', a: 'Competitive Teams train in a structured way and play organised competitions. Community Teams play organised team games with more flexible commitments. Both are real teams.' },
  { q: 'Can I apply for both?', a: 'Yes, pick Open to Both. If you aren\'t placed on a Competitive Team, we\'ll try to find you a place on a Community Team.' },
  { q: 'Do I have to attend a tryout?', a: 'Competitive applicants are invited to a tryout session. Community applicants may be placed without one.' },
  { q: 'When are tryouts?', a: 'Each game has a fixed tryout date and start time, shown on the Tryouts page and in the Team Recruitment panel on Discord. After you apply you get an invitation to your game\'s tryout: confirm it in My Application, on Discord or on the website (also if you missed the DM).' },
  { q: 'Can\'t make it?', a: 'Tell us when you apply (Anything else), or press Can\'t Make It in My Application. The Tryout Managers will try to get back to you.' },
  { q: 'When do I find out?', a: 'All teams are announced together. You also get a private message, and the result shows in My Application.' },
  { q: 'Do I need a membership?', a: 'To play on a team you need NTNUI membership (50 kr for NTNU students), the NTNUI E-Sport kontingent (100 kr) and a SiT training membership. You can apply first and sort these out before the season starts.' },
];

// ── Data ─────────────────────────────────────────────────────
function rec(gid) {
  const g = store.guild(gid);
  const r = (g.recruitment ??= {});
  r.settings ??= {};
  r.settings.gameRoles ??= {};
  r.campaigns ??= {};
  r.counter ??= 0;
  return r;
}
const settings = (gid) => rec(gid).settings;
/** Where managers of this round's game get applications and messages: that game's own channel, or the shared one. */
const managersChannel = (gid, c) => settings(gid).gameStaffChannels?.[c?.game] || settings(gid).staffChannelId || null;
const campaign = (gid, cid) => rec(gid).campaigns[cid] ?? null;
function newCampaign(gid, fields) {
  const r = rec(gid);
  const id = `c${++r.counter}`;
  const c = {
    id, name: fields.name, game: fields.game, status: 'draft', test: !!fields.test,
    opensAt: fields.opensAt ?? null, deadline: fields.deadline ?? null, announceAt: fields.announceAt ?? null, tryoutAt: fields.tryoutAt ?? null,
    tracks: fields.tracks ?? ['competitive', 'community'], requirements: fields.requirements ?? '', contact: fields.contact ?? '', faq: fields.faq ?? '',
    createdAt: Date.now(), createdBy: fields.by ?? null,
    apps: {}, drafts: {}, sessions: {}, teams: {}, counters: { session: 0, team: 0 }, announcement: {},
  };
  r.campaigns[id] = c;
  store.save();
  return c;
}
/** Campaigns, newest first. live = not archived. */
function campaigns(gid, { live = false, test = null } = {}) {
  return Object.values(rec(gid).campaigns)
    .filter((c) => (!live || c.status !== 'archived') && (test === null || !!c.test === test))
    .sort((a, b) => b.createdAt - a.createdAt);
}
/** What members see on the public panel: real campaigns that are not drafts or archived. */
const publicCampaigns = (gid) => campaigns(gid, { live: true, test: false }).filter((c) => c.status !== 'draft');
const acceptsApplications = (c) => c?.status === 'open' && (!c.deadline || Date.now() < c.deadline) && (!c.opensAt || Date.now() >= c.opensAt);

// ── Test applicants (IDs 91000000000000xx, never real Discord accounts) ──
const FAKE_PREFIX = '91000000000000';
const fakeId = (n) => `${FAKE_PREFIX}${String(n).padStart(4, '0')}`;
const isFake = (id) => typeof id === 'string' && id.length === 18 && id.startsWith(FAKE_PREFIX);
/**
 * May the bot reach this person for real (DM, ping, role, voice move)? Never for fake applicants. In a TEST round,
 * real people (managers trying it out) are only reached after someone explicitly turned on "Real Discord
 * interactions" in Test Tools: a test round is otherwise completely silent, whatever IDs it holds.
 */
const reachable = (c, uid) => !isFake(uid) && (!c?.test || Boolean(c.testReal));

// ── Who may do what ──────────────────────────────────────────
const hasPerm = (member, bit) => { try { return Boolean(member?.permissions?.has?.(bit)); } catch { return false; } };
const hasRole = (member, id) => {
  if (!id || !member) return false;
  const roles = member.roles?.cache ?? member.roles;
  return Boolean(roles?.has?.(id) || (Array.isArray(roles) && roles.includes(id)));
};
/** Recruitment Admin: the board (Manage Server, Administrator, the board role) or the recruitment admin role. */
function isAdmin(i) {
  const m = i.member;
  if (hasPerm(m, PF.ManageGuild) || hasPerm(m, PF.Administrator)) return true;
  const g = store.guild(i.guildId);
  return hasRole(m, g.board?.roleId) || hasRole(m, settings(i.guildId).adminRoleId);
}
/** Tryout Manager for this game: admins, the all-games manager role, or that game's manager role. */
function isManager(i, game) {
  if (isAdmin(i)) return true;
  const s = settings(i.guildId);
  return hasRole(i.member, s.managerRoleId) || (game ? hasRole(i.member, s.gameRoles?.[game]) : Object.values(s.gameRoles ?? {}).some((r) => hasRole(i.member, r)));
}
/** The games this person manages (all of them for admins and the all-games role). */
function managedGames(i) {
  if (isAdmin(i) || hasRole(i.member, settings(i.guildId).managerRoleId)) return Object.keys(GAMES);
  return Object.keys(GAMES).filter((g) => hasRole(i.member, settings(i.guildId).gameRoles?.[g]));
}
const canManageCampaign = (i, c) => Boolean(c && isManager(i, c.game));

// ── Applications ─────────────────────────────────────────────
const activeApps = (c) => Object.values(c?.apps ?? {}).filter((a) => a.status !== 'withdrawn');
const wantsCompetitive = (a) => a.track === 'competitive' || a.track === 'both';
const wantsCommunity = (a) => a.track === 'community' || a.track === 'both';

/** Every invitation this applicant has (newest first), with its session. */
function invitesOf(c, uid) {
  const out = [];
  for (const s of Object.values(c.sessions ?? {})) {
    const inv = s.invites?.[uid];
    if (inv) out.push({ session: s, invite: inv });
  }
  return out.sort((a, b) => (b.invite.sentAt ?? 0) - (a.invite.sentAt ?? 0));
}
/** The invitation that still counts (pending, confirmed or asked for another time), if any. */
const currentInvite = (c, uid) => invitesOf(c, uid).find((x) => ['pending', 'confirmed', 'reschedule'].includes(x.invite.status) && !['cancelled', 'ended'].includes(x.session.status)) ?? null;
/** Trial games this applicant was put in: [{ session, game, side, slot, done }] */
function trialsOf(c, uid) {
  const out = [];
  for (const s of Object.values(c.sessions ?? {})) {
    for (const g of Object.values(s.games ?? {})) {
      if (g.status === 'cancelled') continue;
      for (const side of [0, 1]) {
        for (const [slot, who] of Object.entries(g.teams?.[side] ?? {})) {
          if (who === uid) out.push({ session: s, game: g, side, slot, done: g.status === 'done' });
        }
      }
    }
  }
  return out.sort((a, b) => (a.session.start - b.session.start) || (a.game.no - b.game.no));
}
/** The permanent (draft or published) team this applicant is on, if any. */
const teamOf = (c, uid) => Object.values(c.teams ?? {}).find((t) => t.members?.some((m) => m.uid === uid)) ?? null;

/** The final outcome once the teams are announced: placed · pending (decision still open) · notplaced. */
function outcomeOf(c, a) {
  if (!c.announcement?.publishedAt) return null;
  if (a.outcome) return a.outcome;
  return teamOf(c, a.uid) ? 'placed' : 'notplaced'; // rounds announced before 1.9.0
}
const OUTCOME = {
  placed: { id: 'placed', label: 'Placed on a team', dot: '🎉' },
  pending: { id: 'pending', label: 'Decision pending: the Tryout Managers will try to get back to you', dot: '⏳' },
  notplaced: { id: 'notplaced', label: 'Not placed this round', dot: '⚪' },
};

/** The status managers see (includes internal marks such as direct Community candidates). */
function stage(c, a) {
  if (a.status === 'withdrawn') return { id: 'withdrawn', label: 'Withdrawn', dot: '⚪' };
  const out = outcomeOf(c, a);
  if (out) return OUTCOME[out] ?? OUTCOME.notplaced;
  const inv = currentInvite(c, a.uid);
  if (inv?.invite.status === 'confirmed') return { id: 'confirmed', label: `Confirmed for Session #${inv.session.no}`, dot: '🟢' };
  if (inv?.invite.status === 'pending') return { id: 'invited', label: `Invited to Session #${inv.session.no}`, dot: '📨' };
  if (inv?.invite.status === 'reschedule') return { id: 'reschedule', label: 'Asked for another time', dot: '🔁' };
  if (a.status === 'submitted') return { id: 'review', label: 'Awaiting review', dot: '🟡' };
  if (a.direct) return { id: 'direct', label: 'Reviewed · Community placement candidate', dot: '🤝' };
  return { id: 'reviewed', label: 'Reviewed', dot: '🔵' };
}

/**
 * The status the APPLICANT sees (Discord My Application and the website). Internal manager marks (reviewed,
 * direct Community candidate, recommendations, draft teams, observations) are never part of it, and the final
 * outcome only appears once the teams are officially announced.
 */
function applicantStage(c, a) {
  if (a.status === 'withdrawn') return { id: 'withdrawn', label: 'Withdrawn', dot: '⚪' };
  const out = outcomeOf(c, a);
  if (out) return OUTCOME[out] ?? OUTCOME.notplaced;
  const inv = currentInvite(c, a.uid);
  if (inv?.invite.status === 'confirmed') return { id: 'confirmed', label: `Confirmed for Session #${inv.session.no}`, dot: '🟢' };
  if (inv?.invite.status === 'pending') return { id: 'invited', label: `Invited to Session #${inv.session.no}${inv.invite.reconfirm ? ' (new time: please confirm again)' : ''}`, dot: '📨' };
  if (inv?.invite.status === 'reschedule') return { id: 'reschedule', label: 'You told us you can\'t make it: the Tryout Managers will try to get back to you', dot: '🔁' };
  if (c.status === 'completed' || c.status === 'archived') return { id: 'closed', label: 'Recruitment finished', dot: '⚪' };
  return { id: 'review', label: 'Awaiting review', dot: '🟡' };
}

/** Published (running) trial games anywhere on the server that this player is in, except one game. */
function activeGamesOf(gid, uid, except = null) {
  const out = [];
  for (const c of Object.values(rec(gid).campaigns)) {
    for (const s of Object.values(c.sessions ?? {})) {
      if (s.status !== 'live') continue;
      for (const g of Object.values(s.games ?? {})) {
        if (g.status !== 'published') continue;
        if (except && except.cid === c.id && except.sid === s.id && except.no === g.no) continue;
        if ([0, 1].some((side) => Object.values(g.teams?.[side] ?? {}).includes(uid))) out.push({ c, s, g });
      }
    }
  }
  return out;
}

/** The numbers on the manager dashboard. */
function counts(c) {
  const apps = activeApps(c);
  const n = { total: apps.length, competitive: 0, community: 0, both: 0, review: 0, changed: 0, toInvite: 0, pending: 0, confirmed: 0, reschedule: 0, direct: 0, upcoming: 0, done: 0, awaitingPlacement: 0, withdrawn: 0, dmFailed: 0, notCheckedIn: 0, noGames: 0, fewGames: 0, decisionPending: 0 };
  n.withdrawn = Object.values(c.apps ?? {}).length - apps.length;
  for (const a of apps) {
    n[a.track] = (n[a.track] ?? 0) + 1;
    if (a.status === 'submitted') n.review++;
    if (a.direct) n.direct++;
    const inv = currentInvite(c, a.uid);
    if (inv?.invite.status === 'pending') n.pending++;
    else if (inv?.invite.status === 'confirmed') n.confirmed++;
    else if (inv?.invite.status === 'reschedule') n.reschedule++;
    else if (a.status === 'reviewed' && wantsCompetitive(a) && !a.direct && !trialsOf(c, a.uid).length) n.toInvite++;
    if (!teamOf(c, a.uid) && a.outcome !== 'placed') n.awaitingPlacement++;
    if (a.changed) n.changed++;
    if (inv && ['pending', 'confirmed'].includes(inv.invite.status) && inv.invite.dm === 'failed') n.dmFailed++;
    if (inv?.invite.status === 'confirmed' && inv.session.status === 'live' && !inv.session.checkedIn?.[a.uid]) n.notCheckedIn++;
    if (a.outcome === 'pending' || (!c.announcement?.publishedAt && (a.decision === 'pending' || a.rec === 'further'))) n.decisionPending++;
  }
  // trial games: who has had too few chances to play (only once games have been played)
  const play = {};
  let anyGames = false;
  for (const s of Object.values(c.sessions ?? {})) {
    for (const g of Object.values(s.games ?? {})) {
      if (g.status === 'cancelled') continue;
      anyGames = true;
      for (const side of [0, 1]) for (const u of Object.values(g.teams?.[side] ?? {})) if (u) play[u] = (play[u] ?? 0) + 1;
    }
  }
  if (anyGames) {
    const there = new Set();
    for (const s of Object.values(c.sessions ?? {})) if (['live', 'ended'].includes(s.status)) for (const u of Object.keys(s.checkedIn ?? {})) there.add(u);
    const counted = [...there].filter((u) => c.apps[u] && c.apps[u].status !== 'withdrawn');
    const avg = counted.length ? counted.reduce((k, u) => k + (play[u] ?? 0), 0) / counted.length : 0;
    for (const u of counted) {
      if (!play[u]) n.noGames++;
      else if (play[u] < avg - 1) n.fewGames++;
    }
  }
  for (const s of Object.values(c.sessions ?? {})) {
    if (s.status === 'ended') n.done++;
    else if (s.status !== 'cancelled') n.upcoming++;
  }
  return n;
}

/** How a rank is shown: "Diamond 2 · ✍️ self-reported" */
const rankLine = (r) => (r?.text ? `${r.text}${r.source ? ` · ${SOURCE[r.source] ?? r.source}` : ''}` : '—');
const shortRank = (r) => r?.text ?? '—';
const sessionsSorted = (c) => Object.values(c.sessions ?? {}).sort((a, b) => a.start - b.start);
/**
 * The round's upcoming tryout times: every planned or live session, plus the round's own tryout time (c.tryoutAt) when
 * no session is planned on that day yet. So a round shows its tryout day (panel, website, server event) as soon as the
 * time is set on the round, before any session exists. Each entry: { start, end (ms or null), live, fromRound, s }.
 */
function tryoutTimes(c, { now = Date.now(), openEndMs = 3 * 3_600_000 } = {}) {
  const day = (ms) => DateTime.fromMillis(ms, { zone: TZ }).toFormat('yyyy-LL-dd');
  const out = sessionsSorted(c).filter((s) => ['planned', 'live'].includes(s.status) && (s.openEnd ? s.start + openEndMs : s.end) > now)
    .map((s) => ({ start: s.start, end: s.openEnd ? null : s.end, live: s.status === 'live', fromRound: false, s }));
  if (c?.tryoutAt && c.tryoutAt + openEndMs > now && !out.some((x) => day(x.start) === day(c.tryoutAt))) out.push({ start: c.tryoutAt, end: null, live: false, fromRound: true, s: null });
  return out.sort((a, b) => a.start - b.start);
}
const displayName = (a) => a?.name ?? 'Unknown';
const userLabel = (a) => (isFake(a.uid) ? `${a.name} (test)` : `<@${a.uid}>`);

/** Short, dated note on the applicant's own My Application screen (also the fallback when a DM can't be delivered). */
function addUpdate(a, text) {
  (a.updates ??= []).push({ at: Date.now(), text: String(text).slice(0, 300) });
  if (a.updates.length > 20) a.updates.splice(0, a.updates.length - 20);
}

/** Logs a recruitment action for managers (kept per campaign, last 200). */
/** 2.3: remember who reviewed an application and when (shown as review history on the dashboard). */
function noteReview(a, by) {
  if (!a || !by) return;
  (a.reviews ??= []).push({ by, at: Date.now() });
  if (a.reviews.length > 20) a.reviews.splice(0, a.reviews.length - 20);
}
function history(c, by, text) {
  (c.log ??= []).push({ at: Date.now(), by, text: String(text).slice(0, 200) });
  if (c.log.length > 200) c.log.splice(0, c.log.length - 200);
}

module.exports = {
  TRACKS, COMMITMENT, DAYS, REC, CAMPAIGN_STATUS, SOURCE, FAQ, OUTCOME,
  rec, noteReview, settings, managersChannel, campaign, newCampaign, campaigns, publicCampaigns, acceptsApplications,
  FAKE_PREFIX, fakeId, isFake, reachable,
  hasRole, isAdmin, isManager, managedGames, canManageCampaign,
  activeApps, wantsCompetitive, wantsCommunity, invitesOf, currentInvite, trialsOf, teamOf, stage, applicantStage, outcomeOf, activeGamesOf, counts,
  rankLine, shortRank, sessionsSorted, tryoutTimes, displayName, userLabel, addUpdate, history,
};
