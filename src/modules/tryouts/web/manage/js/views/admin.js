/* NTNUI E-Sport · Tryout Manager dashboard · Admin (rounds, test rounds, managers, Discord setup)
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope.
 * Everything here is checked again on the bot. Discord (Board Inbox → Recruitment) keeps working as the fallback. */
'use strict';

const SETUP_LABELS = [
  ['adminRoleId', 'Recruitment Admin role', 'role', 'Full access to every game, the announcement and this setup.'],
  ['managerRoleId', 'Tryout Manager role (all games)', 'role', 'Can manage every game\'s tryouts.'],
  ['staffChannelId', 'Recruitment staff channel', 'channel', 'Where the bot posts recruitment notices for managers.'],
  ['announceChannelId', 'Announcement channel', 'channel', 'Where the teams are announced.'],
  ['categoryId', 'Category for tryout sessions', 'category', 'Session chats and waiting rooms are created here.'],
  ['teamVoiceCategoryId', 'Category for team voice channels', 'category', 'Optional: team voice in a shared category.'],
];
function viewAdmin() {
  const A = st.admin;
  if (!A) return loadingState('Loading the admin area…');
  if (A.error) return errorState(A.error, loadAdmin);
  const tab = st.q.tab ?? (st.q.test ? 'test' : 'rounds');
  const tabs = [['rounds', 'Rounds'], ['test', 'Test rounds'], ...(A.admin ? [['managers', 'Managers'], ['setup', 'Discord setup']] : [])];
  return h('div', null,
    h('div', { class: 'head' }, h('h1', null, 'Admin'), h('span', { class: 'muted small' }, A.admin ? 'Recruitment Admin' : 'Tryout Manager: rounds and test rounds for your games'), h('div', { class: 'grow' }), h('button', { class: 'btn', onclick: loadAdmin }, ib('refresh', 'Refresh'))),
    h('div', { class: 'seg', role: 'tablist', style: 'margin-bottom:12px' }, tabs.map(([k, l]) => h('button', { role: 'tab', class: tab === k ? 'on' : null, 'aria-selected': String(tab === k), onclick: () => go('admin', null, { tab: k }) }, l))),
    tab === 'rounds' ? adminRounds(A) : tab === 'test' ? adminTest(A) : tab === 'managers' ? adminManagers(A) : adminSetup(A));
}
function adminRounds(A) {
  const k = (x) => `nr-${x}`;
  if (!(k('game') in st.ui.drafts)) st.ui.drafts[k('game')] = A.games[0]?.key ?? '';
  if (!(k('tracks') in st.ui.drafts)) st.ui.drafts[k('tracks')] = ['competitive', 'community'];
  const tracks = st.ui.drafts[k('tracks')];
  const from = st.ui.drafts[k('from')] ?? '';
  const real = A.rounds.filter((r) => !r.test);
  const create = async () => {
    const body = { game: draft(k('game')), name: draft(k('name')), tracks, opensAt: draft(k('opens')) ? osloToMs(draft(k('opens'))) : null, deadline: draft(k('deadline')) ? osloToMs(draft(k('deadline'))) : null, tryoutAt: draft(k('tryout')) ? osloToMs(draft(k('tryout'))) : null };
    const r = from ? await adminAct('round.copy', { ...body, from }, { ok: 'Round copied. Applications are still closed: open them in Round settings.' }) : await adminAct('round.create', body, { ok: 'Round created. Applications are still closed: open them in Round settings.' });
    if (r && !r.failed) { for (const x of ['name', 'opens', 'deadline', 'tryout', 'from']) clearDraft(k(x)); if (r.cid) location.hash = href('settings', null, null, r.cid); }
  };
  return h('div', { class: 'grid g2' },
    h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, from ? 'Copy a round' : 'New round')),
      h('div', { style: 'display:grid;gap:10px' },
        h('label', { class: 'f' }, h('span', null, 'Start from'), h('select', { onchange: (e) => { st.ui.drafts[k('from')] = e.target.value; const src = real.find((r) => r.id === e.target.value); if (src) { st.ui.drafts[k('game')] = src.game; st.ui.drafts[k('tracks')] = [...src.tracks]; } render(); } },
          h('option', { value: '' }, 'A blank round'), real.map((r) => h('option', { value: r.id, selected: from === r.id }, `Copy of ${r.gameName} · ${r.name}`)))),
        h('label', { class: 'f' }, h('span', null, 'Game'), h('select', { disabled: Boolean(from), onchange: (e) => { st.ui.drafts[k('game')] = e.target.value; render(); } }, A.games.map((g) => h('option', { value: g.key, selected: draft(k('game')) === g.key }, g.name)))),
        h('label', { class: 'f' }, h('span', null, 'Name'), field(k('name'), { maxlength: 60, placeholder: from ? 'Leave empty for "<old name> (copy)"' : 'e.g. "Spring 2027"' })),
        h('div', { class: 'row2' }, h('label', { class: 'f' }, h('span', null, 'Applications open (optional)'), field(k('opens'), { type: 'datetime-local' })), h('label', { class: 'f' }, h('span', null, 'Deadline (optional)'), field(k('deadline'), { type: 'datetime-local' }))),
        h('label', { class: 'f' }, h('span', null, 'Tryout day and start time (optional)'), field(k('tryout'), { type: 'datetime-local' })),
        h('div', null, h('div', { class: 'flabel' }, 'Team types'), ['competitive', 'community'].map((t) => h('label', { class: 'check', style: 'margin-right:14px' }, h('input', { type: 'checkbox', checked: tracks.includes(t), onchange: (e) => { const i = tracks.indexOf(t); if (e.target.checked && i < 0) tracks.push(t); if (!e.target.checked && i >= 0) tracks.splice(i, 1); render(); } }), `${trackShort(t)} teams`))),
        h('p', { class: 'muted tiny' }, from ? 'Texts (requirements, contact, FAQ) and team types are copied. Applicants, sessions, observations and teams are never copied.' : 'The round starts closed: nobody can apply until you open applications.'),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn pri', w: true, onclick: create }, from ? 'Copy round' : 'Create round')))),
    h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'All rounds'), h('span', { class: 'muted small' }, `${A.rounds.length}`)),
      h('div', { class: 'list' }, A.rounds.map((r) => h('a', { class: 'it small', href: href('overview', null, null, r.id) }, gameIcon(r.game, 18), h('div', { class: 'grow' }, h('b', null, r.name), h('span', { class: 'dim' }, ` · ${r.gameName} · ${plural(r.applicants, 'applicant', 'applicants')}`)), r.test ? h('span', { class: 'pill quiet sm' }, 'test') : null, h('span', { class: 'pill sm' }, r.statusLabel))))));
}
function adminTest(A) {
  const k = 'tr-'; if (!(`${k}game` in st.ui.drafts)) st.ui.drafts[`${k}game`] = A.games[0]?.key ?? ''; if (!(`${k}size` in st.ui.drafts)) st.ui.drafts[`${k}size`] = '150';
  const tests = A.rounds.filter((r) => r.test && r.status !== 'archived');
  return h('div', { class: 'grid g2' },
    h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'New test round')),
      h('p', { class: 'small muted' }, 'A private round full of fictional applicants, to try the dashboard and the tryout day safely. Fake players never get DMs and nothing is posted publicly.'),
      h('div', { class: 'row2' }, h('label', { class: 'f' }, h('span', null, 'Game'), h('select', { onchange: (e) => { st.ui.drafts[`${k}game`] = e.target.value; } }, A.games.map((g) => h('option', { value: g.key, selected: draft(`${k}game`) === g.key }, g.name)))),
        h('label', { class: 'f' }, h('span', null, 'Fictional applicants (4–200)'), field(`${k}size`, { type: 'number', min: 4, max: 200 }))),
      h('div', { class: 'toolbar', style: 'margin-top:10px' }, h('button', { class: 'btn pri', w: true, onclick: async () => { const r = await adminAct('test.create', { game: draft(`${k}game`), size: Number(draft(`${k}size`)) }, { ok: 'Test round created.' }); if (r?.cid) location.hash = href('overview', null, null, r.cid); } }, ib('wrench', 'Create test round')))),
    h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, 'Test rounds'), h('span', { class: 'muted small' }, String(tests.length))),
      tests.length ? h('div', { class: 'list' }, tests.map((r) => h('div', { class: 'it small' }, gameIcon(r.game, 18), h('div', { class: 'grow' }, h('a', { href: href('overview', null, null, r.id) }, h('b', null, r.name)), h('span', { class: 'dim' }, ` · ${plural(r.applicants, 'applicant', 'applicants')}`)),
        h('button', { class: 'btn sm', w: true, tip: 'Add 20 more fictional applicants', onclick: () => testTool(r.id, 'fakes', 20) }, '+20 fake'),
        h('button', { class: 'btn sm', w: true, tip: 'Check in every confirmed fake player in a live session', onclick: () => testTool(r.id, 'checkin') }, 'Check in fakes'),
        h('button', { class: 'btn sm danger', w: true, onclick: async () => { if (await confirmBox(`Clean up ${r.name}?`, 'The test round is archived and its test channels and roles are removed. Real rounds are never touched.', { yes: 'Clean up', danger: true })) await adminAct('test.clean', { cid: r.id }, { ok: (x) => `Cleaned up (${x.removed ?? 0} channels/roles removed).` }); } }, 'Clean up'))))
        : h('div', { class: 'muted small' }, 'No test rounds right now.')));
}
async function testTool(cid, what, n = null) {
  const r = await act('test.tools', { what, n }, { ok: (x) => x.text ?? 'Done.', cid });
  if (r && !r.failed) loadAdmin();
}
function adminManagers(A) {
  const M = A.managers;
  const list = (title, names, hint) => h('div', { class: 'card' }, h('div', { class: 'ch' }, h('h2', null, title), h('span', { class: 'muted small' }, String(names.length))), hint ? h('p', { class: 'muted tiny' }, hint) : null,
    names.length ? h('div', { class: 'chips' }, names.map((n) => h('span', { class: 'pill' }, n))) : h('div', { class: 'muted small' }, 'Nobody (or the role isn\'t set).'));
  return h('div', null, h('p', { class: 'muted small' }, 'Who can use the dashboard comes from Discord roles: give or take the role in Discord to add or remove a manager. Changes apply within a minute.'),
    h('div', { class: 'grid g2' }, list('Recruitment Admins', M.admins, A.setup.adminRoleId?.name ? `Role: ${A.setup.adminRoleId.name}` : 'Set the role under Discord setup.'), list('Tryout Managers (all games)', M.all, A.setup.managerRoleId?.name ? `Role: ${A.setup.managerRoleId.name}` : null),
      A.games.map((g) => list(`${g.name} managers`, M.games[g.key] ?? [], A.setup.gameRoles[g.key]?.name ? `Role: ${A.setup.gameRoles[g.key].name}` : 'No game role set.'))));
}
function adminSetup(A) {
  const R = st.resources;
  if (!R) { api('/admin/resources').then((x) => { st.resources = x; render(); }).catch((err) => toast(err.message, 'bad')); return loadingState('Reading roles and channels from Discord…'); }
  const opts = (kind) => (kind === 'role' ? R.roles : kind === 'category' ? R.categories : R.text);
  const row = (key, label, kind, hint, game = null) => {
    const cur = game ? A.setup[key][game] : A.setup[key];
    const dk = `setup-${key}-${game ?? ''}`;
    return h('div', { class: 'it small setrow' }, h('div', { class: 'grow' }, h('b', null, label), hint ? h('div', { class: 'dim tiny' }, hint) : null,
      cur?.missing ? h('div', { class: 'badc tiny' }, 'The saved one no longer exists in Discord.') : null),
    h('select', { 'aria-label': label, onchange: (e) => { st.ui.drafts[dk] = e.target.value; render(); } }, h('option', { value: '' }, '— not set —'), opts(kind).map((x) => h('option', { value: x.id, selected: (st.ui.drafts[dk] ?? cur?.id ?? '') === x.id }, `${x.parent ? `${x.parent} / ` : ''}${x.name}`))),
    h('button', { class: 'btn sm', w: true, disabled: (st.ui.drafts[dk] ?? cur?.id ?? '') === (cur?.id ?? ''), onclick: async () => { const r = await adminAct('setup.set', { key, game, value: st.ui.drafts[dk] || null }, { ok: 'Saved.' }); if (r && !r.failed) clearDraft(dk); } }, 'Save'));
  };
  return h('div', null, h('p', { class: 'muted small' }, 'The same settings as Discord: Board Inbox → Recruitment → Setup. Only Recruitment Admins can change them.'),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h2', null, 'Roles and channels'), h('div', { class: 'list' }, SETUP_LABELS.map(([key, label, kind, hint]) => row(key, label, kind, hint)))),
      h('div', { class: 'card' }, h('h2', null, 'Per game'), h('div', { class: 'list' }, A.games.flatMap((g) => [row('gameRoles', `${g.name}: manager role`, 'role', null, g.key), row('gameStaffChannels', `${g.name}: staff channel`, 'channel', null, g.key)])))));
}
