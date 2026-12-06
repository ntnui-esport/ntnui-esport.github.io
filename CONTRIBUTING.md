# Working on the bot

## Set up
1. Node.js 18.17 or newer.
2. `npm install`
3. Copy `bot.env.example` to `bot.env` and fill it in (use a **test** Discord server and bot, never the real token on your laptop).
4. `npm run deploy` once (registers the slash commands), then `npm start`.

The bot keeps its data in `data/` (ignored by git). Delete that folder to start from nothing.

## Before you open a pull request
- `npm test` runs everything: the full simulation (`tests/simulate.js`, prints `ERRORS: none`) and the unit tests
  (`tests/unit/`). GitHub runs them again on every pull request.
- Fixing a bug? Add a check to the simulation or a unit test that fails without your fix.
- Changed a slash command? Say in the pull request that `npm run deploy` is needed.
- Added a package? Say that `npm install` is needed.
- Add a line to `CHANGELOG.md`.

Tests never touch real data: the simulation uses a throwaway folder and a fake Discord, and outside services are faked.

## Rules
- Never commit `bot.env`, tokens, `data/`, backups or member data. `src/content/legacy-*.js` stays out of the repo.
- Requests to other websites go through `src/util/http.js`. Never put a key in a URL or a log line.
- Things that pay out or change stats: one synchronous block, status check first, then `store.save()` (see docs/ARCHITECTURE.md).
- Check permissions on the server side (in the handler), never only by hiding a button.
- Keep texts short and in English; follow the existing look (house colours from `config.js`, `ok`/`fail` replies).

## Releasing an update
1. Bump `version` in `package.json` and finish the `CHANGELOG.md` entry.
2. Make a zip of `src assets tests docs package.json package-lock.json bot.env.example CHANGELOG.md README.md`
   (plus the private `src/content/legacy-*.js`). **Never include `bot.env` or `data/`.**
3. On SparkedHost: Stop → File Manager → upload the zip → Unarchive (replace files) → `npm install` if needed → Start.
   `npm run deploy` only if commands changed.
4. Rolling back: unarchive the previous zip the same way. Data restores: see [docs/BACKUPS.md](docs/BACKUPS.md).
