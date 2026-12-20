// Discord server events for tryout days: each game's tryout day (all planned or live sessions of a real, non-test
// round on the same date) gets ONE matching event in the server's Events list, e.g. "🎮 League of Legends Tryouts"
// on Sat 16 Jan from the tryout time set on the round (or the first session's start time). It is kept in sync by the tryouts tick and right after a manager
// creates, edits, cancels or ends a session: a moved session moves the event, a day with no sessions left (cancelled,
// ended, archived round) loses its event, and an event deleted by hand is made again.
//
// Stored on the round: c.dayEvents = { 'YYYY-MM-DD': { eventId, hash, error } }.
// The website's events feed reads Discord's events, so tryout days also show up there (that is intended).

const fs = require('fs');
const path = require('path');
const { GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel } = require('discord.js');
const { DateTime } = require('luxon');
const store = require('../../store');
const { TZ } = require('../../util/time');
const { GAMES } = require('./games');
const S = require('./state');

const OPEN_END_MS = 3 * 3_600_000; // Discord needs an end time; start-time-only sessions count as 3 hours
const SITE = 'https://ntnuiesport.com/tryouts/';
// Event covers (800x320, same style as the tryout posters; source in the project's posters folder). No dates on them,
// so they work every semester. COVER_V goes in the hash: bump it when the pictures change and every event updates.
const COVERS = path.join(__dirname, '..', '..', '..', 'assets', 'event-covers');
const COVER_V = 1;
const coverCache = {};
function coverOf(game) {
  if (!(game in coverCache)) { try { coverCache[game] = fs.readFileSync(path.join(COVERS, `tryouts-${game}.jpg`)); } catch { coverCache[game] = null; } }
  return coverCache[game];
}

const dayKey = (ms) => DateTime.fromMillis(ms, { zone: TZ }).toFormat('yyyy-LL-dd');
const roundWanted = (c) => !c.test && !['archived', 'completed'].includes(c.status);

/** The tryout days a round should have events for: { day: { start, end, sessions[], open } }. A day comes from the
 *  round's own tryout time (set in Round Settings) or from its sessions; sessions on that day take over its times. */
function days(c) {
  const out = {};
  if (!roundWanted(c)) return out;
  for (const t of S.tryoutTimes(c, { openEndMs: OPEN_END_MS })) {
    const end = t.end ?? t.start + OPEN_END_MS;
    const k = dayKey(t.start);
    const d = (out[k] ??= { start: t.start, end, sessions: [], open: false });
    d.start = Math.min(d.start, t.start);
    d.end = Math.max(d.end, end);
    if (t.s) d.sessions.push(t.s);
    if (!t.end) d.open = true;
  }
  return out;
}

function spec(c, day) {
  const g = GAMES[c.game];
  const open = day.open;
  const lines = [
    `${g.name} tryouts for NTNUI E-Sport (${c.name}).`,
    open ? 'The time shown is the planned start time.' : null,
    `Apply on the Team Recruitment panel on Discord or at ${SITE}. Invited players confirm in My Application.`,
  ].filter(Boolean);
  return {
    name: `🎮 ${g.name} Tryouts`.slice(0, 100),
    description: lines.join('\n').slice(0, 1000),
    scheduledStartTime: new Date(day.start),
    scheduledEndTime: new Date(day.end),
    entityMetadata: { location: 'NTNUI E-Sport Discord · tryout channels open shortly before' },
    ...(coverOf(c.game) ? { image: coverOf(c.game) } : {}),
  };
}
const hashOf = (x) => JSON.stringify([x.name, x.description, +x.scheduledStartTime, +x.scheduledEndTime, x.entityMetadata.location, x.image ? COVER_V : 0]);

async function guildOf(client, gid) {
  return client?.guilds?.cache?.get?.(gid) ?? await client?.guilds?.fetch?.(gid).catch(() => null) ?? null;
}
const why = (err) => (err?.code === 50013 || err?.code === 50001 ? 'I need the Manage Events permission to add tryouts to the server\'s Events.' : String(err?.message ?? err).slice(0, 150));

/** Bring one round's tryout-day events in line with its sessions. Returns { created, updated, removed, errors }. */
async function syncCampaign(client, gid, c) {
  const res = { created: 0, updated: 0, removed: 0, errors: 0 };
  if (!c) return res;
  const want = days(c);
  if (!Object.keys(want).length && !Object.keys(c.dayEvents ?? {}).length) return res;
  const have = (c.dayEvents ??= {});
  const guild = await guildOf(client, gid);
  if (!guild?.scheduledEvents) return res;
  // days that no longer have a session: remove their event
  for (const [k, ev] of Object.entries(have)) {
    if (want[k]) continue;
    try {
      if (ev.eventId) await guild.scheduledEvents.delete(ev.eventId).catch((err) => { if (err?.code !== 10070) throw err; });
      delete have[k];
      res.removed++;
    } catch (err) { ev.error = why(err); res.errors++; }
  }
  for (const [k, day] of Object.entries(want)) {
    const x = spec(c, day);
    const hash = hashOf(x);
    const ev = (have[k] ??= { eventId: null, hash: null, error: null });
    try {
      if (ev.eventId) {
        try {
          if (hash === ev.hash) { await guild.scheduledEvents.fetch(ev.eventId); ev.error = null; continue; } // still there?
          await guild.scheduledEvents.edit(ev.eventId, x);
          Object.assign(ev, { hash, error: null });
          res.updated++;
          continue;
        } catch (err) {
          if (err?.code !== 10070) throw err; // deleted by hand: make it again
          ev.eventId = null;
        }
      }
      const made = await guild.scheduledEvents.create({
        ...x,
        privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly, // everyone in the server sees it
        entityType: GuildScheduledEventEntityType.External,
        reason: `Tryouts: ${c.name} (${k})`,
      });
      Object.assign(ev, { eventId: made.id, hash, error: null });
      res.created++;
    } catch (err) { ev.error = why(err); res.errors++; }
  }
  store.save();
  return res;
}

/** The event (and any problem) for the day a session is on. */
const eventFor = (c, s) => c.dayEvents?.[dayKey(s.start)] ?? null;

/** Background: every round in every server. */
async function tick(client, ctx) {
  const alive = () => !ctx || ctx.alive();
  for (const gid of store.guildIds()) {
    const r = store.guild(gid).recruitment;
    if (!r?.campaigns) continue;
    for (const c of Object.values(r.campaigns)) {
      if (!alive()) return;
      await syncCampaign(client, gid, c);
    }
  }
}

module.exports = { coverOf, syncCampaign, tick, spec, days, dayKey, eventFor, OPEN_END_MS };
