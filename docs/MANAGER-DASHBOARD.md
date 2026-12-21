# Tryout Manager Dashboard (website)

Address: **https://draft.ntnuiesport.com/manage/tryouts/** (the bot's own web server, through the Cloudflare tunnel).
Sign in with Discord. It is a second screen for the same recruitment system you already use on Discord: there is
one set of data (the bot's), and every change made on the website shows up on Discord and the other way round,
usually within a second.

Who can open it: Tryout Managers see the rounds of the games they manage. Recruitment Admins and the board see
everything and can also publish, export internal observations, edit criteria and link existing channels.
Applicants and other members only see "This page is for Tryout Managers".

## Pages

| Page | What it is for |
|---|---|
| **Overview** | Where the round is (stage stepper), what to do next, numbers you can click (each opens Applications filtered), coming-up sessions, problems, handover notes, recent activity. |
| **Applications** | The applicant spreadsheet: search, sort (shift-click for a second column), filters, saved views, choose columns, export CSV, select many → mark reviewed / invite / shortlist / compare. Click a row for the applicant panel (J / K = next / previous). |
| **Sessions** | Plan sessions (Oslo time), managers per session, invitations with a preview before anything is sent, reminders. |
| **Trial Games** (live view) | Main tryout-day screen. Waiting / available / playing / not in voice / absent tabs, check-in, start the session, drag players onto sides (or keyboard: pick, then place), undo / redo, publish a game (shows what changed), move players in voice, end games, rotation matrix (who played with whom). No automatic matchmaking. |
| **Player Evaluations** | Pick a player, write observations with tags, fill the round's criteria (free text). Nothing is scored or ranked automatically. |
| **Team Formation** | Drag players into draft teams; captain / sub / agreed, role coverage, shared days, commitment, rank spread, issues, compare two teams, link existing channels (admins). |
| **Announcement** (admins) | Before-you-publish checklist and preflight, channels, intro / outro preview, publish by typing the round name, progress, resume / stop, retry anything that failed. |
| **Settings** | Round dates, open / close applications, evaluation criteria (admins). |

Discord keeps working exactly as before. Screens in Discord now have a 🌐 button that opens the same place on the
website (round dashboard, an applicant, a session, the live view, team board, Tryouts Panel).

## Working together safely
- Live: the page keeps a connection open and refreshes as soon as anything changes (from the website or Discord).
- Every change carries the version you were looking at. If someone changed the same thing in the meantime you get
  "this changed, here is the new version" instead of overwriting them. The game builder offers *use theirs* /
  *keep mine*.
- Double clicks and retries are safe: each button press has a one-time key, so it happens once.
- Offline or the bot is restarting: a banner appears and buttons are blocked until the connection is back;
  nothing is queued behind your back.
- If saving to disk fails, nothing changes and you are told so.
- Bulk actions always show a preview first; if the list changed since the preview you get a new one.

## For developers
Code: `src/modules/tryouts/actions.js` (every change, shared by Discord and the website), `web/manage-api.js`
(routes, auth, permissions, long-poll sync, idempotency, limits), `web/manage-views.js` (what the dashboard may see),
`web/manage/` (index.html, app.js, app.css; vanilla JS, strict CSP). API: docs/API.md → "Manager API".
Tests: `tests/manage-sim.js` (in `npm test`), `tests/manage-browser.js` (`npm run test:browser`, needs Playwright).
