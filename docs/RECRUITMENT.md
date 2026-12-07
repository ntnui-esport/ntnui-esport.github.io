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
   - **Category for tryout sessions** and **Category for permanent teams**
   - **Session reminders** (default: 1 day and 1 hour before) and **Team channel naming** (default `{game}-{team}`)
   - **Post or move the public recruitment panel** (e.g. in #teams or #recruitment)
3. The bot needs **Manage Channels**, **Manage Roles** (its role above the team roles) and **Move Members**.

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
4. **Sessions**: **Create Session** (date, time span, planned game times, instructions). **Invite Applicants** (25 at a
   time, as many as you like; 🟢 = said they can attend that date). They get a DM *and* see it in My Application,
   so a closed DM never blocks them. Invitation Status shows delivery and answers; **Remind Everyone Pending**.
5. **Applicants answer**: Confirm Attendance or Request Another Time (with a note and other dates). Requests land in
   **Another Time Requests**: pick someone → pick a session → replacement invitation. Confirmed players get reminders.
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
8. **Review & Announce**: Preview, Edit Text, then **Publish Teams** (Recruitment Admins, asks once more). The bot first
   creates or reuses each team's role, private text + voice channel, gives the role, posts a welcome. **Only when every
   team is ready** does it post the joint announcement and send private messages: placed players get their team,
   everyone else a respectful thank-you (or "still being discussed" if their recommendation is *Further Review Needed*).
   If something fails, nothing is announced; fix it and publish again (finished teams are reused, never duplicated).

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
  **Delete Personal Data** (links, accounts, availability, texts, observations) while keeping who was on which team.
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
