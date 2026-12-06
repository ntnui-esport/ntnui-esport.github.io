// Looks up a player's CURRENT rank so staff can compare it with the peak rank they registered.
//
// • League of Legends: official Riot API. Needs RIOT_API_KEY in bot.env
//   (a free "personal" key from developer.riotgames.com). Without a key the check is skipped.
// • Overwatch: the free community OverFast API (reads public career profiles). Best effort:
//   private profiles can't be read, and the service isn't official, so it may stop working.
// • Valorant: no rank data is available to small bots, so it isn't checked.

const http = require('../../util/http');
const ROMAN = { I: 1, II: 2, III: 3, IV: 4 };

// Riot's limits for a personal / development key: 20 requests per second and 100 per 2 minutes.
// Requests wait for a free slot instead of failing, so several people registering at once is fine.
http.configure('riot', { limits: [{ max: 18, ms: 1000 }, { max: 95, ms: 120_000 }] });
http.configure('overfast', { limits: [{ max: 5, ms: 1000 }] });

/** GET as JSON → { status, body, kind } (never throws). Background jobs pass { background: true } to give up sooner. */
async function getJson(url, headers = {}, { service = 'web', background = false } = {}) {
  const r = await http.request(url, { service, headers, timeoutMs: 7000, retries: background ? 1 : 2, maxWaitMs: background ? 2000 : 15_000 });
  return { status: r.status, body: r.body, kind: r.kind };
}
const riot = (url, key, opts = {}) => getJson(url, { 'X-Riot-Token': key }, { ...opts, service: 'riot' });
/** A clear message for each kind of failure (never includes the key). */
function riotProblem(r) {
  if (r.kind === 'auth') return { error: 'The Riot API key is invalid or expired — check RIOT_API_KEY in bot.env.', kind: 'auth', status: r.status };
  if (r.kind === 'rate_limited') return { error: 'Riot is busy right now (rate limit) — try again in a minute.', kind: 'rate_limited', status: 429 };
  return { error: `Riot API didn't answer (${r.status ? `status ${r.status}` : 'timeout'}) — probably a short outage, try again later.`, kind: 'outage', status: r.status };
}

/** Riot ID → { puuid, gameName, tagLine } | { notFound } | { error } | { skipped } */
async function lolAccount(riotId, opts = {}) {
  const key = process.env.RIOT_API_KEY?.trim();
  if (!key) return { skipped: 'No RIOT_API_KEY in bot.env' };
  const [name, tag] = String(riotId).split('#');
  if (!name || !tag) return { notFound: true };
  const acc = await riot(`https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(name)}/${encodeURIComponent(tag)}`, key, opts);
  if (acc.kind === 'not_found' || acc.kind === 'bad_request') return { notFound: true };
  if (acc.kind !== 'ok' || !acc.body?.puuid) return riotProblem(acc);
  return { puuid: acc.body.puuid, gameName: acc.body.gameName, tagLine: acc.body.tagLine };
}

/** PUUID → { tier, div, lp, wins, losses } | { unranked } | { notOnEuw } | { error } */
async function lolRankByPuuid(puuid, opts = {}) {
  const key = process.env.RIOT_API_KEY?.trim();
  if (!key) return { error: 'No RIOT_API_KEY', kind: 'auth' };
  const id = encodeURIComponent(String(puuid));
  let entries = await riot(`https://euw1.api.riotgames.com/lol/league/v4/entries/by-puuid/${id}`, key, opts);
  if (entries.kind === 'rate_limited' || entries.kind === 'auth' || entries.kind === 'outage') return riotProblem(entries);
  if (entries.kind !== 'ok') {
    // Older route: PUUID → summoner id → entries
    const sum = await riot(`https://euw1.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${id}`, key, opts);
    if (sum.kind === 'not_found') return { notOnEuw: true };
    if (sum.kind !== 'ok') return riotProblem(sum);
    if (sum.body?.id) entries = await riot(`https://euw1.api.riotgames.com/lol/league/v4/entries/by-summoner/${encodeURIComponent(sum.body.id)}`, key, opts);
  }
  if (entries.kind !== 'ok' || !Array.isArray(entries.body)) return riotProblem(entries);
  const solo = entries.body.find((q) => q.queueType === 'RANKED_SOLO_5x5');
  if (!solo) return { unranked: true };
  return { tier: solo.tier, div: ROMAN[solo.rank] ?? 1, lp: solo.leaguePoints ?? 0, wins: solo.wins ?? 0, losses: solo.losses ?? 0 };
}

/** → { tier, div, lp, wins, losses } | { unranked } | { notFound } | { error } | { skipped } */
async function lolCurrentRank(riotId, puuid = null) {
  if (!process.env.RIOT_API_KEY?.trim()) return { skipped: 'No RIOT_API_KEY in bot.env' };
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
  const r = await getJson(`https://overfast-api.tekrop.fr/players/${encodeURIComponent(id)}/summary`, {}, { service: 'overfast' });
  if (r.kind === 'not_found') return { notFound: true };
  if (r.kind === 'rate_limited') return { error: 'The Overwatch lookup service is busy — try again in a minute.' };
  if (r.kind !== 'ok' || !r.body) return { error: `Overwatch lookup service didn't answer (${r.status ? `status ${r.status}` : 'timeout'}).` };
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
