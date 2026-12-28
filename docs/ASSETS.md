# Pictures the bot can use (2.0.0)

**All banners are made (2.0.1)**, in the website's style, built by `posters/tryouts-spring-2027/source/build-feature-banners.js` in the project files. To change one, edit that script and run it again.

Every panel already works without new pictures. Each feature can get **its own banner**: save the picture in
`assets/banners/` with the exact file name below, upload it to the bot, and restart. If the file is missing, the bot
quietly uses the fallback, so nothing breaks while a banner is being made.

## Rules for every banner

- **Size:** 1600 × 640 px (2.5 : 1), like `assets/recruitment-banner.jpg`. Discord shows it full width.
- **Format:** JPG (or PNG), under 1 MB (Discord attaches it to the message).
- **No dates, times, prices, names or numbers.** Those change; the bot writes them in the text under the banner.
- Club look: dark background #0D0B10, purple #8C007E / pink #E05AD0, Anton for big titles, the purple gamer cat is welcome.
  No copyrighted characters. Keep the important part in the middle 1200 px (phones crop the sides a little).
- English text only, short (one or two words is best, e.g. "INHOUSE").

## The banners

| File name (in assets/banners/) | Where it shows | Fallback today |
|---|---|---|
| `banner-board.jpg` | Board Panel | Club banner |
| `banner-inhouse.jpg` | Inhouse Staff Panel and the inhouse registration panel | Club banner |
| `banner-market.jpg` | Studiepoeng Market | Club banner |
| `banner-aktiv.jpg` | aktivHverdag Panel | Club banner |
| `banner-evolley.jpg` | EVOLLEY game posts (when the game has no picture of its own) | Club banner |
| `banner-support.jpg` | Support panel, top (tickets) | No picture |
| `banner-feedback.jpg` (1600 × 400) | Support panel, anonymous feedback box | No picture |
| `banner-ticket-support.jpg`, `-arkaden`, `-verify`, `-apply`, `-report` (1600 × 360) | Top of the first message in each kind of ticket | No picture |
| `banner-tryouts-staff.jpg` | Tryouts Panel (managers) | Club banner |
| `banner-recruitment.jpg` | Public Team Recruitment panel | `recruitment-banner.jpg` |
| `banner-recruit-lol.jpg` | League preview of the recruitment panel | `recruitment-banner.jpg` |
| `banner-recruit-val.jpg` | Valorant preview | `recruitment-banner.jpg` |
| `banner-recruit-cs2.jpg` | CS2 preview | `recruitment-banner.jpg` |
| `banner-recruit-ow.jpg` | Overwatch preview | `recruitment-banner.jpg` |
| `banner-recruit-deadlock.jpg` | Deadlock preview | `recruitment-banner.jpg` |

The support pictures and the category icons (`assets/emojis/sup_*.png`, uploaded by the bot as its own emojis at start-up)
are built by `build-support-graphics.js` in the same folder. To change an icon, give the file a new name: an emoji that
already exists is not uploaded again.

Board Panel → Bot Health & Panels → Panel Directory lists which banners are in place.

## Existing pictures (unchanged)

`assets/ntnui-banner.jpg` (club banner, 960 × 375), `assets/recruitment-banner.jpg` (1600 × 640),
`assets/match-live.png`, `assets/logo-*.png` (256 × 256), `assets/event-covers/` (800 × 320, tryout-day events).
