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
| `safe.js` | `job(label, fn)` and `background(label, promise)`: log errors the same way everywhere, quietly for expected Discord errors. |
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
| `draft.js` / `draftweb.js` / `draft-page.html` | League draft (logic / web server / page). |
| `mapveto.js` / `veto-page.html` | Valorant map veto. |
| `economy.js` | Studiepoeng wallets and **ledger**, bounties, predictions. |
| `shop.js` | The Studiepoeng market. |
| `leaderboard.js` | Leaderboards, Hall of Fame, weekly MVP. |
| `profile.js` | /stats, /profile, history, Wrapped. |
| `season.js` | End Season (and undo). |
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

Other modules use the inhouse API through `require('./inhouse')` (public) or `require('./inhouse')._` (internals
shared with shop, season, board, draft).

## The data (`data/db.json`)

```
{ meta: { schemaVersion, createdAt, savedAt },
  guilds: { <server id>: {
      inhouse: { players, stats, queues, ready, matches, matchArchive, counter, spLedger, seasonStats, seasons, statResets, … },
      tickets, twitch, events, volleyball, aktiv, membership, board, … } } }
```

- Change data in memory, then call `store.save()` (bundled, written in the background) — never write the file yourself.
- **Anything that pays out or changes stats must happen without an `await` in between** (one synchronous block,
  then `store.save()`), so a crash can't leave it half done, and must check a status first so running it twice does
  nothing. See `finalizeMatch` in `results.js`.
- Every Studiepoeng change goes through `Economy.addSP(gid, uid, n, why, ref)` so it lands in the ledger.
- Never delete history. Old matches move to `matchArchive`; season resets keep `seasonStats` / `statResets`.
- Changing the layout? Add a step to `MIGRATIONS` in `store.js` (never edit old steps). It runs once, after a backup.

## Decisions

| Decision | Why |
|---|---|
| Keep the JSON file, no SQLite (for now) | Small data, one process, SparkedHost-friendly. Hardened instead: atomic fsync'd writes, backups, integrity check, migrations. Revisit if the file grows past ~20 MB or writes get slow (see `status()` in store.js). |
| One process, no extra services | Free hosting on SparkedHost; nothing to run or pay for. |
| Long polling for the draft/veto websites | Works everywhere without WebSocket packages or extra ports. |
| Personal signed links for captains | Server-side proof of who someone is without accounts or logins. |
| Admin commands in the board panel, not the / menu | The / menu stays short for members; the panel builds itself from the command definitions. |
| Split inhouse by feature, not by layer | Easier to find "everything about ready checks" than "all the presentation code". |

## Working on the bot

See [CONTRIBUTING.md](../CONTRIBUTING.md).
