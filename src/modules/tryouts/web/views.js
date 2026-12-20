// What the website is allowed to see. Every answer the recruitment API sends is built HERE, field by field, from an
// explicit allow-list: nothing is passed through as a whole object, so a new internal field can never leak by
// accident. Tests check that internal data (observations, recommendations, direct placement marks, "decision
// pending", draft teams, rank checks, manager history, other applicants) never appears.
//
//   publicRound(c)        anyone: a running, non-test round (dates, sessions, tracks, requirements, FAQ)
//   formDef(c)            anyone: the form for that round's game (from games.js: the same fields Discord asks)
//   applicantView(c, uid) only that signed-in person: their own application, draft, invitations, updates, result

const { GAMES, roleLabel } = require('../games');
const S = require('../state');
const L = require('../lifecycle');
const Svc = require('../service');

const ms = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const text = (x, max = 2000) => (x == null ? null : String(x).slice(0, max));

/** upcoming · open · closed · announced (null = not public: drafts, archived and test rounds). */
function publicStatus(c) {
  if (!c || c.test || c.status === 'draft' || c.status === 'archived') return null;
  if (c.status === 'completed' || c.announcement?.publishedAt) return 'announced';
  if (c.status === 'open' && c.opensAt && Date.now() < c.opensAt) return 'upcoming';
  if (S.acceptsApplications(c)) return 'open';
  return 'closed';
}
const trackView = (id) => ({ id, label: S.TRACKS[id].label, short: S.TRACKS[id].short, blurb: S.TRACKS[id].blurb });
const gameView = (key) => ({ key, name: GAMES[key].name, short: GAMES[key].short });

/** A round as anyone may see it. preview = a manager looking at a test round (marked as such). */
function publicRound(c, { preview = false } = {}) {
  const status = publicStatus(c) ?? (preview && c.test && !['archived'].includes(c.status) ? (S.acceptsApplications(c) ? 'open' : 'closed') : null);
  if (!status) return null;
  // tryout times: the sessions, plus the round's own tryout time while no session is planned on that day
  const sessions = status === 'announced' ? [] : S.tryoutTimes(c)
    .map((t) => ({ no: t.s ? String(t.s.no) : '', start: ms(t.start), end: ms(t.end), live: t.live }));
  return {
    id: c.id, name: text(c.name, 80), game: gameView(c.game), status, test: Boolean(c.test && preview),
    acceptsApplications: status === 'open', opensAt: ms(c.opensAt), deadline: ms(c.deadline), announceAt: ms(c.announceAt), tryoutAt: ms(c.tryoutAt),
    announcedAt: ms(c.announcement?.publishedAt), sessions, tracks: (c.tracks ?? []).filter((t) => S.TRACKS[t]).map(trackView),
    bothAllowed: (c.tracks ?? []).length > 1, requirements: text(c.requirements, 600), contact: text(c.contact, 300), faq: text(c.faq, 1500),
  };
}
/** Every public round on the server, open ones first. */
function publicRounds(gid) {
  const order = { open: 0, upcoming: 1, closed: 2, announced: 3 };
  return S.publicCampaigns(gid).map((c) => publicRound(c)).filter(Boolean)
    .sort((a, b) => order[a.status] - order[b.status] || (a.deadline ?? Infinity) - (b.deadline ?? Infinity));
}

/** The application form for a round's game: exactly the fields, roles and choices the Discord forms use. */
function formDef(c) {
  const g = GAMES[c.game];
  return {
    game: gameView(c.game),
    account: g.account.filter((f) => f.id !== 'current' && f.id !== 'peak').map((f) => ({ id: f.id, label: f.label, hint: f.hint ?? null, placeholder: f.placeholder ?? null, required: f.required !== false, max: f.max ?? 100 })),
    ranks: g.account.filter((f) => f.id === 'current' || f.id === 'peak').map((f) => ({ id: f.id, label: f.label, hint: f.hint ?? null, placeholder: f.placeholder ?? null, required: f.required !== false, max: f.max ?? 40 })),
    rankHelp: String(g.rankHelp ?? '').replace(/`/g, ''),
    roles: g.roles.map((r) => ({ id: r.id, label: r.label })),
    tracks: [...(c.tracks ?? []).filter((t) => S.TRACKS[t]).map(trackView), ...((c.tracks ?? []).length > 1 ? [trackView('both')] : [])],
    days: S.DAYS.map(([id, label]) => ({ id, label })),
    commitment: S.COMMITMENT.map((x) => ({ id: x.id, label: x.label })),
    sessions: Svc.openSessions(c).map((s) => ({ id: s.id, no: String(s.no), start: ms(s.start), end: s.openEnd ? null : ms(s.end) })),
    limits: { experience: 300, extra: 300 },
  };
}

/** The applicant's own answers (account fields only from the game's form, nothing else). */
function answers(c, src) {
  if (!src) return null;
  const g = GAMES[c.game];
  const account = {};
  for (const f of g.account) if (f.id !== 'current' && f.id !== 'peak' && src.account?.[f.id] != null) account[f.id] = text(src.account[f.id], f.max ?? 200);
  const rank = (r) => (typeof r === 'string' ? r : r?.text ?? null);
  return {
    account, current: text(rank(src.current), 40), peak: text(rank(src.peak), 40),
    track: src.track ?? null, primary: src.primary ?? null, secondary: src.secondary ?? null, experience: text(src.experience, 300),
    days: Array.isArray(src.days) ? src.days.map(String) : [], commitment: src.commitment ?? null,
    sessionAvail: Array.isArray(src.sessionAvail) ? src.sessionAvail.map(String) : [], extra: text(src.extra, 300),
  };
}
/** Readable labels for a summary. */
function labels(c, x) {
  if (!x) return null;
  const g = GAMES[c.game];
  return {
    ign: g.ign(x.account ?? {}) ?? null, links: g.links(x.account ?? {}).map((l) => ({ label: l.label, url: l.url })),
    track: S.TRACKS[x.track]?.label ?? null, primary: x.primary ? roleLabel(c.game, x.primary) : null, secondary: x.secondary ? roleLabel(c.game, x.secondary) : null,
    days: (x.days ?? []).map((d) => S.DAYS.find((y) => y[0] === d)?.[1]).filter(Boolean), commitment: S.COMMITMENT.find((y) => y.id === x.commitment)?.label ?? null,
    sessions: (x.sessionAvail ?? []).map((sid) => c.sessions?.[sid]).filter(Boolean).map((s) => ({ no: String(s.no), start: ms(s.start) })),
  };
}
const INVITE_TEXT = { pending: 'Waiting for your answer', confirmed: 'Confirmed', reschedule: 'You told us you can\'t make it', replaced: 'Moved to another session', withdrawn: 'Withdrawn', cancelled: 'Cancelled by the Tryout Managers' };

/**
 * Everything one applicant may see about themselves in one round. Never: observations, recommendations, the direct
 * Community mark, "decision pending" before the announcement, draft teams, rank checks, manager history, other people.
 */
function applicantView(gid, c, uid, { preview = false } = {}) {
  const round = publicRound(c, { preview });
  if (!round) return null;
  const a = c.apps?.[uid] ?? null;
  const dr = c.drafts?.[uid] ?? null;
  if (!a && !dr) return { round, application: null, draft: null, invites: [], updates: [], can: { apply: !L.canApply(c) } };
  const stage = a ? S.applicantStage(c, a) : null;
  const team = a && S.outcomeOf(c, a) === 'placed' ? S.teamOf(c, uid) : null;
  const invites = a ? S.invitesOf(c, uid).filter((x) => x.invite.status !== 'replaced').slice(0, 6).map(({ session: s, invite: v }) => ({
    sid: s.id, no: String(s.no), start: ms(s.start), end: s.openEnd ? null : ms(s.end), session: s.status, status: v.status, statusText: v.reconfirm && v.status === 'pending' ? 'New time: please confirm again' : (INVITE_TEXT[v.status] ?? v.status),
    reconfirm: Boolean(v.reconfirm), ver: s.ver ?? 0, notes: text(s.notes, 500),
    canConfirm: !L.canAnswerInvite(c, s, uid, 'confirm'), canReschedule: ['pending', 'confirmed'].includes(v.status) && !L.canAnswerInvite(c, s, uid, 'reschedule'),
    otherSessions: Svc.openSessions(c).filter((x) => x.id !== s.id).map((x) => ({ id: x.id, no: String(x.no), start: ms(x.start) })),
  })) : [];
  return {
    round,
    application: a ? {
      status: { id: stage.id, label: stage.label }, submittedAt: ms(a.submittedAt), updatedAt: ms(a.updatedAt), withdrawn: a.status === 'withdrawn',
      answers: answers(c, a), labels: labels(c, a),
      team: team ? { name: text(team.name, 40), type: S.TRACKS[team.track]?.short ?? null } : null,
    } : null,
    draft: dr ? { editing: Boolean(dr.editing), done: (dr.done ?? []).filter((n) => [1, 2, 3].includes(n)), prefilled: Boolean(dr.prefilled && !dr.editing), answers: answers(c, dr), updatedAt: ms(dr.updatedAt ?? dr.startedAt) } : null,
    invites,
    updates: (a?.updates ?? []).slice(-12).reverse().map((u) => ({ at: ms(u.at), text: text(u.text, 300) })),
    can: {
      apply: !L.canApply(c) && (!a || a.status === 'withdrawn'),
      edit: Boolean(a) && !L.canEditApplication(c, a),
      availability: Boolean(a) && !L.canUpdateAvailability(c, a),
      withdraw: Boolean(a) && !L.canWithdraw(c, a),
      contact: !L.canContact(c),
    },
  };
}

module.exports = { publicStatus, publicRound, publicRounds, formDef, applicantView, answers, labels };
