// Registration: the panel, the pop-up form, parsing op.gg / tracker links and ranks, rank checks and the registration log.

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
} = require('discord.js');
const store = require('../../store');
const { colors } = require('../../config');
const { fail } = require('../../util/embeds');
const {
  GAMES, LOL_TIERS, rating, rankText, profileUrl, accountName, cap, owTrackerUrl, owRankRating, tierDiv, isUnranked,
} = require('./games');
const { lolCurrentRank, lolAccount, owCurrentRanks } = require('./rankcheck');
const { bannerFor } = require('../../util/brand');
const Core = require('./core');
const Economy = require('./economy');
const Leaderboard = require('./leaderboard');
const Legacy = require('./legacy');
const Profile = require('./profile');

// Profile links are REQUIRED — the account name is read from the link.
const safeDecode = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
const RIOT_ID = /^[^#]{3,16}#[\p{L}\p{N}]{2,5}$/u;

/** EUW op.gg link → { riotId, link } or { error } */
function parseOpgg(input) {
  const s = String(input).trim();
  if (!/op\.gg/i.test(s)) return { error: 'Please paste your **op.gg link** (open op.gg, search your name on EUW, copy the address).' };
  const m = s.match(/summoners?\/([a-z0-9]+)\/([^/?#]+)/i);
  if (!m) return { error: 'That op.gg link doesn\'t look like a profile. It should look like `https://op.gg/lol/summoners/euw/Name-TAG`.' };
  if (m[1].toLowerCase() !== 'euw') return { error: `Inhouses are **EUW only** — that link is for **${m[1].toUpperCase()}**.` };
  const nameTag = safeDecode(m[2]).replace(/\+/g, ' ').trim();
  const dash = nameTag.lastIndexOf('-');
  const riotId = dash > 0 ? `${nameTag.slice(0, dash)}#${nameTag.slice(dash + 1)}` : '';
  if (!RIOT_ID.test(riotId)) return { error: 'I couldn\'t read your Riot ID from that link. It should end in `Name-TAG`.' };
  const [name, tag] = riotId.split('#');
  return { riotId, link: `https://op.gg/lol/summoners/euw/${encodeURIComponent(name)}-${encodeURIComponent(tag)}` };
}

/** tracker.gg Valorant link → { riotId, link } or { error } */
function parseValTracker(input) {
  const s = String(input).trim();
  const m = s.match(/tracker\.gg\/valorant\/profile\/riot\/([^/?]+)/i);
  if (!m) return { error: 'Please paste your **tracker.gg Valorant link**, e.g. `https://tracker.gg/valorant/profile/riot/Name%23TAG/overview`.' };
  const riotId = safeDecode(m[1]).trim().replace(/\s*#\s*/, '#');
  if (!RIOT_ID.test(riotId)) return { error: 'I couldn\'t read your Riot ID from that link.' };
  return { riotId, link: `https://tracker.gg/valorant/profile/riot/${encodeURIComponent(riotId)}/overview` };
}

/** tracker.gg Overwatch link (or just a BattleTag) → { battletag, link } or { error }. Old Overbuff links still work. */
function parseOwLink(input) {
  const s = String(input).trim();
  let tag = null;
  let m;
  if ((m = s.match(/tracker\.gg\/overwatch\/profile\/[a-z]+\/([^/?#\s]+)/i))) {
    tag = safeDecode(m[1]).replace(/-(\d{3,6})$/, '#$1');
  } else if ((m = s.match(/overbuff\.com\/players\/(?:[a-z]+\/)?([^/?#\s]+)/i))) {
    const raw = safeDecode(m[1]);
    const dash = raw.lastIndexOf('-');
    if (dash > 0) tag = `${raw.slice(0, dash)}#${raw.slice(dash + 1)}`;
  } else if (/^[^\s#/]{2,12}#\d{3,6}$/u.test(s)) {
    tag = s; // a plain BattleTag
  } else {
    return { error: 'Please paste your **tracker.gg Overwatch** profile link (`https://tracker.gg/overwatch/profile/battlenet/Name%2312345/overview`), or just your BattleTag like `Name#12345`.' };
  }
  if (!tag || !/^[^#]{2,12}#\d{3,6}$/u.test(tag)) return { error: 'I couldn\'t read your BattleTag from that. It should look like `Name#12345`.' };
  return { battletag: tag, link: owTrackerUrl(tag) };
}

/** Admin log card for a new / updated registration, with what changed. */
function registrationLog(gid, user, game, prof, prev, merged) {
  const def = GAMES[game];
  const isNew = !prev || !Object.keys(prev).length;
  const fmtRoles = (p) => (p?.roles ?? []).map((r) => Core.roleLabel(game, r)).join(', ') || '—';
  const ranks = game === 'ow'
    ? Object.keys(prof.ranks ?? {}).map((r) => `${ROLE_NAME(r)}: **${rankText(game, prof, r)}**`).join(' · ')
    : `**${rankText(game, prof)}**`;
  const lines = [
    `**Player:** <@${user.id}> (\`${user.username}\`)`,
    `**Account:** [${accountName(game, prof)}](${profileUrl(game, prof)})`,
    `**Peak rank:** ${ranks}`,
    def.roles.length ? `**Roles:** ${fmtRoles(prof)}` : null,
    `**Balance rating:** ${rating(game, prof)}${prof.adjust ? ` (incl. staff adjust ${prof.adjust > 0 ? '+' : ''}${prof.adjust})` : ''}${prof.learned ? ` (incl. learned ${prof.learned > 0 ? '+' : ''}${prof.learned})` : ''}`,
    merged ? '📦 Old-bot record was merged onto this account' : null,
  ].filter(Boolean);
  if (!isNew) {
    const changes = [];
    if (accountName(game, prev) !== accountName(game, prof)) changes.push(`Account: ${accountName(game, prev)} ➜ ${accountName(game, prof)}`);
    const before = game === 'ow' ? Object.keys(prev.ranks ?? {}).map((r) => `${ROLE_NAME(r)} ${rankText(game, prev, r)}`).join(', ') : rankText(game, prev);
    const after = game === 'ow' ? Object.keys(prof.ranks ?? {}).map((r) => `${ROLE_NAME(r)} ${rankText(game, prof, r)}`).join(', ') : rankText(game, prof);
    if (before !== after) changes.push(`Rank: ${before} ➜ ${after}`);
    if (fmtRoles(prev) !== fmtRoles(prof)) changes.push(`Roles: ${fmtRoles(prev)} ➜ ${fmtRoles(prof)}`);
    const dr = rating(game, prof) - rating(game, prev);
    if (dr) changes.push(`Rating: ${rating(game, prev)} ➜ ${rating(game, prof)} (${dr > 0 ? '+' : ''}${dr})`);
    lines.push('', `**Changed:** ${changes.length ? `\n${changes.map((c) => `• ${c}`).join('\n')}` : 'nothing'}`);
  }
  return new EmbedBuilder().setColor(isNew ? colors.success : colors.warning)
    .setTitle(`${def.logo} ${isNew ? 'New registration' : 'Registration updated'} — ${def.name}`)
    .setDescription(lines.join('\n'))
    .setThumbnail(user.displayAvatarURL({ size: 64 }));
}

/**
 * Compare a registration with the player's CURRENT rank (League via Riot API, Overwatch via OverFast).
 * Returns { text, flag } — flag = true when something looks off — or null when no check is possible.
 */
async function rankCheck(game, prof) {
  const fmt = (t, d, lp) => rankText(game === 'ow' ? 'lol' : game, { tier: t, div: d, lp }).replace(/ \(0 LP\)$/, '');
  if (game === 'lol') {
    const cur = await lolCurrentRank(prof.riotId, prof.puuid);
    if (cur.skipped) return null;
    if (cur.error) return { text: `⚪ ${cur.error}`, flag: false };
    if (cur.notFound) return { text: `⚠️ **${prof.riotId}** wasn't found on EUW. Wrong Riot ID, or not an EUW account?`, flag: true };
    if (cur.unranked) return { text: '⚪ Currently **unranked** in Solo/Duo — can\'t compare.', flag: false };
    const base = { ...prof, adjust: 0, learned: 0 };
    const claimed = rating('lol', base);
    if (isUnranked(prof)) {
      const nowR = rating('lol', { tier: cur.tier, div: cur.div, lp: cur.lp });
      const txt = `Current Solo/Duo: **${rankText('lol', { tier: cur.tier, div: cur.div, lp: cur.lp })}** · ${cur.wins}W ${cur.losses}L`;
      return nowR > claimed + 200
        ? { text: `🚩 ${txt}\nThey registered as **Unranked**, but they're ranked well above where Unranked players are balanced. Ask them to enter their real peak.`, flag: true }
        : { text: `✅ ${txt}\nRegistered as Unranked — close enough to how Unranked is balanced.`, flag: false };
    }
    const now = rating('lol', { tier: cur.tier, div: cur.div, lp: cur.lp });
    const nowTxt = `Current Solo/Duo: **${rankText('lol', { tier: cur.tier, div: cur.div, lp: cur.lp })}** · ${cur.wins}W ${cur.losses}L`;
    if (now > claimed + 50) return { text: `🚩 ${nowTxt}\nThat's **higher** than the peak they registered (${rankText('lol', prof)}). Possible sandbagging — ask them to update.`, flag: true };
    if (claimed - now >= 400) return { text: `⚠️ ${nowTxt}\nThat's **${Math.round((claimed - now) / 100)} divisions** below the peak they registered (${rankText('lol', prof)}). Could be a real drop — or an inflated peak.`, flag: true };
    return { text: `✅ ${nowTxt}\nFits the registered peak (${rankText('lol', prof)}).`, flag: false };
  }
  if (game === 'ow') {
    const cur = await owCurrentRanks(prof.battletag);
    if (cur.error) return { text: `⚪ ${cur.error}`, flag: false };
    if (cur.notFound) return { text: `⚠️ **${prof.battletag}** wasn't found. Wrong BattleTag?`, flag: true };
    if (cur.private) return { text: '⚪ Career profile is **private** — can\'t check. (In-game: Options → Social → Career Profile Visibility → Public)', flag: false };
    const out = [];
    let flag = false;
    for (const r of ['tank', 'dps', 'support']) {
      const mine = prof.ranks?.[r];
      const live = cur.ranks?.[r];
      if (!mine && !live) continue;
      const label = r === 'dps' ? 'DPS' : cap(r);
      if (!live) { out.push(`⚪ ${label}: registered ${tierDiv(mine)}, no current rank`); continue; }
      const liveTxt = `${cap(live.tier)} ${live.div}`;
      if (!mine) { out.push(`⚪ ${label}: currently ${liveTxt} (not registered)`); continue; }
      const d = owRankRating(live) - owRankRating(mine);
      if (d > 50) { flag = true; out.push(`🚩 ${label}: currently **${liveTxt}** — higher than registered peak ${tierDiv(mine)}`); }
      else if (d <= -500) { flag = true; out.push(`⚠️ ${label}: currently **${liveTxt}** — a tier+ below registered peak ${tierDiv(mine)}`); }
      else out.push(`✅ ${label}: currently ${liveTxt} (registered ${tierDiv(mine)})`);
    }
    return out.length ? { text: out.join('\n'), flag } : { text: '⚪ No competitive ranks visible this season.', flag: false };
  }
  return null; // Valorant: no rank data available to bots
}

// ── Registration: panel buttons → pop-up form ──────────────
const OW_ALIASES = {
  bronze: 'BRONZE', b: 'BRONZE', silver: 'SILVER', s: 'SILVER', gold: 'GOLD', g: 'GOLD',
  platinum: 'PLATINUM', plat: 'PLATINUM', p: 'PLATINUM', emerald: 'EMERALD', em: 'EMERALD', e: 'EMERALD',
  diamond: 'DIAMOND', dia: 'DIAMOND', d: 'DIAMOND', master: 'MASTER', masters: 'MASTER', m: 'MASTER',
  grandmaster: 'GRANDMASTER', gm: 'GRANDMASTER', champion: 'CHAMPION', champ: 'CHAMPION', c: 'CHAMPION',
};
const UNRANKED_WORDS = /^(unranked|unrank|unrated|none|no ?rank|ur|ikke ?rangert|-)$/i;
function parseOwRank(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[\s-]+/g, '');
  if (!t) return null;
  if (UNRANKED_WORDS.test(String(text).trim())) return { tier: 'UNRANKED', div: null };
  const m = t.match(/^([a-z]+)([1-5])$/);
  if (!m || !OW_ALIASES[m[1]]) return { error: true };
  return { tier: OW_ALIASES[m[1]], div: Number(m[2]) };
}
// Typed ranks: "Diamond 2 45 LP", "d2 45", "Master 250 LP", "gm 600", "Immortal 2", "Radiant 450 RR"
const TIER_ALIASES = {
  lol: { iron: 'IRON', i: 'IRON', bronze: 'BRONZE', b: 'BRONZE', silver: 'SILVER', s: 'SILVER', gold: 'GOLD', g: 'GOLD',
    platinum: 'PLATINUM', plat: 'PLATINUM', p: 'PLATINUM', emerald: 'EMERALD', em: 'EMERALD', e: 'EMERALD',
    diamond: 'DIAMOND', dia: 'DIAMOND', d: 'DIAMOND', master: 'MASTER', masters: 'MASTER', m: 'MASTER',
    grandmaster: 'GRANDMASTER', grandmasters: 'GRANDMASTER', gm: 'GRANDMASTER', challenger: 'CHALLENGER', chall: 'CHALLENGER', c: 'CHALLENGER' },
  val: { iron: 'IRON', i: 'IRON', bronze: 'BRONZE', b: 'BRONZE', silver: 'SILVER', s: 'SILVER', gold: 'GOLD', g: 'GOLD',
    platinum: 'PLATINUM', plat: 'PLATINUM', p: 'PLATINUM', diamond: 'DIAMOND', dia: 'DIAMOND', d: 'DIAMOND',
    ascendant: 'ASCENDANT', asc: 'ASCENDANT', a: 'ASCENDANT', immortal: 'IMMORTAL', imm: 'IMMORTAL', radiant: 'RADIANT', rad: 'RADIANT', r: 'RADIANT' },
};
function parseRankText(game, text) {
  if (UNRANKED_WORDS.test(String(text ?? '').trim())) return { tier: 'UNRANKED', div: null, lp: 0, rr: 0 };
  const t = String(text ?? '').toLowerCase().replace(/\b(lp|rr)\b/g, ' ').replace(/(\d)(lp|rr)/g, '$1').trim();
  const m = t.match(/^([a-z]+)\s*(\d+)?\s*(\d+)?$/);
  const tier = m && TIER_ALIASES[game][m[1]];
  if (!tier) return { error: true };
  const [a, b] = [m[2], m[3]].map((x) => (x == null ? null : Number(x)));
  if (game === 'lol') {
    if (LOL_TIERS.indexOf(tier) >= 7) return a == null ? { error: 'lp', tier } : { tier, div: null, lp: a };
    if (!a || a < 1 || a > 4) return { error: 'div', tier };
    return { tier, div: a, lp: Math.min(b ?? 0, 100) };
  }
  if (tier === 'RADIANT') return { tier, div: null, rr: a ?? 0 };
  if (!a || a < 1 || a > 3) return { error: 'div', tier };
  return { tier, div: a, rr: 0 };
}
const rankInputValue = (game, prof) => {
  if (!prof) return '';
  if (isUnranked(prof)) return 'Unranked';
  if (game === 'lol') return LOL_TIERS.indexOf(prof.tier) >= 7 ? `${cap(prof.tier)} ${prof.lp ?? 0} LP` : `${cap(prof.tier)} ${prof.div}${prof.lp ? ` ${prof.lp} LP` : ''}`;
  return prof.tier === 'RADIANT' ? `Radiant ${prof.rr ?? 0} RR` : `${cap(prof.tier)} ${prof.div}`;
};

const ROLE_NAME = (r) => (r === 'dps' ? 'DPS' : cap(r));

function textField(label, description, id, { value, placeholder, required = true, max = 200 } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setRequired(required).setMaxLength(max);
  if (placeholder) input.setPlaceholder(placeholder.slice(0, 100));
  if (value != null && value !== '') input.setValue(String(value).slice(0, max));
  const l = new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(input);
  if (description) l.setDescription(description.slice(0, 100));
  return l;
}
function selectField(label, description, id, options, { selected = [], required = true } = {}) {
  const menu = new StringSelectMenuBuilder().setCustomId(id).setRequired(required).setMinValues(required ? 1 : 0).setMaxValues(1)
    .addOptions(options.map((o) => ({ ...o, default: selected.includes(o.value) })));
  const l = new LabelBuilder().setLabel(label.slice(0, 45)).setStringSelectMenuComponent(menu);
  if (description) l.setDescription(description.slice(0, 100));
  return l;
}

function registrationModal(game, prof) {
  const def = GAMES[game];
  const modal = new ModalBuilder().setCustomId(`ih:reg:${game}`).setTitle(`${def.name} registration`.slice(0, 45));
  if (game === 'lol') {
    const roleOpts = def.roles.map((r) => ({ label: r.label, value: r.id, emoji: r.emoji }));
    modal.addLabelComponents(
      textField('op.gg link (EUW only)', 'Search yourself on op.gg (EUW) and paste the address here', 'link', { value: prof?.link, placeholder: 'https://op.gg/lol/summoners/euw/Name-TAG' }),
      textField('Peak rank and LP this season', 'This season\'s peak (or last season\'s), e.g. "Diamond 2 45 LP". Never played ranked? "Unranked"', 'rank',
        { value: rankInputValue('lol', prof), placeholder: 'e.g. Diamond 2 45 LP', max: 30 }),
      selectField('Main role', null, 'main', roleOpts, { selected: [prof?.roles?.[0]] }),
      selectField('Secondary role', 'Optional', 'second', roleOpts, { selected: [prof?.roles?.[1]], required: false }),
    );
  } else if (game === 'val') {
    modal.addLabelComponents(
      textField('tracker.gg link', 'Search yourself on tracker.gg/valorant and paste the address here', 'link', { value: prof?.link, placeholder: 'https://tracker.gg/valorant/profile/riot/Name%23TAG/overview' }),
      textField('Peak rank this season', 'This season\'s peak (or last season\'s), e.g. "Immortal 2". Never played ranked? "Unranked"', 'rank',
        { value: rankInputValue('val', prof), placeholder: 'e.g. Ascendant 3', max: 30 }),
    );
  } else {
    const roleOpts = def.roles.map((r) => ({ label: r.label, value: r.id, emoji: r.emoji }));
    const rk = (r) => tierDiv(prof?.ranks?.[r]);
    modal.addLabelComponents(
      textField('tracker.gg link (or BattleTag)', 'Search yourself on tracker.gg/overwatch — or just type Name#12345. Profile must be public', 'link', { value: prof?.battletag ? owTrackerUrl(prof.battletag) : prof?.link, placeholder: 'https://tracker.gg/overwatch/profile/battlenet/Name%2312345/overview' }),
      selectField('Main role', null, 'main', roleOpts, { selected: [prof?.roles?.[0]] }),
      textField('Peak Tank rank this season', 'e.g. "Master 3" (or last season\'s peak). Never ranked: "Unranked". Empty = never tank', 'tank', { value: rk('tank'), placeholder: 'e.g. Diamond 2', required: false, max: 20 }),
      textField('Peak DPS rank this season', 'e.g. "GM 5" (or last season\'s peak). Never ranked: "Unranked". Empty = never DPS', 'dps', { value: rk('dps'), placeholder: 'e.g. Platinum 1', required: false, max: 20 }),
      textField('Peak Support rank this season', 'e.g. "Champion 4" (or last season\'s peak). Never ranked: "Unranked". Empty = never support', 'support', { value: rk('support'), placeholder: 'e.g. Master 4', required: false, max: 20 }),
    );
  }
  return modal;
}

async function onRegisterModal(i, game) {
  const gid = i.guildId;
  const players = Core.ih(gid).players;
  const me = (players[i.user.id] ??= {});
  const prev = me[game] ?? {};
  if (Core.queueOf(gid, game).some((e) => e.userId === i.user.id) || Core.liveMatchOf(gid, i.user.id) || Core.pendingOf(gid, i.user.id)) {
    return fail(i, 'You can\'t change your registration while you\'re in a queue, ready check or match.');
  }
  const f = i.fields;
  const pick = (id) => { try { return f.getStringSelectValues(id)?.[0] ?? null; } catch { return null; } };
  const text = (id) => { try { return f.getTextInputValue(id)?.trim() ?? ''; } catch { return ''; } };

  let profile;
  if (game === 'lol') {
    const id = parseOpgg(text('link'));
    if (id.error) return fail(i, id.error);
    const r = parseRankText('lol', text('rank'));
    if (r.error === true) return fail(i, `I couldn't read the rank "${text('rank')}". Write it like \`Diamond 2 45 LP\`, \`Emerald 4\`, \`Master 250 LP\` or \`Unranked\`.`);
    if (r.error === 'lp') return fail(i, `Please add your **LP** for ${cap(r.tier)}, e.g. \`${cap(r.tier)} 250 LP\` — it's used to balance Master+ players fairly.`);
    if (r.error === 'div') return fail(i, `Please add your **division** (1–4), e.g. \`${cap(r.tier)} 2\` or \`${cap(r.tier)} 2 45 LP\`.`);
    const { tier, div, lp } = r;
    const main = pick('main');
    const second = pick('second');
    // ✅ Does this Riot ID exist? (only with a Riot API key; if Riot is down, registration still goes through)
    let puuid = null;
    if (process.env.RIOT_API_KEY) {
      if (!i.deferred && !i.replied) await i.deferReply({ flags: MessageFlags.Ephemeral });
      const acc = await lolAccount(id.riotId).catch(() => ({}));
      if (acc.notFound) {
        return fail(i, `I couldn't find **${id.riotId}** on Riot's servers. Check the spelling and the **#tag** (the part after #) in your op.gg link — it has to match your Riot ID exactly.`, '❓ Riot ID not found');
      }
      if (acc.puuid) {
        puuid = acc.puuid;
        if (acc.gameName && acc.tagLine) { // correct capitalisation (Riot ID + op.gg link)
          id.riotId = `${acc.gameName}#${acc.tagLine}`;
          id.link = `https://op.gg/lol/summoners/euw/${encodeURIComponent(acc.gameName)}-${encodeURIComponent(acc.tagLine)}`;
        }
      }
    }
    profile = { riotId: id.riotId, link: id.link, region: 'euw', tier, div, lp, roles: [main, second].filter((r, n, a) => r && a.indexOf(r) === n) };
    if (puuid) profile.puuid = puuid;
  } else if (game === 'val') {
    const id = parseValTracker(text('link'));
    if (id.error) return fail(i, id.error);
    const r = parseRankText('val', text('rank'));
    if (r.error === true) return fail(i, `I couldn't read the rank "${text('rank')}". Write it like \`Immortal 2\`, \`Ascendant 3\`, \`Radiant 450 RR\` or \`Unranked\`.`);
    if (r.error === 'div') return fail(i, `Please add your **division** (1–3), e.g. \`${cap(r.tier)} 2\`.`);
    profile = { riotId: id.riotId, link: id.link, tier: r.tier, div: r.div, rr: r.rr, roles: [] };
  } else {
    const id = parseOwLink(text('link'));
    if (id.error) return fail(i, id.error);
    const ranks = {};
    for (const r of ['tank', 'dps', 'support']) {
      const parsed = parseOwRank(text(r));
      if (parsed?.error) return fail(i, `I couldn't read your **${ROLE_NAME(r)}** rank "${text(r)}". Write it like \`Master 3\`, \`GM 5\`, \`Plat 1\` or \`Unranked\`.`);
      if (parsed) ranks[r] = parsed;
    }
    const main = pick('main');
    if (!ranks[main]) return fail(i, `Please add your peak rank for your main role (**${ROLE_NAME(main)}**).`);
    const others = ['tank', 'dps', 'support'].filter((r) => r !== main && ranks[r]);
    profile = { battletag: id.battletag, link: id.link, ranks, roles: [main, ...others] };
  }

  profile.adjust = prev.adjust ?? 0;
  profile.learned = prev.learned ?? 0; // hidden rating from inhouse results carries over
  profile.updatedAt = Date.now();
  me[game] = profile;
  me.username = i.user.username;
  const welcomeSP = Economy.ensureWallet(gid, i.user.id); // ⭐ 500 Studiepoeng on the first registration
  const merged = Legacy.mergeLegacy(gid, i.user.id, game);
  store.save();
  (async () => {
    const card = registrationLog(gid, i.user, game, profile, prev, merged);
    const check = await rankCheck(game, profile).catch(() => null);
    if (check) card.addFields({ name: '🔍 Rank check', value: check.text.slice(0, 1024) }).setColor(check.flag ? colors.danger : card.data.color);
    Core.log(i.client, gid, card);
  })().catch((err) => console.error('[inhouse] registration log', err));
  if (merged) Leaderboard.refreshLeaderboard(i.client, gid, game).catch(() => {});
  const e = Profile.statsEmbed(gid, i.user, game).setTitle(`✅ Registered for ${GAMES[game].name} inhouses!`);
  const roleId = Core.gameCfg(gid, game).pingRoleId;
  if (roleId && !i.member.roles.cache.has(roleId)) {
    const role = i.guild.roles.cache.get(roleId);
    if (role?.editable && await i.member.roles.add(role, 'Registered for inhouses').then(() => true).catch(() => false)) {
      e.setDescription(`🎉 You've been given ${role} — you'll be pinged when the queue opens.\n\n${e.data.description}`);
    }
  }
  if (welcomeSP) e.setDescription(`${Economy.SP} **Welcome gift: ${Economy.spNum(Economy.START_SP())} Studiepoeng!** Bet them on matches with 🔮 in #ongoing-matches, and earn more by ending win streaks (💰 bounties).\n\n${e.data.description}`);
  if (welcomeSP) Core.log(i.client, gid, `${Economy.SP} <@${i.user.id}> got their welcome ${Economy.sp(Economy.START_SP())} Studiepoeng`);
  return i.deferred ? i.editReply({ embeds: [e] }) : i.reply({ embeds: [e], flags: MessageFlags.Ephemeral });
}

function registrationPanel() {
  const e = new EmbedBuilder()
    .setColor(colors.primary)
    .setTitle('📝 Inhouse Registration')
    .setDescription(
      'Before you can join an inhouse queue, register your account **once per game**.\n' +
      'Click your game below — a form pops up where you fill in your details.\n\n' +
      '### What you need\n' +
      `${GAMES.lol.logo} **League of Legends** — your **EUW** [op.gg](https://op.gg/lol) link, this season's peak rank + LP and roles\n` +
      `${GAMES.val.logo} **Valorant** — your [tracker.gg](https://tracker.gg/valorant) link and this season's peak rank\n` +
      `${GAMES.ow.logo} **Overwatch** — your [tracker.gg](https://tracker.gg/overwatch) link or BattleTag (profile set to public) and this season's peak rank per role\n\n` +
      '### Why this season\'s peak?\n' +
      'Teams are balanced on everyone\'s **peak rank this season**, so please be honest — your profile link is shown to everyone in every match, and inhouse staff can adjust ratings.\n**No rank this season?** Use your peak from **last season** instead. **Never played ranked?** Just write `Unranked`.\n\n' +
      'Hit a new peak, or a new season started? Just click your game again to update. Registering also gives you the game\'s **inhouse role**. 📊 **My stats** shows your record.')
    .setImage(bannerFor('inhouse'));
  const row = new ActionRowBuilder().addComponents(
    ...Object.values(GAMES).map((g) => new ButtonBuilder().setCustomId(`ih:regbtn:${g.key}`).setLabel(g.name).setEmoji(g.logo).setStyle(ButtonStyle.Primary)),
    new ButtonBuilder().setCustomId('ih:hub').setLabel('My Inhouse').setEmoji('🏠').setStyle(ButtonStyle.Success),
  );
  return { embeds: [e], components: [row] };
}

Object.assign(module.exports, {
  safeDecode, RIOT_ID, parseOpgg, parseValTracker, parseOwLink, registrationLog, rankCheck, OW_ALIASES, UNRANKED_WORDS, parseOwRank, TIER_ALIASES, parseRankText, rankInputValue, ROLE_NAME, textField, selectField, registrationModal, onRegisterModal, registrationPanel,
});
