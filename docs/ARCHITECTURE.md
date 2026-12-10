# How the bot is built

A short map for anyone who wants to change the bot. Read this first, then the file header of whatever you touch:
every file starts with a comment that says what it does.

## The big picture

```
src/index.js            start-up: Discord client, routing of commands/buttons/forms, the 30 s scheduler, clean shutdown
src/store.js            the database (one JSON file) — safe saving, backups, integrity check, migrations, restore
src/config.js           texts and settings that aren't secrets (colours, ticket types, inhouse numbers…)
src/env.js              reads bot.env (secrets) into process.env — never logs values
src/deploy-commands.js  registers the member slash commands with Discord (npm run deploy)
src/util/               shared helpers (see below)
src/modules/            one file (or folder) per feature; src/modules/index.js lists them
src/content/            long texts and old records (legacy-*.js are private, not in the public repo)
tests/                  simulate.js (whole bot against a fake Discord) and unit/ (focused tests)
```

### A module

Every feature exports the same shape, and `src/index.js` does the rest:

```js
module.exports = {
  name: 'tickets',            // for logs
  commands: [...],            // SlashCommandBuilders (admin ones live in the board panel, see board.js)
  commandNames: ['ticket'],   // which /commands it answers
  prefix: 'tk',               // buttons/forms with customId "tk:…" come here
  onCommand(i), onButton(i), onModal(i),
  init(client),               // once, after login (one failing init never stops the others)
  tick(client),               // every 30 s, on its own (a slow module never holds up the others)
};
```

### Shared helpers (`src/util/`)

| File | Use it for |
|---|---|
| `http.js` | **Every** request to another website: `request`, `getJson`, `getBuffer`. Timeouts, per-service rate limits, retries, Retry-After, de-duplication, health. Never call `fetch` directly. |
| `safe.js` | `job(label, fn)` and `background(label, promise)`: log errors the same way everywhere, quietly for expected Discord errors. Also keeps the last 50 errors and each module's tick timing for the health check. |
| `ui.js` | The shared look: `card()`, `buttons()`, colours (`tone`), `ts`, `signed`, `num`, `bar`, `fit`, `dot`. Use it for every new screen (see "How messages look"). |
| `embeds.js` | `ok` / `fail` / `respond` replies in the house style. |
| `brand.js` | Logo, banners, title casing. |
| `defer.js` | Shows "thinking…" if a command takes more than 2 s. |
| `emojis.js` | The bot's custom emojis. |
| `time.js` | Time zone (Europe/Oslo) and parsing typed dates. |

## Inhouses (`src/modules/inhouse/`)

The biggest feature. `index.js` is only the entry point (start-up, routing, public API). The rest:

| File | What |
|---|---|
| `core.js` | State helpers (`ih`, `gameCfg`, `queueOf`, `statsOf`, `profileOf`, `allMatches`…), dummy players, staff log, backups to Discord, confirmations. **Depends on nothing else in inhouse/.** |
| `options.js` | Slash-command option builders (no dependencies). |
| `games.js` | Game definitions, tiers, ratings, links. |
| `registration.js` | Registration panel and form, link/rank parsing, rank checks. |
| `panel.js` | Queue panel and staff ⚙️ Manage Queue (incl. test matches). |
| `queue.js` | Almost-full pings, sessions and recap, **ready checks**, schedules. |
| `balance.js` | Team balancing (pure function). |
| `duo.js` | Duo rules, invites, Runback. |
| `captains.js` | Picking captains. |
| `matches.js` | **Creating** a match (teams, roles, channels) and cleaning it up. |
| `lobby.js` | Lobby cards, #ongoing-matches, spectating, Discord map veto, bounty cards. |
| `live.js` | Subs, swaps, rebalancing during a match. |
| `results.js` | Winner vote, **finalising** (stats, rating, rewards — exactly once), MVP, cancel, history post. |
| `correct.js` | Fixing a finished match: the other team won (`correctResult`) or it doesn't count (`voidResult`). Exact, in one go, written to the audit history. |
| `draft.js` / `draftweb.js` / `draft-page.html` | League draft (logic / web server / page). |
| `mapveto.js` / `veto-page.html` | Valorant map veto. |
| `economy.js` | Studiepoeng wallets and **ledger**, bounties, predictions. |
| `shop.js` | The Studiepoeng market. |
| `leaderboard.js` | Leaderboards, Hall of Fame, weekly MVP. |
| `profile.js` | /stats, /profile, history, Wrapped. |
| `season.js` | End Season (and undo). |
| `history.js` | Earlier seasons and all-time stats, read-only, from `seasonStats` + `statResets` + the live stats. |
| `recover.js` | Puts back matches deleted before 1.1.0, from the bot's nightly Discord backups (adds only, never changes stats). |
| `riot.js`, `rankcheck.js`, `rankicons.js`, `roleicons.js` | Riot/Overwatch data and icons. |
| `teamcard.js`, `claimed.js`, `queuegif.js` | Generated pictures. |
| `buttons.js` | Every `ih:*` click, routed to the files above. |
| `staff.js` / `commands.js` | The `/inhouse` staff command and the member commands. |
| `scheduler.js` | The inhouse part of the 30 s tick: small isolated jobs. |
| `members.js` | Members who leave and come back. |

**How the files call each other.** Each file `require`s the others it needs under a capitalised name and calls
`Queue.popQueue(...)`, `Core.ih(gid)` and so on. Because the call happens when the function runs (not when the file
loads), files may refer to each other freely. Rule: don't *use* another inhouse file's exports at the top level of a
file (only inside functions). `core.js` and `options.js` are the exceptions: they depend on nothing, so anyone can.

Outside `inhouse/`, `src/modules/control.js` is the **Staff Control Centre** (prefix `cc`, opened from the Inhouse Staff Panel):
health, live matches with the matchmaking explanation, result correction, player lookup and the audit history.

Other modules use the inhouse API through `require('./inhouse')` (public) or `require('./inhouse')._` (internals
shared with shop, season, board, draft).

## Admin panels (`board.js` + `panels.js`)

Three posted panels share one set of private screens (`SECTIONS` in `board.js`):

| Panel | Who | Posted with | Screens |
|---|---|---|---|
| 🛠️ Board Panel | the board (board role or Manage Server) | `/panel` | Members & Support · Events & EVOLLEY · Server & Posts · Bot Health & Backups · 🧰 Setup, plus shortcuts to the two below |
| 🎮 Inhouse Staff Panel | inhouse staff + the board | Setup → "Post or Move the Inhouse Panel" | Live Matches · Queues · Results & Players · Control Centre · ⚙️ Settings · 🧰 Setup |
| 🏃 aktivHverdag Panel | Manage Events + the board | Setup → "Post or Move the aktivHverdag Panel" | Teams & Sign-Ups · Shifts · Game Approvals · Sync Discord Events · 🧰 Setup |

- A screen has `access` (board / inhouse / aktiv) and `menus` of command specs; every admin action is in exactly one menu
  (the simulation checks this). Day-to-day things first; one-time setup in each panel's 🧰 Setup screen.
- `bd:act:<screen>:<menu>` only runs an action that belongs to that screen, and only if the person may open the screen
  and has the action's permission. The command code still makes its own checks (e.g. staff role, Manage Server).
- `panels.placeMessage` posts a panel: same channel → edit in place, other channel → post and delete the old one. It
  never touches feature data. Old screen ids (`ihgen`, `ihadv`, `aktiv`) still open their replacements.

## Team Recruitment (`src/modules/tryouts/`)

Recruitment rounds, applications, tryout sessions, the manual trial lobby builder, team formation, the joint announcement
and test mode. Prefix `to:` (DM buttons `to:dm…`, they carry the server id). Posted as the 🏆 Tryouts Panel (`panels.js`,
kind `tryouts`) plus a public recruitment panel. `state.js` is the leaf every other file uses (data + permissions);
`games.js` holds everything game-specific. Trial games live only in `recruitment` data, never in `inhouse`.
Full guide for managers and developers: `docs/RECRUITMENT.md`.

## Team Check-In (`src/modules/checkin/`)

Asks every team's players if they're staying next semester, with a live overview for the board. Prefix `ci:` (DM buttons
`ci:dm…`, they carry the server id). Opened from the Board Panel (`ci:home`). `state.js` is the leaf (data, team list,
counting, dates), `render.js` builds every message, `send.js` does all Discord work (posting, DMs, reminders, bundled
refreshes, the tick), `answers.js` handles players, `manage.js` the board's screens and test mode. Data lives in
`checkin` (see below). Guide: `docs/CHECK-IN.md`.

## The data (`data/db.json`)

```
{ meta: { schemaVersion, createdAt, savedAt },
  guilds: { <server id>: {
      inhouse: { players, stats, queues, ready, matches, matchArchive, counter, spLedger, audit, offseason, seasonStats, seasons, statResets, … },
      tickets, twitch, events, volleyball, aktiv, membership, board, recruitment, checkin, … } } }
```

- Change data in memory, then call `store.save()` (bundled, written in the background) — never write the file yourself.
- **Anything that pays out or changes stats must happen without an `await` in between** (one synchronous block,
  then `store.save()`), so a crash can't leave it half done, and must check a status first so running it twice does
  nothing. See `finalizeMatch` in `results.js`.
- Every Studiepoeng change goes through `Economy.addSP(gid, uid, n, why, ref)` so it lands in the ledger.
- Every staff action that changes someone's data calls `Core.audit(gid, by, action, { target, match, game, before, after, reason })`.
- A finished match keeps `m.settlement` (each player's stats, hidden rating and best bet win from just before the
  result) and `m.mm` (why these teams: splits looked at, rating gap, fills, duo rules). `correct.js` relies on both.
- Never delete history. Old matches move to `matchArchive`; season resets keep `seasonStats` / `statResets`.
- Changing the layout? Add a step to `MIGRATIONS` in `store.js` (never edit old steps). It runs once, after a backup.

## How messages look

- One embed per screen, built with `ui.card({ title, kind, lines, fields, note })`. Title: emoji + short name in Title Case.
- The answer comes first in the description, details after it, small print last on a `-# ` line (`note`).
- Colour by meaning (`ui.tone`): `info` purple, `good` green, `warn` yellow, `bad` red, `quiet` grey, `money` gold
  (Studiepoeng), `blue` / `red` for teams.
- Buttons: the main action Primary, dangerous ones Danger and **always** behind a second click, "Back" Secondary.
  Anything that changes results or Studiepoeng also asks for a reason.
- Times are Discord timestamps (`ui.ts`) so everyone sees their own time zone. Staff screens are ephemeral.
- Older screens use the same colours through `config.colors` and `util/embeds.js`; move them to `ui.card` when you touch them.

## Decisions

| Decision | Why |
|---|---|
| Keep the JSON file, no SQLite (for now) | Small data, one process, SparkedHost-friendly. Hardened instead: atomic fsync'd writes, backups, integrity check, migrations. Revisit if the file grows past ~20 MB or writes get slow (see `status()` in store.js). |
| One process, no extra services | Free hosting on SparkedHost; nothing to run or pay for. |
| Long polling for the draft/veto websites | Works everywhere without WebSocket packages or extra ports. |
| Personal signed links for captains | Server-side proof of who someone is without accounts or logins. |
| Admin commands in the board panel, not the / menu | The / menu stays short for members; the panel builds itself from the command definitions. |
| Split inhouse by feature, not by layer | Easier to find "everything about ready checks" than "all the presentation code". |
| Correct results by restoring the snapshot only for players whose last game it was | Exact for them; for players who have played since, only this match's part moves, so their later games are never rewritten. |
| Lock results from before a season end or leaderboard reset | Those stats were archived at the reset; changing them later would make the archive and the live board disagree. |

## Working on the bot

See [CONTRIBUTING.md](../CONTRIBUTING.md).
