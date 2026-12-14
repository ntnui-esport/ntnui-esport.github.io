// Team Check-In: players answering — from the team chat message or from their DM — and their optional note.

const { MessageFlags } = require('discord.js');
const store = require('../../store');
const S = require('./state');
const R = require('./render');
const Send = require('./send');
const U = require('../tryouts/ui');

const THANKS = {
  stay: (t) => `Awesome, you're **staying** on **${t.name}**. See you next semester! 🎉`,
  leave: (t) => `Thanks for letting us know that you're **leaving** **${t.name}**. Thank you for playing with us! 💜 Want to tell the board anything (why, or if you'd like a different team)? Add a note, it's optional.`,
  unsure: (t) => `Got it: you're **not sure yet** about **${t.name}**. You can change your answer any time before the deadline. A note helps the board plan (optional).`,
};

/** Who may answer for a team: the people who were on it at the start, and anyone who has the team role now. */
function onTeam(i, t) {
  if (t.players[i.user.id] && !t.players[i.user.id].gone) return true;
  return Boolean(t.roleId && i.member?.roles?.cache?.has?.(t.roleId));
}

function setAnswer(x, t, uid, answer, { name, by } = {}) {
  const p = (t.players[uid] ??= { name: name ?? uid, answer: null, note: null, at: null, by: null, dm: null, gone: false });
  p.gone = false;
  if (name) p.name = name;
  p.answer = answer;
  p.at = answer ? Date.now() : null;
  p.by = by ?? null;
  store.save();
  return p;
}

const noteModal = (id, p, t) => U.modal(id, 'Note for the Board', [
  U.textField('note', `About ${t.name}`, { long: true, required: false, max: 300, value: p?.note ?? '',
    hint: 'Optional. Only the board sees it.', placeholder: 'E.g. "Exchange semester", "Want to try a casual team", "Depends on my timetable"' }),
]);

// ── From the team chat ───────────────────────────────────────
async function onTeamButton(i, parts) {
  const [, action, rid, key, a] = parts;
  const x = S.run(i.guildId, rid);
  const t = x?.teams[key];
  if (!x || !t) return U.sayNew(i, '⚠️ Old Check-In', 'This check-in doesn\'t exist anymore.', 'quiet');
  if (x.status !== 'open') return U.sayNew(i, '🔒 Check-In Closed', `The ${x.name} check-in is closed. If something changed, tell the board (open a ticket).`, 'quiet');
  if (!onTeam(i, t)) return U.sayNew(i, '👀 Not Your Team', `Only players on **${t.name}** can answer here. If you're on this team, ask the board to give you the team role.`, 'quiet');
  const name = i.member?.displayName ?? i.user.globalName ?? i.user.username;
  if (action === 'note') {
    t.players[i.user.id] ??= { name, answer: null, note: null, at: null, by: null, dm: null, gone: false };
    return i.showModal(noteModal(`ci:m:note:${rid}:${key}`, t.players[i.user.id], t));
  }
  if (!S.ANSWERS[a]) return null;
  setAnswer(x, t, i.user.id, a, { name });
  Send.changed(i.client, i.guildId, x, t);
  return U.sayNew(i, `${S.ANSWERS[a].emoji} Answer Saved`, THANKS[a](t), a === 'stay' ? 'good' : 'info',
    [U.buttons([[`ci:note:${rid}:${key}`, 'Add a Note', '📝', U.ButtonStyle.Secondary]])]);
}

async function onNoteModal(i, parts) { // ci:m:note:rid:key
  const [, , , rid, key] = parts;
  const x = S.run(i.guildId, rid);
  const t = x?.teams[key];
  if (!x || !t || x.status !== 'open') return U.sayNew(i, '🔒 Check-In Closed', 'This check-in is closed, so the note wasn\'t saved.', 'quiet');
  if (!onTeam(i, t)) return U.sayNew(i, '👀 Not Your Team', `Only players on **${t.name}** can add a note here.`, 'quiet');
  const p = (t.players[i.user.id] ??= { name: i.member?.displayName ?? i.user.username, answer: null, note: null, at: null, by: null, dm: null, gone: false });
  p.note = U.text(i, 'note').slice(0, 300) || null;
  store.save();
  Send.changed(i.client, i.guildId, x, t);
  return U.sayNew(i, '📝 Note Saved', p.note ? `The board will see: *${p.note}*${p.answer ? '' : '\n\nDon\'t forget to press **Staying**, **Leaving** or **Not Sure Yet** too.'}` : 'Your note was removed.', 'good');
}

// ── From a DM ────────────────────────────────────────────────
function dmContext(i, gid, rid, key) {
  const x = S.run(gid, rid);
  const t = x?.teams[key];
  if (!x || !t) return { error: 'This check-in doesn\'t exist anymore.' };
  const p = t.players[i.user.id];
  if (!p || p.gone) return { error: `You're not on **${t.name}** anymore, so there's nothing to answer. If that's wrong, tell the board.` };
  return { x, t, p };
}
const dmScreen = (i, payload) => (i.message ? i.update(payload) : i.reply(payload));

async function onDmButton(i, parts) {
  const [, action, gid, rid, key, a] = parts;
  const c = dmContext(i, gid, rid, key);
  if (c.error) return i.reply({ embeds: [U.note('⚠️ Check-In', c.error, 'quiet')] });
  const { x, t, p } = c;
  if (x.status !== 'open') return dmScreen(i, R.dmMessage(gid, x, t, i.user.id));
  if (action === 'dmnote') return i.showModal(noteModal(`ci:dmnm:${gid}:${rid}:${key}`, p, t));
  if (!S.ANSWERS[a]) return null;
  setAnswer(x, t, i.user.id, a);
  Send.changed(i.client, gid, x, t);
  return dmScreen(i, R.dmMessage(gid, x, t, i.user.id, { top: THANKS[a](t) }));
}

async function onDmNoteModal(i, parts) { // ci:dmnm:gid:rid:key
  const [, , gid, rid, key] = parts;
  const c = dmContext(i, gid, rid, key);
  if (c.error || c.x.status !== 'open') return i.reply({ embeds: [U.note('⚠️ Check-In', c.error ?? 'This check-in is closed, so the note wasn\'t saved.', 'quiet')] });
  c.p.note = U.text(i, 'note').slice(0, 300) || null;
  store.save();
  Send.changed(i.client, gid, c.x, c.t);
  const payload = R.dmMessage(gid, c.x, c.t, i.user.id, { top: c.p.note ? '📝 Note saved. Only the board sees it.' : '📝 Note removed.' });
  return i.isFromMessage?.() ? i.update(payload) : i.reply({ ...payload, flags: undefined });
}

module.exports = { onTeamButton, onNoteModal, onDmButton, onDmNoteModal, setAnswer, onTeam, THANKS, E: MessageFlags.Ephemeral };
