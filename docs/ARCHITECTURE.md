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
| `safe.js` | `job(label, fn)` and `background(label, promise)`: log errors the same way everywhere, quietly for expected Discord errors. Also keeps the last 50 errors and each module's tick timing for the health check. `describe(err)` / `redact(text)`: errors are logged without request bodies (form answers, message text) and without anything that looks like a token or key. `index.js` routes every `console.error` / `console.warn` through them. |
| `scheduler.js` | The shared 30-second scheduler (1.8.0). One run per job at a time; a stuck job gets `ctx.signal` aborted after 3 min and is abandoned after 9 (its `ctx.alive()` turns false, so loops stop); failures retry with growing pauses (30 s → 10 min); staff alerts after 3 failures in a row and on recovery. A module's `tick(client, ctx)` should check `ctx.alive()` between steps. State shows in Bot Health. |
| `alerts.js` | `alert(client, { key, title, lines, kind })`: a short message to the board channel (or inhouse log channel), at most once an hour per key. Never put secrets or applicants' details in an alert. |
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
`publish.js` (1.8.0) publishes teams in stages (preflight → hidden prepare → validate → reveal), records every step in
`c.publication` so it resumes after a restart without duplicates, locks rosters while it runs, and keeps each player's
role assignment result (`t.assign`). `privacy.js` holds Delete Personal Data, forgetting one applicant, the retention
rules and the redacted copy for Discord backups. Long dropdowns use `U.pagedMenu` / `U.turnPage` / `U.mergePicks`
(`tryouts/ui.js`): never `.slice(0, 25)` a list of people.
Full guide for managers and developers: `docs/RECRUITMENT.md`. Personal data: `docs/PRIVACY.md`.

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
  If a step throws, the bot enters recovery mode and `db.json` is left untouched.
- Steps that must survive a crash between two Discord calls (publishing teams, reminders) write a checkpoint with
  `store.flush()` (straight to disk) instead of `store.save()` (bundled, ~0.4 s later).
- `store.check()` reports problems in inhouse, recruitment and check-in data; `repair()` only moves counters forward.
  Never add an automatic repair that deletes or rewrites records: report it instead.
- Recovery mode (`store.readOnly()`): the data couldn't be loaded and there's no usable backup. Nothing is saved and
  `index.js` starts no modules (see `docs/BACKUPS.md`).

## How messages look

- One embed per screen, built with `ui.card({ title, kind, lines, fields, note })`. Title: emoji + short name in Title Case.
- The answer comes first in the description, details after it, small print last on a `-# ` line (`note`).
- Colour by meaning (`ui.tone`): `info` purple, `good` green, `warn` yellow, `bad` red, `quiet` grey, `money` gold
  (Studiepoeng), `blue` / `red` for teams.
- Buttons: the main action Primary, dangerous ones Danger and **always** behind a second click, "Back" Secondary.
  Anything that changes results or Studiepoeng also asks for a reason.
- Times are Discord timestamps (`ui.ts`) so everyone sees their own time zone. Staff screens are ephemeral.
- Older screens use the same colours through `config.colors` and `util/embeds.js`; move them to `ui.card` when you touch them.

## Recruitment website (1.9.0)

`src/modules/tryouts/web/` serves the Tryouts page's API on the draft web server (`inhouse/draftweb.js` calls
`web/api.handle()` first). `api.js` = routes, limits, CORS/CSRF/Origin, membership; `auth.js` = Discord OAuth2 and the
signed session cookie; `views.js` = the ONLY place that decides what the website may see (field-by-field allow-list);
`public/` = the page (`/recruit/`) and its script (`/recruit/app.js`). All changes go through `tryouts/service.js`,
which Discord's screens use too, and `tryouts/lifecycle.js` decides what is still allowed. Details: docs/API.md,
docs/WEBSITE.md.

## Polish release (2.0.0)

| File | What it does |
|---|---|
| `src/util/lock.js` | `withLock(key, fn)`: one job at a time per key (panel posting, refreshes). Re-read stored ids INSIDE fn. |
| `src/util/dc.js` | Discord error kinds: `gone` (deleted), `denied` (no permission), `temporary` (try later), `other`. Only `gone` may lead to a repost. |
| `src/util/csv.js` | Spreadsheet exports: BOM + CRLF, formula injection blocked (`=`, `+`, `-`, `@` cells start with `'`). |
| `src/modules/panels.js` `placeMessage()` | The one way to post a panel: refresh in place, repost only when deleted, move, never two. `placeText()` says honestly what happened. |
| `src/modules/inbox.js` | Board Inbox: gathers everything waiting on the board (Do now / This week / FYI) with shortcuts. |
| `src/modules/directory.js` (`pd`) | Panel Directory (every posted panel, where, permissions, Refresh / Repair / Jump) and the Setup Checklist. |
| `src/modules/announce.js` (`an`) | Announcement builder: templates, preview, role ping, scheduling (sent exactly once, even across restarts). |
| `src/modules/inhouse/hub.js` | My Inhouse: registration, queue status and why you can't join, current match, position, Studiepoeng. |
| `src/modules/tryouts/insights.js` | 2.1 manager helpers: compare, shortlist, evaluation, handover, attendance, returning players, clash warnings, Before Announcing checklist. Information only, never decides. |
| `src/modules/tryouts/sessions.js` `sendInvites()` | Save all invites first (rollback on failure), then re-check each person before their DM; one run per session; `recoverQueued()` after restarts. |
| `src/modules/tryouts/manage.js` bulk | Single-use action ids + fingerprint of the previewed list; a changed list gives a new preview. |
| `src/modules/tickets.js` `closeNow()` | Delete a ticket only after the complete transcript is in the log channel; `settings.closing` jobs retried by `tick()`. |
| `src/util/defer.js` `autoDefer()` | "Thinking…" for slow handlers without blocking modals; private stays private, V2 flag kept. |
| `src/modules/tryouts/export.js` | Applicant spreadsheet (internal observations only for Recruitment Admins). |
| `src/util/brand.js` `bannerFor()` | Optional feature banners from `assets/banners/` with fallbacks (docs/ASSETS.md). |

## Tryout Manager Dashboard (2.2.0)

| File | What it does |
|---|---|
| `src/modules/tryouts/actions.js` | Every recruitment change as one function `(ctx, round, ...) → {ok} or {error, code}`; ctx = `{client, gid, by, admin, source}`. Discord handlers and the website both call it, so rules, locks, save-first and history are identical. |
| `src/modules/tryouts/web/manage-api.js` | `/manage/tryouts/` page + `/api/manage/v1`: sign-in check, per-game permissions on the server, CSRF/Origin, rate limits, `Idempotency-Key`, revisions (`rev`) and long-poll `/sync` woken by `store.onChange`. |
| `src/modules/tryouts/web/manage-views.js` | What the dashboard may see (snapshot, applicant detail, announcement workspace). |
| `src/modules/tryouts/web/manage/` | The single-page app (vanilla JS, strict CSP, no build step). Since 2.3 split into classic scripts in `js/` that share one scope, loaded in order: `core` (h(), icons) → `state` (views, local state) → `api` (requests, snapshot order, retries) → `router` → `ui` (modals, keyboard, shared bits) → `render` (shell) → `drawer` (profile) → `views/*` (one per page) → `main`. |
| `src/store.js` `onChange()` | Every save()/flush() bumps a change counter and wakes waiting dashboards. |
| `U.dash(hash)` (`tryouts/ui.js`) | 🌐 link button from a Discord screen to the same place on the website (only when RECRUIT_PUBLIC_URL / DRAFT_PUBLIC_URL is set). |

## Decisions

| Decision | Why |
|---|---|
| Panels are edited in place; only a deleted message is reposted | A Discord hiccup or a missing permission used to post a second panel. Now those change nothing and are reported. |
| Keep the JSON file, no SQLite (for now) | Small data, one process, SparkedHost-friendly. Hardened instead: atomic fsync'd writes, backups, integrity check, migrations. Revisit if the file grows past ~20 MB or writes get slow (see `status()` in store.js). |
| Website API inside the bot, on the existing tunnel | One source of truth (the bot's data), no second server or database, no paid hosting; WordPress only shows a page. |
| One process, no extra services | Free hosting on SparkedHost; nothing to run or pay for. |
| Long polling for the draft/veto websites | Works everywhere without WebSocket packages or extra ports. |
| Personal signed links for captains | Server-side proof of who someone is without accounts or logins. |
| Admin commands in the board panel, not the / menu | The / menu stays short for members; the panel builds itself from the command definitions. |
| Split inhouse by feature, not by layer | Easier to find "everything about ready checks" than "all the presentation code". |
| Correct results by restoring the snapshot only for players whose last game it was | Exact for them; for players who have played since, only this match's part moves, so their later games are never rewritten. |
| Lock results from before a season end or leaderboard reset | Those stats were archived at the reset; changing them later would make the archive and the live board disagree. |

## Working on the bot

See [CONTRIBUTING.md](../CONTRIBUTING.md).
