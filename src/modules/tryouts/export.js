// Team Recruitment: spreadsheet exports (2.0). Opens in Excel and Google Sheets.
//
// • Permission-controlled: Tryout Managers export only rounds of games they manage (the caller checks the round);
//   the "with internal observations" export is for Recruitment Admins and the board only.
// • Sent as a PRIVATE reply (only the person who pressed the button sees it). Never posted in a channel.
// • Only what managers need: no phone numbers, emails or written answers in the standard export.
// • Cells are protected against formula injection (src/util/csv.js). Exports are snapshots: the bot's data stays the
//   only source of truth and nothing is ever read back from a spreadsheet.

const store = require('../../store');
const csv = require('../../util/csv');
const { GAMES, roleLabel } = require('./games');
const S = require('./state');
const U = require('./ui');

const iso = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : '');
const INVITE = { pending: 'Invited (no answer)', confirmed: 'Confirmed', reschedule: "Can't make it", replaced: 'Moved to another session', withdrawn: 'Withdrawn', declined: 'Declined' };

function rows(c, list, { internal = false } = {}) {
  const g = GAMES[c.game];
  const head = ['Name', 'Discord username', 'Discord id', 'Game account', 'Profile link', 'Track', 'Main role', 'Second role', 'Current rank', 'Season peak',
    'Free days', 'Commitment', 'Can attend sessions', 'Status', 'Invitation', 'Invited to session', 'Checked in', 'Trial games played', 'Team (draft or final)', 'Team published', 'Applied (UTC)',
    'Sessions attended', 'No-shows', 'Shortlisted'];
  if (internal) head.push('Recommendation (internal)', 'Decision pending', 'Observations (internal)');
  const out = [head];
  for (const a of list) {
    const inv = S.currentInvite(c, a.uid) ?? S.invitesOf(c, a.uid).at(-1) ?? null;
    const team = S.teamOf(c, a.uid);
    let ign = ''; let link = '';
    try { ign = g.ign(a.account ?? {}) ?? ''; link = g.links(a.account ?? {})[0]?.url ?? ''; } catch { /* purged data */ }
    const checked = Object.values(c.sessions ?? {}).some((s) => s.checkedIn?.[a.uid]);
    const row = [a.name, a.username ?? '', a.uid, ign, link, S.TRACKS[a.track]?.short ?? a.track ?? '', roleLabel(c.game, a.primary), roleLabel(c.game, a.secondary),
      a.current?.text ?? S.shortRank(a.current), a.peak?.text ?? S.shortRank(a.peak),
      (a.days ?? []).map((x) => S.DAYS.find((y) => y[0] === x)?.[1] ?? x).join(', '), S.COMMITMENT.find((x) => x.id === a.commitment)?.label ?? '',
      (a.sessionAvail ?? []).map((sid) => (c.sessions[sid] ? `#${c.sessions[sid].no}` : null)).filter(Boolean).join(', '),
      S.stage(c, a).label, inv ? (INVITE[inv.invite.status] ?? inv.invite.status) : '', inv ? `#${inv.session.no}` : '', checked ? 'Yes' : 'No',
      S.trialsOf(c, a.uid).filter((t) => t.done).length, team?.name ?? '', team && c.announcement?.publishedAt ? 'Yes' : 'No', iso(a.submittedAt)];
    const p = require('./insights').participation(c, a.uid);
    row.push(p.attended, p.noShow, a.shortlist ? 'Yes' : '');
    if (internal) row.push(a.rec ? S.REC[a.rec]?.label ?? a.rec : '', a.decision === 'pending' ? 'Yes' : '', (a.notes ?? []).map((n) => `${iso(n.at)}${n.kind === 'eval' ? ' [evaluation]' : ''}${n.where ? ` (${n.where})` : ''}: ${n.text}`).join(' | '));
    out.push(row);
  }
  return out;
}

function screen(i, c, top) {
  const Manage = require('./manage');
  const view = Manage._view?.(i, c);
  const admin = S.isAdmin(i);
  const n = view ? view.list.length : S.activeApps(c).length;
  return U.screen(U.note(`📄 Export · ${GAMES[c.game].short} · ${c.name}${c.test ? ' (TEST)' : ''}`, [top,
    'A spreadsheet (CSV) that opens in Excel and Google Sheets: names, game accounts, ranks, roles, availability, invitations, check-ins, trial games and team placement.',
    '', `**Current list:** ${n} applicant${n === 1 ? '' : 's'} (your filters and search) · **Everyone:** ${S.activeApps(c).length}`,
    admin ? '**With internal observations** adds recommendations and observations. Keep that file private.' : '-# The version with internal observations is only for Recruitment Admins and the board.',
  ].filter((x) => x !== null && x !== undefined), 'info', 'Sent only to you. Never share it in a public channel. The bot\'s data stays the source of truth; editing the file changes nothing in the bot.'), [
    U.buttons([[`to:exportgo:${c.id}:list`, 'Current List', '📄', U.ButtonStyle.Primary, !n], [`to:exportgo:${c.id}:all`, 'Everyone', '📄', U.ButtonStyle.Secondary],
      [`to:exportgo:${c.id}:internal`, 'With Internal Observations', '🔒', U.ButtonStyle.Danger, !admin], [`to:apps:${c.id}`, 'Back', null, U.ButtonStyle.Secondary]]),
  ]);
}

async function onButton(i, c, action, which) {
  if (action === 'export') return U.show(i, screen(i, c));
  const internal = which === 'internal';
  if (internal && !S.isAdmin(i)) return U.show(i, screen(i, c, '⚠️ Only Recruitment Admins and the board can export internal observations.'));
  const Manage = require('./manage');
  const list = which === 'list' ? (Manage._view?.(i, c)?.list ?? S.activeApps(c)) : Object.values(c.apps).filter((a) => a.status !== 'withdrawn');
  const file = csv.attachment(rows(c, list, { internal }), `recruitment-${c.game}-${c.name}${internal ? '-internal' : ''}${c.test ? '-test' : ''}`);
  S.history(c, i.user.id, `exported ${list.length} applications to a spreadsheet${internal ? ' (with internal observations)' : ''}`);
  store.save();
  return i.reply({ flags: U.E, content: `📄 **${list.length}** applicant${list.length === 1 ? '' : 's'}${internal ? ' · 🔒 with internal observations: keep this file private' : ''}. Opens in Excel or Google Sheets.`, files: [file] });
}

module.exports = { rows, screen, onButton };
