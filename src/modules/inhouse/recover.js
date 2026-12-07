// ♻️ Getting old matches back from the nightly Discord backups.
//
// Before version 1.1.0 the bot deleted finished matches 30 days after they were played. The wins and losses were
// always kept (they're in the stats), but the match records themselves (teams, roles, map, MVP) were gone, so
// /profile history, Wrapped and season recaps were missing them. Every nightly backup the bot posted in Discord
// holds the last 30 days of matches, so reading those backups brings the records back.
//
// Safe by design:
//   • it only ADDS compact records to matchArchive (marked recovered: true), for match numbers the bot doesn't have;
//   • it never changes stats, ratings or Studiepoeng (those were never lost), and never touches live data;
//   • a safety copy of the data is taken first, and the whole run is in the audit history;
//   • running it again adds nothing new.

const store = require('../../store');
const http = require('../../util/http');
const Core = require('./core');

const FILE_RE = /^ntnui-bot-backup_.*\.json(\.gz)?$/i;

/** All backup files the bot posted in a channel, newest first. */
async function listBackupFiles(client, channel, maxMessages = 3000) {
  const files = [];
  let before;
  for (let seen = 0; seen < maxMessages;) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    const list = batch ? [...batch.values()] : [];
    if (!list.length) break;
    for (const msg of list) {
      if (msg.author?.id && client.user?.id && msg.author.id !== client.user.id) continue; // only the bot's own backups
      for (const a of msg.attachments?.values?.() ?? []) if (FILE_RE.test(a.name ?? '')) files.push({ url: a.url, name: a.name, at: msg.createdTimestamp ?? 0, size: a.size ?? 0 });
    }
    seen += list.length;
    before = list[list.length - 1].id;
    if (list.length < 100) break;
  }
  return files.sort((a, b) => b.at - a.at);
}

/** Read one backup (plain or gzipped JSON, old or new layout) and return this server's inhouse data. */
function inhouseFrom(buf, name, gid) {
  let text = buf;
  if (/\.gz$/i.test(name) || (buf[0] === 0x1f && buf[1] === 0x8b)) text = require('zlib').gunzipSync(buf);
  const json = JSON.parse(text.toString('utf8'));
  return json?.guilds?.[gid]?.inhouse ?? json?.[gid]?.inhouse ?? null;
}

/**
 * Go through every backup in the backup channel and put back the finished matches that are missing.
 * @returns {Promise<{ error?: string, files: number, read: number, failed: number, added: number, ids: number[], oldest: number|null, safety: string|null }>}
 */
async function recoverMatches(client, gid, byUserId, opts = {}) {
  const d = Core.ih(gid);
  const chId = d.backupChannelId ?? d.logChannelId;
  if (!chId) return { error: 'There is no backup channel set (Board Panel → 🩺 Bot Health & Backups → Make a Backup Now picks one).' };
  const ch = await client.channels.fetch(chId).catch(() => null);
  if (!ch?.messages?.fetch) return { error: 'I can\'t read the backup channel. Check that I can see it and read its message history.' };
  const files = await listBackupFiles(client, ch, opts.maxMessages);
  if (!files.length) return { error: `I found no backup files in <#${chId}>.` };

  const have = new Set([...Object.keys(d.matches ?? {}), ...Object.keys(d.matchArchive ?? {})].map(String));
  const found = new Map(); // match id → match (from the newest backup that has it)
  let read = 0; let failed = 0;
  for (const f of files.slice(0, opts.maxFiles ?? 400)) {
    const buf = await http.getBuffer(f.url, { service: 'discord-files', timeoutMs: 60_000, retries: 2 });
    if (!buf) { failed++; continue; }
    let inh;
    try { inh = inhouseFrom(buf, f.name, gid); } catch { failed++; continue; }
    read++;
    for (const m of Object.values(inh?.matches ?? {})) {
      const id = String(m?.id ?? '');
      if (!id || have.has(id) || found.has(id)) continue;
      if (m.status !== 'done' || m.test || !Array.isArray(m.teams) || m.teams.length !== 2 || !m.winner) continue;
      found.set(id, m);
    }
  }

  let safety = null;
  if (found.size) {
    safety = store.snapshot('before-match-recovery');
    d.matchArchive ??= {};
    for (const [id, m] of found) d.matchArchive[id] = { ...Core.archiveRecord(m), recovered: true };
  }
  const ids = [...found.keys()].map(Number).sort((a, b) => a - b);
  const oldest = found.size ? Math.min(...[...found.values()].map((m) => m.endedAt ?? m.createdAt ?? Date.now())) : null;
  Core.audit(gid, byUserId, 'old matches recovered', { after: `${found.size} match${found.size === 1 ? '' : 'es'} from ${read} backup${read === 1 ? '' : 's'}` });
  store.save();
  return { files: files.length, read, failed, added: found.size, ids, oldest, safety };
}

module.exports = { recoverMatches, listBackupFiles, inhouseFrom, FILE_RE };
