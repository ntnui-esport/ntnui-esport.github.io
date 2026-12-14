# Backups, restoring and rolling back

All of the bot's memory (registrations, matches, stats, Studiepoeng, settings, tickets, events…) is in one file on
the server: `data/db.json`. This page explains how it is protected and how to get old data back.

## What the bot does by itself

| What | Where | Kept |
|---|---|---|
| Safe saving: every save goes to a temporary file, is flushed to disk, then swapped in one step | `data/db.json` | – |
| Quick copy, at most ~10 minutes old | `data/db.backup.json` | 1 |
| Hourly backup (compressed) | `data/backups/hourly/` | last 48 |
| Daily backup (compressed) | `data/backups/daily/` | last 30 |
| Safety copy before every upgrade, restore or manual backup | `data/backups/safety/` | last 20 |
| Nightly backup posted in the staff backup channel (04:00) | Discord | forever |

When the bot starts it checks `db.json`. If it is broken, the broken file is kept as `db.json.corrupt-<time>` and the
newest good backup is loaded instead. Small problems (a negative Studiepoeng balance, someone in a queue twice,
a match counter that is behind) are fixed and listed in the console.

Finished matches are never deleted. After 30 days they move to a compact archive inside the same file, so profiles,
Wrapped and season recaps keep the whole history. Ending a season, or resetting one game's leaderboard, keeps a full
copy of everyone's stats.

## Restore a backup from Discord (easiest)

You need **Manage Server**.

1. Board panel → **🩺 Bot Health & Backups** → **Make a Backup Now**.
2. Under the answer, press **🗂️ Backups & Restore**.
3. Pick the backup from the list and press **Yes, restore on the next start**.
4. Right away: SparkedHost → your server → **Console** → **Restart**.

Before putting the backup back, the bot saves the data as it was in `data/backups/safety/` (name ends in
`before-restore`). So a restore can be undone by restoring that safety copy the same way.
Changed your mind before restarting? Open Backups & Restore again and press **Cancel the restore**.

## Restore a backup that was posted in Discord

1. Download the file from the staff backup channel (`ntnui-bot-backup_….json` or `.json.gz`).
2. SparkedHost → **File Manager** → open `data/backups/safety/` (create the folders if they're missing) → **Upload** the file.
3. Then follow "Restore a backup from Discord" above: the file shows up in the list.

## Recovery mode (1.8.0)

If `db.json` can't be read **and** no backup can be read either, the bot does **not** start with an empty database
(that would quietly replace everyone's data the next time it saves). Instead it starts in **recovery mode**:

- Its status says *Maintenance: data recovery needed*; every button and command answers "under maintenance", and
  people with Manage Server see the steps below.
- Nothing is written to disk. The unreadable file is kept as `data/db.json.corrupt-…`.

**To fix:**
1. SparkedHost → **Stop**.
2. File Manager → `data/backups/safety/`: upload the newest nightly backup file from Discord (`ntnui-bot-backup_….json`
   or `.json.gz`, no need to rename it). Or upload any good backup you have.
3. **Start**. The bot picks the newest readable backup by itself and the console says which one.

The same happens if a data upgrade (migration) fails after an update: `db.json` stays exactly as it was. Roll back the
update (below) and tell whoever maintains the bot.

Note: the nightly backups posted in Discord leave out recruitment applications and Team Check-In notes (privacy, see
`docs/PRIVACY.md`). Everything else is in them. The backups on the server (`data/backups/`) have everything.

## Checks the bot does by itself (1.8.0)

- Every backup is **read back** after it's written. A backup that can't be read shows red in Bot Health and the board
  gets an alert.
- At start-up the data is checked (inhouse, recruitment, check-in). Counters that fell behind are moved forward so no
  id is ever handed out twice. **Records are never deleted or rewritten automatically**: anything else is listed in
  Bot Health and sent to the board as an alert.
- If saving keeps failing for 5 minutes (disk full?), the board gets an alert.

## If the bot won't start at all

1. SparkedHost → **Stop**.
2. File Manager → `data/`. Rename `db.json` to `db.json.old` (don't delete it).
3. **Start**. With no `db.json`, the bot loads the newest good backup by itself (`db.backup.json`, then the
   newest file in `data/backups/`). The console says which one it used.

To start from one specific backup instead, upload an uncompressed backup (`.json`) to `data/` and name it `db.json`
before pressing Start.

## Rolling back a bot update

Every update comes as a zip. To go back to the previous version:

1. SparkedHost → **Stop**.
2. File Manager: upload the previous zip, **Unarchive** it over the current files (your `data/` folder and `bot.env` are
   never in a zip, so they stay as they are).
3. **Start**.

The data file has a layout version (`meta.schemaVersion`). An older bot can still read a newer file; it prints a
warning but loads it. Upgrades only ever add things, and a safety copy is taken before each one.

## Getting old matches back from the Discord backups

Before version 1.1.0 the bot deleted match records 30 days after they were played (wins and losses were always kept).
Inhouse Staff Panel → ⚙️ Settings → 🌙 Season & Offseason → **Recover Old Matches** reads
every nightly backup the bot posted in the backup channel and adds the missing matches back. It only adds, never
changes stats or Studiepoeng, takes a safety copy first, and can be run again safely. Keep the old backup messages
in the channel: they are the only copy of those matches.

## Keep backups private

Backups contain everyone's registrations. Keep the backup channel staff-only, never post backups elsewhere, and never
put `data/` or `bot.env` in GitHub (both are in `.gitignore`).
