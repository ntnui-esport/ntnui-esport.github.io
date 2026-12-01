// Loads the bot.env file next to package.json. Prints which keys it found (never the values).
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'bot.env');

if (!fs.existsSync(file)) {
  console.error(`[env] No .env file found at ${file}`);
} else {
  const found = [];
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[​-‍﻿]/g, '').trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    process.env[key] = value;
    if (value) found.push(key);
  }
  console.log(`[env] Loaded ${file} → ${found.join(', ') || 'NOTHING (file is empty?)'}`);
}
