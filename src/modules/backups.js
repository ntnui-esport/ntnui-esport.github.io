// ─── 💾 Backups: see them and put one back ───────────────────
// The bot keeps compressed backups on the server by itself (data/backups/: every hour, every day,
// and before upgrades/restores — see src/store.js and docs/BACKUPS.md).
// This module adds the Discord side, reached from "💾 Make a Backup Now" in the board panel:
//   • 🗂️ Backups & Restore → status + a list of the latest backups
//   • pick one → confirm → it is put back the next time the bot starts (after a safety copy)
// Restoring is only for people with Manage Server: it rolls everyone's data back.

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, EmbedBuilder, MessageFlags, PermissionFlagsBits: PF } = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { fail } = require('../util/embeds');

const canRestore = (i) => { try { return !!(i.member?.permissions?.has?.(PF.ManageGuild) || i.member?.permissions?.has?.(PF.Administrator)); } catch { return false; } };
const ts = (ms, f = 'f') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const KIND = { hourly: 'Hourly', daily: 'Daily', safety: 'Safety copy' };

/** The button under "Backup posted" that opens the backup list. */
function controls() {
  return new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('bk:list').setLabel('Backups & Restore').setEmoji('🗂️').setStyle(ButtonStyle.Secondary));
}

function listMessage() {
  const s = store.status();
  const list = store.listBackups().slice(0, 25);
  const lines = [
    `**Last save:** ${s.lastSaveAt ? ts(s.lastSaveAt, 'R') : 'not yet since the start'}${s.lastSaveError ? ` · ⚠️ last save failed: ${String(s.lastSaveError.message).slice(0, 120)}` : ''}`,
    `**Data file:** ${size(s.size)} · layout v${s.schemaVersion}${s.problems?.length ? ` · ${s.problems.length} small problem(s) fixed at start-up` : ''}`,
    `**Backups on the server:** ${s.backups.count} (${size(s.backups.bytes)})${s.backups.newest ? ` · newest ${ts(s.backups.newest.at, 'R')}` : ''}`,
    '-# One every hour (last 48 kept), one every day (last 30 kept), and a safety copy before every upgrade or restore.',
  ];
  if (s.restored) lines.push(`\n♻️ The last start-up put back **${s.restored.id}** ${ts(s.restored.at, 'R')}.`);
  if (s.pendingRestore) lines.push(`\n⏳ **Waiting for a restart:** ${s.pendingRestore.id} will be put back when the bot restarts.`);
  const rows = [];
  if (list.length) {
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('bk:pick').setPlaceholder('Restore a backup…')
      .addOptions(list.map((b) => ({ label: `${new Date(b.at).toLocaleString('en-GB', { timeZone: process.env.TIMEZONE || 'Europe/Oslo', dateStyle: 'medium', timeStyle: 'short' })} · ${KIND[b.kind]}`.slice(0, 100), description: `${size(b.size)} · ${b.name}`.slice(0, 100), value: b.id.slice(0, 100) })))));
  }
  if (s.pendingRestore) rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('bk:cancel').setLabel('Cancel the restore').setStyle(ButtonStyle.Secondary)));
  return {
    embeds: [new EmbedBuilder().setColor(colors.primary).setTitle('🗂️ Backups & Restore').setDescription(lines.join('\n') + (list.length ? '' : '\n\nNo backups yet — the first one is made at the next save.'))],
    components: rows, flags: MessageFlags.Ephemeral,
  };
}

async function onButton(i) {
  const [, action, ...rest] = i.customId.split(':');
  if (!canRestore(i)) return fail(i, 'Only people with **Manage Server** can see and restore backups.');
  if (action === 'list') return i.reply(listMessage());
  if (action === 'pick') {
    const id = i.values?.[0];
    const b = store.listBackups().find((x) => x.id === id);
    if (!b) return fail(i, 'That backup doesn\'t exist anymore.');
    return i.update({
      embeds: [new EmbedBuilder().setColor(colors.warning).setTitle('♻️ Restore this backup?')
        .setDescription(`**${KIND[b.kind]}** from ${ts(b.at)} (${ts(b.at, 'R')})\n\n` +
          'Everything goes back to how it was then: registrations, matches, stats, Studiepoeng, settings — **for everyone**.\n' +
          'A safety copy of the data as it is right before the restore is kept, so this can be undone the same way.\n\n' +
          'The backup is put back **the next time the bot starts**. Restart it in SparkedHost right after confirming: anything that happens in between is lost.')],
      components: [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`bk:go:${b.id}`).setLabel('Yes, restore on the next start').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('bk:list2').setLabel('Back').setStyle(ButtonStyle.Secondary),
      )],
    });
  }
  if (action === 'list2') { const { flags, ...m } = listMessage(); return i.update(m); }
  if (action === 'go') {
    const id = rest.join(':');
    const r = store.requestRestore(id);
    if (r.error) return fail(i, r.error);
    console.warn(`[backups] ${i.user.tag ?? i.user.id} asked to restore ${id} on the next start`);
    try { require('./inhouse')._.audit(i.guildId, i.user.id, 'backup restore requested', { after: id }); store.save(); } catch { /* */ }
    try { require('./inhouse')._.log(i.client, i.guildId, `♻️ <@${i.user.id}> asked to restore the backup **${id}**. It's put back the next time the bot starts.`); } catch { /* no log channel */ }
    return i.update({
      embeds: [new EmbedBuilder().setColor(colors.success).setTitle('♻️ Restore ready')
        .setDescription(`**${id}** will be put back when the bot restarts.${r.redacted ? '\n\n⚠️ This is a nightly copy from Discord: recruitment applications, check-in notes and who sent anonymous feedback (also blocked senders) are not in it (they were left out for privacy). Everything else is.' : ''}\n\n**Now:** SparkedHost → your server → **Console** → **Restart**.\n-# Changed your mind? Open Backups & Restore again and press **Cancel the restore** before restarting.`)],
      components: [],
    });
  }
  if (action === 'cancel') {
    store.cancelRestore();
    const { flags, ...m } = listMessage();
    return i.update(m);
  }
  return fail(i, 'Unknown action.');
}

module.exports = { name: 'backups', commands: [], commandNames: [], prefix: 'bk', onButton, controls, listMessage };
