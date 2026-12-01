// Looks up a player's CURRENT rank so staff can compare it with the peak rank they registered.
//
// • League of Legends: official Riot API. Needs RIOT_API_KEY in bot.env
//   (a free "personal" key from developer.riotgames.com). Without a key the check is skipped.
// • Overwatch: the free community OverFast API (reads public career profiles). Best effort:
//   private profiles can't be read, and the service isn't official, so it may stop working.
// • Valorant: no rank data is available to small bots, so it isn't checked.

const TIMEOUT_MS = 7000;
const ROMAN = { I: 1, II: 2, III: 3, IV: 4 };

async function getJson(url, headers = {}) {
  if (typeof fetch !== 'function') return { status: 0, body: null };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'NTNUI-ESport-Inhouse-Bot', ...headers }, signal: ctrl.signal });
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, body };
  } catch {
    return { status: 0, body: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Riot ID → { puuid, gameName, tagLine } | { notFound } | { error } | { skipped } */
async function lolAccount(riotId) {
  const key = process.env.RIOT_API_KEY;
  if (!key) return { skipped: 'No RIOT_API_KEY in bot.env' };
  const [name, tag] = String(riotId).split('#');
  if (!name || !tag) return { notFound: true };
  const acc = await getJson(`https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`, { 'X-Riot-Token': key });
  if (acc.status === 401 || acc.status === 403) return { error: 'The Riot API key is invalid or expired — check RIOT_API_KEY in bot.env.' };
  if (acc.status === 404) return { notFound: true };
  if (acc.status !== 200 || !acc.body?.puuid) return { error: `Riot API didn't answer (status ${acc.status || 'timeout'}).`, status: acc.status };
  return { puuid: acc.body.puuid, gameName: acc.body.gameName, tagLine: acc.body.tagLine };
}

/** PUUID → { tier, div, lp, wins, losses } | { unranked } | { notOnEuw } | { error } */
async function lolRankByPuuid(puuid) {
  const key = process.env.RIOT_API_KEY;
  if (!key) return { error: 'No RIOT_API_KEY' };
  const h = { 'X-Riot-Token': key };
  let entries = await getJson(`https://euw1.api.riotgames.com/lol/league/v4/entries/by-puuid/${puuid}`, h);
  if (entries.status === 429) return { error: 'rate limited', status: 429 };
  if (entries.status !== 200) {
    // Older route: PUUID → summoner id → entries
    const sum = await getJson(`https://euw1.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${puuid}`, h);
    if (sum.status === 404) return { notOnEuw: true };
    if (sum.status === 200 && sum.body?.id) entries = await getJson(`https://euw1.api.riotgames.com/lol/league/v4/entries/by-summoner/${sum.body.id}`, h);
  }
  if (entries.status !== 200 || !Array.isArray(entries.body)) return { error: `Riot API didn't answer (status ${entries.status || 'timeout'}).`, status: entries.status };
  const solo = entries.body.find((q) => q.queueType === 'RANKED_SOLO_5x5');
  if (!solo) return { unranked: true };
  return { tier: solo.tier, div: ROMAN[solo.rank] ?? 1, lp: solo.leaguePoints ?? 0, wins: solo.wins ?? 0, losses: solo.losses ?? 0 };
}

/** → { tier, div, lp, wins, losses } | { unranked } | { notFound } | { error } | { skipped } */
async function lolCurrentRank(riotId, puuid = null) {
  if (!process.env.RIOT_API_KEY) return { skipped: 'No RIOT_API_KEY in bot.env' };
  if (!puuid) {
    const acc = await lolAccount(riotId);
    if (!acc.puuid) return acc;
    puuid = acc.puuid;
  }
  const r = await lolRankByPuuid(puuid);
  if (r.notOnEuw) return { notFound: true, onlyRegion: true };
  return r;
}

/** → { ranks: { tank, dps, support } } | { private } | { notFound } | { error } */
async function owCurrentRanks(battletag) {
  const id = String(battletag).replace('#', '-');
  const r = await getJson(`https://overfast-api.tekrop.fr/players/${encodeURIComponent(id)}/summary`);
  if (r.status === 404) return { notFound: true };
  if (r.status !== 200 || !r.body) return { error: `Overwatch lookup service didn't answer (status ${r.status || 'timeout'}).` };
  if (r.body.privacy && r.body.privacy !== 'public') return { private: true };
  const pc = r.body.competitive?.pc;
  if (!pc) return { private: !r.body.competitive, ranks: {} };
  const conv = (x) => (x?.division ? { tier: String(x.division).toUpperCase(), div: Number(x.tier) || 1 } : null);
  const ranks = {};
  for (const [ours, theirs] of [['tank', 'tank'], ['dps', 'damage'], ['support', 'support']]) {
    const c = conv(pc[theirs]);
    if (c) ranks[ours] = c;
  }
  return { ranks, season: pc.season ?? null };
}

module.exports = { lolCurrentRank, lolAccount, lolRankByPuuid, owCurrentRanks };
