# Release 1.9.0 · Tryouts on the website + recruitment reliability (December 2026)

**Update:** upload the zip in SparkedHost's file manager, unarchive, restart. **No `npm install`** (no new packages)
and **no `npm run deploy`** (no slash command changes). Nothing is reset: inhouse seasons, stats, ratings,
Studiepoeng, rounds, applications and check-ins stay as they are. Old data needs no conversion (new fields are added
when used; old DM buttons keep working until a session is moved).

Website setup (Discord OAuth redirect, two bot.env lines, the new WordPress page): docs/WEBSITE.md.

## What's new

### 🌐 Tryouts on ntnuiesport.com
- New Tryouts page (/tryouts/): running rounds, games, apply-by dates, tryout sessions, announcement dates,
  Competitive vs Community, who can join, FAQ, round status (opens soon / open / closed / teams announced).
- Sign in with Discord (only your Discord name and id; the bot checks you are on the server and links the invite if not).
- Apply in 4 steps (Player info · Team & roles · Availability · Review & submit). The fields come from each game's
  definition, so they're identical to Discord. Every step is saved: start on Discord, finish on the website, or the
  other way round.
- My Application on the website: status, invitations (Confirm / Request Another Time), update availability, contact
  the managers, edit, withdraw, the updates timeline and the result once teams are announced.
- The home banner and the Teams section now read the dates from the bot; no dates to type into WordPress again.
- API reference: docs/API.md.

### 🔒 Recruitment reliability
- One place decides what is still allowed (tryouts/lifecycle.js), checked on the server for every button, DM button,
  form and website request. Old buttons can't reopen finished rounds, change withdrawn or finalised applications,
  restart cancelled or ended sessions, or confirm cancelled/expired invitations.
- Moving a session: everyone confirms again, reminders start over, old DM buttons and old pages stop working, the
  new time is sent with new buttons.
- Temporary picks (invites, lobby builder, browsing) are kept per server/round/session/manager, so managers working at
  the same time no longer overwrite each other.
- Session channels: access is given and removed from one list of "who should be here" (invited and not withdrawn,
  managers of that session). Withdrawing, a cancelled invitation or a move removes access unless the person still has
  another reason. Fix Session Channels also repairs old channels. Failures are listed on the session screen and the
  dashboard. Only real managers of that game can be session managers.
- Lobby builder: changes to a published game are a working copy until you publish them (Discard Changes is there);
  checks run before committing; nobody can be in two running trial games at once (across sessions and rounds); voice
  permissions follow substitutions; the match card always shows the committed roster. Lobbies stay manual.
- Privacy: applicants see their own status only (never recommendations, direct placement, observations, draft teams,
  "decision pending"). Fixed: Direct Community Placement could show to the applicant. Results are decided before the
  reveal, so nobody gets two different answers; "decision pending" is a real outcome the managers can resolve later.
  Important edits after review are flagged ("Updated since review") and managers are told. A rank check stops counting
  when the game account changes.
- Publishing teams: every step is saved before anything irreversible happens on Discord. If the bot can't save, it
  stops before revealing anything (or, during the reveal, pauses and resumes). store.flush() no longer fails silently.
- Every applicant action reports success only after it's on disk; failures are rolled back.
- Test mode: test rounds never send real DMs, give roles, ping or move people unless "Real Discord interactions" is
  switched on for that round; test rounds never appear on the website or public API; Clean Up can only touch the test
  round it belongs to.
- Manager dashboard: "Needs your attention" (unreviewed, updated since review, awaiting invite, unanswered invites,
  failed DMs, another-time requests, confirmed but not checked in, no or few trial games, decisions pending, problems).
  Lobby candidates show rank, roles, confirmation/check-in, games played/upcoming and who is playing now; fewest games
  first.
- Background jobs check for cancellation inside long jobs and report failures to the scheduler/health instead of
  swallowing them.
- Wording: "Everyone who applies gets a team" (was "hears back"). Removed again in 1.9.3: no promise of a team.

## Tests
`npm test` runs: simulate.js (inhouse + Studiepoeng regression), tryouts-sim, checkin-sim, reliability-sim,
**web-sim (new)** and the unit tests (61). web-sim runs the website API on a real HTTP server with a fake Discord:
public list, privacy allow-list, sign-in, sessions, CSRF/Origin/CORS, rate limits, validation, membership, applying
and editing across both platforms, shared drafts, concurrent submits, failed disk writes, invitations and moved
sessions, withdraw, results, test rounds, and a 150-applicant round (half web, half Discord) with 3 managers inviting
at the same time. `npm run test:page` (needs Playwright) opens the page in Chromium on desktop and phone sizes in
every state (loading, API down, no rounds, rounds, sign-in, not on Discord, form, My Application).

## Rollback
Upload the 1.8.0 zip again and restart. 1.8.0 ignores the new fields. The website page then shows its "can't load"
fallback with the Discord link; remove the Tryouts menu item if you roll back for longer.
