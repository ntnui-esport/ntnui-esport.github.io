# NTNUI E-Sport Inhouse Bot

The Discord bot for **NTNUI E-Sport**, the esports group of NTNUI, the student sports club at NTNU in Trondheim, Norway.

## What it does
- **Inhouse games:** members queue in Discord and the bot makes balanced 5v5 teams for League of Legends, Valorant and Overwatch.
- **League draft:** captains ban and pick champions together inside Discord.
- **Valorant map veto:** a veto website like the League draft. The map pool is shown first so teams can plan, then a coin toss, a side pick and alternating bans until one map is left. Players open it with their own 🔑 link, so only a team's players can take its captain seat.
- **Team recruitment:** applications, tryout sessions with hand-built trial games, team formation and a joint team announcement, for League, Valorant, CS2, Overwatch and Deadlock. Members can also apply and follow their application on [ntnuiesport.com/tryouts](https://ntnuiesport.com/tryouts/), signing in with Discord (scope `identify` only).
- **Match tracking:** results, match history and simple stats for our members.
- **Club life:** event reminders, volleyball sign-ups, support tickets and more.

## Riot Games API
For League of Legends the bot uses the official Riot API to look up players' rank when they register, and tournament codes so players can join the right custom lobby directly. Region: EUW.

All games are free. There are no entry fees, prizes or real-money betting.

---
NTNUI E-Sport Inhouse Bot isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games and all associated properties are trademarks or registered trademarks of Riot Games, Inc.

## Code
The bot is written in JavaScript with [discord.js](https://discord.js.org/) and runs on Node.js 18.17 or newer.

- `src/`: the bot itself (`src/index.js` starts it, features live in `src/modules/`)
- `tests/simulate.js`: a full simulated run of every feature; `tests/tryouts-sim.js`: the whole recruitment flow; `tests/checkin-sim.js`: the team check-in; `tests/web-sim.js`: the Tryouts website API against Discord; `tests/web-page.js`: the Tryouts page in a browser (`npm run test:page`); `tests/unit/`: focused tests. `npm test` runs them all
  (GitHub runs them automatically on every pull request).
- `docs/ARCHITECTURE.md`: how the code is organised (start here); `CONTRIBUTING.md`: how to work on it and release
- `docs/RECRUITMENT.md`: Team Recruitment & Tryouts (for Tryout Managers and developers)
- `docs/WEBSITE.md`: the Tryouts page on the website (setup, Discord sign-in, recovery); `docs/API.md`: the recruitment API
- `docs/CHECK-IN.md`: Team Check-In, who is staying next semester (for the board and developers)
- `docs/BACKUPS.md`: how the data is protected, and how to restore a backup or roll back an update
- `CHANGELOG.md`: what changed in each version
- `docs/BOT-2.0-REPORT.md`: the Bot 2.0 overhaul (issues fixed, tests, data safety, deployment, what is still open)
- `assets/`: images and fonts used in the bot's cards
- `bot.env.example`: the settings the bot needs. Copy it to `bot.env` and fill it in. `bot.env` holds the bot's secrets and is never committed.

Commands: `npm install`, then `npm run deploy` (register slash commands) and `npm start`.

Old inhouse records of club members (`src/content/legacy-*.js`) are left out of this public repository for privacy.
