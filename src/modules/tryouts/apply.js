// Team Recruitment: everything applicants see.
//   • the public Team Recruitment panel (Components V2, one per server, lists every running campaign)
//   • Apply: three short forms (Player Information · Team & Roles · Availability) + Review & Submit; progress is saved
//   • My Application: status, invitations (confirm / ask for another time), updates, final team, edit, withdraw
//   • FAQ and Contact Tryout Managers (forwarded to the managers' channel; they reply with a button)
// Applicant screens are always private (ephemeral). Nothing private is ever posted publicly.

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MediaGalleryBuilder, MediaGalleryItemBuilder,
} = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { BANNER } = require('../../util/brand');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');

const Sessions = () => require('./sessions');
const IHCore = () => require('../inhouse/core');

const busy = new Set(); // userId:campaign — one submit at a time per person

// ── Public panel ─────────────────────────────────────────────
const d = (ms, f = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : null);
function campaignBlock(c) {
  const g = GAMES[c.game];
  const open = S.acceptsApplications(c);
  const sessions = S.sessionsSorted(c).filter((s) => s.status !== 'cancelled');
  let when;
  if (c.status === 'completed') when = `🏁 **Teams announced**${c.announcement?.publishedAt ? ` ${d(c.announcement.publishedAt)}` : ''}. Thank you to everyone who applied!`;
  else if (open) when = `🟢 **Applications open**${c.deadline ? ` until ${d(c.deadline, 'f')} (${d(c.deadline, 'R')})` : ''}`;
  else if (c.status === 'open' && c.opensAt && Date.now() < c.opensAt) when = `⚪ **Applications open ${d(c.opensAt, 'f')}**`;
  else when = `🟡 **Applications closed**${c.deadline ? ` ${d(c.deadline)}` : ''}`;
  const lines = [`## ${g.logo()} ${c.name}`, when];
  if (sessions.length && c.status !== 'completed') lines.push(`📅 Tryouts: ${sessions.slice(0, 4).map((s) => d(s.start, 'f')).join(' · ')}${sessions.length > 4 ? ` +${sessions.length - 4} more` : ''}`);
  if (c.announceAt && c.status !== 'completed') lines.push(`📣 Teams announced: ${d(c.announceAt)}`);
  if (c.status !== 'completed') {
    const tracks = c.tracks.map((t) => `${S.TRACKS[t].emoji} **${S.TRACKS[t].label}**: ${S.TRACKS[t].blurb}`);
    lines.push('', ...tracks);
    if (c.tracks.length > 1) lines.push('-# Apply for one track or both. Community applicants may be placed without a tryout.');
    if (c.requirements) lines.push(`**Requirements:** ${U.fit(c.requirements, 300)}`);
  }
  return lines.join('\n');
}

function panelMessage(gid, { only = null } = {}) {
  const list = only ? [only] : S.publicCampaigns(gid).slice(0, 5);
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const c = new ContainerBuilder().setAccentColor(colors.primary)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BANNER)))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# Team Recruitment${only?.test ? ' (TEST PREVIEW)' : ''}\nJoin an NTNUI E-Sport team. Everyone who applies hears back from us.`));
  if (!list.length) {
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent('No recruitment is running right now. New rounds are announced here and in the announcements channel.'));
  }
  let used = 400; // header, contact line and buttons
  let hidden = 0;
  for (const camp of list) {
    const block = campaignBlock(camp);
    if (used + block.length > 3800) { hidden++; continue; } // Discord allows 4000 characters of text per message
    used += block.length;
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(block));
  }
  if (hidden) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# +${hidden} more recruitment round${hidden > 1 ? 's' : ''}: press Apply to see all games.`));
  const contact = list.map((x) => x.contact).find(Boolean);
  if (contact) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Questions? ${U.fit(contact, 300)}`));
  const anyOpen = list.some(S.acceptsApplications);
  const suffix = only ? `:${only.id}` : '';
  c.addSeparatorComponents(sep()).addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`to:apply${suffix}`).setLabel('Apply').setEmoji('📝').setStyle(ButtonStyle.Success).setDisabled(!anyOpen),
    new ButtonBuilder().setCustomId(`to:mine${suffix}`).setLabel('View My Application').setEmoji('📋').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`to:faq${suffix}`).setLabel('FAQ').setEmoji('❔').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`to:contact${suffix}`).setLabel('Contact Tryout Managers').setEmoji('✉️').setStyle(ButtonStyle.Secondary),
  ));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

let refreshTimer = null;
/** Update the posted public panel (never posts a new one). Bundles many changes into one edit. */
function refreshPanel(client, gid, now = false) {
  const run = async () => {
    const p = S.rec(gid).panel;
    if (!p?.messageId || !client) return;
    const ch = await client.channels.fetch(p.channelId).catch(() => null);
    await ch?.messages?.edit(p.messageId, panelMessage(gid)).catch(() => {});
  };
  if (now) return run();
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => run().catch(() => {}), 1500);
  refreshTimer.unref?.();
  return null;
}

// ── Which campaign? ──────────────────────────────────────────
/** The campaign a public button means: the one in the button, or (when several run) the person picks. */
function resolve(i, cid, filter) {
  if (cid) {
    const c = S.campaign(i.guildId, cid);
    if (!c) return { error: 'That recruitment round no longer exists.' };
    if (c.test && !S.isManager(i, c.game)) return { error: 'That is a test round for Tryout Managers.' };
    return { c };
  }
  const list = S.publicCampaigns(i.guildId).filter(filter);
  if (!list.length) return { none: true };
  if (list.length === 1) return { c: list[0] };
  return { pick: list };
}
function pickScreen(i, list, action, title) {
  return U.say(i, title, 'Which game?', 'info', [U.menu(`to:pick:${action}`, 'Pick a game', list.map((c) => ({ label: `${GAMES[c.game].name} · ${c.name}`, value: c.id, emoji: GAMES[c.game].emoji })))], { fresh: true });
}

// ── Application forms ────────────────────────────────────────
const draftOf = (c, uid) => c.drafts?.[uid] ?? null;
/** Start (or continue) an application: the draft remembers everything typed so far. */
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

const STEPS = [null, 'Player Information', 'Team & Role Preferences', 'Availability'];
function stepModal(c, dr, n, { avail = false } = {}) {
  const g = GAMES[c.game];
  const id = avail ? `to:m:avail:${c.id}` : `to:m:step:${c.id}:${n}`;
  if (n === 1) {
    return U.modal(id, `${g.short} application · 1/3 ${STEPS[1]}`, g.account.map((f) => U.textField(f.id, f.label, {
      hint: f.hint, placeholder: f.placeholder, required: f.required !== false, max: f.max ?? 100,
      value: f.id === 'current' ? dr.current : f.id === 'peak' ? dr.peak : dr.account?.[f.id],
    })));
  }
  if (n === 2) {
    const fields = [];
    if (c.tracks.length > 1) {
      fields.push(U.selectField('track', 'Which teams are you applying for?', ['competitive', 'community', 'both'].map((t) => ({ label: S.TRACKS[t].label, value: t, description: S.TRACKS[t].blurb, emoji: S.TRACKS[t].emoji })), { selected: [dr.track ?? ''] }));
    }
    const roles = g.roles.map((r) => ({ label: r.label, value: r.id }));
    fields.push(U.selectField('primary', 'Primary role', roles, { selected: [dr.primary ?? ''] }));
    fields.push(U.selectField('secondary', 'Secondary role', [{ label: 'None', value: 'none' }, ...roles], { selected: [dr.secondary ?? 'none'] }));
    fields.push(U.textField('experience', 'Previous team experience (optional)', { hint: 'Teams, leagues or tournaments. A line or two is plenty', required: false, max: 300, long: true, value: dr.experience }));
    return U.modal(id, `${g.short} application · 2/3 Team & Roles`, fields);
  }
  const fields = [
    U.selectField('days', 'Which days can you usually practise?', S.DAYS.map(([v, l]) => ({ label: l, value: v })), { selected: dr.days ?? [], max: 7, hint: 'Evenings, roughly. Pick all that usually work' }),
    U.selectField('commitment', 'How much practice can you commit to?', S.COMMITMENT.map((x) => ({ label: x.label, value: x.id })), { selected: [dr.commitment ?? ''] }),
  ];
  const sessions = S.sessionsSorted(c).filter((s) => s.status === 'planned' && s.start > Date.now()).slice(0, 25);
  if (sessions.length) {
    fields.push(U.selectField('sessions', 'Which tryout dates could you attend?', sessions.map((s) => ({ label: `Session #${s.no} · ${Sessions().fmtDate(s.start)}`, value: s.id })),
      { selected: dr.sessionAvail ?? [], required: false, max: sessions.length, hint: 'We pick a date for you from these. Leave empty if none fit' }));
  }
  fields.push(U.textField('extra', 'Anything else we should know? (optional)', { required: false, max: 300, long: true, value: dr.extra }));
  return U.modal(id, `${g.short} application · ${avail ? 'Update Availability' : '3/3 Availability'}`, fields);
}

/** Save one form into the draft. Returns an error text or null. */
function readStep(i, c, dr, n) {
  const g = GAMES[c.game];
  if (n === 1) {
    const acc = {};
    for (const f of g.account) if (f.id !== 'current' && f.id !== 'peak') acc[f.id] = U.text(i, f.id);
    const err = g.validate(acc);
    dr.account = acc;
    dr.current = U.text(i, 'current');
    dr.peak = U.text(i, 'peak');
    if (err) return err;
    if (!g.rank(dr.current)) return `I couldn't read your current rank "${U.fit(dr.current, 40)}". Write it like ${g.rankHelp}.`;
    if (dr.peak && !g.rank(dr.peak)) return `I couldn't read your season peak "${U.fit(dr.peak, 40)}". Write it like ${g.rankHelp}.`;
    if (!dr.peak && g.account.find((f) => f.id === 'peak')?.required !== false) return 'Please add your peak rank **this season**.';
    return null;
  }
  if (n === 2) {
    dr.track = c.tracks.length > 1 ? U.picks(i, 'track')[0] ?? dr.track : c.tracks[0];
    dr.primary = U.picks(i, 'primary')[0] ?? dr.primary;
    const sec = U.picks(i, 'secondary')[0];
    dr.secondary = sec && sec !== 'none' ? sec : null;
    dr.experience = U.text(i, 'experience');
    if (!dr.track) return 'Please pick which teams you are applying for.';
    if (!dr.primary) return 'Please pick your primary role.';
    if (dr.secondary === dr.primary) dr.secondary = null;
    return null;
  }
  dr.days = U.picks(i, 'days');
  dr.commitment = U.picks(i, 'commitment')[0] ?? dr.commitment;
  dr.sessionAvail = U.picks(i, 'sessions');
  dr.extra = U.text(i, 'extra');
  if (!dr.days.length) return 'Please pick at least one day you can usually practise.';
  if (!dr.commitment) return 'Please pick how much practice you can commit to.';
  return null;
}

/** The application screen: the three steps with ✅, a summary, and Submit when everything is filled in. */
function hubScreen(gid, c, uid, problem) {
  const g = GAMES[c.game];
  const dr = draftOf(c, uid) ?? { done: [] };
  const done = (n) => dr.done?.includes(n);
  const lines = [];
  if (problem) lines.push(`⚠️ ${problem}`, '');
  if (dr.prefilled && !dr.editing) lines.push('🗂️ I filled in what I know from your **inhouse registration**. Please check it: ranks there may be out of date.', '');
  lines.push(`${done(1) ? '✅' : '①'} **Player Information**${done(1) ? ` · ${g.ign(dr.account)} · now ${g.rank(dr.current)?.text ?? '—'} · season peak ${g.rank(dr.peak)?.text ?? '—'}` : ''}`);
  lines.push(`${done(2) ? '✅' : '②'} **Team & Role Preferences**${done(2) ? ` · ${S.TRACKS[dr.track]?.short} · ${roleLabel(c.game, dr.primary)} / ${roleLabel(c.game, dr.secondary)}` : ''}`);
  lines.push(`${done(3) ? '✅' : '③'} **Availability**${done(3) ? ` · ${(dr.days ?? []).map((x) => S.DAYS.find((y) => y[0] === x)?.[1].slice(0, 3)).join(', ')} · ${S.COMMITMENT.find((x) => x.id === dr.commitment)?.label ?? ''}` : ''}`);
  const all = [1, 2, 3].every(done);
  lines.push('', all ? `**④ Review and submit.** ${dr.editing ? 'Your changes replace your current application.' : 'You can still change everything until applications close.'}` : 'Fill in the three short steps, then submit. Your progress is saved.');
  const rows = [
    U.buttons([[`to:step:${c.id}:1`, 'Player Information', done(1) ? '✅' : '1️⃣', done(1) ? ButtonStyle.Secondary : ButtonStyle.Primary],
      [`to:step:${c.id}:2`, 'Team & Roles', done(2) ? '✅' : '2️⃣', done(2) ? ButtonStyle.Secondary : ButtonStyle.Primary],
      [`to:step:${c.id}:3`, 'Availability', done(3) ? '✅' : '3️⃣', done(3) ? ButtonStyle.Secondary : ButtonStyle.Primary]]),
    U.buttons([[`to:submit:${c.id}`, dr.editing ? 'Save Changes' : 'Submit Application', '📨', ButtonStyle.Success, !all], [`to:discard:${c.id}`, dr.editing ? 'Cancel Editing' : 'Discard Draft', null, ButtonStyle.Secondary]]),
  ];
  return U.screen(U.note(`📝 ${g.name}${c.test ? ' (TEST)' : ''} · ${dr.editing ? 'Edit Application' : 'Application'}`, lines, problem ? 'warn' : 'info', `${c.name}${c.deadline ? ` · deadline ${d(c.deadline, 'f')}` : ''}`), rows);
}

/** Turn a finished draft into the application (new, or replacing the old one). */
function submit(gid, c, user, member) {
  const g = GAMES[c.game];
  const dr = draftOf(c, user.id);
  const prev = c.apps[user.id];
  const now = Date.now();
  const source = (txt) => (dr.inhousePeak && txt === dr.inhousePeak ? 'inhouse' : 'self');
  const cur = g.rank(dr.current);
  const peak = dr.peak ? g.rank(dr.peak) : null;
  const app = {
    ...(prev && prev.status !== 'withdrawn' ? prev : {}),
    uid: user.id, name: member?.displayName ?? user.globalName ?? user.username, username: user.username, game: c.game, campaignId: c.id,
    account: dr.account, current: cur ? { ...cur, source: source(dr.current) } : null, peak: peak ? { ...peak, source: source(dr.peak) } : null,
    track: dr.track, primary: dr.primary, secondary: dr.secondary ?? null, experience: dr.experience || null,
    days: dr.days, commitment: dr.commitment, sessionAvail: dr.sessionAvail ?? [], extra: dr.extra || null,
    status: prev && prev.status !== 'withdrawn' ? prev.status : 'submitted',
    submittedAt: prev && prev.status !== 'withdrawn' ? prev.submittedAt : now, updatedAt: now,
    notes: prev?.notes ?? [], updates: prev?.updates ?? [],
  };
  if (prev && prev.status !== 'withdrawn') S.addUpdate(app, 'You updated your application.');
  else S.addUpdate(app, 'Application received. Tryout Managers will review it.');
  c.apps[user.id] = app;
  delete c.drafts[user.id];
  S.history(c, user.id, `${prev && prev.status !== 'withdrawn' ? 'updated' : 'submitted'} an application`);
  store.save();
  return { app, edited: Boolean(prev && prev.status !== 'withdrawn') };
}

/** League: check the current rank with Riot (only with an API key). Shown to managers next to the self-reported rank. */
async function verifyRank(gid, c, app) {
  if (c.game !== 'lol' || !process.env.RIOT_API_KEY || !app.account?.riotId) return;
  try {
    const r = await require('../inhouse/rankcheck').lolCurrentRank(app.account.riotId);
    if (r?.tier) {
      const rk = GAMES.lol.rank(`${r.tier} ${r.div ?? ''} ${r.lp ?? ''}`.trim());
      app.verified = { text: rk?.text ?? `${r.tier} ${r.div}`, score: rk?.score ?? 0, at: Date.now() };
    } else if (r?.unranked) app.verified = { text: 'Unranked this season', score: -1, at: Date.now() };
    else if (r?.notFound) app.verified = { text: 'Riot ID not found on EUW', missing: true, at: Date.now() };
    store.save();
  } catch { /* Riot down: the self-reported rank stays */ }
}

// ── My Application ───────────────────────────────────────────
function mineScreen(gid, c, uid, top) {
  const g = GAMES[c.game];
  const a = c.apps[uid];
  if (!a) {
    const dr = draftOf(c, uid);
    const rows = S.acceptsApplications(c) ? [U.buttons([[`to:app:${c.id}`, dr ? 'Continue My Application' : 'Apply', '📝', ButtonStyle.Success]])] : [];
    return U.screen(U.note(`📋 My Application · ${g.name}`, dr ? 'You have an unfinished application. Your progress is saved.' : `You haven't applied for **${c.name}**.`, 'quiet'), rows);
  }
  const st = S.stage(c, a);
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${st.dot} **${st.label}**`);
  const invs = S.invitesOf(c, uid).filter((x) => x.invite.status !== 'replaced');
  const team = c.announcement?.publishedAt ? S.teamOf(c, uid) : null;
  if (team) lines.push(`🎉 You're on **${team.name}** (${S.TRACKS[team.track]?.short} Team).${team.textId ? ` Your team channel: <#${team.textId}>` : ''}`);
  const fields = [
    { name: 'Player', value: [`**${g.ign(a.account)}** · ${g.links(a.account).map((l) => `[${l.label}](${l.url})`).join(' · ')}`, `Current: ${S.shortRank(a.current)} · Season peak: ${S.shortRank(a.peak)}`].join('\n') },
    { name: 'Preferences', value: `${S.TRACKS[a.track]?.emoji} ${S.TRACKS[a.track]?.label} · ${roleLabel(c.game, a.primary)} / ${roleLabel(c.game, a.secondary)}\n${S.COMMITMENT.find((x) => x.id === a.commitment)?.label ?? ''}`, inline: false },
    { name: 'Availability', value: `${(a.days ?? []).map((x) => S.DAYS.find((y) => y[0] === x)?.[1]).join(', ') || '—'}${a.sessionAvail?.length ? `\nTryout dates: ${a.sessionAvail.map((sid) => c.sessions[sid]).filter(Boolean).map((s) => `#${s.no} ${d(s.start)}`).join(', ')}` : ''}` },
  ];
  if (invs.length) {
    fields.push({ name: 'Tryout Sessions', value: invs.slice(0, 5).map(({ session: s, invite: v }) => `${Sessions().INVITE_LABEL[v.status] ?? v.status} · **Session #${s.no}** ${d(s.start, 'f')}${s.status === 'cancelled' ? ' (cancelled)' : ''}`).join('\n') });
  }
  if (a.updates?.length) fields.push({ name: 'Updates', value: a.updates.slice(-4).reverse().map((u) => `${d(u.at)} ${u.text}`).join('\n') });

  const open = S.acceptsApplications(c);
  const final = c.status === 'completed' || c.status === 'archived' || a.status === 'withdrawn';
  const inv = S.currentInvite(c, uid);
  const row1 = [];
  if (inv && !final && ['pending', 'reschedule'].includes(inv.invite.status) && inv.session.start > Date.now()) row1.push([`to:conf:${c.id}:${inv.session.id}`, 'Confirm Session', '✅', ButtonStyle.Success]);
  if (inv && !final && ['pending', 'confirmed'].includes(inv.invite.status) && inv.session.start > Date.now()) row1.push([`to:resched:${c.id}:${inv.session.id}`, 'Request Another Time', '🔁', ButtonStyle.Secondary]);
  const row2 = [];
  if (open && a.status !== 'withdrawn') row2.push([`to:edit:${c.id}`, 'Edit Application', '✏️', ButtonStyle.Primary]);
  if (!final) row2.push([`to:avail:${c.id}`, 'Update Availability', '🗓️', ButtonStyle.Secondary]);
  row2.push([`to:contact:${c.id}`, 'Contact Tryout Managers', '✉️', ButtonStyle.Secondary]);
  if (!final) row2.push([`to:withdraw:${c.id}`, 'Withdraw', null, ButtonStyle.Danger]);
  if (a.status === 'withdrawn' && open) row2.unshift([`to:app:${c.id}`, 'Apply Again', '📝', ButtonStyle.Success]);
  const e = U.card({ title: `📋 My Application · ${g.name}${c.test ? ' (TEST)' : ''}`, kind: st.id === 'placed' ? 'good' : 'info', lines, fields, note: `${c.name} · only you can see this` });
  return U.screen(e, [row1.length ? U.buttons(row1) : null, U.buttons(row2)]);
}

// ── FAQ ──────────────────────────────────────────────────────
function faqScreen(c) {
  const g = c ? GAMES[c.game] : null;
  const lines = [
    '**Do I need to be good to apply?** No. We have Competitive and Community Teams, and everyone who applies hears back.',
    '**What is the difference?** Competitive Teams train in a structured way and play organised competitions. Community Teams play organised team games with more flexible commitments. Both are real teams.',
    '**Can I apply for both?** Yes, pick *Open to Both*. If you aren\'t placed on a Competitive Team, we consider you for a Community Team.',
    '**Do I have to attend a tryout?** Competitive applicants are invited to a tryout session. Many Community applicants are placed without one.',
    '**When are tryouts?** We pick a session for you from the dates you can attend and send you an invitation. Confirm it in **My Application** (also if you missed the DM).',
    '**Can\'t make it?** Press *Request Another Time* and we\'ll find another slot.',
    '**When do I find out?** All teams are announced together. You also get a private message.',
    '**Membership:** to play on a team you need NTNUI membership and the NTNUI E-Sport kontingent.',
  ];
  if (c?.faq) lines.push('', U.fit(c.faq, 1200));
  return U.screen(U.note(`❔ Team Recruitment FAQ${g ? ` · ${g.name}` : ''}`, lines, 'info', 'Something else? Use Contact Tryout Managers.'));
}

// ── Buttons and forms ────────────────────────────────────────
async function onButton(i, parts) {
  const [, action, a1, a2] = parts;
  const gid = i.guildId;

  if (action === 'pick') return onButton(i, ['to', a1, i.values?.[0]]); // picked a game for apply / mine / contact
  if (action === 'apply' || action === 'app') {
    const r = resolve(i, a1, (c) => S.acceptsApplications(c));
    if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
    if (r.none) return U.sayNew(i, '📝 Team Recruitment', 'Applications aren\'t open right now. Keep an eye on the announcements!', 'quiet');
    if (r.pick) return pickScreen(i, r.pick, 'app', '📝 Apply');
    const c = r.c;
    if (!S.acceptsApplications(c)) return U.sayNew(i, '📝 Team Recruitment', `Applications for **${c.name}** are closed. You can still open **View My Application**.`, 'quiet');
    const existing = c.apps[i.user.id];
    if (existing && existing.status !== 'withdrawn' && action === 'apply') {
      return U.show(i, mineScreen(gid, c, i.user.id, 'You already applied. You can edit your application below.'), { fresh: true });
    }
    startDraft(gid, c, i.user);
    return U.show(i, hubScreen(gid, c, i.user.id), { fresh: action === 'apply' });
  }
  if (action === 'edit') {
    const c = S.campaign(gid, a1);
    if (!c || !c.apps[i.user.id]) return U.sayNew(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    if (!S.acceptsApplications(c)) return U.say(i, '✏️ Edit Application', 'Applications are closed, so the application can\'t be changed anymore. You can still **Update Availability**.', 'warn');
    startDraft(gid, c, i.user);
    return U.show(i, hubScreen(gid, c, i.user.id));
  }
  if (action === 'step') {
    const c = S.campaign(gid, a1);
    if (!c || !S.acceptsApplications(c)) return U.say(i, '📝 Application', 'Applications are closed.', 'quiet');
    const dr = startDraft(gid, c, i.user);
    return i.showModal(stepModal(c, dr, Number(a2)));
  }
  if (action === 'discard') {
    const c = S.campaign(gid, a1);
    if (c?.drafts?.[i.user.id]) { delete c.drafts[i.user.id]; store.save(); }
    return U.say(i, '📝 Application', c?.apps?.[i.user.id] && c.apps[i.user.id].status !== 'withdrawn' ? 'No changes were made to your application.' : 'Your draft is deleted.', 'quiet');
  }
  if (action === 'submit') {
    const c = S.campaign(gid, a1);
    if (!c || !S.acceptsApplications(c)) return U.say(i, '📝 Application', 'Applications are closed, so this can\'t be submitted anymore.', 'warn');
    const dr = draftOf(c, i.user.id);
    if (!dr || ![1, 2, 3].every((n) => dr.done?.includes(n))) return U.show(i, hubScreen(gid, c, i.user.id, 'Please finish all three steps first.'));
    const key = `${i.user.id}:${c.id}`;
    if (busy.has(key)) return U.say(i, '📝 Application', 'Already sending it…', 'quiet');
    busy.add(key);
    try {
      const { app, edited } = submit(gid, c, i.user, i.member);
      verifyRank(gid, c, app).catch(() => {});
      if (!edited && !c.test) logToManagers(i.client, gid, c, U.card({ title: `📝 New Application · ${GAMES[c.game].name}`, lines: [`<@${app.uid}> · ${S.TRACKS[app.track].label} · ${roleLabel(c.game, app.primary)} / ${roleLabel(c.game, app.secondary)}`, `Current ${S.shortRank(app.current)} · season peak ${S.shortRank(app.peak)}`], note: 'Review it in the Tryouts Panel → Applications' }), [], { uid: app.uid }).catch(() => {});
      refreshPanel(i.client, gid);
      require('./manage').refreshStaffPanel(i.client, gid);
      return U.show(i, mineScreen(gid, c, i.user.id, edited ? '✅ Your changes are saved.' : '✅ **Application submitted!** Tryout Managers will review it. Your invitations and updates show up here.'));
    } finally { busy.delete(key); }
  }
  if (action === 'mine') {
    const r = resolve(i, a1, (c) => Boolean(c.apps[i.user.id] || c.drafts?.[i.user.id]));
    if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
    if (r.none) return U.sayNew(i, '📋 My Application', 'You don\'t have an application in any running recruitment round.', 'quiet');
    if (r.pick) return pickScreen(i, r.pick, 'mine', '📋 My Application');
    return U.show(i, mineScreen(gid, r.c, i.user.id), { fresh: !i.message?.flags?.has?.(MessageFlags.Ephemeral) });
  }
  if (action === 'avail') {
    const c = S.campaign(gid, a1);
    const a = c?.apps?.[i.user.id];
    if (!a || a.status === 'withdrawn') return U.say(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    return i.showModal(stepModal(c, { days: a.days, commitment: a.commitment, sessionAvail: a.sessionAvail, extra: a.extra }, 3, { avail: true }));
  }
  if (action === 'faq') {
    const c = a1 ? S.campaign(gid, a1) : S.publicCampaigns(gid)[0] ?? null;
    return U.show(i, faqScreen(c), { fresh: true });
  }
  if (action === 'contact') {
    const r = resolve(i, a1, () => true);
    if (r.error) return U.sayNew(i, '⚠️ Hold up', r.error, 'bad');
    if (r.none) return U.sayNew(i, '✉️ Contact Tryout Managers', 'No recruitment is running right now. For other questions, open a ticket.', 'quiet');
    if (r.pick) return pickScreen(i, r.pick, 'contact', '✉️ Contact Tryout Managers');
    if (!S.managersChannel(gid, r.c)) return U.sayNew(i, '✉️ Contact Tryout Managers', 'Please open a ticket and the Tryout Managers will get back to you.', 'quiet');
    return i.showModal(U.modal(`to:m:contact:${r.c.id}`, 'Message the Tryout Managers', [U.textField('msg', 'Your message', { long: true, max: 1000, placeholder: 'Ask anything about the tryouts or your application' })]));
  }
  if (action === 'withdraw') {
    const c = S.campaign(gid, a1);
    if (!c?.apps?.[i.user.id]) return U.say(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    return U.say(i, '↩️ Withdraw Application?', 'Your application and any tryout invitations are cancelled. You can apply again while applications are open.', 'warn',
      [U.buttons([[`to:withdrawyes:${c.id}`, 'Withdraw', null, ButtonStyle.Danger], [`to:mine:${c.id}`, 'Keep It', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'withdrawyes') {
    const c = S.campaign(gid, a1);
    const a = c?.apps?.[i.user.id];
    if (!a) return U.say(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    withdraw(c, a, i.user.id, 'You withdrew your application.');
    store.save();
    refreshPanel(i.client, gid);
    require('./manage').refreshStaffPanel(i.client, gid);
    if (!c.test) logToManagers(i.client, gid, c, U.card({ title: '↩️ Application Withdrawn', kind: 'quiet', lines: [`<@${a.uid}> withdrew from **${c.name}**.`] }), [], { uid: a.uid }).catch(() => {});
    return U.show(i, mineScreen(gid, c, i.user.id, 'Your application is withdrawn.'));
  }
  if (action === 'conf' || action === 'resched') return Sessions().applicantAnswer(i, action, gid, a1, a2);
  if (action === 'reply') { // a manager answers a contact message
    const c = S.campaign(gid, a1);
    if (!S.canManageCampaign(i, c)) return U.sayNew(i, '⚠️ Hold up', 'Only Tryout Managers for this game can reply.', 'bad');
    return i.showModal(U.modal(`to:m:reply:${c.id}:${a2}`, 'Reply to the applicant', [U.textField('msg', 'Your reply', { long: true, max: 1000 })]));
  }
  return null;
}

function withdraw(c, a, by, why) {
  a.status = 'withdrawn';
  a.withdrawnAt = Date.now();
  S.addUpdate(a, why);
  for (const s of Object.values(c.sessions ?? {})) {
    const v = s.invites?.[a.uid];
    if (v && ['pending', 'confirmed', 'reschedule'].includes(v.status)) v.status = 'withdrawn';
  }
  S.history(c, by, `withdrew ${a.name}`);
}

async function onModal(i, parts) {
  const [, , kind, a1, a2] = parts; // to:m:<kind>:…
  const gid = i.guildId;
  if (kind === 'step') {
    const c = S.campaign(gid, a1);
    if (!c || !S.acceptsApplications(c)) return U.say(i, '📝 Application', 'Applications are closed.', 'quiet');
    const dr = startDraft(gid, c, i.user);
    const n = Number(a2);
    const err = readStep(i, c, dr, n);
    if (err) dr.done = (dr.done ?? []).filter((x) => x !== n);
    else if (!dr.done.includes(n)) dr.done.push(n);
    store.save();
    return U.show(i, hubScreen(gid, c, i.user.id, err));
  }
  if (kind === 'avail') {
    const c = S.campaign(gid, a1);
    const a = c?.apps?.[i.user.id];
    if (!a) return U.say(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    const tmp = {};
    const err = readStep(i, c, tmp, 3);
    if (err) return U.show(i, mineScreen(gid, c, i.user.id, `⚠️ ${err}`));
    Object.assign(a, { days: tmp.days, commitment: tmp.commitment, sessionAvail: tmp.sessionAvail, extra: tmp.extra || a.extra, updatedAt: Date.now() });
    S.addUpdate(a, 'You updated your availability.');
    store.save();
    return U.show(i, mineScreen(gid, c, i.user.id, '✅ Availability updated.'));
  }
  if (kind === 'contact') {
    const c = S.campaign(gid, a1);
    const msg = U.text(i, 'msg');
    if (!c || !msg) return U.sayNew(i, '⚠️ Hold up', 'Nothing to send.', 'bad');
    const sent = await logToManagers(i.client, gid, c, U.card({ title: `✉️ Message From an Applicant${c.test ? ' (TEST)' : ''}`, lines: [`From <@${i.user.id}> about **${c.name}**:`, '', U.fit(msg, 1500)] }),
      [U.buttons([[`to:reply:${c.id}:${i.user.id}`, 'Reply', '↩️', ButtonStyle.Primary]])], { uid: i.user.id }).catch(() => null);
    const a = c.apps[i.user.id];
    if (a && sent) { S.addUpdate(a, 'You sent a message to the Tryout Managers.'); store.save(); }
    return U.sayNew(i, '✉️ Message Sent', sent ? 'The Tryout Managers got your message. Their reply comes as a DM and in **My Application**.' : 'I couldn\'t deliver it. Please open a ticket instead.', sent ? 'good' : 'bad');
  }
  if (kind === 'reply') {
    const c = S.campaign(gid, a1);
    if (!S.canManageCampaign(i, c)) return U.sayNew(i, '⚠️ Hold up', 'Only Tryout Managers for this game can reply.', 'bad');
    const msg = U.text(i, 'msg');
    const a = c.apps[a2];
    const dm = await dmUser(i.client, a2, { embeds: [U.card({ title: `✉️ Tryout Managers · ${GAMES[c.game].name}`, lines: [U.fit(msg, 1800)], note: `${c.name} · reply with Contact Tryout Managers on the recruitment panel` })] });
    if (a) { S.addUpdate(a, `Tryout Managers: ${U.fit(msg, 220)}`); store.save(); }
    return U.sayNew(i, '↩️ Reply Sent', dm === 'sent' ? `Sent to <@${a2}> as a DM${a ? ' and added to their My Application' : ''}.` : `Their DMs are closed${a ? ', so it is shown in their **My Application** instead' : ''}.`, dm === 'sent' ? 'good' : 'warn');
  }
  if (kind === 'rs' || kind === 'dmrs') return Sessions().onRescheduleModal(i, parts);
  return null;
}

/** Post to the managers' channel (Tryouts Setup → channel). Returns the message or null. */
async function logToManagers(client, gid, c, embed, components = [], { uid = null } = {}) {
  const id = S.managersChannel(gid, c); // that game's own channel when one is set, so other games' managers don't see it
  if (!id || !client) return null;
  const ch = await client.channels.fetch(id).catch(() => null);
  const msg = ch?.send ? await ch.send({ embeds: [embed], components, allowedMentions: { parse: [] } }).catch(() => null) : null;
  if (msg && uid) { require('./privacy').trackStaffMessage(c, { id: msg.id, channelId: msg.channelId ?? ch.id }, uid); store.save(); } // deleted with the personal data later
  return msg;
}

/** DM someone. → 'sent' · 'failed' · 'test' (test applicants never get DMs). */
async function dmUser(client, uid, payload) {
  if (S.isFake(uid)) return 'test';
  const u = await client?.users?.fetch(uid).catch(() => null);
  if (!u?.send) return 'failed';
  return (await u.send({ allowedMentions: { parse: [] }, ...payload }).then(() => true).catch(() => false)) ? 'sent' : 'failed';
}

module.exports = { panelMessage, refreshPanel, mineScreen, hubScreen, faqScreen, onButton, onModal, submit, startDraft, readStep, withdraw, logToManagers, dmUser, stepModal, campaignBlock };
