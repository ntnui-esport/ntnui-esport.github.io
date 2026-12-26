/* NTNUI E-Sport · Tryout Manager dashboard · start
 * Plain browser scripts (no build step). index.html loads them in order; they share one page scope. */
'use strict';

// ── start ───────────────────────────────────────────────────
async function boot() {
  await loadMe();
  if (st.me?.manager) {
    const r = parseHash();
    if (!r.cid) {
      const rounds = st.me.rounds ?? [];
      const last = LS.get('lastRound', null);
      const pick = rounds.find((x) => x.id === last && x.status !== 'archived') ?? (rounds.filter((x) => x.status !== 'archived' && !x.test).length === 1 ? rounds.find((x) => x.status !== 'archived' && !x.test) : null);
      if (pick) { history.replaceState(null, '', href('overview', null, null, pick.id)); }
    }
    route();
  }
}
// a sign-in can expire while the page is open: check every 10 minutes
setInterval(() => { if (st.me?.signedIn && !document.hidden) api('/me').then((m) => { if (!m.signedIn || !m.manager) { st.me = m; render(); } else { st.me = { ...st.me, csrf: m.csrf, admin: m.admin, rounds: m.rounds, games: m.games }; } }).catch(() => {}); }, 600_000);
boot();
