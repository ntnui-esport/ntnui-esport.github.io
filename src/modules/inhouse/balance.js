// Team balancing.
//
// Goal: both teams should have the same TOTAL strength AND the same SHAPE.
// "4 Masters + 1 Plat" vs "4 Plat + 1 Master" can have similar totals but feels awful,
// so we also compare the teams player-by-player after sorting (best vs best, 2nd vs 2nd, …).
//
// Every possible split is tried (it's a small number for 10 players), and the fairest is chosen.
// Among splits that are practically equally fair, one is picked at random so teams vary.

const { rating } = require('./games');

const W_DISTRIBUTION = 0.5; // weight of the "same shape" check
const W_ROLE = 0.25; // weight of role-vs-role balance (e.g. both DPS pairs similar)
const TOLERANCE = 25; // splits within this many points of the best count as equally fair

function combinations(arr, k) {
  const out = [];
  const pick = (start, chosen) => {
    if (chosen.length === k) return out.push(chosen.slice());
    for (let i = start; i < arr.length; i++) {
      chosen.push(arr[i]);
      pick(i + 1, chosen);
      chosen.pop();
    }
  };
  pick(0, []);
  return out;
}

function score(A, B, roleIds) {
  const sum = (t) => t.reduce((s, p) => s + p.rating, 0);
  let total = Math.abs(sum(A) - sum(B));
  const sa = A.map((p) => p.rating).sort((x, y) => y - x);
  const sb = B.map((p) => p.rating).sort((x, y) => y - x);
  let shape = 0;
  for (let k = 0; k < sa.length; k++) shape += Math.abs(sa[k] - sb[k]);
  let roleDiff = 0;
  for (const r of roleIds) {
    roleDiff += Math.abs(sum(A.filter((p) => p.role === r)) - sum(B.filter((p) => p.role === r)));
  }
  return total + W_DISTRIBUTION * shape + W_ROLE * roleDiff;
}

/** All ways to place fill players into the open role slots (deduplicated). */
function fillAssignments(fills, openSlots, profiles, game) {
  if (!fills.length) return [[]];
  // Too many fills to try every combination → place by preference, then anywhere.
  if (fills.length > 6) {
    const slots = openSlots.slice();
    return [fills.map((f) => {
      const prefs = profiles[f.userId]?.roles ?? [];
      let idx = slots.findIndex((s) => prefs.includes(s));
      if (idx === -1) idx = 0;
      return { ...f, role: slots.splice(idx, 1)[0] };
    })];
  }
  const results = [];
  const seen = new Set();
  const used = new Array(openSlots.length).fill(false);
  const cur = [];
  const rec = (i) => {
    if (i === fills.length) {
      const key = cur.map((c) => `${c.userId}:${c.role}`).join('|');
      if (!seen.has(key)) { seen.add(key); results.push(cur.slice()); }
      return;
    }
    const tried = new Set();
    for (let s = 0; s < openSlots.length; s++) {
      if (used[s] || tried.has(openSlots[s])) continue;
      tried.add(openSlots[s]);
      used[s] = true;
      cur.push({ ...fills[i], role: openSlots[s] });
      rec(i + 1);
      cur.pop();
      used[s] = false;
    }
  };
  rec(0);
  return results;
}

/**
 * @param def      game definition from games.js
 * @param entries  [{ userId, role }]  role = role id, 'fill', or null (no-role games)
 * @param profiles { userId: profile } for this game
 * @returns { teams: [[player…], [player…]], score, totals: [n, n] }
 */
function balance(def, entries, profiles, opts = {}) {
  // Optional extra cost, e.g. for putting the same friends together again (see duo penalty)
  const extra = opts.extraCost ?? (() => 0);
  const roleIds = def.roles.map((r) => r.id);
  const candidates = [];

  if (!roleIds.length) {
    const players = entries.map((e) => ({ userId: e.userId, role: null, rating: rating(def.key, profiles[e.userId]) }));
    const [first, ...rest] = players;
    for (const combo of combinations(rest, def.teamSize - 1)) {
      const A = [first, ...combo];
      const B = players.filter((p) => !A.includes(p));
      candidates.push({ A, B, s: score(A, B, []) + extra(A, B) });
    }
  } else {
    const fixed = entries.filter((e) => e.role !== 'fill');
    const fills = entries.filter((e) => e.role === 'fill');
    const openSlots = [];
    for (const r of def.roles) {
      const taken = fixed.filter((e) => e.role === r.id).length;
      for (let n = taken; n < r.perTeam * 2; n++) openSlots.push(r.id);
    }
    for (const assigned of fillAssignments(fills, openSlots, profiles, def.key)) {
      const all = [...fixed, ...assigned].map((e) => ({
        userId: e.userId, role: e.role, filled: e.role !== entries.find((x) => x.userId === e.userId).role,
        rating: rating(def.key, profiles[e.userId], e.role),
      }));
      // For each role, every way to pick that role's players for team A
      const perRole = def.roles.map((r) => combinations(all.filter((p) => p.role === r.id), r.perTeam));
      const walk = (ri, A) => {
        if (ri === perRole.length) {
          const B = all.filter((p) => !A.includes(p));
          candidates.push({ A: A.slice(), B, s: score(A, B, roleIds) + extra(A, B) });
          return;
        }
        for (const pick of perRole[ri]) walk(ri + 1, [...A, ...pick]);
      };
      walk(0, []);
    }
  }

  const best = Math.min(...candidates.map((c) => c.s));
  const pool = candidates.filter((c) => c.s <= best + (opts.tolerance ?? TOLERANCE));
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  const order = (t) => t.slice().sort((x, y) => (roleIds.indexOf(x.role) - roleIds.indexOf(y.role)) || (y.rating - x.rating));
  let teams = [order(chosen.A), order(chosen.B)];
  if (Math.random() < 0.5) teams = [teams[1], teams[0]]; // random sides
  const total = (t) => t.reduce((s, p) => s + p.rating, 0);
  return { teams, score: chosen.s, totals: teams.map(total), considered: candidates.length, fair: pool.length, best };
}

module.exports = { balance, combinations, score };
