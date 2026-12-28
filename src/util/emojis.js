// Custom emojis from assets/emojis/*.png are uploaded as the bot's own
// "application emojis" (they don't use server emoji slots and work in every server).
// The file name becomes the emoji name, e.g. lol_top.png → <:lol_top:123…>.

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'assets', 'emojis');
const custom = {};
let synced = false; // true once the start-up sync is over (also when it failed: then the normal emojis are used)

async function syncEmojis(client) {
  if (!fs.existsSync(DIR)) { synced = true; return custom; }
  try {
    await client.application.fetch();
    const existing = await client.application.emojis.fetch();
    for (const file of fs.readdirSync(DIR).filter((f) => /\.(png|gif|jpe?g|webp)$/i.test(f))) {
      const name = file.replace(/\.[^.]+$/, '').replace(/[^a-z0-9_]/gi, '_').slice(0, 32);
      let emoji = existing.find((e) => e.name === name);
      if (!emoji) {
        emoji = await client.application.emojis.create({ attachment: path.join(DIR, file), name });
        console.log(`[emojis] uploaded :${name}:`);
      }
      custom[name] = emoji.toString();
    }
  } catch (err) {
    console.warn('[emojis] could not sync custom emojis — using normal emojis instead:', err.message);
  }
  synced = true;
  return custom;
}

/** '<:name:id>' if the custom emoji exists, otherwise the fallback (e.g. a normal emoji). */
const emoji = (name, fallback) => custom[name] ?? fallback;

module.exports = { syncEmojis, emoji, custom, synced: () => synced };
