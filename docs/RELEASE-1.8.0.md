# Bot 1.8.0 · Reliability & Consolidation: report

For the board and for whoever maintains the bot next. Plain words first; file names in brackets for developers.
Goal: make the bot reliable for the Spring 2027 tryouts (16–17 January), team announcements (18 January) and Inhouse
Season 2 (23–24 January). This is a consolidation update: no new big features, nothing reset.

Built on top of 1.7.0 (Team Check-In, PR #9), which was not merged yet: this update contains it.

## 1. Confirmed issues (all fixed)

| # | Problem | Where |
|---|---|---|
| 1 | Publishing teams revealed placements early: roles, visible team channels and welcome messages were made before the joint announcement, team by team | `tryouts/teams.js` (old `provisionTeam`/`publish`) |
| 2 | Failed role assignments were stored as a list but the team was still marked as set up; no reason, no retry | same |
| 3 | 12+ dropdowns cut lists at 25 entries without saying so (Add players, Invite, Check In, trial game players, Cancel invitation, Another time, Move, Open a team, rounds) | `tryouts/*.js` |
| 4 | "Who is here?" with more than 25 invitees could un-check people (the screen and the save used different lists) | `tryouts/sessions.js` |
| 5 | Adding a player from an older screen silently moved them off a team another manager had just put them on | `tryouts/teams.js` |
| 6 | Two managers publishing two trial games at the same moment could put one player in both | `tryouts/lobby.js` |
| 7 | Two managers inviting the same person to the same session sent two invitation DMs | `tryouts/sessions.js` |
| 8 | A restart during publishing could post the announcement twice or skip the private results | `tryouts/teams.js` |
| 9 | A broken data file with no usable backup made the bot start empty and save over it | `store.js` |
| 10 | A stuck background job blocked its whole feature until the bot was restarted | `index.js` scheduler |
| 11 | Error logs printed Discord's whole error object, including the text of the failed request (e.g. applicants' answers) | `util/safe.js`, everywhere |
| 12 | Check-In: a restart while reminders were going out sent them to everyone again | `checkin/send.js` |
| 13 | Delete Personal Data missed unfinished applications, another-time notes, recommendations, the managers' history and the managers' channel posts | `tryouts/manage.js` |
| 14 | The nightly backup posted in the inhouse backup channel (seen by inhouse staff) contained every application and board-only check-in note | `inhouse/core.js` |
| 15 | The shared managers' channel showed every game's applicants to every game's managers | `tryouts/apply.js` |
| 16 | Check-In: the 📝 "wrote a note" mark showed in the team chat, so teammates could see who wrote to the board | `checkin/render.js` |
| 17 | Check-In: without the Server Members intent, "Update Team Members" could mark offline players as gone | `checkin/send.js` |
| 18 | Backups were written but never checked; a failing data upgrade could leave the bot half-upgraded | `store.js` |

## 2. What changed and why

**Publishing teams** (`tryouts/publish.js`, new): stages *preflight → hidden prepare → validate → reveal*. Prepared
channels deny the team role until the reveal. Every step is saved straight to disk (`c.publication`) so a restart
continues where it stopped; the announcement and welcome messages are also looked up in the channel and sent with a
Discord nonce, so a crash between "sent" and "saved" can't double them. Rosters lock while it runs; a second press is
refused. A publication interrupted before the reveal unlocks by itself and tells managers; one interrupted during the
reveal is finished automatically. Role assignment results are stored per player with a reason; **Role Assignments**
shows them privately with Retry / Retry All / Dismiss. Rounds published before 1.8.0 are adopted (their old list of
missing roles becomes the overview) without re-posting anything.

**Big rounds** (`tryouts/ui.js` `pagedMenu`): pages inside the same dropdown (▶ More… / ◀ Previous), so no screen
needed an extra row and nobody is hidden. Multi-pick lists keep picks from other pages (`mergePicks`).

**Several managers**: adding someone already on a team is refused; trial games reserve their players before any slow
Discord step and check again right before publishing; invitations already pending for that session are skipped.

**Permissions**: every Tryouts action already re-checked the manager's game on each press; this was verified with
tests (members, other-game managers, managers pressing admin buttons, former staff, test tools on real rounds) and
the admin-only actions added in this update (publish, retry roles, forget a person, retention, per-game channel)
check again when pressed.

**Privacy** (`tryouts/privacy.js`, new; `docs/PRIVACY.md`): thorough Delete Personal Data, Delete This Person's Data,
retention rules (off by default), tracked managers' channel posts, per-game managers' channel, redacted Discord
backups, Check-In Delete Notes.

**Data** (`store.js`): recovery mode instead of an empty start; recruitment and check-in integrity checks (report
only; counters move forward); backups read back after writing; restore refuses backups from a newer version and warns
about redacted ones; migrations stop safely if a backup can't be taken or a step fails; leftover temp files cleaned.

**Background jobs** (`util/scheduler.js`, new; `util/alerts.js`, new): one run per job, stuck jobs aborted then
abandoned and restarted, growing retry pauses, board alerts (at most once an hour per problem), details in Bot Health.
Module ticks stop between steps when asked (`ctx.alive()`).

**Errors** (`index.js`, `util/safe.js`): safe error descriptions everywhere, secrets blanked, an error reference shown
to members (#AB12C) and in the console, clean stop after 5 unexpected crashes in 10 minutes (network blips excluded).

**Team Check-In**: reminders recorded per player and per team chat (no repeats after a restart), automatic member
sync every 6 hours, "No response" after the deadline, note mark only on the board overview, Delete Notes.

## 3. Files changed

New: `src/modules/tryouts/publish.js`, `src/modules/tryouts/privacy.js`, `src/util/scheduler.js`, `src/util/alerts.js`,
`tests/reliability-sim.js`, `tests/unit/scheduler.test.js`, `docs/PRIVACY.md`, `docs/RELEASE-1.8.0.md`.
Changed: `src/index.js`, `src/store.js`, `src/util/safe.js`, `src/modules/control.js`, `src/modules/backups.js`,
`src/modules/inhouse/core.js`, `src/modules/inhouse/scheduler.js`, `src/modules/tryouts/{apply,index,lobby,manage,sessions,state,teams,ui}.js`,
`src/modules/checkin/{manage,render,send}.js`, `tests/tryouts-sim.js`, `tests/checkin-sim.js`, `tests/unit/{safe,store}.test.js`,
`docs/{ARCHITECTURE,BACKUPS,RECRUITMENT}.md`, `CHANGELOG.md`, `package.json`, `package-lock.json` (version only).

## 4. Test results (simulated, against a fake Discord)

`npm test` runs everything; all pass:

| Suite | What | Result |
|---|---|---|
| `tests/simulate.js` | inhouses, queues, matchmaking, results, Studiepoeng, seasons, panels (existing) | ✅ no errors |
| `tests/tryouts-sim.js` | the whole recruitment flow (existing, 1 check updated for the intended change) | ✅ no errors |
| `tests/checkin-sim.js` | the whole check-in flow (existing) | ✅ no errors |
| `tests/reliability-sim.js` | new: 150 applicants, several managers, publication failures/crash/resume, role failures, legacy rounds, permission bypasses, per-game channel, personal data, retention, Discord backup redaction, check-in reminders and privacy | ✅ no errors |
| `tests/unit/*.test.js` | 55 unit tests (store recovery, integrity, backup verification, scheduler, safe logging, …) | ✅ 55/55 |

Spot check that the new tests really catch the bugs: run against the old trial-game builder and the old check-in
messages, they fail (25 of 150 players reachable, one player published into two games, the note mark in team chat).

**Simulated only, needs the real server:** Discord's real permission and role-position errors, real rate limits,
real DMs to closed inboxes, the nonce de-duplication, how pages feel in the Discord app, and timing with real latency.
See the checklist in section 11.

## 5. Remaining limitations and risks

- Discord can't undo things: once the announcement is out it stays out. Everything before the reveal can be stopped.
- A crash in the split second between Discord accepting a private result DM and the bot saving it can mean that one
  person doesn't get a second copy *or* the first; the result is always in their My Application.
- Former managers lose button access immediately, but a manager added by name to a live tryout session keeps channel
  access to that session until it ends (channels are deleted at End Session).
- Posts in the managers' channel from before 1.8.0, DMs, downloaded spreadsheets, Discord backups posted before 1.8.0
  and server backups (up to 30 days) can't be cleaned by the bot (`docs/PRIVACY.md`).
- Modal dropdowns (e.g. "other tryout dates" when asking for another time) can't have pages: they show the next 25
  planned sessions, which is far more than a round uses.
- Check-In team selection uses Discord's role picker, which allows 25 roles per pick.
- A stuck job is asked to stop; a single Discord call can still finish in the background, but its results are
  ignored and loops stop at their next step.
- Permanent team registry (phase 5) is not in this update; it comes as its own PR so it can't delay these fixes.

## 6. Documentation

Updated: `docs/RECRUITMENT.md` (publishing in stages, role assignments, big rounds, privacy), `docs/BACKUPS.md`
(recovery mode, automatic checks), `docs/ARCHITECTURE.md` (scheduler, alerts, publish/privacy, data rules). New:
`docs/PRIVACY.md`.

## 7. Changelog

`CHANGELOG.md` → 1.8.0.

## 8. Deploying on SparkedHost

No `npm install`, no `npm run deploy`.

1. Do it when nobody is in a live inhouse match or tryout session (a quiet evening is fine).
2. SparkedHost → your server → **Files**. Upload `ntnui-esport-bot-1.8.0-reliability.zip` into the main folder.
3. Right-click the zip → **Unarchive**. Allow it to overwrite files. (`bot.env` and `data/` aren't in the zip, so your
   settings and data aren't touched.)
4. **Console** → **Restart**. The console should say `✅ Logged in as …`.
5. Open Staff Control Centre → **Bot Health**: background jobs green, newest backups green.

## 9. Migration and rollback

**Migration:** none. The data layout version stays the same. Rounds published before 1.8.0 are adopted the first time
their announcement screen opens (read-only for anything already posted). Start-up checks only move counters forward.

**Rollback** (if something is badly wrong):
1. SparkedHost → Files: upload the 1.7.0 zip (`bot-updates/ntnui-esport-bot-1.7.0-checkin.zip`), Unarchive, overwrite.
2. Restart. 1.7.0 reads 1.8.0's data fine (new fields are simply ignored).
3. Only if data itself looks wrong: Backups & Restore → pick the backup from just before the update (a safety copy is
   made at every restore) → restart. See `docs/BACKUPS.md`.
New files from 1.8.0 (`publish.js`, `privacy.js`, `scheduler.js`, `alerts.js`) can stay; 1.7.0 doesn't load them.

## 10. The zip

`bot-updates/ntnui-esport-bot-1.8.0-reliability.zip`: source, assets, docs, tests, package files. **Not** included:
`bot.env` (secrets), `data/` (production data), `node_modules/`.

## 11. Manual testing checklist on the real Discord server

Use a **test round** (Tryouts Panel → Test Mode) so nothing real is touched, unless it says otherwise.

**Publishing (test round)**
- [ ] Make 2 test teams, press Publish. While it says "Publishing right now", try to add a player: it says rosters are locked.
- [ ] Press Publish again from a second account at the same time: "already running".
- [ ] Before the reveal: the test team channels exist but you can't see them with a non-manager account.
- [ ] After: the announcement is in the managers' channel once, each team channel has one welcome, Role Assignments is green.
- [ ] Drag the bot's role **below** a test team role, then Retry All in Role Assignments: it says "my bot role is below the team role". Move it back, Retry All: fixed.
- [ ] Restart the bot in the middle of publishing (Console → Restart): within a few minutes it finishes and posts "Finishing an Interrupted Team Announcement", no duplicates.

**Big round (test round with 40 fake applicants)**
- [ ] Add players / Invite / Check In / trial game list show "page 1/2" and ▶ More… at the bottom; picks on page 1 stay when you pick on page 2.

**Two managers (two accounts)**
- [ ] Both open the same team; one adds a player, the other adds the same player from their old screen: refused with a message.
- [ ] Both press Publish Game on two games with the same player: only one goes out.

**Permissions**
- [ ] A Valorant-only manager can't open a League round, even with an old button.
- [ ] Remove someone's manager role: their next click is refused.

**Privacy**
- [ ] Set a managers' channel for one game; a test application's message goes there, not in the shared channel.
- [ ] Archive a finished test round → Delete Personal Data: the managers' channel posts about it disappear.
- [ ] The next nightly backup file in Discord: open it and search for a Riot ID from a test application: not there.

**Check-In (test check-in)**
- [ ] Add a note as a test player: the team chat message doesn't show 📝 next to the name; the board overview does.
- [ ] Jump to Deadline: people without an answer say "No response".
- [ ] Delete Notes on the closed test check-in: notes gone, answers kept.

**Health and alerts**
- [ ] Bot Health shows background jobs with "ok … ago" and newest backups 🟢.
- [ ] Inhouse queue, a full match and Studiepoeng work as before (Season 2 on 23–24 January).
