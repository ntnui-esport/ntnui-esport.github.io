// If a command, button, menu or form takes longer than ~2 seconds, acknowledge it automatically so Discord's 3-second
// limit is never hit ("This interaction failed"). Handlers keep calling reply / update / editReply / showModal as
// usual; after an automatic acknowledgement those calls are translated so the result still lands in the right place.
//
// 2.1 rules (see tests/unit/defer.test.js):
//  • Buttons and menus (and forms sent from a message) are acknowledged with deferUpdate: nothing visible changes,
//    and the message the click came from is NOT replaced by a "thinking…" message.
//      - update(x)           → edits the message the click came from (a public panel stays public, for everyone)
//      - reply(x)            → a follow-up (private when the reply asked to be private)
//      - editReply(x)        → edits the message the click came from only when the handler asked for that (it called
//                              update / deferUpdate) or the click came from a private screen; otherwise it becomes a
//                              NEW private message, so private content never overwrites a public panel
//      - deferReply/deferUpdate → remembered, nothing sent (they were already covered)
//  • Commands and forms typed into a slash command are acknowledged with a private "thinking…" (deferReply), and later
//    answers edit it (as before 2.1).
//  • showModal: a form must be Discord's FIRST answer to a click. Calling showModal stops the timer at once, so a form
//    is never pre-empted. If the handler only gets to showModal after the automatic acknowledgement (very slow click),
//    the person gets a private note to press the button again instead of a silent failure.
//  • Races: a handler that started answering (reply/update/showModal/defer…) before the timer fired is never
//    acknowledged a second time; a handler that answers while the automatic acknowledgement is on its way waits for it.
const { MessageFlags } = require('discord.js');

const EPHEMERAL = MessageFlags.Ephemeral;
const flagsOf = (o) => Number((typeof o === 'object' && o?.flags) || 0);
const asObj = (opts) => (typeof opts === 'string' ? { content: opts } : { ...(opts ?? {}) });
/** Drop the "private" flag (it can't be used when editing), keep the others (e.g. the Components V2 layout flag). */
const strip = (opts) => { const o = asObj(opts); const f = flagsOf(o) & ~EPHEMERAL; if (f) o.flags = f; else delete o.flags; return o; };
const privateOf = (opts) => ({ ...asObj(opts), flags: flagsOf(opts) | EPHEMERAL });
const isComponent = (i) => !i.isChatInputCommand?.() && Boolean(i.isButton?.() || i.isAnySelectMenu?.() || (i.isModalSubmit?.() && i.isFromMessage?.()));
const fromPrivateMessage = (i) => Boolean(i.message?.flags?.has?.(EPHEMERAL));

const TOO_SLOW = 'That took a moment too long, so the form couldn\'t open. Press the button again: it will open straight away.';

function autoDefer(i, { after = 2000 } = {}) {
  let deferring = null; // the automatic acknowledgement on its way
  let auto = null; // null | 'update' (deferUpdate) | 'reply' (deferReply)
  let started = false; // the handler started answering by itself
  let intent = null; // after an automatic deferUpdate: 'update' (edit the source message) | 'reply' (a new message)
  let intentFlags = EPHEMERAL;
  let privateMsg = null; // the follow-up that stands in for the reply
  const orig = {
    reply: i.reply?.bind(i), update: i.update?.bind(i), editReply: i.editReply?.bind(i), followUp: i.followUp?.bind(i),
    deferReply: i.deferReply?.bind(i), deferUpdate: i.deferUpdate?.bind(i), showModal: i.showModal?.bind(i),
  };
  const mode = isComponent(i) && orig.deferUpdate ? 'update' : 'reply';
  const wait = async () => { if (deferring) await deferring; };
  const follow = async (opts) => {
    if (privateMsg && orig.editReply) return orig.editReply({ ...strip(opts), message: privateMsg.id ?? privateMsg });
    if (!orig.followUp) return orig.editReply?.(strip(opts));
    privateMsg = await orig.followUp(opts);
    return privateMsg;
  };

  if (orig.reply) {
    i.reply = async (opts) => {
      started = true;
      await wait();
      if (auto === 'update') return follow(opts);
      if (i.deferred && !i.replied && orig.editReply) return orig.editReply(strip(opts));
      return orig.reply(opts);
    };
  }
  if (orig.update) {
    i.update = async (opts) => {
      started = true;
      await wait();
      if (auto === 'update') { intent = 'update'; return orig.editReply(strip(opts)); }
      if (auto === 'reply' && i.deferred) return orig.editReply(strip(opts));
      return orig.update(opts);
    };
  }
  if (orig.editReply) {
    i.editReply = async (opts) => {
      await wait();
      if (auto !== 'update') return orig.editReply(opts);
      if (intent === 'update') return orig.editReply(strip(opts));
      if (privateMsg) return follow(opts);
      if (intent === null && fromPrivateMessage(i)) return orig.editReply(strip(opts)); // a private screen updates in place
      return follow(intent === 'reply' && !(intentFlags & EPHEMERAL) ? strip(opts) : privateOf(strip(opts)));
    };
  }
  if (orig.deferReply) {
    i.deferReply = async (o) => {
      started = true;
      await wait();
      if (auto === 'update') { intent = 'reply'; intentFlags = flagsOf(o); return null; }
      if (auto) return null;
      return orig.deferReply(o);
    };
  }
  if (orig.deferUpdate) {
    i.deferUpdate = async (o) => {
      started = true;
      await wait();
      if (auto === 'update') { intent ??= 'update'; return null; }
      if (auto) return null;
      return orig.deferUpdate(o);
    };
  }
  if (orig.showModal) {
    i.showModal = async (modal, o) => {
      started = true;
      clearTimeout(timer);
      await wait();
      if (!auto) return orig.showModal(modal, o);
      // too late for a form: say so privately instead of failing silently
      const note = { content: `⌛ ${TOO_SLOW}`, flags: EPHEMERAL };
      return auto === 'update' ? follow(note) : orig.editReply?.(strip(note));
    };
  }

  const timer = setTimeout(() => {
    if (started || i.deferred || i.replied) return;
    if (mode === 'update') {
      auto = 'update';
      deferring = orig.deferUpdate().catch(() => { auto = null; });
    } else if (orig.deferReply) {
      auto = 'reply';
      deferring = orig.deferReply({ flags: EPHEMERAL }).catch(() => { auto = null; });
    }
  }, after);
  return () => clearTimeout(timer);
}

module.exports = { autoDefer, TOO_SLOW };
