# Tryouts on the website: setup, how it fits together, recovery

## How it fits together

```
ntnuiesport.com/tryouts/  (WordPress page, file 14-tryouts.html: a hero + <div id="ntr-app"> + one <script>)
        │  loads https://draft.ntnuiesport.com/recruit/app.js and calls /api/recruit/v1/…  (cookies, CORS)
        ▼
Cloudflare tunnel (draft.ntnuiesport.com) ──► the bot on SparkedHost: draftweb.js web server
        └─ tryouts/web/api.js ─► views.js (what may be shown) · service.js + lifecycle.js (the same rules as Discord)
                                  └─ store.js (the bot's JSON data: the only source of truth)
```

- One source of truth: the bot's data. The website never stores anything itself; Discord and the website are two
  screens on the same applications, drafts, invitations and results.
- The home banner (1-home.html) and the Teams section (3-teams.html) read `GET /api/recruit/v1/public` and only show
  themselves while a round is running. No dates are typed into the website any more.
- If the bot is offline, the Tryouts page shows "can't load right now" with a Discord link after 8 seconds, and the
  banner/section stay hidden. Applying on Discord always works.
- Cookies: `draft.ntnuiesport.com` and `ntnuiesport.com` are the same site, so the sign-in cookie works on the website.
  If a browser still blocks it, the page links to the same page on the bot server (`/recruit/`).

## Setup (once)

1. **Named Cloudflare tunnel.** The website needs a fixed https address. Check that `DRAFT_PUBLIC_URL` in bot.env is
   `https://draft.ntnuiesport.com` and `CLOUDFLARE_TUNNEL_TOKEN` is set (a quick tunnel `*.trycloudflare.com` changes
   address on every restart and won't work). If you use another address, change `https://draft.ntnuiesport.com` in
   14-tryouts.html (2 places), 1-home.html (1) and 3-teams.html (1).
2. **Discord Developer Portal** → your bot's application → **OAuth2**:
   - Redirects → **Add Redirect** → `https://draft.ntnuiesport.com/api/recruit/v1/auth/callback` → Save.
   - Copy the **Client Secret** (Reset Secret if you never saw it) and paste it into bot.env yourself as
     `DISCORD_CLIENT_SECRET=…`. Never send it to anyone.
3. **bot.env** (SparkedHost → Files → bot.env), add:
   ```
   DISCORD_CLIENT_SECRET=<from step 2>
   RECRUIT_SESSION_SECRET=<any long random text, e.g. 40 random letters>
   ```
   Optional: `RECRUIT_PUBLIC_URL` (defaults to DRAFT_PUBLIC_URL), `RECRUIT_SITE_URL` (default
   https://ntnuiesport.com/tryouts/), `RECRUIT_ALLOWED_ORIGINS` (extra sites, comma separated), `RECRUIT_GUILD_ID`
   (defaults to GUILD_ID), `RECRUIT_DISCORD_INVITE`. CLIENT_ID and GUILD_ID are already there.
   Without DISCORD_CLIENT_SECRET the page still shows rounds and dates, and says "apply on Discord".
4. **WordPress**: Pages → Add New → title "Tryouts", slug `tryouts` → Elementor: Full Width container (padding 0), one
   HTML widget, paste 14-tryouts.html → Page Layout "Elementor Full Width", Hide Title on → Publish.
   Add it to the menu (Appearance → Menus, or the Elementor header) as "Tryouts".
   Re-paste 1-home.html, 3-teams.html and 11-membership.html. Publish, then purge LiteSpeed (◇ → Purge All).

## Manager Dashboard (2.2.0)
The managers' dashboard lives on the bot server itself: `https://draft.ntnuiesport.com/manage/tryouts/`. It uses the
same Discord sign-in and the same redirect as above, so there is nothing extra to set up in the Developer Portal or
WordPress. Make sure `RECRUIT_PUBLIC_URL` (or `DRAFT_PUBLIC_URL`) is `https://draft.ntnuiesport.com` so the 🌐 buttons
in Discord point there. Guide: docs/MANAGER-DASHBOARD.md.

## Checking it works
Open `https://draft.ntnuiesport.com/api/recruit/v1/public` — you should see `{"rounds":[…` with your open rounds.
Then open ntnuiesport.com/tryouts/, sign in, and check My Application. A test round (Tryouts Panel → Test Mode) is
visible only to that game's managers, marked TEST.

## Recovery
- Page says "can't load": the bot or the tunnel is down. Restart the bot on SparkedHost; check the console for
  `[draftweb] draft website running` and the tunnel line.
- "Sign-in isn't set up": DISCORD_CLIENT_SECRET or the public URL is missing in bot.env.
- Sign-in comes back with "expired": the redirect URL in the Developer Portal doesn't match exactly, or the sign-in
  took more than 10 minutes.
- Everyone signed out after a restart: RECRUIT_SESSION_SECRET is empty (sessions then use a key derived from the bot
  token, which only changes if the token does).
- "Couldn't be saved": the bot couldn't write its data file (disk full / read-only recovery mode). Nothing was half
  saved; fix the disk (see docs/BACKUPS.md), then people simply try again.
