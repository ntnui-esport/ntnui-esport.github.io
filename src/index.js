require('./env');
require('./util/brand').install(); // NTNUI E-Sport logo on every embed
const { Client, GatewayIntentBits, Partials, Events, MessageFlags, ActivityType } = require('discord.js');

// Discord only waits 3 seconds for an answer. If a command is still busy after 2 s
// (e.g. posting a panel with images), answer "thinking…" so it never times out.
const { autoDefer } = require('./util/defer');
const store = require('./store');
const { fail } = require('./util/embeds');
const { report, describe, redact } = require('./util/safe');
const { createScheduler, setShared } = require('./util/scheduler');
const alerts = require('./util/alerts');

// Logs never show secrets or the contents of failed Discord requests (message text, form answers): every error
// object printed anywhere in the bot goes through the same safe description.
for (const level of ['error', 'warn']) {
  const original = console[level].bind(console);
  console[level] = (...args) => original(...args.map((a) => (a instanceof Error || (a && typeof a === 'object' && a.stack && a.message) ? describe(a) : typeof a === 'string' ? redact(a) : a)));
}

store.load();
const RECOVERY = store.status().recovery; // the data couldn't be loaded: start in maintenance mode (see below)
const modules = RECOVERY ? [] : require('./modules');

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is missing — copy bot.env.example to bot.env and fill it in.');
  process.exit(1);
}

// Safety nets.
//  • A failed promise somewhere (unhandledRejection) is logged and isolated: it belongs to one click or one job.
//  • A thrown error nobody caught (uncaughtException) means some part of the bot is in an unknown state. The data is
//    saved at once. Network blips from Discord are tolerated; anything else counts, and after 5 in 10 minutes the bot
//    stops in a controlled way (data saved first) so SparkedHost restarts it clean instead of limping on.
//  • Running out of memory or disk can't be fixed from inside: the bot saves and stops (SparkedHost restarts it).
process.on('unhandledRejection', (err) => report('unhandled', err));
const crashes = [];
const NETWORK = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|other side closed|UND_ERR/i;
process.on('uncaughtException', (err) => {
  report('uncaught', err);
  store.flush();
  if (/heap out of memory|ENOSPC/i.test(String(err?.message))) { console.error('[bot] out of memory or disk — stopping (data saved).'); return shutdown(1); }
  if (NETWORK.test(`${err?.code} ${err?.message}`)) return; // Discord / network hiccup: discord.js reconnects by itself
  const now = Date.now();
  crashes.push(now);
  while (crashes.length && now - crashes[0] > 10 * 60_000) crashes.shift();
  if (crashes.length >= 5) { console.error('[bot] 5 unexpected errors in 10 minutes — stopping cleanly (data saved). SparkedHost restarts it; check the console above for the cause.'); shutdown(1); }
});
let current = null;
let stopping = false;
/** Stop cleanly: save, close the draft website, log out of Discord. Never takes more than 5 seconds. */
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(code), 5000).unref();
  try { store.flush(); } catch (err) { console.error('[bot] final save failed', err); }
  try { require('./modules/inhouse/draftweb').stop(); } catch { /* not running */ }
  Promise.resolve(current?.destroy()).catch(() => {}).finally(() => process.exit(code));
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shutdown(0));

function start(withMembers) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent, // needed to save ticket transcripts + the moderation log
      GatewayIntentBits.GuildVoiceStates, // inhouse: move players into their team voice channel; temp voice
      GatewayIntentBits.GuildModeration, // moderation log: bans
      ...(withMembers ? [GatewayIntentBits.GuildMembers] : []), // moderation log: joins, leaves, role changes (privileged)
    ],
    partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.User],
  });

  client.once(Events.ClientReady, (c) => {
    console.log(`✅ Logged in as ${c.user.tag} — serving ${c.guilds.cache.size} server(s)`);
    if (RECOVERY) {
      c.user.setPresence({ status: 'dnd', activities: [{ name: '⚠️ Maintenance: data recovery needed', type: ActivityType.Custom, state: '⚠️ Maintenance: data recovery needed' }] });
      console.error(`[bot] ⛔ started in RECOVERY MODE (${RECOVERY.reason}). Every feature is paused and nothing is saved until a good db.json is put back. See docs/BACKUPS.md → "Recovery mode".`);
      return;
    }
    const s0 = store.status();
    const notify = (a) => alerts.alert(c, a).catch(() => {});
    if (s0.loadedFrom && s0.loadedFrom !== 'db.json') notify({ key: 'loaded-backup', kind: 'warn', title: '♻️ Data Loaded From a Backup', lines: [`The main data file couldn't be read when I started, so I loaded the backup **${s0.loadedFrom}**. Changes made after that backup may be missing. The unreadable file was kept on the server (data/db.json.corrupt-…).`] });
    if (s0.problems?.length) notify({ key: 'integrity', kind: 'warn', title: '🩺 Data Check Found Problems', lines: [`${s0.problems.length} problem(s) in the saved data. Counters were fixed; nothing was deleted. First ones:`, ...s0.problems.slice(0, 5).map((x) => `• ${x}`), 'Details: Staff Control Centre → Bot Health.'] });
    // One module failing to start must never take the others (or the bot) down
    for (const m of modules) {
      try { const r = m.init?.(client); if (r?.catch) r.catch((err) => console.error(`[init ${m.name}]`, err)); } catch (err) { console.error(`[init ${m.name}]`, err); }
    }

    // One shared scheduler (every 30 s). Each module ticks on its own: a slow or stuck module never holds up
    // the others, and a stuck module is stopped and restarted instead of blocking itself forever (src/util/scheduler.js).
    const scheduler = createScheduler({ timeoutMs: 3 * 60_000, alert: notify });
    for (const m of modules) if (m.tick) scheduler.add(m.name, (cl, ctx) => m.tick(cl, ctx));
    scheduler.add('data file', () => { // saving keeps failing (disk full?) → staff hear about it
      const st = store.status();
      if (st.failingSince && Date.now() - st.failingSince > 5 * 60_000) notify({ key: 'save-failing', kind: 'bad', title: '💾 Saving Data Is Failing', lines: [`I haven't been able to save since <t:${Math.floor(st.failingSince / 1000)}:R> (${st.lastSaveError?.message ?? 'unknown error'}). Changes are only in memory: check the disk space in SparkedHost, then restart.`] });
      if (st.backupCheck && !st.backupCheck.ok) notify({ key: 'backup-bad', kind: 'bad', title: '💾 A Backup Couldn\'t Be Read Back', lines: [`The backup ${st.backupCheck.file} was written but can't be read (disk problem?). Check SparkedHost → disk space.`] });
    });
    setShared(scheduler);
    const tick = () => { if (!stopping) scheduler.run(client); };
    tick();
    setInterval(tick, 30_000);

    // "Playing …" status under the bot's name
    const { presence } = require('./config');
    let turn = 0;
    const setStatus = () => {
      try {
        const fixed = process.env.BOT_STATUS?.trim();
        let live = 0;
        let queued = 0;
        for (const gid of store.guildIds()) {
          const ih = store.guild(gid).inhouse;
          live += Object.values(ih?.matches ?? {}).filter((m) => m.status === 'live' && !m.test).length;
          queued += Object.values(ih?.queues ?? {}).flat().filter((e) => !String(e.userId).startsWith('9000000000000000')).length;
        }
        const options = fixed ? [{ type: 'Playing', text: fixed }]
          : (presence?.rotate ?? []).filter((o) => !(o.text.includes('{live}') && !live) && !(o.text.includes('{queued}') && !queued));
        if (!options.length) return;
        const o = options[turn++ % options.length];
        const name = o.text.replace('{live}', live).replace('{queued}', queued).replace('match(es)', live === 1 ? 'match' : 'matches');
        client.user.setPresence({ status: 'online', activities: [{ name, type: ActivityType[o.type] ?? ActivityType.Playing }] });
      } catch (err) { console.error('[status]', err.message); }
    };
    setStatus();
    setInterval(setStatus, Math.max(15, presence?.everySeconds ?? 60) * 1000);
  });

  client.on(Events.InteractionCreate, async (i) => {
    if (RECOVERY) { // maintenance mode: say so (staff get the steps), never act on anything
      const staff = i.memberPermissions?.has?.(1n << 5n); // Manage Server
      const text = staff
        ? `⛔ **The bot is in recovery mode.** Its data file couldn't be read and no backup could be loaded, so every feature is paused and nothing is saved (to protect the data).\n\n**To fix:** in SparkedHost → Files, put a good copy in \`data/db.json\` (a file from \`data/backups/\`, or the latest nightly backup file from Discord, renamed to db.json), then restart the bot. The unreadable file is kept as \`data/db.json.corrupt-…\`. Guide: docs/BACKUPS.md → "Recovery mode".`
        : '🛠️ The bot is under maintenance right now. Please try again later.';
      return i.isRepliable?.() ? i.reply({ content: text, flags: MessageFlags.Ephemeral }).catch(() => {}) : null;
    }
    // Outside the server (DMs) only buttons/forms built for DMs are handled: their action starts with "dm" (e.g. ih:dmmvp:…)
    if (!i.inGuild() && !((i.isButton?.() || i.isModalSubmit?.() || i.isAnySelectMenu?.()) && /^[a-z]+:dm/.test(i.customId ?? ''))) return;
    try {
      if (i.isChatInputCommand()) {
        const m = modules.find((mod) => mod.commandNames.includes(i.commandName));
        const stop = autoDefer(i);
        try { return await m?.onCommand(i); } finally { stop(); }
      }
      if (i.isButton() || i.isModalSubmit() || i.isAnySelectMenu()) {
        const prefix = i.customId.split(':')[0];
        const m = modules.find((mod) => mod.prefix === prefix);
        if (!m) { // a button from a feature that no longer exists (or an old panel): say so instead of "interaction failed"
          return fail(i, 'This button is from an older version of the bot. Open the panel again (or ask the board to refresh it).').catch(() => {});
        }
        const stop = autoDefer(i); // a slow click answers "thinking…" instead of failing after 3 s
        try { return await (i.isModalSubmit() ? m.onModal?.(i) : m.onButton?.(i)); } finally { stop(); }
      }
    } catch (err) {
      // The click took too long or was answered twice (Discord gives 3 s, then 15 min): nothing to tell anyone,
      // and nothing to reply to. Logged quietly so it doesn't look like a bug in the health check.
      if (require('./util/dc').isExpired(err)) { console.warn(`[interaction] expired or already answered: ${String(i.customId ?? i.commandName).split(':').slice(0, 2).join(':')}`); return; }
      const ref = Date.now().toString(36).slice(-5).toUpperCase(); // so staff can find this exact error in the console
      report(`interaction ${String(i.customId ?? i.commandName).split(':').slice(0, 2).join(':')} #${ref}`, err);
      await fail(i, `Something went wrong on my end (error #${ref}). Try again; if it keeps happening, tell an admin and mention #${ref}.`).catch(() => {});
    }
  });

  client.on(Events.Error, (err) => console.error('[discord]', err));
  client.on(Events.ShardError, (err) => console.error('[discord connection]', err.message));
  current = client;

  client.login(process.env.DISCORD_TOKEN).catch((err) => {
    // "Server Members Intent" not switched on in the Developer Portal → start without it instead of not starting at all
    if (withMembers && /disallowed intents/i.test(String(err?.message))) {
      console.warn('⚠️ "Server Members Intent" is off in the Discord Developer Portal — starting without it. The moderation log won\'t see joins, leaves or role changes until you turn it on (Bot → Privileged Gateway Intents).');
      client.destroy().catch?.(() => {});
      return start(false);
    }
    console.error('Login failed:', err?.message ?? err);
    process.exit(1);
  });
}

start(true);
