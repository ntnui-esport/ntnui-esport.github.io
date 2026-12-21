# Bot 2.2.0 · Tryout Manager Dashboard

## 1. What you get
A website for Tryout Managers at **https://draft.ntnuiesport.com/manage/tryouts/** (sign in with Discord), with
eight pages: Overview, Applications, Sessions, Trial Games (live view), Player Evaluations, Team Formation,
Announcement (admins) and Settings. Guide: docs/MANAGER-DASHBOARD.md. Discord keeps every feature it had and gets 🌐
buttons that open the same place on the website. The tools only inform: nothing is ranked, rejected or placed
automatically, and there is no automatic matchmaking.

## 2. Screenshots
14 screenshots with fictional applicants (150 test applicants, "test" pill visible) are in the project files:
bot-updates/screenshots-2.2.0/ (01-overview … 08-settings, 09-applicant-panel, 10-bulk-preview, 11-game-builder,
12-rotation, 13-offline, 14-phone-overview).

## 3. How Discord and the website stay in sync
There is one copy of the data: the bot's db.json. The website never keeps its own copy. Both Discord buttons and the
website call the same functions in `tryouts/actions.js`, so the rules, locks and "save first, then act" are identical.
Every save tells the web server "something changed"; open dashboards keep a waiting request (long poll) that answers
straight away, and the page loads the new version of the round. Measured: a Discord change reached an open dashboard
in about 0.3 s. Each round has a revision; a change based on an old revision gets "this changed" with the new data
instead of overwriting someone. Every button press carries a one-time key, so retries and double clicks happen once.
If the connection drops, buttons are blocked until it is back.

## 4. Sign-in and permissions
Discord OAuth (identify only), the same signed HttpOnly cookie as the Tryouts page. On every request the server
checks that the person is on the Discord server and which roles they have (cached briefly):
- Tryout Managers: only rounds of the games they manage.
- Recruitment Admins and the board: everything, plus publishing, internal exports, criteria and linking channels.
- Everyone else: "This page is for Tryout Managers", no data.
Changes need a CSRF token, the right Origin and JSON; per-manager rate limits; strict Content Security Policy.
Secrets never leave the bot and are never in any answer.

## 5. Tests
`npm test` (all green on Node 18/20/22 in CI): crawler sims (836 + 1496 button presses, 0 crashes), check-in,
reliability, website, stability and the new **manage-sim** (13 parts): page and files, permissions for 6 kinds of
people, request checks (CSRF, Origin, size, rate limits), 150-applicant snapshot (7 ms, 13 KB gzipped), conflicts and
double clicks, bulk preview/run, concurrent session start and live games from web + Discord, voice moves, 3 managers
+ Discord changing the same round at once, disk-write failures and Discord outages (nothing half-done), long polling,
exports, publication through the API, Discord links, and other systems untouched. 88 unit tests pass.
**manage-browser** (Playwright, real Chromium): every page, clickable tiles, applicant panel with J/K, observations,
bulk preview, drag-and-drop and keyboard game builder with undo, rotation, team drag-and-drop, a Discord change
appearing live, offline banner + blocked buttons + reconnect, phone width with no sideways scrolling, applicant gate.

## 6. Bugs found and fixed
- Sign-in errors always went back to the Tryouts page; now back to the page you came from.
- Evaluations: changing criteria would have mislabelled old evaluations; each now keeps its own labels.
- Oversized requests dropped the connection; now a clear "too big" answer.
- Discord session/game handlers and the website now share one code path (no differences in rules).
- Dashboard-only issues caught by the browser test (layout overflow, focus lost after live updates, drag-and-drop
  interrupted by live updates) were fixed before release.

## 7. Limitations
- Still Discord-only: forgetting/purging personal data, test rounds, copying a round, the Setup screens.
- Discord's evaluation form shows the first five criteria (Discord allows five fields); the website shows all.
- Saved views and column choices are per browser.
- Fonts load from Google Fonts.
- Discord server events and real DMs were tested against a fake Discord, not the live server.

## 8. Archive
bot-updates/ntnui-esport-bot-2.2.0-full.zip (src, assets, docs, tests, package.json, package-lock.json; no bot.env).

## 9. Deployment
1. Stop the bot in SparkedHost.
2. File manager: delete the `src` folder (bot.env, data and node_modules stay).
3. Upload `ntnui-esport-bot-2.2.0-full.zip`, right-click → Unarchive, allow overwrite. Delete the zip.
4. Start the bot. No `npm install`, no deploy-commands.
5. Open https://draft.ntnuiesport.com/manage/tryouts/ and sign in.

## 10. Version
2.2.0, merged into main (see the PR in the changelog/thread).

## What Kez still needs to do
1. Check bot.env has `RECRUIT_PUBLIC_URL=https://draft.ntnuiesport.com` (or `DRAFT_PUBLIC_URL` with that address) so
   the 🌐 buttons appear on Discord. No new OAuth redirect is needed.
2. Repost/refresh the Tryouts Panel (Panel Directory → Refresh) to show the Manager Dashboard button.
3. Try it once on the live server with a test round (Tryouts Panel → Test Mode).
