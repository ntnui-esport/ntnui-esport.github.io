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
const { RECRUIT_BANNER, bannerFor } = require('../../util/brand');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');
const L = require('./lifecycle');
const Svc = require('./service');

const Sessions = () => require('./sessions');
const IHCore = () => require('../inhouse/core');


// ── Public panel ─────────────────────────────────────────────
const d = (ms, f = 'D') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : null);
/** One game, compact: its name, then one line with where applications stand, the tryout time and the announcement. */
function campaignBlock(c, { withName = true } = {}) {
  const g = GAMES[c.game];
  const open = S.acceptsApplications(c);
  const times = c.status === 'completed' ? [] : S.tryoutTimes(c);
  const bits = [];
  if (c.status === 'completed') bits.push(`🏁 Teams announced${c.announcement?.publishedAt ? ` ${d(c.announcement.publishedAt)}` : ''}. Thank you to everyone who applied!`);
  else if (open) bits.push(`🟢 Apply by ${c.deadline ? `${d(c.deadline, 'f')} (${d(c.deadline, 'R')})` : 'the deadline'}`);
  else if (c.status === 'open' && c.opensAt && Date.now() < c.opensAt) bits.push(`⚪ Applications open ${d(c.opensAt, 'f')}`);
  else bits.push('🟡 Applications closed');
  if (times.length) bits.push(`📅 Tryout ${times.slice(0, 3).map((t) => `${t.live ? '🔴 ' : ''}${d(t.start, 'f')}`).join(' · ')}${times.length > 3 ? ` +${times.length - 3}` : ''}`);
  return `### ${g.logo()} ${g.name}${withName ? ` · ${c.name}` : ''}\n${bits.join('\n')}`;
}

/** Things every round shares (tracks, requirements, announcement day) are said once, under the games. */
function sharedBlock(list) {
  const live = list.filter((c) => c.status !== 'completed');
  if (!live.length) return null;
  const tracks = ['competitive', 'community'].filter((t) => live.some((c) => c.tracks.includes(t)));
  const lines = tracks.map((t) => `${S.TRACKS[t].emoji} **${S.TRACKS[t].label}**: ${S.TRACKS[t].blurb}`);
  if (tracks.length > 1) lines.push('-# Apply for one track or both. Community applicants may be placed without a tryout.');
  const ann = [...new Set(live.map((c) => c.announceAt).filter(Boolean))];
  if (ann.length === 1) lines.push(`📣 **Teams announced:** ${d(ann[0])}`);
  const req = live.map((c) => c.requirements).filter(Boolean);
  const common = req.sort((x, y) => req.filter((r) => r === y).length - req.filter((r) => r === x).length)[0];
  if (common) lines.push(`**Requirements:** ${U.fit(common, 300)}`);
  return lines.join('\n');
}

function panelMessage(gid, { only = null } = {}) {
  const { ORDER } = require('./games');
  const list = only ? [only] : S.publicCampaigns(gid).sort((x, y) => ORDER.indexOf(x.game) - ORDER.indexOf(y.game) || (y.createdAt ?? 0) - (x.createdAt ?? 0)).slice(0, 10);
  const names = [...new Set(list.map((x) => x.name))];
  const sameName = names.length === 1;
  const sep = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
  const c = new ContainerBuilder().setAccentColor(colors.primary)
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(only ? bannerFor(`recruit-${only.game}`) : (bannerFor('recruitment') ?? RECRUIT_BANNER))))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# Team Recruitment${sameName ? ` · ${names[0]}` : ''}${only?.test ? ' (TEST PREVIEW)' : ''}\nJoin an NTNUI E-Sport team. With Competitive and Community Teams, we'll try to find a place for every rank.`));
  if (!list.length) {
    c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent('No recruitment is running right now. New rounds are announced here and in the announcements channel.'));
  }
  let used = 900; // header, shared texts, contact line and buttons
  let hidden = 0;
  const blocks = [];
  for (const camp of list) {
    const block = campaignBlock(camp, { withName: !sameName });
    if (used + block.length > 3800) { hidden++; continue; } // Discord allows 4000 characters of text per message
    used += block.length;
    blocks.push(block);
  }
  if (blocks.length) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(blocks.join('\n')));
  if (hidden) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# +${hidden} more recruitment round${hidden > 1 ? 's' : ''}: see the Tryouts page on the website.`));
  const shared = sharedBlock(list);
  if (shared) c.addSeparatorComponents(sep()).addTextDisplayComponents(new TextDisplayBuilder().setContent(shared));
  const contact = list.map((x) => x.contact).find(Boolean);
  if (contact) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Questions? ${U.fit(contact, 300)}`));
  const suffix = only ? `:${only.id}` : '';
  // One Apply button per game (in game order), so nobody has to pick their game in a second step
  const applyBtns = list.filter((x) => x.status !== 'completed').map((x) => new ButtonBuilder().setCustomId(`to:apply:${x.id}`)
    .setLabel(`Apply: ${list.filter((y) => y.game === x.game).length > 1 ? `${GAMES[x.game].short} ${U.fit(x.name, 20)}` : GAMES[x.game].short}`)
    .setEmoji(GAMES[x.game].logo()).setStyle(ButtonStyle.Success).setDisabled(!S.acceptsApplications(x)));
  c.addSeparatorComponents(sep());
  for (let k = 0; k < applyBtns.length && k < 10; k += 5) c.addActionRowComponents(new ActionRowBuilder().addComponents(applyBtns.slice(k, k + 5)));
  c.addActionRowComponents(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`to:mine${suffix}`).setLabel('View My Application').setEmoji('📋').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`to:faq${suffix}`).setLabel('FAQ').setEmoji('❔').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`to:contact${suffix}`).setLabel('Contact Tryout Managers').setEmoji('✉️').setStyle(ButtonStyle.Secondary),
  ));
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

let refreshTimer = null;
/** Update the posted public panel (never posts a new one). Bundles many changes into one edit. */
function refreshPanel(client, gid, now = false) {
  const run = () => require('../../util/lock').withLock(`panel:${gid}:recruit`, async () => {
    const p = S.rec(gid).panel;
    if (!p?.messageId || !client) return;
    const Dc = require('../../util/dc');
    const oc = await Dc.fetchChannel(client, p.channelId);
    if (!oc.channel) { if (oc.error !== 'temporary') { p.broken = { at: Date.now(), reason: oc.error === 'gone' ? 'channel deleted' : 'no access to the channel' }; store.save(); } return; }
    try { await oc.channel.messages.edit(p.messageId, panelMessage(gid)); p.updatedAt = Date.now(); delete p.broken; } catch (err) {
      if (Dc.kind(err) !== 'temporary') p.broken = { at: Date.now(), reason: Dc.isGone(err) ? 'message deleted' : Dc.isDenied(err) ? 'no permission to edit it' : 'can\'t be edited (post it again)' };
    }
    store.save();
  });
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
const startDraft = Svc.startDraft;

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
    fields.push(U.selectField('sessions', 'Can you attend the tryout?', sessions.map((s) => ({ label: `Session #${s.no} · ${Sessions().fmtDate(s.start)}`, value: s.id })),
      { selected: dr.sessionAvail ?? [], required: false, max: sessions.length, hint: 'The tryout time is fixed. Tick it if you can make it; if not, tell us below' }));
  }
  fields.push(U.textField('extra', 'Anything else we should know? (optional)', { required: false, max: 300, long: true, value: dr.extra }));
  return U.modal(id, `${g.short} application · ${avail ? 'Update Availability' : '3/3 Availability'}`, fields);
}

/** Read one Discord form into plain values and let the shared service check and save it. Returns an error text or null. */
function readStep(i, c, dr, n) {
  const g = GAMES[c.game];
  if (n === 1) {
    const account = {};
    for (const f of g.account) if (f.id !== 'current' && f.id !== 'peak') account[f.id] = U.text(i, f.id);
    return Svc.applyStep(c, dr, 1, { account, current: U.text(i, 'current'), peak: U.text(i, 'peak') });
  }
  if (n === 2) return Svc.applyStep(c, dr, 2, { track: c.tracks.length > 1 ? U.picks(i, 'track')[0] : c.tracks[0], primary: U.picks(i, 'primary')[0], secondary: U.picks(i, 'secondary')[0], experience: U.text(i, 'experience') });
  return Svc.applyStep(c, dr, 3, { days: U.picks(i, 'days'), commitment: U.picks(i, 'commitment')[0] ?? dr.commitment, sessionAvail: U.picks(i, 'sessions'), extra: U.text(i, 'extra') });
}
/** Discord form → the three steps' plain values (the same shape the website sends). */
function stepInput(i, c, n) {
  const tmp = {};
  readStep(i, c, tmp, n);
  return n === 1 ? { account: tmp.account, current: tmp.current, peak: tmp.peak } : tmp;
}

const nextStep = (dr) => [1, 2, 3].find((n) => !dr?.done?.includes(n)) ?? null;
/**
 * Between two forms (Discord can't open a form straight from another form): one short line and one button that
 * opens the next form, so applying feels like the inhouse registration. With a problem, the button reopens that step.
 */
function nextScreen(gid, c, uid, n, problem) {
  const g = GAMES[c.game];
  const dr = draftOf(c, uid) ?? { done: [] };
  const bar = [1, 2, 3].map((k) => `${dr.done?.includes(k) ? '✅' : k === n ? '▶️' : '▫️'} ${STEPS[k]}`).join('\n');
  const lines = problem ? [`⚠️ ${problem}`, '', bar] : [`**Step ${n - 1} of 3 saved.** Next: **${STEPS[n]}**.`, '', bar];
  return U.screen(U.note(`📝 ${g.name}${c.test ? ' (TEST)' : ''} · Application`, lines, problem ? 'warn' : 'info', 'Your progress is saved. You can come back to it with Apply.'),
    [U.buttons([[`to:step:${c.id}:${n}`, problem ? `Fix ${STEPS[n]}` : `Continue: ${n === 2 ? 'Team & Roles' : STEPS[n]}`, '➡️', ButtonStyle.Success], [`to:discard:${c.id}`, 'Discard', null, ButtonStyle.Secondary]])]);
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

/** Turn a finished draft into the application, without checks or notifications (tests and internal use). */
const submit = (gid, c, user, member) => Svc.commitApplication(gid, c, user, member?.displayName ?? user.globalName ?? user.username);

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
  return app.verified ?? null;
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
  const st = S.applicantStage(c, a); // never internal marks (reviewed, direct pick, recommendations, drafts)
  const lines = [];
  if (top) lines.push(top, '');
  lines.push(`${st.dot} **${st.label}**`);
  if (a.status !== 'withdrawn' && !c.test && siteUrl()) lines.push(`-# Also on the website: [My Application](${siteUrl()}#my-application)`);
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

  const inv = S.currentInvite(c, uid);
  const row1 = [];
  if (inv && !L.canAnswerInvite(c, inv.session, uid, 'confirm')) row1.push([`to:conf:${c.id}:${inv.session.id}`, inv.invite.reconfirm ? 'Confirm the New Time' : 'Confirm Session', '✅', ButtonStyle.Success]);
  if (inv && ['pending', 'confirmed'].includes(inv.invite.status) && !L.canAnswerInvite(c, inv.session, uid, 'reschedule')) row1.push([`to:resched:${c.id}:${inv.session.id}`, 'Can\'t Make It', '🔁', ButtonStyle.Secondary]);
  const row2 = [];
  if (!L.canEditApplication(c, a)) row2.push([`to:edit:${c.id}`, 'Edit Application', '✏️', ButtonStyle.Primary]);
  if (!L.canUpdateAvailability(c, a)) row2.push([`to:avail:${c.id}`, 'Update Availability', '🗓️', ButtonStyle.Secondary]);
  if (!L.canContact(c)) row2.push([`to:contact:${c.id}`, 'Contact Tryout Managers', '✉️', ButtonStyle.Secondary]);
  if (!L.canWithdraw(c, a)) row2.push([`to:withdraw:${c.id}`, 'Withdraw', null, ButtonStyle.Danger]);
  if (a.status === 'withdrawn' && !L.canApply(c)) row2.unshift([`to:app:${c.id}`, 'Apply Again', '📝', ButtonStyle.Success]);
  const e = U.card({ title: `📋 My Application · ${g.name}${c.test ? ' (TEST)' : ''}`, kind: st.id === 'placed' ? 'good' : 'info', lines, fields, note: `${c.name} · only you can see this` });
  return U.screen(e, [row1.length ? U.buttons(row1) : null, row2.length ? U.buttons(row2) : null]);
}
/** The website's Tryouts page, when it is set up (bot.env RECRUIT_SITE_URL). */
const siteUrl = () => (process.env.RECRUIT_SITE_URL || '').replace(/[#?].*$/, '') || null;

// ── FAQ ──────────────────────────────────────────────────────
function faqScreen(c) {
  const g = c ? GAMES[c.game] : null;
  const lines = S.FAQ.flatMap((x, k) => [...(k ? [''] : []), `**${x.q}**`, x.a]);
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
    const existingApp = c.apps[i.user.id];
    const blocked = L.canApply(c, { editing: Boolean(existingApp && existingApp.status !== 'withdrawn') });
    if (blocked) return U.sayNew(i, '📝 Team Recruitment', `${blocked.reason} You can still open **View My Application**.`, 'quiet');
    const existing = c.apps[i.user.id];
    if (existing && existing.status !== 'withdrawn' && action === 'apply') {
      return U.show(i, mineScreen(gid, c, i.user.id, 'You already applied. You can edit your application below.'), { fresh: true });
    }
    const dr = startDraft(gid, c, i.user);
    // like the inhouse registration: the form opens straight away, one step after another
    const next = nextStep(dr);
    if (next && !dr.editing) return i.showModal(stepModal(c, dr, next));
    return U.show(i, hubScreen(gid, c, i.user.id), { fresh: action === 'apply' });
  }
  if (action === 'edit') {
    const c = S.campaign(gid, a1);
    if (!c || !c.apps[i.user.id]) return U.sayNew(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    const blocked = L.canEditApplication(c, c.apps[i.user.id]);
    if (blocked) return U.say(i, '✏️ Edit Application', blocked.reason, 'warn');
    startDraft(gid, c, i.user);
    return U.show(i, hubScreen(gid, c, i.user.id));
  }
  if (action === 'step') {
    const c = S.campaign(gid, a1);
    const blocked = L.canApply(c, { editing: Boolean(c?.apps?.[i.user.id] && c.apps[i.user.id].status !== 'withdrawn') });
    if (blocked) return U.say(i, '📝 Application', blocked.reason, 'quiet');
    const dr = startDraft(gid, c, i.user);
    return i.showModal(stepModal(c, dr, Number(a2)));
  }
  if (action === 'discard') {
    const c = S.campaign(gid, a1);
    Svc.discardDraft(c, i.user.id);
    return U.say(i, '📝 Application', c?.apps?.[i.user.id] && c.apps[i.user.id].status !== 'withdrawn' ? 'No changes were made to your application.' : 'Your draft is deleted.', 'quiet');
  }
  if (action === 'submit') {
    const c = S.campaign(gid, a1);
    const res = await Svc.submitApplication({ client: i.client, gid, c, user: i.user, displayName: i.member?.displayName, source: 'discord' });
    if (res.error) {
      if (res.code === 'invalid' && c?.drafts?.[i.user.id]) return U.show(i, hubScreen(gid, c, i.user.id, res.error));
      return U.say(i, '📝 Application', res.error, res.code === 'busy' ? 'quiet' : 'warn');
    }
    return U.show(i, mineScreen(gid, c, i.user.id, res.edited ? '✅ Your changes are saved.' : '✅ **Application submitted!** Tryout Managers will review it. Your invitations and updates show up here.'));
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
    const blocked = L.canUpdateAvailability(c, a);
    if (blocked) return U.say(i, '⚠️ Hold up', blocked.reason, 'bad');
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
    const blocked = L.canWithdraw(c, c?.apps?.[i.user.id]);
    if (blocked) return U.say(i, '⚠️ Hold up', blocked.reason, 'bad');
    return U.say(i, '↩️ Withdraw Application?', 'Your application and any tryout invitations are cancelled. You can apply again while applications are open.', 'warn',
      [U.buttons([[`to:withdrawyes:${c.id}`, 'Withdraw', null, ButtonStyle.Danger], [`to:mine:${c.id}`, 'Keep It', null, ButtonStyle.Secondary]])]);
  }
  if (action === 'withdrawyes') {
    const c = S.campaign(gid, a1);
    const res = await Svc.withdraw({ client: i.client, gid, c, user: i.user, source: 'discord' });
    if (res.error) return c?.apps?.[i.user.id] ? U.show(i, mineScreen(gid, c, i.user.id, `⚠️ ${res.error}`)) : U.say(i, '⚠️ Hold up', res.error, 'bad');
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

/** The data part of a withdrawal (kept for older callers and tests). */
const withdraw = (c, a, by, why) => { Svc.markWithdrawn(c, a, by, why); };

async function onModal(i, parts) {
  const [, , kind, a1, a2] = parts; // to:m:<kind>:…
  const gid = i.guildId;
  if (kind === 'step') {
    const c = S.campaign(gid, a1);
    const n = Number(a2);
    const res = Svc.saveStep(gid, c, i.user, n, c ? stepInput(i, c, n) : {});
    if (res.error) return U.say(i, '📝 Application', res.error, 'quiet');
    const dr = draftOf(c, i.user.id);
    if (res.stepError) return U.show(i, nextScreen(gid, c, i.user.id, n, res.stepError), { fresh: !i.message });
    const next = dr && !dr.editing ? nextStep(dr) : null;
    if (next) return U.show(i, nextScreen(gid, c, i.user.id, next), { fresh: !i.message });
    return U.show(i, hubScreen(gid, c, i.user.id), { fresh: !i.message });
  }
  if (kind === 'avail') {
    const c = S.campaign(gid, a1);
    if (!c?.apps?.[i.user.id]) return U.say(i, '⚠️ Hold up', 'I can\'t find your application.', 'bad');
    const res = await Svc.updateAvailability({ client: i.client, gid, c, user: i.user, source: 'discord' }, stepInput(i, c, 3));
    return U.show(i, mineScreen(gid, c, i.user.id, res.error ? `⚠️ ${res.error}` : '✅ Availability updated.'));
  }
  if (kind === 'contact') {
    const c = S.campaign(gid, a1);
    const res = await Svc.contactManagers({ client: i.client, gid, c, user: i.user, source: 'discord' }, U.text(i, 'msg'));
    if (res.error && res.code !== 'closed') return U.sayNew(i, '⚠️ Hold up', res.error, 'bad');
    return U.sayNew(i, '✉️ Message Sent', res.ok ? 'The Tryout Managers got your message. Their reply comes as a DM and in **My Application**.' : res.error, res.ok ? 'good' : 'bad');
  }
  if (kind === 'reply') {
    const c = S.campaign(gid, a1);
    if (!S.canManageCampaign(i, c)) return U.sayNew(i, '⚠️ Hold up', 'Only Tryout Managers for this game can reply.', 'bad');
    const msg = U.text(i, 'msg');
    const a = c.apps[a2];
    const dm = await dmUser(i.client, a2, { embeds: [U.card({ title: `✉️ Tryout Managers · ${GAMES[c.game].name}`, lines: [U.fit(msg, 1800)], note: `${c.name} · reply with Contact Tryout Managers on the recruitment panel` })] }, c);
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

/**
 * DM someone. → 'sent' · 'failed' · 'test'. Fake applicants never get DMs, and nobody does from a TEST round unless
 * "Real Discord interactions" was explicitly turned on for it (pass the round as c).
 */
async function dmUser(client, uid, payload, c = null) {
  if (!S.reachable(c, uid)) return 'test';
  const u = await client?.users?.fetch(uid).catch(() => null);
  if (!u?.send) return 'failed';
  return (await u.send({ allowedMentions: { parse: [] }, ...payload }).then(() => true).catch(() => false)) ? 'sent' : 'failed';
}

module.exports = { panelMessage, refreshPanel, mineScreen, hubScreen, faqScreen, onButton, onModal, submit, startDraft, readStep, stepInput, withdraw, verifyRank, logToManagers, dmUser, stepModal, campaignBlock, siteUrl };
