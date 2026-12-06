// Fixing a wrong result after a match has ended: "the other team actually won" (correctResult) or
// "this match shouldn't count" (voidResult). Used by the Staff Control Centre (src/modules/control.js).
//
// Everything a result changed is put back exactly and then done again for the right winner:
//   • wins / losses / streaks / roles / recent games   • hidden rating (learned)
//   • bets, bounties, predictions                       • +20 for playing and the MVP bonus (void only)
// Like finalizeMatch, all of it happens in one go before store.save(), so a crash never leaves half a fix.
//
// Stats: for a player whose LAST game is this match, the copy taken when the match ended (m.settlement) is put
// back as it was. For a player who has played since, only this match's part is changed (W/L moved, the entry
// in their recent games flipped or removed, streak re-counted), so their later games are kept.
// A match from before a season end or a leaderboard reset can't be changed: its stats were archived then.

const store = require('../../store');
const { inhouse: settings } = require('../../config');
const Core = require('./core');
const Economy = require('./economy');
const Results = require('./results');

const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

/** Can this match's result still be changed? Returns null when it can, or the reason it can't. */
function blockedReason(gid, m) {
  if (!m) return 'That match doesn\'t exist (or is older than 30 days and only kept as a short record).';
  if (m.test) return 'Test matches aren\'t recorded, so there\'s nothing to fix.';
  if (m.casual) return 'Offseason games aren\'t ranked, so there are no stats or rating to fix.';
  if (m.status !== 'done') return m.status === 'live' ? 'This match is still live — set the result instead.' : 'This match was cancelled, so it has no result.';
  const d = Core.ih(gid);
  if (d.seasonStartedAt && (m.endedAt ?? 0) < d.seasonStartedAt) return 'This match is from an earlier season. Its stats were archived when the season ended, so it can\'t be changed any more.';
  const reset = (d.statResets ?? []).find((r) => r.game === m.game && r.at > (m.endedAt ?? 0));
  if (reset) return `The ${m.game.toUpperCase()} leaderboard was reset after this match (${reset.name}), so it can't be changed any more.`;
  return null;
}

/** Streak from the recent games list (newest first). If every remembered game agrees, the old streak may be longer. */
function streakFrom(recent, old) {
  if (!recent?.length) return 0;
  const first = recent[0].won;
  let n = 0;
  for (const r of recent) { if (r.won !== first) break; n++; }
  if (n === recent.length && Math.sign(old ?? 0) === (first ? 1 : -1)) n = Math.max(n, Math.abs(old));
  return first ? n : -n;
}

const isLatest = (s, m) => s?.recent?.[0]?.id === m.id;

/** Take this match out of one player's stats. */
function undoStats(stats, m, p, wonBefore) {
  const s = stats[p.userId];
  if (!s) return;
  if (isLatest(s, m) && m.settlement?.stats && p.userId in m.settlement.stats) {
    const before = m.settlement.stats[p.userId];
    if (before) stats[p.userId] = { ...clone(before), mvps: s.mvps ?? before.mvps }; else delete stats[p.userId];
    return;
  }
  if (wonBefore) s.w = Math.max(0, (s.w ?? 0) - 1); else s.l = Math.max(0, (s.l ?? 0) - 1);
  if (p.role && s.roles?.[p.role]) s.roles[p.role]--;
  s.recent = (s.recent ?? []).filter((r) => r.id !== m.id);
  s.streak = streakFrom(s.recent, s.streak);
}

/** Take this match's change out of one player's hidden rating. */
function undoLearned(gid, m, p, t) {
  const prof = Core.profileOf(gid, p.userId, m.game);
  if (!prof) return;
  const s = Core.statsOf(gid, m.game)[p.userId];
  if (isLatest(s, m) && m.settlement?.learned && p.userId in m.settlement.learned) prof.learned = m.settlement.learned[p.userId];
  else prof.learned = Results.clampLearned((prof.learned ?? 0) - (m.learnDelta?.[t] ?? 0));
}

/** Undo bet payouts and bounty payouts (and the stats they fed). The stakes stay placed. */
function undoBetsAndBounties(gid, m, why) {
  const d = Core.ih(gid);
  for (const r of m.betResult?.results ?? []) {
    const b = m.bets?.[r.u];
    if (!b) continue;
    const st = d.players[r.u] ? Economy.spStats(gid, r.u) : null;
    if (r.profit >= 0 && b.team === m.winner) {
      Economy.addSP(gid, r.u, -(b.amount + r.profit), why, `match:${m.id}`);
      if (st) {
        st.betWon = Math.max(0, st.betWon - r.profit);
        // their best win came from this bet → back to what it was before this match
        if (st.bestWin === r.profit && m.settlement?.bestWin && r.u in m.settlement.bestWin) st.bestWin = m.settlement.bestWin[r.u];
      }
    } else if (st) st.betLost = Math.max(0, st.betLost - b.amount);
  }
  delete m.betResult;
  for (const b of m.bountyClaims ?? []) {
    for (const u of b.hunters ?? []) {
      Economy.addSP(gid, u, -(b.share ?? 0), why, `match:${m.id}`);
      if (d.players[u]) { const st = Economy.spStats(gid, u); st.bounty = Math.max(0, st.bounty - (b.share ?? 0)); }
    }
    if (b.placed) { // the board-placed part goes back on the player's head
      const pb = ((d.placedBounties ??= {})[b.userId] ??= { amount: 0, from: {} });
      pb.amount += b.placed;
    }
  }
  m.bountyClaims = [];
}

function undoPredictions(gid, m, alsoCount) {
  const st = Core.ih(gid).predStats?.[m.game];
  if (!st || !m.predictions) return;
  for (const [u, t] of Object.entries(m.predictions)) {
    const s = st[u];
    if (!s) continue;
    if (t === m.winner) s.c = Math.max(0, s.c - 1);
    if (alsoCount) s.t = Math.max(0, s.t - 1);
    if (!s.c && !s.t) delete st[u];
  }
  delete m.predRight;
}

/**
 * The other team actually won. Swaps the result and re-does everything for the new winner.
 * @returns {{ error?: string, from?: number, to?: number }}
 */
function correctResult(gid, m, newWinner, byUserId, reason = '') {
  const blocked = blockedReason(gid, m);
  if (blocked) return { error: blocked };
  if (![1, 2].includes(newWinner)) return { error: 'Pick Blue (1) or Red (2).' };
  if (m.winner === newWinner) return { error: `${Results.sideName(newWinner)} is already the recorded winner.` };
  const from = m.winner;
  const why = `result of match #${m.id} corrected`;
  const stats = Core.statsOf(gid, m.game);

  // 1) take the old result out (rating first: it looks at the stats as they are now)
  undoBetsAndBounties(gid, m, why);
  undoPredictions(gid, m, false);
  m.teams.forEach((team, t) => { for (const p of team) undoLearned(gid, m, p, t); });

  // 2) put the new one in (same steps and order as finalizeMatch)
  m.winner = newWinner;
  m.bountyClaims = (m.bounties ?? []).filter((b) => !m.teams[newWinner - 1].some((p) => p.userId === b.userId) && m.teams.flat().some((p) => p.userId === b.userId))
    .map((b) => ({ ...b, by: newWinner }));
  // predictions: only the "correct" count moves (each prediction was already counted once)
  const pst = Core.ih(gid).predStats?.[m.game];
  if (m.predictions) {
    let right = 0;
    for (const [u, t] of Object.entries(m.predictions)) if (t === newWinner) { right++; if (pst?.[u]) pst[u].c++; }
    m.predRight = right;
  }
  Economy.settleBets(gid, m);
  Economy.payBounties(gid, m);
  m.teams.forEach((team, idx) => {
    for (const p of team) {
      const won = idx + 1 === newWinner;
      const s = stats[p.userId];
      if (!s || (isLatest(s, m) && m.settlement?.stats && p.userId in m.settlement.stats)) {
        // their last game: back to exactly how they were before it, then add the right result
        undoStats(stats, m, p, !won);
        Results.addResult((stats[p.userId] ??= { w: 0, l: 0, streak: 0 }), m, p, won);
        continue;
      }
      // they've played since: move this one game from W to L (or back) and re-count the streak
      if (won) { s.w++; s.l = Math.max(0, (s.l ?? 0) - 1); } else { s.l++; s.w = Math.max(0, (s.w ?? 0) - 1); }
      const entry = s.recent?.find((r) => r.id === m.id);
      if (entry) {
        entry.won = won;
        s.streak = streakFrom(s.recent, s.streak);
        s.best = Math.max(s.best ?? 0, s.streak);
        s.worstLoss = Math.max(s.worstLoss ?? 0, -s.streak);
      }
    }
  });
  m.learnDelta = Results.learnDeltas(m, newWinner);
  m.teams.forEach((team, t) => {
    for (const p of team) {
      const prof = Core.profileOf(gid, p.userId, m.game);
      if (prof) prof.learned = Results.clampLearned((prof.learned ?? 0) + m.learnDelta[t]);
    }
  });
  (m.corrections ??= []).push({ at: Date.now(), by: byUserId, from, to: newWinner, reason: String(reason ?? '').slice(0, 300) });
  Core.audit(gid, byUserId, 'result corrected', { match: m.id, game: m.game, before: `${Results.sideName(from)} won`, after: `${Results.sideName(newWinner)} won`, reason: String(reason ?? '').slice(0, 300) });
  store.save();
  return { from, to: newWinner };
}

/**
 * This match shouldn't count at all (e.g. a troll game or a wrong lobby). Everything it gave or took is put back,
 * bets are refunded, and it shows as cancelled. Its channels are already gone, so nothing else changes.
 */
function voidResult(gid, m, byUserId, reason = '') {
  const blocked = blockedReason(gid, m);
  if (blocked) return { error: blocked };
  const why = `match #${m.id} voided`;
  const winner = m.winner;
  const stats = Core.statsOf(gid, m.game);
  undoBetsAndBounties(gid, m, why);
  undoPredictions(gid, m, true);
  Economy.refundBets(gid, m);
  // +20 for playing and the MVP bonus come back off too
  for (const p of m.teams.flat()) if (!Core.isDummy(p.userId)) Economy.addSP(gid, p.userId, -(settings.matchSP ?? 20), why, `match:${m.id}`);
  for (const u of m.mvp?.winners ?? []) {
    if (Core.isDummy(u)) continue;
    Economy.addSP(gid, u, -(settings.mvpSP ?? 10), why, `match:${m.id}`);
    if (stats[u]?.mvps) stats[u].mvps--;
  }
  m.teams.forEach((team, t) => {
    for (const p of team) { undoLearned(gid, m, p, t); undoStats(stats, m, p, t + 1 === winner); }
  });
  m.status = 'cancelled';
  m.voided = { at: Date.now(), by: byUserId, winner, reason: String(reason ?? '').slice(0, 300) };
  m.learnDelta = [0, 0];
  Core.audit(gid, byUserId, 'match voided', { match: m.id, game: m.game, before: `${Results.sideName(winner)} won`, after: 'does not count', reason: String(reason ?? '').slice(0, 300) });
  store.save();
  return { winner };
}

/** After a fix: the history post, the leaderboard and the staff log. */
async function announce(client, gid, m, text) {
  Core.log(client, gid, text);
  const tasks = [require('./leaderboard').refreshLeaderboard(client, gid, m.game)];
  if (m.historyMsg) {
    if (m.voided) {
      tasks.push(client.channels.fetch(m.historyMsg.channelId).then((ch) => ch?.messages.edit(m.historyMsg.messageId, {
        content: '', components: [], allowedMentions: { parse: [] },
        embeds: [{ color: 0x6b7280, title: `Game #${m.id} doesn't count`, description: `Staff voided this match <t:${Math.floor(m.voided.at / 1000)}:R>: stats, rating and Studiepoeng from it were taken back and bets refunded.${m.voided.reason ? `\n-# ${m.voided.reason}` : ''}` }],
      })));
    } else tasks.push(Results.refreshHistory(client, gid, m));
  }
  await Promise.all(tasks.map((t) => Promise.resolve(t).catch(() => {})));
}

module.exports = { blockedReason, streakFrom, correctResult, voidResult, announce };
