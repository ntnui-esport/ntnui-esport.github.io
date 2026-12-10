# 📋 Team Check-In

Before a new semester the board needs to know who is **staying on their team**, who is leaving and who isn't sure yet.
The Team Check-In asks every team's players for you and keeps one live overview in Discord.

## For the board

### Try it first (Test Mode)
1. Board Panel → **Team Check-In** → **Test Mode**.
2. Pick a channel to try it in (a board or bot-test channel).
3. You get 5 fake teams (one per game) with fake players, and **you** are on the League test team: you get a DM and
   there is a test team message in the channel, so you can answer like a player.
4. Press **Simulate Answers** to see the overview fill up, **Try a Reminder**, **Jump to Deadline**.
5. **Clean Up Test** removes every message the test posted. Fake players never get DMs and nobody is pinged.

### Start a real check-in
1. Board Panel → **Team Check-In** → **Start a Check-In**.
2. **Step 1: pick the team roles.** Teams the bot already knows (the aktivHverdag team list and teams made in
   Tryouts) are picked for you. Add or remove roles. Everyone with a picked role is asked (bots are skipped).
3. **Step 2: check and start.**
   - Each team's game is guessed from its role name. Wrong? Use "Wrong game for a team?".
   - **Name, Deadline & Message**: the name (e.g. "Spring 2027"), when it closes (days, or a date like 17.12;
     it closes at 23:59), and an optional extra message to the players.
   - **DMs** (on by default): every player also gets a DM with the buttons. Teams without a team chat always get DMs.
   - **Reminders** (on by default): 3 days and 1 day before the deadline, only to those who haven't answered.
   - **Live overview**: pick the channel (e.g. the board channel).
4. Press **Start Check-In**.

What players see: a message in their team chat ("Are you staying on LoL Academy next semester?") with
**Staying / Leaving / Not Sure Yet / Add a Note**, and the same buttons in a DM. They can change their answer until the
deadline. Notes are only seen by the board. Someone on two teams answers for each team separately.

### While it runs
Board Panel → **Team Check-In** → open the check-in:
- **Overview & Notes**: every team with every answer, including the notes. Pick one game if the list is long.
- **Remind Now**: DMs everyone without an answer and mentions them once in their team chat.
- **Set Someone's Answer**: someone told you in person, or isn't on the team role yet (you can add them to a team).
- **Export Spreadsheet**: a CSV file (Excel / Google Sheets) with game, team, player, answer, note and time.
- **Update Team Members**: picks up people who got or lost a team role since the start (new people are asked).
- **Change Deadline**, **Post or Move Overview**, **Close Now**. After closing: **Reopen** with a new deadline.

It closes by itself at the deadline: the buttons stop working and the overview says it's closed. Closed check-ins stay
under **Earlier Check-Ins** until you delete them.

## For developers
- Code: `src/modules/checkin/` (prefix `ci:`), see the file list at the top of `index.js`. Data: `store.guild(gid).checkin`
  (`runs`, `counter`), described at the top of `state.js`.
- Team list: `state.knownTeams` reads `aktiv.teamRoles` (role → team chat) and published Tryouts teams (role → team
  channel, game). Members come from the role (`send.roleMembers`; all members are loaded first when the Server Members
  intent is on).
- One real check-in can be open at a time; test check-ins (`test: true`) are separate and use fake IDs `92000000000000xx`.
- Team messages and the overview are refreshed a moment after answers (bundled). The overview splits over several
  messages if a club has many teams.
- Tests: `node tests/checkin-sim.js` (whole flow against a fake Discord), `tests/unit/checkin.test.js`.
