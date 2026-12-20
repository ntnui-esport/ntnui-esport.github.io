// Telling Discord errors apart (2.0): "it's really gone" vs "Discord had a hiccup" vs "I'm not allowed".
//
// Repairs and re-posts must only happen when a message or channel is GONE. A timeout, a 5xx or a rate limit means
// "try again later": posting a new panel then would leave two behind once Discord recovers.
const GONE = new Set([10003, 10004, 10008, 10013, 10007, 10011]); // unknown channel / guild / message / user / member / role
const DENIED = new Set([50001, 50013, 50007, 160002]); // missing access / missing permissions / cannot DM / cannot reply
const EXPIRED = new Set([10062, 40060]); // unknown interaction (older than 3 s / 15 min), already acknowledged

const code = (err) => Number(err?.code ?? err?.rawError?.code ?? 0);
const isGone = (err) => GONE.has(code(err)) || /Unknown (Channel|Message|Guild|Member|User|Role)/i.test(String(err?.message ?? ''));
const isDenied = (err) => DENIED.has(code(err)) || /Missing (Access|Permissions)/i.test(String(err?.message ?? ''));
const isExpired = (err) => EXPIRED.has(code(err)) || /Unknown interaction|already been acknowledged/i.test(String(err?.message ?? ''));
/** A hiccup worth retrying later: Discord 5xx, rate limit, timeout, network. */
const isTransient = (err) => {
  const st = Number(err?.status ?? err?.httpStatus ?? 0);
  return st >= 500 || st === 429 || /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|other side closed|UND_ERR|AbortError|aborted|timeout/i.test(`${err?.code ?? ''} ${err?.name ?? ''} ${err?.message ?? ''}`);
};
/** 'gone' | 'denied' | 'temporary' | 'other' (e.g. an old-style message that can't be edited into the new layout) */
const kind = (err) => (isGone(err) ? 'gone' : isDenied(err) ? 'denied' : isTransient(err) || !err ? 'temporary' : 'other');

/**
 * Fetch a channel and tell why it failed. Returns { channel } or { error: 'gone'|'denied'|'temporary', err }.
 */
async function fetchChannel(client, id) {
  if (!id) return { error: 'gone' };
  try {
    const channel = await client.channels.fetch(id);
    return channel ? { channel } : { error: 'gone' };
  } catch (err) { return { error: kind(err), err }; }
}
/** Fetch a message in a channel the same way. */
async function fetchMessage(channel, id) {
  if (!channel?.messages?.fetch || !id) return { error: 'gone' };
  try {
    const message = await channel.messages.fetch(id);
    return message ? { message } : { error: 'gone' };
  } catch (err) { return { error: kind(err), err }; }
}

module.exports = { code, isGone, isDenied, isExpired, isTransient, kind, fetchChannel, fetchMessage };
