// Team Recruitment: what each game asks applicants, its roles, its trial-game slots and how ranks are read.
//
// One definition per game. The rest of the recruitment module only uses these fields, so adding a game means adding
// one entry here (no other file needs to change):
//   key, name, short, emoji, teamSize
//   roles       — the roles an applicant can pick as primary / secondary (and that team formation checks)
//   slots       — one trial-game team, in order: [{ id, label, role? }] (role = the role that slot is for, if any)
//   account     — the "Player Information" form: up to 5 text fields { id, label, hint, placeholder, required, max }
//   rankFields  — which account fields are ranks: { current, peak } (+ how to read them, see rank())
//   links(a)    — profile links for staff and match cards: [{ label, url }]
//   name(a)     — the in-game name shown on cards
//   validate(a) — checks the account fields; returns an error text or null, and may tidy the values
//   fromInhouse — (optional) fills the form from an existing inhouse registration
//   multiLink(list) — (optional) one link that shows a whole team (e.g. op.gg multi-search)

const { GAMES: IH_GAMES, LOL_TIERS, VAL_TIERS, OW_TIERS, rankText: ihRankText } = require('../inhouse/games');

const cap = (s) => String(s ?? '').charAt(0).toUpperCase() + String(s ?? '').slice(1).toLowerCase();
const safeDecode = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
const RIOT_ID = /^[^#]{3,16}#[\p{L}\p{N}]{2,5}$/u;
const isUrl = (s) => { try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; } };

// ── Ranks ────────────────────────────────────────────────────
// Every rank is read into { text, score }. score only compares players of the SAME game (for sorting and filters);
// it is never used to decide anything on its own.
const DL_TIERS = ['INITIATE', 'SEEKER', 'ALCHEMIST', 'ARCANIST', 'RITUALIST', 'EMISSARY', 'ARCHON', 'ORACLE', 'PHANTOM', 'ASCENDANT', 'ETERNUS'];
const ALIASES = {
  PLAT: 'PLATINUM', P: 'PLATINUM', EM: 'EMERALD', EMMY: 'EMERALD', DIA: 'DIAMOND', D: 'DIAMOND', GM: 'GRANDMASTER', CHALL: 'CHALLENGER',
  ASC: 'ASCENDANT', IMM: 'IMMORTAL', IMMO: 'IMMORTAL', RAD: 'RADIANT', CHAMP: 'CHAMPION', M: 'MASTER',
};
const UNRANKED_WORDS = /^(unranked|none|no rank|not ranked|-|n\/a|placements?)$/i;

/** Read "Diamond 2 45 LP" / "Emerald 4" / "Immortal 1" / "GM 5" with a tier list → { tier, div, lp } | { unranked } | null */
function readTier(text, tiers, { maxDiv = 4 } = {}) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (UNRANKED_WORDS.test(s)) return { unranked: true };
  const m = s.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').match(/([A-Z]+)\s*([0-9]+)?(?:\s+([0-9]+)\s*(?:LP|RR)?)?/);
  if (!m) return null;
  let tier = ALIASES[m[1]] ?? m[1];
  if (!tiers.includes(tier)) tier = tiers.find((t) => t.startsWith(m[1]) && m[1].length >= 3) ?? null;
  if (!tier) return null;
  const div = m[2] != null ? Number(m[2]) : null;
  if (div != null && (div < 1 || div > Math.max(maxDiv, 6))) return { tier, div: null, lp: div }; // "Master 250"
  return { tier, div, lp: m[3] != null ? Number(m[3]) : null };
}

const RANKS = {
  /** League: Iron 4 … Challenger. 4 = lowest division. */
  lol: (text) => {
    const r = readTier(text, LOL_TIERS);
    if (!r) return null;
    if (r.unranked) return { text: 'Unranked', score: -1 };
    const idx = LOL_TIERS.indexOf(r.tier);
    const apex = idx >= 7;
    const score = apex ? 2800 + (r.lp ?? 0) : idx * 400 + (4 - (r.div ?? 4)) * 100 + Math.min(r.lp ?? 0, 99);
    return { text: apex ? `${cap(r.tier)}${r.lp ? ` ${r.lp} LP` : ''}` : `${cap(r.tier)} ${r.div ?? 4}${r.lp ? ` (${r.lp} LP)` : ''}`, score, tier: r.tier };
  },
  /** Valorant: Iron 1 … Radiant. 3 = highest division. */
  val: (text) => {
    const r = readTier(text, VAL_TIERS, { maxDiv: 3 });
    if (!r) return null;
    if (r.unranked) return { text: 'Unranked', score: -1 };
    const idx = VAL_TIERS.indexOf(r.tier);
    if (r.tier === 'RADIANT') return { text: `Radiant${r.lp ? ` ${r.lp} RR` : ''}`, score: 2400 + (r.lp ?? 0), tier: r.tier };
    return { text: `${cap(r.tier)} ${r.div ?? 1}`, score: idx * 300 + ((r.div ?? 1) - 1) * 100, tier: r.tier };
  },
  /** Overwatch: Bronze 5 … Champion 1. 1 = highest division. */
  ow: (text) => {
    const r = readTier(text, OW_TIERS, { maxDiv: 5 });
    if (!r) return null;
    if (r.unranked) return { text: 'Unranked', score: -1 };
    return { text: `${cap(r.tier)} ${r.div ?? 5}`, score: OW_TIERS.indexOf(r.tier) * 500 + (5 - (r.div ?? 5)) * 100, tier: r.tier };
  },
  /** Deadlock: Initiate 1 … Eternus 6. 6 = highest division. */
  deadlock: (text) => {
    const r = readTier(text, DL_TIERS, { maxDiv: 6 });
    if (!r) return null;
    if (r.unranked) return { text: 'Unranked', score: -1 };
    return { text: `${cap(r.tier)} ${r.div ?? 1}`, score: DL_TIERS.indexOf(r.tier) * 600 + ((r.div ?? 1) - 1) * 100, tier: r.tier };
  },
  /** CS2: FACEIT level 1–10 and/or a Premier rating (e.g. 15 400). Either is fine; FACEIT counts first when both are there. */
  cs2: (text) => {
    const s = String(text ?? '').trim();
    if (!s) return null;
    if (UNRANKED_WORDS.test(s)) return { text: 'Unranked', score: -1 };
    const lvl = s.match(/(?:faceit|level|lvl|lv)\s*([0-9]{1,2})\b/i) ?? (/^\s*([0-9]{1,2})\s*$/.test(s) ? s.match(/([0-9]{1,2})/) : null);
    const prem = s.replace(/[\s,.]/g, '').match(/([0-9]{4,5})/);
    const level = lvl && Number(lvl[1]) >= 1 && Number(lvl[1]) <= 10 ? Number(lvl[1]) : null;
    const rating = prem ? Number(prem[1]) : null;
    if (level == null && rating == null) return null;
    const bits = [level != null ? `FACEIT ${level}` : null, rating != null ? `Premier ${rating.toLocaleString('en-US').replace(/,/g, ' ')}` : null].filter(Boolean);
    // FACEIT 10 ≈ Premier 25 000 — a rough common scale, only for sorting
    const score = level != null ? level * 250 : Math.round(Math.min(rating, 35_000) / 10);
    return { text: bits.join(' · '), score };
  },
};
/** What the rank boxes accept, for error messages. */
const RANK_HELP = {
  lol: '`Diamond 2`, `Emerald 4 50 LP`, `Master 250 LP` or `Unranked`',
  val: '`Immortal 2`, `Ascendant 3`, `Radiant 450 RR` or `Unranked`',
  ow: '`Master 3`, `GM 5`, `Plat 1` or `Unranked`',
  deadlock: '`Oracle 4`, `Archon 2`, `Eternus 1` or `Unranked`',
  cs2: '`FACEIT 8`, `Premier 18 500`, `FACEIT 7 / Premier 16 000` or `Unranked`',
};

// ── Links ────────────────────────────────────────────────────
function parseOpgg(input) {
  const s = String(input ?? '').trim();
  const m = s.match(/op\.gg\/(?:lol\/)?summoners?\/([a-z0-9]+)\/([^/?#]+)/i);
  if (!m) return null;
  const nameTag = safeDecode(m[2]).replace(/\+/g, ' ').trim();
  const dash = nameTag.lastIndexOf('-');
  const riotId = dash > 0 ? `${nameTag.slice(0, dash)}#${nameTag.slice(dash + 1)}` : null;
  return { region: m[1].toLowerCase(), riotId };
}
const opggUrl = (riotId, region = 'euw') => { const [n, t] = String(riotId).split('#'); return `https://op.gg/lol/summoners/${region}/${encodeURIComponent(n)}-${encodeURIComponent(t ?? '')}`; };
const valTrackerUrl = (riotId) => `https://tracker.gg/valorant/profile/riot/${encodeURIComponent(riotId)}/overview`;
const owTrackerUrl = (tag) => `https://tracker.gg/overwatch/profile/battlenet/${encodeURIComponent(tag)}/overview`;

const GAMES = {
  lol: {
    key: 'lol', name: 'League of Legends', short: 'LoL', emoji: '⚔️', teamSize: 5, sides: ['Blue', 'Red'],
    roles: [{ id: 'top', label: 'Top' }, { id: 'jungle', label: 'Jungle' }, { id: 'mid', label: 'Mid' }, { id: 'adc', label: 'ADC' }, { id: 'support', label: 'Support' }],
    needsRoles: ['top', 'jungle', 'mid', 'adc', 'support'],
    slots: [{ id: 'top', label: 'Top', role: 'top' }, { id: 'jungle', label: 'Jungle', role: 'jungle' }, { id: 'mid', label: 'Mid', role: 'mid' }, { id: 'adc', label: 'ADC', role: 'adc' }, { id: 'support', label: 'Support', role: 'support' }],
    account: [
      { id: 'riotId', label: 'Riot ID', hint: 'Your in-game name with the tag, e.g. Name#EUW', placeholder: 'Name#TAG', max: 30 },
      { id: 'link', label: 'OP.GG profile link', hint: 'Search yourself on op.gg and paste the address', placeholder: 'https://op.gg/lol/summoners/euw/Name-TAG', max: 200 },
      { id: 'current', label: 'Current Solo/Duo rank', hint: 'e.g. Emerald 2 or Master 120 LP', placeholder: 'Emerald 2', max: 30 },
      { id: 'peak', label: 'Peak Solo/Duo rank THIS season', hint: 'Highest this season (not all-time)', placeholder: 'Diamond 4', max: 30 },
    ],
    rankFields: { current: 'current', peak: 'peak' },
    validate(a) {
      a.riotId = String(a.riotId ?? '').trim().replace(/\s*#\s*/, '#');
      const fromLink = parseOpgg(a.link);
      if (!a.link || !fromLink) return 'Please paste your **OP.GG profile link**, e.g. `https://op.gg/lol/summoners/euw/Name-TAG`.';
      if (!RIOT_ID.test(a.riotId) && fromLink.riotId && RIOT_ID.test(fromLink.riotId)) a.riotId = fromLink.riotId;
      if (!RIOT_ID.test(a.riotId)) return 'Your **Riot ID** should look like `Name#TAG` (the part after # is your tag).';
      a.region = fromLink.region;
      a.link = opggUrl(a.riotId, a.region);
      return null;
    },
    ign: (a) => a.riotId,
    links: (a) => [{ label: 'OP.GG', url: a.link || (a.riotId ? opggUrl(a.riotId) : null) }].filter((l) => l.url),
    multiLink: (list) => {
      const ids = list.map((a) => a?.riotId).filter(Boolean);
      return ids.length ? { label: 'Multi OP.GG', url: `https://op.gg/lol/multisearch/euw?summoners=${encodeURIComponent(ids.join(','))}` } : null;
    },
    fromInhouse: (p) => (p ? { riotId: p.riotId, link: p.link, peak: ihRankText('lol', p), roles: p.roles } : null),
  },
  val: {
    key: 'val', name: 'Valorant', short: 'VAL', emoji: '🎯', teamSize: 5, sides: ['Blue', 'Red'],
    roles: [{ id: 'duelist', label: 'Duelist' }, { id: 'initiator', label: 'Initiator' }, { id: 'controller', label: 'Controller' }, { id: 'sentinel', label: 'Sentinel' }, { id: 'flex', label: 'Flex' }],
    needsRoles: ['duelist', 'initiator', 'controller', 'sentinel'],
    slots: [{ id: 'p1', label: 'Duelist', role: 'duelist' }, { id: 'p2', label: 'Initiator', role: 'initiator' }, { id: 'p3', label: 'Controller', role: 'controller' }, { id: 'p4', label: 'Sentinel', role: 'sentinel' }, { id: 'p5', label: 'Flex', role: 'flex' }],
    account: [
      { id: 'riotId', label: 'Riot ID', hint: 'Your in-game name with the tag', placeholder: 'Name#TAG', max: 30 },
      { id: 'link', label: 'Tracker.gg profile link', hint: 'tracker.gg/valorant: search yourself and paste the address', placeholder: 'https://tracker.gg/valorant/profile/riot/Name%23TAG/overview', max: 200 },
      { id: 'current', label: 'Current competitive rank', hint: 'e.g. Ascendant 2', placeholder: 'Ascendant 2', max: 30 },
      { id: 'peak', label: 'Peak rank THIS act / episode', hint: 'Highest in the current act (not all-time)', placeholder: 'Immortal 1', max: 30 },
      { id: 'agents', label: 'Preferred agents (optional)', hint: 'A few names is enough', placeholder: 'Omen, Viper, Killjoy', max: 100, required: false },
    ],
    rankFields: { current: 'current', peak: 'peak' },
    validate(a) {
      a.riotId = String(a.riotId ?? '').trim().replace(/\s*#\s*/, '#');
      const m = String(a.link ?? '').match(/tracker\.gg\/valorant\/profile\/riot\/([^/?#]+)/i);
      if (!m) return 'Please paste your **tracker.gg Valorant link**, e.g. `https://tracker.gg/valorant/profile/riot/Name%23TAG/overview`.';
      if (!RIOT_ID.test(a.riotId)) { const fromLink = safeDecode(m[1]).trim(); if (RIOT_ID.test(fromLink)) a.riotId = fromLink; }
      if (!RIOT_ID.test(a.riotId)) return 'Your **Riot ID** should look like `Name#TAG`.';
      a.link = valTrackerUrl(a.riotId);
      return null;
    },
    ign: (a) => a.riotId,
    links: (a) => [{ label: 'Tracker.gg', url: a.link || (a.riotId ? valTrackerUrl(a.riotId) : null) }].filter((l) => l.url),
    fromInhouse: (p) => (p ? { riotId: p.riotId, link: p.link, peak: ihRankText('val', p) } : null),
  },
  cs2: {
    key: 'cs2', name: 'Counter-Strike 2', short: 'CS2', emoji: '💣', teamSize: 5, sides: ['CT', 'T'],
    roles: [{ id: 'entry', label: 'Entry' }, { id: 'awp', label: 'AWPer' }, { id: 'support', label: 'Support' }, { id: 'lurker', label: 'Lurker' }, { id: 'igl', label: 'IGL' }, { id: 'rifler', label: 'Rifler / Flex' }],
    needsRoles: ['awp', 'igl'],
    slots: [{ id: 'p1', label: 'Entry', role: 'entry' }, { id: 'p2', label: 'AWPer', role: 'awp' }, { id: 'p3', label: 'Support', role: 'support' }, { id: 'p4', label: 'Lurker', role: 'lurker' }, { id: 'p5', label: 'IGL', role: 'igl' }],
    account: [
      { id: 'steam', label: 'Steam profile link', hint: 'steamcommunity.com/id/… or /profiles/…', placeholder: 'https://steamcommunity.com/id/yourname', max: 200 },
      { id: 'faceit', label: 'FACEIT profile (optional)', hint: 'Leave empty if you only play Premier', placeholder: 'https://www.faceit.com/en/players/yourname', max: 200, required: false },
      { id: 'current', label: 'Current FACEIT level / Premier rating', hint: 'One or both, e.g. "FACEIT 8" or "Premier 18 500"', placeholder: 'FACEIT 8 / Premier 18 500', max: 40 },
      { id: 'peak', label: 'Peak this season (optional)', hint: 'Highest FACEIT level or Premier rating this season', placeholder: 'Premier 19 200', max: 40, required: false },
    ],
    rankFields: { current: 'current', peak: 'peak' },
    validate(a) {
      a.steam = String(a.steam ?? '').trim();
      if (!/steamcommunity\.com\/(id|profiles)\/[^/\s]+/i.test(a.steam) || !isUrl(a.steam)) return 'Please paste your **Steam profile link**, e.g. `https://steamcommunity.com/id/yourname`.';
      a.faceit = String(a.faceit ?? '').trim();
      if (a.faceit && !/^[\w-]{2,32}$/.test(a.faceit) && !/faceit\.com\/[a-z-]*\/?players\/[^/\s]+/i.test(a.faceit)) return 'That **FACEIT** link doesn\'t look like a profile. Leave it empty if you only play Premier.';
      if (a.faceit && /^[\w-]{2,32}$/.test(a.faceit)) a.faceit = `https://www.faceit.com/en/players/${a.faceit}`;
      return null;
    },
    ign: (a) => { const m = String(a.faceit ?? '').match(/players\/([^/?#\s]+)/i) ?? String(a.steam ?? '').match(/(?:id|profiles)\/([^/?#\s]+)/i); return m ? safeDecode(m[1]) : 'Steam player'; },
    links: (a) => [{ label: 'Steam', url: a.steam }, { label: 'FACEIT', url: a.faceit }].filter((l) => l.url),
  },
  ow: {
    key: 'ow', name: 'Overwatch', short: 'OW', emoji: '🦾', teamSize: 5, sides: ['Blue', 'Red'],
    roles: [{ id: 'tank', label: 'Tank' }, { id: 'dps', label: 'DPS' }, { id: 'support', label: 'Support' }, { id: 'flex', label: 'Flex' }],
    needsRoles: ['tank', 'dps', 'support'],
    slots: [{ id: 'tank', label: 'Tank', role: 'tank' }, { id: 'dps1', label: 'DPS', role: 'dps' }, { id: 'dps2', label: 'DPS', role: 'dps' }, { id: 'sup1', label: 'Support', role: 'support' }, { id: 'sup2', label: 'Support', role: 'support' }],
    account: [
      { id: 'battletag', label: 'BattleTag', hint: 'Name#12345', placeholder: 'Name#12345', max: 30 },
      { id: 'link', label: 'Tracker.gg profile (optional)', hint: 'Make your career profile public so managers can see it', placeholder: 'https://tracker.gg/overwatch/profile/battlenet/Name%2312345/overview', max: 200, required: false },
      { id: 'current', label: 'Current rank (your main role)', hint: 'e.g. Diamond 2', placeholder: 'Diamond 2', max: 30 },
      { id: 'peak', label: 'Peak rank THIS season', hint: 'Highest this season, your main role', placeholder: 'Master 5', max: 30 },
    ],
    rankFields: { current: 'current', peak: 'peak' },
    validate(a) {
      let tag = String(a.battletag ?? '').trim();
      const m = String(a.link ?? '').match(/tracker\.gg\/overwatch\/profile\/[a-z]+\/([^/?#\s]+)/i);
      if (!/^[^\s#/]{2,12}#\d{3,6}$/u.test(tag) && m) tag = safeDecode(m[1]).replace(/-(\d{3,6})$/, '#$1');
      if (!/^[^\s#/]{2,12}#\d{3,6}$/u.test(tag)) return 'Your **BattleTag** should look like `Name#12345`.';
      a.battletag = tag;
      a.link = owTrackerUrl(tag);
      return null;
    },
    ign: (a) => a.battletag,
    links: (a) => [{ label: 'Tracker.gg', url: a.link || (a.battletag ? owTrackerUrl(a.battletag) : null) }].filter((l) => l.url),
    fromInhouse: (p) => {
      if (!p) return null;
      const main = p.roles?.[0];
      return { battletag: p.battletag, link: p.battletag ? owTrackerUrl(p.battletag) : p.link, peak: main ? ihRankText('ow', p, main) : null, roles: p.roles };
    },
  },
  deadlock: {
    key: 'deadlock', name: 'Deadlock', short: 'DL', emoji: '🔮', teamSize: 6, sides: ['Amber', 'Sapphire'],
    roles: [{ id: 'carry', label: 'Carry' }, { id: 'frontline', label: 'Frontline' }, { id: 'support', label: 'Support' }, { id: 'flex', label: 'Flex' }],
    needsRoles: ['carry', 'support'],
    slots: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `p${n}`, label: `Player ${n}` })),
    account: [
      { id: 'steam', label: 'Steam profile link', hint: 'steamcommunity.com/id/… or /profiles/…', placeholder: 'https://steamcommunity.com/id/yourname', max: 200 },
      { id: 'tracker', label: 'Stats profile link (optional)', hint: 'e.g. your statlocker.gg or tracklock.gg page', placeholder: 'https://statlocker.gg/profile/…', max: 200, required: false },
      { id: 'current', label: 'Current rank', hint: 'e.g. Oracle 4 (or Unranked)', placeholder: 'Oracle 4', max: 30 },
      { id: 'peak', label: 'Peak rank THIS season', hint: 'Highest this season', placeholder: 'Phantom 2', max: 30 },
      { id: 'heroes', label: 'Main heroes (optional)', hint: 'A few names is enough', placeholder: 'Haze, Dynamo, Abrams', max: 100, required: false },
    ],
    rankFields: { current: 'current', peak: 'peak' },
    validate(a) {
      a.steam = String(a.steam ?? '').trim();
      if (!/steamcommunity\.com\/(id|profiles)\/[^/\s]+/i.test(a.steam) || !isUrl(a.steam)) return 'Please paste your **Steam profile link**, e.g. `https://steamcommunity.com/id/yourname`.';
      a.tracker = String(a.tracker ?? '').trim();
      if (a.tracker && !isUrl(a.tracker)) return 'The stats link should be a full web address (starting with https://), or leave it empty.';
      return null;
    },
    ign: (a) => { const m = String(a.steam ?? '').match(/(?:id|profiles)\/([^/?#\s]+)/i); return m ? safeDecode(m[1]) : 'Steam player'; },
    links: (a) => [{ label: 'Steam', url: a.steam }, { label: 'Stats', url: a.tracker }].filter((l) => l.url),
  },
};

const ORDER = ['lol', 'val', 'cs2', 'ow', 'deadlock'];
for (const k of ORDER) {
  GAMES[k].rank = RANKS[k];
  GAMES[k].rankHelp = RANK_HELP[k];
  GAMES[k].logo = () => IH_GAMES[k]?.logo ?? GAMES[k].emoji; // the real game logo emoji when the bot has one
}

/** Rank filters for staff lists: "Diamond and above" etc. (score thresholds per game). */
function rankBands(game) {
  const g = GAMES[game];
  if (game === 'cs2') return [3, 5, 7, 9].map((lvl) => ({ id: `r${lvl * 250}`, label: `FACEIT ${lvl}+ (or similar Premier)`, min: lvl * 250 }));
  const tiers = { lol: LOL_TIERS, val: VAL_TIERS, ow: OW_TIERS, deadlock: DL_TIERS }[game] ?? [];
  const pick = { lol: ['GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER'], val: ['GOLD', 'PLATINUM', 'DIAMOND', 'ASCENDANT', 'IMMORTAL'], ow: ['GOLD', 'PLATINUM', 'DIAMOND', 'MASTER', 'GRANDMASTER'], deadlock: ['ALCHEMIST', 'RITUALIST', 'ARCHON', 'ORACLE', 'PHANTOM'] }[game] ?? [];
  return pick.map((t) => {
    const r = g.rank(`${t} ${game === 'lol' ? 4 : game === 'ow' ? 5 : 1}`);
    return { id: `r${r?.score ?? 0}`, label: `${cap(t)} and above`, min: r?.score ?? 0 };
  }).filter((b) => tiers.length);
}

const roleLabel = (game, id) => (id ? GAMES[game]?.roles.find((r) => r.id === id)?.label ?? cap(id) : 'None');

module.exports = { GAMES, ORDER, RANKS, rankBands, roleLabel, readTier, parseOpgg, opggUrl, DL_TIERS, cap, isUrl };
