require('./env');
require('./util/brand').install(); // NTNUI E-Sport logo on every embed
const { Client, GatewayIntentBits, Partials, Events, MessageFlags, ActivityType } = require('discord.js');

// Discord only waits 3 seconds for an answer. If a command is still busy after 2 s
// (e.g. posting a panel with images), answer "thinking…" so it never times out.
const { autoDefer } = require('./util/defer');
const store = require('./store');
const { fail } = require('./util/embeds');

store.load();
const modules = require('./modules');

if (!process.env.DISCORD_TOKEN) {
  console.error('DISCORD_TOKEN is missing — copy .env.example to .env and fill it in.');
  process.exit(1);
}

// Safety nets: log problems instead of letting one bad event take the whole bot offline
process.on('unhandledRejection', (err) => console.error('[unhandled]', err));
process.on('uncaughtException', (err) => console.error('[uncaught]', err));
let current = null;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.flush();
    current?.destroy();
    process.exit(0);
  });
}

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

    // One shared scheduler for reminders (events + volleyball).
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        for (const m of modules) {
          try { await m.tick?.(client); } catch (err) { console.error(`[scheduler ${m.name}]`, err); }
        }
      } finally {
        running = false;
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
      console.error(`[interaction ${i.customId ?? i.commandName}]`, err);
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
