// Team Recruitment: what an APPLICANT can do, written once and used by both Discord (apply.js, sessions.js) and the
// website API (web/api.js). The two front ends only turn their input into plain values and show the result; every
// check (lifecycle.js), every validation (games.js), every change to the data and every notification happens here,
// so an application behaves the same whichever platform it came from, and managers can't tell the difference.
//
//   applyStep(c, draft, n, input)   validate one step of the form into the draft (pure: no saving)
//   startDraft / saveStep           start or continue an application (also "edit": a draft copy of the application)
//   submitApplication(ctx)          checked, saved to disk BEFORE success is reported, then managers are told
//   updateAvailability / withdraw / answerInvite / contactManagers
//
// ctx = { client, gid, c, user: { id, username, globalName }, displayName, source: 'discord' | 'web' }
// Results: { ok: true, … } or { error: 'plain sentence', code: 'invalid' | 'closed' | 'stale' | 'not_found' | 'busy' | 'persist' }

const store = require('../../store');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const L = require('./lifecycle');

const Apply = () => require('./apply');
const Sessions = () => require('./sessions');
const Manage = () => require('./manage');
const IHCore = () => require('../inhouse/core');

const fail = (x) => ({ error: x.reason ?? x.error ?? String(x), code: x.code ?? 'invalid' });
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x));

// One change at a time per person and round, whichever platform it comes from (a double click, or Discord and the
// website at the same moment). Everything below is synchronous between the check and the save, so this only has to
// cover the awaits around it.
const busy = new Set();
async function exclusive(key, fn) {
  if (busy.has(key)) return { error: 'Already working on it: wait a moment and try again.', code: 'busy' };
  busy.add(key);
  try { return await fn(); } finally { busy.delete(key); }
}

/** The tryout sessions an applicant can still say they could attend (planned, in the future). */
const openSessions = (c) => S.sessionsSorted(c).filter((s) => s.status === 'planned' && s.start > Date.now()).slice(0, 25);

// ── The form ─────────────────────────────────────────────────
/**
 * Read one step into the draft. input:
 *   1 → { account: { <field id>: text }, current, peak }
 *   2 → { track, primary, secondary, experience }
 *   3 → { days: [], commitment, sessionAvail: [], extra }
 * Returns an error sentence, or null when the step is complete. The draft keeps what was typed either way.
 */
function applyStep(c, dr, n, input = {}) {
  const g = GAMES[c.game];
  if (n === 1) {
    const acc = {};
    const given = input.account && typeof input.account === 'object' ? input.account : {};
    for (const f of g.account) if (f.id !== 'current' && f.id !== 'peak') acc[f.id] = str(given[f.id], f.max ?? 100);
    dr.account = acc;
    dr.current = str(input.current, 40);
    dr.peak = str(input.peak, 40);
    const missing = g.account.find((f) => f.id !== 'current' && f.id !== 'peak' && f.required !== false && !acc[f.id]);
    if (missing) return `Please fill in **${missing.label}**.`;
    const err = g.validate(acc);
    if (err) return err;
    if (!dr.current) return 'Please add your current rank.';
    if (!g.rank(dr.current)) return `I couldn't read your current rank "${str(dr.current, 40)}". Write it like ${g.rankHelp}.`;
    if (dr.peak && !g.rank(dr.peak)) return `I couldn't read your season peak "${str(dr.peak, 40)}". Write it like ${g.rankHelp}.`;
    if (!dr.peak && g.account.find((f) => f.id === 'peak')?.required !== false) return 'Please add your peak rank **this season**.';
    return null;
  }
  if (n === 2) {
    const allowed = c.tracks.length > 1 ? [...c.tracks, 'both'] : [c.tracks[0]];
    const track = c.tracks.length > 1 ? str(input.track, 20) || dr.track : c.tracks[0];
    dr.track = allowed.includes(track) ? track : null;
    const roles = g.roles.map((r) => r.id);
    const primary = str(input.primary, 20) || dr.primary;
    dr.primary = roles.includes(primary) ? primary : null;
    const sec = str(input.secondary, 20);
    dr.secondary = sec && sec !== 'none' && roles.includes(sec) ? sec : null;
    dr.experience = str(input.experience, 300);
    if (!dr.track) return 'Please pick which teams you are applying for.';
    if (!dr.primary) return 'Please pick your primary role.';
    if (dr.secondary === dr.primary) dr.secondary = null;
    return null;
  }
  if (n === 3) {
    const days = S.DAYS.map(([v]) => v);
    dr.days = [...new Set(list(input.days).filter((x) => days.includes(x)))];
    const com = str(input.commitment, 10);
    dr.commitment = S.COMMITMENT.some((x) => x.id === com) ? com : (input.commitment === undefined ? dr.commitment : null);
    const valid = new Set(openSessions(c).map((s) => s.id));
    dr.sessionAvail = [...new Set(list(input.sessionAvail).filter((x) => valid.has(x)))];
    dr.extra = str(input.extra, 300);
    if (!dr.days.length) return 'Please pick at least one day you can usually practise.';
    if (!dr.commitment) return 'Please pick how much practice you can commit to.';
    return null;
  }
  return 'Unknown step.';
}

/** Start (or continue) an application: the draft remembers everything typed so far, on both platforms. */
function startDraft(gid, c, user) {
  c.drafts ??= {};
  if (c.drafts[user.id]) return c.drafts[user.id];
  const app = c.apps[user.id];
  if (app && app.status !== 'withdrawn') {
    c.drafts[user.id] = { editing: true, account: { ...app.account }, current: app.current?.text ?? '', peak: app.peak?.text ?? '', track: app.track, primary: app.primary, secondary: app.secondary, experience: app.experience ?? '', days: [...(app.days ?? [])], commitment: app.commitment, sessionAvail: [...(app.sessionAvail ?? [])], extra: app.extra ?? '', done: [1, 2, 3], startedAt: Date.now() };
  } else {
    const dr = { account: {}, done: [], startedAt: Date.now() };
    // Already registered for inhouses? Fill in what we know (the applicant checks it; ranks may be out of date)
    const g = GAMES[c.game];
    let prof = null;
    try { prof = g.fromInhouse ? g.fromInhouse(IHCore().profileOf(gid, user.id, c.game)) : null; } catch { prof = null; }
    if (prof) {
      for (const f of g.account) if (prof[f.id] && f.id !== 'peak' && f.id !== 'current') dr.account[f.id] = prof[f.id];
      if (prof.peak) { dr.peak = prof.peak; dr.inhousePeak = prof.peak; }
      if (prof.roles?.[0] && g.roles.some((r) => r.id === prof.roles[0])) dr.primary = prof.roles[0];
      if (prof.roles?.[1] && g.roles.some((r) => r.id === prof.roles[1])) dr.secondary = prof.roles[1];
      dr.prefilled = true;
    }
    c.drafts[user.id] = dr;
  }
  store.save();
  return c.drafts[user.id];
}

/** Save one step (from a Discord form or the website). → { ok, draft, error? } (error = the step needs fixing) */
function saveStep(gid, c, user, n, input) {
  const app = c?.apps?.[user.id];
  const blocked = L.canApply(c, { editing: Boolean(app && app.status !== 'withdrawn') });
  if (blocked) return fail(blocked);
  if (![1, 2, 3].includes(n)) return { error: 'Unknown step.', code: 'invalid' };
  const dr = startDraft(gid, c, user);
  const err = applyStep(c, dr, n, input);
  dr.done = (dr.done ?? []).filter((x) => x !== n);
  if (!err) dr.done.push(n);
  dr.updatedAt = Date.now();
  store.save();
  return { ok: !err, draft: dr, stepError: err };
}

function discardDraft(c, uid) {
  if (!c?.drafts?.[uid]) return { ok: true, had: false };
  delete c.drafts[uid];
  store.save();
  return { ok: true, had: true };
}

// ── Submitting ───────────────────────────────────────────────
const IMPORTANT = [['account', 'game account / profile link'], ['current', 'current rank'], ['peak', 'season peak'], ['track', 'team type'], ['primary', 'primary role'], ['secondary', 'secondary role']];
/** What changed between two versions of an application that managers should look at again. */
function importantChanges(prev, next) {
  const same = (k) => (k === 'account' ? JSON.stringify(prev.account ?? {}) === JSON.stringify(next.account ?? {}) : k === 'current' || k === 'peak' ? (prev[k]?.text ?? null) === (next[k]?.text ?? null) : (prev[k] ?? null) === (next[k] ?? null));
  return IMPORTANT.filter(([k]) => !same(k)).map(([, label]) => label);
}
/** Did the game account itself change (then an earlier rank check no longer belongs to this application)? */
function accountChanged(game, prev, next) {
  const g = GAMES[game];
  const ids = (a) => JSON.stringify([g.ign(a ?? {}), ...g.links(a ?? {}).map((l) => l.url)]);
  return ids(prev.account) !== ids(next.account);
}

/**
 * Turn a finished draft into the application (new, or replacing the old one). Synchronous and without side effects
 * other than the data, so callers can save and roll back around it. → { app, edited, changes, accountChanged }
 */
function commitApplication(gid, c, user, displayName) {
  const g = GAMES[c.game];
  const dr = c.drafts?.[user.id];
  const prev = c.apps[user.id];
  const live = prev && prev.status !== 'withdrawn';
  const now = Date.now();
  const source = (txt) => (dr.inhousePeak && txt === dr.inhousePeak ? 'inhouse' : 'self');
  const cur = g.rank(dr.current);
  const peak = dr.peak ? g.rank(dr.peak) : null;
  const app = {
    ...(live ? prev : {}),
    uid: user.id, name: displayName ?? user.globalName ?? user.username, username: user.username, game: c.game, campaignId: c.id,
    account: { ...dr.account }, current: cur ? { ...cur, source: source(dr.current) } : null, peak: peak ? { ...peak, source: source(dr.peak) } : null,
    track: dr.track, primary: dr.primary, secondary: dr.secondary ?? null, experience: dr.experience || null,
    days: [...(dr.days ?? [])], commitment: dr.commitment, sessionAvail: [...(dr.sessionAvail ?? [])], extra: dr.extra || null,
    status: live ? prev.status : 'submitted',
    submittedAt: live ? prev.submittedAt : now, updatedAt: now,
    notes: [...(prev?.notes ?? [])], updates: [...(prev?.updates ?? [])],
  };
  if (!live) { delete app.outcome; delete app.changed; delete app.verified; delete app.decision; delete app.withdrawnAt; }
  const changes = live ? importantChanges(prev, app) : [];
  const accChanged = live && accountChanged(c.game, prev, app);
  if (accChanged) delete app.verified; // the old Riot check was for another account
  // substantial edits after a manager looked at it (reviewed, recommended, invited) are flagged for another look
  const seen = live && (prev.status === 'reviewed' || prev.rec || prev.direct || S.invitesOf(c, user.id).length);
  if (changes.length && seen) app.changed = { at: now, fields: [...new Set([...(prev.changed?.fields ?? []), ...changes])] };
  S.addUpdate(app, live ? 'You updated your application.' : 'Application received. Tryout Managers will review it.');
  c.apps[user.id] = app;
  delete c.drafts[user.id];
  S.history(c, user.id, `${live ? 'updated' : 'submitted'} an application`);
  store.save();
  return { app, edited: Boolean(live), changes, accountChanged: accChanged, flagged: Boolean(app.changed && changes.length && seen) };
}

/**
 * Submit (or save an edit) with every check, from Discord or the website. Success is only reported after the
 * application is safely on disk; a failed save puts everything back the way it was.
 */
async function submitApplication(ctx) {
  const { gid, c, user } = ctx;
  return exclusive(`${gid}:${c?.id}:${user.id}`, async () => {
    const prev = c?.apps?.[user.id];
    const blocked = L.canApply(c, { editing: Boolean(prev && prev.status !== 'withdrawn') });
    if (blocked) return fail(blocked);
    const dr = c.drafts?.[user.id];
    if (!dr) return { error: 'There is nothing to send: start the application first.', code: 'invalid' };
    const missing = [1, 2, 3].find((n) => !dr.done?.includes(n));
    if (missing) return { error: 'Please finish all three steps first.', code: 'invalid', step: missing };
    // re-check every step against the CURRENT round (sessions may have been cancelled, tracks changed…)
    for (const n of [1, 2, 3]) {
      const copy = JSON.parse(JSON.stringify(dr));
      const err = applyStep(c, copy, n, n === 1 ? { account: dr.account, current: dr.current, peak: dr.peak } : n === 2 ? dr : dr);
      if (err) { dr.done = dr.done.filter((x) => x !== n); store.save(); return { error: `${['', 'Player Information', 'Team & Role Preferences', 'Availability'][n]}: ${err}`, code: 'invalid', step: n }; }
      if (n === 3) dr.sessionAvail = copy.sessionAvail; // drop dates that are no longer available
    }
    const before = { app: prev, draft: dr, log: (c.log ?? []).length };
    const res = commitApplication(gid, c, user, ctx.displayName);
    try { store.persist('your application'); } catch (err) {
      // put it all back: the applicant is told it did NOT go through, and nothing half-saved stays behind
      if (before.app) c.apps[user.id] = before.app; else delete c.apps[user.id];
      c.drafts[user.id] = before.draft;
      if (c.log) c.log.length = before.log;
      return { error: 'Your application couldn\'t be saved right now (a problem on our side). Nothing was lost: your answers are kept, please try again in a minute.', code: 'persist' };
    }
    afterSubmit(ctx, res);
    return { ok: true, ...res };
  });
}
/** Side effects after a successful submit: the same for both platforms. Never block or fail the submit itself. */
function afterSubmit(ctx, res) {
  const { client, gid, c } = ctx;
  const { app } = res;
  if (!res.edited || res.accountChanged) Apply().verifyRank(gid, c, app).catch(() => {});
  const g = GAMES[c.game];
  if (!c.test && client) {
    if (!res.edited) {
      Apply().logToManagers(client, gid, c, require('./ui').card({ title: `📝 New Application · ${g.name}`, lines: [`<@${app.uid}> · ${S.TRACKS[app.track].label} · ${roleLabel(c.game, app.primary)} / ${roleLabel(c.game, app.secondary)}`, `Current ${S.shortRank(app.current)} · season peak ${S.shortRank(app.peak)}`], note: 'Review it in the Tryouts Panel → Applications' }), [], { uid: app.uid }).catch(() => {});
    } else if (res.flagged) {
      Apply().logToManagers(client, gid, c, require('./ui').card({ title: `✏️ Application Updated · ${g.name}`, kind: 'warn', lines: [`<@${app.uid}> changed: **${res.changes.join(', ')}**.`, res.accountChanged ? 'The game account changed, so an earlier rank check was removed.' : null].filter(Boolean), note: 'Flagged for another look: Tryouts Panel → Applications → "Updated since review"' }), [], { uid: app.uid }).catch(() => {});
    }
  }
  if (client) { Apply().refreshPanel(client, gid); Manage().refreshStaffPanel(client, gid); }
}

// ── After submitting ─────────────────────────────────────────
async function updateAvailability(ctx, input) {
  const { gid, c, user } = ctx;
  return exclusive(`${gid}:${c?.id}:${user.id}`, async () => {
    const a = c?.apps?.[user.id];
    const blocked = L.canUpdateAvailability(c, a);
    if (blocked) return fail(blocked);
    const tmp = {};
    const err = applyStep(c, tmp, 3, input);
    if (err) return { error: err, code: 'invalid' };
    const before = { days: a.days, commitment: a.commitment, sessionAvail: a.sessionAvail, extra: a.extra, updatedAt: a.updatedAt, updates: [...(a.updates ?? [])] };
    Object.assign(a, { days: tmp.days, commitment: tmp.commitment, sessionAvail: tmp.sessionAvail, extra: tmp.extra || null, updatedAt: Date.now() });
    S.addUpdate(a, 'You updated your availability.');
    try { store.persist('your availability'); } catch { Object.assign(a, before); return { error: 'Couldn\'t save that right now. Please try again in a minute.', code: 'persist' }; }
    if (ctx.client) Manage().refreshStaffPanel(ctx.client, gid);
    return { ok: true, app: a };
  });
}

/** Withdraw (applicant) or mark as withdrawn. Ends their invitations and session channel access. */
async function withdraw(ctx, why = 'You withdrew your application.') {
  const { gid, c, user, client } = ctx;
  return exclusive(`${gid}:${c?.id}:${user.id}`, async () => {
    const a = c?.apps?.[user.id];
    const blocked = L.canWithdraw(c, a);
    if (blocked) return fail(blocked);
    const touched = markWithdrawn(c, a, user.id, why);
    try { store.persist('the withdrawal'); } catch {
      a.status = touched.status; delete a.withdrawnAt;
      for (const [sid, st] of touched.invites) c.sessions[sid].invites[a.uid].status = st;
      return { error: 'Couldn\'t save that right now. Please try again in a minute.', code: 'persist' };
    }
    if (client) {
      for (const [sid] of touched.invites) {
        const s = c.sessions[sid];
        if (s?.status === 'live') await Sessions().revokeSessionAccess(client, gid, c, s, [a.uid]).catch(() => {});
      }
      Apply().refreshPanel(client, gid);
      Manage().refreshStaffPanel(client, gid);
      if (!c.test) Apply().logToManagers(client, gid, c, require('./ui').card({ title: '↩️ Application Withdrawn', kind: 'quiet', lines: [`<@${a.uid}> withdrew from **${c.name}**.${S.teamOf(c, a.uid) ? ` ⚠️ They are on the draft team **${S.teamOf(c, a.uid).name}**.` : ''}`] }), [], { uid: a.uid }).catch(() => {});
    }
    return { ok: true, app: a };
  });
}
/** The data part of a withdrawal (also used by tests). Returns what it changed, for rolling back. */
function markWithdrawn(c, a, by, why) {
  const touched = { status: a.status, invites: [] };
  a.status = 'withdrawn';
  a.withdrawnAt = Date.now();
  S.addUpdate(a, why);
  for (const s of Object.values(c.sessions ?? {})) {
    const v = s.invites?.[a.uid];
    if (v && L.OPEN_INVITE.includes(v.status)) { touched.invites.push([s.id, v.status]); v.status = 'withdrawn'; }
  }
  if (c.drafts?.[a.uid]) delete c.drafts[a.uid];
  S.history(c, by, `withdrew ${a.name}`);
  return touched;
}

/** Confirm or ask for another time. action: 'confirm' | 'reschedule'. */
async function answerInvite(ctx, sid, action, { note = null, canAttend = [], ver } = {}) {
  const { gid, c, user, client } = ctx;
  return exclusive(`${gid}:${c?.id}:${user.id}`, async () => {
    const s = c?.sessions?.[sid];
    const blocked = L.canAnswerInvite(c, s, user.id, action, { ver });
    if (blocked) return fail(blocked);
    const v = s.invites[user.id];
    const a = c.apps[user.id];
    const before = JSON.stringify({ v, sessionAvail: a.sessionAvail, updates: a.updates });
    if (action === 'confirm') {
      v.status = 'confirmed';
      v.respondedAt = Date.now();
      v.ver = s.ver ?? 0;
      delete v.reconfirm;
      S.addUpdate(a, `You confirmed tryout Session #${s.no} (${Sessions().fmtDate(s.start)}).`);
    } else {
      const valid = new Set(S.sessionsSorted(c).filter((x) => x.status === 'planned' && x.id !== sid && x.start > Date.now()).map((x) => x.id));
      v.status = 'reschedule';
      v.respondedAt = Date.now();
      v.note = str(note, 300) || null;
      v.canAttend = [...new Set(list(canAttend).filter((x) => valid.has(x)))];
      delete v.reconfirm;
      if (v.canAttend.length) a.sessionAvail = [...new Set([...(a.sessionAvail ?? []), ...v.canAttend])];
      S.addUpdate(a, `You asked for another time instead of Session #${s.no}. The Tryout Managers will send you a new invitation.`);
    }
    try { store.persist('your answer'); } catch {
      const b = JSON.parse(before);
      s.invites[user.id] = b.v; a.sessionAvail = b.sessionAvail; a.updates = b.updates;
      return { error: 'Couldn\'t save your answer right now. Please try again in a minute.', code: 'persist' };
    }
    if (client) {
      if (action === 'confirm' && s.status === 'live') await Sessions().grantSessionAccess(client, gid, c, s, [user.id]).catch(() => {});
      if (action === 'reschedule' && s.status === 'live') await Sessions().revokeSessionAccess(client, gid, c, s, [user.id]).catch(() => {});
      Manage().refreshStaffPanel(client, gid);
    }
    return { ok: true, session: s, invite: v };
  });
}

/** A message to the round's managers (their channel, with a Reply button). */
async function contactManagers(ctx, message) {
  const { gid, c, user, client } = ctx;
  const blocked = L.canContact(c);
  if (blocked) return fail(blocked);
  const msg = str(message, 1000);
  if (!msg) return { error: 'Write a message first.', code: 'invalid' };
  if (!S.managersChannel(gid, c)) return { error: 'The Tryout Managers can\'t be reached here yet. Please open a ticket on Discord.', code: 'closed' };
  const U = require('./ui');
  const sent = await Apply().logToManagers(client, gid, c, U.card({ title: `✉️ Message From an Applicant${c.test ? ' (TEST)' : ''}${ctx.source === 'web' ? ' · via the website' : ''}`, lines: [`From <@${user.id}> about **${c.name}**:`, '', U.fit(msg, 1500)] }),
    [U.buttons([[`to:reply:${c.id}:${user.id}`, 'Reply', '↩️', U.ButtonStyle.Primary]])], { uid: user.id }).catch(() => null);
  if (!sent) return { error: 'I couldn\'t deliver it. Please open a ticket on Discord instead.', code: 'closed' };
  const a = c.apps[user.id];
  if (a) { S.addUpdate(a, 'You sent a message to the Tryout Managers.'); store.save(); }
  return { ok: true };
}

module.exports = {
  applyStep, startDraft, saveStep, discardDraft, commitApplication, submitApplication, updateAvailability, withdraw, markWithdrawn,
  answerInvite, contactManagers, importantChanges, openSessions, exclusive, _busy: busy,
};
