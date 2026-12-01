// If a command takes longer than ~2 seconds, show Discord's "thinking…" so the 3-second limit is never hit.
// Later replies then automatically edit that "thinking…" message instead.
const { MessageFlags } = require('discord.js');

function autoDefer(i) {
  let deferring = null;
  const reply = i.reply.bind(i);
  i.reply = async (opts) => {
    if (deferring) await deferring;
    if (i.deferred && !i.replied) {
      const { flags, ...rest } = typeof opts === 'string' ? { content: opts } : opts;
      return i.editReply(rest);
    }
    return reply(opts);
  };
  const timer = setTimeout(() => {
    if (!i.deferred && !i.replied) deferring = i.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
  }, 2000);
  return () => clearTimeout(timer);
}

module.exports = { autoDefer };
