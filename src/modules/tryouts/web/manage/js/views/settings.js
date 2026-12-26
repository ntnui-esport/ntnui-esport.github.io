/* NTNUI E-Sport · Tryout Manager dashboard · Settings
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ════════════════════════ SETTINGS ════════════════════════
function viewSettings(s) {
  const r = s.round;
  const k = (x) => `set-${x}`;
  const init = { name: r.name, opensAt: msToOslo(r.opensAt), deadline: msToOslo(r.deadline), tryoutAt: msToOslo(r.tryoutAt), announceAt: msToOslo(r.announceAt), requirements: r.requirements ?? '', contact: r.contact ?? '', faq: r.faq ?? '' };
  for (const [x, v] of Object.entries(init)) if (!(k(x) in st.ui.drafts)) st.ui.drafts[k(x)] = v;
  if (!(k('tracks') in st.ui.drafts)) st.ui.drafts[k('tracks')] = [...r.tracks];
  const tracks = st.ui.drafts[k('tracks')];
  const dirty = Object.entries(init).some(([x, v]) => draft(k(x)) !== v) || JSON.stringify([...tracks].sort()) !== JSON.stringify([...r.tracks].sort());
  const ck = 'crit-list';
  if (!(ck in st.ui.drafts)) st.ui.drafts[ck] = s.criteria.map((c) => c.label).join('\n');
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Round settings'), h('span', { class: 'muted small' }, `${s.game.name} · ${shortRound(r.name, s.game.name, s.game.short)}`)),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Round'), h('div', { class: 'grow' }), r.editable ? null : h('span', { class: 'pill quiet' }, 'Locked')),
        h('div', { style: 'display:grid;gap:10px' },
          h('label', { class: 'f' }, h('span', null, 'Name'), field(k('name'), { maxlength: 60, disabled: !r.editable })),
          h('div', { class: 'grid g2' },
            h('label', { class: 'f' }, h('span', null, 'Applications open'), field(k('opensAt'), { type: 'datetime-local', disabled: !r.editable })),
            h('label', { class: 'f' }, h('span', null, 'Application deadline'), field(k('deadline'), { type: 'datetime-local', disabled: !r.editable })),
            h('label', { class: 'f' }, h('span', null, 'Tryout day and start time'), field(k('tryoutAt'), { type: 'datetime-local', disabled: !r.editable })),
            h('label', { class: 'f' }, h('span', null, 'Teams announced (planned)'), field(k('announceAt'), { type: 'datetime-local', disabled: !r.editable }))),
          h('div', null, h('div', { class: 'small', style: 'font-weight:600;color:var(--soft);margin-bottom:4px' }, 'Team types'), ['competitive', 'community'].map((t) => h('label', { class: 'check', style: 'margin-right:14px' }, h('input', { type: 'checkbox', disabled: !r.editable, checked: tracks.includes(t), onchange: (e) => { const i = tracks.indexOf(t); if (e.target.checked && i < 0) tracks.push(t); if (!e.target.checked && i >= 0) tracks.splice(i, 1); render(); } }), `${trackShort(t)} teams`))),
          h('label', { class: 'f' }, h('span', null, 'Requirements'), field(k('requirements'), { multiline: true, maxlength: 600, disabled: !r.editable })),
          h('label', { class: 'f' }, h('span', null, 'Contact'), field(k('contact'), { multiline: true, maxlength: 300, disabled: !r.editable })),
          h('label', { class: 'f' }, h('span', null, 'Extra FAQ for this round'), field(k('faq'), { multiline: true, maxlength: 1500, disabled: !r.editable })),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn pri', w: true, disabled: !dirty || !r.editable, onclick: async () => {
              const fields = { name: draft(k('name')), tracks, requirements: draft(k('requirements')), contact: draft(k('contact')), faq: draft(k('faq')) };
              for (const x of ['opensAt', 'deadline', 'tryoutAt', 'announceAt']) fields[x] = draft(k(x)) ? osloToMs(draft(k(x))) : null;
              const res = await act('round.edit', { fields }, { ok: 'Round saved. The public panel, website and Discord events update by themselves.' });
              if (res && !res.failed) { clearDraft(...Object.keys(init).map(k), k('tracks')); render(); }
            } }, 'Save round'),
            dirty ? h('button', { class: 'btn ghost', onclick: () => { clearDraft(...Object.keys(init).map(k), k('tracks')); render(); } }, 'Undo changes') : null))),
      h('div', { class: 'grid' },
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Applications'), h('p', { class: 'small muted' }, `Now: ${r.statusLabel}.`),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn go', w: true, disabled: !r.canOpen, onclick: async () => { if (await confirmBox('Open applications?', 'The round appears on the Tryouts page and in the Discord panel.', { yes: 'Open applications' })) await act('round.applications', { open: true }, { ok: 'Applications are open.' }); } }, 'Open applications'),
            h('button', { class: 'btn', w: true, disabled: !r.canClose, onclick: async () => { if (await confirmBox('Close applications?', 'Nobody new can apply. Existing applicants keep their place.', { yes: 'Close applications' })) await act('round.applications', { open: false }, { ok: 'Applications closed.' }); } }, 'Close applications'))),
        h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Evaluation criteria'), h('span', { class: 'muted small' }, `for ${s.game.name}`)),
          h('p', { class: 'small muted' }, 'The optional fields of a structured evaluation (one per line, up to 8). Every field is free text; nothing is scored. Discord\'s form shows the first 5.'),
          isAdmin() ? [field(ck, { multiline: true, rows: 6 }), h('div', { class: 'toolbar', style: 'margin-top:6px' },
            h('button', { class: 'btn sm pri', onclick: async () => { const list = draft(ck).split('\n').map((x) => x.trim()).filter(Boolean); const res = await act('settings.criteria', { list }, { ok: 'Criteria saved.' }); if (res && !res.failed) { clearDraft(ck); render(); } } }, 'Save criteria'),
            h('button', { class: 'btn sm ghost', onclick: async () => { const res = await act('settings.criteria', { list: [] }, { ok: 'Back to the default criteria.' }); if (res && !res.failed) { clearDraft(ck); render(); } } }, 'Use defaults'))]
            : h('ul', { class: 'small' }, s.criteria.map((c) => h('li', null, c.label)), h('p', { class: 'dim tiny' }, 'Recruitment Admins can change these.'))),
        h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:8px' }, 'Everything else'), h('p', { class: 'small muted' }, 'New rounds, copying this round, test rounds, manager roles and Discord channels are under Admin. Deleting personal data stays on Discord (Board Inbox → Recruitment).'),
          h('div', { class: 'toolbar' }, h('a', { class: 'btn', href: href('admin') }, ib('admin', 'Open Admin')), s.round.test ? h('a', { class: 'btn', href: href('admin', null, { test: s.round.id }) }, ib('wrench', 'Test tools')) : null)))));
}
