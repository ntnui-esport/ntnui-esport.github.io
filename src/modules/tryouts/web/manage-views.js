// What the MANAGER dashboard may see. Built here, field by field, from the bot's recruitment data (never a whole
// object passed through), for one round of a game the signed-in manager manages. Internal data (observations,
// recommendations, draft teams) is included because the dashboard is for managers only: web/manage-api.js checks the
// manager's Discord roles on every request before any of this is built. The applicant API (views.js) never uses it.
//
//   snapshot(gid, c, me)       everything one screen needs for a round, plus its revision (rev)
//   applicantDetail(gid, c, uid)  the side drawer: invitation and trial history, inhouse record, the round's log for them
//   announcement(gid, c)       the publication workspace (admins): checklist, problems, previews, progress

const store = require('../../../store');
const { GAMES, roleLabel, rankBands } = require('../games');
const S = require('../state');
const L = require('../lifecycle');
const A = require('../actions');

const Lobby = () => require('../lobby');
const Teams = () => require('../teams');
const Pub = () => require('../publish');
const Manage = () => require('../manage');
const In = () => require('../insights');
const Sessions = () => require('../sessions');
const Events = () => require('../events');

const ms = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const t = (x, max = 2000) => (x == null ? null : String(x).slice(0, max));

/** Discord markdown → plain text for the website (mentions become names, channels "#channel"). */
function plain(text, names = {}) {
  return String(text ?? '')
    .replace(/<@!?(\d+)>/g, (_, id) => `@${names[id] ?? 'someone'}`)
    .replace(/<#\d+>/g, '#channel').replace(/<@&\d+>/g, '@role')
    .replace(/<t:(\d+)(?::\w)?>/g, (_, s) => new Date(Number(s) * 1000).toLocaleString('en-GB', { timeZone: 'Europe/Oslo', dateStyle: 'medium', timeStyle: 'short' }))
    .replace(/\*\*|__|~~|`/g, '').replace(/^-# /gm, '').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1');
}

// ── Revision: changes whenever anything in the round changes (Discord or website) ──
const revCache = new Map(); // cid → { n, rev }
function roundRev(gid, c) {
  const n = store.changeCount();
  const hit = revCache.get(`${gid}:${c.id}`);
  if (hit && hit.n === n) return hit.rev;
  const rev = A.rev([c, S.settings(gid).evalCriteria?.[c.game] ?? null]);
  revCache.set(`${gid}:${c.id}`, { n, rev });
  if (revCache.size > 200) revCache.delete(revCache.keys().next().value);
  return rev;
}

// ── Pieces ───────────────────────────────────────────────────
const rank = (r) => (r ? { text: t(r.text, 60), score: typeof r.score === 'number' ? r.score : null, source: r.source ?? null } : null);
function gameDef(c) {
  const g = GAMES[c.game];
  return {
    key: g.key, name: g.name, short: g.short, teamSize: g.teamSize, sides: g.sides,
    roles: g.roles.map((r) => ({ id: r.id, label: r.label })), needsRoles: g.needsRoles ?? [],
    slots: g.slots.map((x) => ({ id: x.id, label: x.label, role: x.role ?? null })),
    rankBands: rankBands(c.game).map((b) => ({ min: b.min, label: b.label })),
  };
}
function playCounts(c) {
  const out = {};
  for (const s of Object.values(c.sessions ?? {})) for (const g of Object.values(s.games ?? {})) {
    if (g.status === 'cancelled') continue;
    for (const u of Lobby().playersOf(g)) { out[u] ??= { done: 0, planned: 0 }; out[u][g.status === 'done' ? 'done' : 'planned']++; }
  }
  return out;
}
function appRow(gid, c, a, plays) {
  const g = GAMES[c.game];
  let ign = null; let links = [];
  try { ign = t(g.ign(a.account ?? {}), 80); links = g.links(a.account ?? {}).filter((l) => /^https?:\/\//.test(l.url ?? '')).map((l) => ({ label: t(l.label, 30), url: t(l.url, 300) })); } catch { /* purged */ }
  const inv = S.currentInvite(c, a.uid);
  const last = inv ?? S.invitesOf(c, a.uid)[0] ?? null;
  const team = S.teamOf(c, a.uid);
  const st = S.stage(c, a);
  const ret = In().returningOf(gid, c.game, a.uid);
  const clash = inv ? In().conflictsOf(gid, c, a.uid, inv.session) : [];
  const notes = a.notes ?? [];
  return {
    uid: a.uid, name: t(a.name, 80), username: t(a.username, 40), fake: S.isFake(a.uid), ign, links,
    track: a.track, primary: a.primary ?? null, secondary: a.secondary ?? null, current: rank(a.current), peak: rank(a.peak),
    verified: a.verified ? { text: t(a.verified.text, 80), missing: Boolean(a.verified.missing), at: ms(a.verified.at) } : null,
    days: [...(a.days ?? [])], commitment: a.commitment ?? null, sessionAvail: [...(a.sessionAvail ?? [])],
    experience: t(a.experience, 300), extra: t(a.extra, 300), agents: t(a.account?.agents, 100), heroes: t(a.account?.heroes, 100),
    status: a.status, stage: { id: st.id, label: st.label }, applicantSees: S.applicantStage(c, a).label,
    flags: A.appFlags(a), changed: a.changed ? { at: ms(a.changed.at), fields: (a.changed.fields ?? []).map((x) => t(x, 40)) } : null,
    invite: last ? { sid: last.session.id, no: last.session.no, status: last.invite.status, dm: last.invite.dm ?? null, reconfirm: Boolean(last.invite.reconfirm), current: Boolean(inv) } : null,
    checkedIn: Object.values(c.sessions ?? {}).filter((s) => s.checkedIn?.[a.uid]).map((s) => s.id),
    trials: { done: plays[a.uid]?.done ?? 0, planned: plays[a.uid]?.planned ?? 0 },
    team: team?.id ?? null, outcome: a.outcome ?? null, notes: notes.length, evals: notes.filter((n) => n.kind === 'eval').length,
    lastNoteAt: notes.length ? ms(notes[notes.length - 1].at) : null,
    submittedAt: ms(a.submittedAt), updatedAt: ms(a.updatedAt), withdrawnAt: ms(a.withdrawnAt),
    returning: ret ? { team: t(ret.team, 60), answer: ret.answer, run: t(ret.run, 60) } : null,
    clash: clash.map((x) => `${GAMES[x.c.game]?.short ?? x.c.game} #${x.s.no} (${x.status})`),
  };
}
const noteView = (n) => ({ id: n.id ?? `${n.at}`, by: n.by, at: ms(n.at), text: t(n.text, 1500), where: t(n.where, 60), tags: n.tags ?? [], kind: n.kind ?? 'note', fields: n.kind === 'eval' ? { ...(n.fields ?? {}) } : null, labels: n.labels ?? null, ref: n.ref ?? null });

function sessionView(gid, c, s, names) {
  const invites = {};
  for (const [u, v] of Object.entries(s.invites ?? {})) {
    invites[u] = { status: v.status, dm: v.dm ?? null, reconfirm: Boolean(v.reconfirm), sentAt: ms(v.sentAt), respondedAt: ms(v.respondedAt), note: t(v.note, 300), canAttend: [...(v.canAttend ?? [])], remindedAt: ms(v.remindedAt) };
  }
  const ev = !c.test && ['planned', 'live'].includes(s.status) ? Events().eventFor(c, s) : null;
  const games = Object.values(s.games ?? {}).sort((a, b) => a.no - b.no).map((g) => ({
    no: g.no, at: ms(g.at), status: g.status, teams: Lobby().clone(g.teams), edit: g.edit ? Lobby().clone(g.edit) : null,
    unpublished: Lobby().hasEdits(g), rev: A.rosterRev(g), voice: [Boolean(g.voice?.[0]), Boolean(g.voice?.[1])], cardStale: Boolean(g.cardStale),
    publishedAt: ms(g.publishedAt), doneAt: ms(g.doneAt),
    warnings: ['draft', 'published'].includes(g.status) ? Lobby().warnings(c, s, g, gid).map((w) => ({ level: w.level, text: t(w.text, 160) })) : [],
  }));
  const satOut = {};
  if (s.status === 'live') for (const u of Object.keys(s.checkedIn ?? {})) satOut[u] = Lobby().satOut(s, u);
  return {
    id: s.id, no: s.no, start: ms(s.start), end: ms(s.end), openEnd: Boolean(s.openEnd), plan: (s.plan ?? []).map(ms), notes: t(s.notes, 1000), status: s.status,
    managers: [...(s.managers ?? [])], ver: s.ver ?? 0, rev: A.sessionRev(s), invites, checkedIn: { ...(s.checkedIn ?? {}) }, satOut,
    channels: { text: Boolean(s.channels?.textId), waiting: Boolean(s.channels?.waitingId) }, problems: (s.problems ?? []).map((p) => plain(p, names)),
    event: c.test ? { test: true } : ev ? { listed: Boolean(ev.eventId), error: ev.error ? t(ev.error, 200) : null } : { listed: false, error: null },
    startedAt: ms(s.startedAt), endedAt: ms(s.endedAt), games,
  };
}
function teamView(c, tm) {
  const assign = {};
  for (const [u, v] of Object.entries(tm.assign ?? {})) assign[u] = { status: v.status, why: t(v.why, 200), dismissed: Boolean(v.dismissed) };
  return {
    id: tm.id, name: t(tm.name, 40), track: tm.track, rev: A.teamRev(tm),
    members: tm.members.map((m) => ({ uid: m.uid, role: m.role ?? null, captain: Boolean(m.captain), sub: Boolean(m.sub), agreed: Boolean(m.agreed) })),
    issues: Teams().teamIssues(c, tm).map((x) => ({ level: x.level, text: t(x.text, 200) })),
    provisioned: Boolean(tm.provisioned), error: t(tm.error, 200), opened: Boolean(tm.opened),
    linked: { ...(tm.linked ?? {}) }, has: { category: Boolean(tm.categoryId), text: Boolean(tm.textId), voice: Boolean(tm.voiceId), role: Boolean(tm.roleId) }, assign,
  };
}
/** Names of the people that appear as authors/managers (from Discord's cache; never fetched here). */
function nameMap(gid, client, uids) {
  const guild = client?.guilds?.cache?.get?.(gid);
  const out = {};
  for (const u of uids) {
    if (!u || out[u]) continue;
    const m = guild?.members?.cache?.get?.(u);
    out[u] = m?.displayName ?? m?.user?.globalName ?? m?.user?.username ?? null;
  }
  return out;
}
function attentionView(gid, c, names) {
  const go = (x) => {
    const id = x?.[0] ?? '';
    const m = id.match(/^to:af:[^:]+:(.+)$/);
    if (m) return `applications?f=${m[1].replace('.', ':')}`;
    if (/^to:(sinv|snew|sess|s|rs):/.test(id)) return 'sessions';
    if (/^to:sci:/.test(id) || /^to:rot:/.test(id)) return 'games';
    if (/^to:(tun|tf):/.test(id)) return 'teams';
    if (/^to:(tann|tra|tretry):/.test(id)) return 'announcement';
    if (/^to:cedit:/.test(id)) return 'settings';
    return null;
  };
  return Manage().attention(gid, c).map((x) => ({ level: x.level, text: plain(x.text, names), go: go(x.go), label: x.go?.[1] ?? null }));
}

/** Everything the dashboard needs for one round. me = { uid, admin } */
function snapshot(gid, c, me, { client = null, discord = true } = {}) {
  const plays = playCounts(c);
  const authorIds = new Set();
  for (const a of Object.values(c.apps ?? {})) for (const n of a.notes ?? []) authorIds.add(n.by);
  for (const s of Object.values(c.sessions ?? {})) for (const u of s.managers ?? []) authorIds.add(u);
  for (const h of c.handover ?? []) authorIds.add(h.by);
  for (const l of (c.log ?? []).slice(-60)) authorIds.add(l.by);
  authorIds.add(me.uid);
  const names = nameMap(gid, client, authorIds);
  const apps = Object.values(c.apps ?? {}).map((a) => appRow(gid, c, a, plays));
  for (const a of apps) names[a.uid] ??= a.name;
  const notes = {};
  for (const a of Object.values(c.apps ?? {})) if (a.notes?.length) notes[a.uid] = a.notes.map(noteView);
  const p = c.publication;
  const n = S.counts(c);
  return {
    rev: roundRev(gid, c), now: Date.now(), discord,
    me: { uid: me.uid, admin: Boolean(me.admin) },
    round: {
      id: c.id, name: t(c.name, 80), game: c.game, status: c.status, statusLabel: S.CAMPAIGN_STATUS[c.status]?.label ?? c.status, test: Boolean(c.test),
      opensAt: ms(c.opensAt), deadline: ms(c.deadline), announceAt: ms(c.announceAt), tryoutAt: ms(c.tryoutAt), createdAt: ms(c.createdAt),
      tracks: [...c.tracks], requirements: t(c.requirements, 600), contact: t(c.contact, 300), faq: t(c.faq, 1500),
      stage: Manage().stageOf(c), finalised: L.finalised(c), rostersLocked: Pub().rosterLocked(c), publishedAt: ms(c.announcement?.publishedAt),
      editable: !L.canEditRound(c), canOpen: !L.canOpenApplications(c), canClose: !L.canCloseApplications(c),
    },
    game: gameDef(c),
    counts: n,
    attention: attentionView(gid, c, names),
    apps, notes,
    sessions: S.sessionsSorted(c).map((s) => sessionView(gid, c, s, names)),
    teams: Object.values(c.teams ?? {}).map((tm) => teamView(c, tm)),
    returningTeams: In().returningTeams(gid, c.game).map((x) => ({ ...x, name: t(x.name, 60) })),
    handover: (c.handover ?? []).slice(-30).map((h) => ({ at: ms(h.at), by: h.by, text: t(h.text, 600) })),
    log: (c.log ?? []).slice(-60).reverse().map((l) => ({ at: ms(l.at), by: l.by, text: t(l.text, 200) })),
    criteria: A.criteria(gid, c.game).map(([id, label]) => ({ id, label })),
    noteTags: A.NOTE_TAGS, recs: Object.entries(S.REC).map(([id, v]) => ({ id, label: v.label })),
    tracks: Object.entries(S.TRACKS).map(([id, v]) => ({ id, label: v.label, short: v.short })),
    commitments: S.COMMITMENT.map((x) => ({ id: x.id, label: x.label })),
    publication: p ? { status: p.status, stage: p.stage ?? null, errors: (p.errors ?? []).map((x) => plain(x, names)), warnings: (p.warnings ?? []).map((x) => plain(x, names)), log: (p.log ?? []).slice(-20).map((x) => (typeof x === 'string' ? x : { at: ms(x.at), text: t(x.text, 200) })), running: Pub().isRunning(c), interrupted: Pub().interrupted(c), finishedAt: ms(p.finishedAt), startedAt: ms(p.startedAt) } : null,
    unresolved: c.announcement?.publishedAt ? Pub().unresolvedOf(c).map((x) => ({ uid: x.uid, tid: x.t.id, status: x.status, why: Pub().WHY[x.status] ? plain(Pub().WHY[x.status]) : x.status, detail: t(x.why, 200) })) : [],
    names,
  };
}

/** The side drawer: what the table doesn't carry. */
function applicantDetail(gid, c, uid) {
  const a = c.apps?.[uid];
  if (!a) return null;
  const invites = S.invitesOf(c, uid).map(({ session: s, invite: v }) => ({ sid: s.id, no: s.no, start: ms(s.start), sessionStatus: s.status, status: v.status, dm: v.dm ?? null, sentAt: ms(v.sentAt), respondedAt: ms(v.respondedAt), note: t(v.note, 300), checkedIn: Boolean(s.checkedIn?.[uid]) }));
  const trials = S.trialsOf(c, uid).map((x) => ({ sid: x.session.id, sno: x.session.no, no: x.game.no, side: x.side, slot: x.slot, slotLabel: GAMES[c.game].slots.find((s) => s.id === x.slot)?.label ?? x.slot, status: x.game.status, at: ms(x.game.at) }));
  let inhouse = null;
  try {
    const IH = require('../../inhouse')._;
    if (IH.GAMES[c.game] && IH.profileOf(gid, uid, c.game)) {
      const st = IH.statsOf(gid, c.game)[uid] ?? { w: 0, l: 0 };
      inhouse = { registered: true, wins: st.w ?? 0, losses: st.l ?? 0, mvps: st.mvp ?? 0 };
    }
  } catch { /* inhouse not loaded */ }
  const name = String(a.name ?? '');
  return {
    uid, invites, trials, inhouse, participation: In().participation(c, uid),
    updates: (a.updates ?? []).slice(-10).map((x) => ({ at: ms(x.at), text: t(x.text, 300) })),
    log: (c.log ?? []).filter((l) => name && String(l.text).includes(name)).slice(-20).reverse().map((l) => ({ at: ms(l.at), by: l.by, text: t(l.text, 200) })),
  };
}

/** The publication workspace (Recruitment Admins). */
function announcement(gid, c) {
  Pub().adoptLegacy(c);
  const groups = { placed: [], pending: [], notplaced: [] };
  for (const a of S.activeApps(c)) {
    const tm = S.teamOf(c, a.uid);
    groups[a.outcome && c.announcement?.publishedAt ? a.outcome : tm ? 'placed' : (a.decision === 'pending' || a.rec === 'further') ? 'pending' : 'notplaced'].push(a.uid);
  }
  const sample = Object.values(c.teams).find((x) => x.members.length);
  const g = GAMES[c.game];
  const order = (x) => (x.track === 'competitive' ? 0 : 1);
  const teams = Object.values(c.teams).sort((x, y) => order(x) - order(y) || x.name.localeCompare(y.name)).map((tm) => {
    const role = (m) => Math.max(0, g.roles.findIndex((r) => r.id === m.role));
    return { id: tm.id, name: t(tm.name, 40), track: tm.track, starters: tm.members.filter((m) => !m.sub).sort((x, y) => role(x) - role(y)).map((m) => ({ uid: m.uid, role: roleLabel(c.game, m.role), captain: Boolean(m.captain) })), subs: tm.members.filter((m) => m.sub).map((m) => ({ uid: m.uid, captain: Boolean(m.captain) })) };
  });
  const st = S.settings(gid);
  return {
    checklist: In().checklist(gid, c).map((x) => ({ ok: x.ok, text: plain(x.text), hint: t(x.hint, 120) })),
    issues: Teams().allIssues(c).map((x) => ({ level: x.level, text: t(x.text, 200) })),
    intro: c.announcement?.intro || Teams().DEFAULT_INTRO(c), outro: c.announcement?.outro || Teams().DEFAULT_OUTRO, customText: Boolean(c.announcement?.intro || c.announcement?.outro),
    title: `Meet the ${g.name} Teams${c.test ? ' (TEST)' : ''}`, teams,
    results: {
      placed: { count: groups.placed.length, text: plain(Pub().resultText(c, {}, sample ? { ...sample, textId: '0' } : { name: 'Example Team', track: 'competitive', textId: '0' })) },
      pending: { count: groups.pending.length, uids: groups.pending, text: plain(Pub().resultText(c, { outcome: 'pending' }, null)) },
      notplaced: { count: groups.notplaced.length, text: plain(Pub().resultText(c, { outcome: 'notplaced' }, null)) },
    },
    setup: {
      announceChannel: Boolean(st.announceChannelId) || Boolean(c.test), teamVoiceCategory: Boolean(st.teamVoiceCategoryId), naming: st.teamNaming ?? '{game}-{team}',
      channels: Object.values(c.teams).map((tm) => ({ id: tm.id, name: t(tm.name, 40), category: tm.linked?.category ? 'linked' : tm.categoryId ? 'prepared' : 'new', text: tm.linked?.text ? 'linked' : tm.textId ? 'prepared' : 'new', voice: tm.linked?.voice ? 'linked' : tm.voiceId ? 'prepared' : 'new', role: tm.linked?.role ? 'linked' : tm.roleId ? 'prepared' : 'new', channelName: t(Teams().channelName(gid, c, tm), 100) })),
    },
  };
}

module.exports = { snapshot, applicantDetail, announcement, roundRev, plain, nameMap, playCounts };
