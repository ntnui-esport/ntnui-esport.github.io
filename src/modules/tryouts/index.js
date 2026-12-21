// ─── 🏆 Team Recruitment & Tryouts ───────────────────────────
// Helps Tryout Managers recruit players, run tryout sessions and form permanent teams. It automates the admin work
// (forms, invitations, reminders, channels, roles, announcements); every decision stays with the managers.
//
// Files (docs/RECRUITMENT.md has the full guide):
//   games.js     what each game asks (League, Valorant, CS2, Overwatch, Deadlock), roles, trial slots, ranks, links
//   state.js     the data, permissions (Recruitment Admin / Tryout Manager per game), statuses and counts
//   apply.js     public panel, application forms, My Application, FAQ, Contact Tryout Managers
//   manage.js    🏆 Tryouts Panel screens: rounds, dashboard, setup, applications, applicant profiles, observations
//   sessions.js  tryout sessions, invitations, another-time requests, reminders, check-in, session channels
//   lobby.js     manual trial lobby builder, game cards, team voice channels, rotation overview
//   teams.js     team formation, the announcement screen and text, role-assignment overview
//   publish.js   publishing in stages: preflight, hidden preparation, checks, then the reveal (resumable)
//   testmode.js  test rounds with fake applicants, and the clean-up
//   privacy.js   personal data: Delete Personal Data, forget one applicant, retention rules, redacted Discord backups
//   lifecycle.js ONE place that decides whether an action is still allowed (old buttons, DMs and web pages included)
//   service.js   what applicants can do, shared by Discord and the website (checks, saving, notifications)
//   insights.js  shortlist, compare, evaluation template, handover notes, attendance, returning players, completion check
//   web/         the website side: recruitment API, Discord sign-in, and the Tryouts page script (see docs/WEBSITE.md)
//
// Every button and form id starts with "to:". DM buttons start with "to:dm" (and carry the server id).

const Apply = require('./apply');
const Manage = require('./manage');
const Sessions = require('./sessions');
const Lobby = require('./lobby');
const Teams = require('./teams');
const Publish = require('./publish');
const Privacy = require('./privacy');
const Test = require('./testmode');
const Insights = require('./insights');
const U = require('./ui');
const { report } = require('../../util/safe');

const ROUTES = {
  apply: ['pick', 'apply', 'app', 'edit', 'step', 'discard', 'submit', 'mine', 'avail', 'faq', 'contact', 'withdraw', 'withdrawyes', 'conf', 'resched', 'reply'],
  manage: ['rounds', 'hub', 'games', 'gamepick', 'game', 'dash', 'dashpick', 'tools', 'af', 'setup', 'setpick', 'setgame', 'setv', 'setclear', 'postpanel', 'new', 'newtest', 'cset', 'cedit', 'cfaq', 'ctracks', 'copen', 'cclose', 'carch', 'cpurge', 'cpurgeyes', 'ccopy', 'preview', 'apps', 'afilter', 'aclear', 'apage', 'asort', 'aopen', 'a', 'ahist', 'aforget', 'aforgetyes', 'arev', 'adir', 'arec', 'anote', 'ainv', 'adec', 'apend',
    'afg', 'afset', 'asearch', 'aquick', 'arevn', 'abulk', 'abulkprep', 'abulkinv', 'abulkgo', 'export', 'exportgo', 'guide'],
  sessions: ['sess', 'snew', 'rs', 'rspick', 'ainvgo', 'sopen', 's', 'sedit', 'smgr', 'smgrset', 'sinv', 'sinvpick', 'sinvsend', 'sinvs', 'sinvx', 'sremind', 'scancel', 'scancelyes', 'sstart', 'sopenvc', 'sci', 'sciset', 'scivc', 'send', 'sendyes', 'sply'],
  lobby: ['rot', 'rotpick', 'rotpage', 'gnew', 'gopen', 'g', 'gmore', 'gslot', 'gfil', 'gpl', 'gclr', 'gclrt', 'gcopy', 'gtime', 'gprev', 'gnote', 'gcancel', 'gpub', 'gdisc', 'gmove', 'gret', 'gdone'],
  teams: ['tf', 'tun', 'tnew', 'topen', 'tann', 'tprev', 'tdmprev', 'ttext', 'tpubask', 'tpubyes', 'tretry', 't', 'tedit', 'tmem', 'tdel', 'tdelyes', 'tadd', 'trole', 'tcap', 'tsub', 'tagree', 'trem', 'tmove', 'tra', 'traall', 'traone', 'traretry', 'tradis', 'tpubstop', 'tlink', 'tlinkset', 'tunlink'],
  test: ['test', 'treal', 'tadd10', 'tqs', 'tcin', 'tclean', 'tcleanyes'],
  insights: Insights.ROUTES,
};
const MODAL_ROUTES = {
  apply: ['step', 'avail', 'contact', 'reply', 'rs'],
  manage: ['new', 'newtest', 'setrem', 'setname', 'setret', 'cedit', 'cfaq', 'note', 'asearch'],
  sessions: ['snew', 'sedit'],
  lobby: ['gtime'],
  teams: ['tnew', 'tedit', 'ttext'],
  insights: Insights.MODAL_ROUTES,
};
const FILES = { apply: Apply, manage: Manage, sessions: Sessions, lobby: Lobby, teams: Teams, test: Test, insights: Insights };
const owner = (table, action) => Object.keys(table).find((k) => table[k].includes(action));

async function onButton(i) {
  const parts = i.customId.split(':');
  const action = parts[1];
  if (action === 'dmconf' || action === 'dmresched') return Sessions.applicantAnswer(i, action, parts[2], parts[3], parts[4], parts[5]); // parts[5] = session version (old DMs: none)
  const file = owner(ROUTES, action);
  if (!file) return U.sayNew(i, '⚠️ Old Button', 'That button is from an older version. Open the panel again.', 'quiet');
  return FILES[file].onButton(i, parts);
}
async function onModal(i) {
  const parts = i.customId.split(':');
  if (parts[1] === 'dmrs') return Sessions.onRescheduleModal(i, parts);
  const file = owner(MODAL_ROUTES, parts[2]);
  if (!file) return U.sayNew(i, '⚠️ Form Expired', 'That form is from an older version. Open it again.', 'quiet');
  return FILES[file].onModal(i, parts);
}

// Each part runs on its own (one failing never stops the others), stops between steps when the scheduler asks
// (ctx.alive()), and failures are passed on to the scheduler so they count for its retries and staff alerts.
async function tick(client, ctx) {
  const alive = () => !ctx || ctx.alive();
  const failed = [];
  const part = async (name, fn) => { if (!alive()) return; try { await fn(); } catch (err) { report(`tryouts ${name}`, err); failed.push(`${name}: ${err?.message ?? err}`); } };
  await part('deadlines', () => Manage.tick(client));
  await part('reminders', () => Sessions.tick(client, ctx));
  await part('publishing', () => Publish.tick(client, ctx));
  await part('events', () => require('./events').tick(client, ctx));
  await part('retention', () => Privacy.tick(client, ctx));
  if (failed.length) throw new Error(`recruitment background work failed (${failed.join('; ')})`);
}

/** The website (Tryouts page + recruitment API) is served by the bot's web server; start it if nothing else has. */
function init(client) {
  try { require('../inhouse/draftweb').start(client); } catch (err) { console.error('[tryouts] web server', err); }
}

module.exports = {
  name: 'tryouts', prefix: 'to', commands: [], commandNames: [], onButton, onModal, tick, init,
  statusLine: Manage.statusLine, panelMessage: Apply.panelMessage, ROUTES, MODAL_ROUTES,
};
