# Tryout Manager Dashboard (website)

Address: **https://draft.ntnuiesport.com/manage/tryouts/** (the bot's own web server, through the Cloudflare tunnel).
Sign in with Discord. It is a second screen for the same recruitment system you already use on Discord: there is
one set of data (the bot's), and every change made on the website shows up on Discord and the other way round,
usually within a second.

Who can open it: Tryout Managers see the rounds of the games they manage. Recruitment Admins and the board see
everything and can also publish, export internal observations, edit criteria and link existing channels.
Applicants and other members only see "This page is for Tryout Managers".

## Pages

The sidebar is grouped the way a round runs: **Recruitment** (Overview, Applications, Sessions), **Tryouts** (Live
Tryouts, Evaluations), **Results** (Team Formation, Announcement) and **Administration** (Round settings, Admin).
Collapse it with the arrow next to the logo; on a phone it opens from the ☰ button. The round switcher at the top
shows which game and round you are in. "Connected" (the page's connection to the bot) and "Session live" (a tryout
running now) are two different chips. Your name opens the account menu with **Log out**.

| Page | What it is for |
|---|---|
| **Overview** | Changes with the phase of the round (set up → applications → before tryouts → tryouts live → teams). Big numbers for what matters now, a row of smaller numbers (each opens the people behind it), next steps, problems, coming up, my tasks, handover notes, activity. |
| **All games** (admins) | Every round of every game in one table: phase, to review, unanswered, live now, next session, teams, what needs attention. |
| **Applications** | The spreadsheet. Presets (Review, Scheduling, Evaluation, Team placement) set columns and filters in one click; quick filters with counts (awaiting review, mine to review, follow-up, returning, not on a team…). Role 1 and role 2, current and peak rank are separate filters. Reviewer and follow-up per applicant. Select many → mark reviewed, invite, shortlist, reserve, assign a reviewer, compare. If some selected people are hidden by a filter, the bar says so. Density: compact / normal / roomy. |
| **Sessions** | List or calendar. Each session can have a name and a capacity, shows readiness warnings (too few for a full lobby, no managers, no event), confirmed / unanswered / can't come, standby list, Discord links (session chat, waiting room). Copy a session (one week later) and "Move several" for rescheduling. |
| **Live Tryouts** | The control room, three panels: players (available, waiting room, playing, away, not here, can't come; waiting time, voice, sort by "waiting longest"), the lobbies and games in the middle (drag a player straight onto a lobby, or open it to build slot by slot; running / being prepared / completed), and a rail with running games, alerts, just finished and shortcuts. Game staff, voice links, timers. **Suggest** proposes a lobby from who has played least and waited longest; it is only a preview you can change or ignore. Rotation shows who played what. |
| **Evaluations** | By game: one game, both teams, a note and tags per player, saved together with the game. By player: the history, structured evaluation, "Mark evaluation completed", and managers' different suggestions side by side. Nothing is scored. |
| **Team Formation** | Pool tabs (not on a team, reserve, returning), drag into teams. League teams are shown by position (Top, Jungle, Mid, ADC, Support, Subs). Approve a roster (recorded with who and when), undo (Ctrl+Z), compare selected teams, issues always shown, details on demand. |
| **Announcement** | Final review (everything the bot checks again when you publish), a preview that looks like the Discord post, saved text with its time, publish by typing the round name. After publishing, the **Onboarding** tab: per team and player, accepted / withdrew / membership / roles / captain / league registration and notes. |
| **Round settings** | Dates, open / close applications, team types, requirements, contact, FAQ, evaluation criteria. |
| **Admin** | Rounds (create a new one, or copy an earlier one: texts and team types, never applicants), Test rounds (fictional applicants only, add more fakes, check them in, clean up), Managers and Discord setup (admins). |

Everywhere: click a name to open the profile drawer (tabs Profile, Tryouts, Evaluations, History; J / K for the
next / previous person). Esc closes the top-most thing. `/` jumps to search. Arrow keys move between table rows and
Enter opens one. Unsaved notes are kept when you close the drawer or switch page, and the browser warns before you
leave with unsaved work.

The dashboard never accepts, rejects, ranks or places anyone by itself. Every placement and decision is made by a
manager.

Discord keeps working exactly as before. Screens in Discord have a 🌐 button that opens the same place on the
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
- Every confirm dialog can be cancelled with Esc, ✕ or Cancel, and then nothing happens.
- Lobby changes are saved even if you leave the game a second after the change; a draft saved on one round never
  appears in another.
- After a bot restart the page catches up by itself and never shows an older state over a newer one.
- An export of zero people exports nobody (it used to export everyone).

## For developers
Code: `src/modules/tryouts/actions.js` (every change, shared by Discord and the website), `web/manage-api.js`
(routes, auth, permissions, long-poll sync, idempotency, limits), `web/manage-views.js` (what the dashboard may see),
`web/manage/` (index.html, js/*.js modules, app.css; vanilla JS, strict CSP; module order in docs/ARCHITECTURE.md). API: docs/API.md → "Manager API".
Tests: `tests/manage-sim.js` (in `npm test`), `tests/manage-browser.js` (`npm run test:browser`, needs Playwright).
