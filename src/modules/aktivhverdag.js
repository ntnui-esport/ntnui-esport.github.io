// ─── 7. aktivHverdag duty (team dugnad) ─────────────────────
// Each semester the board opens a sign-up panel. One member per team signs the team up, becomes the team's
// aktivHverdag captain, picks their evening(s) and proposes a game the team can coach — the board approves it.
//
// For every shift the bot then:
//   • posts a sign-up in the team's chat ("Joining" / "Not joining" / "🎮 Set game") and sends reminders —
//     if the team is short it pings the whole team (and warns the board), otherwise only the people joining;
//   • creates a Discord scheduled event two weeks before (configurable) and keeps it in sync. The club website
//     reads these events, so the name always contains "aktivHverdag" and the description starts with
//       Game: …   Team: …   Hosts: x/y joining
//
// "New semester" archives the old one, removes the captain roles and starts fresh.
// Shifts can still be added by hand with "Add aktivHverdag Shifts" — they get events and reminders too.

const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags,
  ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, FileUploadBuilder,
  GuildScheduledEventEntityType, GuildScheduledEventPrivacyLevel,
} = require('discord.js');
const { DateTime } = require('luxon');
const store = require('../store');
const { colors, aktivHverdag: defaults } = require('../config');
const { ok, fail, respond, rolePing } = require('../util/embeds');
const { TZ, parseOffsets, humanOffset, ts } = require('../util/time');
const COVER = () => require('./aktivcover');

const HOUR = 3_600_000;
const newId = () => Math.random().toString(36).slice(2, 7);
const EVENT_TEXT =
  'A free, beginner-friendly gaming evening hosted by NTNUI E-Sport as part of aktivHverdag (NTNUI aktivCampus). ' +
  'Everyone is welcome — no experience or equipment needed. Come by, try the game and meet new people!';

// ── Helpers ─────────────────────────────────────────────────
const ak = (gid) => {
  const a = store.guild(gid).aktiv;
  a.settings ??= {}; a.shifts ??= {}; a.teams ??= {}; a.teamRoles ??= {}; a.archive ??= [];
  return a;
};
function settingsOf(gid) {
  return { eventMinutes: 90, eventLead: '14d', ...defaults, ...store.guild(gid).aktiv.settings };
}
const eventLead = (s) => parseLead(s.eventLead ?? '14d') ?? 14 * 24 * HOUR;

/** "2026-11-12", "12.11.2026", "12.11" (next occurrence), "12/11/2026" → "2026-11-12" or null */
function parseDate(input) {
  const s = String(input).trim();
  for (const f of ['yyyy-MM-dd', 'dd.MM.yyyy', 'd.M.yyyy', 'dd/MM/yyyy', 'd/M/yyyy']) {
    const dt = DateTime.fromFormat(s, f, { zone: TZ });
    if (dt.isValid) return dt.toISODate();
  }
  for (const f of ['dd.MM', 'd.M', 'dd/MM', 'd/M']) {
    let dt = DateTime.fromFormat(s, f, { zone: TZ });
    if (dt.isValid) {
      if (dt.endOf('day') < DateTime.now().setZone(TZ)) dt = dt.plus({ years: 1 });
      return dt.toISODate();
    }
  }
  return null;
}
/** "week 4 2027" / "uke 4" / "w4 2027" → that week's Wednesday (or `weekday`), or a normal date. */
function parseStart(input, weekday = 3) {
  const m = String(input).trim().toLowerCase().match(/^(?:week|uke|veke|w|u)\s*(\d{1,2})(?:\s*[,/-]?\s*(\d{4}))?$/);
  if (m) {
    const now = DateTime.now().setZone(TZ);
    let year = Number(m[2] ?? now.weekYear);
    let dt = DateTime.fromObject({ weekYear: year, weekNumber: Number(m[1]), weekday }, { zone: TZ });
    if (!m[2] && dt.endOf('day') < now) { year += 1; dt = DateTime.fromObject({ weekYear: year, weekNumber: Number(m[1]), weekday }, { zone: TZ }); }
    return dt.isValid ? dt.toISODate() : null;
  }
  return parseDate(input);
}

const validTime = (t) => /^([01]?\d|2[0-3])[:.][0-5]\d$/.test(String(t).trim());
const normTime = (t) => String(t).trim().replace('.', ':').padStart(5, '0');
const startOf = (shift, s) => DateTime.fromISO(`${shift.date}T${shift.time ?? s.time}`, { zone: TZ }).toMillis();
const endTime = (s) => DateTime.fromISO(`2000-01-01T${s.time}`).plus({ minutes: s.eventMinutes }).toFormat('HH:mm');
const mapsUrl = (loc) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc)}`;
const short = (iso) => DateTime.fromISO(iso, { zone: TZ }).setLocale('en-GB').toFormat('ccc dd.MM');

function names(ids) {
  if (!ids.length) return '*nobody yet*';
  const t = ids.map((id) => `<@${id}>`).join('\n');
  return t.length > 1024 ? `${ids.length} people` : t;
}
function staffBar(n, min) {
  const size = Math.max(min, Math.min(n, 10));
  return Array.from({ length: size }, (_, k) => (k < n ? '🟩' : '⬜')).join('');
}
const hasPerm = (i, p) => { try { return Boolean(i.member?.permissions?.has?.(p)); } catch { return false; } };
const isBoard = (i) => hasPerm(i, PermissionFlagsBits.ManageEvents) || hasPerm(i, PermissionFlagsBits.Administrator) ||
  (() => { try { return require('./board').isBoard(i); } catch { return false; } })();

/** The game for a shift: { name, status: 'approved' | 'pending' | null }. Stored per team. */
function gameOf(gid, roleId) {
  const t = ak(gid).teams[roleId];
  return t?.game ? { name: t.game, status: t.gameStatus ?? 'pending' } : { name: null, status: null };
}
const approvedGame = (gid, roleId) => { const g = gameOf(gid, roleId); return g.status === 'approved' ? g.name : null; };

async function guildOf(client, gid) {
  return client.guilds?.cache?.get?.(gid) ?? await client.guilds?.fetch?.(gid).catch(() => null) ?? null;
}
const roleName = (guild, roleId) => guild?.roles?.cache?.get?.(roleId)?.name ?? 'NTNUI E-Sport team';

// ── The team's sign-up post ─────────────────────────────────
function render(shift, s, gid) {
  const start = startOf(shift, s);
  const location = shift.location ?? s.location;
  const min = s.minPerTeam;
  const n = shift.joining.length;
  const staffed = n >= min;

  let statusLine;
  let color;
  if (shift.finished) {
    statusLine = staffed ? '🏁 **Session complete — thank you for your effort!** 💙' : '🏁 **Session over.**';
    color = colors.muted;
  } else if (staffed) {
    statusLine = `✅ **Covered!** ${n} member${n > 1 ? 's' : ''} joining. More hands are always welcome.`;
    color = colors.success;
  } else {
    statusLine = `⚠️ **${min - n} more ${min - n === 1 ? 'member is' : 'members are'} needed** from <@&${shift.roleId}>.`;
    color = colors.danger;
  }

  const game = gid ? gameOf(gid, shift.roleId) : { name: null };
  const gameText = game.name
    ? (game.status === 'approved' ? `**${game.name}**` : `${game.name}\n-# ⏳ waiting for board approval`)
    : '*Not set yet — tap 🎮 Set game*';
  const desc = s.description.replaceAll('{team}', `<@&${shift.roleId}>`).replaceAll('{min}', String(min));
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: 'NTNUI E-Sport • aktivHverdag' })
    .setTitle('📋 aktivHverdag — team duty')
    .setDescription(`${desc}\n\n${statusLine}`)
    .addFields(
      { name: '📅 When', value: `${ts(start, 'F')}\n${ts(start, 'R')}`, inline: true },
      { name: '📍 Where', value: `[${location}](${mapsUrl(location)})`, inline: true },
      { name: '🎮 Game', value: gameText, inline: true },
      { name: '👥 Staffing', value: `${n} / ${min} required\n${staffBar(n, min)}`, inline: true },
      { name: `✅ Joining (${n})`, value: names(shift.joining), inline: true },
      { name: `❌ Not joining (${shift.notJoining.length})`, value: names(shift.notJoining), inline: true },
    )
    .setFooter({ text: `Shift ID: ${shift.id} • You can change your answer at any time` });
  if (shift.note) embed.addFields({ name: '📝 Note from the board', value: shift.note.slice(0, 1024) });

  const done = Boolean(shift.finished);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ah:join').setLabel('Joining').setEmoji('✅').setStyle(ButtonStyle.Primary).setDisabled(done),
    new ButtonBuilder().setCustomId('ah:leave').setLabel('Not joining').setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(done),
    new ButtonBuilder().setCustomId(`ah:setgame:${shift.roleId}`).setLabel('Set game').setEmoji('🎮').setStyle(ButtonStyle.Secondary).setDisabled(done),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Directions').setEmoji('📍').setURL(mapsUrl(location)),
  );
  return { embeds: [embed], components: [row] };
}

const DEFAULT_POST_BEFORE = 7 * 24 * HOUR;
function postAt(shift, s) {
  const before = shift.postBefore ?? parseLead(s.postBefore ?? '7d') ?? DEFAULT_POST_BEFORE;
  return startOf(shift, s) - before;
}
/** "7d" / "3d 12h" / "now" → ms, or null if unreadable. */
function parseLead(text) {
  const t = String(text).trim().toLowerCase();
  if (['now', '0', 'immediately', 'straight away'].includes(t)) return 0;
  const parts = parseOffsets(t.replace(/\s+/g, ','));
  return parts ? parts.reduce((a, b) => a + b, 0) : null;
}

async function postShift(client, gid, shift, s) {
  const channel = await client.channels.fetch(shift.channelId).catch(() => null);
  if (!channel) return false;
  const msg = await channel.send({ ...rolePing(gid, shift.roleId), ...render(shift, s, gid) }).catch(() => null);
  if (!msg) return false;
  shift.messageId = msg.id;
  shift.postedAt = Date.now();
  return true;
}
async function refresh(client, shift, s, gid) {
  if (!shift.messageId) return;
  const channel = await client.channels.fetch(shift.channelId).catch(() => null);
  await channel?.messages.edit(shift.messageId, render(shift, s, gid)).catch(() => {});
}
async function deleteShift(client, gid, shift) {
  delete ak(gid).shifts[shift.id];
  if (shift.messageId) {
    const channel = await client.channels.fetch(shift.channelId).catch(() => null);
    await channel?.messages.delete(shift.messageId).catch(() => {});
  }
  await deleteEvent(client, gid, shift);
}

// ── Discord scheduled events (read by the club website) ─────
/** What the event should look like right now. */
function eventSpec(guild, gid, shift, s) {
  const team = roleName(guild, shift.roleId);
  const game = approvedGame(gid, shift.roleId);
  const start = startOf(shift, s);
  const location = shift.location ?? s.location;
  const description = [
    `Game: ${game ?? 'To be announced'}`,
    `Team: ${team}`,
    `Hosts: ${shift.joining.length}/${s.minPerTeam} joining`,
    '',
    shift.note ? `${EVENT_TEXT}\n\n${shift.note}` : EVENT_TEXT,
  ].join('\n').slice(0, 1000);
  return {
    name: `aktivHverdag – ${game ?? team}`.slice(0, 100),
    description,
    scheduledStartTime: new Date(start),
    scheduledEndTime: new Date(start + s.eventMinutes * 60_000),
    entityMetadata: { location: location.slice(0, 100) },
  };
}

/** Warn the board (at most every 6 hours) that the bot can't manage events. Never throws. */
async function warnPerm(client, gid) {
  const a = ak(gid);
  if (Date.now() - (a.eventWarnAt ?? 0) < 6 * HOUR) return;
  a.eventWarnAt = Date.now();
  store.save();
  console.warn('[aktivhverdag] missing the Manage Events permission — Discord events for aktivHverdag are paused.');
  const s = settingsOf(gid);
  const target = s.alertChannelId ?? store.guild(gid).inhouse?.logChannelId;
  if (!target) return;
  const ch = await client.channels.fetch(target).catch(() => null);
  await ch?.send({ embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🔒 I Can\'t Create aktivHverdag Events')
    .setDescription('I don\'t have permission to create Discord events, so aktivHverdag sessions **won\'t show up in the event list or on the website**.\n\n' +
      '**Fix:** Server Settings → Roles → my role → turn on **Create Events** and **Manage Events**. I\'ll catch up by myself within a minute.\n' +
      '-# Sign-ups and reminders keep working as normal.')] }).catch(() => {});
}

/**
 * Create / update / recreate the Discord event for a shift.
 * Events appear `eventLead` before the session (default two weeks) so the event list isn't cluttered.
 * Returns 'created' | 'updated' | 'ok' | 'later' | 'skip' | 'noperm' | 'error'.
 */
async function syncEvent(client, gid, shift, s, { force = false } = {}) {
  const start = startOf(shift, s);
  if (shift.finished || start <= Date.now()) return 'skip';
  if (!shift.eventId && Date.now() < start - eventLead(s)) return 'later';
  const guild = await guildOf(client, gid);
  if (!guild?.scheduledEvents) return 'skip';
  const spec = eventSpec(guild, gid, shift, s);
  const hash = JSON.stringify([spec.name, spec.description, +spec.scheduledStartTime, +spec.scheduledEndTime, spec.entityMetadata.location]);
  const game = approvedGame(gid, shift.roleId);
  const coverKey = JSON.stringify([game, roleName(guild, shift.roleId), start, s.eventMinutes, spec.entityMetadata.location, game ? COVER().picVersion(gid, game) : 0]);
  const withCover = async () => { // 🖼️ only rendered and uploaded when it changes
    if (shift.eventId && coverKey === shift.coverKey) return;
    const png = await COVER().render({ gid, game, team: roleName(guild, shift.roleId), start, minutes: s.eventMinutes, location: spec.entityMetadata.location, seed: shift.id }).catch(() => null);
    if (png) spec.image = png;
  };
  try {
    if (shift.eventId) {
      const check = force || Date.now() - (shift.eventCheckedAt ?? 0) > 30 * 60_000;
      if (hash === shift.eventHash && coverKey === shift.coverKey && !check) return 'ok';
      const same = hash === shift.eventHash && coverKey === shift.coverKey;
      if (!same) await withCover();
      try {
        if (same) await guild.scheduledEvents.fetch(shift.eventId); // still there?
        else await guild.scheduledEvents.edit(shift.eventId, spec);
        if (spec.image) shift.coverKey = coverKey;
        shift.eventHash = hash;
        shift.eventCheckedAt = Date.now();
        return same ? 'ok' : 'updated';
      } catch (err) {
        if (err?.code !== 10070) throw err; // 10070 = Unknown Guild Scheduled Event → it was deleted by hand
        shift.eventId = null;
      }
    }
    if (!spec.image) await withCover();
    const ev = await guild.scheduledEvents.create({
      ...spec,
      privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
      entityType: GuildScheduledEventEntityType.External,
      reason: `aktivHverdag shift ${shift.id}`,
    });
    shift.eventId = ev.id;
    shift.eventHash = hash;
    shift.coverKey = spec.image ? coverKey : null;
    shift.eventCheckedAt = Date.now();
    return 'created';
  } catch (err) {
    if ([50013, 50001].includes(err?.code)) { await warnPerm(client, gid); return 'noperm'; }
    console.warn(`[aktivhverdag] event for shift ${shift.id}: ${err?.message ?? err}`);
    return 'error';
  }
}
async function deleteEvent(client, gid, shift) {
  if (!shift.eventId) return;
  const guild = await guildOf(client, gid);
  await guild?.scheduledEvents?.delete(shift.eventId).catch(() => {});
  shift.eventId = null;
}
/** Re-render a team's posts and events (after a game change). */
async function refreshTeam(client, gid, roleId) {
  const s = settingsOf(gid);
  for (const sh of Object.values(ak(gid).shifts)) {
    if (sh.roleId !== roleId || sh.finished) continue;
    await refresh(client, sh, s, gid);
    await syncEvent(client, gid, sh, s);
  }
  await refreshPanel(client, gid);
  store.save();
}

// ── Semester & sign-up panel ────────────────────────────────
function semesterDates(sem) {
  const out = [];
  const first = DateTime.fromISO(sem.start, { zone: TZ });
  for (let k = 0; k < sem.weeks; k++) {
    const iso = first.plus({ weeks: k }).toISODate();
    if (!(sem.skip ?? []).includes(iso)) out.push(iso);
  }
  return out;
}
/** Every semester date with the teams on it. */
function slots(gid) {
  const a = ak(gid);
  const sem = a.semester;
  if (!sem) return [];
  const s = settingsOf(gid);
  const taken = {};
  for (const [roleId, t] of Object.entries(a.teams)) for (const d of t.dates ?? []) (taken[d] ??= []).push(roleId);
  return semesterDates(sem).map((date) => {
    const teams = taken[date] ?? [];
    const past = startOf({ date }, s) < Date.now();
    return { date, teams, past, free: !past && teams.length < (sem.teamsPerDate ?? 1) };
  });
}

function panelPayload(gid) {
  const a = ak(gid);
  const sem = a.semester;
  const s = settingsOf(gid);
  if (!sem) {
    return { embeds: [new EmbedBuilder().setColor(colors.muted).setTitle('📝 aktivHverdag Sign-Up')
      .setDescription('Sign-ups for the next semester haven\'t opened yet. Keep an eye on this channel! 💙')], components: [] };
  }
  const per = sem.sessionsPerTeam ?? 2;
  const weekday = DateTime.fromISO(sem.start, { zone: TZ }).setLocale('en-GB').toFormat('cccc');
  const list = slots(gid).map((x) => {
    const who = x.teams.map((r) => {
      const g = gameOf(gid, r);
      return `<@&${r}>${g.name ? ` · 🎮 ${g.name}${g.status === 'approved' ? '' : ' *(pending)*'}` : ''}`;
    }).join(', ');
    if (x.past) return `~~\`${short(x.date)}\`~~ ${who || '—'}`;
    return `\`${short(x.date)}\` ${who || '🟢 open'}${who && x.free ? ' · 🟢 1 more spot' : ''}`;
  });
  const fields = [];
  let chunk = [];
  for (const line of list) {
    if ([...chunk, line].join('\n').length > 1000) { fields.push(chunk); chunk = []; }
    chunk.push(line);
  }
  if (chunk.length) fields.push(chunk);
  const signed = Object.values(a.teams).filter((t) => t.captainId).length;
  const embed = new EmbedBuilder()
    .setColor(sem.open ? colors.primary : colors.muted)
    .setAuthor({ name: 'NTNUI E-Sport • aktivHverdag' })
    .setTitle(`📝 aktivHverdag Sign-Up — ${sem.name}`)
    .setDescription(
      '**aktivHverdag** is NTNUI\'s free, low-threshold activity offer, and hosting it is NTNUI E-Sport\'s *dugnad*. ' +
      'Every team hosts its own evening(s) and teaches newcomers a game.\n\n' +
      '**How it works**\n' +
      `1. **One person per team** presses **Sign up my team** and becomes the team's **aktivHverdag captain**.\n` +
      `2. Pick **up to ${per}** date${per > 1 ? 's' : ''} — sessions are on **${weekday}s, ${s.time}–${endTime(s)}** at **[${s.location}](${mapsUrl(s.location)})**.\n` +
      '3. Choose a game your team can **coach and teach to beginners**. The board approves every game.\n\n' +
      `${sem.open ? '🟢 **Sign-ups are open.**' : '🔒 **Sign-ups are closed.** Ask the board if you need a change.'} ${signed} team${signed === 1 ? '' : 's'} signed up so far.\n` +
      '-# Your team gets a sign-up post and reminders before each session, and the Discord event appears two weeks before.')
    .setFooter({ text: 'Only members of a registered team can sign up • Questions? Ask the board' });
  fields.forEach((f, k) => embed.addFields({ name: k ? '​' : '📅 Sessions', value: f.join('\n') || '—' }));
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('ah:su').setLabel('Sign up my team').setEmoji('📝').setStyle(ButtonStyle.Primary).setDisabled(!sem.open),
    new ButtonBuilder().setCustomId('ah:pgame').setLabel('Change our game').setEmoji('🎮').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('ah:mine').setLabel('Our sign-up').setEmoji('🔎').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}
async function refreshPanel(client, gid) {
  const p = ak(gid).panel;
  if (!p?.messageId) return;
  const ch = await client.channels.fetch(p.channelId).catch(() => null);
  await ch?.messages.edit(p.messageId, panelPayload(gid)).catch(() => {});
}

/** The person signing up must be in exactly one registered team (or pick which one). */
const teamsOfMember = (gid, member) => Object.keys(ak(gid).teamRoles).filter((r) => member?.roles?.cache?.has?.(r));

/** Does anyone on this team already hold the captain role? */
async function captainOnTeam(guild, roleId, captainRoleId) {
  if (!captainRoleId || !guild) return null;
  await guild.members?.fetch?.().catch(() => {}); // fills the cache (needs the Server Members intent; falls back to cache)
  const role = guild.roles?.cache?.get?.(roleId);
  const found = role?.members?.find?.((m) => m.roles.cache.has(captainRoleId));
  return found ?? null;
}

const flows = new Map(); // token → { uid, gid, roleId, dates, at } (kept 15 minutes)
const pictureGames = new Map(); // token → { game, at }
/** After a game's picture changes: update the covers of upcoming events with that game. */
async function refreshGameCovers(client, gid, game) {
  const s = settingsOf(gid);
  const key = COVER().slug(game);
  let n = 0;
  for (const sh of Object.values(ak(gid).shifts)) {
    const gm = approvedGame(gid, sh.roleId);
    if (sh.finished || !sh.eventId || !gm || COVER().slug(gm) !== key) continue;
    if ((await syncEvent(client, gid, sh, s, { force: true })) === 'updated') n++;
  }
  store.save();
  return n;
}
const sweep = () => { for (const [k, v] of flows) if (Date.now() - v.at > 15 * 60_000) flows.delete(k); };

async function signupCheck(i, roleId) {
  const gid = i.guildId;
  const a = ak(gid);
  if (!a.semester?.open) return 'Sign-ups are closed right now.';
  if (!a.teamRoles[roleId]?.channelId) return `<@&${roleId}> doesn't have a team chat set yet. Ask the board to add it with **Add or Remove a Team**.`;
  const reg = a.teams[roleId];
  if (reg?.captainId) return `<@&${roleId}> is already signed up — <@${reg.captainId}> is your captain. Ask them (or the board) if you want to change something.`;
  const cap = await captainOnTeam(i.guild, roleId, settingsOf(gid).captainRoleId);
  if (cap && cap.id !== i.user.id) return `${cap} on <@&${roleId}> already has the captain role, so your team is already taken care of.`;
  if (!slots(gid).some((x) => x.free)) return 'All dates are taken this semester. Ask the board if you want to host anyway.';
  return null;
}
function datePicker(gid, token, roleId) {
  const sem = ak(gid).semester;
  const free = slots(gid).filter((x) => x.free).slice(0, 25);
  const max = Math.min(sem.sessionsPerTeam ?? 2, free.length);
  return {
    flags: MessageFlags.Ephemeral,
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle(`📅 Pick Your Date${max > 1 ? 's' : ''}`)
      .setDescription(`Signing up <@&${roleId}>. Pick **up to ${max}** evening${max > 1 ? 's' : ''} your team will host.\nNext you'll tell us which game you'd like to coach.`)],
    components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`ah:sud:${token}`)
      .setPlaceholder('Choose date(s)').setMinValues(1).setMaxValues(max)
      .addOptions(free.map((x) => ({ label: DateTime.fromISO(x.date, { zone: TZ }).setLocale('en-GB').toFormat('cccc d LLLL'), value: x.date,
        description: x.teams.length ? 'Shared with another team' : undefined }))))],
    allowedMentions: { parse: [] },
  };
}
function gameModal(customId, title, current) {
  const game = new TextInputBuilder().setCustomId('game').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80).setPlaceholder('e.g. Valorant, League of Legends, Rocket League');
  if (current) game.setValue(current);
  return new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel('Which game(s) are you hosting?').setDescription('Something your team can coach and teach to beginners').setTextInputComponent(game),
    new LabelBuilder().setLabel('How will you coach it? (optional)').setDescription('Ranks, experience, what newcomers will learn — helps the board approve')
      .setTextInputComponent(new TextInputBuilder().setCustomId('why').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500)),
  );
}

/** Footer hint about the event cover for a game. */
function pictureNote(gid, game) {
  if (COVER().picVersion(gid, game)) return '🖼️ This game has an event picture.';
  if (COVER().KNOWN.some((k) => k.re.test(game ?? ''))) return '🖼️ The event cover uses official game art — upload your own with Event Picture if you like.';
  return '🖼️ No event picture for this game yet — upload one with Event Picture (otherwise the purple NTNUI cover is used).';
}

/** Ask the board to approve a team's game. */
async function requestApproval(client, gid, roleId, byId) {
  const a = ak(gid);
  const t = a.teams[roleId];
  const s = settingsOf(gid);
  const target = s.approvalChannelId ?? s.alertChannelId;
  if (!target) return false;
  const ch = await client.channels.fetch(target).catch(() => null);
  if (!ch) return false;
  t.gameVer = (t.gameVer ?? 0) + 1;
  const dates = (t.dates ?? []).map((d) => `\`${short(d)}\``).join(', ') || '*no dates yet*';
  const msg = await ch.send({
    allowedMentions: { parse: [] },
    embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('🎮 aktivHverdag Game to Approve')
      .setDescription(`<@&${roleId}> wants to host **${t.game}**.\n\n**Proposed by:** <@${byId}>\n**Dates:** ${dates}` +
        (t.gameWhy ? `\n\n**How they'll coach it:**\n>>> ${t.gameWhy}` : ''))
      .setFooter({ text: `Approve if the team can coach it and it fits aktivHverdag (free, beginner-friendly, open to everyone). ${pictureNote(gid, t.game)}`.slice(0, 2048) })],
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ah:gok:${roleId}:${t.gameVer}`).setLabel('Approve').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`ah:gno:${roleId}:${t.gameVer}`).setLabel('Deny').setEmoji('❌').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ah:pic:${roleId}`).setLabel('Event Picture').setEmoji('🖼️').setStyle(ButtonStyle.Secondary),
    )],
  }).catch(() => null);
  if (msg) t.approvalUrl = msg.url;
  return Boolean(msg);
}

/** Set a team's game. The board's own changes are approved straight away; a team's go to the board. */
async function setGame(i, roleId, game, why) {
  const gid = i.guildId;
  const a = ak(gid);
  const t = (a.teams[roleId] ??= { dates: [] });
  const byBoard = isBoard(i) && !i.member?.roles?.cache?.has?.(roleId);
  t.game = game.trim();
  t.gameWhy = why?.trim() || null;
  t.gameStatus = byBoard ? 'approved' : 'pending';
  t.gameBy = i.user.id;
  store.save();
  let asked = true;
  if (!byBoard) asked = await requestApproval(i.client, gid, roleId, i.user.id);
  store.save();
  await refreshTeam(i.client, gid, roleId);
  return { byBoard, asked };
}

/** Finish a team sign-up: captain role, shifts, approval request. */
async function register(i, flow, game, why) {
  const gid = i.guildId;
  const a = ak(gid);
  const s = settingsOf(gid);
  const problem = await signupCheck(i, flow.roleId);
  if (problem) return fail(i, problem);
  const free = new Set(slots(gid).filter((x) => x.free).map((x) => x.date));
  const taken = flow.dates.filter((d) => !free.has(d));
  if (taken.length) return fail(i, `Someone just took ${taken.map((d) => `\`${short(d)}\``).join(', ')}. Press **Sign up my team** again and pick another date.`);
  const cfg = a.teamRoles[flow.roleId];
  a.teams[flow.roleId] = { captainId: i.user.id, dates: [...flow.dates].sort(), game: game.trim(), gameWhy: why?.trim() || null, gameStatus: 'pending', gameBy: i.user.id, at: Date.now(), semester: a.semester.id };
  for (const date of a.teams[flow.roleId].dates) {
    const shift = { id: newId(), roleId: flow.roleId, channelId: cfg.channelId, date, time: null, location: null, note: null,
      joining: [i.user.id], notJoining: [], sent: [], finished: false, createdBy: i.user.id, semester: a.semester.id };
    a.shifts[shift.id] = shift;
    if (Date.now() >= postAt(shift, s)) await postShift(i.client, gid, shift, s);
  }
  if (s.captainRoleId) {
    const member = await i.guild.members.fetch(i.user.id).catch(() => null);
    await member?.roles.add(s.captainRoleId, 'aktivHverdag team captain').catch(() => {});
  }
  store.save();
  const asked = await requestApproval(i.client, gid, flow.roleId, i.user.id);
  store.save();
  await refreshPanel(i.client, gid);
  for (const sh of Object.values(a.shifts)) if (sh.roleId === flow.roleId) await syncEvent(i.client, gid, sh, s);
  store.save();
  return ok(i,
    `<@&${flow.roleId}> is signed up, and you're the team's **aktivHverdag captain**${s.captainRoleId ? ` (<@&${s.captainRoleId}>)` : ''}. 🎉\n\n` +
    `**📅 Dates:** ${a.teams[flow.roleId].dates.map((d) => `\`${short(d)}\``).join(', ')} · ${s.time}–${endTime(s)}\n` +
    `**🎮 Game:** ${game.trim()} — ${asked ? 'sent to the board for approval' : 'waiting for the board'}\n\n` +
    `Your team gets a sign-up post in <#${cfg.channelId}> before each session, and I've marked you as joining. ` +
    'The Discord event shows up two weeks before.',
    '✅ Team Signed Up');
}

// ── Commands (all of these live in the Board Panel) ─────────
const command = new SlashCommandBuilder()
  .setName('aktivhverdag')
  .setDescription('aktivHverdag team duty (dugnad)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
  .addSubcommand((s) => s.setName('semester').setDescription('Start a NEW semester: fresh teams, games and dates (archives the old one)')
    .addStringOption((o) => o.setName('name').setDescription('e.g. Spring 2027').setRequired(true).setMaxLength(40))
    .addStringOption((o) => o.setName('start').setDescription('First session: a date (27.01.2027) or a week ("week 4 2027")').setRequired(true))
    .addIntegerOption((o) => o.setName('weeks').setDescription('How many weeks the semester runs').setRequired(true).setMinValue(1).setMaxValue(30))
    .addStringOption((o) => o.setName('skip').setDescription('Dates with no session, e.g. 31.03, 07.04 (Easter)').setMaxLength(300))
    .addStringOption((o) => o.setName('time').setDescription('Start time (default 19:00)'))
    .addIntegerOption((o) => o.setName('sessions_per_team').setDescription('Most evenings one team can take (default 2)').setMinValue(1).setMaxValue(10))
    .addIntegerOption((o) => o.setName('teams_per_date').setDescription('Teams hosting the same evening (default 1)').setMinValue(1).setMaxValue(5)))
  .addSubcommand((s) => s.setName('team').setDescription('Add or remove a team that can sign up')
    .addStringOption((o) => o.setName('action').setDescription('Add or remove').setRequired(true).addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }))
    .addRoleOption((o) => o.setName('team_role').setDescription('The team\'s role (their team tag)').setRequired(true))
    .addChannelOption((o) => o.setName('channel').setDescription('The team\'s chat, where sign-ups and reminders go')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread)))
  .addSubcommand((s) => s.setName('signup').setDescription('Post the sign-up panel, or open / close sign-ups')
    .addChannelOption((o) => o.setName('channel').setDescription('Where to post it (empty = update the existing panel)')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption((o) => o.setName('status').setDescription('Open or close sign-ups').addChoices({ name: 'Open', value: 'open' }, { name: 'Closed', value: 'closed' })))
  .addSubcommand((s) => s.setName('teams').setDescription('Which teams signed up, their captains, games and dates'))
  .addSubcommand((s) => s.setName('unsign').setDescription('Remove a team\'s sign-up (dates, events and captain role)')
    .addRoleOption((o) => o.setName('team_role').setDescription('The team').setRequired(true)))
  .addSubcommand((s) => s.setName('add').setDescription('Assign a team to extra aktivHverdag dates by hand')
    .addRoleOption((o) => o.setName('team_role').setDescription('The team on duty').setRequired(true))
    .addStringOption((o) => o.setName('dates').setDescription('One or more dates, e.g. 12.11, 26.11, 2026-12-10').setRequired(true))
    .addChannelOption((o) => o.setName('channel').setDescription("The team's chat (empty = the team's saved chat, or here)")
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.PublicThread, ChannelType.PrivateThread))
    .addStringOption((o) => o.setName('note').setDescription('Optional extra info for these dates').setMaxLength(500))
    .addStringOption((o) => o.setName('post_before').setDescription('When to post each sign-up, e.g. 7d (default from settings) or "now"')))
  .addSubcommand((s) => s.setName('list').setDescription('Show upcoming aktivHverdag shifts and staffing'))
  .addSubcommand((s) => s.setName('edit').setDescription('Change ONE shift (date, time, place or note)')
    .addStringOption((o) => o.setName('id').setDescription('Shift ID (see /aktivhverdag list)').setRequired(true))
    .addStringOption((o) => o.setName('date').setDescription('New date, e.g. 19.11'))
    .addStringOption((o) => o.setName('time').setDescription('New time for this shift only, e.g. 18:30'))
    .addStringOption((o) => o.setName('location').setDescription('New place for this shift only').setMaxLength(200))
    .addStringOption((o) => o.setName('note').setDescription('Note from the board ("none" to remove)').setMaxLength(500)))
  .addSubcommand((s) => s.setName('remove').setDescription('Delete a shift (and its Discord event)')
    .addStringOption((o) => o.setName('id').setDescription('Shift ID (see /aktivhverdag list)').setRequired(true)))
  .addSubcommand((s) => s.setName('syncevents').setDescription('Create or fix the Discord events for all upcoming shifts now'))
  .addSubcommand((s) => s.setName('picture').setDescription('Upload, change or remove the event cover picture for a game')
    .addStringOption((o) => o.setName('game').setDescription('The game, e.g. Rocket League').setRequired(true).setMaxLength(80))
    .addStringOption((o) => o.setName('action').setDescription('Upload (default) or remove').addChoices({ name: 'Upload or change', value: 'upload' }, { name: 'Remove', value: 'remove' })))
  .addSubcommand((s) => s.setName('settings').setDescription('View or change the defaults for ALL shifts')
    .addStringOption((o) => o.setName('location').setDescription('Default address').setMaxLength(200))
    .addStringOption((o) => o.setName('time').setDescription('Default start time, e.g. 19:00'))
    .addIntegerOption((o) => o.setName('duration').setDescription('Session length in minutes (default 90)').setMinValue(15).setMaxValue(600))
    .addIntegerOption((o) => o.setName('min_per_team').setDescription('Members required from each team').setMinValue(1).setMaxValue(20))
    .addStringOption((o) => o.setName('post_before').setDescription('Post sign-ups this long before each session, e.g. 7d'))
    .addStringOption((o) => o.setName('reminders').setDescription('When to remind after that, e.g. 3d,1h'))
    .addStringOption((o) => o.setName('event_before').setDescription('Create the Discord event this long before, e.g. 14d'))
    .addRoleOption((o) => o.setName('captain_role').setDescription('Role given to each team\'s aktivHverdag captain'))
    .addChannelOption((o) => o.setName('approval_channel').setDescription('Board channel where games are approved')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addChannelOption((o) => o.setName('alert_channel').setDescription('Board channel that gets a warning when a team is short')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)));

const semesterConfirm = new Map(); // token → { gid, sem, at }

async function applySemester(client, gid, sem) {
  const a = ak(gid);
  const s = settingsOf(gid);
  if (a.semester) {
    a.archive.push({ name: a.semester.name, start: a.semester.start, weeks: a.semester.weeks, endedAt: Date.now(),
      teams: Object.fromEntries(Object.entries(a.teams).map(([r, t]) => [r, { captainId: t.captainId, game: t.game, gameStatus: t.gameStatus, dates: t.dates }])) });
    a.archive = a.archive.slice(-8);
  }
  // Fresh start: upcoming shifts (and their posts and events) go, captains lose their role
  for (const sh of Object.values(a.shifts)) if (!sh.finished) await deleteShift(client, gid, sh);
  if (s.captainRoleId) {
    const guild = await guildOf(client, gid);
    const ids = new Set(Object.values(a.teams).map((t) => t.captainId).filter(Boolean));
    await guild?.members?.fetch?.().catch(() => {});
    guild?.roles?.cache?.get?.(s.captainRoleId)?.members?.forEach?.((m) => ids.add(m.id));
    for (const id of ids) {
      const m = await guild?.members?.fetch?.(id).catch(() => null);
      await m?.roles?.remove?.(s.captainRoleId, 'New aktivHverdag semester').catch(() => {});
    }
  }
  a.teams = {};
  a.semester = sem;
  a.settings.time = sem.time;
  store.save();
  await refreshPanel(client, gid);
}

async function onCommand(i) {
  const gid = i.guildId;
  const g = ak(gid);
  const s = settingsOf(gid);
  const sub = i.options.getSubcommand();

  if (sub === 'settings') {
    const changes = [];
    const location = i.options.getString('location');
    const time = i.options.getString('time');
    const duration = i.options.getInteger('duration');
    const min = i.options.getInteger('min_per_team');
    const reminders = i.options.getString('reminders');
    const postBefore = i.options.getString('post_before');
    const eventBefore = i.options.getString('event_before');
    const captain = i.options.getRole('captain_role');
    const approval = i.options.getChannel('approval_channel');
    const alert = i.options.getChannel('alert_channel');
    if (time && !validTime(time)) return fail(i, 'Time should look like `19:00`.');
    if (reminders && !parseOffsets(reminders)) return fail(i, 'Reminders should look like `3d,1h` (d = days, h = hours, m = minutes).');
    if (postBefore && (parseLead(postBefore) == null)) return fail(i, '`post_before` should look like `7d` (or `now`).');
    if (eventBefore && !parseLead(eventBefore)) return fail(i, '`event_before` should look like `14d`.');
    if (location) { g.settings.location = location; changes.push(`📍 Location → ${location}`); }
    if (time) { g.settings.time = normTime(time); changes.push(`🕒 Time → ${normTime(time)}`); }
    if (duration) { g.settings.eventMinutes = duration; changes.push(`⏱️ Session length → ${duration} min`); }
    if (min) { g.settings.minPerTeam = min; changes.push(`👥 Required per team → ${min}`); }
    if (reminders) { g.settings.reminders = reminders; changes.push(`🔔 Reminders → ${reminders}`); }
    if (postBefore) { g.settings.postBefore = postBefore.trim(); changes.push(`📨 Sign-ups posted → ${postBefore.trim()} before`); }
    if (eventBefore) { g.settings.eventLead = eventBefore.trim(); changes.push(`🗓️ Discord events created → ${eventBefore.trim()} before`); }
    if (captain) { g.settings.captainRoleId = captain.id; changes.push(`👑 Captain role → ${captain}`); }
    if (approval) { g.settings.approvalChannelId = approval.id; changes.push(`🎮 Game approvals → ${approval}`); }
    if (alert) { g.settings.alertChannelId = alert.id; changes.push(`🚨 Board alerts → ${alert}`); }
    store.save();

    const now = settingsOf(gid);
    if (changes.length) {
      for (const shift of Object.values(g.shifts)) {
        if (shift.finished) continue;
        await refresh(i.client, shift, now, gid);
        await syncEvent(i.client, gid, shift, now);
      }
      await refreshPanel(i.client, gid);
      store.save();
    }
    const overview =
      `**📍 Location:** ${now.location}\n**🕒 Time:** ${now.time}–${endTime(now)} (${now.eventMinutes} min)\n**👥 Required per team:** ${now.minPerTeam}\n` +
      `**📨 Sign-up posted:** ${humanOffset(parseLead(now.postBefore ?? '7d') ?? DEFAULT_POST_BEFORE)} before\n` +
      `**🔔 Reminders:** ${parseOffsets(now.reminders).map((o) => humanOffset(o)).join(', ')} before\n` +
      `**🗓️ Discord event:** created ${humanOffset(eventLead(now))} before\n` +
      `**👑 Captain role:** ${now.captainRoleId ? `<@&${now.captainRoleId}>` : '*not set — captains won\'t get a role*'}\n` +
      `**🎮 Game approvals:** ${now.approvalChannelId ? `<#${now.approvalChannelId}>` : now.alertChannelId ? `<#${now.alertChannelId}> (the alert channel)` : '*not set — pick an approval_channel*'}\n` +
      `**🚨 Board alerts:** ${now.alertChannelId ? `<#${now.alertChannelId}>` : '*off — set alert_channel to get warnings when a team is short*'}`;
    return ok(i, changes.length ? `${changes.join('\n')}\n\nAll upcoming shifts and events have been updated.\n\n${overview}` : overview,
      changes.length ? '⚙️ aktivHverdag settings updated' : '⚙️ aktivHverdag settings');
  }

  if (sub === 'semester') {
    const name = i.options.getString('name', true).trim();
    const start = parseStart(i.options.getString('start', true));
    if (!start) return fail(i, 'I couldn\'t read the start. Use a date like `27.01.2027` or a week like `week 4 2027`.');
    const time = i.options.getString('time');
    if (time && !validTime(time)) return fail(i, 'Time should look like `19:00`.');
    const skipRaw = (i.options.getString('skip') ?? '').split(/[,;\s]+/).filter(Boolean);
    const skip = skipRaw.map(parseDate);
    if (skip.some((d) => !d)) return fail(i, 'One of the `skip` dates couldn\'t be read. Use e.g. `31.03, 07.04.2027`.');
    const sem = { id: newId(), name, start, weeks: i.options.getInteger('weeks', true), skip, time: time ? normTime(time) : s.time,
      sessionsPerTeam: i.options.getInteger('sessions_per_team') ?? 2, teamsPerDate: i.options.getInteger('teams_per_date') ?? 1, open: true, createdAt: Date.now() };
    const dates = semesterDates(sem);
    const preview = `**${name}** · ${dates.length} sessions on ${DateTime.fromISO(start, { zone: TZ }).setLocale('en-GB').toFormat('cccc')}s at ${sem.time}\n` +
      `${dates.map((d) => `\`${short(d)}\``).join(' ')}\n\nEach team can take up to **${sem.sessionsPerTeam}** evening(s), ${sem.teamsPerDate} team(s) per evening.`;
    const hasOld = g.semester || Object.keys(g.teams).length || Object.values(g.shifts).some((x) => !x.finished);
    if (hasOld) {
      sweep();
      const token = Math.random().toString(36).slice(2, 10);
      flows.set(token, { gid, sem, at: Date.now(), kind: 'semester' });
      return respond(i,
        `${preview}\n\n⚠️ **This resets aktivHverdag:** ${g.semester ? `**${g.semester.name}** is archived, ` : ''}all upcoming shifts, their sign-up posts and Discord events are deleted, team sign-ups and games are cleared, and captains lose their role.`,
        { title: '🗓️ Start a New Semester?', color: colors.warning, components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`ah:semok:${token}`).setLabel('Start the new semester').setEmoji('🗓️').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('ah:semno').setLabel('Cancel').setStyle(ButtonStyle.Secondary))] });
    }
    await applySemester(i.client, gid, sem);
    return ok(i, `${preview}\n\nNext: make sure every team is added (**Add or Remove a Team**), then post the panel with **Post the Sign-Up Panel**.`, '🗓️ New Semester Ready');
  }

  if (sub === 'team') {
    const action = i.options.getString('action', true);
    const role = i.options.getRole('team_role', true);
    const channel = i.options.getChannel('channel');
    if (action === 'remove') {
      if (!g.teamRoles[role.id]) return fail(i, `${role} isn't on the team list.`);
      delete g.teamRoles[role.id];
      store.save();
      return ok(i, `${role} can no longer sign up. Their existing sign-up (if any) stays — use **Remove a Team's Sign-Up** to clear it.`, '👥 Team Removed');
    }
    const ch = channel ?? (g.teamRoles[role.id] ? null : i.channel);
    g.teamRoles[role.id] = { channelId: ch?.id ?? g.teamRoles[role.id]?.channelId };
    store.save();
    const list = Object.entries(g.teamRoles).map(([r, t]) => `<@&${r}> → <#${t.channelId}>`).join('\n');
    return ok(i, `${role} can sign up, and their posts and reminders go to <#${g.teamRoles[role.id].channelId}>.\n\n**All teams (${Object.keys(g.teamRoles).length}):**\n${list}`, '👥 Team Added');
  }

  if (sub === 'signup') {
    const channel = i.options.getChannel('channel');
    const status = i.options.getString('status');
    if (!g.semester) return fail(i, 'Start a semester first with **Start a New Semester**.');
    if (status) g.semester.open = status === 'open';
    store.save();
    if (channel) {
      const msg = await channel.send(panelPayload(gid)).catch(() => null);
      if (!msg) return fail(i, `I couldn't post in ${channel} — check my permissions there.`);
      if (g.panel?.messageId) {
        const old = await i.client.channels.fetch(g.panel.channelId).catch(() => null);
        await old?.messages.delete(g.panel.messageId).catch(() => {});
      }
      g.panel = { channelId: channel.id, messageId: msg.id };
      store.save();
      return ok(i, `Sign-up panel posted in ${channel}. Sign-ups are **${g.semester.open ? 'open' : 'closed'}**.${Object.keys(g.teamRoles).length ? '' : '\n\n⚠️ No teams are added yet — nobody can sign up until you add them.'}`, '📝 Sign-Up Panel Posted');
    }
    await refreshPanel(i.client, gid);
    return ok(i, `Sign-ups are now **${g.semester.open ? 'open' : 'closed'}**.${g.panel ? '' : ' Post the panel by picking a channel.'}`, '📝 Sign-Ups Updated');
  }

  if (sub === 'teams') {
    const sem = g.semester;
    const roles = [...new Set([...Object.keys(g.teamRoles), ...Object.keys(g.teams)])];
    const lines = roles.map((r) => {
      const t = g.teams[r];
      if (!t?.captainId) return `⬜ <@&${r}> — *not signed up*`;
      const game = t.game ? `🎮 ${t.game} ${t.gameStatus === 'approved' ? '✅' : t.gameStatus === 'denied' ? '❌' : '⏳'}` : '🎮 *no game*';
      return `✅ <@&${r}> — 👑 <@${t.captainId}> · ${game} · ${(t.dates ?? []).map((d) => `\`${short(d)}\``).join(' ')}`;
    });
    const free = slots(gid).filter((x) => x.free).map((x) => `\`${short(x.date)}\``);
    return ok(i, `${sem ? `**${sem.name}** · sign-ups ${sem.open ? '🟢 open' : '🔒 closed'}\n\n` : '*No semester started yet.*\n\n'}${lines.join('\n') || '*No teams added yet.*'}` +
      (sem ? `\n\n**Open dates:** ${free.join(' ') || 'none'}` : ''), '👥 aktivHverdag Teams');
  }

  if (sub === 'unsign') {
    const role = i.options.getRole('team_role', true);
    const t = g.teams[role.id];
    if (!t) return fail(i, `${role} isn't signed up.`);
    for (const sh of Object.values(g.shifts)) if (sh.roleId === role.id && !sh.finished && sh.semester) await deleteShift(i.client, gid, sh);
    if (t.captainId && s.captainRoleId) {
      const m = await i.guild.members.fetch(t.captainId).catch(() => null);
      await m?.roles.remove(s.captainRoleId, 'aktivHverdag sign-up removed').catch(() => {});
    }
    delete g.teams[role.id];
    store.save();
    await refreshPanel(i.client, gid);
    return ok(i, `${role}'s sign-up is removed: their upcoming dates and Discord events are deleted${t.captainId ? `, and <@${t.captainId}> is no longer captain` : ''}. They can sign up again from the panel.`, '🗑️ Sign-Up Removed');
  }

  if (sub === 'picture') {
    const game = i.options.getString('game', true).trim();
    if (i.options.getString('action') === 'remove') {
      COVER().removePicture(gid, game);
      const n = await refreshGameCovers(i.client, gid, game);
      return ok(i, `The picture for **${game}** is removed. Events use ${COVER().KNOWN.some((k) => k.re.test(game)) ? 'official game art' : 'the purple NTNUI cover'} instead.${n ? ` ${n} event(s) updated.` : ''}`, '🖼️ Picture Removed');
    }
    const token = Math.random().toString(36).slice(2, 10);
    pictureGames.set(token, { game, at: Date.now() });
    const saved = COVER().listPictures(gid).map((x) => x.game);
    return respond(i, `Press the button to upload the cover picture for **${game}**. It's used for every aktivHverdag event with that game, with the NTNUI design on top.` +
      (saved.length ? `\n\n**Games with a picture:** ${saved.join(', ')}` : ''),
    { title: '🖼️ Event Picture', components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ah:picg:${token}`).setLabel('Upload Picture').setEmoji('🖼️').setStyle(ButtonStyle.Primary))] });
  }

  if (sub === 'syncevents') {
    const count = { created: 0, updated: 0, ok: 0, later: 0, noperm: 0, error: 0, skip: 0 };
    for (const shift of Object.values(g.shifts)) {
      if (shift.finished) continue;
      count[await syncEvent(i.client, gid, shift, s, { force: true })]++;
    }
    store.save();
    if (count.noperm) return fail(i, 'I don\'t have permission to create events. Give my role **Create Events** and **Manage Events**, then try again.');
    return ok(i, `🆕 Created: **${count.created}**\n✏️ Updated: **${count.updated}**\n✅ Already correct: **${count.ok}**\n🕒 Later (more than ${humanOffset(eventLead(s))} away): **${count.later}**` +
      (count.error ? `\n⚠️ Failed: **${count.error}** — check the bot console` : ''), '🗓️ aktivHverdag Events Synced');
  }

  if (sub === 'add') {
    const role = i.options.getRole('team_role', true);
    const saved = g.teamRoles[role.id]?.channelId;
    const channel = i.options.getChannel('channel') ?? (saved ? await i.client.channels.fetch(saved).catch(() => null) : null) ?? i.channel;
    const note = i.options.getString('note');
    const raw = i.options.getString('dates', true).split(/[,;\s]+/).filter(Boolean);
    const bad = [];
    const created = [];
    for (const r of raw) {
      const date = parseDate(r);
      if (!date) { bad.push(`\`${r}\` (couldn't read)`); continue; }
      const shift = { id: newId(), roleId: role.id, channelId: channel.id, date, time: null, location: null, note, joining: [], notJoining: [], sent: [], finished: false, createdBy: i.user.id };
      if (startOf(shift, s) < Date.now()) { bad.push(`\`${r}\` (in the past)`); continue; }
      created.push(shift);
    }
    if (!created.length) return fail(i, `No valid dates.\n${bad.join('\n')}\n\nUse e.g. \`12.11\`, \`12.11.2026\` or \`2026-11-12\`, separated by commas.`);
    const leadRaw = i.options.getString('post_before');
    const lead = leadRaw ? parseLead(leadRaw) : null;
    if (leadRaw && lead == null) return fail(i, '`post_before` should look like `7d`, `3d 12h` or `now`.');

    if (!i.deferred) await i.deferReply({ flags: 64 });
    const lines = [];
    for (const shift of created.sort((a, b) => a.date.localeCompare(b.date))) {
      shift.postBefore = lead;
      g.shifts[shift.id] = shift;
      if (Date.now() >= postAt(shift, s)) {
        if (!(await postShift(i.client, gid, shift, s))) { delete g.shifts[shift.id]; return fail(i, `I couldn't post in ${channel} — check my permissions there.`); }
        lines.push(`\`${shift.id}\` ${ts(startOf(shift, s), 'F')} — 📨 sign-up posted now`);
      } else {
        lines.push(`\`${shift.id}\` ${ts(startOf(shift, s), 'F')} — 📨 sign-up posts ${ts(postAt(shift, s), 'R')}`);
      }
      const ev = await syncEvent(i.client, gid, shift, s);
      if (ev === 'later') lines[lines.length - 1] += ` · 🗓️ event ${ts(startOf(shift, s) - eventLead(s), 'R')}`;
      else if (ev === 'created') lines[lines.length - 1] += ' · 🗓️ event created';
      else if (ev === 'noperm') lines[lines.length - 1] += ' · 🔒 no event (missing permission)';
    }
    store.save();
    const rem = (parseOffsets(s.reminders) ?? []).map((o) => humanOffset(o)).join(' and ');
    return ok(i,
      `${role} is on duty in ${channel}:\n${lines.join('\n')}\n\n-# Reminders go out ${rem} before each session.` + (bad.length ? `\n\n⚠️ Skipped:\n${bad.join('\n')}` : ''),
      `📋 ${created.length} aktivHverdag shift${created.length > 1 ? 's' : ''} scheduled`);
  }

  if (sub === 'list') {
    const upcoming = Object.values(g.shifts).filter((x) => !x.finished).sort((a, b) => startOf(a, s) - startOf(b, s));
    const lines = upcoming.map((x) => {
      const n = x.joining.length;
      const game = approvedGame(gid, x.roleId);
      const ev = x.eventId ? ' · 🗓️' : '';
      if (!x.messageId) return `📨 \`${x.id}\` ${ts(startOf(x, s), 'f')} — <@&${x.roleId}>${game ? ` · 🎮 ${game}` : ''} • sign-up posts ${ts(postAt(x, s), 'R')}${ev}`;
      return `${n >= s.minPerTeam ? '✅' : '⚠️'} \`${x.id}\` ${ts(startOf(x, s), 'f')} — <@&${x.roleId}>${game ? ` · 🎮 ${game}` : ''} • **${n}/${s.minPerTeam}**${ev}`;
    });
    return ok(i, lines.join('\n').slice(0, 4000) || '*No upcoming shifts.*', `📋 Upcoming aktivHverdag (${upcoming.length})`);
  }

  const id = i.options.getString('id', true).trim();
  const shift = g.shifts[id];
  if (!shift) return fail(i, `No shift with ID \`${id}\`. See **aktivHverdag Shifts**.`);

  if (sub === 'remove') {
    await deleteShift(i.client, gid, shift);
    const t = g.teams[shift.roleId];
    if (t?.dates) t.dates = t.dates.filter((d) => d !== shift.date);
    store.save();
    await refreshPanel(i.client, gid);
    return ok(i, `Shift \`${id}\` (<@&${shift.roleId}>, ${shift.date}) removed, together with its Discord event.`, '🗑️ Shift removed');
  }

  if (sub === 'edit') {
    const original = { ...shift };
    const changes = [];
    const date = i.options.getString('date');
    const time = i.options.getString('time');
    const location = i.options.getString('location');
    const note = i.options.getString('note');
    if (date) {
      const d = parseDate(date);
      if (!d) return fail(i, 'Couldn\'t read that date. Use e.g. `19.11` or `2026-11-19`.');
      shift.date = d;
      changes.push(`📅 Date → ${d}`);
    }
    if (time) {
      if (!validTime(time)) return fail(i, 'Time should look like `18:30`.');
      shift.time = normTime(time);
      changes.push(`🕒 Time → ${shift.time}`);
    }
    if (location) { shift.location = location; changes.push(`📍 Location → ${location}`); }
    if (note) { shift.note = note === 'none' ? null : note; changes.push('📝 Note updated'); }
    if (!changes.length) return fail(i, 'Nothing to change — pick at least one option.');
    if (startOf(shift, s) < Date.now()) {
      Object.assign(shift, original);
      return fail(i, 'That would put the shift in the past.');
    }
    if (date) {
      const t = g.teams[shift.roleId];
      if (t?.dates) t.dates = [...t.dates.filter((d) => d !== original.date), shift.date].sort();
    }
    shift.sent = [];
    shift.finished = false;
    store.save();
    await refresh(i.client, shift, s, gid);
    await syncEvent(i.client, gid, shift, s);
    await refreshPanel(i.client, gid);
    store.save();

    if (shift.messageId && (date || time || location)) {
      const channel = await i.client.channels.fetch(shift.channelId).catch(() => null);
      await channel?.send({
        ...rolePing(gid, shift.roleId),
        embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('📢 aktivHverdag shift updated')
          .setDescription(`**📅 When:** ${ts(startOf(shift, s), 'F')} (${ts(startOf(shift, s), 'R')})\n**📍 Where:** ${shift.location ?? s.location}\n\nPlease check that your answer on the sign-up is still correct.`)],
      }).catch(() => {});
    }
    return ok(i, changes.join('\n'), '✏️ Shift updated');
  }
}

/** Board Panel: pick a shift from a list instead of typing its ID. */
function panelChoices(gid, optionName) {
  if (optionName !== 'id') return null;
  const s = settingsOf(gid);
  return Object.values(ak(gid).shifts).filter((x) => !x.finished).sort((a, b) => startOf(a, s) - startOf(b, s)).slice(0, 25)
    .map((x) => ({ label: `${short(x.date)} · ${x.time ?? s.time}`, value: x.id, description: `Shift ${x.id} · ${x.joining.length}/${s.minPerTeam} joining`, emoji: '📋' }));
}

// ── Buttons, menus & forms ──────────────────────────────────
async function onButton(i) {
  const [, action, arg, ver] = i.customId.split(':');
  const gid = i.guildId;
  const g = ak(gid);
  const s = settingsOf(gid);

  // Semester reset confirmation
  if (action === 'semno') return i.update({ embeds: [new EmbedBuilder().setColor(colors.muted).setTitle('Cancelled').setDescription('Nothing was changed.')], components: [] });
  if (action === 'semok') {
    if (!isBoard(i)) return fail(i, 'Only the board can do this.');
    const f = flows.get(arg);
    if (!f || f.kind !== 'semester') return fail(i, 'This confirmation expired. Start the semester again from the Board Panel.');
    flows.delete(arg);
    await i.deferUpdate();
    await applySemester(i.client, gid, f.sem);
    return i.editReply({ embeds: [new EmbedBuilder().setColor(colors.success).setTitle(`🗓️ ${f.sem.name} Started`)
      .setDescription(`The old semester is archived and everything is fresh.\n\nNext: make sure every team is added (**Add or Remove a Team**), then post the panel with **Post the Sign-Up Panel**.`)], components: [] });
  }

  // Board approves / denies a game
  if (action === 'gok' || action === 'gno') {
    if (!isBoard(i)) return fail(i, 'Only the board can approve games.');
    const t = g.teams[arg];
    if (!t?.game || String(t.gameVer) !== ver) return i.update({ components: [] }).catch(() => fail(i, 'This request is out of date.'));
    if (action === 'gno') {
      return i.showModal(new ModalBuilder().setCustomId(`ah:gnm:${arg}:${ver}`).setTitle('Deny This Game').addLabelComponents(
        new LabelBuilder().setLabel('Why? (sent to the team)').setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(400))));
    }
    t.gameStatus = 'approved';
    t.approvedBy = i.user.id;
    store.save();
    await i.update({ embeds: [EmbedBuilder.from(i.message.embeds[0]).setColor(colors.success).setTitle('✅ aktivHverdag Game Approved')
      .setFooter({ text: `Approved by ${i.member?.displayName ?? i.user.username} · ${pictureNote(gid, t.game)}`.slice(0, 2048) })],
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ah:pic:${arg}`).setLabel('Event Picture').setEmoji('🖼️').setStyle(ButtonStyle.Secondary))] });
    await notifyTeam(i.client, gid, arg, new EmbedBuilder().setColor(colors.success).setTitle('🎮 Your Game Is Approved!')
      .setDescription(`The board approved **${t.game}** for <@&${arg}>'s aktivHverdag. It now shows on the Discord event and the website. Have fun! 💙`));
    await refreshTeam(i.client, gid, arg);
    return;
  }

  // 🖼️ Upload a cover picture for a team's game (approval message) or any game (Game Pictures action)
  if (action === 'pic' || action === 'picg') {
    if (!isBoard(i)) return fail(i, 'Only the board can set event pictures.');
    const game = action === 'pic' ? g.teams[arg]?.game : pictureGames.get(arg)?.game;
    if (!game) return fail(i, 'That game isn\'t known anymore — try again.');
    const token = Math.random().toString(36).slice(2, 10);
    pictureGames.set(token, { game, at: Date.now() });
    return i.showModal(new ModalBuilder().setCustomId(`ah:picm:${token}`).setTitle(`Event Picture: ${game}`.slice(0, 45)).addLabelComponents(
      new LabelBuilder().setLabel('Picture').setDescription('A wide PNG or JPG works best (at least 1600×640). Used for every event with this game.')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('file').setMinValues(1).setMaxValues(1).setRequired(true))));
  }

  // Team sign-up from the panel
  if (action === 'su') {
    const teams = teamsOfMember(gid, i.member);
    if (!teams.length) return fail(i, 'You\'re not on a team that can sign up. Ask the board to add your team.');
    if (teams.length > 1) {
      return i.reply({ flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
        embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('Which Team?').setDescription('You\'re on more than one team. Which one are you signing up?')],
        components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('ah:sut').setPlaceholder('Choose your team')
          .addOptions(teams.slice(0, 25).map((r) => ({ label: (i.guild?.roles?.cache?.get?.(r)?.name ?? r).slice(0, 100), value: r }))))] });
    }
    return startSignup(i, teams[0], false);
  }
  if (action === 'sut') return startSignup(i, i.values[0], true);
  if (action === 'sud') {
    const f = flows.get(arg);
    if (!f || f.uid !== i.user.id) return fail(i, 'This sign-up expired. Press **Sign up my team** again.');
    f.dates = i.values;
    f.at = Date.now();
    return i.showModal(gameModal(`ah:sum:${arg}`, 'Your aktivHverdag Game'));
  }
  if (action === 'mine') {
    const teams = teamsOfMember(gid, i.member);
    const mine = teams.filter((r) => g.teams[r]?.captainId);
    if (!mine.length) return fail(i, teams.length ? 'Your team hasn\'t signed up yet — press **Sign up my team**.' : 'You\'re not on a registered team.');
    const lines = mine.map((r) => {
      const t = g.teams[r];
      const st = t.gameStatus === 'approved' ? '✅ approved' : t.gameStatus === 'denied' ? '❌ denied — pick another with **Change our game**' : '⏳ waiting for the board';
      return `**<@&${r}>**\n👑 Captain: <@${t.captainId}>\n📅 ${t.dates.map((d) => `\`${short(d)}\``).join(', ')} · ${s.time}–${endTime(s)}\n🎮 ${t.game ?? '*none*'} — ${st}`;
    });
    return ok(i, lines.join('\n\n'), '🔎 Your aktivHverdag Sign-Up');
  }

  // 🎮 Set game (from a team's post or the panel)
  if (action === 'setgame' || action === 'pgame') {
    let roleId = arg;
    if (action === 'pgame') {
      const mine = teamsOfMember(gid, i.member).filter((r) => g.teams[r]?.captainId);
      if (!mine.length) return fail(i, 'Your team hasn\'t signed up yet — press **Sign up my team** first.');
      roleId = mine[0];
    }
    if (!i.member?.roles?.cache?.has?.(roleId) && !isBoard(i)) return fail(i, `Only <@&${roleId}> members (or the board) can set this game.`);
    return i.showModal(gameModal(`ah:sgm:${roleId}`, 'Set Your aktivHverdag Game', g.teams[roleId]?.game));
  }

  // ✅ / ❌ on a team's post
  const shift = Object.values(g.shifts).find((x) => x.messageId === i.message.id);
  if (!shift) return fail(i, 'This sign-up is no longer active.');
  if (shift.finished) return fail(i, 'This session is already over.');
  if (!i.member.roles.cache.has(shift.roleId)) return fail(i, `This shift is for <@&${shift.roleId}> members only.`);

  const uid = i.user.id;
  const list = action === 'join' ? 'joining' : 'notJoining';
  const already = shift[list].includes(uid);
  shift.joining = shift.joining.filter((x) => x !== uid);
  shift.notJoining = shift.notJoining.filter((x) => x !== uid);
  if (!already) shift[list].push(uid); // clicking the same button again clears your answer
  store.save();
  await i.update(render(shift, s, gid));
  if ((await syncEvent(i.client, gid, shift, s)) !== 'later') store.save(); // "Hosts: x/y joining"
}

async function startSignup(i, roleId, fromMenu) {
  const problem = await signupCheck(i, roleId);
  if (problem) return fromMenu ? i.update({ embeds: [new EmbedBuilder().setColor(colors.danger).setTitle('⚠️ Hold up').setDescription(problem)], components: [] }) : fail(i, problem);
  sweep();
  const token = Math.random().toString(36).slice(2, 10);
  flows.set(token, { uid: i.user.id, gid: i.guildId, roleId, dates: [], at: Date.now(), kind: 'signup' });
  const p = datePicker(i.guildId, token, roleId);
  return fromMenu ? i.update(p) : i.reply(p);
}

async function notifyTeam(client, gid, roleId, embed) {
  const channelId = ak(gid).teamRoles[roleId]?.channelId ?? Object.values(ak(gid).shifts).find((x) => x.roleId === roleId)?.channelId;
  if (!channelId) return;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  await ch?.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

async function onModal(i) {
  const [, action, arg, ver] = i.customId.split(':');
  const gid = i.guildId;
  const g = ak(gid);

  if (action === 'picm') {
    if (!isBoard(i)) return fail(i, 'Only the board can set event pictures.');
    const p = pictureGames.get(arg);
    if (!p) return fail(i, 'This form expired — press the button again.');
    pictureGames.delete(arg);
    const file = i.fields.getUploadedFiles?.('file')?.first?.();
    if (!file?.url) return fail(i, 'No picture was attached.');
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try { await COVER().savePicture(gid, p.game, file.url); } catch (err) { return fail(i, `Couldn't save that picture: ${err.message}.`); }
    const n = await refreshGameCovers(i.client, gid, p.game);
    return ok(i, `Saved as the event picture for **${p.game}**.${n ? ` ${n} upcoming event${n === 1 ? '' : 's'} updated.` : ' It\'s used for every new event with this game.'}`, '🖼️ Event Picture Saved');
  }

  if (action === 'sum') {
    const f = flows.get(arg);
    if (!f || f.uid !== i.user.id || !f.dates?.length) return fail(i, 'This sign-up expired. Press **Sign up my team** again.');
    flows.delete(arg);
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    return register(i, f, i.fields.getTextInputValue('game'), i.fields.getTextInputValue('why'));
  }

  if (action === 'sgm') {
    if (!i.member?.roles?.cache?.has?.(arg) && !isBoard(i)) return fail(i, 'Only that team (or the board) can set this game.');
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const { byBoard, asked } = await setGame(i, arg, i.fields.getTextInputValue('game'), i.fields.getTextInputValue('why'));
    return ok(i, byBoard
      ? `**${g.teams[arg].game}** is set for <@&${arg}> and approved. The sign-ups and Discord events are updated.`
      : `**${g.teams[arg].game}** is ${asked ? 'sent to the board for approval' : 'saved — the board needs to approve it'}. Until then the event says *To be announced*.`,
    '🎮 Game Saved');
  }

  if (action === 'gnm') {
    if (!isBoard(i)) return fail(i, 'Only the board can deny games.');
    const t = g.teams[arg];
    if (!t || String(t.gameVer) !== ver) return fail(i, 'This request is out of date.');
    const reason = i.fields.getTextInputValue('reason')?.trim();
    t.gameStatus = 'denied';
    store.save();
    await i.update({ embeds: [EmbedBuilder.from(i.message.embeds[0]).setColor(colors.danger).setTitle('❌ aktivHverdag Game Denied')
      .setFooter({ text: `Denied by ${i.member?.displayName ?? i.user.username}${reason ? ` · ${reason}` : ''}`.slice(0, 2048) })], components: [] });
    await notifyTeam(i.client, gid, arg, new EmbedBuilder().setColor(colors.danger).setTitle('🎮 Please Pick Another Game')
      .setDescription(`The board didn't approve **${t.game}** for <@&${arg}>'s aktivHverdag.${reason ? `\n\n**Why:** ${reason}` : ''}\n\nTap **🎮 Set game** on your sign-up post (or **Change our game** on the sign-up panel) to suggest another one.`));
    await refreshTeam(i.client, gid, arg);
  }
}

// ── Scheduler (every 30 s from index.js) ────────────────────
async function tick(client) {
  const now = Date.now();
  let changed = false;

  for (const gid of store.guildIds()) {
    const g = ak(gid);
    const s = settingsOf(gid);
    const offsets = parseOffsets(s.reminders) ?? [];

    for (const shift of Object.values(g.shifts)) {
      const start = startOf(shift, s);

      // Post the sign-up when it's time (retries next tick if Discord fails)
      if (!shift.finished && !shift.messageId && now >= postAt(shift, s) && now <= start) {
        if (await postShift(client, gid, shift, s)) changed = true;
      }

      // Discord event: created two weeks before, then kept in sync (recreated if deleted by hand)
      if (!shift.finished && now >= start - eventLead(s) && now < start) {
        const r = await syncEvent(client, gid, shift, s);
        if (r === 'created' || r === 'updated') changed = true;
      }

      if (!shift.finished && shift.messageId) {
        for (const offset of offsets) {
          const key = String(offset);
          if (shift.sent.includes(key)) continue;
          const due = start - offset;
          if (now < due) continue;
          shift.sent.push(key);
          changed = true;
          if (now - due > 15 * 60_000 || now > start) continue; // too late (bot was offline)
          await sendReminder(client, gid, shift, s, offset);
        }
      }

      if (!shift.finished && now > start + Math.max(s.durationHours * HOUR, s.eventMinutes * 60_000)) {
        shift.finished = true;
        changed = true;
        await refresh(client, shift, s, gid);
      }
      if (shift.finished && now > start + 14 * 24 * HOUR) {
        delete g.shifts[shift.id];
        changed = true;
      }
    }
  }
  if (changed) store.save();
}

async function sendReminder(client, gid, shift, s, offset) {
  const channel = await client.channels.fetch(shift.channelId).catch(() => null);
  if (!channel) return;
  const start = startOf(shift, s);
  const location = shift.location ?? s.location;
  const n = shift.joining.length;
  const link = `https://discord.com/channels/${gid}/${shift.channelId}/${shift.messageId}`;
  const game = approvedGame(gid, shift.roleId);
  const gameLine = game ? ` You're hosting **${game}**.` : '';

  if (n < s.minPerTeam) {
    const missing = s.minPerTeam - n;
    await channel.send({
      ...rolePing(gid, shift.roleId),
      embeds: [new EmbedBuilder().setColor(colors.danger)
        .setTitle(`⚠️ aktivHverdag in ${humanOffset(offset)} — ${missing} more needed`)
        .setDescription(
          `<@&${shift.roleId}> is responsible for aktivHverdag ${ts(start, 'F')} at **${location}**, ` +
          `but only **${n} of ${s.minPerTeam}** required members have signed up.${gameLine}\n\n` +
          `If you can attend, please tap **✅ Joining** on the [sign-up](${link}). Thank you! 💙`)],
    }).catch(() => {});
    if (s.alertChannelId) {
      const alert = await client.channels.fetch(s.alertChannelId).catch(() => null);
      await alert?.send({
        embeds: [new EmbedBuilder().setColor(colors.warning)
          .setTitle('🚨 aktivHverdag understaffed')
          .setDescription(`<@&${shift.roleId}> has **${n}/${s.minPerTeam}** for ${ts(start, 'F')} (${ts(start, 'R')}).\n[Go to sign-up](${link}) • Shift ID \`${shift.id}\``)],
      }).catch(() => {});
    }
  } else {
    await channel.send({
      content: shift.joining.map((u) => `<@${u}>`).join(' '),
      allowedMentions: { users: shift.joining },
      embeds: [new EmbedBuilder().setColor(colors.success)
        .setTitle(`⏰ aktivHverdag in ${humanOffset(offset)}`)
        .setDescription(
          `Reminder: you're on aktivHverdag duty for <@&${shift.roleId}> ${ts(start, 'F')} at **[${location}](${mapsUrl(location)})**.${gameLine}\n\n` +
          `Can't make it anymore? Please update the [sign-up](${link}) as soon as possible so your team can find a replacement. Thank you! 💙`)],
    }).catch(() => {});
  }
}

module.exports = {
  name: 'aktivhverdag', commands: [command], commandNames: ['aktivhverdag'], prefix: 'ah',
  onCommand, onButton, onModal, tick, render, parseDate, panelChoices,
  _: { parseStart, semesterDates, slots, eventSpec, syncEvent, panelPayload, settingsOf, startOf },
};
