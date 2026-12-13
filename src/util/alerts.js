// Staff alerts: short, actionable messages for the board when something needs a person (a background job keeps
// failing, the data was loaded from a backup, a publication was interrupted …).
//
// They go to the board's channel (Board Panel → Setup), or the inhouse log channel when that isn't set. The same alert
// (same key) is sent at most once an hour, so an outage never floods the channel. Alerts never contain secrets or
// applicants' personal details: only what happened and what to do.

const store = require('../store');
const { card } = require('./ui');

const HOUR = 3_600_000;
const sentAt = new Map(); // `${gid}:${key}` → when
const history = []; // last 30 alerts, for the health screen

function targetChannelId(gid) {
  const g = store.guild(gid);
  return g.board?.channelId ?? g.inhouse?.logChannelId ?? null;
}

/** Send an alert to every server's board channel (or only gid). Never throws. Returns how many were sent. */
async function alert(client, { key, title, lines = [], kind = 'warn', gid = null, every = HOUR }) {
  history.push({ at: Date.now(), key, title });
  if (history.length > 30) history.shift();
  if (!client) return 0;
  let n = 0;
  for (const id of gid ? [gid] : store.guildIds()) {
    const k = `${id}:${key}`;
    if (Date.now() - (sentAt.get(k) ?? 0) < every) continue;
    const chId = targetChannelId(id);
    if (!chId) continue;
    sentAt.set(k, Date.now());
    const ch = await client.channels?.fetch(chId).catch(() => null);
    const ok = ch?.send ? await ch.send({ embeds: [card({ title, kind, lines, note: 'Bot alert · details in Staff Control Centre → Bot Health and the SparkedHost console' })], allowedMentions: { parse: [] } }).then(() => true).catch(() => false) : false;
    if (ok) n++;
  }
  return n;
}
const recentAlerts = () => [...history].reverse();

module.exports = { alert, recentAlerts, _reset: () => { sentAt.clear(); history.length = 0; } };
