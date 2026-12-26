/* NTNUI E-Sport · Tryout Manager dashboard · Announcement
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ════════════════════════ ANNOUNCEMENT (Recruitment Admins) ════════════════════════
function viewAnnouncement(s) {
  if (!isAdmin()) return emptyState({ ic: 'lock', title: 'For Recruitment Admins', text: 'The publication workspace is for Recruitment Admins and the board.' });
  const A = st.ann;
  if (!A) { loadAnnouncement(); return loadingState('Loading the announcement…'); }
  if (A.error) return errorState(A.error, () => { st.ann = null; loadAnnouncement(); });
  const p = s.publication;
  const published = Boolean(s.round.publishedAt);
  const tab = st.q.tab ?? (published ? 'onboarding' : 'prepare');
  const tabs = h('div', { class: 'seg', role: 'tablist', style: 'margin-bottom:12px' }, [['prepare', published ? 'Announcement' : 'Prepare & publish'], ['onboarding', 'Onboarding']].map(([k, l]) => h('button', { role: 'tab', class: tab === k ? 'on' : null, 'aria-selected': String(tab === k), disabled: k === 'onboarding' && !published, title: k === 'onboarding' && !published ? 'Opens once the teams are announced' : null, onclick: () => go('announcement', null, { tab: k }) }, l)));
  if (tab === 'onboarding' && published) return h('div', null, h('div', { class: 'head' }, h('h1', null, 'Announcement'), h('span', { class: 'pill good' }, `Published ${when(s.round.publishedAt)}`)), tabs, onboarding(s));
  const blocks = A.issues.filter((x) => x.level === 'block');
  const ki = 'ann-intro'; const ko = 'ann-outro'; const kc = 'ann-confirm';
  if (!(ki in st.ui.drafts)) st.ui.drafts[ki] = A.intro;
  if (!(ko in st.ui.drafts)) st.ui.drafts[ko] = A.outro;
  const textChanged = draft(ki) !== A.intro || draft(ko) !== A.outro;
  const CH = { linked: ['existing', 'cool'], prepared: ['ready', 'good'], new: ['created on publish', ''] };
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Announcement'), published ? h('span', { class: 'pill good' }, `Published ${when(s.round.publishedAt)}`) : p?.running ? h('span', { class: 'pill warn' }, 'Publishing…') : p && s.publication.interrupted ? h('span', { class: 'pill bad' }, 'Interrupted') : h('span', { class: 'pill' }, 'Not published'), h('div', { class: 'grow' }),
      !published ? h('button', { class: 'btn', w: true, onclick: async () => { const r = await act('pub.preflight', {}, { quiet: true }); if (r && !r.failed) { st.ui.preflight = r; render(); toast(r.ok ? 'Pre-flight check passed.' : 'Pre-flight found problems.', r.ok ? 'good' : 'warn'); } } }, ib('shield', 'Run pre-flight check')) : null),
    tabs,
    !published ? reviewSummary(s, A, textChanged) : null,
    p && (p.running || p.interrupted || p.errors.length || p.log.length) ? h('div', { class: 'card', style: 'margin-bottom:12px' }, h('div', { class: 'ch' }, h('h2', null, 'Progress'), h('span', { class: 'pill' }, p.stage ?? p.status), h('div', { class: 'grow' }),
      p.interrupted && !p.running ? h('button', { class: 'btn pri sm', w: true, onclick: () => act('pub.resume', {}, { ok: 'Publishing resumed.' }) }, 'Resume publishing') : null,
      p.interrupted && !p.running && !published ? h('button', { class: 'btn sm danger', w: true, onclick: async () => { if (await confirmBox('Stop publishing?', 'Nothing more is posted. Channels and roles already prepared stay hidden until you publish again.', { yes: 'Stop', danger: true })) await act('pub.stop', {}, { ok: 'Stopped.' }); } }, 'Stop') : null),
    p.errors.length ? h('div', { class: 'warns' }, p.errors.map((e) => h('div', { class: 'block' }, e))) : null,
    p.warnings.length ? h('div', { class: 'warns' }, p.warnings.map((e) => h('div', { class: 'warn' }, e))) : null,
    h('div', { class: 'timeline', style: 'margin-top:8px;max-height:180px;overflow:auto' }, p.log.map((l) => h('div', { class: 'ev' }, typeof l === 'string' ? l : [h('span', { class: 'dim' }, `${clock(l.at)} `), l.text])))) : null,
    s.unresolved.length ? h('div', { class: 'card warnb', style: 'margin-bottom:12px' }, h('div', { class: 'ch' }, h('h2', null, `Team roles still to sort out (${s.unresolved.length})`), h('div', { class: 'grow' }), h('button', { class: 'btn sm', w: true, onclick: () => act('pub.resume', {}, { ok: 'Retried.' }) }, 'Retry all')),
      h('div', { class: 'list' }, s.unresolved.map((x) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, h('b', null, nameOf(x.uid)), ` · ${s.teamMap[x.tid]?.name ?? ''} · ${x.why}`, x.detail ? h('span', { class: 'dim' }, ` (${x.detail})`) : null),
        h('button', { class: 'btn sm', onclick: () => act('pub.resume', { only: x.tid }, { ok: 'Retried.' }) }, 'Retry'), h('button', { class: 'btn sm ghost', onclick: () => act('pub.dismiss', { tid: x.tid, uid: x.uid }, { ok: 'Dismissed.' }) }, 'Dismiss'))))) : null,
    h('div', { class: 'grid g2' },
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Before announcing'), h('div', { class: 'list' }, A.checklist.map((x) => h('div', { class: 'it small' }, h('span', { class: x.ok ? 'good' : 'warnc' }, icon(x.ok ? 'check' : 'alert')), h('div', { class: 'grow' }, x.text, x.hint && !x.ok ? h('div', { class: 'dim tiny' }, x.hint) : null)))),
          A.issues.length ? h('div', { class: 'issues small', style: 'margin-top:8px' }, A.issues.map((x) => h('div', { class: x.level }, icon(x.level === 'block' ? 'x' : 'alert'), ` ${x.text}`))) : null,
          st.ui.preflight ? h('div', { style: 'margin-top:8px' }, h('h3', null, 'Pre-flight'), st.ui.preflight.errors.length || st.ui.preflight.warnings.length ? h('div', { class: 'warns' }, st.ui.preflight.errors.map((e) => h('div', { class: 'block' }, e)), st.ui.preflight.warnings.map((e) => h('div', { class: 'warn' }, e))) : h('div', { class: 'good small' }, icon('check'), ' Permissions, channels and roles look fine.')) : null),
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Discord channels and roles'),
          h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `Announcement channel: ${A.setup.announceChannel ? 'set' : 'NOT SET (Admin → Discord setup)'} · Team voice category: ${A.setup.teamVoiceCategory ? 'set' : 'not set (voice goes in each team\'s category)'}`),
          A.setup.channels.length ? h('div', { style: 'overflow:auto' }, h('table', { class: 't' }, h('thead', null, h('tr', null, ['Team', 'Category', 'Chat', 'Voice', 'Role'].map((x) => h('th', { class: 'nosort' }, x)))),
            h('tbody', null, A.setup.channels.map((x) => h('tr', { style: 'cursor:default' }, h('td', null, h('div', { class: 'nm' }, x.name), h('div', { class: 'sub' }, `#${x.channelName}`)), ['category', 'text', 'voice', 'role'].map((k) => h('td', null, h('span', { class: ['pill', CH[x[k]]?.[1]] }, CH[x[k]]?.[0] ?? x[k])))))))) : h('div', { class: 'muted small' }, 'No teams yet.'),
          h('p', { class: 'dim tiny' }, 'Each team gets its own private category with a chat, a voice channel and a role. Nothing is deleted or moved for teams announced earlier.')),
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'What applicants get'),
          [['placed', 'Placed on a team'], ['pending', 'Decision pending'], ['notplaced', 'Not placed']].map(([k, l]) => h('div', { style: 'margin-bottom:10px' }, h('h3', null, `${l} (${A.results[k].count})`), h('div', { class: 'note small', style: 'white-space:pre-wrap' }, A.results[k].text))))),
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Public announcement'),
          !published ? h('div', { style: 'display:grid;gap:8px;margin-bottom:10px' }, h('label', { class: 'f' }, h('span', null, 'Intro'), field(ki, { multiline: true, maxlength: 1200, rows: 3, disabled: s.round.rostersLocked })), h('label', { class: 'f' }, h('span', null, 'Closing text'), field(ko, { multiline: true, maxlength: 1000, rows: 2, disabled: s.round.rostersLocked })),
            h('div', { class: 'toolbar' }, h('button', { class: 'btn sm', w: true, disabled: !textChanged, onclick: async () => { const r = await act('team.text', { intro: draft(ki), outro: draft(ko) }, { ok: 'Text saved.' }); if (r && !r.failed) { clearDraft(ki, ko); st.annRev = null; } } }, 'Save text'), textChanged ? [h('span', { class: 'warnc small' }, 'Not saved'), h('button', { class: 'btn sm ghost', onclick: () => { clearDraft(ki, ko); render(); } }, 'Undo changes')] : s.round.textSavedAt ? h('span', { class: 'dim small' }, `Saved ${ago(s.round.textSavedAt)}`) : null)) : null,
          h('div', { class: 'dpreview' }, h('div', { class: 'dph' }, h('img', { src: '/logo.png', alt: '' }), h('b', null, 'NTNUI E-Sport'), h('span', { class: 'pill sm' }, 'BOT'), h('span', { class: 'dim tiny' }, 'Preview: how it looks in Discord')),
            h('div', { class: 'emb' }, h('div', { class: 'et' }, A.title), h('div', { class: 'small pre', style: 'margin-bottom:8px' }, draft(ki) || A.intro),
              h('div', { class: 'eteams' }, A.teams.map((t) => h('div', { class: 'eteam' }, h('div', { class: 'etn' }, icon(t.track === 'competitive' ? 'trophy' : 'handshake'), ` ${t.name}`), t.starters.map((m) => h('div', { class: 'small' }, roleIcon(s.round.game, m.role, 14), `${m.role ? ` ${roleLabel(m.role)} · ` : ''}${nameOf(m.uid)}${m.captain ? ' (C)' : ''}`)), t.subs.length ? h('div', { class: 'small dim' }, `Subs: ${t.subs.map((m) => nameOf(m.uid)).join(', ')}`) : null))),
              h('div', { class: 'small pre' }, draft(ko) || A.outro)))),
        !published ? h('div', { class: 'card', style: 'border-color:rgba(224,90,208,.45)' }, h('h2', { style: 'margin-bottom:6px' }, 'Publish the teams'),
          h('p', { class: 'small muted' }, 'This posts the announcement, creates or reveals each team\'s category, chat, voice and role, gives players their roles and sends every applicant their result. It can\'t be undone.'),
          blocks.length && !p?.interrupted ? h('p', { class: 'badc small' }, `Fix the ${blocks.length} blocking problem${blocks.length > 1 ? 's' : ''} first.`) : null,
          textChanged ? h('p', { class: 'warnc small' }, 'Save the announcement text first: unsaved changes aren\'t published.') : null,
          h('label', { class: 'f' }, h('span', null, `Type the round name "${s.round.name}" to confirm`), field(kc, { autocomplete: 'off' })),
          h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('button', { class: 'btn pri', w: true, disabled: (blocks.length && !p?.interrupted) || p?.running || textChanged || draft(kc).trim().toLowerCase() !== s.round.name.trim().toLowerCase() || s.discord === false,
            onclick: async () => { const r = await act('pub.publish', { confirmName: draft(kc) }, { ok: (x) => (x.result?.ok ? 'Teams published.' : `Publishing stopped: ${(x.result?.errors ?? []).join(' · ') || 'see Progress'}`) }); if (r && !r.failed) clearDraft(kc); } }, ib('announce', 'Publish teams')),
          s.discord === false ? h('span', { class: 'badc small' }, 'The bot isn\'t connected to Discord.') : null)) : null)));
}

/** Final review before publishing: what is ready and what isn't, in one place. */
function reviewSummary(s, A, textChanged) {
  const teams = s.teams;
  const complete = teams.filter((t) => t.members.filter((m) => !m.sub).length >= s.game.teamSize && !t.issues.some((x) => x.level === 'block'));
  const warned = teams.filter((t) => t.issues.some((x) => x.level === 'warn'));
  const approved = teams.filter((t) => t.approved);
  const unplaced = s.apps.filter((a) => a.status !== 'withdrawn' && !a.team);
  const pending = s.apps.filter((a) => a.flags.decision === 'pending' && a.status !== 'withdrawn');
  const pf = s.round.preflight;
  const item = (ok, text, go0 = null, warn = false) => h('div', { class: 'it small', role: go0 ? 'button' : null, tabindex: go0 ? 0 : null, onclick: go0 }, h('span', { class: ok ? 'good' : warn ? 'warnc' : 'badc' }, icon(ok ? 'check' : 'alert')), h('div', { class: 'grow' }, text), go0 ? icon('chevR') : null);
  return h('div', { class: 'card review' }, h('div', { class: 'ch' }, h('h2', null, 'Final review'), h('span', { class: 'muted small' }, 'Everything here is checked again by the bot when you publish.')),
    h('div', { class: 'list cols2' },
      item(complete.length === teams.length && teams.length > 0, `${complete.length} of ${teams.length} teams complete`, () => go('teams')),
      item(!warned.length, warned.length ? `${plural(warned.length, 'team has', 'teams have')} warnings: ${warned.map((t) => t.name).join(', ')}` : 'No team warnings', () => go('teams'), true),
      item(approved.length === teams.length && teams.length > 0, `${approved.length} of ${teams.length} rosters approved (reviewed)`, () => go('teams'), true),
      item(!unplaced.length, unplaced.length ? `${plural(unplaced.length, 'applicant is', 'applicants are')} not on a team (they get "not placed" or "decision pending")` : 'Everyone is on a team', () => go('applications', null, { f: 'st:unassigned' }), true),
      item(!pending.length, pending.length ? `${plural(pending.length, 'decision is', 'decisions are')} still pending` : 'No pending decisions', () => go('applications', null, { f: 'st:pending' }), true),
      item(!textChanged, textChanged ? 'Announcement text has unsaved changes' : s.round.textSavedAt ? `Announcement text saved ${ago(s.round.textSavedAt)} by ${nameOf(s.round.textSavedBy ?? '')}` : 'Announcement text: the default', null, true),
      item(Boolean(pf?.ok), pf ? `Pre-flight ${pf.ok ? 'passed' : 'found problems'} ${ago(pf.at)}${pf.by ? ` (${nameOf(pf.by)})` : ''}` : 'Pre-flight check hasn\'t run yet', null, !pf)));
}
/** After the announcement: who accepted, who withdrew, membership, roles and channels, captains, league registration. */
function onboarding(s) {
  const teams = [...s.teams].sort((a, b) => (a.track === b.track ? a.name.localeCompare(b.name) : a.track === 'competitive' ? -1 : 1));
  const set = (tid, uid, fields) => act('team.onboard', { tid, uid, fields }, { quiet: true });
  const tog = (on, label, tip, fn) => h('button', { class: ['tg', on ? 'on' : null], title: tip, 'aria-pressed': String(Boolean(on)), w: true, onclick: fn }, label);
  let open = 0;
  for (const t of teams) for (const m of t.members) { const o = t.onboard[m.uid] ?? {}; if (!o.withdrew && !(o.accepted && o.membership && o.roleOk)) open++; }
  return h('div', null,
    h('p', { class: 'muted small' }, 'Tick things off as players confirm. This is only a checklist for the board: nothing is sent to anyone from here.'),
    h('div', { class: 'stats' }, h('span', { class: ['stat', open ? 'warn' : 'ok'] }, h('b', { class: 'num' }, String(open)), h('span', null, 'players with something open')),
      h('span', { class: 'stat' }, h('b', { class: 'num' }, String(teams.filter((t) => t.onboardTeam.league).length)), h('span', null, `of ${teams.filter((t) => t.track === 'competitive').length} competitive teams league-ready`)),
      h('span', { class: ['stat', s.unresolved.length ? 'bad' : null] }, h('b', { class: 'num' }, String(s.unresolved.length)), h('span', null, 'role / channel issues'))),
    teams.map((t) => {
      const nk = `onb-${t.id}`;
      return h('div', { class: ['card', 'onb', t.track] }, h('div', { class: 'ch' }, h('h2', null, icon(t.track === 'competitive' ? 'trophy' : 'handshake'), ` ${t.name}`), h('span', { class: 'pill quiet' }, trackShort(t.track)), h('div', { class: 'grow' }),
        t.links.text ? h('a', { class: 'btn sm ghost', href: t.links.text, target: '_blank', rel: 'noopener' }, ib('msg', 'Team chat')) : null,
        tog(t.onboardTeam.captainOk, 'Captain followed up', 'The captain knows what to do next', () => set(t.id, null, { captainOk: !t.onboardTeam.captainOk })),
        t.track === 'competitive' ? tog(t.onboardTeam.league, 'League registration ready', 'Ready to register for a league', () => set(t.id, null, { league: !t.onboardTeam.league })) : null),
        h('div', { class: 'tablewrap' }, h('table', { class: 't onbt' }, h('thead', null, h('tr', null, ['Player', 'Role', 'Accepted', 'Withdrew', 'Membership paid', 'Discord role / channels', 'Note'].map((x) => h('th', { class: 'nosort' }, x)))),
          h('tbody', null, t.members.map((m) => { const o = t.onboard[m.uid] ?? {}; const issue = s.unresolved.find((x) => x.uid === m.uid && x.tid === t.id); const k = `onb-${t.id}-${m.uid}`;
            if (!(k in st.ui.drafts)) st.ui.drafts[k] = o.note ?? '';
            return h('tr', { class: o.withdrew ? 'dimrow' : null, style: 'cursor:default' },
              h('td', null, personLink(m.uid), m.captain ? h('span', { class: 'pill info sm' }, 'C') : null, m.sub ? h('span', { class: 'pill quiet sm' }, 'sub') : null),
              h('td', { class: 'small' }, m.role ? [roleIcon(s.round.game, m.role, 14), ` ${roleLabel(m.role)}`] : '—'),
              h('td', null, tog(o.accepted, o.accepted ? 'Yes' : 'No', 'They accepted the spot', () => set(t.id, m.uid, { accepted: !o.accepted }))),
              h('td', null, tog(o.withdrew, o.withdrew ? 'Withdrew' : '—', 'They turned the spot down or left', () => set(t.id, m.uid, { withdrew: !o.withdrew }))),
              h('td', null, tog(o.membership, o.membership ? 'Paid' : 'Not yet', 'NTNUI membership + kontingent (team players also SiT)', () => set(t.id, m.uid, { membership: !o.membership }))),
              h('td', null, issue ? h('span', { class: 'badc small', title: issue.detail ?? '' }, issue.why) : tog(o.roleOk, o.roleOk ? 'OK' : 'Check', 'Has the team role and sees the channels', () => set(t.id, m.uid, { roleOk: !o.roleOk }))),
              h('td', null, field(k, { maxlength: 300, placeholder: 'Note', 'aria-label': `Note on ${nameOf(m.uid)}`, onblur: () => { if (draft(k) !== (o.note ?? '')) set(t.id, m.uid, { note: draft(k) }); } })));
          })))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, field(nk, { placeholder: 'Team note (e.g. "waiting for the captain to pick a league")', style: 'flex:1', maxlength: 300 }, t.onboardTeam.note ?? ''),
          h('button', { class: 'btn sm', w: true, onclick: () => set(t.id, null, { note: draft(nk) }) }, 'Save note')));
    }),
    s.apps.some((a) => a.outcome === 'pending') ? h('div', { class: 'card warnb' }, h('h2', null, 'Unresolved outcomes'), h('p', { class: 'small muted' }, 'These applicants were told "decision pending". Open each one to send the final result when it is decided.'),
      h('div', { class: 'chips' }, s.apps.filter((a) => a.outcome === 'pending').map((a) => personLink(a.uid, a.name)))) : null);
}
