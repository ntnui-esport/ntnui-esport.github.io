// Team Recruitment: ONE place that decides whether an action is still allowed, for every screen, button, DM button,
// form and website request. Buttons and forms can be old (an embed from last week, a DM from before a session was
// moved, a browser tab left open), so the server checks the CURRENT state on every click; hiding or disabling a
// button is only a convenience, never the protection.
//
// Every check returns null when the action is allowed, or { code, reason } when it isn't:
//   code: 'not_found' · 'closed' (the state moved on) · 'stale' (an old button/link for something that changed) ·
//         'forbidden' · 'invalid'
// reason: a short plain sentence that can be shown to the person as it is.
//
// States:
//   round       draft → open → closed (→ open again while the deadline allows) → completed (teams announced) → archived
//               completed and archived are final: never reopened.
//   application submitted ⇄ reviewed → withdrawn; it is "finalised" once the round is completed/archived or the teams
//               are being published (rosters locked).
//   session     planned → live → ended, or planned → cancelled. Ended and cancelled are final.
//   invitation  pending → confirmed / reschedule; any of those → replaced · cancelled · withdrawn (final).
//               A moved session asks everyone to confirm again (invite.ver must match session.ver).
//   trial game  draft → published → done, or → cancelled. Done and cancelled are final.

const S = require('./state');

const no = (code, reason) => ({ code, reason });
const FINAL_ROUND = ['completed', 'archived'];
const OPEN_INVITE = ['pending', 'confirmed', 'reschedule'];

/** Rosters are locked from the moment publishing starts (publish.js decides; kept here to avoid a require loop). */
const publishing = (c) => Boolean(c?.announcement?.publishedAt || (c?.publication && ['preflight', 'preparing', 'ready', 'revealing'].includes(c.publication.status)));
/** Nothing about applications can change any more (teams published or being published, or the round is over). */
const finalised = (c) => !c || FINAL_ROUND.includes(c.status) || publishing(c);

// ── Rounds ───────────────────────────────────────────────────
function canOpenApplications(c) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (FINAL_ROUND.includes(c.status) || publishing(c)) return no('closed', `This round is ${c.status === 'archived' ? 'archived' : 'finished (teams announced)'} and can't be reopened. Use Copy as New Round instead.`);
  if (c.status === 'open') return no('closed', 'Applications are already open.');
  if (!c.deadline && !c.test) return no('invalid', 'Set an application deadline first (Round Settings → Edit Dates).');
  if (c.deadline && c.deadline < Date.now()) return no('invalid', 'The deadline has passed. Set a new one first.');
  return null;
}
function canCloseApplications(c) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (c.status !== 'open') return no('closed', 'Applications aren\'t open.');
  return null;
}
function canEditRound(c) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (FINAL_ROUND.includes(c.status)) return no('closed', 'This round is finished, so its dates and texts can\'t be changed anymore.');
  return null;
}

// ── Applications ─────────────────────────────────────────────
/** Start, continue or submit an application (new or edited). */
function canApply(c, { editing = false } = {}) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (finalised(c)) return no('closed', 'This recruitment round is finished.');
  if (!S.acceptsApplications(c)) {
    if (c.status === 'open' && c.opensAt && Date.now() < c.opensAt) return no('closed', 'Applications aren\'t open yet.');
    return no('closed', editing ? 'Applications are closed, so the application can\'t be changed anymore. You can still update your availability.' : 'Applications are closed.');
  }
  return null;
}
function canEditApplication(c, a) {
  if (!a || a.status === 'withdrawn') return no('not_found', 'I can\'t find your application.');
  return canApply(c, { editing: true });
}
function canWithdraw(c, a) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (!a) return no('not_found', 'I can\'t find your application.');
  if (a.status === 'withdrawn') return no('closed', 'Your application is already withdrawn.');
  if (finalised(c)) return no('closed', 'The teams are being announced or already announced, so the application can\'t be withdrawn here. Contact the Tryout Managers instead.');
  return null;
}
function canUpdateAvailability(c, a) {
  if (!a || a.status === 'withdrawn') return no('not_found', 'I can\'t find your application.');
  if (finalised(c)) return no('closed', 'Recruitment is finished, so availability can\'t be changed anymore.');
  return null;
}
function canContact(c) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (c.status === 'archived') return no('closed', 'This recruitment round is archived. Please open a ticket instead.');
  return null;
}

// ── Invitations (applicant answers) ─────────────────────────
/**
 * Can this applicant answer this invitation? action: 'confirm' | 'reschedule'. ver: the session version the button or
 * page was made for (undefined = don't check, e.g. My Application always shows the current one).
 */
function canAnswerInvite(c, s, uid, action, { ver } = {}) {
  if (!c || !s) return no('not_found', 'This invitation no longer exists.');
  const v = s.invites?.[uid];
  const a = c.apps?.[uid];
  if (!v || !a) return no('not_found', 'This invitation no longer exists.');
  if (a.status === 'withdrawn') return no('closed', 'Your application is withdrawn.');
  if (finalised(c)) return no('closed', 'Recruitment is finished, so invitations can\'t be answered anymore.');
  if (s.status === 'cancelled') return no('closed', `Session #${s.no} was cancelled. You'll get a new invitation.`);
  if (s.status === 'ended' || (s.end && s.end < Date.now())) return no('closed', `Session #${s.no} is over.`);
  if (!OPEN_INVITE.includes(v.status)) return no('closed', 'This invitation is no longer open.');
  if (ver !== undefined && ver !== null && String(ver) !== String(s.ver ?? 0)) return no('stale', `Session #${s.no} has a new time since this message. Check My Application for the current invitation.`);
  if (action === 'confirm' && s.status === 'planned' && s.start <= Date.now()) return no('closed', `Session #${s.no} has already started.`);
  if (action === 'reschedule' && (s.status !== 'planned' || s.start <= Date.now())) return no('closed', `Session #${s.no} has already started, so it can't be moved anymore.`);
  if (action === 'confirm' && v.status === 'confirmed' && !v.reconfirm) return no('closed', 'You already confirmed this session.');
  return null;
}

// ── Sessions (managers) ──────────────────────────────────────
const SESSION_MOVES = { planned: ['live', 'cancelled', 'planned'], live: ['live', 'ended'], ended: [], cancelled: [] };
/** to: 'live' (start, or fix channels of a live session) · 'ended' · 'cancelled' · 'planned' (edit details). */
function canMoveSession(s, to) {
  if (!s) return no('not_found', 'That session no longer exists.');
  if (!(SESSION_MOVES[s.status] ?? []).includes(to)) {
    if (s.status === 'cancelled') return no('closed', 'This session was cancelled. Create a new session instead.');
    if (s.status === 'ended') return no('closed', 'This session has ended.');
    if (to === 'cancelled') return no('closed', 'This session is live. Use End Session instead.');
    if (to === 'ended') return no('closed', 'This session hasn\'t started.');
    if (to === 'planned') return no('closed', 'A live session can\'t be edited. Change the game times on the day instead.');
    return no('closed', 'That isn\'t possible for this session anymore.');
  }
  return null;
}
function canInvite(c, s) {
  if (!s) return no('not_found', 'That session no longer exists.');
  if (finalised(c)) return no('closed', 'Recruitment is finished.');
  if (!['planned', 'live'].includes(s.status)) return no('closed', `Session #${s.no} is ${s.status}.`);
  return null;
}

// ── Trial games (managers) ──────────────────────────────────
function canEditGame(s, g) {
  if (!s || !g) return no('not_found', 'That game no longer exists.');
  if (['ended', 'cancelled'].includes(s.status)) return no('closed', 'This session is over.');
  if (!['draft', 'published'].includes(g.status)) return no('closed', 'This game is finished and can\'t be changed.');
  return null;
}

// ── Team formation (managers) ───────────────────────────────
function canChangeRosters(c) {
  if (!c) return no('not_found', 'That recruitment round no longer exists.');
  if (c.announcement?.publishedAt) return no('closed', 'The teams are announced: rosters are locked.');
  if (publishing(c)) return no('closed', 'Rosters are locked while the teams are being published.');
  if (c.status === 'archived') return no('closed', 'This round is archived.');
  return null;
}

module.exports = {
  finalised, publishing, OPEN_INVITE,
  canOpenApplications, canCloseApplications, canEditRound,
  canApply, canEditApplication, canWithdraw, canUpdateAvailability, canContact,
  canAnswerInvite, canMoveSession, canInvite, canEditGame, canChangeRosters,
};
