# Recruitment API (website ↔ bot)

The Tryouts page on ntnuiesport.com talks to the bot through this API. It runs **inside the bot**, on the same web
server as the draft website (`src/modules/inhouse/draftweb.js`), reachable through the Cloudflare tunnel (for example
`https://draft.ntnuiesport.com`). Code: `src/modules/tryouts/web/` (api.js routes, auth.js sign-in, views.js what may
be shown). There is no second database: every read comes from the bot's recruitment data and every change goes through
the same shared code Discord uses (`tryouts/service.js` → `tryouts/lifecycle.js` → `store.persist()`).

Base: `<RECRUIT_PUBLIC_URL>/api/recruit/v1`. All answers are JSON. Errors look like
`{ "error": "plain sentence for the person", "code": "invalid|closed|stale|busy|not_found|forbidden|signin|persist|unavailable" }`.

| Status | Meaning |
|---|---|
| 400 | Invalid input (the `error` says what; form steps answer 200 with `stepError` instead, see below) |
| 401 | Not signed in / session expired (`signIn: true`) |
| 403 | Wrong site (Origin), missing/wrong CSRF token (`reload: true`), or not on the Discord server (`join: <invite>`) |
| 404 | Unknown round, or a round this person may not see (test and draft rounds) |
| 409 | Not allowed any more: round closed/finished, invitation no longer open, old button after a session moved (`stale`), busy |
| 413 | Request body over 20 KB |
| 429 | Too many requests |
| 503 | Couldn't save to disk (nothing changed, try again) or Discord can't be reached to check membership |

## Public (no sign-in)

| Request | Answer |
|---|---|
| `GET /public` | `{ rounds[], faq[], tracks[], invite, signIn, now }`. Rounds: running, non-test, non-draft only, with `status` upcoming · open · closed · announced, dates (ms), sessions still ahead, tracks, requirements. Cached 30 s. |
| `GET /rounds/:cid/form` | `{ round, form }`: the fields, ranks, roles, tracks, days, commitment choices and open sessions for that round's game (from `tryouts/games.js`, the same as the Discord forms). |

## Sign-in (Discord OAuth2, scope `identify`)

| Request | |
|---|---|
| `GET /auth/login?return=<page url>` | Redirects to Discord. Sets a 10-minute `ntr_o` cookie bound to the random single-use `state`. `return` must be on an allowed origin (no open redirects). |
| `GET /auth/callback` | Discord comes back here. Checks state + cookie, swaps the code for a token server-to-server (the client secret never leaves the bot), reads the user id, throws the token away, sets the `ntr_s` session cookie (HttpOnly, Secure, SameSite=Lax, 7 days, HMAC-signed) and returns to the page. Errors go back to the page as `#signin-error=cancelled|expired|failed|discord-down`. |
| `POST /auth/logout` | Clears the session cookie. |

## The signed-in applicant (own data only)

| Request | Body | |
|---|---|---|
| `GET /me` | | `{ signedIn, user, membership (member · not_member · unknown), csrf, manager, invite, rounds[] }`. Each round: `{ round, application, draft, invites[], updates[], can{} }` built by `views.applicantView` from an allow-list. |
| `POST /rounds/:cid/start` | `{}` | Start (or continue) an application draft (prefilled from an inhouse registration). |
| `PUT /rounds/:cid/steps/:n` | `{ input }` | Save step 1 (`account{}`, `current`, `peak`), 2 (`track`, `primary`, `secondary`, `experience`) or 3 (`days[]`, `commitment`, `sessionAvail[]`, `extra`). Answers 200 with `stepError` when the answers don't pass the game's rules; the draft keeps what was typed. |
| `DELETE /rounds/:cid/draft` | | Throw away the unfinished application or edit. |
| `POST /rounds/:cid/submit` | `{}` | Submit (or save an edit). 400 with `step` if a step is missing. Success only after it's on disk. |
| `POST /rounds/:cid/edit` | `{}` | Open an edit of the submitted application (a draft copy). |
| `POST /rounds/:cid/availability` | step 3 fields | Update availability after submitting (also after applications close). |
| `POST /rounds/:cid/withdraw` | `{}` | Withdraw: invitations end, session channel access is removed, managers are told. |
| `POST /rounds/:cid/invites/:sid/confirm` | `{ ver }` | Confirm a tryout session. `ver` = the invitation's `ver` from `/me`; an older one answers 409 `stale`. |
| `POST /rounds/:cid/invites/:sid/reschedule` | `{ ver, note, canAttend[] }` | Tell the managers you can't make it ("Can't Make It"; `canAttend` optional). |
| `POST /rounds/:cid/contact` | `{ message }` | Message the Tryout Managers (max 5 per 10 minutes). |

Every change needs: the session cookie, `X-CSRF-Token` (from `/me`), an allowed `Origin`, `Content-Type:
application/json`, and the person must be on the Discord server (checked by the bot, cached 60 s / 15 s for non-members).

## Never in any answer
Notes and observations, recommendations, the direct Community mark, "decision pending" before the announcement, draft
teams, rank checks, manager history, test rounds (except a marked preview for that game's managers), anyone else's data,
Discord tokens or secrets. `tests/web-sim.js` checks this.

## Limits
600 requests/min per address overall, 120/min for `/public` and `/me`, 300 writes/min per address (shared
student networks), 40 writes/min per person, 20 sign-ins/min per address.

## Files
`GET /recruit/` the stand-alone Tryouts page (works even when a browser blocks the cookie on ntnuiesport.com) ·
`GET /recruit/app.js` the page script the website loads (versioned with the bot, cached 5 minutes).

## Manager API (2.2.0, the Tryout Manager Dashboard)

Page: `GET /manage/tryouts/` (+ `js/*.js`, `app.css`, strict CSP, no inline scripts). Base: `<RECRUIT_PUBLIC_URL>/api/manage/v1`.
Same sign-in and `ntr_s` cookie as above (`/api/recruit/v1/auth/login?return=<dashboard url>`). Every request checks,
on the server, that the person is still on the Discord server and has a manager role (cached briefly); a manager only
gets rounds of the games they manage. Admins (Recruitment Admin role or board role) get all rounds.

| Request | |
|---|---|
| `GET /me` | `{ signedIn, manager, user, admin, games[], rounds[], csrf, expiresAt, version, discord }` (403 `forbidden` for non-managers). |
| `GET /sync?since=<n>` | Long poll (25 s): answers as soon as the bot's data changes, with the new change number. |
| `GET /rounds/:cid[?have=<rev>]` | Snapshot of the round (applications, sessions, games, teams, activity) with `rev`; `{ same: true }` when `have` is current. |
| `GET /apps/:uid?c=<cid>` | One applicant: application, invitations, tryout timeline, notes, evaluations. |
| `GET /sessions/:sid/voice?c=<cid>` | Who is in which voice channel right now. |
| `GET /announcement?c=<cid>` | Publication workspace (admins). |
| `GET /managers?c=<cid>` · `GET /resources` | Manager list for a session · existing categories/channels/roles to link (admins). |
| `GET /export.csv?c=<cid>&t=<csrf>[&internal=1]` | Spreadsheet; `internal=1` (observations) is admin-only and logged. |
| `POST /rounds/:cid/action?op=<op>` | `{ ...fields, rev? }` → `{ ok, ... , rev }` or `{ error, code }`. |

Ops: `app.set app.note app.eval app.closePending handover bulk.preview bulk.run session.create session.edit
session.cancel session.start session.repair session.end session.managers session.invite session.uninvite session.remind
session.checkin session.checkinWaiting session.move game.new game.roster game.discard game.publish game.voice
game.finish game.cancel game.time team.create team.edit team.delete team.place team.member team.text` and, admins only,
`team.link pub.preflight pub.publish pub.resume pub.stop pub.dismiss round.edit round.applications settings.criteria`.

### Added in 2.3.0

| Request | |
|---|---|
| `GET /manage/tryouts/js/<file>.js` · `GET /manage/tryouts/assets/<name>` | The page is split into classic scripts (listed in `index.html`, ETag + 304). Game and LoL role icons. Only listed files are served. |
| `GET /overview` | Admins only: every round of every game (`crossOverview`). |
| `GET /admin` · `GET /admin/resources` | Admin area: rounds the person may manage; `setup` and `managers` only for admins. Roles and channels to pick (admins). |
| `POST /admin/action?op=<op>` | `round.create round.copy test.create test.clean` (managers, for their own games) and `setup.set` (admins). Same CSRF / Origin / Idempotency-Key rules. |
| `GET /rounds/:cid` | Now also `seq` (change counter) and `boot` (bot start time): the page ignores an answer older than the one it shows. |
| `GET /export.csv?...&pick=list&uids=` | An empty `uids` list answers 400 ("There is nobody to export with these filters"); it never falls back to everyone. |

New round ops: `app.noteEdit` (author or admin; evaluations can't be edited; the old text is kept in `edits`),
`session.standby session.away game.staff team.approve team.onboard` (onboarding only after the announcement) and
`test.tools` (test rounds only). `app.set` also takes `reviewer`, `followUp`, `reserve` and `evalDone`; `app.note` takes
`rec` (a suggestion stored with the note). `session.create/edit` take `name` and `capacity`. None of them place, rank or
reject anyone.

Every change needs `X-CSRF-Token`, an allowed `Origin`, JSON, and should send `Idempotency-Key` (a retry with the same
key gets the first answer, nothing runs twice). Stale `rev` → 409 `conflict` with the current data. Limits: 900
requests/min per address, 240 changes/min and 400 reads/min per manager. Body over 20 KB → 413.
