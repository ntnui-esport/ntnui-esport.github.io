# NTNUI E-Sport Bot 2.0: final report

December 2026 · versions 1.1.0 → 1.4.0 · four pull requests ([#3](https://github.com/ntnui-esport/ntnui-esport.github.io/pull/3), [#4](https://github.com/ntnui-esport/ntnui-esport.github.io/pull/4), [#5](https://github.com/ntnui-esport/ntnui-esport.github.io/pull/5), and the Phase 4 PR)

The overhaul followed the brief phase by phase: stabilisation, architecture, user experience, Season 2 readiness.
One decision changed the brief: **no SQLite for now**. The JSON data file was hardened in place instead (see "Decisions").
Every phase shipped as one PR plus one zip, and the board approved each one before it was merged.

## 1. Issues found and fixed

Each of these was confirmed in the code (most were reproduced in the simulation before the fix):

| # | Problem | Effect | Fixed in |
|---|---|---|---|
| 1 | Double-clicking Ready / Force Start could create **two matches** from one queue | Duplicate channels, crash in the simulation | 1.1.0 |
| 2 | Finished matches were **deleted after 30 days** | Profiles, Wrapped and season recaps lost games | 1.1.0 (archive) + 1.4.0 (recovery) |
| 3 | End Season and leaderboard resets **threw the old stats away** | No way to show earlier seasons or all-time stats | 1.1.0 (kept) + 1.4.0 (shown) |
| 4 | The +20 Studiepoeng for playing was paid **after** Discord calls | A crash could record a result without paying, or the other way round | 1.1.0 |
| 5 | Riot API calls ran **inside** the 30-second tick | A slow Riot API froze queues and ready checks | 1.1.0 |
| 6 | One module's tick could **block every other module** | e.g. Twitch slowness delayed inhouses | 1.1.0 |
| 7 | One error in the inhouse tick **skipped the rest** of it | Schedules, cleanup and backups silently skipped | 1.2.0 |
| 8 | Draft website seats could be taken by **anyone with the link** | Strangers could draft for a team | 1.1.0 |
| 9 | The draft website trusted a **spoofable IP header** | Rate limits could be dodged | 1.1.0 |
| 10 | Team card picture links could be **guessed** | Cards could be listed by anyone | 1.1.0 |
| 11 | The NTNUI API key could follow a `next` link to **another website** | Key leak if the API ever pointed elsewhere | 1.1.0 |
| 12 | `ws` package with a known security advisory | | 1.1.0 |
| 13 | Data saved with plain writes and one backup file | A crash mid-save could corrupt `db.json` | 1.1.0 |
| 14 | The draft website showed **which player is on which champion** before role selection | Against the intended draft rules | 1.3.0 |
| 15 | No way to fix a **wrong result** after a match ended | Staff had to edit numbers by hand | 1.3.0 |

## 2. What changed, by phase

**1.1.0 · Stabilisation.** Crash-safe saving (temporary file, flush, swap), automatic compressed backups (hourly ×48,
daily ×30, safety copies before upgrades/restores), integrity check and repair at start-up, data layout versions with
migrations, restore-on-next-start from Discord (Backups & Restore, Manage Server only). One shared HTTP client for
every outside service (timeouts, rate limits, retries, Retry-After, health). Match archive instead of deletion. Season
and reset stats kept. Studiepoeng ledger (every change with a reason). Exact settlement snapshot on every result.
Fixes 1, 4–6, 8–13. GitHub Actions CI on Node 18/20/22 plus `npm audit`.

**1.2.0 · Architecture.** The 5,000-line inhouse file split into 20 feature files, a shared error helper,
isolated tick jobs, removed dead code, developer docs (`docs/ARCHITECTURE.md`, `CONTRIBUTING.md`). Fix 7.

**1.3.0 · User experience and staff tools.** Staff Control Centre (health, live matches with *why these teams*,
fix a result exactly, player lookup, audit history of every staff action), `/studiepoeng history`, shared look for
new screens (`src/util/ui.js`), matchmaking details saved per match. Fixes 14 and 15.

**1.4.0 · Season 2 readiness.** Earlier seasons and all-time leaderboards (`/leaderboard season:1` / `season:all`),
all-time stats in `/stats` and `/profile`, Season screen with an End Season preview, offseason mode (games for fun,
not ranked), and **Recover Old Matches** from the nightly Discord backups (fix 2, second half).

Kept as they were, as the brief asked: the Challenger-only duo restriction, Studiepoeng as virtual and non-monetary,
the Valorant veto order (pool → strategy → both captains ready → coin toss → winner picks side → loser bans first →
alternate → final map), and every existing feature. No season was started, reset or ended during the work.

## 3. Tests

`npm test` runs both suites; GitHub Actions runs them on every PR on Node 18, 20 and 22.

- **Simulation** (`tests/simulate.js`): the whole bot against a fake Discord and fake outside services, covering
  registration, queues, ready checks, matches in all three games, the League draft website, the Valorant veto, results,
  MVP, bets, bounties, the market, End Season and undo, aktivHverdag, membership checks, the board panel, backups and
  restore, and every Phase 1–4 change above (double clicks, paid once, archive, tick isolation, result correction
  equal to the right result from the start, void, later games kept, old seasons locked, the Control Centre and its
  permissions, names hidden in the draft, all-time stats, offseason, recovery). Result on the final version: **0
  errors, 0 warnings**.
- **Unit tests** (`tests/unit/`): data store (atomic saves, backups, restore, migrations), HTTP client, error helper,
  shared look, streak counting. Result on the final version: **all pass**.

Not tested automatically: real Discord rate limits and permissions on the live server, and real Riot/NTNUI responses
(they're simulated). Those are checked by using the bot.

## 4. Data, migration, backups and rollback

- **No data was deleted or reset.** Every change only adds fields: `meta`, `matchArchive`, `seasonStats`,
  `statResets`, `spLedger`, `audit`, `offseason`, `m.settlement`, `m.mm`, `m.corrections`, `m.voided`, `m.casual`.
- **Migration:** one automatic step (layout v1 → v2 adds `meta`), with a safety copy before it. Nothing to do by hand.
- **Backups:** on the server in `data/backups/` (hourly, daily, safety) plus the nightly file in the Discord backup
  channel. How to restore either: `docs/BACKUPS.md`.
- **Rollback:** upload and unarchive the previous zip, restart. Older versions read the newer data file (they ignore
  the new fields). `data/` and `bot.env` are never in a zip.

## 5. How to deploy (from any earlier version to 1.4.0)

1. SparkedHost → **File Manager** → upload `ntnui-esport-bot-1.4.0-phase4.zip` → **Unarchive**.
2. **Console**: `npm install` (only needed if 1.1.0 was never installed; harmless otherwise), then `npm run deploy`
   (new `/studiepoeng history` and `/leaderboard season:`).
3. **Restart**.
4. Once: Staff Control Centre → 🏁 Season → **Recover Old Matches** (board), to bring back the matches deleted before 1.1.0.

## 6. Decisions

| Decision | Why |
|---|---|
| Keep the JSON file, no SQLite | The board's call ("not just yet"). Data is small and the bot is one process; hardened saving and backups cover the risk. Revisit past ~20 MB or slow saves (Control Centre → Health shows save time and size). |
| Correct results exactly, lock old seasons | A correction must equal "the right team won from the start"; seasons that were archived stay as archived. |
| Offseason instead of closing queues | People can keep playing between seasons without it counting. |
| Recovery only adds | Stats were never lost, so only the match records come back; nothing can be double-counted. |

## 7. Still open

- **SQLite** — postponed by the board. The store is ready for it (one module, migrations, status).
- **Automatic NTNUI membership check** — built, off until the NTNUI API key is in `bot.env`. Still to confirm with the
  treasurer: does NTNUI's "valid group membership" also mean the 100 kr kontingent is paid?
- **Older screens** use the same colours but not yet the new `ui.card` helper; they move over when they're next changed.
- **Matches deleted before 1.1.0** come back only as far as the Discord backup channel goes back; keep those messages.
- **Live checks** after deploying: run one test match (`/inhouse test` in the panel), open the Control Centre, and run
  Recover Old Matches once.
