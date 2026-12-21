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
  if (options.length > 25) { try { module.exports.onOverflow(id, options.length); } catch { /* */ } } // a bug: use pagedMenu
  const opts = options.slice(0, 25);
  if (!opts.length) return null;
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(fit(placeholder, 150))
    .setMinValues(Math.min(min, opts.length)).setMaxValues(Math.max(1, Math.min(max, opts.length))).setDisabled(disabled)
    .addOptions(opts.map((o) => ({ label: fit(o.label, 100), value: fit(String(o.value), 100), description: o.description ? fit(o.description, 100) : undefined, emoji: o.emoji || undefined, default: !!o.default }))));
}
// ── Long lists (Discord shows at most 25 entries in one dropdown) ──
// pagedMenu shows 23 entries per page plus "◀ Previous" / "▶ More" entries inside the same dropdown, so a screen never
// needs an extra row and nobody is silently left out. Which page someone is on is remembered per person and dropdown.
const PAGE_NAV = '__pg:';
const PER_PAGE = 23;
const pageState = new Map(); // `${userId}|${customId}` → page
const pageKey = (i, id) => `${i?.user?.id ?? '?'}|${id}`;
function pageOf(i, id, total) {
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  return Math.max(0, Math.min(pageState.get(pageKey(i, id)) ?? 0, pages - 1));
}
/** The options on the page this person is looking at (all of them when they fit in one dropdown). */
function onPage(i, id, options) {
  if (options.length <= 25) return options;
  const p = pageOf(i, id, options.length);
  return options.slice(p * PER_PAGE, (p + 1) * PER_PAGE);
}
/** Like menu(), but with pages when there are more than 25 options. Pass the interaction so the page is per person. */
function pagedMenu(i, id, placeholder, options, opts = {}) {
  if (options.length <= 25) return menu(id, placeholder, options, opts);
  const pages = Math.ceil(options.length / PER_PAGE);
  const p = pageOf(i, id, options.length);
  const shown = onPage(i, id, options);
  const nav = [];
  if (p > 0) nav.push({ label: `◀ Previous page (${p}/${pages})`, value: `${PAGE_NAV}${p - 1}`, emoji: '◀️', description: 'Shows the previous entries' });
  if (p < pages - 1) nav.push({ label: `▶ More… (page ${p + 2}/${pages})`, value: `${PAGE_NAV}${p + 1}`, emoji: '▶️', description: `${options.length - (p + 1) * PER_PAGE} more not shown on this page` });
  return menu(id, fit(`${placeholder} · page ${p + 1}/${pages} (${options.length})`, 150), [...shown, ...nav], { ...opts, min: 0, max: Math.min(opts.max ?? 1, shown.length) });
}
/** A page entry was picked: remember the new page. Returns true when the pick was (only) a page turn. */
function turnPage(i) {
  const v = (i.values ?? []).find((x) => String(x).startsWith(PAGE_NAV));
  if (v === undefined) return false;
  pageState.set(pageKey(i, i.customId), Math.max(0, Number(String(v).slice(PAGE_NAV.length)) || 0));
  if (pageState.size > 5000) pageState.delete(pageState.keys().next().value);
  return true;
}
/** The real picks (page entries removed). */
const picked = (i) => (i.values ?? []).filter((x) => !String(x).startsWith(PAGE_NAV));
/**
 * For dropdowns that hold a whole selection (e.g. "who is here"): the new full selection, changing only the people
 * on the page that was shown. Everyone on other pages keeps their state.
 */
function mergePicks(i, id, options, before) {
  const shown = new Set(onPage(i, id, options).map((o) => String(o.value)));
  const now = new Set(picked(i).map(String));
  return [...new Set([...before.map(String).filter((v) => !shown.has(v)), ...[...now].filter((v) => shown.has(v))])];
}
/**
 * Names joined with commas, never silently cut: when they don't fit in `max` characters the end says exactly how many
 * more there are ("… and 37 more"). (2.1: replaces fit(names.join(), n), which cut lists mid-name without saying so.)
 */
function nameList(names, max = 1500, { more = (n) => `… and **${n} more**` } = {}) {
  const out = [];
  let len = 0;
  for (let k = 0; k < names.length; k++) {
    const piece = String(names[k] ?? '');
    const tail = more(names.length - k).length + 2;
    if (len + piece.length + 2 + (k < names.length - 1 ? tail : 0) > max) return `${out.join(', ')}${out.length ? ' ' : ''}${more(names.length - k)}`;
    out.push(piece);
    len += piece.length + 2;
  }
  return out.join(', ');
}
/** Lines for a list, with an explicit "+ N more" line when not all fit (never silently cut). */
function capLines(lines, maxLines, moreText = (n) => `-# … and ${n} more not shown here.`) {
  return lines.length <= maxLines ? lines : [...lines.slice(0, maxLines), moreText(lines.length - maxLines)];
}
/**
 * A link to the web Manager Dashboard (2.2) for a button row, e.g. dash('c3/applications/123'): ['https://…', label, '🌐'].
 * null when the website isn't set up (RECRUIT_PUBLIC_URL), so the button simply isn't shown.
 */
function dash(hash, label = 'Open in Dashboard') {
  let url = null;
  try { url = require('./web/manage-api').dashboardUrl(hash); } catch { /* web part not loaded */ }
  return url ? [url, label, '🌐'] : null;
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

module.exports = { dash, onOverflow: (id, n) => console.error(`[ui] BUG: dropdown ${id.split(':').slice(0, 2).join(':')} got ${n} options, only 25 are shown (use pagedMenu)`), nameList, capLines, E, PAGE_NAV, PER_PAGE, pagedMenu, turnPage, picked, onPage, mergePicks, textField, selectField, modal, text, picks, menu, linkButton, screen, show, say, sayNew, note, card, buttons, fit, ts, ButtonStyle, ActionRowBuilder, ButtonBuilder };
