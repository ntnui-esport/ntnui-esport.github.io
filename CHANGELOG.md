# Changelog

The bot's version is in `package.json`. Each release lists what changed and whether the update needs
`npm install` (new or updated packages) or `npm run deploy` (changed slash commands).

## 1.2.0 · Bot 2.0, phase 2: architecture (December 2026)

No `npm install` and no `npm run deploy` needed. Nothing changes for players or staff: this release is about
making the bot easier and safer to work on.

- The 5,000-line `inhouse/index.js` is split into 20 feature files (queue, ready checks, matches, results,
  economy, profiles, …). The split was done with a scope-aware script so every reference is exact, and the full
  simulation passes unchanged.
- One shared download helper: map lists, champion data, icons, emblems, avatars and pictures all use
  `src/util/http.js` now (timeouts, retries, de-duplication) instead of eight separate copies.
- Shared error handling (`src/util/safe.js`). The inhouse 30-second tick is now small isolated jobs, plus one
  per match: before, one error skipped everything after it in that tick (schedules, cleanup, backups).
- Removed code that nothing used.
- New developer docs: `docs/ARCHITECTURE.md` (map of the code, data rules, decisions) and `CONTRIBUTING.md`.
- New tests: shared error handling, and a check that a failing tick job doesn't stop the others.

## 1.1.0 · Bot 2.0, phase 1: stabilisation (December 2026)

Needs `npm install` (security update of a package). No `npm run deploy` needed.

### Data safety
- Saving is crash-safe: data is written to a temporary file, flushed to disk and swapped in one step, in the
  background so clicks stay fast.
- Automatic compressed backups on the server: hourly (48 kept), daily (30 kept), and a safety copy before every
  upgrade, restore and manual backup.
- Start-up integrity check: a broken data file is set aside and the newest good backup is loaded; small problems
  (negative balances, duplicate queue entries, a match counter that is behind) are repaired.
- Data layout versions with one-time upgrades (backup first).
- Restore any backup from Discord (Backups & Restore, Manage Server only), with a safety copy so it can be undone.
- Nightly Discord backups are compressed when they would be too big for Discord.
- Finished matches are no longer deleted after 30 days: they move to a compact archive, so profiles, Wrapped and
  season recaps keep the full history.
- Ending a season, or resetting one game's leaderboard, now keeps everyone's full stats instead of only the top list.

### Bugs fixed
- Two matches could be created from one ready check when the last player (or staff pressing Force start)
  double-clicked.
- The +20 Studiepoeng for playing was paid after the Discord posts; a crash in between meant no reward.
  It is now paid together with the stats, in one save.
- Riot rank refreshes could hold up queue schedules, match clean-up and backups for over a minute when Riot was slow.
- One slow feature could stop every other scheduled job (reminders, schedules, backups). Each feature now runs on its own.

### Studiepoeng
- Every balance change is written to a ledger with a reason and the match or purchase it belongs to.
- A finished match records what each player had before the result, so wrong results can be corrected exactly later.

### Outside services (Riot, Twitch, NTNUI, Overwatch)
- One shared connection layer: timeouts, request queues and rate limits per service, retries with backoff,
  respect for Retry-After, de-duplication and health tracking.
- Several people registering at once no longer fails the Riot check: requests wait their turn.
- Clear messages that tell apart a wrong Riot ID, Riot being busy, a bad API key and an outage.
- The NTNUI API key is only ever sent to NTNUI's own address.

### Security
- League draft website: a captain seat in a real match now needs the player's own 🔑 link (same rule as the
  Valorant veto). Test matches and practice drafts stay open.
- Team-card picture links are signed, so match pictures can't be fetched by guessing numbers.
- The website's flood protection can no longer be dodged with a fake address header, and live-update requests are limited too.
- Extra browser protections on the website (no framing, no referrer, no sniffing).
- Personal-link signatures use a key derived from the bot token instead of the token itself.
- Updated `ws` (a discord.js dependency) for a published denial-of-service fix.

### Reliability
- Clean shutdown (save, close the website, log out) within 5 seconds; data is saved after any unexpected error,
  and the bot stops in a controlled way if errors pile up.

### Tests
- New unit tests for the database (backups, corruption, migrations, restore) and the connection layer
  (`npm run test:unit`), plus new checks in the full simulation (double clicks, paying once, archive, draft seats).
- GitHub Actions runs all tests on Node 18, 20 and 22 for every push and pull request.
