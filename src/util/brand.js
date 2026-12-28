// NTNUI E-Sport branding for EVERY embed the bot sends or edits.
//
// • Footer gets the logo icon (and "NTNUI E-Sport" if it has no text).
// • Bigger embeds (with fields or longer text) get the logo as a thumbnail.
// • Panels can show the wide banner by using .setImage(BANNER).
//
// The images are uploaded together with each message (attachment://…), so they
// never expire. This hooks into discord.js once, so no other file has to care.

const fs = require('fs');
const path = require('path');
const { MessagePayload, MessageManager, Message, MessageFlags } = require('discord.js');
const { colors } = require('../config');

const ASSETS = path.join(__dirname, '..', '..', 'assets');
const FILES = {
  'ntnui-logo.png': path.join(ASSETS, 'ntnui-logo.png'),
  'ntnui-banner.jpg': path.join(ASSETS, 'ntnui-banner.jpg'),
  'recruitment-banner.jpg': path.join(ASSETS, 'recruitment-banner.jpg'),
  'match-live.png': path.join(ASSETS, 'match-live.png'),
  'logo-lol.png': path.join(ASSETS, 'logo-lol.png'),
  'logo-ow.png': path.join(ASSETS, 'logo-ow.png'),
  'logo-val.png': path.join(ASSETS, 'logo-val.png'),
};
// Optional feature banners (2.0): drop a picture called banner-<kind>.png (or .jpg) into assets/banners/ and that
// panel uses it. Missing pictures never break anything: the panel falls back to the club banner.
// The kinds and their sizes are listed in docs/ASSETS.md.
const BANNER_KINDS = ['board', 'inhouse', 'market', 'aktiv', 'evolley', 'support', 'recruitment', 'recruit-lol', 'recruit-val', 'recruit-cs2', 'recruit-ow', 'recruit-deadlock', 'tryouts-staff',
  'feedback', 'ticket-support', 'ticket-arkaden', 'ticket-verify', 'ticket-apply', 'ticket-report'];
const BANNER_DIR = path.join(ASSETS, 'banners');
for (const kind of BANNER_KINDS) {
  for (const ext of ['png', 'jpg']) {
    const p = path.join(BANNER_DIR, `banner-${kind}.${ext}`);
    if (fs.existsSync(p)) { FILES[`banner-${kind}.${ext}`] = p; break; }
  }
}
const LOGO = 'attachment://ntnui-logo.png';
const BANNER = 'attachment://ntnui-banner.jpg';
const LIVE_BANNER = 'attachment://match-live.png';
const FOOTER = 'NTNUI E-Sport';

const available = Object.fromEntries(Object.entries(FILES).map(([n, p]) => [n, fs.existsSync(p) ? fs.readFileSync(p) : null]));

// An embed copied from an old message contains Discord CDN links to our files — turn them back into attachments.
function normalize(url) {
  if (typeof url !== 'string') return url;
  for (const name of Object.keys(FILES)) if (url.includes(`/${name}`) && !url.startsWith('attachment://')) return `attachment://${name}`;
  return url;
}

function brandEmbed(e) {
  if (!e || typeof e !== 'object') return e;
  // "attachment://plain" thumbnail = leave this embed un-branded (no logo squeezing side-by-side columns, no extra footer)
  // "attachment://plain-logo" = logo in the corner, but no extra footer
  if (e.thumbnail?.url === 'attachment://plain-logo') {
    if (available['ntnui-logo.png']) e.thumbnail.url = LOGO; else delete e.thumbnail;
    if (e.color == null) e.color = colors.primary;
    if (e.footer && !e.footer.icon_url && available['ntnui-logo.png']) e.footer.icon_url = LOGO;
    return e;
  }
  if (e.thumbnail?.url === 'attachment://plain') {
    delete e.thumbnail;
    if (e.color == null) e.color = colors.primary;
    if (e.footer && !e.footer.icon_url && available['ntnui-logo.png']) e.footer.icon_url = LOGO;
    return e;
  }
  if (e.thumbnail?.url) e.thumbnail.url = normalize(e.thumbnail.url);
  if (e.image?.url) e.image.url = normalize(e.image.url);
  if (e.footer?.icon_url) e.footer.icon_url = normalize(e.footer.icon_url);
  if (e.author?.icon_url) e.author.icon_url = normalize(e.author.icon_url);

  if (e.color == null) e.color = colors.primary;
  if (available['ntnui-logo.png']) {
    const big = (e.fields?.length ?? 0) > 0 || (e.description?.length ?? 0) > 140;
    if (!e.footer) { if (big || e.image) e.footer = { text: FOOTER, icon_url: LOGO }; } // small confirmations stay clean
    else if (!e.footer.icon_url) e.footer.icon_url = LOGO;
    if (!e.thumbnail && big && e.image?.url !== BANNER) e.thumbnail = { url: LOGO };
  }
  if (e.image?.url === BANNER && !available['ntnui-banner.jpg']) delete e.image;
  return e;
}

function referencedFiles(embeds) {
  const json = JSON.stringify(embeds ?? []);
  return Object.keys(FILES).filter((n) => available[n] && json.includes(`attachment://${n}`));
}

// ── Embeds → Components V2 ────────────────────────────────
// Every embed becomes a V2 "container": coloured side bar, header (with the logo or
// a picture on the right), a divider, the details, images, a small footer, and the
// message's buttons inside the panel. Falls back to normal embeds if a message is
// too big for V2 or is an old-style message being edited.
const V2 = MessageFlags.IsComponentsV2;
const V2_TEXT_LIMIT = 4000;
const V2_COMPONENT_LIMIT = 40;

function toV2(body, ownFiles, { bannerTop = false } = {}) {
  let chars = 0;
  let count = 0;
  const text = (content) => { chars += content.length; count++; return { type: 10, content }; };
  const divider = () => { count++; return { type: 14, divider: true, spacing: 1 }; };
  const out = [];
  if (body.content) out.push(text(body.content));
  const rows = (body.components ?? []).filter((c) => c.type === 1);
  const embeds = body.embeds;

  embeds.forEach((e, idx) => {
    const inner = [];
    const picture = () => { count += 2; inner.push({ type: 12, items: [{ media: { url: e.image.url } }] }); };
    const top = bannerTop && idx === 0 && e.image?.url; // the message asked for its picture as a header
    if (top) picture();
    const head = [];
    if (e.author?.name) head.push(`-# ${e.author.url ? `[${e.author.name}](${e.author.url})` : e.author.name}`);
    const big = (e.description?.length ?? 0) > 200 || (e.fields?.length ?? 0) > 0;
    if (e.title) head.push(`${big ? '##' : '###'} ${e.url ? `[${e.title}](${e.url})` : e.title}`);
    if (e.description) head.push(e.description);
    if (head.length) {
      if (e.thumbnail?.url) {
        count += 2;
        inner.push({ type: 9, components: [text(head.join('\n'))], accessory: { type: 11, media: { url: e.thumbnail.url } } });
      } else inner.push(text(head.join('\n')));
    }
    if (e.fields?.length) {
      inner.push(divider());
      inner.push(text(e.fields.map((f) => `**${f.name}**\n${f.value}`).join('\n\n')));
    }
    if (e.image?.url && !top) picture();
    const last = idx === embeds.length - 1;
    if (last) for (const name of ownFiles) { count++; inner.push({ type: 13, file: { url: `attachment://${name}` } }); }
    const foot = [e.footer?.text, e.timestamp ? `<t:${Math.floor(Date.parse(e.timestamp) / 1000)}:f>` : null].filter(Boolean).join(' • ');
    if (foot) inner.push(text(`-# ${foot}`));
    if (last && rows.length) {
      inner.push(divider());
      for (const r of rows) { count += 1 + (r.components?.length ?? 0); inner.push(r); }
    }
    if (!inner.length) inner.push(text('\u200b'));
    count++;
    out.push({ type: 17, ...(e.color != null ? { accent_color: e.color } : {}), components: inner });
  });

  if (chars > V2_TEXT_LIMIT || count > V2_COMPONENT_LIMIT) return null;
  return out;
}

/** Should this payload be sent as Components V2? */
function wantsV2(payload) {
  const o = payload.options ?? {};
  if (o.keepEmbeds) return false;
  if (!Array.isArray(payload.body?.embeds) || !payload.body.embeds.length) return false;
  const t = payload.target;
  if (payload.isMessage) return Boolean(t.flags?.has(V2)); // editing: only messages that are already V2
  if (payload.isInteraction && t.message && !t.message.flags?.has(V2) && t.message.embeds?.length) return false; // old-style message
  return true;
}

// ── Title Case for every title and heading ──────────────────
// "🌙 friday league of legends inhouse recap" → "🌙 Friday League of Legends Inhouse Recap".
// Small words (of, the, and, …) stay lowercase unless they come first (or right after ":" / "—").
// Never touched: mentions, emojis, links, `code`, **bold** / ~~strike~~ text, words with capitals or digits
// (EUW, LoL, MVP, #12) and anything after a ⁠ marker (use keepCase(name) for player names).
const SMALL = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'of', 'in', 'on', 'at', 'to', 'by', 'as', 'vs', 'via', 'per', 'with', 'from', 'into', 'over', 'than']);
const PROTECT = /<[^>\n]+>|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\|\|[^|\n]+\|\||:\w+:|https?:\/\/\S+|⁠[^\s,·•|]+(?: [A-Z][^\s,·•|]*)*/g;
function titleCase(text) {
  if (typeof text !== 'string' || !text) return text;
  const kept = [];
  let t = text.replace(PROTECT, (m) => { kept.push(m); return `\u0000${kept.length - 1}\u0000`; });
  // Find the words first, so the last word can be capitalized too ("Anonymous Feedback Is On")
  const TOKEN = /\u0000\d+\u0000|[:—–]|[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]*/g;
  const words = [...t.matchAll(TOKEN)].filter((m) => /^[A-Za-zÀ-ÖØ-öø-ÿ\u0000]/.test(m[0])); // protected bits count as words
  const lastIdx = words.length ? words[words.length - 1].index : -1;
  let first = true;
  t = t.replace(TOKEN, (w, idx, all) => {
    if (w.startsWith('\u0000')) { first = false; return w; }
    if (/^[:—–]$/.test(w)) { first = true; return w; }
    const isFirst = first; first = false;
    if (idx > 0 && /[A-Za-zÀ-ÖØ-öø-ÿ0-9'’]/.test(all[idx - 1])) return w; // middle of a word, e.g. the "s" in "200's"
    if (/[A-Z0-9]/.test(w)) return w; // already has capitals or digits: leave it
    if (!isFirst && idx !== lastIdx && SMALL.has(w)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  });
  return t.replace(/\u0000(\d+)\u0000/g, (_, k) => kept[Number(k)]);
}
/** Mark a player name (or other user text) so Title Case never changes it. */
const keepCase = (s) => `⁠${s}`;
const headingLines = (text) => (typeof text === 'string' ? text.replace(/^(#{1,3} )(.+)$/gm, (_, h, rest) => h + titleCase(rest)) : text);
function titleCaseBody(body) {
  for (const e of body.embeds ?? []) {
    if (!e) continue;
    if (e.title) e.title = titleCase(e.title);
    for (const f of e.fields ?? []) if (f.name) f.name = titleCase(f.name);
    if (e.description) e.description = headingLines(e.description);
  }
  const walk = (c) => {
    if (!c || typeof c !== 'object') return;
    if (c.type === 10 && c.content) c.content = headingLines(c.content); // TextDisplay
    for (const k of ['components', 'accessory']) { const v = c[k]; if (Array.isArray(v)) v.forEach(walk); else if (v) walk(v); }
  };
  (body.components ?? []).forEach(walk);
  if (typeof body.content === 'string') body.content = headingLines(body.content);
}

let installed = false;
/**
 * Safety net: Discord refuses a whole message ("Invalid Form Body") when two buttons or menus share an id.
 * A later duplicate button is dropped (an emptied row goes too) and reported, so the screen still opens.
 * Tests set brand.onDuplicate to turn this into a failure, so the screens themselves get fixed.
 */
// Duplicate custom ids are a rendering BUG (Discord refuses the whole message: "Invalid Form Body"). They must be fixed
// where the screen is built (the test crawlers fail on any duplicate). This is only the last-resort safety net, so a
// panel still opens for the person who clicked: the second copy is LEFT OUT (never renamed: a made-up id would be a
// button nobody handles), and the problem is recorded for Bot Health (duplicates()).
const dupLog = new Map(); // id → { count, lastAt }
function noteDuplicate(id) {
  const x = dupLog.get(id) ?? { count: 0, lastAt: 0 };
  x.count++; x.lastAt = Date.now();
  dupLog.set(id, x);
  if (dupLog.size > 200) dupLog.delete(dupLog.keys().next().value);
  try { module.exports.onDuplicate(id); } catch { /* */ }
}
/** For Bot Health: duplicate ids the safety net had to remove since the bot started (should always be empty). */
const duplicates = () => [...dupLog.entries()].map(([id, x]) => ({ id, ...x })).sort((a, b) => b.lastAt - a.lastAt);
function dedupeIds(components) {
  const seen = new Set();
  const walk = (list) => {
    const out = [];
    for (const c of list) {
      if (!c || typeof c !== 'object') { out.push(c); continue; }
      const id = c.custom_id;
      if (id && c.type !== 4) {
        if (seen.has(id)) { noteDuplicate(id); continue; }
        seen.add(id);
      }
      if (Array.isArray(c.components)) {
        c.components = walk(c.components);
        if (c.type === 1 && !c.components.length) continue; // an action row with nothing left
      }
      if (c.accessory?.custom_id) {
        if (seen.has(c.accessory.custom_id)) {
          // a section can't exist without its accessory: keep its text, drop the duplicate button
          noteDuplicate(c.accessory.custom_id);
          out.push(...(c.components ?? []));
          continue;
        }
        seen.add(c.accessory.custom_id);
      }
      out.push(c);
    }
    return out;
  };
  const fixed = walk(components);
  components.length = 0;
  components.push(...fixed);
}

function install() {
  if (installed) return;
  installed = true;

  const resolveBody = MessagePayload.prototype.resolveBody;
  MessagePayload.prototype.resolveBody = function patchedResolveBody(...args) {
    resolveBody.apply(this, args);
    // Test-mode dummy players (fake IDs 9000000000000000NN) show as "🤖 Dummy N" instead of "@unknown-user"
    if (this.body && JSON.stringify(this.body).includes('<@9000000000000000')) {
      const swap = (v) => (typeof v === 'string' ? v.replace(/<@9000000000000000(\d\d)>/g, (_, n) => `🤖 Dummy ${Number(n)}`) : v);
      const walk = (o) => {
        if (Array.isArray(o)) return o.map(walk);
        if (o && typeof o === 'object') { for (const k of Object.keys(o)) o[k] = walk(o[k]); return o; }
        return swap(o);
      };
      for (const k of ['content', 'embeds', 'components']) if (this.body[k] != null) this.body[k] = walk(this.body[k]);
    }
    const hasEmbeds = Array.isArray(this.body?.embeds);
    const hasComponents = Array.isArray(this.body?.components);
    if (!hasEmbeds && !hasComponents) { if (typeof this.body?.content === 'string') this.body.content = headingLines(this.body.content); return this; }
    if (hasEmbeds) this.body.embeds = this.body.embeds.map(brandEmbed);
    titleCaseBody(this.body);

    if (wantsV2(this)) {
      const own = (this.options.files ?? []).map((f) => f?.name).filter(Boolean);
      const v2 = toV2(this.body, own, { bannerTop: this.options.bannerTop });
      if (v2) {
        this.body.components = v2;
        this.body.embeds = undefined;
        this.body.content = undefined;
        this.body.flags = (Number(this.body.flags) || 0) | Number(V2);
      }
    }

    // Remove the invisible keepCase markers now that casing is done
    if (JSON.stringify(this.body).includes('\\u2060') || JSON.stringify(this.body).includes('\u2060')) {
      const strip = (o) => (Array.isArray(o) ? o.map(strip) : o && typeof o === 'object' ? (Object.keys(o).forEach((k) => { o[k] = strip(o[k]); }), o) : typeof o === 'string' ? o.replace(/\u2060/g, '') : o);
      for (const k of ['content', 'embeds', 'components']) if (this.body[k] != null) this.body[k] = strip(this.body[k]);
    }
    if (Array.isArray(this.body.components)) dedupeIds(this.body.components);
    const own = (this.options.files ?? []).map((f) => f?.name).filter(Boolean);
    const needed = referencedFiles([this.body.embeds ?? [], this.body.components ?? []]).filter((n) => !own.includes(n));
    if (needed.length) {
      const offset = this.options.files?.length ?? 0;
      const existing = Array.isArray(this.body.attachments) ? this.body.attachments : [];
      // Listing the attachments replaces earlier copies of the logo on edits instead of piling them up.
      this.body.attachments = [...existing, ...needed.map((name, j) => ({ id: String(offset + j), filename: name }))];
    }
    this._brandFiles = needed;
    return this;
  };

  // Editing by message ID: look the message up first, so we know whether it's old-style or V2.
  const edit = MessageManager.prototype.edit;
  MessageManager.prototype.edit = async function patchedEdit(message, options) {
    if (!(message instanceof Message)) {
      const found = await this.fetch(this.resolveId(message)).catch(() => null);
      if (found) message = found;
    }
    return edit.call(this, message, options);
  };

  const resolveFiles = MessagePayload.prototype.resolveFiles;
  MessagePayload.prototype.resolveFiles = async function patchedResolveFiles(...args) {
    const already = Boolean(this.files);
    await resolveFiles.apply(this, args);
    if (!already && this._brandFiles?.length) {
      for (const name of this._brandFiles) this.files.push({ data: available[name], name, contentType: name.endsWith('.png') ? 'image/png' : 'image/jpeg' });
    }
    return this;
  };
}

const hasAsset = (name) => Boolean(available[name]);
/**
 * The banner for a feature panel: its own picture when assets/banners/banner-<kind>.(png|jpg) exists, otherwise the
 * fallback (the recruitment banner for recruitment kinds, the club banner for everything else). Never throws.
 */
function bannerFor(kind) {
  for (const ext of ['png', 'jpg']) if (available[`banner-${kind}.${ext}`]) return `attachment://banner-${kind}.${ext}`;
  if (String(kind).startsWith('recruit') && available['recruitment-banner.jpg']) return 'attachment://recruitment-banner.jpg';
  return BANNER;
}
/** A feature's own picture, or null when the file is missing (for places that look fine without one). */
const ownBanner = (kind) => { const b = bannerFor(kind); return b.includes(`/banner-${kind}.`) ? b : null; };
/** Which optional banners exist (for the Panel Directory and docs/ASSETS.md). */
const bannerStatus = () => BANNER_KINDS.map((kind) => ({ kind, custom: ['png', 'jpg'].some((e) => available[`banner-${kind}.${e}`]) }));

module.exports = {
  onDuplicate: (id) => console.error(`[ui] BUG: two buttons with the id ${id}: the second one was left out (fix the screen that builds it)`), dedupeIds, duplicates,
  titleCase, keepCase, install, brandEmbed, toV2, LOGO, BANNER, LIVE_BANNER, hasAsset, bannerFor, ownBanner, bannerStatus, BANNER_KINDS,
  // the Team Recruitment panel's own banner (falls back to the club banner if the picture is missing)
  RECRUIT_BANNER: available['recruitment-banner.jpg'] ? 'attachment://recruitment-banner.jpg' : BANNER };
