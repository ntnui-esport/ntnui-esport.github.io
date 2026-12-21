# Bot 2.1.0 · Stability before January recruitment: report

For the board and for whoever maintains the bot next. Plain words first; file names in brackets for developers.
Starting point: 2.0.2 (latest main). Goal: make recruitment and the rest of the bot reliable for the Spring 2027
tryouts, without redesigning or removing anything. No data is reset; the data file stays the same JSON format
(new fields are optional and old data works unchanged).

**Update:** upload the full zip in SparkedHost's file manager, unarchive, restart.
**No `npm install`** (no new packages). **No `npm run deploy`** (no slash command changed).

---

## 1. Confirmed bugs fixed

| # | Problem in 2.0.2 | Fix | Where |
|---|---|---|---|
| 1 | A bulk "Send N invitations" / "Mark N reviewed" button ran whatever the manager's *latest* preview was, so an old confirmation could run a newer, different list | Every preview gets its own single-use action id (15 min). Before running, the list is checked again; if anything changed (status, invitations, session time, round published…) nothing happens and an updated preview is shown | `tryouts/manage.js` |
| 2 | Sending invitations wrote each invite only after its DM; a cancel, move, withdrawal or a second manager during the DMs could lead to DMs for a cancelled session, double invitations, or wrong counts | Invitations are saved first (all or nothing), then each person is re-checked right before their DM. Cancelling/moving the session stops the rest. The result says exactly: delivered, DMs closed, skipped (with reasons), earlier invitations replaced, already invited | `tryouts/sessions.js` |
| 3 | Some irreversible steps (scheduled announcements, invitation DMs, ticket deletion, EVOLLEY board posts, check-in reminders) went ahead even when saving to disk failed | Save first; if the save fails, nothing is sent and the change is rolled back. After a restart, anything that was "sending" is checked (in the channel) or reported instead of being sent again | `announce.js`, `tryouts/sessions.js`, `tickets.js`, `volleyball.js`, `checkin/send.js` |
| 4 | Closing a ticket: a failed history fetch was treated as "start of the conversation" and the channel was deleted with an incomplete transcript; a missing log channel or failed upload still deleted the channel | Transcripts page through the whole history with retries and know whether they are complete. The channel is only deleted when the full transcript is saved in the log channel. Otherwise it stays, with **Try Closing Again** and **Archive Instead** (closed, member removed, channel kept). Failed deletions are retried (also after a restart) and reported. Closed DMs are noted on the log message | `tickets.js` |
| 5 | The "thinking…" auto-deferral could block a form from opening, turned public panel answers into edits of the panel, and dropped the Components V2 flag | Rewritten: forms that open in time are never blocked; late forms get "press the button again". Answers to a public panel stay private follow-ups; private screens update in place; V2 is kept; no double acknowledgement in races | `util/defer.js` |
| 6 | The duplicate-id safety net could create new invalid ids (`…:dup`) | It now only drops the duplicate (keeping any text), logs it as a bug and records it for the Health screen. The real duplicates were fixed at the source, incl. one found by the new tests on the tryouts dashboard ("Invite to Session" twice in the Applications stage) | `util/brand.js`, `tryouts/manage.js` |
| 7 | Panel posting relied on an in-memory lock only: a restart mid-post could leave two panels; old copies that could not be deleted were forgotten | A small journal is saved before posting; after a restart the extra copy is removed or adopted. Old copies that could not be removed are tracked, retried hourly and listed in the Panel Directory with **Remove Old Copies** | `panels.js`, `directory.js` |
| 8 | Announcement builder: double clicks could post twice or schedule twice; another server's draft could be used; an unclear Discord answer was re-sent | One click wins (claimed before any waiting), drafts are per server, unclear answers are checked in the channel. Scheduled posts can be **edited** (replaced) or **cancelled**; editing one that already went out is refused | `announce.js` |
| 9 | Membership sync counted failed member look-ups as "not a member" and mixed up missing roles with removals | Failed look-ups, a missing member role and failed role changes are counted and reported separately; an incomplete sync says so. The mass-removal safeguard is unchanged | `membership.js` |
| 10 | Lists were cut silently: invitation status, another-time requests, bulk previews, session menus, game menus, invite-one menu, rounds, team issues, announcements | Dropdowns page ("page 1/3"), text lists say "… and N more" with counts, and long views point to the spreadsheet export. Any dropdown that would still exceed 25 options is logged as a bug | `tryouts/*.js`, `announce.js` |
| 11 | Inhouse queue: switching role sent you to the back of the queue | You keep your place (and join time) | `inhouse/buttons.js` |

## 2. New, for recruitment (all optional, all decisions stay with people)

Nothing ranks, scores, rejects or places anyone automatically; evaluations are free text, never numbers.

- **⚖️ Compare**: pick a role and up to 4 applicants and see them side by side (rank, roles, days, commitment,
  sessions, trial games, notes, shortlist, returning player, clashes). From the applicant screen, Applications or All Tools.
- **📌 Shortlist**: a marker any manager can set on an applicant; filter "Shortlisted".
- **📋 Evaluation**: an optional form with five free-text criteria (mechanical skill, game knowledge, communication,
  teamwork, adaptability & attitude). Saved as a note; empty forms are not saved; filter "Has evaluation".
- **Rotation fairness**: the trial game builder shows "sat out N" and ⏳ for players who sat out several games in a row.
- **⚠️ Clash warnings**: when a player is invited to sessions in two games' rounds at overlapping times (invite
  menus, applicant screen, compare).
- **🗒️ Handover notes** between managers, with the latest one on the dashboard.
- **📊 Attendance & participation**: per session invited/confirmed/checked in/no-shows, trial game distribution,
  confirmed-but-never-came, never invited. Same numbers as new spreadsheet columns.
- **↩️ Returning players**: from the latest Team Check-In (who said they're staying, and on which team); filter "Returning".
- **✅ Before Announcing checklist**: unreviewed applications, sessions not ended, open invitations, people who attended
  but are not placed, missing captains, returning teams, announcement channel. Shown before publishing teams
  (reminders, not a block).

## 3. Other systems

- **Board Inbox**: each item can be taken ("I'm on it", shown to the others), released, or snoozed for 24 hours.
- **Bot Health** (Control Centre): a "Needs a hand" list (duplicate buttons seen, old panel copies, unfinished panel
  posts, tickets waiting for deletion, failed/unclear announcements, unclear invitation DMs, incomplete membership sync)
  with **Save Now** and **Retry Ticket Deletion**.
- Reviewed and left as they are (already good enough, or no clear practical gain for the added complexity): draft/map
  veto reconnection (the personal draft link already re-opens the live state), season/leaderboard history
  (`/leaderboard season:` + Control Centre), Studiepoeng history (`/studiepoeng history`), anonymous feedback
  (resolve already exists), targeted check-in reminders (reminders already go only to people who haven't answered),
  aktivHverdag replacement teams and EVOLLEY reminder preferences (ideas kept for later).

## 4. Tests

All run on this exact code, all green:

| Suite | Result |
|---|---|
| `tests/simulate.js` (whole bot + button crawler) | ERRORS: none |
| `tests/tryouts-sim.js` (recruitment + crawler + form fuzzing) | ERRORS: none |
| `tests/checkin-sim.js` | ERRORS: none |
| `tests/reliability-sim.js` | ERRORS: none |
| `tests/web-sim.js` (website API) | ERRORS: none |
| `tests/web-page.js` (website page in a real browser, desktop + mobile) | ERRORS: none |
| **New** `tests/stability-sim.js` (30 scenarios, 160 applicants, two managers) | ERRORS: none |
| Unit tests (`node --test tests/unit`) | 88 pass, 0 fail |

The new stability suite checks, with a fake Discord: permissions for members / wrong role; 160 applicants never cut
silently; stale and changed bulk confirmations; two managers inviting the same people at the same moment; cancelling
and moving a session in the middle of the DMs; a failed disk write before invitations; restart recovery for
invitations, announcements, panels and tickets; double Post Now / double Schedule; ambiguous Discord answers;
ticket transcripts of 250 messages, failed fetches, no log channel, failed save, failed deletion; simultaneous panel
posting and old copies; membership look-up failures, missing role and the safety net; and that everything saved
survives a reload from disk.

## 5. Limitations

- Locks are in memory; restarts are covered by saved "in progress" marks and recovery, not by a lock on disk. Only one
  copy of the bot may run at a time (as before).
- Discord's own limit of 25 choices in a form dropdown still applies to the applicant's own session choice in the apply
  form (rare: more than 25 open sessions in one round).
- "Did this post go out?" checks look at the last 20 bot messages in the channel; in a very busy channel an unclear
  post is reported as "unclear" instead of guessed.
- Compare shows columns one below the other on phones (Discord layout).

## 6. Please check on the live server (can't be tested outside Discord)

1. Open the Board Panel, Board Inbox, Tryouts dashboard and a public panel: buttons answer, nothing says "This
   interaction failed". Press a public panel button (e.g. Apply / My Inhouse): the answer is private.
2. A form button (e.g. Handover note, Evaluation) opens the form immediately.
3. In a **test round**: bulk-invite, then press an older "Send" button again → it says the action was already used.
4. Close a test ticket: the transcript appears in the ticket log and the channel is deleted. Temporarily remove the
   bot's access to the log channel and close another: the ticket is kept with Try Again / Archive.
5. Schedule an announcement a few minutes ahead, edit it, then let it post: exactly one post.
6. Post or move a panel from the Panel Directory: exactly one panel remains.
7. Bot Health (Control Centre): "Needs a hand" is empty or lists something real.
