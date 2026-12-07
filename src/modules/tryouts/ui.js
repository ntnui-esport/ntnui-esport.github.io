// Team Recruitment: small building blocks for forms, menus and replies, so every screen looks and behaves the same.
// Uses the bot's shared look (src/util/ui.js): one embed per screen, colour = kind of message, small print on "-#" lines.

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const { card, buttons, fit, ts } = require('../../util/ui');

const E = MessageFlags.Ephemeral;

function textField(id, label, { hint, value, placeholder, required = true, max = 100, long = false } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(required).setMaxLength(max);
  if (placeholder) input.setPlaceholder(fit(placeholder, 100));
  if (value != null && value !== '') input.setValue(String(value).slice(0, max));
  const l = new LabelBuilder().setLabel(fit(label, 45)).setTextInputComponent(input);
  if (hint) l.setDescription(fit(hint, 100));
  return l;
}
/** A dropdown inside a form. options: [{ label, value, description?, emoji? }] */
function selectField(id, label, options, { hint, selected = [], required = true, min, max = 1 } = {}) {
  const opts = options.slice(0, 25);
  const menu = new StringSelectMenuBuilder().setCustomId(id).setRequired(required)
    .setMinValues(min ?? (required ? 1 : 0)).setMaxValues(Math.min(max, opts.length))
    .addOptions(opts.map((o) => ({ label: fit(o.label, 100), value: String(o.value), description: o.description ? fit(o.description, 100) : undefined, emoji: o.emoji || undefined, default: selected.includes(String(o.value)) })));
  const l = new LabelBuilder().setLabel(fit(label, 45)).setStringSelectMenuComponent(menu);
  if (hint) l.setDescription(fit(hint, 100));
  return l;
}
const modal = (id, title, fields) => new ModalBuilder().setCustomId(id).setTitle(fit(title, 45)).addLabelComponents(...fields.slice(0, 5));

/** Read a form safely. */
const text = (i, id) => { try { return i.fields.getTextInputValue(id)?.trim() ?? ''; } catch { return ''; } };
const picks = (i, id) => { try { return i.fields.getStringSelectValues(id) ?? []; } catch { return []; } };

/** A dropdown row. options: [{ label, value, description?, emoji?, default? }] */
function menu(id, placeholder, options, { min = 1, max = 1, disabled = false } = {}) {
  const opts = options.slice(0, 25);
  if (!opts.length) return null;
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(fit(placeholder, 150))
    .setMinValues(Math.min(min, opts.length)).setMaxValues(Math.max(1, Math.min(max, opts.length))).setDisabled(disabled)
    .addOptions(opts.map((o) => ({ label: fit(o.label, 100), value: fit(String(o.value), 100), description: o.description ? fit(o.description, 100) : undefined, emoji: o.emoji || undefined, default: !!o.default }))));
}
const linkButton = (url, label, emoji) => { const b = new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(fit(label, 80)); if (emoji) b.setEmoji(emoji); return b; };

/** A private screen: one embed + rows (nulls dropped, max 5). */
const screen = (embed, rows = []) => ({ flags: E, embeds: [embed], components: rows.filter(Boolean).slice(0, 5), allowedMentions: { parse: [] } });
/** Show a screen: update the message the button is on, or reply privately when there is nothing to update. */
async function show(i, payload, { fresh = false } = {}) {
  const canUpdate = !fresh && (i.isButton?.() || i.isAnySelectMenu?.() || (i.isModalSubmit?.() && i.isFromMessage?.())) && i.message?.flags?.has?.(MessageFlags.Ephemeral);
  if (i.deferred || i.replied) return i.editReply(payload);
  // (a screen too big for the new message layout would be refused as an update: then it opens as a new private message)
  if (canUpdate) { const { flags, ...rest } = payload; return i.update(rest).catch(() => i.reply(payload)); }
  return i.reply(payload);
}
const note = (title, lines, kind = 'info', n) => card({ title, kind, lines: Array.isArray(lines) ? lines : [lines], note: n });
const say = (i, title, lines, kind = 'info', rows = [], opts) => show(i, screen(note(title, lines, kind), rows), opts);
const sayNew = (i, title, lines, kind = 'info', rows = []) => show(i, screen(note(title, lines, kind), rows), { fresh: true });

module.exports = { E, textField, selectField, modal, text, picks, menu, linkButton, screen, show, say, sayNew, note, card, buttons, fit, ts, ButtonStyle, ActionRowBuilder, ButtonBuilder };
