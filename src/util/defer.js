// If a command, button, menu or form takes longer than ~2 seconds, show Discord's "thinking…" so the 3-second limit
// is never hit ("This interaction failed"). Later answers then automatically edit that "thinking…" message instead.
// For buttons and menus (2.0.2): a slow screen arrives as a new private message instead of replacing the old one,
// which is far better than a failed click. Handlers that defer by themselves keep working (a second defer is a no-op).
const { MessageFlags } = require('discord.js');

function autoDefer(i, { after = 2000 } = {}) {
  let deferring = null;
  let auto = false;
  const reply = i.reply?.bind(i);
  const update = i.update?.bind(i);
  const deferReply = i.deferReply?.bind(i);
  const deferUpdate = i.deferUpdate?.bind(i);
  const strip = (opts) => { const { flags, ...rest } = typeof opts === 'string' ? { content: opts } : (opts ?? {}); return rest; };
  i.reply = async (opts) => {
    if (deferring) await deferring;
    if (i.deferred && !i.replied) return i.editReply(strip(opts));
    return reply(opts);
  };
  if (update) {
    i.update = async (opts) => {
      if (deferring) await deferring;
      if (auto && i.deferred) return i.editReply(strip(opts));
      return update(opts);
    };
  }
  if (deferReply) i.deferReply = async (o) => { if (deferring) await deferring; if (auto) return null; return deferReply(o); };
  if (deferUpdate) i.deferUpdate = async (o) => { if (deferring) await deferring; if (auto) return null; return deferUpdate(o); };
  const timer = setTimeout(() => {
    if (!i.deferred && !i.replied && deferReply) {
      auto = true;
      deferring = deferReply({ flags: MessageFlags.Ephemeral }).catch(() => { auto = false; });
    }
  }, after);
  return () => clearTimeout(timer);
}

module.exports = { autoDefer };
