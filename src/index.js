require('./env');
require('./util/brand').install(); // NTNUI E-Sport logo on every embed
const { Client, GatewayIntentBits, Partials, Events, MessageFlags, ActivityType } = require('discord.js');

// Discord only waits 3 seconds for an answer. If a command is still busy after 2 s
// (e.g. posting a panel with images), answer "thinking…" so it never times out.
const { autoDefer } = require('./util/defer');
const store = require('./store');
const { fail } = require('./util/embeds');
const { report, tickStarted, tickDone } = require('./util/safe');

store.load();
const modules = require('./modules');

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is missing — copy bot.env.example to bot.env and fill it in.');
  process.exit(1);
}

// Safety nets: log problems instead of letting one bad event take the whole bot offline.
// The data is saved right away after an unexpected error. If errors pile up (20 in a minute), the bot
// stops in a controlled way (data saved first) so SparkedHost can restart it clean instead of limping on.
process.on('unhandledRejection', (err) => report('unhandled', err));
const crashes = [];
process.on('uncaughtException', (err) => {
  report('uncaught', err);
  store.flush();
  const now = Date.now();
  crashes.push(now);
  while (crashes.length && now - crashes[0] > 60_000) crashes.shift();
  if (crashes.length >= 20) { console.error('[bot] too many unexpected errors in one minute — stopping (data saved). Restart the bot.'); shutdown(1); }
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
    // One module failing to start must never take the others (or the bot) down
    for (const m of modules) {
      try { const r = m.init?.(client); if (r?.catch) r.catch((err) => console.error(`[init ${m.name}]`, err)); } catch (err) { console.error(`[init ${m.name}]`, err); }
    }

    // One shared scheduler (every 30 s). Each module ticks on its own: a slow or stuck module never holds up
    // the others (e.g. a hanging Discord call in one feature can't stop queue schedules or backups).
    const busy = new Map(); // module name → when its current tick started
    const tick = () => {
      if (stopping) return;
      for (const m of modules) {
        if (!m.tick) continue;
        const since = busy.get(m.name);
        if (since) {
          if (Date.now() - since > 5 * 60_000 && !m._slowWarned) { m._slowWarned = true; console.warn(`[scheduler ${m.name}] still busy after 5 minutes — its next runs are skipped until it finishes`); }
          continue;
        }
        busy.set(m.name, Date.now());
        tickStarted(m.name);
        let failed = null;
        Promise.resolve().then(() => m.tick(client))
          .catch((err) => { failed = err; report(`scheduler ${m.name}`, err); })
          .finally(() => { busy.delete(m.name); m._slowWarned = false; tickDone(m.name, failed); });
      }
    };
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
        if (!m) return;
        return await (i.isModalSubmit() ? m.onModal?.(i) : m.onButton?.(i));
      }
    } catch (err) {
      report(`interaction ${i.customId ?? i.commandName}`, err);
      await fail(i, 'Something went wrong on my end. If this keeps happening, tell an admin.').catch(() => {});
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
