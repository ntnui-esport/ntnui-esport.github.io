# Team Recruitment & Tryouts

The bot helps Tryout Managers recruit players, run tryout sessions and form permanent teams, from the first application
to the joint team announcement and the new team channels. It does the admin work (forms, invitations, reminders,
channels, roles, messages). **Every decision stays with the managers:** the bot never rejects, ranks, assigns, balances
or places anyone by itself.

Supported games: **League of Legends** (most polished), **Valorant**, **Counter-Strike 2**, **Overwatch** and **Deadlock**.
Tournament mode is not part of this.

## Words we use

| Word | Meaning |
|---|---|
| Team Recruitment | the whole process |
| Recruitment round | one game, one semester (e.g. "League of Legends · Spring 2027") |
| Competitive Teams | organised competition and structured practice |
| Community Teams | organised team play with more flexible commitments (not "lesser" teams) |
| Open to Both | the applicant is happy with either |
| Tryout Managers | the staff who run recruitment (all games, or one game) |
| Tryout Session | one scheduled evening with several trial games |
| Trial Game | one game inside a session |
| Team Formation | the private part where managers build the final rosters |

## Who can do what

| Level | Who | Can |
|---|---|---|
| Recruitment Admin | the board (Manage Server / board role) or the **Recruitment Admin role** | everything, incl. 🧰 Setup, archiving, deleting personal data and **publishing the final teams** |
| Tryout Manager | the **Tryout Manager role** (all games) or a **per-game manager role** | applications, sessions, invitations, trial games, observations, team formation, for their games only |
| Applicant | anyone who applied | their own application, invitations and results (always private) |
| Session participant | confirmed / checked-in applicants | the session chat, the waiting room and their own team voice channel |
| Member | everyone | the public recruitment panel and the official announcement |

Every click is checked on the server side: a CS2 manager can't open League applications, even with an old button.

## Setting it up (once)

1. Board Panel → 🧰 Setup → **Post or Move the Tryouts Panel** → pick the managers' channel.
2. 🏆 Tryouts Panel → 🧰 **Setup**:
   - **Tryout Manager role** (all games) and/or a **role per game**; optionally a **Recruitment Admin role**
   - **Managers' channel**: new applications, messages from applicants, test announcements
   - **Team announcement channel**: where the final teams are announced
   - **Category for tryout sessions** (permanent teams don't need a setting: each gets its own category, see step 8)
   - **Category for team voice channels** (optional): one shared category, e.g. "Team Voice", where every team's voice
     channel goes. After the announcement everyone can see who is in a team's voice channel, but only that team (and
     the staff) can join. The team chat and the team's own category stay private. Empty: voice stays in the team's
     own category. Changing it later and pressing **Check & Fix Team Channels** moves existing team voice channels.
   - **Session reminders** (default: 1 day and 1 hour before) and **Team channel naming** (default `{game}-{team}`)
   - **Post or move the public recruitment panel** (e.g. in #teams or #recruitment)
3. The bot needs **Manage Channels**, **Manage Roles** (its role above the team roles), **Move Members** and
   **Manage Events** (each game's tryout day gets a matching server event, kept in sync; test rounds never do). The day
   comes from the round's **Tryout day and start time** (Round Settings → Edit Dates) or from its sessions.

## The dashboard (start here)

Tryouts Panel → **Dashboard** opens the round's dashboard. It follows the stage the round is in
(🛠️ Set up › 📝 Applications › 🎮 Tryouts › 🧩 Teams › 📣 Published) and shows:

- **one green button** for the usual next step (e.g. Create Tryout Session → Open Applications → Review Applications →
  Start / Resume Session → Form Teams → View Final Teams or Fix Team Roles), plus a few related shortcuts;
- **Needs your attention**: problems first, then what matters in this stage. Each item has a button that opens the
  right screen already filtered (Unreviewed, Review Again, Unanswered, Can't Make It, Player Rotation, Not on a Team,
  Fix Team Roles…);
- **🧰 All Tools**: every statistic and action, for when you need something else.

The 🎮 **Games** button on the Tryouts Panel shows all running rounds side by side, and each game in depth.

## Manager tools (2.1, all optional)

None of these decide anything: nothing is ranked, scored, rejected or placed automatically.

- **⚖️ Compare** (applicant screen, Applications, All Tools): choose a role, pick up to 4 applicants, see them side
  by side (rank, roles, days, commitment, sessions, trial games, notes, shortlist, returning, clashes).
- **📌 Shortlist**: a marker on the applicant screen. Filter: Shortlisted.
- **📋 Evaluation**: a form with five free-text boxes (mechanical skill, game knowledge, communication, teamwork,
  adaptability & attitude). Fill in only what you want; it's saved as a note. Filter: Has evaluation.
- **Rotation**: the trial game builder shows "sat out N" / ⏳ for players who have waited several games.
- **⚠️ Clash**: shown when a player is invited to overlapping sessions in two games' rounds.
- **🗒️ Handover**: notes for the other managers; the latest is on the dashboard.
- **📊 Attendance**: per session and per player; the spreadsheet export has the same numbers.
- **↩️ Returning**: players who said in the latest Team Check-In that they're staying. Filter: Returning.
- **✅ Before Announcing**: a checklist shown before publishing teams (reminders, not a block).
- **Bulk actions**: every preview has its own button that works once. If something changed since the preview,
  you get an updated preview instead.

## The flow

1. **Recruitment Rounds → New Recruitment Round**: name, game, deadline, announcement date, requirements.
   **Round Settings**: tracks (Competitive / Community / both), contact & FAQ text, **Open Applications**.
   Applications close by themselves at the deadline. The public panel always shows open / closed / announced.
2. **Players apply** from the public panel: three short forms (Player Information · Team & Roles · Availability),
   then Review & Submit. Progress is saved. If they are registered for inhouses, their account, links and roles are
   filled in (ranks are marked as "from inhouse profile" and can be changed). Ranks show where they come from:
   ✅ verified (League, Riot API) · 🗂️ from inhouse profile · ✍️ self-reported. Current rank and **peak this season**.
3. **Review**: Dashboard → **Applications**. Filter (track, status, roles, rank, season peak, sessions, trial games,
   placement), sort, open someone. On a profile: Mark Reviewed, Invite to Session, Direct Community Candidate,
   Recommendation (internal), Add Observation, History.
4. **Sessions**: tryout dates are **fixed by the club**, not chosen from applicants' availability. **Create Session**
   (date, **start time**; the end time is optional, leave it empty for "start time only"; planned game times,
   instructions). Managers can change the date or start time later with **Edit Session** (everyone invited is asked to
   confirm again). **Invite Applicants** (25 at a
   time, as many as you like; 🟢 = said they can attend that date). They get a DM *and* see it in My Application,
   so a closed DM never blocks them. Invitation Status shows delivery and answers; **Remind Everyone Pending**.
5. **Applicants answer**: Confirm Attendance or **Can't Make It** (with a note). Those land in **Another Time
   Requests** so the managers can contact them; if there is another session, pick someone → pick a session →
   replacement invitation. Confirmed players get reminders.
6. **Tryout day**: **Start Session** opens a private session chat and a ⏳ waiting room (managers + confirmed players).
   **Check In** (pick names, or everyone in the waiting room). **New Game** → the lobby builder:
   pick a slot, then a player (picking someone already in the game swaps them), filters (checked in, hasn't played
   yet, fewest games, main role, rank…), Clear Slot / Clear Team, Copy Previous, Set Time. Warnings: ⛔ same player twice,
   ⛔ playing another running game, ⛔ withdrawn · ⚠️ not checked in, empty slots · ℹ️ off-role. Nothing changes by itself.
   **Publish Game** posts the game card (rosters, roles, Multi OP.GG / profile links, voice channels, manager,
   instructions) and pings only those players, and makes two team voice channels. **Move to Team Voice**,
   **Back to Waiting Room**, **Mark Completed** (players back, team channels deleted). Subs: change a slot and
   **Update Card**. **Rotation** shows who played what (🟠 nobody yet, 🟡 clearly fewer). **End Session** removes the
   temporary channels; games, rotations and observations are kept.
7. **Team Formation** (private): New Team (name + Competitive/Community), add players, set roles, ⭐ captain,
   🔁 substitute, move, remove. Shows rank, season peak, trial games, recommendation and links. Blocks: someone on two
   teams, withdrawn players, **Competitive-only applicants on a Community Team until you mark "Agreed to Community"**.
   Warnings: missing roles, no captain, too few players. Nobody is ever told about drafts.
8. **Review & Announce**: Preview, Edit Text, then **Publish Teams** (Recruitment Admins, asks once more). Since 1.8.0
   publishing happens in stages and **nothing is revealed until every team is ready**:
   1. **Checks** my permissions (Manage Roles, Manage Channels), my role position, the announcement channel, every
      team (⛔ problems) and every player (still in the server?). Nothing is created yet.
   2. **Prepares** each team, **hidden**: since 1.9.1 every team gets its **own private category named after the team**
      with a team chat and voice channel inside, plus a team role. Only the bot and the staff can see them, nobody gets
      the role yet. A team that already exists on the server can be linked first (Team Formation → the team →
      **🔗 Link Existing**, Recruitment Admins): its category, chat, voice channel and/or role are then reused as they
      are, nobody already in them loses access, and the bot never deletes them (not on Delete Team, not on test
      Clean Up). Anything not linked is made new. Retries reuse whatever was already made, never duplicating.
      Teams announced before 1.9.1 stay where they are (nothing is moved). With a **Category for team voice channels**
      set (🧰 Setup), the voice channel goes there instead of in the team's category: hidden until the announcement,
      then visible to everyone but only joinable by the team.
   3. **Checks again** that every role and channel exists and the rosters didn't change.
   4. **Reveals**: the joint announcement, then the team channels open, players get their role, each team gets one
      welcome, and everyone gets a private message (placed: their team; others: a respectful thank-you, or "still being
      discussed" for *Further Review Needed*).
   While it runs, **rosters are locked** (no adding, moving or removing) and a second Publish press is refused. Before
   the reveal an admin can **Stop & Unlock Rosters** (prepared channels are kept and reused). If something fails before
   the reveal, nothing is visible: fix it and publish again. If the bot restarts half-way through the reveal, it
   **finishes by itself** and tells the managers; nothing is posted or sent twice.
9. **Role Assignments** (after publishing): who didn't get their team role and why: 🚪 left the server, 🔒 missing
   Manage Roles, 🪜 bot role below the team role, 🌩️ temporary Discord problem. **Retry** one, **Retry All**, or
   **Dismiss** (stays on the roster without the role). Teams with open problems are never shown as complete.

**Big rounds (50–150 applicants):** every list that could be longer than Discord's 25-entry limit has pages: pick
**▶ More…** at the bottom of the list. Picks on other pages are kept (inviting, check-in). Nobody is hidden.

**Several managers at once:** adding someone who is already on another team (e.g. from an older screen) is refused
with a message; use **Move to another team** on purpose. Two managers can't publish the same player into two trial
games, and inviting someone who was just invited to the same session doesn't send a second DM.

## Manager Dashboard (website, 2.2)

Everything on this page can also be done at https://draft.ntnuiesport.com/manage/tryouts/ (sign in with Discord):
applicant spreadsheet, sessions, live trial-game builder with drag and drop, evaluations, team formation and the
announcement. Changes show up on Discord straight away and the other way round. Guide: docs/MANAGER-DASHBOARD.md.

## On the website

Applicants can do everything from My Application on ntnuiesport.com/tryouts/ too: apply (4 steps), continue a draft
started on Discord, edit, update availability, confirm or say they can't make it, contact you, withdraw, and see the
result after the announcement. It's the same application: there are never two. Applications from the website show
"via the website" in the managers' log. Setup: docs/WEBSITE.md.

What applicants see is their own status only: "Awaiting review", invited/confirmed, can't make it, withdrawn,
then after the announcement placed / not placed / decision pending. Your notes, recommendations, the direct Community
mark, draft teams and rank checks are never shown, on Discord or on the website.

Moving a session (Edit Session with a new time) asks everyone invited to confirm again; old DM buttons stop working.

## Test mode

🏆 Tryouts Panel → **Test Mode** (or Recruitment Rounds → New Test Round): pick a game and how many fake applicants.

- Test rounds never show on the public panel. **Preview Public Panel** lets you apply yourself and see My Application.
- Fake applicants never get DMs, are never pinged or moved, and answer invitations by themselves (most confirm, some
  ask for another time, some don't answer). **Quick Session** makes a session in an hour with them invited.
- Channels and roles a test makes start with `test-` / `[TEST]`. The announcement goes to the managers' channel.
- **Test Tools → Clean Up Test Round** deletes every channel and role that test made, and the round. Nothing else.

## Privacy and records

- Applicant screens are always private (ephemeral). Observations, recommendations and drafts are only visible to
  managers of that game. Game cards and announcements never include notes.
- Recruitment data lives in `recruitment` in the bot's data file (backed up like everything else). Nothing goes to a
  website. The bot asks only for game accounts, ranks, roles, availability and short optional texts.
- **Archive** a round when it's done (it leaves the public panel; rosters and records are kept). Archived rounds can
  **Delete Personal Data**: links, accounts, ranks, availability, texts, observations, recommendations, another-time
  notes, unfinished applications, the managers' history lines and my posts in the managers' channel. Kept: who was on
  which team (Discord id + name), tracks and anonymous numbers.
- **Delete This Person's Data** (applicant profile, Recruitment Admins): for someone who asks to be forgotten, in
  every round at once.
- **Data retention** (🧰 Setup): delete unfinished applications N days after a round closes, and personal data of
  archived rounds N days after archiving. Both are **off** until an admin sets them.
- **Managers' channel for one game** (🧰 Setup, optional): that game's new applications and applicants' messages go
  there instead of the shared channel, so other games' managers don't see them.
- Everything about personal data, including what the bot can't reach: `docs/PRIVACY.md`.
- **Copy as New Round** reuses a round's texts and settings next semester, without its applicants.

## Isolation from inhouses

Trial games are stored only in the recruitment data. They never touch inhouse ratings, stats, win rates, match history,
Studiepoeng, MVPs, bounties, predictions, streaks, achievements, Wrapped or the season, and nobody is put in an inhouse
queue. The test suite checks this (`tests/tryouts-sim.js`, "isolation from inhouses").

## Code

`src/modules/tryouts/` (prefix `to:`; DM buttons `to:dm…`): `games.js` (per-game forms, roles, slots, ranks, links),
`state.js` (data, permissions, statuses), `apply.js` (public + applicant screens), `manage.js` (rounds, dashboard,
setup, applications), `sessions.js`, `lobby.js`, `teams.js`, `testmode.js`, `index.js` (routing, 30 s tick:
deadlines and reminders). Adding a game = one entry in `games.js`.
