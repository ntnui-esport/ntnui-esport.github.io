// Game definitions for the inhouse system: ranks → rating points, roles, profile links, default map pools.
// Ratings are only used to compare players WITHIN the same game.

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

// ── League of Legends ───────────────────────────────────────
// Iron 4 = 0 … each division = 100 points, so Master 0 LP = 2800. Apex tiers use LP on top.
const LOL_TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'];
const LOL_APEX_FLOOR = { MASTER: 0, GRANDMASTER: 400, CHALLENGER: 800 }; // rough LP where each apex tier starts
const LOL_REGIONS = { euw: 'EUW', eune: 'EUNE', na: 'NA', kr: 'KR', br: 'BR', lan: 'LAN', las: 'LAS', oce: 'OCE', tr: 'TR', ru: 'RU', jp: 'JP' };

// ── Valorant ────────────────────────────────────────────────
const VAL_TIERS = ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND', 'ASCENDANT', 'IMMORTAL', 'RADIANT'];

// ── Overwatch ───────────────────────────────────────────────
// Emerald is included in case your season has it (sits between Platinum and Diamond).
const OW_TIERS = ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHAMPION'];

const GAMES = {
  lol: {
    key: 'lol',
    name: 'League of Legends',
    short: 'LoL',
    queueLabel: 'EUW Queue',
    emoji: '⚔️',
    color: 0xc89b3c,
    teamSize: 5,
    // How many of each role ONE team needs
    roles: [
      { id: 'top', label: 'Top', emoji: '🛡️', perTeam: 1 },
      { id: 'jungle', label: 'Jungle', emoji: '🌿', perTeam: 1 },
      { id: 'mid', label: 'Mid', emoji: '✨', perTeam: 1 },
      { id: 'adc', label: 'ADC', emoji: '🏹', perTeam: 1 },
      { id: 'support', label: 'Support', emoji: '💖', perTeam: 1 },
    ],
    fill: { label: 'Fill', emoji: '🎲' },
    // Fill restricted to Master+ (matches your inhouse rules). Set to null to allow everyone.
    fillMinTier: 'MASTER',
    tiers: LOL_TIERS,
    hasMaps: false,
    drafter: 'https://drafter.lol/',
  },
  ow: {
    key: 'ow',
    name: 'Overwatch',
    short: 'OW',
    queueLabel: 'Europe Queue',
    emoji: '🦾',
    color: 0xf99e1a,
    teamSize: 5,
    roles: [
      { id: 'tank', label: 'Tank', emoji: '🛡️', perTeam: 1 },
      { id: 'dps', label: 'DPS', emoji: '💥', perTeam: 2 },
      { id: 'support', label: 'Support', emoji: '➕', perTeam: 2 },
    ],
    fill: { label: 'Flex', emoji: '🎲' },
    fillMinTier: null,
    tiers: OW_TIERS,
    hasMaps: true,
    defaultMaps: [
      'Control: Antarctic Peninsula', 'Control: Busan', 'Control: Ilios', 'Control: Lijiang Tower', 'Control: Nepal', 'Control: Oasis', 'Control: Samoa',
      'Escort: Circuit Royal', 'Escort: Dorado', 'Escort: Havana', 'Escort: Junkertown', 'Escort: Rialto', 'Escort: Route 66', 'Escort: Shambali Monastery', 'Escort: Watchpoint: Gibraltar',
      'Hybrid: Blizzard World', 'Hybrid: Eichenwalde', 'Hybrid: Hollywood', "Hybrid: King's Row", 'Hybrid: Midtown', 'Hybrid: Numbani', 'Hybrid: Paraíso',
      'Push: Colosseo', 'Push: Esperança', 'Push: New Queen Street', 'Push: Runasapi',
      'Flashpoint: New Junk City', 'Flashpoint: Suravasa', 'Flashpoint: Aatlis',
    ],
  },
  val: {
    key: 'val',
    name: 'Valorant',
    short: 'VAL',
    queueLabel: 'EU Queue',
    emoji: '🎯',
    color: 0xff4655,
    teamSize: 5,
    roles: [], // no role queue — anyone can play anything
    fill: null,
    fillMinTier: null,
    tiers: VAL_TIERS,
    hasMaps: true,
    // All 13 standard maps (Summit added June 2026) — adjust with /inhouse maps
    defaultMaps: ['Abyss', 'Ascent', 'Bind', 'Breeze', 'Corrode', 'Fracture', 'Haven', 'Icebox', 'Lotus', 'Pearl', 'Split', 'Summit', 'Sunset'],
  },
};

// ── Ratings ─────────────────────────────────────────────────
// "Unranked" players are balanced as the rank set in config (inhouse.unrankedAs)
const UNRANKED = 'UNRANKED';
const unrankedAs = (game) => require('../../config').inhouse?.unrankedAs?.[game] ?? { tier: 'SILVER', div: 1 };
const isUnranked = (x) => x?.tier === UNRANKED;
const tierDiv = (r) => (!r ? '' : isUnranked(r) ? 'Unranked' : `${cap(r.tier)} ${r.div}`);

function lolRating(p) {
  if (isUnranked(p)) return lolRating({ ...unrankedAs('lol'), lp: 0 });
  const idx = LOL_TIERS.indexOf(p.tier);
  if (idx >= 7) return 2800 + Math.max(p.lp ?? 0, LOL_APEX_FLOOR[p.tier]);
  return idx * 400 + (4 - (p.div ?? 4)) * 100 + Math.min(Math.max(p.lp ?? 0, 0), 99);
}
function valRating(p) {
  if (isUnranked(p)) return valRating({ ...unrankedAs('val'), rr: 0 });
  const idx = VAL_TIERS.indexOf(p.tier);
  if (p.tier === 'RADIANT') return 2400 + Math.round((p.rr ?? 0) / 2);
  return idx * 300 + ((p.div ?? 1) - 1) * 100 + Math.min(Math.max(p.rr ?? 0, 0), 99);
}
function owRankRating(r) {
  if (!r) return null;
  if (isUnranked(r)) return owRankRating(unrankedAs('ow'));
  return OW_TIERS.indexOf(r.tier) * 500 + (5 - (r.div ?? 5)) * 100;
}

// ── League: blend of PEAK and CURRENT rank (current comes from the Riot API, checked every ~6 h) ──
// Normal: 60% peak + 40% current. Few ranked games this season → current counts less (full weight at 20 games).
// Climbed above peak → current counts fully. Far below peak → the drop counts at most 2 tiers (800 points).
const BLEND = { weight: 0.4, fullAtGames: 20, maxDrop: 800, maxAgeDays: 14 };
function lolLive(profile) {
  const l = profile?.live;
  if (!l || l.missing || !l.tier || Date.now() - (l.at ?? 0) > BLEND.maxAgeDays * 86_400_000) return null;
  return l;
}
function lolBlend(profile) {
  const peak = lolRating(profile);
  const live = lolLive(profile);
  if (!live) return peak;
  const cur = lolRating({ tier: live.tier, div: live.div, lp: live.lp });
  const games = (live.wins ?? 0) + (live.losses ?? 0);
  if (isUnranked(profile)) return games >= 5 ? cur : peak; // said "Unranked" but has ranked games now
  if (cur >= peak) return cur;
  const w = BLEND.weight * Math.min(1, games / BLEND.fullAtGames);
  return Math.round(peak * (1 - w) + Math.max(cur, peak - BLEND.maxDrop) * w);
}
const LOL_SHORT = { IRON: 'I', BRONZE: 'B', SILVER: 'S', GOLD: 'G', PLATINUM: 'P', EMERALD: 'E', DIAMOND: 'D', MASTER: 'M', GRANDMASTER: 'GM', CHALLENGER: 'C' };
/** "D2", "E4", "M 120 LP" — short League rank for the queue. */
function lolShort(r) {
  if (!r?.tier) return '?';
  return LOL_TIERS.indexOf(r.tier) >= 7 ? `${LOL_SHORT[r.tier]} ${r.lp ?? 0} LP` : `${LOL_SHORT[r.tier]}${r.div ?? ''}`;
}

/** Rating of a registered player for a game (and role, for Overwatch). Includes staff adjustment. */
function rating(game, profile, role) {
  if (!profile) return 0;
  let base;
  if (game === 'lol') base = lolBlend(profile);
  else if (game === 'val') base = valRating(profile);
  else {
    const ranks = profile.ranks ?? {};
    base = owRankRating(ranks[role]);
    if (base == null) {
      // Playing a role they have no rank on → their best rank, minus a penalty
      const known = Object.values(ranks).map(owRankRating).filter((x) => x != null);
      base = known.length ? Math.max(...known) - 400 : 0;
    }
  }
  // + staff adjustment + hidden rating learned from inhouse results
  return Math.max(0, base + (profile.adjust ?? 0) + (profile.learned ?? 0));
}

// ── Display ─────────────────────────────────────────────────
function rankText(game, profile, role) {
  if (!profile) return 'Unregistered';
  if (game !== 'ow' && isUnranked(profile)) return 'Unranked';
  if (game === 'lol') {
    const t = cap(profile.tier);
    return LOL_TIERS.indexOf(profile.tier) >= 7 ? `${t} ${profile.lp ?? 0} LP` : `${t} ${profile.div}${profile.lp ? ` (${profile.lp} LP)` : ''}`;
  }
  if (game === 'val') {
    const t = cap(profile.tier);
    return profile.tier === 'RADIANT' ? `Radiant ${profile.rr ?? 0} RR` : `${t} ${profile.div}`;
  }
  const r = profile.ranks?.[role];
  if (role && r) return tierDiv(r);
  const parts = Object.entries(profile.ranks ?? {}).map(([k, v]) => `${k === 'dps' ? 'DPS' : cap(k)}: ${tierDiv(v)}`);
  return parts.join(' • ') || 'No ranks';
}

const owTrackerUrl = (battletag) => `https://tracker.gg/overwatch/profile/battlenet/${encodeURIComponent(battletag)}/overview`;

function profileUrl(game, profile) {
  if (!profile) return null;
  // Overbuff is dead → Overwatch always links to tracker.gg, even for people who registered with an Overbuff link
  if (game === 'ow' && profile.battletag) return owTrackerUrl(profile.battletag);
  if (profile.link) return profile.link;
  if (game === 'lol') {
    const [name, tag] = profile.riotId.split('#');
    return `https://op.gg/lol/summoners/${profile.region ?? 'euw'}/${encodeURIComponent(name)}-${encodeURIComponent(tag)}`;
  }
  if (game === 'val') return `https://tracker.gg/valorant/profile/riot/${encodeURIComponent(profile.riotId)}/overview`;
  return null;
}

function accountName(game, profile) {
  return game === 'ow' ? profile.battletag : profile.riotId;
}

for (const g of Object.values(GAMES)) g.logo ??= g.emoji; // replaced by the real game logo emoji after start-up

module.exports = {
  owTrackerUrl, owRankRating, lolLive, lolShort, lolBlend, lolRating, tierDiv, isUnranked, UNRANKED, GAMES, LOL_TIERS, VAL_TIERS, OW_TIERS, LOL_REGIONS, rating, rankText, profileUrl, accountName, cap };
