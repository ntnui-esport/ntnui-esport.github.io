// Registers the slash commands with Discord. Run once after setup, and again
// whenever you change a command:  npm run deploy
require('./env');
const { REST, Routes } = require('discord.js');
const modules = require('./modules');

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error('DISCORD_TOKEN and CLIENT_ID must be set in .env');
  process.exit(1);
}

// Only member commands (+ /panel) go in Discord's / menu. Admin actions live in the board panel instead.
// Set REGISTER_ALL_COMMANDS=1 in bot.env to also register the old admin commands (e.g. as a backup).
const { MEMBER_COMMANDS } = require('./modules/board');
const all = modules.flatMap((m) => m.commands.map((c) => c.toJSON()));
const body = process.env.REGISTER_ALL_COMMANDS === '1' ? all : all.filter((c) => MEMBER_COMMANDS.has(c.name));
const rest = new REST().setToken(DISCORD_TOKEN);

(async () => {
  const route = GUILD_ID ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID) : Routes.applicationCommands(CLIENT_ID);
  const data = await rest.put(route, { body });
  console.log(`✅ Registered ${data.length} commands ${GUILD_ID ? `in server ${GUILD_ID} (instant)` : 'globally (can take up to an hour)'}:`);
  console.log(data.map((c) => `   /${c.name}`).join('\n'));
})().catch((err) => {
  console.error('❌ Failed to register commands:', err);
  process.exit(1);
});
