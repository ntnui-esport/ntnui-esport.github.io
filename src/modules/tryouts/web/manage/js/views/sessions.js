/* NTNUI E-Sport · Tryout Manager dashboard · Sessions
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ════════════════════════ SESSIONS ════════════════════════
const INV_ORDER = ['confirmed', 'pending', 'reschedule', 'declined', 'replaced', 'cancelled'];
const INV_LABEL = { confirmed: 'Confirmed', pending: 'Waiting for an answer', reschedule: 'Can\'t make it (rescheduling)', declined: 'Declined', replaced: 'Moved to another session', cancelled: 'Cancelled', checked: 'Checked in', absent: 'Confirmed, didn\'t come' };
function viewSessions(s) {
  const open = st.arg ?? st.q.s ?? null;
  const canCreate = !s.round.finalised && s.round.status !== 'archived';
  const mode = LS.get('sessMode', 'list');
  const planned = s.sessions.filter((x) => x.status === 'planned');
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Sessions'), h('span', { class: 'muted small' }, 'Tryout dates are fixed by the club; applicants confirm or tell you they can\'t make it.'), h('div', { class: 'grow' }),
      h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Show as' }, [['list', 'List'], ['calendar', 'Calendar']].map(([k, l]) => h('button', { role: 'tab', class: mode === k ? 'on' : null, 'aria-selected': String(mode === k), onclick: () => { LS.set('sessMode', k); render(); } }, ib(k === 'list' ? 'list' : 'calendar', l)))),
      planned.length > 1 ? h('button', { class: 'btn', w: true, onclick: () => rescheduleModal() }, ib('clock', 'Move several…')) : null,
      canCreate ? h('button', { class: 'btn pri', w: true, onclick: () => sessionForm(null) }, ib('plus', 'New session')) : null),
    !s.sessions.length ? emptyState({ ic: 'sessions', title: 'No sessions yet', text: 'Add the tryout day so you can invite applicants.', actions: canCreate ? h('button', { class: 'btn pri', onclick: () => sessionForm(null) }, ib('plus', 'New session')) : null, steps: ['Add a session with the fixed tryout time.', 'Invite applicants (you see a preview before anything is sent).', 'On the day, start it in Live Tryouts.'] })
      : mode === 'calendar' ? calendar(s) : h('div', { class: 'grid' }, s.sessions.map((x) => sessionCard(s, x, open === x.id))));
}
/** Sessions by day (Norwegian time), with their numbers, so the whole tryout period fits on one screen. */
function calendar(s) {
  const days = new Map();
  for (const x of s.sessions) { if (x.status === 'cancelled') continue; const k = msToOslo(x.start).slice(0, 10); if (!days.has(k)) days.set(k, []); days.get(k).push(x); }
  return h('div', { class: 'cal' }, [...days.entries()].sort().map(([k, list]) => h('div', { class: 'calday' }, h('div', { class: 'cdh' }, day(list[0].start)),
    list.map((x) => { const n = invCounts(x); const r = x.status === 'planned' ? readiness(s, x) : null; return h('button', { class: ['calev', x.status], onclick: () => { LS.set('sessMode', 'list'); go('sessions', x.id); } },
      h('b', null, clock(x.start), x.openEnd ? '' : `–${clock(x.end)}`), h('div', null, sessionName(x)),
      h('div', { class: 'tiny' }, `${n.confirmed} confirmed · ${n.pending} waiting${x.capacity ? ` · cap ${x.capacity}` : ''}`),
      x.status === 'live' ? h('span', { class: 'pill good sm' }, 'live') : r?.warns.length ? h('span', { class: 'pill warn sm', title: r.warns.join(' ') }, `${r.warns.length} warning${r.warns.length > 1 ? 's' : ''}`) : null); }))));
}
function invCounts(x) {
  const n = { confirmed: 0, pending: 0, reschedule: 0, failed: 0, total: 0 };
  for (const v of Object.values(x.invites)) { if (n[v.status] !== undefined) n[v.status]++; if (['pending', 'confirmed', 'reschedule'].includes(v.status)) n.total++; if (['pending', 'confirmed'].includes(v.status) && v.dm === 'failed') n.failed++; }
  return n;
}
function sessionCard(s, x, open) {
  const n = invCounts(x);
  const live = x.status === 'live';
  const active = ['planned', 'live'].includes(x.status);
  const r = x.status === 'planned' ? readiness(s, x) : null;
  const statusPill = h('span', { class: ['pill', live ? 'good' : x.status === 'planned' ? 'info' : 'quiet'] }, live ? h('span', { class: 'dot live' }) : null, { planned: 'Planned', live: 'Live', ended: 'Ended', cancelled: 'Cancelled' }[x.status] ?? x.status);
  const pendingList = Object.entries(x.invites).filter(([, v]) => v.status === 'pending');
  return h('div', { class: ['card', 'sess', open ? 'open' : null] },
    h('div', { class: 'ch' },
      h('h2', null, sessionName(x)), statusPill,
      h('span', { class: 'muted' }, `${when(x.start)}${x.openEnd ? ' (start time only)' : ` – ${clock(x.end)}`}`),
      h('div', { class: 'grow' }),
      active ? h('button', { class: 'btn sm', w: true, onclick: () => inviteModal(x) }, ib('mail', 'Invite')) : null,
      active && n.pending ? h('button', { class: 'btn sm', w: true, tip: 'Remind everyone who hasn\'t answered (skips anyone reminded in the last 10 minutes)', onclick: () => act('session.remind', { sid: x.id }, { ok: (res) => res.text ?? 'Reminders sent.' }) }, ib('bell', 'Remind')) : null,
      x.status === 'planned' ? h('button', { class: 'btn sm go', w: true, onclick: async () => { if (await confirmBox(`Start ${sessionName(x)}?`, 'This opens the session chat and the waiting room and lets confirmed players in.', { yes: 'Start session' })) await act('session.start', { sid: x.id }, { ok: (res) => res.text ?? 'Session started.' }); } }, ib('play', 'Start')) : null,
      live ? h('button', { class: 'btn sm go', onclick: () => go('games', null, { s: x.id }) }, 'Open control room') : null,
      h('button', { class: 'btn sm ghost', 'aria-expanded': String(open), onclick: () => go('sessions', open ? null : x.id) }, open ? 'Hide details' : 'Details')),
    h('div', { class: 'chips' },
      h('span', { class: 'pill good' }, `${n.confirmed} confirmed`), h('span', { class: 'pill info' }, `${n.pending} waiting for an answer`), n.reschedule ? h('span', { class: 'pill warn' }, `${n.reschedule} can't make it`) : null,
      n.failed ? h('span', { class: 'pill bad' }, `${n.failed} closed DMs`) : null,
      x.capacity ? h('span', { class: ['pill', n.confirmed > x.capacity ? 'warn' : 'quiet'] }, `capacity ${x.capacity}`) : null,
      x.standby.length ? h('span', { class: 'pill' }, `${x.standby.length} on standby`) : null,
      live || x.status === 'ended' ? h('span', { class: 'pill good' }, `${Object.keys(x.checkedIn).length} checked in`) : null,
      x.games.length ? h('span', { class: 'pill' }, `${x.games.filter((g) => g.status !== 'cancelled').length} trial games`) : null,
      h('span', { class: ['pill', x.event.error ? 'bad' : x.event.listed ? 'good' : 'quiet'], title: x.event.error ?? '' }, x.event.test ? 'Test: no Discord event' : x.event.error ? 'Discord event problem' : x.event.listed ? 'Discord event listed' : 'No Discord event'),
      live || x.status === 'ended' ? h('span', { class: ['pill', x.channels.text && x.channels.waiting ? 'good' : live ? 'bad' : 'quiet'] }, x.channels.text && x.channels.waiting ? 'Channels ready' : live ? 'Channel missing' : 'Channels closed') : null,
      x.links.text ? h('a', { class: 'pill link', href: x.links.text, target: '_blank', rel: 'noopener' }, icon('msg'), 'Session chat') : null,
      x.links.waiting ? h('a', { class: 'pill link', href: x.links.waiting, target: '_blank', rel: 'noopener' }, icon('volume'), 'Waiting room') : null,
      h('span', { class: ['pill', x.managers.length ? 'quiet' : 'warn'] }, x.managers.length ? `Managers: ${x.managers.map(nameOf).join(', ')}` : 'No manager assigned')),
    r ? (r.warns.length ? h('div', { class: 'warns', style: 'margin-top:8px' }, r.warns.map((w) => h('div', { class: 'warn' }, w))) : h('div', { class: 'good small', style: 'margin-top:8px' }, `Ready: about ${r.expected} expected, every role covered.`)) : null,
    !open && pendingList.length && active ? h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Unanswered: ', pendingList.slice(0, 10).map(([u, v], i) => [i ? ', ' : '', personLink(u), v.sentAt ? h('span', { class: 'dim' }, ` (${ago(v.sentAt)})`) : null]), pendingList.length > 10 ? ` and ${pendingList.length - 10} more` : '') : null,
    x.problems.length ? h('div', { class: 'warns', style: 'margin-top:8px' }, x.problems.map((p) => h('div', { class: 'warn' }, p))) : null,
    open ? sessionDetail(s, x) : null);
}
function sessionDetail(s, x) {
  const active = ['planned', 'live'].includes(x.status);
  const byStatus = {};
  // clear states: checked in / confirmed / waiting / rescheduling / absent (confirmed, session over, never checked in)
  for (const [uid, v] of Object.entries(x.invites)) {
    const k = x.checkedIn[uid] ? 'checked' : v.status === 'confirmed' && x.status === 'ended' ? 'absent' : v.status;
    (byStatus[k] ??= []).push([uid, v]);
  }
  const notInvited = s.apps.filter((a) => a.status !== 'withdrawn' && !x.invites[a.uid] && a.sessionAvail.includes(x.id));
  return h('div', { style: 'margin-top:12px;border-top:1px solid var(--line);padding-top:12px' },
    h('div', { class: 'toolbar', style: 'margin-bottom:10px' },
      active ? h('button', { class: 'btn sm', w: true, onclick: () => sessionForm(x) }, ib('edit', 'Edit name, time & notes')) : null,
      active ? h('button', { class: 'btn sm', w: true, onclick: () => managersModal(x) }, ib('users', 'Managers & staffing')) : null,
      !s.round.finalised ? h('button', { class: 'btn sm', w: true, tip: 'A new session with the same name, times, notes, capacity and managers (nobody is invited)', onclick: () => sessionForm(null, x) }, ib('copy', 'Copy as new')) : null,
      x.status === 'live' ? h('button', { class: 'btn sm', w: true, onclick: () => act('session.repair', { sid: x.id }, { ok: (r) => r.text ?? 'Channels checked.' }) }, ib('wrench', 'Repair channels')) : null,
      x.status === 'live' ? h('button', { class: 'btn sm danger', w: true, onclick: async () => { if (await confirmBox(`End ${sessionName(x)}?`, 'The session chat and voice channels close. Trial games and observations are kept.', { yes: 'End session', danger: true })) await act('session.end', { sid: x.id }, { ok: 'Session ended.' }); } }, ib('stop', 'End session')) : null,
      x.status === 'planned' ? h('button', { class: 'btn sm danger', w: true, onclick: async () => { if (await confirmBox(`Cancel ${sessionName(x)}?`, 'Everyone invited gets a DM that the session is cancelled. This can\'t be undone.', { yes: 'Cancel session', danger: true, typed: `#${x.no}` })) await act('session.cancel', { sid: x.id }, { ok: 'Session cancelled.' }); } }, 'Cancel session') : null),
    x.notes ? h('div', { class: 'small', style: 'margin-bottom:10px;white-space:pre-wrap' }, h('b', null, 'Instructions: '), x.notes) : null,
    x.plan.length ? h('div', { class: 'small muted', style: 'margin-bottom:10px' }, `Planned game times: ${x.plan.map(clock).join(', ')}`) : null,
    h('div', { class: 'grid g2' },
      ['checked', 'absent', ...INV_ORDER].filter((k) => byStatus[k]?.length).map((k) => h('div', null, h('h3', { style: 'margin-bottom:6px' }, `${INV_LABEL[k]} (${byStatus[k].length})`),
        h('div', { class: 'list' }, byStatus[k].map(([uid, v]) => {
          const a = appOf(uid);
          return h('div', { class: 'it small' },
            h('div', { class: 'grow' }, personLink(uid, null, byStatus[k].map(([u]) => u)), a ? h('span', { class: 'dim' }, ` · ${rolesText(a)} · ${a.current?.text ?? ''}`) : null, v.status === 'pending' && v.sentAt ? h('span', { class: 'dim' }, ` · sent ${ago(v.sentAt)}${v.remindedAt ? `, reminded ${ago(v.remindedAt)}` : ''}`) : null,
              v.dm === 'failed' ? h('span', { class: 'badc' }, ' · closed DMs') : null, v.reconfirm ? h('span', { class: 'warnc' }, ' · asked to confirm the new time') : null,
              a?.clash.length ? h('span', { class: 'warnc' }, ` · clash: ${a.clash.join(', ')}`) : null,
              v.note ? h('div', { class: 'muted' }, `"${v.note}"`) : null, x.checkedIn[uid] ? h('span', { class: 'good' }, ' · checked in') : null),
            active && ['pending', 'confirmed', 'reschedule'].includes(k) ? h('button', { class: 'btn sm ghost icon', w: true, tip: 'Cancel this invitation', onclick: async () => { if (await confirmBox('Cancel the invitation?', `${nameOf(uid)} is told the invitation was withdrawn.`, { yes: 'Cancel invitation', danger: true })) await act('session.uninvite', { sid: x.id, uid }, { ok: 'Invitation cancelled.' }); } }, icon('x')) : null);
        })))),
      notInvited.length && active ? h('div', null, h('h3', { style: 'margin-bottom:6px' }, `Can attend, not invited (${notInvited.length})`), h('div', { class: 'namelist' }, notInvited.map((a) => h('span', null, a.name))), h('button', { class: 'btn sm', w: true, onclick: () => bulkPreview('invite', notInvited.map((a) => a.uid), x.id) }, `Invite these ${notInvited.length}`)) : null,
      active ? standbyBox(s, x, notInvited) : null));
}
/** Standby: people to ask if someone drops out. Only a list for managers: nobody is messaged. */
function standbyBox(s, x, candidates) {
  const k = `sb-${x.id}`;
  const pick = draft(k);
  const opts = s.apps.filter((a) => a.status !== 'withdrawn' && !x.standby.includes(a.uid) && !['pending', 'confirmed'].includes(x.invites[a.uid]?.status));
  return h('div', null, h('h3', { style: 'margin-bottom:6px' }, `Standby (${x.standby.length})`),
    h('p', { class: 'muted tiny' }, 'People to ask if someone drops out. Being on standby sends nothing to them.'),
    x.standby.length ? h('div', { class: 'list' }, x.standby.map((u) => h('div', { class: 'it small' }, h('div', { class: 'grow' }, personLink(u), appOf(u) ? h('span', { class: 'dim' }, ` · ${rolesText(appOf(u))}`) : null),
      h('button', { class: 'btn sm', w: true, onclick: () => bulkPreview('invite', [u], x.id) }, 'Invite'), h('button', { class: 'btn sm ghost icon', w: true, tip: 'Remove from standby', onclick: () => act('session.standby', { sid: x.id, uid: u, on: false }, { ok: 'Removed from standby.' }) }, icon('x'))))) : null,
    h('div', { class: 'toolbar', style: 'margin-top:6px' }, h('select', { 'aria-label': 'Add to standby', onchange: (e) => { st.ui.drafts[k] = e.target.value; } }, h('option', { value: '' }, 'Add someone to standby…'),
      [...candidates, ...opts.filter((a) => !candidates.includes(a))].slice(0, 200).map((a) => h('option', { value: a.uid, selected: pick === a.uid }, `${a.name} · ${rolesText(a)}`))),
    h('button', { class: 'btn sm', w: true, onclick: async () => { if (!draft(k)) return; const r = await act('session.standby', { sid: x.id, uid: draft(k), on: true }, { ok: 'Added to standby.' }); if (r && !r.failed) { clearDraft(k); render(); } } }, 'Add')));
}
function sessionForm(x, copyOf = null) {
  const k = x ? `sf-${x.id}` : copyOf ? `sf-copy-${copyOf.id}` : 'sf-new';
  const s = st.snap;
  const src = x ?? copyOf;
  if (!(`${k}-start` in st.ui.drafts)) {
    const def = s.round.tryoutAt ?? (Date.now() + 7 * 86_400_000);
    const start = x ? x.start : copyOf ? copyOf.start + 7 * 86_400_000 : def;
    st.ui.drafts[`${k}-start`] = msToOslo(start);
    st.ui.drafts[`${k}-end`] = msToOslo(src && !src.openEnd ? src.end : start + 3 * 3_600_000).slice(11);
    st.ui.drafts[`${k}-open`] = src ? src.openEnd : true;
    st.ui.drafts[`${k}-plan`] = src?.plan.map(clock).join(', ') ?? '';
    st.ui.drafts[`${k}-notes`] = src?.notes ?? '';
    st.ui.drafts[`${k}-name`] = src?.name ?? '';
    st.ui.drafts[`${k}-cap`] = src?.capacity ? String(src.capacity) : '';
  }
  const base = x?.rev ?? null;
  openModal({
    sticky: true,
    render: () => {
      const cur = x ? st.snap.sessionMap[x.id] : null;
      const moved = x && cur && cur.rev !== base;
      const confirmed = x ? Object.values(cur?.invites ?? {}).filter((v) => v.status === 'confirmed').length : 0;
      return {
        title: x ? `Edit ${sessionName(x)}` : copyOf ? `Copy ${sessionName(copyOf)}` : 'New session',
        body: h('div', { style: 'display:grid;gap:10px' },
          moved ? h('div', { class: 'banner lock', style: 'border-radius:8px' }, 'Another manager changed this session while you were editing. Close and open it again to see their version.') : null,
          copyOf ? h('p', { class: 'muted small' }, 'Name, times, notes, capacity and managers are copied. Nobody is invited and nothing is sent.') : null,
          h('div', { class: 'row2' }, h('label', { class: 'f' }, h('span', null, 'Name (optional)'), field(`${k}-name`, { maxlength: 40, placeholder: 'e.g. "Day 1 · evening"' })),
            h('label', { class: 'f' }, h('span', null, 'Capacity (optional)'), field(`${k}-cap`, { type: 'number', min: 2, max: 300, placeholder: 'No limit' }))),
          h('label', { class: 'f' }, h('span', null, 'Date and start time (Norwegian time)'), field(`${k}-start`, { type: 'datetime-local' })),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(st.ui.drafts[`${k}-open`]), onchange: (e) => { st.ui.drafts[`${k}-open`] = e.target.checked; render(); } }), 'Start time only (no fixed end)'),
          st.ui.drafts[`${k}-open`] ? null : h('label', { class: 'f' }, h('span', null, 'End time'), field(`${k}-end`, { type: 'time' })),
          h('label', { class: 'f' }, h('span', null, 'Planned game times (optional)'), field(`${k}-plan`, { placeholder: 'e.g. 19:15, 20:00, 20:45' })),
          h('label', { class: 'f' }, h('span', null, 'Instructions for the players (optional)'), field(`${k}-notes`, { multiline: true, maxlength: 1000, placeholder: 'e.g. Join the waiting room 10 minutes early with your game updated.' })),
          x && confirmed ? h('p', { class: 'warnc small' }, `Changing the time asks the ${confirmed} confirmed ${confirmed === 1 ? 'player' : 'players'} to confirm again (they get a DM).`) : null),
        foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn pri', disabled: moved, onclick: async () => {
          const start = osloToMs(draft(`${k}-start`));
          if (!start) return toast('Pick a date and start time.', 'warn');
          const openEnd = Boolean(st.ui.drafts[`${k}-open`]);
          let end = null;
          if (!openEnd) { const [hh, mm] = String(draft(`${k}-end`)).split(':').map(Number); end = osloToMs(`${msToOslo(start).slice(0, 11)}${pad2(hh)}:${pad2(mm)}`); if (end && end <= start) end += 86_400_000; }
          const cap = draft(`${k}-cap`).trim();
          const fields = { start, end, openEnd, plan: draft(`${k}-plan`), notes: draft(`${k}-notes`), name: draft(`${k}-name`), capacity: cap ? Number(cap) : null };
          const r = x ? await act('session.edit', { sid: x.id, fields, rev: base }, { ok: (res) => res.text ?? 'Session updated.' }) : await act('session.create', { fields: { ...fields, managers: copyOf?.managers ?? [] } }, { ok: (res) => `Session #${res.no} created.` });
          if (r && !r.failed) { clearDraft(`${k}-start`, `${k}-end`, `${k}-open`, `${k}-plan`, `${k}-notes`, `${k}-name`, `${k}-cap`); closeModal(); }
        } }, x ? 'Save changes' : 'Create session')],
      };
    },
  });
}
async function managersModal(x) {
  if (!st.managers) { try { st.managers = (await api(`/rounds/${encodeURIComponent(st.cid)}/managers`)).managers; } catch (err) { toast(err.message, 'bad'); return; } }
  const chosen = new Set(x.managers);
  openModal({
    render: () => ({
      title: `Managers for ${sessionName(x)}`,
      body: h('div', null, h('p', { class: 'muted small' }, 'They are pinged in the session chat and can see the waiting room. Aim for one manager per lobby you plan to run at once.'),
        st.managers.length ? st.managers.map((m) => h('label', { class: 'opt check', style: 'display:flex;padding:4px 0' }, h('input', { type: 'checkbox', checked: chosen.has(m.uid), onchange: (e) => { e.target.checked ? chosen.add(m.uid) : chosen.delete(m.uid); } }), m.name)) : h('p', null, 'No managers found (check the Tryout Manager roles in Setup).')),
      foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn pri', onclick: async () => { const r = await act('session.managers', { sid: x.id, uids: [...chosen] }, { ok: 'Managers saved.' }); if (r && !r.failed) closeModal(); } }, 'Save')],
    }),
  });
}
function inviteModal(x) {
  const k = `inv-${x.id}`;
  const chosen = st.ui.drafts[`${k}-sel`] ?? (st.ui.drafts[`${k}-sel`] = []);
  openModal({
    wide: true, sticky: true,
    render: () => {
      const s = st.snap; const sess = s.sessionMap[x.id];
      if (!sess) return null;
      const q = draft(`${k}-q`).toLowerCase();
      const onlyAvail = st.ui.drafts[`${k}-avail`] ?? false;
      const list = s.apps.filter((a) => a.status !== 'withdrawn' && !['pending', 'confirmed'].includes(sess.invites[a.uid]?.status))
        .filter((a) => !q || `${a.name} ${a.username} ${a.ign}`.toLowerCase().includes(q))
        .filter((a) => !onlyAvail || a.sessionAvail.includes(x.id))
        .sort((a, b) => (STF.toinvite(b) - STF.toinvite(a)) || (b.sessionAvail.includes(x.id) - a.sessionAvail.includes(x.id)) || (a.name ?? '').localeCompare(b.name ?? ''));
      const toggle = (uid, on) => { const i = chosen.indexOf(uid); if (on && i < 0) chosen.push(uid); if (!on && i >= 0) chosen.splice(i, 1); render(); };
      return {
        title: `Invite to ${sessionName(sess)} · ${when(sess.start)}`,
        body: h('div', null,
          h('div', { class: 'toolbar', style: 'margin-bottom:8px' }, field(`${k}-q`, { type: 'search', placeholder: 'Search…', style: 'width:220px', oninput2: () => render() }),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: onlyAvail, onchange: (e) => { st.ui.drafts[`${k}-avail`] = e.target.checked; render(); } }), 'Only people who ticked this date'),
            h('button', { class: 'btn sm', onclick: () => { for (const a of list.filter(STF.toinvite)) if (!chosen.includes(a.uid)) chosen.push(a.uid); render(); } }, 'Select everyone awaiting invitation'),
            chosen.length ? h('button', { class: 'btn sm ghost', onclick: () => { chosen.length = 0; render(); } }, 'Clear') : null),
          h('div', { class: 'tablewrap', style: 'max-height:52vh', 'data-scroll': `inv-${x.id}` }, h('table', { class: 't' },
            h('thead', null, h('tr', null, h('th', { class: 'cb nosort' }), ['Applicant', 'Applied for', 'Rank', 'Roles', 'Status', 'This date', 'Other tryouts'].map((l) => h('th', { class: 'nosort' }, l)))),
            h('tbody', null, list.map((a) => h('tr', { onclick: () => toggle(a.uid, !chosen.includes(a.uid)), class: chosen.includes(a.uid) ? 'sel' : null },
              h('td', { class: 'cb' }, h('input', { type: 'checkbox', checked: chosen.includes(a.uid), 'aria-label': `Select ${a.name}`, onclick: (e) => e.stopPropagation(), onchange: (e) => toggle(a.uid, e.target.checked) })),
              h('td', null, h('span', { class: 'nm' }, a.name)), h('td', null, trackPill(a.track)), h('td', null, rankText(a)), h('td', null, rolesCell(a)), h('td', null, stagePill(a)),
              h('td', null, a.sessionAvail.includes(x.id) ? h('span', { class: 'good' }, 'can attend') : a.sessionAvail.length ? h('span', { class: 'warnc' }, 'ticked another date') : h('span', { class: 'dim' }, 'didn\'t tick')),
              h('td', { class: 'small' }, a.clash.length ? h('span', { class: 'warnc' }, a.clash.join(', ')) : h('span', { class: 'dim' }, '—')))))))),
        foot: [h('span', { class: 'muted small grow' }, `${chosen.length} selected. You'll see a preview before anything is sent.`), h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'),
          h('button', { class: 'btn pri', disabled: !chosen.length, onclick: async () => { const uids = [...chosen]; const r = await act('bulk.preview', { kind: 'invite', uids, sid: x.id }, { quiet: true }); if (r && !r.failed) { chosen.length = 0; showBulk(r); } } }, 'Preview invitations')],
      };
    },
  });
}

/** Move several planned sessions by the same amount (e.g. the whole tryout day one hour later). Preview first; every
 * confirmed player is asked to confirm the new time (as with a single edit). Nothing moves until you confirm. */
function rescheduleModal() {
  const k = 'resched';
  const chosen = st.ui.drafts[`${k}-sel`] ?? (st.ui.drafts[`${k}-sel`] = []);
  if (!(`${k}-min` in st.ui.drafts)) st.ui.drafts[`${k}-min`] = '60';
  openModal({
    sticky: true,
    render: () => {
      const s = st.snap; const list = s.sessions.filter((x) => x.status === 'planned');
      const shift = Number(draft(`${k}-min`)) * 60_000 || 0;
      const affected = list.filter((x) => chosen.includes(x.id));
      const confirmedN = affected.reduce((n, x) => n + Object.values(x.invites).filter((v) => v.status === 'confirmed').length, 0);
      return {
        title: 'Move several sessions',
        body: h('div', { style: 'display:grid;gap:10px' },
          h('label', { class: 'f' }, h('span', null, 'Move by (minutes, negative = earlier)'), field(`${k}-min`, { type: 'number', step: 15 })),
          h('div', { class: 'list' }, list.map((x) => h('label', { class: 'it small check' }, h('input', { type: 'checkbox', checked: chosen.includes(x.id), onchange: (e) => { const i = chosen.indexOf(x.id); if (e.target.checked && i < 0) chosen.push(x.id); if (!e.target.checked && i >= 0) chosen.splice(i, 1); render(); } }),
            h('div', { class: 'grow' }, h('b', null, sessionName(x)), ` · ${when(x.start)}`, chosen.includes(x.id) && shift ? h('span', { class: 'cool' }, ` → ${when(x.start + shift)}`) : null)))),
          affected.length && confirmedN ? h('p', { class: 'warnc small' }, `${plural(confirmedN, 'confirmed player is', 'confirmed players are')} asked by DM to confirm the new time.`) : null),
        foot: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'btn pri', disabled: !affected.length || !shift, onclick: async () => {
          if (!(await confirmBox(`Move ${plural(affected.length, 'session', 'sessions')}?`, `Each moves by ${shift / 60_000} minutes.${confirmedN ? ' Confirmed players are asked to confirm again.' : ''}`, { yes: 'Move them' }))) return;
          let ok = 0;
          for (const x of affected) { const cur = st.snap.sessionMap[x.id]; if (!cur) continue; const r = await act('session.edit', { sid: x.id, fields: { start: cur.start + shift, end: cur.openEnd ? null : cur.end + shift, openEnd: cur.openEnd, plan: cur.plan.map((p) => clock(p + shift)).join(', '), notes: cur.notes, name: cur.name, capacity: cur.capacity }, rev: cur.rev }, { quiet: true }); if (r && !r.failed) ok++; }
          toast(`Moved ${ok} of ${affected.length}.`, ok === affected.length ? 'good' : 'warn');
          chosen.length = 0; clearDraft(`${k}-min`);
        } }, 'Move…')],
      };
    },
  });
}
