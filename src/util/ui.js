// The bot's shared look: colours, small text helpers and a card builder, so new screens all look the same.
// Rules (also in docs/ARCHITECTURE.md → "How messages look"):
//   • One embed per screen. Title = emoji + short name in Title Case. Description = the answer first, then details.
//   • Colour says what kind of message it is: info (purple), good (green), warn (yellow), bad (red), quiet (grey),
//     money (gold, Studiepoeng), blue/red for teams.
//   • Small print (how it works, when it expires) goes on a "-# " line at the end, never in the title.
//   • Buttons: the main action is Primary, dangerous ones Danger and always behind a confirmation, "Back" is Secondary.
//   • Times are Discord timestamps (<t:…>) so everyone sees their own time zone.

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { colors } = require('../config');

const tone = {
  info: colors.primary, good: colors.success, warn: colors.warning, bad: colors.danger, quiet: 0x6b7280,
  money: 0xf5c542, blue: 0x3b82f6, red: 0xef4444,
};

/** Discord timestamp. f: t (time), d (date), f (date + time), R (relative). */
const ts = (ms, f = 'f') => (ms ? `<t:${Math.floor(ms / 1000)}:${f}>` : '—');
/** +12 / -5 / 0 */
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);
/** Numbers with a thin space as thousands separator: 12 345 */
const num = (n) => Math.round(Number(n) || 0).toLocaleString('en-US').replace(/,/g, ' ');
/** A small bar: ▰▰▰▱▱ */
const bar = (n, max, len = 10) => { const k = max > 0 ? Math.round((Math.max(0, Math.min(n, max)) / max) * len) : 0; return '▰'.repeat(k) + '▱'.repeat(len - k); };
/** Cut a text to fit (Discord limits), with an ellipsis. */
const fit = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** 🟢 / 🟡 / 🔴 for ok / warn / bad */
const dot = (state) => ({ ok: '🟢', warn: '🟡', bad: '🔴' }[state] ?? '⚪');

/**
 * One screen.
 * @param {{ title: string, kind?: keyof tone, lines?: (string|null|false)[], fields?: {name,value,inline?}[], note?: string, footer?: string }} o
 */
function card({ title, kind = 'info', lines = [], fields = [], note, footer } = {}) {
  const body = lines.filter((x) => x !== null && x !== undefined && x !== false).join('\n');
  const e = new EmbedBuilder().setColor(tone[kind] ?? tone.info).setTitle(fit(title, 256));
  const desc = [body, note ? `-# ${note}` : ''].filter(Boolean).join('\n\n');
  if (desc) e.setDescription(fit(desc, 4096));
  const fl = fields.filter((f) => f && f.value).slice(0, 25).map((f) => ({ name: fit(f.name, 256), value: fit(f.value, 1024), inline: !!f.inline }));
  if (fl.length) e.addFields(fl);
  if (footer) e.setFooter({ text: fit(footer, 2048) });
  return e;
}

/** A row of buttons from [id, label, emoji?, style?, disabled?] lists (max 5). */
function buttons(list) {
  return new ActionRowBuilder().addComponents(list.filter(Boolean).slice(0, 5).map(([id, label, emoji, style = ButtonStyle.Secondary, disabled = false]) => {
    // an address instead of an id makes a link button (opens the website; Discord sends the bot nothing)
    const b = /^https?:\/\//.test(id) ? new ButtonBuilder().setURL(id).setLabel(fit(label, 80)).setStyle(ButtonStyle.Link)
      : new ButtonBuilder().setCustomId(id).setLabel(fit(label, 80)).setStyle(style).setDisabled(!!disabled);
    if (emoji) b.setEmoji(emoji);
    return b;
  }));
}

module.exports = { tone, ts, signed, num, bar, fit, dot, card, buttons, ButtonStyle };
