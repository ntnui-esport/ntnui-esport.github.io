// ─── ✅ Automatic NTNUI membership check ────────────────────
// Members type the phone number and name from their NTNUI account. The bot asks NTNUI's member
// list (api.ntnui.no) if they are an active member of NTNUI E-Sport, and if so gives them the member
// role right away — no ticket, no screenshots.
//
//  • Turned on only when NTNUI_API_KEY and NTNUI_API_URL are in bot.env. Without them the
//    Membership Verification button keeps opening a normal ticket, exactly like before.
//  • Uses the same member role as the ticket "Verify member" button (/ticketsetup config).
//  • Every 6 hours the bot checks everyone it verified again: expired → role removed,
//    renewed → role back. People verified by hand in a ticket are never touched.
//  • Saved per person: Discord ID → NTNUI number, valid yes/no, expiry date. Never the phone number or name.
//  • Anything unexpected (NTNUI down, number not found) offers the old ticket instead.

const {
  SlashCommandBuilder, PermissionFlagsBits: P, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const store = require('../store');
const { colors } = require('../config');
const { ok, fail, respond } = require('../util/embeds');

const SYNC_EVERY_MS = 6 * 3_600_000;
const CACHE_MS = 10 * 60_000;
const TRIES = 5; // wrong attempts per person…
const TRIES_WINDOW_MS = 60 * 60_000; // …per hour (stops people guessing numbers)
const MEDLEM = 'https://medlem.ntnui.no';

const enabled = () => Boolean(process.env.NTNUI_API_KEY?.trim() && process.env.NTNUI_API_URL?.trim());
const data = (gid) => {
  const d = (store.guild(gid).membership ??= {});
  d.links ??= {}; d.autoRemove ??= true; d.lastSync ??= 0;
  return d;
};

// ── Talking to NTNUI ────────────────────────────────────────
/** "+47 123 45 678", "0047…", "12345678" → "+4712345678". */
function normPhone(raw) {
  let s = String(raw ?? '').replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^\d{8}$/.test(s)) s = '+47' + s; // Norwegian number without country code
  return /^\+\d{6,15}$/.test(s) ? s : null;
}
/** Lowercase words without accents: "Ørjan Åsheim-Bø" → ["orjan", "asheim", "bo"]. */
function nameWords(raw) {
  return String(raw ?? '').toLowerCase()
    .replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/å/g, 'a')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^a-z]+/).filter(Boolean);
}
/** The typed name must contain the whole last name from NTNUI (first names are often shortened). */
function nameMatches(typed, member) {
  const have = new Set(nameWords(typed));
  const need = nameWords(member.last_name);
  if (!need.length) return nameWords(member.first_name).some((w) => have.has(w));
  return need.every((w) => have.has(w));
}
/** Active = valid NTNUI E-Sport group membership, and the NTNUI membership itself not expired. */
function isActive(member) {
  if (!member?.has_valid_group_membership) return false;
  const exp = member.ntnui_contract_expiry_date ? Date.parse(member.ntnui_contract_expiry_date) : NaN;
  return Number.isNaN(exp) || exp + 86_400_000 > Date.now();
}

let cache = null; // { at, byPhone: Map, byNo: Map }
let loading = null; // several people verifying at once share one download
const http = require('../util/http');
http.configure('ntnui', { limits: [{ max: 5, ms: 1000 }] });
async function memberList({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache;
  loading ??= downloadMembers().finally(() => { loading = null; });
  return loading;
}
async function downloadMembers() {
  const byPhone = new Map();
  const byNo = new Map();
  let url = process.env.NTNUI_API_URL.trim();
  const origin = new URL(url).origin; // the API key is only ever sent to NTNUI's own address
  for (let page = 0; url && page < 100; page++) {
    if (new URL(url, origin).origin !== origin) throw new Error('NTNUI\'s member list pointed to another website — stopped (the API key is never sent elsewhere)');
    const res = await http.request(new URL(url, origin).toString(), { service: 'ntnui', timeoutMs: 15_000, headers: { accept: 'application/json', 'API-KEY': process.env.NTNUI_API_KEY.trim() } });
    if (res.status !== 200) throw new Error(`NTNUI answered ${res.status || res.kind}${res.kind === 'auth' ? ' (API key not accepted)' : ''}`);
    const body = res.body;
    const rows = Array.isArray(body) ? body : body?.results;
    if (!Array.isArray(rows)) throw new Error('NTNUI sent something that is not a member list');
    for (const m of rows) {
      const p = normPhone(m.phone_number);
      if (p) byPhone.set(p, m);
      if (m.ntnui_no != null) byNo.set(String(m.ntnui_no), m);
    }
    url = Array.isArray(body) ? null : body?.next ?? null; // more pages?
  }
  cache = { at: Date.now(), byPhone, byNo };
  return cache;
}

// ── Shared bits ─────────────────────────────────────────────
function memberRole(guild) {
  const id = store.guild(guild.id).tickets?.memberRoleId;
  return id ? guild.roles.cache.get(id) ?? null : null;
}
async function log(client, gid, text, color = colors.success) {
  const id = store.guild(gid).tickets?.logChannelId;
  if (!id) return;
  const ch = await client.channels.fetch(id).catch(() => null);
  await ch?.send({ embeds: [new EmbedBuilder().setColor(color).setDescription(text).setTimestamp()], allowedMentions: { parse: [] } }).catch(() => {});
}
const ticketButton = () => new ButtonBuilder().setCustomId('ticket:manual:verify').setLabel('Open a ticket instead').setEmoji('🎫').setStyle(ButtonStyle.Secondary);
const medlemButton = () => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open medlem.ntnui.no').setURL(MEDLEM);
const row = (...b) => [new ActionRowBuilder().addComponents(...b)];
const tries = new Map(); // userId → timestamps of failed tries (memory only)
const triesLeft = (uid) => {
  const recent = (tries.get(uid) ?? []).filter((t) => Date.now() - t < TRIES_WINDOW_MS);
  tries.set(uid, recent);
  return TRIES - recent.length;
};

// ── The form ────────────────────────────────────────────────
async function showVerify(i) {
  if (!enabled()) return fail(i, 'Automatic membership checks are not switched on yet. Use the **Membership Verification** button on the ticket panel instead.');
  const role = memberRole(i.guild);
  if (!role) return fail(i, 'The member role is not set up yet — please tell the board (`/ticketsetup config` → member_role).');
  if (i.member?.roles?.cache?.has?.(role.id)) {
    // 2.0: members can see their own status privately (only their own; nothing personal is shown)
    const l = data(i.guildId).links?.[i.user.id];
    const when = (t) => (t ? `<t:${Math.floor(t / 1000)}:R>` : 'not yet');
    const extra = l ? `\n\n-# Checked automatically every few hours · last checked ${when(l.checkedAt)}${l.expiry ? ` · NTNUI membership valid until ${l.expiry}` : ''}.` : '\n\n-# You were verified by the board by hand.';
    return ok(i, `You already have the ${role} role. You're all set! 🎉${extra}`, '✅ Already verified');
  }
  if (triesLeft(i.user.id) <= 0) return fail(i, 'Too many tries in a short time. Wait an hour, or open a ticket and the board will check by hand.', '⏳ Slow down');

  const modal = new ModalBuilder().setCustomId('nm:modal').setTitle('Verify your NTNUI membership').addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('phone').setLabel('Phone number on your NTNUI account')
      .setPlaceholder('E.g. 912 34 567 (add +46 etc. if not Norwegian)').setStyle(TextInputStyle.Short).setMinLength(8).setMaxLength(20).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Your full name (as on medlem.ntnui.no)')
      .setPlaceholder('Ola Nordmann').setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)),
  );
  return i.showModal(modal);
}

async function onModal(i) {
  if (i.customId !== 'nm:modal') return;
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const role = memberRole(i.guild);
  if (!role) return fail(i, 'The member role is not set up yet — please tell the board.');
  if (triesLeft(i.user.id) <= 0) return fail(i, 'Too many tries in a short time. Wait an hour, or open a ticket instead.', '⏳ Slow down');

  const phone = normPhone(i.fields.getTextInputValue('phone'));
  const typedName = i.fields.getTextInputValue('name');
  if (!phone) return respond(i, "That doesn't look like a phone number. Type it like **912 34 567**, or with the country code (**+46 70 123 45 67**) if it isn't Norwegian.", { title: '⚠️ Check the number', color: colors.warning });

  let list;
  try { list = await memberList(); } catch (err) {
    return respond(i, "I couldn't reach NTNUI's member list right now. Try again later, or open a ticket and the board will check by hand.",
      { title: '🔌 NTNUI is not answering', color: colors.warning, components: row(ticketButton()) });
  }

  const m = list.byPhone.get(phone);
  if (!m || !nameMatches(typedName, m)) {
    tries.set(i.user.id, [...(tries.get(i.user.id) ?? []), Date.now()]);
    return respond(i,
      "I couldn't find an NTNUI E-Sport member with that phone number and name.\n\n" +
      `• Use the **same number and name as on [medlem.ntnui.no](${MEDLEM})**.\n` +
      '• Not a member yet? Join NTNUI and NTNUI E-Sport first — see the membership page on ntnuiesport.com.\n' +
      '• Still stuck? Open a ticket and the board will check by hand.',
      { title: '🔎 No match', color: colors.warning, components: row(medlemButton(), ticketButton()) });
  }

  const no = String(m.ntnui_no);
  const d = data(i.guildId);
  const other = Object.entries(d.links).find(([uid, l]) => l.ntnuiNo === no && uid !== i.user.id);
  if (other) {
    const still = await i.guild.members.fetch(other[0]).catch(() => null);
    if (still) {
      await log(i.client, i.guildId, `⚠️ <@${i.user.id}> tried to verify with an NTNUI account that is already linked to <@${other[0]}>. Nothing was changed.`, colors.warning);
      return respond(i, 'That NTNUI account is already linked to another Discord account. If that is your old account, open a ticket and the board will move it over.',
        { title: '🔗 Already linked', color: colors.warning, components: row(ticketButton()) });
    }
    delete d.links[other[0]]; // the old account has left the server
  }

  if (!isActive(m)) {
    const ntnuiOk = isActive({ ...m, has_valid_group_membership: true });
    return respond(i,
      (ntnuiOk
        ? "Found you! 👋 But you're **not an active member of NTNUI E-Sport** on NTNUI's list yet.\n\n" +
          'Make sure you have joined the **E-Sport** group on medlem.ntnui.no and paid the kontingent. It can take a little while to show up — try again later.'
        : "Found you! 👋 But your **NTNUI membership has expired**.\n\nRenew it on medlem.ntnui.no, then try again.") +
      '\n\nThink this is wrong? Open a ticket and the board will check by hand.',
      { title: '⌛ Membership not active', color: colors.warning, components: row(medlemButton(), ticketButton()) });
  }

  if (role.editable === false) {
    await log(i.client, i.guildId, `⚠️ I couldn't give ${role} to <@${i.user.id}> — drag my role above it in Server Settings → Roles.`, colors.danger);
    return fail(i, "You're a member, but I'm not allowed to give out the role yet. The board has been told — sorry about that!");
  }
  await i.member.roles.add(role, 'NTNUI membership checked automatically');
  d.links[i.user.id] = { ntnuiNo: no, valid: true, expiry: m.ntnui_contract_expiry_date ?? null, linkedAt: Date.now(), checkedAt: Date.now(), byBot: true };
  tries.delete(i.user.id);
  store.save();
  await log(i.client, i.guildId, `✅ <@${i.user.id}> was verified automatically and got ${role}.`);
  return respond(i, `Welcome aboard! 🎉 You're an active member of NTNUI E-Sport, so you now have the ${role} role.\n\n-# The bot checks NTNUI's list every few hours. If your membership runs out, the role is removed until you renew.`,
    { title: '✅ Membership verified', color: colors.success });
}

// ── Checking everyone again every 6 hours ───────────────────
async function sync(client, gid, { fresh = true, force = false } = {}) {
  const d = data(gid);
  const linked = Object.entries(d.links);
  // 2.0: "last attempt" and "last successful check" are kept apart, so a failing NTNUI service is visible
  d.lastAttempt = Date.now();
  d.lastSync = Date.now(); // also paces the 6-hour timer (a failing service is retried at the next interval, not every 30 s)
  store.save();
  if (!linked.length) { d.lastOk = Date.now(); d.lastError = null; store.save(); return { checked: 0, added: 0, removed: 0, left: 0, failed: [] }; }
  let list;
  try { list = await memberList({ fresh }); } catch (err) { d.lastError = { at: Date.now(), kind: 'service', text: `NTNUI's member list couldn't be fetched (${String(err?.message ?? err).slice(0, 80)}). Nothing was changed.` }; store.save(); throw err; }
  if (!list.byNo.size) { d.lastError = { at: Date.now(), kind: 'service', text: 'NTNUI sent an empty member list. Nothing was changed.' }; store.save(); throw new Error('NTNUI sent an empty member list — nothing was changed, just in case'); }

  const plan = linked.map(([uid, l]) => ({ uid, l, m: list.byNo.get(l.ntnuiNo) }));
  const losing = plan.filter((p) => p.l.valid && !isActive(p.m)).length;
  // Safety net: if lots of people would lose the role at once, something is probably wrong on NTNUI's side.
  if (!force && d.autoRemove && losing > 5 && losing > linked.length * 0.4) {
    d.lastError = { at: Date.now(), kind: 'safety', text: `${losing} of ${linked.length} would lose the member role at once, so nothing was changed (safety net).` };
    store.save();
    throw new Error(`${losing} of ${linked.length} people would lose the member role at once — skipped this time, just in case. If memberships really ran out (new semester), use "Check Everyone Again" in the board panel`);
  }

  // 2.1: successful checks, failed member look-ups, a missing role and failed role changes are reported SEPARATELY.
  // A person whose Discord member couldn't be looked up is NOT counted as checked, and their saved state is left as it
  // was (so the mass-removal safety net still counts them next time).
  let guild;
  try { guild = await client.guilds.fetch(gid); } catch (err) {
    d.lastError = { at: Date.now(), kind: 'discord', text: `Discord didn't give me the server (${String(err?.message ?? err).slice(0, 60)}). Nothing was changed.` };
    store.save();
    throw new Error('Discord didn\'t answer, so nothing was checked or changed');
  }
  const role = memberRole(guild);
  const res = { checked: 0, total: plan.length, added: 0, removed: 0, left: 0, failed: [], lookupFailed: [], missingRole: !role, unchanged: 0 };
  for (const { uid, l, m } of plan) {
    const active = isActive(m);
    const member = await guild.members.fetch(uid).catch((err) => (err?.code === 10007 ? 'gone' : null));
    if (member === 'gone') { delete d.links[uid]; res.left++; continue; }
    if (!member) { res.lookupFailed.push(uid); continue; } // not reconciled: keep their state, retry next time
    l.checkedAt = Date.now();
    l.expiry = m?.ntnui_contract_expiry_date ?? l.expiry ?? null;
    l.state = active ? 'active' : m ? 'expired' : 'not-found'; // expired = on NTNUI's list but not active; not-found = not on the list
    if (!role) continue; // the role can't be given or taken: their NTNUI state is noted, "valid" stays as it was
    const has = member.roles.cache.has(role.id);
    let ok = true;
    // a failed role change is reported (and retried next time), never silently ignored
    if (active && !has) await member.roles.add(role, 'NTNUI membership active again').then(() => res.added++).catch((err) => { ok = false; res.failed.push({ uid, what: 'add', why: err?.code === 50013 ? 'missing permission' : String(err?.message ?? err).slice(0, 60) }); });
    if (!active && has && d.autoRemove) await member.roles.remove(role, 'NTNUI membership no longer active').then(() => res.removed++).catch((err) => { ok = false; res.failed.push({ uid, what: 'remove', why: err?.code === 50013 ? 'missing permission' : String(err?.message ?? err).slice(0, 60) }); });
    if (!ok) continue; // retried next time; "valid" not moved yet
    l.valid = active;
    res.checked++;
  }
  const complete = !res.lookupFailed.length && !res.failed.length && !res.missingRole;
  if (complete) d.lastOk = Date.now();
  const problems = [];
  if (res.missingRole) problems.push('the member role isn\'t set or no longer exists (Ticket Settings → member role), so no roles were changed');
  if (res.lookupFailed.length) problems.push(`${res.lookupFailed.length} member${res.lookupFailed.length > 1 ? 's' : ''} couldn't be looked up in Discord (not checked, retried next time)`);
  if (res.failed.length) problems.push(`${res.failed.length} role change${res.failed.length > 1 ? 's' : ''} failed (${res.failed[0].why}), retried next time`);
  d.lastError = problems.length ? { at: Date.now(), kind: res.missingRole ? 'config' : res.failed.length ? 'roles' : 'lookup', text: `Incomplete check: ${problems.join('; ')}.` } : null;
  d.lastResult = { at: Date.now(), checked: res.checked, total: res.total, added: res.added, removed: res.removed, left: res.left, failed: res.failed.length, lookupFailed: res.lookupFailed.length, missingRole: res.missingRole, complete };
  store.save();
  if (problems.length) await log(client, gid, `⚠️ Membership check was **incomplete** (${res.checked}/${res.total} fully checked): ${problems.join('; ')}.${res.failed.length ? ` Failed: ${res.failed.slice(0, 5).map((f) => `<@${f.uid}> (${f.what}: ${f.why})`).join(', ')}${res.failed.length > 5 ? ` … and ${res.failed.length - 5} more` : ''}. Check that my role is above ${role ?? 'the member role'} in Server Settings → Roles.` : ''}`, colors.warning);
  if (res.added || res.removed) await log(client, gid, `🔄 Membership check: ${res.added ? `${res.added} got ${role} back` : ''}${res.added && res.removed ? ' · ' : ''}${res.removed ? `${res.removed} lost ${role} (membership ran out)` : ''}.`, colors.primary);
  return res;
}
let syncing = false;
async function tick(client) {
  if (!enabled() || syncing) return;
  syncing = true;
  try {
    for (const gid of store.guildIds()) {
      const d = store.guild(gid).membership;
      if (!d || !Object.keys(d.links ?? {}).length || Date.now() - (d.lastSync ?? 0) < SYNC_EVERY_MS) continue;
      try { await sync(client, gid); } catch (err) {
        console.error('[membership] sync:', err.message);
        await log(client, gid, `⚠️ Automatic membership check: ${err.message}.`, colors.warning);
      }
    }
  } finally { syncing = false; }
}

// ── Commands ────────────────────────────────────────────────
const commands = [
  new SlashCommandBuilder().setName('verify').setDescription('Get your member role — checks your NTNUI E-Sport membership automatically'),
  new SlashCommandBuilder().setName('membership').setDescription('Automatic NTNUI membership checks')
    .setDefaultMemberPermissions(P.ManageGuild)
    .addSubcommand((s) => s.setName('status').setDescription('Is it switched on, how many are verified, last check'))
    .addSubcommand((s) => s.setName('check').setDescription("See someone's membership status")
      .addUserOption((o) => o.setName('member').setDescription('Who').setRequired(true)))
    .addSubcommand((s) => s.setName('unlink').setDescription("Forget someone's NTNUI link (does not remove the role)")
      .addUserOption((o) => o.setName('member').setDescription('Who').setRequired(true)))
    .addSubcommand((s) => s.setName('sync').setDescription('Check everyone again right now'))
    .addSubcommand((s) => s.setName('autoremove').setDescription('Remove the member role when a membership runs out')
      .addBooleanOption((o) => o.setName('on').setDescription('On or off').setRequired(true))),
];

async function onCommand(i) {
  if (i.commandName === 'verify') return showVerify(i);
  const d = data(i.guildId);
  const sub = i.options.getSubcommand();
  const when = (t) => (t ? `<t:${Math.floor(t / 1000)}:R>` : 'never');

  if (sub === 'status') {
    const links = Object.values(d.links);
    const role = memberRole(i.guild);
    return respond(i,
      `**Switched on:** ${enabled() ? '🟢 yes' : '⚪ no — NTNUI_API_KEY and NTNUI_API_URL are not in bot.env yet, so the Verify button opens a ticket like before'}\n` +
      `**Member role:** ${role ?? '*not set* (Ticket Settings → member_role)'}\n` +
      `**Verified by the bot:** ${links.length} (${links.filter((l) => l.valid).length} active)\n` +
      `**Remove role when membership runs out:** ${d.autoRemove ? 'on' : 'off'}\n` +
      `**Last attempt:** ${when(d.lastAttempt ?? d.lastSync)} · **last successful check:** ${when(d.lastOk)} · every 6 hours\n` +
      `${d.lastError ? `**Last problem:** ${{ service: '🌐 NTNUI service unavailable', safety: '🛟 safety net stopped it', config: '⚙️ member role missing', lookup: '👤 members couldn\'t be looked up', discord: '🌐 Discord didn\'t answer' }[d.lastError.kind] ?? '⚠️ role changes failed'} ${when(d.lastError.at)}: ${d.lastError.text}\n` : '**Last problem:** none\n'}` +
      `${d.lastResult ? `**Last result:** ${d.lastResult.complete === false ? '⚠️ incomplete · ' : ''}${d.lastResult.checked}${d.lastResult.total ? `/${d.lastResult.total}` : ''} checked · ${d.lastResult.added} got the role · ${d.lastResult.removed} lost it · ${d.lastResult.left} left the server${d.lastResult.failed ? ` · ⚠️ ${d.lastResult.failed} role changes failed` : ''}${d.lastResult.lookupFailed ? ` · ⚠️ ${d.lastResult.lookupFailed} couldn't be looked up` : ''}${d.lastResult.missingRole ? ' · ⚠️ member role missing' : ''}` : ''}`,
      { title: '✅ Automatic membership checks' });
  }
  if (sub === 'check') {
    const user = i.options.getUser('member', true);
    const l = d.links[user.id];
    if (!l) return respond(i, `${user} was not verified by the bot (maybe by hand in a ticket, or not at all).`, { title: '🔎 Membership' });
    const stateText = l.valid ? '🟢 active' : l.state === 'not-found' ? '🔴 not on NTNUI\'s member list any more' : '🔴 membership expired (on NTNUI\'s list, not active)';
    return respond(i, `${user}: ${stateText}${d.lastError?.kind === 'service' ? '\n-# ⚠️ NTNUI\'s service failed at the last check, so this may be out of date.' : ''}\nVerified ${when(l.linkedAt)} · last checked ${when(l.checkedAt)}${l.expiry ? `\nNTNUI membership ends: ${l.expiry}` : ''}`, { title: '🔎 Membership' });
  }
  if (sub === 'unlink') {
    const user = i.options.getUser('member', true);
    if (!d.links[user.id]) return fail(i, `${user} isn't linked.`);
    delete d.links[user.id];
    store.save();
    return ok(i, `Forgot ${user}'s NTNUI link. Their role is unchanged — remove it by hand if needed. They can verify again with /verify.`);
  }
  if (sub === 'autoremove') {
    d.autoRemove = i.options.getBoolean('on', true);
    store.save();
    return ok(i, d.autoRemove ? 'The member role is now removed when someone\'s membership runs out (and given back when they renew).' : 'The bot will no longer remove the member role. It still gives it back to people who renew.');
  }
  if (sub === 'sync') {
    if (!enabled()) return fail(i, 'Automatic checks are not switched on yet (NTNUI_API_KEY and NTNUI_API_URL in bot.env).');
    if (!i.deferred && !i.replied) await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const r = await sync(i.client, i.guildId, { force: true });
      const incomplete = r.failed?.length || r.lookupFailed?.length || r.missingRole;
      return (incomplete ? fail : ok)(i, `${incomplete ? '⚠️ **Incomplete.** ' : ''}Fully checked ${r.checked} of ${r.total} · ${r.added} got the role back · ${r.removed} lost it · ${r.left} had left the server.${r.missingRole ? '\n⚠️ The member role isn\'t set (Ticket Settings → member role), so no roles were changed.' : ''}${r.lookupFailed?.length ? `\n⚠️ ${r.lookupFailed.length} couldn't be looked up in Discord: not checked, retried next time.` : ''}${r.failed?.length ? `\n⚠️ ${r.failed.length} role change${r.failed.length > 1 ? 's' : ''} failed (${r.failed[0].why}): retried next time. Check my role's position in Server Settings → Roles.` : ''}`, ...(incomplete ? [] : ['🔄 Everyone checked']));
    } catch (err) { return fail(i, `The check didn't finish: ${err.message}.`); }
  }
}

module.exports = {
  name: 'membership', prefix: 'nm', commands, commandNames: ['verify', 'membership'], onCommand, onModal, tick,
  enabled, showVerify, _: { normPhone, nameMatches, isActive, sync, reset: () => { cache = null; tries.clear(); } },
};
