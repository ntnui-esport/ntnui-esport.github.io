# Pictures the bot can use (2.0.0)

Every panel already works without new pictures. Each feature can get **its own banner**: save the picture in
`assets/banners/` with the exact file name below, upload it to the bot, and restart. If the file is missing, the bot
quietly uses the fallback, so nothing breaks while a banner is being made.

## Rules for every banner

- **Size:** 1600 × 640 px (2.5 : 1), like `assets/recruitment-banner.jpg`. Discord shows it full width.
- **Format:** PNG or JPG, under 1 MB (Discord attaches it to the message).
- **No dates, times, prices, names or numbers.** Those change; the bot writes them in the text under the banner.
- Club look: dark background #0D0B10, purple #8C007E / pink #E05AD0, Anton for big titles, the purple gamer cat is welcome.
  No copyrighted characters. Keep the important part in the middle 1200 px (phones crop the sides a little).
- English text only, short (one or two words is best, e.g. "INHOUSE").

## The banners

| File name (in assets/banners/) | Where it shows | Fallback today |
|---|---|---|
| `banner-board.png` | Board Panel | Club banner |
| `banner-inhouse.png` | Inhouse Staff Panel and the inhouse registration panel | Club banner |
| `banner-market.png` | Studiepoeng Market | Club banner |
| `banner-aktiv.png` | aktivHverdag Panel | Club banner |
| `banner-evolley.png` | EVOLLEY game posts (when the game has no picture of its own) | Club banner |
| `banner-support.png` | Ticket panel (Support & Membership) | Club banner |
| `banner-tryouts-staff.png` | Tryouts Panel (managers) | Club banner |
| `banner-recruitment.png` | Public Team Recruitment panel | `recruitment-banner.jpg` |
| `banner-recruit-lol.png` | League preview of the recruitment panel | `recruitment-banner.jpg` |
| `banner-recruit-val.png` | Valorant preview | `recruitment-banner.jpg` |
| `banner-recruit-cs2.png` | CS2 preview | `recruitment-banner.jpg` |
| `banner-recruit-ow.png` | Overwatch preview | `recruitment-banner.jpg` |
| `banner-recruit-deadlock.png` | Deadlock preview | `recruitment-banner.jpg` |

Board Panel → Bot Health & Panels → Panel Directory lists which banners are in place.

## Existing pictures (unchanged)

`assets/ntnui-banner.jpg` (club banner, 960 × 375), `assets/recruitment-banner.jpg` (1600 × 640),
`assets/match-live.png`, `assets/logo-*.png` (256 × 256), `assets/event-covers/` (800 × 320, tryout-day events).
