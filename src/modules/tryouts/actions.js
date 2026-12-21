// Team Recruitment: every MANAGER action, written once and used by the web manager dashboard (web/manage-api.js) and,
// where the two overlap, by the Discord screens. (service.js is the same idea for what applicants do.)
//
// Rules every function here follows:
//   • ctx = { client, gid, by (Discord id of the manager), admin (Recruitment Admin / board), source: 'web' | 'discord' }.
//     The CALLER has already checked that ctx.by may manage this round's game (and is an admin where noted); the
//     functions check everything else against the CURRENT data (lifecycle.js), whatever the page showed.
//   • Results: { ok: true, … } or { error: 'plain sentence', code } with code one of
//     invalid · closed · stale · busy · not_found · forbidden · persist · conflict (another manager changed it first).
//   • Desired states, not toggles ("reviewed: true", "captain: false"), so a repeated request changes nothing twice.
//   • Edits that could overwrite another manager's work carry what the manager saw (expect / base / rev): when the data
//     changed in between, nothing is saved and the answer is code 'conflict' with the current state.
//   • Anything irreversible in Discord (DMs, channels, roles, the announcement) happens only after the change is on disk
//     (store.persist), and under a lock where two managers (or the website and Discord) could start it twice.
//   • Nothing here picks, ranks or places players by itself. Managers decide every placement.

const crypto = require('crypto');
const store = require('../../store');
const { withLock } = require('../../util/lock');
const { GAMES } = require('./games');
const S = require('./state');
const L = require('./lifecycle');

const Sessions = () => require('./sessions');
const Lobby = () => require('./lobby');
const Teams = () => require('./teams');
const Pub = () => require('./publish');
const Manage = () => require('./manage');
const Apply = () => require('./apply');
const In = () => require('./insights');

const no = (code, error, extra = {}) => ({ error, code, ...extra });
const from = (b) => (b ? no(b.code, b.reason) : null);
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const pad = (n) => String(n).padStart(2, '0');
/** A short fingerprint of anything: the "revision" the dashboard sends back with an edit. */
const rev = (x) => crypto.createHash('sha1').update(JSON.stringify(x ?? null)).digest('hex').slice(0, 12);
const rosterRev = (g) => rev([g.status, Lobby().working(g)]);
const sessionRev = (s) => rev([s.status, s.start, s.end, Boolean(s.openEnd), s.plan ?? [], s.notes ?? null, s.ver ?? 0, s.managers ?? []]);
const teamRev = (t) => rev([t.name, t.track]);
const sessionKey = (gid, c, s) => `tryout-session:${gid}:${c.id}:${s.id}`;
const gameKey = (gid, c, s, g) => `${gid}:${c.id}:${s.id}:${g.no}`;
function after(ctx, { panel = false } = {}) {
  if (!ctx.client) return;
  Manage().refreshStaffPanel(ctx.client, ctx.gid);
  if (panel) Apply().refreshPanel(ctx.client, ctx.gid);
}
function persistOr(what, undo) {
  try { store.persist(what); return null; } catch (err) {
    try { undo?.(); } catch { /* best effort */ }
    store.save();
    return no('persist', `Nothing was saved: ${err.message}. Try again in a minute.`);
  }
}

// ── Applicants ───────────────────────────────────────────────
const APP_FIELDS = ['reviewed', 'rec', 'direct', 'decision', 'shortlist', 'changesChecked'];
/** What the dashboard sees (and sends back as "expect") for each field. */
function appFlags(a) {
  return { reviewed: a.status === 'reviewed', rec: a.rec ?? null, direct: Boolean(a.direct), decision: a.decision === 'pending' ? 'pending' : null, shortlist: Boolean(a.shortlist), changesChecked: !a.changed };
}
/**
 * Change an applicant's internal marks. set = { reviewed?, rec?, direct?, decision?, shortlist?, changesChecked? }.
 * expect = the same fields as the manager saw them; a field another manager changed meanwhile → conflict.
 */
function setApp(ctx, c, uid, set = {}, expect = null) {
  const a = c?.apps?.[uid];
  if (!a) return no('not_found', 'That application no longer exists.');
  const keys = Object.keys(set).filter((k) => APP_FIELDS.includes(k));
  if (!keys.length) return no('invalid', 'Nothing to change.');
  const now = appFlags(a);
  if (expect && typeof expect === 'object') {
    const moved = keys.filter((k) => k in expect && JSON.stringify(expect[k] ?? null) !== JSON.stringify(now[k] ?? null));
    if (moved.length) return no('conflict', `Another manager changed this meanwhile (${moved.join(', ')}). Here is the current state: check it and try again.`, { current: now });
  }
  const finalLock = L.finalised(c);
  const before = JSON.stringify({ status: a.status, rec: a.rec, direct: a.direct, decision: a.decision, shortlist: a.shortlist, changed: a.changed });
  const done = [];
  if ('changesChecked' in set && set.changesChecked && a.changed) {
    delete a.changed;
    if (a.status === 'submitted') a.status = 'reviewed';
    done.push(`checked the changes ${a.name} made`);
  }
  if ('reviewed' in set) {
    const want = Boolean(set.reviewed);
    if (a.status === 'withdrawn') return no('closed', `${a.name} has withdrawn.`);
    if (want !== (a.status === 'reviewed')) {
      if (finalLock) return no('closed', 'Recruitment is finished.');
      a.status = want ? 'reviewed' : 'submitted';
      if (want && a.changed) delete a.changed;
      done.push(`${want ? 'reviewed' : 'un-reviewed'} ${a.name}`);
    }
  }
  if ('rec' in set) {
    const v = set.rec && set.rec !== 'none' ? String(set.rec) : null;
    if (v && !S.REC[v]) return no('invalid', 'Unknown recommendation.');
    if ((a.rec ?? null) !== v) { a.rec = v; done.push(`set the recommendation for ${a.name}: ${v ? S.REC[v].label : 'none'}`); }
  }
  if ('direct' in set) {
    const want = Boolean(set.direct);
    if (want !== Boolean(a.direct)) {
      if (finalLock) return no('closed', 'Recruitment is finished.');
      if (want && !S.wantsCommunity(a)) return no('invalid', `${a.name} only applied for Competitive Teams. Ask them first before considering them for a Community Team.`);
      a.direct = want;
      if (want && a.status === 'submitted') a.status = 'reviewed';
      done.push(`${want ? 'marked' : 'unmarked'} ${a.name} as a direct Community candidate`);
    }
  }
  if ('decision' in set) {
    const want = set.decision === 'pending' ? 'pending' : null;
    if (want !== (a.decision === 'pending' ? 'pending' : null)) {
      if (a.status === 'withdrawn' || finalLock) return no('closed', 'That can\'t be changed anymore.');
      a.decision = want;
      done.push(`${want ? 'marked' : 'unmarked'} ${a.name} as decision pending`);
    }
  }
  if ('shortlist' in set) {
    const want = Boolean(set.shortlist);
    if (want !== Boolean(a.shortlist)) In().toggleShortlist(c, a, ctx.by);
  }
  if (JSON.stringify({ status: a.status, rec: a.rec, direct: a.direct, decision: a.decision, shortlist: a.shortlist, changed: a.changed }) === before) return { ok: true, unchanged: true, flags: appFlags(a) };
  for (const d of done) S.history(c, ctx.by, d);
  store.save();
  after(ctx);
  return { ok: true, flags: appFlags(a) };
}

/** After the announcement: close an open "decision pending" as not placed (the applicant gets a DM). */
async function closePending(ctx, c, uid) {
  const a = c?.apps?.[uid];
  if (!a || a.outcome !== 'pending' || !c.announcement?.publishedAt) return no('closed', 'This applicant has no pending decision.');
  return withLock(`tryout-final:${ctx.gid}:${c.id}:${uid}`, async () => {
    if (a.outcome !== 'pending') return no('closed', 'Already sent.');
    a.outcome = 'notplaced';
    const text = 'Thank you for your patience. We couldn\'t offer you a spot on a team this round. We\'d love to see you at our inhouses and events, and in the next recruitment round!';
    S.addUpdate(a, text);
    S.history(c, ctx.by, `sent ${a.name} their final result (not placed)`);
    const bad = persistOr('the final result', () => { a.outcome = 'pending'; a.updates?.pop(); });
    if (bad) return bad;
    const U = require('./ui');
    const dm = ctx.client ? await Apply().dmUser(ctx.client, a.uid, { embeds: [U.card({ title: `💜 ${GAMES[c.game].name} Team Recruitment`, lines: [text], note: c.name })] }, c).catch(() => 'failed') : 'test';
    return { ok: true, dm };
  });
}

/** Quick tags managers can put on an observation (only labels: nothing is counted or added up). */
const NOTE_TAGS = ['Strong game', 'Shot-calling', 'Communication', 'Mechanics', 'Game sense', 'Teamwork', 'Attitude', 'Needs another look'];
/** Save an observation. where = "Session #01 · Game 2" etc. (also from a trial game: sid + gno). */
function addNote(ctx, c, uid, { text, sid = null, gno = null, tags = [] } = {}) {
  const a = c?.apps?.[uid];
  if (!a) return no('not_found', 'That application no longer exists.');
  const t = str(text, 500);
  const tg = [...new Set((Array.isArray(tags) ? tags : []).map(String).filter((x) => NOTE_TAGS.includes(x)))];
  if (!t && !tg.length) return no('invalid', 'Write something first.');
  const where = sid ? Sessions().whereText(c, sid, gno) : null;
  const note = { id: `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`, by: ctx.by, at: Date.now(), text: t || tg.join(', '), where: where ?? null };
  if (tg.length) note.tags = tg;
  if (sid && c.sessions?.[sid]) note.ref = { sid, gno: gno ? Number(gno) : null };
  (a.notes ??= []).push(note);
  S.history(c, ctx.by, `added an observation on ${a.name}`);
  store.save();
  return { ok: true, note };
}
/** Evaluation criteria for a game: the defaults, or the ones a Recruitment Admin set (Settings). */
function criteria(gid, game) {
  const custom = S.settings(gid).evalCriteria?.[game];
  return Array.isArray(custom) && custom.length ? custom : In().CRITERIA;
}
/** A structured evaluation (every field optional, free text, never added up). */
function saveEvaluation(ctx, c, uid, values = {}, { sid = null, gno = null } = {}) {
  const a = c?.apps?.[uid];
  if (!a) return no('not_found', 'That application no longer exists.');
  const crit = criteria(ctx.gid, c.game);
  const clean = Object.fromEntries(crit.map(([id]) => [id, str(values?.[id], 300)]));
  const note = In().saveEvaluation(c, a, ctx.by, clean, crit);
  if (!note) return no('invalid', 'Nothing was filled in, so nothing was saved.');
  if (sid && c.sessions?.[sid]) { note.where = Sessions().whereText(c, sid, gno); note.ref = { sid, gno: gno ? Number(gno) : null }; }
  note.id ??= `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  store.save();
  return { ok: true, note };
}
/** Set the evaluation criteria for a game (Recruitment Admins). list = [{ id?, label }]; empty = back to the defaults. */
function setCriteria(ctx, game, list) {
  if (!ctx.admin) return no('forbidden', 'Only Recruitment Admins and the board can change the settings.');
  if (!GAMES[game]) return no('invalid', 'Unknown game.');
  const st = S.settings(ctx.gid);
  const clean = (Array.isArray(list) ? list : []).map((x) => str(typeof x === 'string' ? x : x?.label, 40)).filter(Boolean).slice(0, 8);
  st.evalCriteria ??= {};
  if (!clean.length) delete st.evalCriteria[game];
  else st.evalCriteria[game] = clean.map((label, k) => [`c${k + 1}`, label]);
  store.save();
  return { ok: true, criteria: criteria(ctx.gid, game) };
}
function addHandover(ctx, c, text) {
  const t = str(text, 600);
  if (!t) return no('invalid', 'The note was empty.');
  (c.handover ??= []).push({ at: Date.now(), by: ctx.by, text: t });
  if (c.handover.length > 100) c.handover.splice(0, c.handover.length - 100);
  store.save();
  return { ok: true };
}

// ── Bulk review / invitations (preview first, single-use confirmation, stale check) ──
/** Make a preview. kind: 'review' | 'invite' (sid). → { token, go[], skip, why, moving[] } */
function bulkPreview(ctx, c, kind, uids, sid = null) {
  if (!['review', 'invite'].includes(kind)) return no('invalid', 'Unknown bulk action.');
  if (L.finalised(c)) return no('closed', 'Recruitment is finished.');
  const list = [...new Set((uids ?? []).map(String))].map((u) => c.apps[u]).filter(Boolean);
  if (!list.length) return no('invalid', 'Pick at least one applicant.');
  if (kind === 'invite') {
    const s = c.sessions?.[sid];
    const b = L.canInvite(c, s);
    if (b) return from(b);
  }
  const plan = Manage().bulkPlan(c, kind, list, sid);
  const token = Manage().bulkCreate({ key: `web:${ctx.by}:${c.id}`, by: ctx.by, c, kind, sid, uids: list.map((a) => a.uid) });
  const In2 = In();
  const s = sid ? c.sessions[sid] : null;
  return {
    ok: true, token, kind, sid,
    go: plan.go.map((a) => a.uid), skip: plan.skip, why: plan.why, moving: (plan.moving ?? []).map((a) => a.uid),
    clashes: s ? plan.go.filter((a) => In2.conflictsOf(ctx.gid, c, a.uid, s).length).map((a) => a.uid) : [],
  };
}
/** Run a preview. The same single-use + "something changed?" protection as the Discord bulk screen. */
async function bulkRun(ctx, c, token) {
  const out = await Manage().bulkExecute({ client: ctx.client, gid: ctx.gid, by: ctx.by, c, id: String(token ?? '') });
  if (out.expired) return no('stale', 'That confirmation is no longer valid (already used, replaced or expired). Nothing was changed: make a new preview.');
  if (out.changed) return no('conflict', 'Something changed since that preview (another manager or an applicant acted). Nothing was done yet: check the updated preview.', { preview: { token: out.token, go: out.plan.go.map((a) => a.uid), skip: out.plan.skip, why: out.plan.why, moving: (out.plan.moving ?? []).map((a) => a.uid) } });
  if (out.error) return no(out.code ?? 'closed', out.error);
  return { ok: true, ...out };
}

// ── Sessions ─────────────────────────────────────────────────
/** Read the session fields from the dashboard: start/end are ms, plan = [ms…] or "19:00, 20:00". */
function readSessionFields(c, input = {}, existing = null) {
  const start = Number(input.start);
  if (!Number.isFinite(start) || start <= 0) return { error: 'Pick a date and start time.' };
  const openEnd = Boolean(input.openEnd);
  let end = Number(input.end);
  if (openEnd) end = start + Sessions().OPEN_END_MS;
  if (!Number.isFinite(end) || end <= start) return { error: 'The end time must be after the start.' };
  if (end - start > 16 * 3_600_000) return { error: 'A session can\'t be longer than 16 hours.' };
  let plan = [];
  if (Array.isArray(input.plan)) plan = input.plan.map(Number).filter((x) => Number.isFinite(x) && x >= start - 3_600_000 && x <= end + 3_600_000);
  else if (typeof input.plan === 'string' && input.plan.trim()) {
    for (const part of input.plan.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)) {
      const t = Sessions().timeOnDay(start, part);
      if (!t) return { error: `I couldn't read the game time "${str(part, 20)}". Write it like 19:30.` };
      plan.push(t);
    }
  } else if (existing?.plan && existing.start === start) plan = existing.plan;
  plan = [...new Set(plan)].sort((a, b) => a - b).slice(0, 20);
  return { start, end, openEnd, plan, notes: str(input.notes, 1000) || null };
}
function createSession(ctx, c, input) {
  if (L.finalised(c)) return no('closed', 'Recruitment is finished.');
  if (c.status === 'archived') return no('closed', 'This round is archived.');
  const v = readSessionFields(c, input);
  if (v.error) return no('invalid', v.error);
  if (v.start < Date.now() - 3_600_000 && !c.test) return no('invalid', 'That date is in the past.');
  const s = Sessions().newSession(c, { ...v, by: ctx.by });
  S.history(c, ctx.by, `created Session #${s.no}`);
  const bad = persistOr('the new session', () => { delete c.sessions[s.id]; c.counters.session--; });
  if (bad) return bad;
  if (ctx.client) { require('./events').syncCampaign(ctx.client, ctx.gid, c).catch(() => {}); after(ctx, { panel: true }); }
  return { ok: true, sid: s.id, no: s.no };
}
/**
 * Change a session's details. A new time is a new question: everyone who confirmed is asked to confirm again, old DM
 * buttons stop working (s.ver), reminders start over. Saved before the DMs; one change per session at a time.
 * rev = the session revision the manager edited (website); omitted by Discord's form (it re-reads on open).
 */
async function editSession(ctx, c, sid, input, rev0 = null) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  return withLock(sessionKey(ctx.gid, c, s), async () => {
    const blocked = L.canMoveSession(s, 'planned');
    if (blocked) return from(blocked);
    if (rev0 && rev0 !== sessionRev(s)) return no('conflict', 'Another manager changed this session meanwhile. Here are the current details.', { current: sessionRev(s) });
    const v = readSessionFields(c, input, s);
    if (v.error) return no('invalid', v.error);
    if (v.start < Date.now() && !c.test) return no('invalid', 'That time is in the past.');
    const moved = s.start !== v.start || (!v.openEnd && s.end !== v.end) || Boolean(s.openEnd) !== Boolean(v.openEnd);
    const snapshot = JSON.stringify({ start: s.start, end: s.end, openEnd: s.openEnd, plan: s.plan, notes: s.notes, ver: s.ver, invites: s.invites, updates: Object.fromEntries(Object.keys(s.invites).map((u) => [u, c.apps[u]?.updates?.length ?? 0])) });
    Object.assign(s, { start: v.start, end: v.end, openEnd: v.openEnd, plan: v.plan, notes: v.notes });
    const tell = [];
    let asked = 0;
    if (moved) {
      s.ver = (s.ver ?? 0) + 1;
      for (const [uid, inv] of Object.entries(s.invites)) {
        if (!['pending', 'confirmed'].includes(inv.status) || c.apps[uid]?.status === 'withdrawn') continue;
        inv.reminded = {};
        if (inv.status === 'confirmed') { inv.status = 'pending'; inv.reconfirm = true; asked++; }
        if (c.apps[uid]) S.addUpdate(c.apps[uid], `Session #${s.no} moved to ${Sessions().fmtDate(s.start)}. Please confirm the new time in My Application (or tell us if you can't make it).`);
        tell.push(uid);
      }
      S.history(c, ctx.by, `moved Session #${s.no} to ${Sessions().fmtDate(s.start)}`);
    }
    const bad = persistOr('the session', () => {
      const b = JSON.parse(snapshot);
      Object.assign(s, { start: b.start, end: b.end, openEnd: b.openEnd, plan: b.plan, notes: b.notes, ver: b.ver, invites: b.invites });
      for (const [u, n] of Object.entries(b.updates)) if (c.apps[u]?.updates) c.apps[u].updates.length = n;
    });
    if (bad) return bad;
    let failed = 0;
    if (ctx.client) {
      const U = require('./ui');
      const d = (ms, f) => `<t:${Math.floor(ms / 1000)}:${f}>`;
      for (const uid of tell) {
        if (s.invites[uid]?.status !== 'pending') continue; // answered or changed meanwhile
        const dm = await Apply().dmUser(ctx.client, uid, { embeds: [Sessions().inviteEmbed(ctx.gid, c, s).setTitle(`🕓 New Time · ${GAMES[c.game].name} Tryouts Session #${s.no}`).setDescription(`The session has moved to **${d(s.start, 'F')}**${s.openEnd ? '' : `–${d(s.end, 't')}`}. Please confirm the new time, or tell us if you can't make it.`)], components: Sessions().inviteButtons(ctx.gid, c, s) }, c).catch(() => 'failed');
        if (s.invites[uid]) s.invites[uid].dm = dm;
        if (dm === 'failed') failed++;
        void U;
      }
      store.save();
      require('./events').syncCampaign(ctx.client, ctx.gid, c).catch(() => {});
      after(ctx, { panel: true });
    }
    return { ok: true, moved, told: tell.length, asked, failed, rev: sessionRev(s) };
  });
}
/** Cancel a planned session: saved first (rollback on failure), then a short DM to everyone who really got an invitation. */
async function cancelSession(ctx, c, sid) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  return withLock(sessionKey(ctx.gid, c, s), async () => {
    const blocked = L.canMoveSession(s, 'cancelled');
    if (blocked) return from(blocked);
    const before = { status: s.status, invites: Object.fromEntries(Object.entries(s.invites).map(([u, v]) => [u, v.status])) };
    const tell = [];
    s.status = 'cancelled';
    for (const [uid, v] of Object.entries(s.invites)) {
      if (!['pending', 'confirmed'].includes(v.status)) continue;
      v.status = 'cancelled';
      if (c.apps[uid]) S.addUpdate(c.apps[uid], `Tryout Session #${s.no} was cancelled. You'll get a new invitation.`);
      if (c.apps[uid]?.status !== 'withdrawn' && !['queued', 'skipped'].includes(v.dm)) tell.push(uid);
    }
    S.history(c, ctx.by, `cancelled Session #${s.no}`);
    const bad = persistOr('the cancellation', () => { s.status = before.status; for (const [u, st] of Object.entries(before.invites)) if (s.invites[u]) s.invites[u].status = st; });
    if (bad) return { ...bad, error: `The session was NOT cancelled and nobody was told. ${bad.error}` };
    let failed = 0;
    if (ctx.client) {
      const U = require('./ui');
      for (const uid of tell) {
        const dm = await Apply().dmUser(ctx.client, uid, { embeds: [U.note(`✖️ Tryout Session #${s.no} Cancelled`, `The ${GAMES[c.game].name} tryout session on <t:${Math.floor(s.start / 1000)}:F> is cancelled. Sorry! You'll get an invitation for another time.`, 'warn')] }, c).catch(() => 'failed');
        if (dm === 'failed') failed++;
      }
      require('./events').syncCampaign(ctx.client, ctx.gid, c).catch(() => {});
      after(ctx, { panel: true });
    }
    return { ok: true, told: tell.length - failed, failed };
  });
}
/**
 * Start a session (or repair the channels of a live one). One run per session at a time, so two managers pressing
 * Start together (website + Discord) never create two session chats.
 */
async function startSession(ctx, c, sid, { repairOnly = false } = {}) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  return withLock(sessionKey(ctx.gid, c, s), async () => {
    const blocked = L.canMoveSession(s, 'live') ?? (repairOnly && s.status !== 'live' ? { code: 'closed', reason: 'Start the session first.' } : null);
    if (blocked) return from(blocked);
    if (L.finalised(c) && s.status !== 'live') return no('closed', 'Recruitment is finished.');
    if (!ctx.client) return no('unavailable', 'Discord isn\'t connected.');
    const res = await Sessions().ensureSessionChannels(ctx.client, ctx.gid, c, s);
    if (res.error) return no('closed', res.error);
    if (['ended', 'cancelled'].includes(s.status)) return no('closed', 'Someone ended or cancelled this session meanwhile.');
    const first = s.status !== 'live';
    s.status = 'live';
    s.startedAt ??= Date.now();
    if (!res.problems.length) delete s.problems;
    if (first) S.history(c, ctx.by, `started Session #${s.no}`);
    store.save();
    if (first) {
      const U = require('./ui');
      const people = Sessions().invitees(s, ['confirmed']).filter((u) => S.reachable(c, u));
      await res.text.send({ content: people.length ? people.map((u) => `<@${u}>`).join(' ') : undefined, allowedMentions: { users: people },
        embeds: [U.card({ title: `🔴 Tryout Session #${s.no} · ${GAMES[c.game].name}${c.test ? ' (TEST)' : ''}`, lines: [`Welcome! Join the waiting room <#${res.wait.id}> and wait for your game. The Tryout Managers create the games during the evening, and you play several of them.`, s.notes ? `\n${U.fit(s.notes, 600)}` : null], note: 'Game cards with your team and voice channel are posted here.' })] }).catch(() => {});
    }
    after(ctx);
    return { ok: true, first, textId: res.text?.id ?? null, waitingId: res.wait?.id ?? null, problems: res.problems };
  });
}
async function endSession(ctx, c, sid) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  return withLock(sessionKey(ctx.gid, c, s), async () => {
    const blocked = L.canMoveSession(s, 'ended');
    if (blocked) return from(blocked);
    await Sessions().endSession(ctx.client, ctx.gid, c, s);
    S.history(c, ctx.by, `ended Session #${s.no}`);
    store.save();
    after(ctx);
    return { ok: true, problems: s.problems ?? [] };
  });
}
/** Responsible managers: only people who really manage this game (checked on Discord). */
async function setSessionManagers(ctx, c, sid, uids) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  if (['ended', 'cancelled'].includes(s.status)) return no('closed', 'This session is over.');
  const guild = ctx.client ? await ctx.client.guilds.fetch(ctx.gid).catch(() => null) : null;
  if (!guild) return no('unavailable', 'I can\'t reach Discord right now to check who manages this game.');
  const ok = []; const refused = [];
  for (const u of [...new Set((uids ?? []).map(String))].slice(0, 10)) {
    const m = await guild.members?.fetch(u).catch(() => null);
    if (m && S.isManager({ guildId: ctx.gid, member: m }, c.game)) ok.push(u); else refused.push(u);
  }
  s.managers = ok;
  store.save();
  let fix = null;
  if (s.status === 'live') fix = await Sessions().ensureSessionChannels(ctx.client, ctx.gid, c, s);
  return { ok: true, managers: ok, refused, problems: fix?.error ? [fix.error] : fix?.problems ?? [] };
}
/** Invite people to a session directly (one or a few: bulk invitations go through bulkPreview/bulkRun). */
async function invite(ctx, c, sid, uids) {
  const s = c?.sessions?.[sid];
  const b = L.canInvite(c, s);
  if (b) return from(b);
  const list = [...new Set((uids ?? []).map(String))].filter((u) => c.apps[u]).slice(0, 10);
  if (!list.length) return no('invalid', 'Pick someone first.');
  const out = await Sessions().sendInvites(ctx.client, ctx.gid, c, s, list, ctx.by);
  if (out.error) return no('persist', out.error);
  if (s.status === 'live' && ctx.client) await Sessions().grantSessionAccess(ctx.client, ctx.gid, c, s, list.filter((u) => s.invites[u]?.status === 'confirmed')).catch(() => {});
  after(ctx);
  return { ok: true, result: out, text: Sessions().inviteResultText(out, s).replace(/\*\*/g, '') };
}
async function cancelInvite(ctx, c, sid, uid) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  const v = s.invites?.[uid];
  if (!v || !['pending', 'confirmed', 'reschedule'].includes(v.status)) return no('closed', 'That invitation is no longer open (someone else changed it).');
  const was = v.status;
  v.status = 'cancelled';
  v.cancelledAt = Date.now();
  if (c.apps[uid]) S.addUpdate(c.apps[uid], `Your invitation to Session #${s.no} was cancelled by the Tryout Managers.`);
  S.history(c, ctx.by, `cancelled the invitation of ${c.apps[uid]?.name ?? uid} to Session #${s.no}`);
  const bad = persistOr('the cancellation', () => { v.status = was; delete v.cancelledAt; c.apps[uid]?.updates?.pop(); });
  if (bad) return bad;
  const rv = s.status === 'live' && ctx.client ? await Sessions().revokeSessionAccess(ctx.client, ctx.gid, c, s, [uid]) : null;
  after(ctx);
  return { ok: true, accessFailed: Boolean(rv?.failed?.length) };
}
/**
 * Remind everyone who hasn't answered. Never twice within 10 minutes per person (two managers, or the website and
 * Discord pressing it together, used to send two reminders).
 */
const REMIND_GAP = 10 * 60_000;
async function remindPending(ctx, c, sid) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  const b = L.canInvite(c, s);
  if (b) return from(b);
  return withLock(`${sessionKey(ctx.gid, c, s)}:remind`, async () => {
    const due = Object.entries(s.invites).filter(([uid, v]) => v.status === 'pending' && c.apps[uid] && c.apps[uid].status !== 'withdrawn' && !(v.remindedAt && Date.now() - v.remindedAt < REMIND_GAP)).map(([u]) => u);
    const recent = Object.values(s.invites).filter((v) => v.status === 'pending' && v.remindedAt && Date.now() - v.remindedAt < REMIND_GAP).length;
    if (!due.length) return { ok: true, sent: 0, recent };
    for (const u of due) s.invites[u].remindedAt = Date.now();
    const bad = persistOr('the reminder marks', () => { for (const u of due) delete s.invites[u].remindedAt; });
    if (bad) return bad;
    let sent = 0;
    for (const uid of due) {
      if (s.invites[uid]?.status !== 'pending') continue;
      const res = ctx.client ? await Apply().dmUser(ctx.client, uid, { embeds: [Sessions().inviteEmbed(ctx.gid, c, s).setTitle(`🔔 Reminder: You're Invited · ${GAMES[c.game].name} Tryouts`)], components: Sessions().inviteButtons(ctx.gid, c, s) }, c).catch(() => 'failed') : 'test';
      if (res === 'sent') sent++;
    }
    store.save();
    return { ok: true, sent, recent, tried: due.length };
  });
}
/** Check one player in or out (a desired state: repeating it changes nothing). */
async function checkIn(ctx, c, sid, uid, on = true) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  if (s.status !== 'live') return no('closed', s.status === 'planned' ? 'Start the session first.' : 'This session is over.');
  const a = c.apps[uid];
  if (!a || a.status === 'withdrawn') return no('closed', 'That applicant has withdrawn.');
  if (on && !s.checkedIn[uid]) {
    s.checkedIn[uid] = Date.now();
    store.save();
    if (ctx.client) await Sessions().grantSessionAccess(ctx.client, ctx.gid, c, s, [uid]).catch(() => {});
  } else if (!on && s.checkedIn[uid]) {
    delete s.checkedIn[uid];
    store.save();
  }
  after(ctx);
  return { ok: true, checkedIn: Boolean(s.checkedIn[uid]) };
}
/** Check in everyone with an open invitation who is in the waiting room right now. */
async function checkInWaiting(ctx, c, sid) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  if (s.status !== 'live') return no('closed', 'Start the session first.');
  const wait = ctx.client ? await Sessions().fetchCh(ctx.client, s.channels?.waitingId) : null;
  if (!wait) return no('closed', 'The waiting room is missing. Press Repair Channels.');
  const inVc = [...(wait.members?.keys?.() ?? [])];
  const added = [];
  for (const u of inVc) if (s.invites[u] && L.OPEN_INVITE.includes(s.invites[u].status) && c.apps[u]?.status !== 'withdrawn' && !s.checkedIn[u]) { s.checkedIn[u] = Date.now(); added.push(u); }
  store.save();
  after(ctx);
  return { ok: true, added: added.length, uids: added, inRoom: inVc.length };
}
/** Who is in which voice channel of a session (waiting room + team voice of every game). Live Discord data. */
async function voiceOf(ctx, c, s) {
  const out = { waiting: [], games: {}, available: Boolean(ctx.client) };
  if (!ctx.client || !s) return out;
  const read = async (id) => { const ch = id ? await Sessions().fetchCh(ctx.client, id) : null; return ch ? [...(ch.members?.keys?.() ?? [])] : null; };
  out.waiting = (await read(s.channels?.waitingId)) ?? [];
  out.waitingExists = Boolean(s.channels?.waitingId) && (await Sessions().fetchCh(ctx.client, s.channels.waitingId)) !== null;
  for (const g of Object.values(s.games ?? {})) {
    if (g.status !== 'published') continue;
    out.games[g.no] = [await read(g.voice?.[0]) ?? [], await read(g.voice?.[1]) ?? []];
  }
  return out;
}
/** Move one player to the waiting room or a team voice channel of a running game in this session. */
async function moveMember(ctx, c, sid, uid, target) {
  const s = c?.sessions?.[sid];
  if (!s || s.status !== 'live') return no('closed', 'The session isn\'t live.');
  if (!S.reachable(c, uid)) return no('invalid', 'Test players can\'t be moved (they aren\'t real Discord accounts).');
  let to = null;
  if (target === 'wait') to = s.channels?.waitingId;
  else {
    const m = String(target ?? '').match(/^g(\d+):([01])$/);
    const g = m ? s.games?.[m[1]] : null;
    if (!g || g.status !== 'published') return no('closed', 'That game isn\'t running.');
    to = g.voice?.[Number(m[2])];
  }
  if (!to) return no('closed', 'That voice channel is missing. Press Repair Channels or Update Card.');
  const guild = await ctx.client?.guilds.fetch(ctx.gid).catch(() => null);
  const mem = await guild?.members?.fetch(uid).catch(() => null);
  if (!mem?.voice?.channelId) return no('closed', `${c.apps[uid]?.name ?? 'They'} isn't in a voice channel (Discord can only move people who are connected).`);
  const okMove = await mem.voice.setChannel(to).then(() => true).catch(() => false);
  return okMove ? { ok: true } : no('closed', 'Discord refused the move (missing Move Members permission?).');
}

// ── Trial games ──────────────────────────────────────────────
function gameOf(c, sid, no0) {
  const s = c?.sessions?.[sid];
  const g = s?.games?.[String(no0)];
  return { s, g };
}
async function newGame(ctx, c, sid, { copyFrom = null } = {}) {
  const s = c?.sessions?.[sid];
  if (!s) return no('not_found', 'That session no longer exists.');
  if (!['planned', 'live'].includes(s.status)) return no('closed', 'This session is over.');
  const g = Lobby().newGame(c, s, ctx.by);
  if (copyFrom && s.games[copyFrom] && s.games[copyFrom].no !== g.no) g.teams = Lobby().clone(s.games[copyFrom].teams);
  S.history(c, ctx.by, `created Session #${s.no} Game ${pad(g.no)}`);
  store.save();
  return { ok: true, no: g.no, rev: rosterRev(g) };
}
/**
 * Save the roster being built (draft game → its roster; published game → the private working copy until "Update").
 * teams = [{ slotId: uid }, { slotId: uid }]. base = the roster revision the manager started from.
 */
async function setRoster(ctx, c, sid, no0, teams, base) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => {
    const b = L.canEditGame(s, g);
    if (b) return from(b);
    if (base && base !== rosterRev(g)) return no('conflict', 'Another manager changed this game meanwhile. Your view now shows their version: check it and make your change again.', { rev: rosterRev(g) });
    const slots = new Set(GAMES[c.game].slots.map((x) => x.id));
    const next = [{}, {}];
    const seen = new Set();
    for (const side of [0, 1]) {
      for (const [slot, uid] of Object.entries(teams?.[side] ?? {})) {
        if (!uid) continue;
        if (!slots.has(slot)) return no('invalid', `Unknown slot "${str(slot, 20)}".`);
        const u = String(uid);
        const a = c.apps[u];
        if (!a) return no('invalid', 'A player in the roster is no longer an applicant.');
        if (a.status === 'withdrawn') return no('invalid', `${a.name} has withdrawn.`);
        if (seen.has(u)) return no('invalid', `${a.name} is in two slots.`);
        seen.add(u);
        next[side][slot] = u;
      }
    }
    if (g.status === 'published') {
      g.edit = next;
      if (!Lobby().hasEdits(g)) delete g.edit;
    } else g.teams = next;
    store.save();
    return { ok: true, rev: rosterRev(g), unpublished: Lobby().hasEdits(g) };
  });
}
async function discardRoster(ctx, c, sid, no0) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => { delete g.edit; store.save(); return { ok: true, rev: rosterRev(g) }; });
}
/** Publish a game or its unpublished changes. base = roster revision the manager confirmed (explicit confirmation). */
async function publishGame(ctx, c, sid, no0, base = null) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => {
    if (s.status !== 'live') return no('closed', 'Start the session first: that opens the session chat and waiting room.');
    if (base && base !== rosterRev(g)) return no('conflict', 'The roster changed since you checked it (another manager). Check it again before publishing.', { rev: rosterRev(g) });
    const blocks = Lobby().warnings(c, s, g, ctx.gid).filter((x) => x.level === 'block');
    if (blocks.length) return no('invalid', `Fix these first: ${blocks.map((x) => x.text).join(' · ')}`);
    if (!ctx.client) return no('unavailable', 'Discord isn\'t connected.');
    const res = await Lobby().publishGame(ctx.client, ctx.gid, c, s, g, ctx.by);
    if (!res.ok) return no(/save/.test(res.text) ? 'persist' : 'closed', res.text.replace(/^[^\w]+/, ''));
    after(ctx);
    return { ok: true, problems: res.problems ?? [], text: res.text.replace(/<#\d+>/g, 'the session chat').replace(/\*\*/g, ''), rev: rosterRev(g) };
  });
}
/** Players to their team voice channels ('team') or back to the waiting room ('wait'). */
async function gameVoice(ctx, c, sid, no0, to) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  if (g.status !== 'published') return no('closed', 'Publish the game first.');
  if (!ctx.client) return no('unavailable', 'Discord isn\'t connected.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => {
    if (to === 'team') { const v = await Lobby().ensureVoice(ctx.client, ctx.gid, c, s, g); if (v.error) return no('closed', v.error); }
    const o = await Lobby().movePlayers(ctx.client, ctx.gid, c, s, g, to === 'team' ? 'team' : 'wait');
    return { ok: true, ...o };
  });
}
async function finishGame(ctx, c, sid, no0) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => {
    if (g.status !== 'published') return no('closed', g.status === 'done' ? 'This game is already completed.' : 'Only a running game can be completed.');
    const o = await Lobby().finishGame(ctx.client, ctx.gid, c, s, g);
    S.history(c, ctx.by, `completed Session #${s.no} Game ${pad(g.no)}`);
    store.save();
    after(ctx);
    return { ok: true, moved: o };
  });
}
async function cancelGame(ctx, c, sid, no0) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => {
    const b = L.canEditGame(s, g);
    if (b) return from(b);
    if (g.status === 'published') await Lobby().finishGame(ctx.client, ctx.gid, c, s, g).catch(() => {});
    g.status = 'cancelled';
    delete g.edit;
    S.history(c, ctx.by, `cancelled Session #${s.no} Game ${pad(g.no)}`);
    store.save();
    return { ok: true };
  });
}
async function setGameTime(ctx, c, sid, no0, at) {
  const { s, g } = gameOf(c, sid, no0);
  if (!g) return no('not_found', 'That game no longer exists.');
  const t = typeof at === 'number' ? at : Sessions().timeOnDay(s.start, at);
  if (!t || !Number.isFinite(t)) return no('invalid', 'Write the time like 19:30.');
  return Lobby().withLock(gameKey(ctx.gid, c, s, g), async () => {
    if (['done', 'cancelled'].includes(g.status)) return no('closed', 'This game is finished.');
    g.at = t;
    store.save();
    if (g.status === 'published' && g.messageId && ctx.client) {
      const ch = await Sessions().fetchCh(ctx.client, s.channels?.textId);
      await ch?.messages?.edit(g.messageId, { embeds: [Lobby().gameCard(ctx.gid, c, s, g)], allowedMentions: { parse: [] } }).catch(() => {});
    }
    return { ok: true, at: t };
  });
}

// ── Permanent team formation (private drafts) ───────────────
const lockedRosters = (c) => from(L.canChangeRosters(c));
function createTeam(ctx, c, { name, track } = {}) {
  const b = lockedRosters(c);
  if (b) return b;
  const n = str(name, 40);
  if (!n) return no('invalid', 'Give the team a name.');
  if (Object.values(c.teams).some((x) => x.name.toLowerCase() === n.toLowerCase())) return no('invalid', `There is already a team called "${n}".`);
  const tr = ['competitive', 'community'].includes(track) ? track : c.tracks[0];
  const t = Teams().newTeam(c, { name: n, track: tr, by: ctx.by });
  S.history(c, ctx.by, `created the draft team ${t.name}`);
  store.save();
  return { ok: true, tid: t.id, rev: teamRev(t) };
}
function editTeam(ctx, c, tid, { name, track } = {}, rev0 = null) {
  const b = lockedRosters(c);
  if (b) return b;
  const t = c.teams[tid];
  if (!t) return no('not_found', 'That team no longer exists.');
  if (rev0 && rev0 !== teamRev(t)) return no('conflict', `Another manager renamed or changed ${t.name} meanwhile.`, { current: { name: t.name, track: t.track } });
  if (name !== undefined) {
    const n = str(name, 40);
    if (!n) return no('invalid', 'Give the team a name.');
    if (Object.values(c.teams).some((x) => x.id !== t.id && x.name.toLowerCase() === n.toLowerCase())) return no('invalid', `There is already a team called "${n}".`);
    t.name = n;
  }
  if (track !== undefined) {
    if (!['competitive', 'community'].includes(track)) return no('invalid', 'Unknown team type.');
    t.track = track;
  }
  store.save();
  return { ok: true, rev: teamRev(t) };
}
async function deleteTeam(ctx, c, tid) {
  const b = lockedRosters(c);
  if (b) return b;
  const t = c.teams[tid];
  if (!t) return { ok: true, unchanged: true };
  delete c.teams[t.id];
  S.history(c, ctx.by, `deleted the draft team ${t.name}`);
  store.save();
  // a hidden, never-revealed role and channels from an earlier attempt are removed; linked (existing) ones never are
  if (ctx.client && !t.opened && (t.roleId || t.textId || t.voiceId || t.categoryId)) {
    const guild = await ctx.client.guilds.fetch(ctx.gid).catch(() => null);
    for (const [k, id] of [['text', t.textId], ['voice', t.voiceId], ['category', t.categoryId]]) {
      if (!id || t.linked?.[k]) continue;
      const ch = await Sessions().fetchCh(ctx.client, id); await ch?.delete?.('Team Recruitment: draft team deleted').catch(() => {});
    }
    if (t.roleId && !t.linked?.role) await guild?.roles?.delete?.(t.roleId, 'Team Recruitment: draft team deleted').catch(() => {});
  }
  return { ok: true };
}
/**
 * Put an applicant on a team, move them, or take them off (to = null). expectFrom = the team id (or null) the manager
 * saw them on: if another manager moved them meanwhile, nothing happens (conflict). Keeps role/sub/agreed when moving.
 */
function placeMember(ctx, c, uid, to, expectFrom = undefined, fields = {}) {
  const b = lockedRosters(c);
  if (b) return b;
  const a = c.apps[uid];
  if (!a) return no('not_found', 'That application no longer exists.');
  const cur = S.teamOf(c, uid);
  if (expectFrom !== undefined && (cur?.id ?? null) !== (expectFrom ?? null)) {
    return no('conflict', `${a.name} was moved by another manager meanwhile (now ${cur ? `on ${cur.name}` : 'not on a team'}).`, { current: cur?.id ?? null });
  }
  if (!to) {
    if (!cur) return { ok: true, unchanged: true };
    cur.members = cur.members.filter((m) => m.uid !== uid);
    S.history(c, ctx.by, `removed ${a.name} from ${cur.name}`);
    store.save();
    return { ok: true, team: null };
  }
  const t = c.teams[to];
  if (!t) return no('not_found', 'That team no longer exists.');
  if (a.status === 'withdrawn') return no('invalid', `${a.name} has withdrawn.`);
  if (cur?.id === t.id) return Object.keys(fields).length ? setMember(ctx, c, t.id, uid, fields) : { ok: true, unchanged: true };
  const keep = cur ? { ...cur.members.find((m) => m.uid === uid) } : null;
  Teams().assign(c, uid, t.id);
  const m = t.members.find((x) => x.uid === uid);
  if (keep) Object.assign(m, { role: keep.role, sub: keep.sub, agreed: keep.agreed });
  S.history(c, ctx.by, cur ? `moved ${a.name} from ${cur.name} to ${t.name}` : `added ${a.name} to ${t.name}`);
  store.save();
  if (Object.keys(fields).length) return setMember(ctx, c, t.id, uid, fields);
  return { ok: true, team: t.id };
}
/** Role / captain / substitute / "agreed to Community" for one team member. */
function setMember(ctx, c, tid, uid, fields = {}) {
  const b = lockedRosters(c);
  if (b) return b;
  const t = c.teams[tid];
  if (!t) return no('not_found', 'That team no longer exists.');
  const m = t.members.find((x) => x.uid === uid);
  if (!m) return no('conflict', 'That player is no longer on this team (someone else changed it).');
  if ('role' in fields) {
    const r = fields.role ? String(fields.role) : null;
    if (r && !GAMES[c.game].roles.some((x) => x.id === r)) return no('invalid', 'Unknown role.');
    m.role = r;
  }
  if ('captain' in fields) m.captain = Boolean(fields.captain);
  if ('sub' in fields) m.sub = Boolean(fields.sub);
  if ('agreed' in fields) m.agreed = Boolean(fields.agreed);
  store.save();
  return { ok: true, member: { ...m } };
}
function setAnnouncementText(ctx, c, { intro, outro } = {}) {
  const b = lockedRosters(c);
  if (b) return b;
  c.announcement = { ...(c.announcement ?? {}), intro: str(intro, 1200), outro: str(outro, 1000) };
  store.save();
  return { ok: true };
}
/** Link an existing category / text / voice channel / role to a team (Recruitment Admins; reused, never deleted). */
async function linkExisting(ctx, c, tid, kind, id) {
  if (!ctx.admin) return no('forbidden', 'Only Recruitment Admins can link or unlink existing channels and roles.');
  const b = lockedRosters(c);
  if (b) return b;
  const t = c.teams[tid];
  if (!t) return no('not_found', 'That team no longer exists.');
  if (t.opened) return no('closed', 'This team is already announced: its channels can\'t be changed here.');
  if (!ctx.client) return no('unavailable', 'Discord isn\'t connected.');
  if (!id) {
    for (const k of Pub().LINK_KINDS) if (t.linked?.[k] && (!kind || k === kind)) { delete t[Pub().LINK_FIELD[k]]; delete t.linked[k]; }
    S.history(c, ctx.by, `unlinked existing ${kind ?? 'channels and role'} from ${t.name}`);
    store.save();
    return { ok: true };
  }
  const err = await Teams().setLinkCore(ctx.client, ctx.gid, ctx.by, c, t, kind, String(id));
  return err ? no('invalid', err) : { ok: true };
}

// ── Publication (Recruitment Admins: the existing publication service, never a second one) ──
async function publish(ctx, c, { confirmName } = {}) {
  if (!ctx.admin) return no('forbidden', 'Only Recruitment Admins can publish teams.');
  if (c.announcement?.publishedAt) return no('closed', 'The teams are already published.');
  if (Pub().isRunning(c)) return no('busy', 'Publishing is already running. Wait for it to finish.');
  if (String(confirmName ?? '').trim().toLowerCase() !== String(c.name).trim().toLowerCase()) return no('invalid', `Type the round name ("${c.name}") to confirm.`);
  if (!Pub().interrupted(c) && Teams().allIssues(c).some((x) => x.level === 'block')) return no('invalid', 'Fix the ⛔ problems first.');
  if (!ctx.client) return no('unavailable', 'Discord isn\'t connected.');
  const res = await Pub().run(ctx.client, ctx.gid, c, { by: ctx.by });
  return { ok: Boolean(res.ok), result: summarize(res) };
}
async function resumeOrRepair(ctx, c, { only = null } = {}) {
  if (!ctx.admin) return no('forbidden', 'Only Recruitment Admins can publish or fix team roles.');
  if (Pub().isRunning(c)) return no('busy', 'Already working on it. Wait a moment.');
  if (!c.announcement?.publishedAt && !Pub().interrupted(c)) return no('closed', 'The teams aren\'t published yet.');
  if (!ctx.client) return no('unavailable', 'Discord isn\'t connected.');
  const res = await Pub().run(ctx.client, ctx.gid, c, { by: ctx.by, only: only ? [String(only)] : null });
  return { ok: true, result: summarize(res) };
}
function stopPublish(ctx, c) {
  if (!ctx.admin) return no('forbidden', 'Only Recruitment Admins can stop publishing.');
  return Pub().cancel(c) ? { ok: true } : no('closed', 'It can\'t be stopped now (it\'s running, or the announcement is already out).');
}
function dismissRole(ctx, c, tid, uid) {
  if (!ctx.admin) return no('forbidden', 'Only Recruitment Admins can do this.');
  const t = c.teams[tid];
  if (!t?.assign?.[uid]) return no('not_found', 'Nothing to dismiss.');
  t.assign[uid].dismissed = Date.now();
  S.history(c, ctx.by, `dismissed a role assignment for ${c.apps[uid]?.name ?? uid}`);
  store.save();
  return { ok: true };
}
function summarize(res) {
  if (!res) return { errors: ['Nothing happened.'] };
  return { ok: Boolean(res.ok), busy: Boolean(res.busy), errors: res.errors ?? (res.failed ? res.failed.map((t) => `${t.name}: ${t.error}`) : []), problems: res.problems ?? [], dms: res.dms ?? 0, repaired: Boolean(res.repaired), unresolved: (res.unresolved ?? []).length, stage: res.stage ?? null };
}

// ── Round settings ───────────────────────────────────────────
function editRound(ctx, c, input = {}) {
  const b = L.canEditRound(c);
  if (b) return from(b);
  const num = (k) => (input[k] === null || input[k] === '' ? null : input[k] === undefined ? c[k] : Number(input[k]));
  const next = { name: input.name !== undefined ? str(input.name, 60) : c.name, deadline: num('deadline'), announceAt: num('announceAt'), opensAt: num('opensAt'), tryoutAt: num('tryoutAt') };
  for (const k of ['deadline', 'announceAt', 'opensAt', 'tryoutAt']) if (next[k] !== null && (!Number.isFinite(next[k]) || next[k] < 0)) return no('invalid', 'One of the dates isn\'t valid.');
  if (!next.name) return no('invalid', 'Give the round a name.');
  if (next.deadline && next.opensAt && next.opensAt >= next.deadline) return no('invalid', 'Applications must open before the deadline.');
  let tracks = c.tracks;
  if (input.tracks !== undefined) {
    tracks = [...new Set((Array.isArray(input.tracks) ? input.tracks : []).filter((t) => ['competitive', 'community'].includes(t)))];
    if (!tracks.length) return no('invalid', 'Pick at least one team type.');
  }
  Object.assign(c, next, { tracks });
  for (const k of ['requirements', 'contact', 'faq']) if (input[k] !== undefined) c[k] = str(input[k], k === 'faq' ? 1500 : 600);
  delete c.openedShown;
  if (c.status === 'closed' && c.deadline && c.deadline > Date.now() && c.closedByDeadline && !L.canOpenApplications(c)) { c.status = 'open'; delete c.closedByDeadline; }
  S.history(c, ctx.by, 'edited the round settings');
  store.save();
  if (ctx.client) { require('./events').syncCampaign(ctx.client, ctx.gid, c).catch(() => {}); after(ctx, { panel: true }); }
  return { ok: true };
}
function setApplications(ctx, c, open) {
  const b = open ? L.canOpenApplications(c) : L.canCloseApplications(c);
  if (b) return from(b);
  c.status = open ? 'open' : 'closed';
  S.history(c, ctx.by, `${open ? 'opened' : 'closed'} applications`);
  store.save();
  after(ctx, { panel: true });
  return { ok: true, status: c.status };
}

module.exports = {
  rev, rosterRev, sessionRev, teamRev, appFlags, NOTE_TAGS, criteria, REMIND_GAP,
  setApp, closePending, addNote, saveEvaluation, setCriteria, addHandover,
  bulkPreview, bulkRun,
  readSessionFields, createSession, editSession, cancelSession, startSession, endSession, setSessionManagers, invite, cancelInvite, remindPending, checkIn, checkInWaiting, voiceOf, moveMember,
  newGame, setRoster, discardRoster, publishGame, gameVoice, finishGame, cancelGame, setGameTime,
  createTeam, editTeam, deleteTeam, placeMember, setMember, setAnnouncementText, linkExisting,
  publish, resumeOrRepair, stopPublish, dismissRole, editRound, setApplications,
};
