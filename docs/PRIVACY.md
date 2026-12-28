# Personal data in the bot

What the bot keeps about people, who can see it, how long it stays, and what can't be taken back.
Written for the board (plain words) and for future developers (file names in brackets).

## Recruitment (Tryouts)

| What | Where | Who sees it | Deleted by |
|---|---|---|---|
| Application: game accounts, profile links, ranks, roles, availability, written answers | the bot's data file (`recruitment` → round → `apps`) | the applicant (My Application), managers of that game | Delete Personal Data, Delete This Person's Data, retention |
| Unfinished applications (drafts) | same file (`drafts`) | nobody but the bot | Archive, Delete Personal Data, Delete This Person's Data, retention ("unfinished applications") |
| Another-time notes and dates | same file (session → `invites`) | managers of that game | Delete Personal Data, Delete This Person's Data |
| Observations and recommendations | same file (`apps` → `notes`, `rec`) | managers of that game, never the applicant | Delete Personal Data, Delete This Person's Data |
| Managers' history ("reviewed X", "moved X") | same file (`log`) | managers of that game | Delete Personal Data (replaced by one line), Delete This Person's Data (name removed) |
| Posts in the managers' channel (new application, withdrawn, messages from applicants) | Discord | everyone who can see that channel | Delete Personal Data and Delete This Person's Data delete the bot's posts (posts from before 1.8.0 weren't tracked: delete those by hand) |
| Team rosters (who was placed where) | same file (`teams`) | managers; the announcement is public | **kept** (team history); only the Discord id and name stay |
| Anonymous numbers (applied, per track, placed, sessions, trial games) | same file (`stats`) | managers | kept |

**Who can see what:** a Tryout Manager for one game only sees that game's rounds. Every button checks this again when
it's pressed (not only when a screen opens), so an old message or a forwarded button can't get around it, and someone
whose manager role is removed loses access on their very next click. Set a **Managers' channel for one game** in
🧰 Setup if managers of different games shouldn't see each other's applicants in the shared channel.

**Retention (🧰 Setup → Data retention):** both rules are **off** until an admin turns them on, so nothing is deleted
without the board deciding it. Suggested: unfinished applications 30 days after applications close; archived rounds'
personal data 180 days after archiving.

### The website (1.9.0)
- Sign-in uses Discord OAuth2 with scope `identify` only. The Discord access token is used once to read the user id
  and is not stored. The website session is a signed HttpOnly cookie with the Discord id, display name, avatar hash and
  expiry (7 days). Nothing about website visitors is stored besides their application itself.
- Every answer is built from an allow-list (`tryouts/web/views.js`); internal data never leaves the bot.
- The client secret and the bot token stay in bot.env on the server. Rate-limit counters keep IP addresses in memory
  only (never on disk, gone after a restart).

## Team Check-In

| What | Where | Who sees it | Deleted by |
|---|---|---|---|
| Answers (Staying / Leaving / Not Sure Yet / no response) | the bot's data file (`checkin`) | the team (in the team chat message), the board | Delete (the whole check-in) |
| Notes to the board | same file | **only the board** (private screens and the spreadsheet). Not in the team chat, not in the posted overview (that only shows 📝 next to a name) | **Delete Notes** (closed check-ins), Delete |
| Spreadsheet (CSV) | sent privately to the board member who pressed Export | that person | can't be recalled once downloaded |

A missing answer is always "No answer yet" / "No response", never "Leaving". The bot never removes team roles or
players based on answers.

## Backups and logs

- **Backups on the server** (`data/backups/`) contain everything, including applications and notes. They rotate out:
  hourly copies after 2 days, daily copies after 30 days, safety copies once 20 newer ones exist. So deleted data can
  still be in a backup for up to 30 days (longer in a safety copy). Only people with SparkedHost access can read them.
- **Nightly backups posted in Discord** (inhouse backup channel) leave out applications, drafts, observations,
  another-time notes, the managers' history and check-in notes (1.8.0). Backups posted **before** 1.8.0 do contain
  them: delete those messages by hand if that matters. Since 2.4.0 they also leave out who sent anonymous feedback, its
  text and the blocked senders. Backups posted **before** 2.4.0 contain the senders: delete those messages by hand. Posted backups stay in Discord until someone deletes them.
- **Logs** (SparkedHost console) never contain tokens, keys or the content of failed Discord requests: errors are
  logged by type, code and place only. Labels contain button names, not people's answers.

## What the bot can't take back

- DMs it already sent (invitations, results, reminders).
- Messages people wrote themselves, and the public team announcement.
- Spreadsheets already downloaded.
- Discord backups already posted (delete the messages by hand) and server backups until they rotate out.

## Secrets

The bot token, Riot API key and Cloudflare tunnel token live only in `bot.env` on SparkedHost. They are never in the
repository, the update zip, backups, logs or alerts. `bot.env.example` shows the names without values.
