# Bot 2.3.0 · Tryout Manager Dashboard overhaul

Kez's 2.3 brief (26 Dec 2026): fix what broke under real use, then rebuild the dashboard around how a round
actually runs. The bot's data stays the only source of truth, Discord keeps working exactly as before, there is no
new database and no frontend framework, and nothing is ever accepted, rejected, ranked or placed automatically.

**Update:** no `npm install`, no `npm run deploy` (no new packages, no changed slash commands).

## 1. What changed

### Critical fixes
| Problem in 2.2 | Fix |
|---|---|
| A half-written note could appear on another round or another applicant | Drafts are kept per round, per applicant, per session and game. |
| A lobby change made just before leaving the game could be lost | Lobbies are saved when you leave the game, switch page or round, and before publishing. |
| Filters carried over from one round to another | Filters are stored per round; switching rounds clears selection, open lobby and picked player. |
| "Export" with zero rows exported everyone | The server refuses an empty list ("There is nobody to export with these filters"). |
| Selected people could be hidden by a filter and still be changed by a bulk action | The bulk bar says "N hidden by filters" with Show them / Unselect hidden. |
| Pressing Esc or ✕ on a confirm dialog could leave the action waiting | Every confirm dialog always settles; Esc, ✕ and Cancel mean "no". |
| A slow answer could overwrite a newer one (and after a restart) | Snapshots carry a change counter and the bot start time; older answers are ignored. |
| A retry after a lost connection could run twice | The same one-time key is reused for 10 minutes. |
| Buttons were clickable while offline or while an action ran | Write buttons are disabled with the reason as a tooltip. |
| "Live" meant both "connected" and "tryout running" | Two chips: Connected / Reconnecting / Offline, and Session live. |
| Voice information came from the wrong session; drag and drop only inside the builder | Voice follows the selected session; drag players onto lobby cards in the overview too. |

### Everything else
- Global: grouped sidebar (Recruitment, Tryouts, Results, Administration), collapsible and off-canvas on phones;
  "Trial Games" renamed **Live Tryouts**; icons instead of emojis; round switcher; account menu with Log out;
  keyboard use (Esc, J/K, arrows, `/`, Ctrl+Z); layouts for phone, tablet, laptop and desktop.
- Overview adapts to the phase; **All games** table for admins.
- Applications: presets, quick filters with counts, separate role 1 / role 2 and current / peak rank filters,
  reviewer and follow-up, reserve, density; the profile drawer (Profile, Tryouts, Evaluations, History) on every page.
- Sessions: names, capacity, calendar, readiness, standby list, copy, move several, Discord links, unanswered with times.
- Live Tryouts control room: players / games / rail, waiting time, away, game staff, voice links, timers, lobby
  suggestion as an optional preview (fewest games and longest wait first; never ranked by skill).
- Evaluations: game workspace for both teams at once, "evaluation completed", managers' differing suggestions side
  by side, observation corrections with history (author or admin).
- Team Formation: League rosters by position, approval, reserve and returning tabs, undo, compare selected teams.
- Announcement: final review, Discord-style preview, saved-text time, publishing blocked while text is unsaved;
  **Onboarding** tab after publishing (accepted, withdrew, membership, roles, captain, league, notes).
- Admin: create or copy rounds (texts only, never applicants), test rounds with fictional applicants, managers,
  Discord setup (admins).
- Code: `app.js` split into `web/manage/js/` modules (see docs/ARCHITECTURE.md). Browser tests in GitHub Actions.

## 2. Screenshots
All with 150 fictional applicants (`bot-updates/screenshots-2.3.0/`): overview, all games, applications, profile
drawer, bulk preview, sessions (list and calendar), Live Tryouts, lobby builder, rotation, evaluations, game
workspace, team formation (with League positions), announcement, round settings, admin, offline, phone.

## 3. Test results (26 Dec 2026)
- `npm test`: every simulation "ERRORS: none", 88 unit tests passed.
- `tests/manage-sim.js` new steps: reviewer / follow-up / reserve with conflicts, suggestions with notes, note
  corrections (author or admin, history kept), standby, away, session name and capacity, game staff, team approval
  (never moves players), onboarding only after publishing, test tools refuse real rounds, empty export refused,
  all-games and setup admin-only, rounds created / copied only for your games (double click → one round), test rounds
  only fictional and cleaned up, snapshot ordering.
- `npm run test:browser` (Chromium): all 10 pages, sidebar / switcher / account menu, drawer with tabs and J/K,
  unsaved note kept, presets, hidden selection, arrow keys, confirm dialogs on Esc and ✕, drag onto a lobby card,
  builder drag / keyboard / undo / save before leaving, League rosters, drawer on Team Formation, game workspace,
  live update from Discord, offline (buttons disabled, reconnects), no sideways scrolling at 390, 1024 and 1280 px,
  applicants see "for Tryout Managers". "ERRORS: none".
- Not tested on the live server and real Discord.

## 4. Known limitations
- Alternative team drafts are shared with all managers of the game (no private drafts).
- No browser push notifications; alerts show in the page.
- Saved views, density and the collapsed sidebar are stored per browser.
- Deleting someone's personal data is still done on Discord (Board Inbox → Recruitment).
- Discord's evaluation form still shows at most 5 criteria.
- The onboarding checklist is for managers; it does not change Discord roles by itself.

## 5. Deployment
1. SparkedHost → File Manager: upload `ntnui-esport-bot-2.3.0-full.zip` to the bot's main folder.
2. Unarchive it (overwrite). bot.env is not in the zip and stays as it is.
3. Restart the bot.
4. Open https://draft.ntnuiesport.com/manage/tryouts/ and press Ctrl+F5 once.

No npm install, no deploy-commands.

## 6. Decisions left
None that change the recruitment process. Everything new only informs; managers still place and decide.
