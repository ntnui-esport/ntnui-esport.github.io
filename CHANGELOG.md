# Changelog

The bot's version is in `package.json`. Each release lists what changed and whether the update needs
`npm install` (new or updated packages) or `npm run deploy` (changed slash commands).

## 2.4.0 · New support panel (December 2026)

No `npm install`, no `npm run deploy`.
- One support panel for tickets and anonymous feedback: new layout (a line and a button per topic), new pictures and
  icons. The posted panel updates itself after the restart, and the old separate feedback panel is removed when the
  support panel shows the feedback button. `/feedback` works as before.
- Each kind of ticket opens with its own header picture and a shorter welcome text.
- 🧪 Test the Support Panel (Board Panel → Setup): the panel and its forms, privately. Nothing is created, sent or saved.
- Privacy fix: the nightly backup posted in Discord contained who sent anonymous feedback. Senders, text and blocked
  senders are now left out. Backups already posted must be deleted by hand.
- "Set Up Anonymous Feedback" no longer asks for a panel channel.

## 2.3.0 · Tryout Manager Dashboard overhaul (December 2026)

Kez's 2.3 brief. Full report, test results, known limitations and deployment steps: docs/RELEASE-2.3.0.md.
Guide: docs/MANAGER-DASHBOARD.md. No `npm install`, no `npm run deploy`.

Fixes
- Unsaved notes and lobby drafts now belong to their round and their player / game: they never show up in another
  round, and a lobby change made just before leaving the game is still saved.
- Filters are kept per round. Switching rounds clears the selection, the open lobby and the picked player.
- An export with zero rows exports nobody (2.2 exported everyone). Selected people hidden by a filter are pointed out.
- Confirm dialogs always close cleanly (Esc, ✕, Cancel), and nothing happens.
- Older answers never replace newer ones (also after a bot restart); retries reuse the same one-time key.
- Write buttons are disabled while offline or while their action runs; "Connected" and "Session live" are separate.
- Voice information follows the selected session; drag and drop works from the Live Tryouts overview, not only the builder.

New
- Grouped, collapsible sidebar, round switcher, account menu with Log out, icons instead of emojis, phone menu,
  keyboard use everywhere (Esc, J/K, arrows, /, Ctrl+Z).
- Overview that changes with the phase; All games table for admins.
- Applications: presets, quick filters with counts, separate role 1 / role 2 and current / peak rank filters,
  reviewer and follow-up, reserve, density, profile drawer with tabs on every page.
- Sessions: names, capacity, calendar, readiness warnings, standby list, copy, move several, Discord links.
- Live Tryouts control room (three panels), away status, game staff, waiting time, optional lobby suggestion
  (a preview only).
- Evaluations: game workspace (both teams at once), evaluation completed, managers' differing suggestions side by
  side, corrections with history.
- Team Formation: League rosters by position, roster approval, reserve and returning tabs, undo, compare selected.
- Announcement: final review, Discord-style preview, saved-text time; Onboarding tab after publishing.
- Admin: create or copy rounds, test rounds with fictional applicants, managers, Discord setup.
- The page is split into modules (`web/manage/js/`). Browser tests run in GitHub Actions.

## 2.2.1 · Manager Dashboard polish (December 2026)

Kez's feedback on the live dashboard. No `npm install`, no `npm run deploy`.
- The sidebar logo area and the top bar now have the same height, so their divider lines meet.
- Buttons: one height everywhere (matching the fields next to them), a solid purple main button instead of the
  gradient, clearer hover and keyboard focus.
- The big cat drawing is gone. Empty pages now show a small icon, what the page is for, the next step as a button
  and a short "how it works" list; Player Evaluations lists who played a trial game without an observation yet.
- The round picker and Settings no longer repeat the game name ("LoL · Spring 2027" instead of
  "LoL · League of Legends - Spring 2027").

## 2.2.0 · Tryout Manager Dashboard on the website (December 2026)

Full report, screenshots list, tests and deployment steps: docs/RELEASE-2.2.0.md. Guide: docs/MANAGER-DASHBOARD.md.
No `npm install`, no `npm run deploy`.

New
- https://draft.ntnuiesport.com/manage/tryouts/ : sign in with Discord. Overview, Applications (spreadsheet with
  search, multi-sort, filters, saved views, columns, export, bulk actions, compare, applicant panel), Sessions,
  Trial Games (live view, drag-and-drop builder, undo/redo, voice moves, rotation matrix), Player Evaluations
  (observations, tags, configurable criteria), Team Formation (drag and drop, coverage, availability, compare),
  Announcement (admins) and Settings.
- Live both ways: a change on Discord reaches open dashboards in under a second and the other way round.
- Safe teamwork: revisions with "this changed" instead of overwriting, one-time keys so double clicks happen once,
  buttons blocked while offline, previews before every bulk action.
- Permissions checked on the server: managers only their games; admins/board everything; publishing, internal
  exports, criteria and linking channels are admin-only.
- 🌐 buttons on Discord screens (round dashboard, applicant, session, live session, team board, Tryouts Panel) open the
  same place on the website.
- Evaluation criteria can be edited per game (Discord's form shows the first five).

Changed / fixed
- One shared action layer (tryouts/actions.js) for Discord and the website: same rules, locks and save-first.
- Sign-in errors go back to the page the sign-in started from.
- Old evaluations keep their own criterion names after criteria change.
- Oversized requests get a clear "too big" answer instead of a dropped connection.

Tests: new manage-sim (150 applicants, 3 managers + Discord at the same time, conflicts, double clicks, outages,
disk failures, permissions, exports, publication) in `npm test`; browser test of every page (`npm run test:browser`).

## 2.1.0 · Stability before January recruitment (December 2026)

Full report, tests and what to check on the live server: docs/RELEASE-2.1.0.md.

Fixes
- Bulk invitations / "mark reviewed": each preview has its own single-use button; if anything changed since the
  preview, nothing happens and an updated preview is shown.
- Invitations are saved before any DM, every person is re-checked right before their DM, and cancelling or moving the
  session mid-way stops the rest. Results say delivered / DMs closed / skipped (why) / replaced / already invited.
- Save first, then act: announcements, invitations, reminders, ticket deletion and EVOLLEY board posts never go out
  when saving fails; after a restart, half-finished ones are checked or reported, never sent twice.
- Tickets are only deleted when the full transcript is saved in the log channel; otherwise they are kept with
  Try Closing Again / Archive Instead. Failed deletions are retried.
- "Thinking…" no longer blocks forms or turns private answers on public panels into panel edits.
- The duplicate-button safety net no longer invents ids; the duplicates it found are fixed (incl. the tryouts
  dashboard in the Applications stage).
- Panels: a restart while posting never leaves two panels; old copies that couldn't be removed are tracked and
  can be removed from the Panel Directory.
- Announcement builder: double clicks post once, scheduled posts can be edited or cancelled, unclear Discord answers
  are checked in the channel instead of re-sent.
- Membership sync reports failed look-ups, a missing role and failed role changes separately.
- No more silently cut lists in recruitment and announcements (pages and "… and N more").
- Inhouse queue: switching role keeps your place.

New (optional, decisions always stay with the managers)
- Recruitment: ⚖️ Compare, 📌 Shortlist, 📋 Evaluation (free text, five criteria), rotation "sat out N",
  ⚠️ clash warnings between games, 🗒️ handover notes, 📊 attendance report (+ spreadsheet columns), ↩️ returning
  players from Team Check-In, ✅ Before Announcing checklist.
- Board Inbox: take / release / snooze items. Bot Health: "Needs a hand" list with Save Now and Retry Ticket Deletion.
- New test suite tests/stability-sim.js (160 applicants, two managers, failed saves, restarts).
- No `npm install`, no `npm run deploy`.

## 2.0.2 · Fixes after the first live test (December 2026)

- **Board Inbox** failed with "Something went wrong" (Discord: Invalid Form Body) when a shortcut was the same button as
  one at the bottom (Ticket Inbox, Panel Directory). Fixed, plus the same problem on the tryouts dashboard and the
  applicant screen (Previous/Next at the ends of the list, Back + List).
- Safety net: if a screen ever has two buttons with the same id, the second one is left out (and logged) instead of
  Discord refusing the whole screen.
- Slow buttons, menus and forms now show "thinking…" after 2 seconds instead of "This interaction failed".
- Crashes fixed: pressing an old Skip in a board action, sending an empty board message, reporting a match without
  picking a player or text, creating a round without a game.
- New test robot: presses every button and menu the simulations show (as a member, another game's manager, a
  manager and an admin, about 2,200 presses) and sends every form back with nonsense, empty and over-long answers.
  Nothing may crash and every click must get an answer. Also checks Discord's limits on every screen (duplicate ids,
  menu options, labels, links).
- No `npm install`, no `npm run deploy`.

## 2.0.1 · Feature banners (December 2026)

- Every panel has its own banner in the website's style (assets/banners/, 1600x640, no dates): Board, Inhouses,
  Studiepoeng Market, aktivHverdag, EVOLLEY, Support, Tryouts (managers), Team Recruitment and one per game.
- Update: upload the zip (assets/banners and package.json). No src change, no `npm install`, no `npm run deploy`.

## 2.0.0 · Polish: every panel easier, safer and more honest (December 2026)

Board
- **📥 Board Inbox**: everything waiting on the board in one list (Do now / This week / FYI) with shortcuts:
  recruitment, check-in, tickets, feedback, stuck inhouse matches, duo requests, shoutouts, aktivHverdag games and short
  shifts, EVOLLEY sign-ups, and bot problems (saving, backups, failing jobs, broken panels).
- **🧭 Panel Directory** (every posted panel, where, permissions, Refresh / Repair / Jump) and **✅ Setup Checklist**.
- **🎫 Ticket Inbox**; tickets get Unclaim, Take Over, Waiting on Member, and a resolution reason when closed.
- **📢 Announcement builder**: templates (save your own), preview before sending, channel + role ping, scheduling.
- Membership sync: last attempt vs last successful check, NTNUI service problems vs expired memberships, failed role
  changes reported; members see their own status with /verify.
- Anonymous feedback: case status (open / replied / handled), reopen, optionally tell the sender (still anonymous).

Recruitment
- Applications: grouped filters with every option (no more cut at 25), search, Quick Review (Previous / Mark Reviewed &
  Next / Next), Bulk Actions with preview (mark reviewed, invite), filters kept when you come back.
- Spreadsheet export (CSV for Excel / Google Sheets, formula-safe; internal notes only for Recruitment Admins).
- Live session view: checked in, playing, free, not played yet, absent / can't make it, games per player.
- Manager Guide (5 pages) on the dashboard and the Tryouts Panel.
- Team formation: Preview Player Messages (the private result DMs), warning when a team shares no free day.

Inhouse and Studiepoeng
- **🏠 My Inhouse** on the registration and queue panels.
- Market: every purchase shows your balance before and after; the Hype Horn asks before charging; inventory shows a
  pending shoutout and your last transactions.

Check-In
- Teams that may be short next semester, and a comparison with the last check-in (no answer is never "leaving").

Reliability
- Panels are never posted twice: posting is locked, and a Discord hiccup or missing permission changes nothing (only a
  really deleted panel is reposted). Applies to the Board, feature, recruitment, registration, ticket, feedback, queue
  and leaderboard panels.
- Ticket transcripts are saved before a ticket channel is deleted.
- Buttons from older versions and expired clicks get a clear answer instead of an error.
- Optional feature banners (assets/banners/, see docs/ASSETS.md) with fallbacks.
- New tests: tests/unit/overhaul.test.js; fixed a website test that failed late in the evening.

Update: upload the zip (src, assets, docs, tests, package.json). **No `npm install`, no `npm run deploy`.**

## 1.10.2 · Banner for the Team Recruitment panel (December 2026)

- The public Team Recruitment panel has its own banner (assets/recruitment-banner.jpg, same style as the tryout
  posters and event covers, no dates). Falls back to the club banner if the picture is missing.
- Update: upload src and assets (the zip has both). No `npm install`, no `npm run deploy`.

## 1.10.1 · Cover pictures for the tryout events (December 2026)

- Every game's tryout-day server event gets a cover picture in the style of the tryout posters
  (assets/event-covers/, 800x320, no dates so they work every semester). Existing events get it on the next sync.
- Update: upload src and assets/event-covers (the zip has both). No `npm install`, no `npm run deploy`.

## 1.10.0 · Tryout day on the round + one Apply button per game (December 2026)

- Each recruitment round now has its own **Tryout day and start time** (Round Settings → Edit Dates). As soon as it is
  set, the game's tryout day shows on the public panel, on the website and as a server event, before any session
  exists. A session created later on the same day takes over (and is prefilled with that day and time).
- The dashboard asks for the tryout time while it is missing, and shows a server-event problem (e.g. the missing
  Manage Events permission) at the top.
- Requirements moved from Edit Dates to **Requirements & FAQ** (the date form had no room left).
- Public Team Recruitment panel: games in game order, one compact block each (deadline + tryout time), the shared
  texts (tracks, announcement day, requirements) said once, and a separate **Apply** button per game.
- No `npm install`, no `npm run deploy`.

## 1.9.9 · Server events for tryout days (December 2026)

No `npm install`, no `npm run deploy`, nothing reset. Only `src` (and docs) changed. The bot needs **Manage Events**.

- Each game's tryout day gets one matching Discord server event ("🎮 League of Legends Tryouts", from the first
  session's start; start-time-only sessions count as 3 hours). Editing a session moves the event; when a day has no
  sessions left (cancelled, ended, archived round) it is removed; one deleted by hand is made again. Never for test rounds.
- The session screen shows whether the event is listed, or what is wrong (e.g. missing Manage Events).
- The website's events feed reads Discord's events, so tryouts also show up there.

## 1.9.8 · Simpler dashboard for Tryout Managers (December 2026)

No `npm install`, no `npm run deploy`, nothing reset. Only `src` (and docs) changed.

- The round dashboard follows the recruitment stage (Set up › Applications › Tryouts › Teams › Published): one green
  button for the usual next step, a few related shortcuts, and a few key numbers. Everything else moved to 🧰 All Tools.
- Needs your attention: problems first, then what matters in this stage, each with a button straight to the filtered
  screen (unreviewed, updated since review, unanswered invitations, can't make it, player rotation, not on a team,
  team roles to fix, decision pending, closed DMs).

## 1.9.7 · Games overview + every round on the Tryouts Panel (December 2026)

No `npm install`, no `npm run deploy`, nothing reset. Only `src` changed.

- Fix: the Tryouts Panel only listed the first 3 running rounds, so a 4th game (League) was missing. It now lists
  every running round, in game order.
- New 🎮 **Games** button on the Tryouts Panel: every running round side by side (status, deadline, tryout time,
  applicants), and per game an **In Depth** view: applicants by track and week, forms still being filled in, main and
  second roles, rank spread and highest peak, tryout sessions, invitations, teams, and the game's staff role/channel.

## 1.9.6 · Apply like the inhouse registration (December 2026)

No `npm install`, no `npm run deploy`, nothing reset. Only `src` changed.

- Pressing Apply on Discord opens the first form straight away, like the inhouse registration. After each form a
  short "Step 1 of 3 saved" message has one Continue button for the next form; after the last one you see the review
  with Submit. A problem in a form reopens that form with "Fix …". Same questions, rules and saved drafts as before.

## 1.9.5 · Closed applications point to #recruitment (December 2026)

No `npm install`, no `npm run deploy`, nothing reset. Only `src` changed.

- Tryouts page (website and draft.ntnuiesport.com): when no round is open it says "Applications are closed" and sends
  people to the #recruitment channel on Discord. Closed or upcoming rounds get an "Ask in #recruitment" button.

## 1.9.4 · Softer promises (December 2026)

No `npm install`, no `npm run deploy`, nothing reset.

- Recruitment texts say what the club will try to do instead of promising it: "we'll try to find a place for every
  rank", "the Tryout Managers will try to get back to you", Open to Both applicants "we'll try to find you a place on a
  Community Team". FAQ on Discord: question on one line, answer below, blank line between; membership answer
  includes SiT for team players.

## 1.9.3 · Softer recruitment wording (December 2026)

No `npm install`, no `npm run deploy`, nothing reset.

- The bot and the Tryouts page no longer promise that everyone who applies gets a team. They now say there's a place
  for every rank, with Competitive and Community Teams.

## 1.9.2 · Fixed tryout times + shared team voice category (December 2026)

No `npm install`, no `npm run deploy`, nothing reset.

- Tryout dates are fixed by the club, not picked from availability. Sessions can have a **start time only** (end
  time optional); the bot, DMs and the website then show just the start time. Managers still change dates and times
  with Edit Session.
- Applicants press **Can't Make It** (was "Request Another Time"); the website and Discord explain that the tryout
  time is fixed and the Tryout Managers will contact them. Step 3 asks "Can you attend the tryout?".
- New optional 🧰 Setup → **Category for team voice channels**: every team's voice channel goes in that shared
  category. After the announcement everyone can see it, only the team (and staff) can join. Team chats and team
  categories stay private and hidden. Check & Fix Team Channels moves existing voice channels when it changes.
- Publishing checks the voice category exists, the bot can manage it, and it has room (Discord allows 50 per category).

## 1.9.1 · Own category per team (December 2026)

No `npm install`, no `npm run deploy`, nothing reset.

- Publishing gives every permanent team its **own private category** named after the team, with the team chat and
  voice channel inside and the team role. Hidden until the announcement; only the team and the staff see it.
- **🔗 Link Existing** (Team Formation → team, Recruitment Admins): reuse a team's existing category, chat, voice
  channel and/or role instead of making new ones. Linked items keep their current access and are never deleted
  (Delete Team and test Clean Up skip them). Staff roles, @everyone, bot roles and admin roles can't be linked.
- Removed the shared "Category for permanent teams" setting. Teams announced earlier stay where they are; channels
  from an interrupted, not yet revealed publication are moved into the team's new category.
- Publishing checks linked items still exist and are the right kind, and that the server has room (500 channels).
- Test Clean Up deletes team channels before their categories, and never anything linked.

## 1.9.0 · Tryouts on the website + recruitment reliability (December 2026)

No `npm install` and no `npm run deploy` needed. Nothing is reset. Website setup: `docs/WEBSITE.md`; full notes:
`docs/RELEASE-1.9.0.md`; API: `docs/API.md`.

- 🌐 Tryouts page on ntnuiesport.com: rounds, dates, FAQ, Discord sign-in, apply in 4 steps, My Application
  (confirm, another time, availability, contact, edit, withdraw, result). Same data and rules as Discord.
- Home banner and Teams section read their dates from the bot.
- One lifecycle check for every button, DM and web request; moved sessions ask everyone to confirm again.
- Session channel access follows who should be there; repairs and reported failures.
- Lobby builder: unpublished edits kept apart, no player in two running games, voice permissions follow subs.
- Privacy: no internal marks shown to applicants (fixed Direct Community Placement leak); outcomes decided before the reveal; "decision pending".
- Saving: success only after it's on disk; publishing stops safely if the disk fails; flush() no longer fails silently.
- Test rounds: no real DMs/roles/pings/moves unless switched on; never public.
- Dashboard "Needs your attention"; lobby candidates with games played, fewest first.
- New tests: web-sim (cross-platform, privacy, auth, 150 applicants + 3 managers), lifecycle unit tests, browser page test.

## 1.8.0 · Reliability & Consolidation (December 2026)

No `npm install` and no `npm run deploy` needed (no new packages, no new slash commands). Includes 1.7.0 (Team Check-In).
Nothing is reset or deleted when you update: seasons, stats, ratings, Studiepoeng, rounds and check-ins stay as they are.
Full report, testing checklist and rollback: `docs/RELEASE-1.8.0.md`.

### 🏆 Tryouts: publishing teams safely
- Publishing now works in stages: **check everything → prepare hidden roles and channels → check again → reveal**.
  Nobody gets a role, sees a team channel or a welcome message before the joint announcement.
- Preflight catches missing permissions, a bot role that's too low, a missing announcement channel and players who
  left the server, before anything is made.
- Rosters are locked while publishing; a second Publish press is refused; admins can stop before the reveal.
- Resumable: a crash or restart half-way finishes by itself (managers are told) and never posts the announcement,
  welcomes or private messages twice.
- **Role Assignments** screen: who didn't get their team role and why (left the server / missing permission / bot
  role too low / temporary Discord problem), with Retry, Retry All and Dismiss. Incomplete teams are never shown as
  complete. Rounds published before 1.8.0 show their old "couldn't give the role" list here too.

### 🏆 Tryouts: big rounds and several managers
- Every list of people that could pass Discord's 25-entry limit now has pages (Add players, Invite, Check In, the trial
  game player list, Cancel invitation, Another-time requests, Move to team, Open a team, rounds). Picks on other pages
  are kept. Tested with 150 applicants.
- Fixed: "Who is here?" could un-check people when a session had more than 25 invitees.
- Fixed: adding a player from an older screen silently moved them off another manager's team (now refused, with a
  message; Move does it on purpose).
- Fixed: two managers could publish the same player into two trial games at the same moment.
- Fixed: two managers inviting the same person to the same session sent two DMs.

### 🔒 Security and privacy
- Every Tryouts, Check-In and panel action checks permissions when it's pressed (verified by tests with members,
  other-game managers, managers pressing admin buttons and former staff).
- Optional **managers' channel per game** (🧰 Tryouts Setup), so other games' managers don't see applicants.
- **Delete Personal Data** now also removes unfinished applications, another-time notes, recommendations, the
  managers' history lines and the bot's posts in the managers' channel; anonymous numbers are kept.
- **Delete This Person's Data** for someone who asks to be forgotten (every round at once).
- **Data retention** settings (off until an admin sets them).
- The nightly Discord backup no longer contains applications or check-in notes.
- Logs no longer show the content of failed Discord requests or anything that looks like a token or key.
- Guide: `docs/PRIVACY.md`.

### 💾 Data, background jobs and errors
- If the data file is broken and no backup can be read, the bot starts in **recovery mode** instead of quietly starting
  empty (see `docs/BACKUPS.md`). A failed data upgrade leaves `db.json` untouched.
- Start-up checks now cover recruitment and check-in data: counters move forward so no id is reused; records are
  never deleted automatically; problems are shown in Bot Health and sent to the board.
- Backups are read back after writing; a bad backup shows red in Bot Health.
- New scheduler: a stuck background job is stopped and restarted instead of blocking its feature until a restart;
  failing jobs retry with growing pauses; the board gets an alert after 3 failures in a row (and when it works again).
  Bot Health shows stuck jobs, failures and the next retry.
- Errors shown to members include a short reference (#AB12C) that staff can find in the console.
- Too many unexpected errors (5 in 10 minutes) now stop the bot cleanly so SparkedHost restarts it; network blips
  from Discord don't count.

### 📋 Team Check-In fixes
- A restart while reminders were going out no longer sends them to everyone again.
- Team members are synced automatically every 6 hours (people who got or lost the team role). Without the Server
  Members intent nobody is taken off a team (only added), so offline players aren't wrongly marked as gone.
- After the deadline, people who didn't answer show as **No response**, never as leaving.
- The 📝 "wrote a note" mark no longer shows in the team chat (teammates could see who wrote to the board).
- **Delete Notes** for closed check-ins (answers stay).
- Changing the deadline resets the automatic reminders for the new deadline.

### 🧪 Tests
- New `tests/reliability-sim.js` (150 applicants, several managers, interrupted publishing, failed role assignments,
  permission bypasses, personal data, check-in reminders) and `tests/unit/scheduler.test.js`; more store and safe
  logging tests. One existing tryouts test was updated for the intended change (adding from an old screen no longer
  moves a player); it now checks that the move is refused and that Move still works.

## 1.7.0 · Team Check-In (December 2026)

No `npm install` and no `npm run deploy` needed (no new packages, no new slash commands).
Find it in the Board Panel → **Team Check-In** (next to the feature panel shortcuts). Guide: `docs/CHECK-IN.md`.

### 📋 Team Check-In (new, for the board)
- Asks every team's players if they're **staying next semester**: Staying / Leaving / Not Sure Yet, plus an optional
  note only the board sees. Players can change their answer until the deadline.
- The question is posted in each team's chat (pinging only that team's role) and sent as a DM to every player
  (one per team, for people on two teams). Teams without a known team chat always get DMs.
- Start in two steps: pick the team roles (teams from the aktivHverdag team list and from Tryouts are pre-picked),
  then check games (guessed from the role name, can be fixed), deadline, DMs, reminders and the overview channel.
- **Live overview** in a channel of your choice: totals, then one card per game (League, Valorant, CS2, Overwatch,
  Deadlock) with every team's Staying / Leaving / Not sure / No answer, and how many spots may open up.
- Reminders 3 days and 1 day before the deadline (DM + one message per team chat, only to those without an answer),
  and **Remind Now**. Closes by itself at the deadline; reopen with a new deadline.
- Board tools: overview with notes, set someone's answer (told in person), add someone to a team, update team
  members (joined / left the role), export to a spreadsheet (CSV), earlier check-ins, delete.
- **Test Mode**: 5 fake teams (one per game) with fake players and you on one of them, in a channel you pick.
  Simulate answers, try a reminder, jump to the deadline, clean up. Fake players never get DMs or pings.
- Tests: `tests/checkin-sim.js` (the whole flow against a fake Discord) and `tests/unit/checkin.test.js`.

## 1.6.0 · Team Recruitment & Tryouts (December 2026)

No `npm install` and no `npm run deploy` needed (no new packages, no new slash commands).
After updating: Board Panel → 🧰 Setup → **Post or Move the Tryouts Panel**, then the Tryouts Panel's 🧰 Setup.
Full guide: `docs/RECRUITMENT.md`.

### 🏆 Tryouts Panel (new, for Tryout Managers and the board)
- **Recruitment rounds** per game and semester (League of Legends, Valorant, CS2, Overwatch, Deadlock): dates,
  tracks (Competitive / Community), requirements, contact and FAQ; open / close (closes by itself at the deadline),
  archive, copy as a template, delete personal data of archived rounds.
- **Dashboard**: applicants per track, awaiting review, awaiting invitation, pending / confirmed / another time,
  direct Community candidates, sessions, awaiting placement.
- **Applications** with filters, sorting and pages; private applicant profiles with links (OP.GG, Tracker.gg, Steam,
  FACEIT), rank sources (verified / from inhouse profile / self-reported), invitations, trial games, teammates,
  observations and an internal recommendation.
- **Sessions**: create, plan game times, invite in batches, delivery status, reminders, another-time requests and
  replacement invitations, check-in, private session chat + waiting room, end session (temporary channels removed).
- **Manual trial lobby builder**: slots per game, swaps, filters, copy previous, warnings (never auto-changes),
  game cards with Multi OP.GG, team voice channels, move players, completion, rotation overview.
- **Team Formation**: private draft rosters, roles, captains, substitutes, direct Community placement, agreement for
  Competitive-only applicants, warnings; **joint announcement** with preview and editable text; team roles and private
  text + voice channels created safely (retry never duplicates), welcome messages, private results for everyone.
- **Test Mode**: private test rounds with fake applicants that answer by themselves; nothing public, no DMs to fakes;
  one-click clean-up.
- Managers can be set for all games or per game; Recruitment Admins (and the board) publish the final teams.

### 📋 Public recruitment panel (new)
- Apply, View My Application, FAQ, Contact Tryout Managers. Shows each running round's dates, tryout dates and status.
- Applying: three short forms + review, progress saved, inhouse registrations filled in.
- My Application: status, invitations (confirm / request another time, also when DMs are closed), updates, the final team.

### Other
- Board Panel: the three feature panels (Inhouse, aktivHverdag, Tryouts) are now one compact row of shortcuts.
- Tests: `tests/tryouts-sim.js` (the whole recruitment flow against a fake Discord) and `tests/unit/tryouts.test.js`.

## 1.5.0 · Admin panels reorganised (December 2026)

No `npm install` and no `npm run deploy` needed. Panels already posted keep working (old buttons open the screen that
replaced them) and the Board Panel refreshes itself within 5 minutes.

### 🎮 Inhouse Staff Panel (new, posted in the staff channel)
- Inhouse staff no longer go through the Board Panel. Buttons: **🔴 Live Matches** · **🕹️ Queues** · **🧾 Results & Players**
  · **🎛️ Control Centre** · **⚙️ Settings** · **🧰 Setup**.
- Queues has one **Manage ⟨game⟩ Queue** button per set-up game (the existing ⚙️ Manage Queue screen) plus open, close,
  clear, schedules and test matches. The queue messages themselves are unchanged.
- Results & Players: Fix a Result, Player Lookup, Audit History, Remove a Bounty, give Studiepoeng, bans, rank checks, ratings.
- Settings: League draft, Valorant veto, map pools, spectating, queue pings, Season & Offseason, End Season, leaderboard reset.
- Setup (one-time): games and their channels, staff role, registration panel, log/recap/prediction/rank-up channels,
  general and inhouse chat, the Studiepoeng market, and posting this panel.

### 🏃 aktivHverdag Panel (new, for organisers with Manage Events and the board)
- **👥 Teams & Sign-Ups** · **🗓️ Shifts** · **🎮 Game Approvals** (with links to each waiting approval) · **🔄 Sync Discord
  Events** · **🧰 Setup** (new semester, sign-up panel, defaults and channels, posting this panel).

### 🛠️ Board Panel
- Keeps board-wide work: Members & Support, **Events & EVOLLEY** (its own EVOLLEY menu and a **Cancel Next EVOLLEY**
  button, plus the quick action), Server & Posts, and the new **🩺 Bot Health & Backups** (health check, backups, make a backup now).
- Shortcuts to the Inhouse and aktivHverdag panels, with their live status.
- **🧰 Setup** now holds every one-time board thing: board role, tickets (settings + ticket panel), anonymous feedback,
  guidelines, membership auto-remove, Twitch alert settings, moderation log, spam trap, member counters,
  join-to-create voice, and posting the feature panels.
- `/panel` in the channel the panel is already in now refreshes it instead of posting a second one; in another
  channel it moves it.

### Safety
- A panel action now only runs from the screen it belongs to. Before, someone who could open one screen could, with a
  hand-made button, start an action from another screen.
- Posting or refreshing a panel only edits that message: never any settings or data, and never two copies.
- New simulation test: every screen, crafted buttons and forms, checked for a board member, inhouse-only staff, an
  aktivHverdag organiser and a regular member.

## 1.4.0 · Bot 2.0, phase 4: Season 2 readiness (December 2026)

Needs `npm run deploy` (new `season` option on `/leaderboard`). No `npm install` needed.

### Earlier seasons and all-time stats
- `/leaderboard game:… season:1` shows an earlier season's final standings; `season:all` shows the **all-time**
  leaderboard (every season added up, same score rule).
- `/stats` has a new **📚 All Time** section: all-time W/L, MVPs, best streak, and the last four seasons with where
  the player finished. `/profile` shows the all-time line under each game.
- Built from what End Season (`seasonStats`) and leaderboard resets (`statResets`) already keep, so every game is
  counted exactly once. Nothing is changed or moved.

### Season tools for staff (Staff Control Centre → 🏁 Season)
- What season it is, when it started, ranked matches/players/hours so far, and which seasons are saved.
- **"If the season ended now"** preview: who would get the champion roles, what happens to Studiepoeng and the boards.
  (End Season itself stays in the board panel, board only, with its 24-hour undo.)
- **Offseason:** one button. Queues keep working, but games are just for fun: no leaderboard changes, no hidden
  rating changes, no bounties; players still get Studiepoeng for playing and bets work. The queue panel and the
  match-history post say "Offseason". **Start Season N** ends it and restarts the season clock, so the recap and
  Wrapped count from that moment.

### ♻️ Getting deleted matches back
- Before 1.1.0 the bot deleted match records after 30 days (the wins and losses were always kept). **Recover Old
  Matches** (Season screen, board only) reads every nightly backup the bot posted in Discord and puts back the
  missing finished matches (teams, roles, map, MVP) so they show in profiles, Wrapped and recaps again.
- Only adds what is missing (newest copy wins); never changes stats, ratings or Studiepoeng; skips test and cancelled
  matches and files someone else posted; safety copy first; running it twice adds nothing.

### Tests
- All-time sums and earlier-season rankings, the season/all-time boards and `/leaderboard season:`, `/stats` and
  `/profile`, offseason games leaving stats and rating alone (but paying +20), starting the season, and recovery
  (old and new backup layouts, gzip, only missing matches, newest copy, other people's files ignored, nothing else
  changed, idempotent, shows in history).

## 1.3.0 · Bot 2.0, phase 3: staff tools and user experience (December 2026)

Needs `npm run deploy` (new `/studiepoeng history`). No `npm install` needed.

### 🎛️ Staff Control Centre (board panel → 🎮 Inhouse General Settings → Staff Control Centre)
- **Overview:** health at a glance (data file and last save, backups, Riot/Overwatch/Twitch/NTNUI connections,
  background jobs, errors in the last 24 hours, uptime) and what's happening right now (live matches, queues, ready checks).
- **Live matches:** teams with ratings and fills, **why these teams** (how many splits were compared, the rating gap,
  fills, duo rules, later subs/swaps), and Blue won / Red won / Cancel behind a second click.
- **Fix a result:** pick any finished match from the last 30 days → "the other team actually won" or "doesn't count".
  Staff type a reason, confirm, and the bot puts everything right exactly: wins/losses, streaks, recent games, hidden
  rating, bets, bounties, predictions (and for "doesn't count" also the +20 and MVP bonus, with bets refunded). The
  leaderboard and the match-history post are updated. Matches from before a season end or leaderboard reset are locked.
- **Player lookup:** registrations, ranks, rating adjustments, stats, Studiepoeng balance, the last 10 Studiepoeng
  changes, bans and cooldowns, and what staff changed for them.
- **Audit history:** every staff action (results, corrections, cancels, bans, rating and Studiepoeng changes,
  registrations deleted, subs/swaps/rebalances, leaderboard resets, season end/undo, bounty removals, backup restores)
  with who, when, why and before → after. The newest 1000 are kept, in the data file and its backups.
- **Health details:** each outside service, each background job's timing, and the latest errors.

### For players
- `/studiepoeng history`: the last 25 Studiepoeng changes with what they were for (match numbers included).
  Staff can look at someone else's.
- The draft website no longer shows **which player is on which champion** until role selection, as intended.
- A corrected match says so on its match-history post.

### Under the hood
- Shared look for new screens (`src/util/ui.js`, rules in docs/ARCHITECTURE.md → "How messages look").
- Every match now stores its matchmaking details, and the settlement snapshot also keeps each bettor's best win.
- Errors from commands, buttons, the scheduler and crashes go through one place and are counted for the health check.
- New tests: result correction must give exactly the same stats, rating and Studiepoeng as if the right team had won
  from the start; "doesn't count" must put everything back; later games stay intact; old seasons are locked; the
  Control Centre renders, refuses non-staff and records the audit entry; draft names stay hidden until roles.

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
