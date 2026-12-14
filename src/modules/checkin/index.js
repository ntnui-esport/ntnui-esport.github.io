// ─── 📋 Team Check-In ────────────────────────────────────────
// Asks every team's players if they're staying next semester, and gives the board one live overview.
// Board Panel → 📋 Team Check-In. Guide: docs/CHECK-IN.md.
//
// Files:
//   state.js    the data, the team list (aktivHverdag teams + Tryouts teams), counting, names and dates
//   render.js   the team-chat question, the DM, the live overview, the spreadsheet export
//   send.js     Discord work: team members, posting, DMs, reminders, refreshing, closing, the 30-second tick
//   answers.js  players answering (team chat or DM) and their note
//   manage.js   the board's screens, the start wizard and test mode
//
// Every button and form id starts with "ci:". DM buttons start with "ci:dm" and carry the server id.

const Manage = require('./manage');
const Answers = require('./answers');
const Send = require('./send');
const U = require('../tryouts/ui');

const PLAYER = new Set(['ans', 'note']);

async function onButton(i) {
  const parts = i.customId.split(':');
  const action = parts[1];
  if (action === 'dmans' || action === 'dmnote') return Answers.onDmButton(i, parts);
  if (PLAYER.has(action)) return Answers.onTeamButton(i, parts);
  const r = await Manage.onButton(i, parts);
  if (r === null) return U.sayNew(i, '⚠️ Old Button', 'That button is from an older version. Open the panel again.', 'quiet');
  return r;
}
async function onModal(i) {
  const parts = i.customId.split(':');
  if (parts[1] === 'dmnm') return Answers.onDmNoteModal(i, parts);
  if (parts[2] === 'note') return Answers.onNoteModal(i, parts);
  return Manage.onModal(i, parts);
}

module.exports = {
  name: 'checkin', prefix: 'ci', commands: [], commandNames: [], onButton, onModal, tick: Send.tick,
  statusLine: Manage.statusLine, homeScreen: Manage.homeScreen,
};
