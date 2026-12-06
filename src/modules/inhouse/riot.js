// Background Riot rank refresh for registered League players (needs RIOT_API_KEY).

const { EmbedBuilder } = require('discord.js');
const store = require('../../store');
const { LOL_TIERS, rating, rankText, profileUrl, cap } = require('./games');
const { lolAccount, lolRankByPuuid } = require('./rankcheck');
const Core = require('./core');

// ── 🎉 Riot rank tracking (needs RIOT_API_KEY) ──────────────
// A few registered League players are checked every 30 s, so everyone is refreshed
// about every 6 hours without hitting Riot's rate limits. It:
//  • keeps their current Solo/Duo rank for /profile and /stats
//  • raises their registered peak automatically if they climb above it
//  • posts a 🎉 rank-up when they reach a new tier (if a rank-up channel is set)
const RIOT_BATCH = 8;
const RIOT_RECHECK_HOURS = 6;
const liveText = (live) => (!live ? null : live.tier ? rankText('lol', { tier: live.tier, div: live.div, lp: live.lp }) : live.unranked ? 'Unranked' : null);

const riotBusy = new Set(); // servers whose rank refresh is still running
async function riotTick(client, gid) {
  if (!process.env.RIOT_API_KEY) return false;
  const data = Core.ih(gid);
  const now = Date.now();
  const due = Object.entries(data.players)
    .filter(([u, p]) => !Core.isDummy(u) && p.lol?.riotId && now - (p.lol.live?.at ?? 0) > RIOT_RECHECK_HOURS * 3_600_000)
    .sort((a, b) => (a[1].lol.live?.at ?? 0) - (b[1].lol.live?.at ?? 0))
    .slice(0, RIOT_BATCH);
  if (!due.length) return false;
  for (const [uid, p] of due) {
    const prof = p.lol;
    if (!prof.puuid) {
      const acc = await lolAccount(prof.riotId, { background: true });
      if (acc.notFound) { prof.live = { missing: true, at: now }; continue; }
      if (!acc.puuid) break; // Riot is down or rate-limited → try again next time
      prof.puuid = acc.puuid;
    }
    const r = await lolRankByPuuid(prof.puuid, { background: true });
    if (r.error) break; // rate limit or outage → the rest wait for the next round
    const prev = prof.live;
    prof.live = r.tier ? { tier: r.tier, div: r.div, lp: r.lp, wins: r.wins, losses: r.losses, at: now }
      : r.unranked ? { unranked: true, at: now } : { missing: true, at: now };
    if (!r.tier) continue;
    const apex = LOL_TIERS.indexOf(r.tier) >= 7;
    // 📈 Climbed above the registered peak → the peak follows
    const peak = rating('lol', { ...prof, adjust: 0, learned: 0 });
    const now2 = rating('lol', { tier: r.tier, div: r.div, lp: r.lp });
    if (now2 > peak) {
      const before = rankText('lol', prof);
      Object.assign(prof, { tier: r.tier, div: apex ? null : r.div, lp: r.lp });
      Core.log(client, gid, `📈 <@${uid}>'s League peak was raised automatically: ${before} ➜ **${rankText('lol', prof)}** (their current Solo/Duo rank)`);
    }
    // 🎉 New tier
    if (prev?.tier && LOL_TIERS.indexOf(r.tier) > LOL_TIERS.indexOf(prev.tier) && data.rankupChannelId) {
      const ch = await client.channels.fetch(data.rankupChannelId).catch(() => null);
      await ch?.send({
        embeds: [new EmbedBuilder().setColor(0xf5c542).setTitle(`🎉 ${cap(r.tier)}!`)
          .setDescription(`<@${uid}> just climbed from **${cap(prev.tier)}** to **${rankText('lol', { tier: r.tier, div: r.div, lp: r.lp })}** in Solo/Duo! GG 🎉\n-# [${prof.riotId}](${profileUrl('lol', prof)})`)],
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
  }
  store.save();
  return true;
}

Object.assign(module.exports, {
  RIOT_BATCH, RIOT_RECHECK_HOURS, liveText, riotBusy, riotTick,
});
