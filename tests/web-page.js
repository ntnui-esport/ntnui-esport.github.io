// ═══ Tryouts page in a real browser: every state, desktop + mobile ═══
// Run with:  npm run test:page   (needs Playwright + Chromium; skipped when they aren't installed, e.g. on the bot host)
// Loads the real page.html + app.js, answers the API with fixed data, and checks: loading, API down, no rounds, the
// round list, sign-in needed, not on the Discord server, the application form and My Application. Fails on script
// errors, horizontal scrolling on a phone or missing texts. Screenshots go to the temp folder (path printed).
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('Playwright not installed: page test skipped.'); process.exit(0); }
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = path.join(__dirname, '..', 'src/modules/tryouts/web/public') + '/';
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'ntnui-page-'));
const page_html = fs.readFileSync(R + 'page.html', 'utf8').replace('{{API}}', 'https://api.test');
const appjs = fs.readFileSync(R + 'app.js', 'utf8');
const now = Date.now(), D = 86400000;
const round = { id: 'c1', name: 'Spring 2027', game: { key: 'lol', name: 'League of Legends', short: 'LoL' }, status: 'open', test: false, acceptsApplications: true, opensAt: null, deadline: now + 5 * D, announceAt: now + 12 * D, announcedAt: null, sessions: [{ no: '01', start: now + 7 * D, end: now + 7 * D + 3 * 3600e3, live: false }], tracks: [{ id: 'competitive', label: 'Competitive Teams', short: 'Competitive' }, { id: 'community', label: 'Community Teams', short: 'Community' }], bothAllowed: true, requirements: 'NTNUI membership needed to play on a team.', contact: null, faq: null };
const round2 = { ...round, id: 'c2', name: 'Spring 2027', game: { key: 'val', name: 'Valorant', short: 'VAL' }, status: 'upcoming', acceptsApplications: false, opensAt: now + 2 * D };
const pub = (rounds) => ({ rounds, faq: [{ q: 'Do I need to be good to apply?', a: 'No. There\'s a place for every rank.' }, { q: 'Can I apply for both?', a: 'Yes, pick **Open to Both**.' }], tracks: [{ id: 'competitive', label: 'Competitive Teams', short: 'Competitive', blurb: 'Organised competition and structured practice.' }, { id: 'community', label: 'Community Teams', short: 'Community', blurb: 'Organised team play with more flexible commitments.' }, { id: 'both', label: 'Open to Both', short: 'Open to Both', blurb: 'Happy to join either type of team.' }], invite: 'https://discord.gg/ntnuiesport', signIn: true, now });
const form = { game: round.game, account: [{ id: 'riotId', label: 'Riot ID', hint: 'Name#TAG', placeholder: 'Name#EUW', required: true, max: 30 }, { id: 'link', label: 'OP.GG profile link', hint: null, placeholder: 'https://op.gg/…', required: true, max: 200 }], ranks: [{ id: 'current', label: 'Current rank', hint: null, placeholder: 'Emerald 2', required: true, max: 40 }, { id: 'peak', label: 'Peak rank this season', hint: null, placeholder: 'Diamond 4', required: true, max: 40 }], rankHelp: 'Emerald 2', roles: ['Top', 'Jungle', 'Mid', 'ADC', 'Support'].map((l) => ({ id: l.toLowerCase(), label: l })), tracks: [...round.tracks, { id: 'both', label: 'Open to Both', short: 'Open to Both', blurb: 'Happy to join either.' }], days: [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday']].map(([id, label]) => ({ id, label })), commitment: [{ id: '1', label: 'About 1 practice a week' }, { id: '2', label: '2 practices a week' }], sessions: [{ id: 's1', no: '01', start: now + 7 * D, end: now + 7 * D + 3 * 3600e3 }], limits: { experience: 300, extra: 300 } };
const ans = { account: { riotId: 'Maja#EUW', link: 'https://op.gg/x' }, current: 'Emerald 2', peak: 'Diamond 4', track: 'both', primary: 'jungle', secondary: 'mid', days: ['mon', 'wed'], commitment: '2', sessionAvail: ['s1'], experience: '', extra: '' };
const meDraft = { signedIn: true, user: { id: '1', name: 'Maja', avatar: null }, membership: 'member', csrf: 'x', manager: false, rounds: [{ round, application: null, draft: { editing: false, done: [1], prefilled: false, answers: ans }, invites: [], updates: [], can: { apply: true } }] };
const meApp = { ...meDraft, rounds: [{ round, application: { status: { id: 'invited', label: 'Invited to Session #01' }, submittedAt: now - D, updatedAt: now - D, withdrawn: false, answers: ans, labels: { ign: 'Maja#EUW', track: 'Open to Both', primary: 'Jungle', secondary: 'Mid', days: ['Monday', 'Wednesday'], commitment: '2 practices a week' }, team: null }, draft: null, invites: [{ sid: 's1', no: '01', start: now + 7 * D, end: now + 7 * D + 3 * 3600e3, session: 'planned', status: 'pending', statusText: 'Waiting for your answer', reconfirm: false, ver: 0, notes: 'Be in the waiting room at 17:50', canConfirm: true, canReschedule: true, otherSessions: [] }], updates: [{ at: now - D, text: 'You applied.' }, { at: now - 3600e3, text: 'You were invited to tryout Session #01.' }], can: { edit: true, availability: true, withdraw: true, contact: true, apply: false } }] };
const cases = [
  ['loading', null, null, '', /Loading tryouts/], ['down', 'down', null, '', /can't load right now/i], ['empty', pub([]), { signedIn: false, signIn: true }, '', /Applications are closed[\s\S]*#recruitment/i],
  ['overview', pub([round, round2]), { signedIn: false, signIn: true }, '', /League of Legends[\s\S]*Valorant[\s\S]*Opens soon/i], ['apply-signin', pub([round]), { signedIn: false, signIn: true }, '#apply-c1', /Sign in with Discord/],
  ['notmember', pub([round]), { ...meDraft, membership: 'not_member', rounds: [] }, '#apply-c1', /Join our Discord first/i],
  ['apply-step2', pub([round]), meDraft, '#apply-c1', /Team & roles[\s\S]*Primary role/i], ['mine', pub([round]), meApp, '#my-application', /Invited to Session #01[\s\S]*Can't Make It/i],
];
let failures = 0;
(async () => {
  const b = await chromium.launch();
  for (const vp of [{ n: 'desk', w: 1280, h: 900 }, { n: 'mob', w: 390, h: 844 }]) {
    for (const [name, p, me, hash, expect] of cases) {
      const pg = await b.newPage({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: 1 });
      const errs = []; pg.on('pageerror', (e) => errs.push(e.message)); pg.on('console', (m) => m.type() === 'error' && !/Failed to load resource|fonts/.test(m.text()) && errs.push(m.text()));
      await pg.route('**/*', (route) => {
        const u = route.request().url();
        if (u.endsWith('/recruit/app.js')) return route.fulfill({ body: appjs, contentType: 'text/javascript' });
        if (u.startsWith('https://site.test/')) return route.fulfill({ body: page_html, contentType: 'text/html' });
        if (u.includes('/api/recruit/v1/')) {
          if (name === 'loading') return; // never answers
          if (p === 'down') return route.abort();
          if (u.endsWith('/public')) return route.fulfill({ json: p, headers: { 'access-control-allow-origin': 'https://site.test', 'access-control-allow-credentials': 'true' } });
          if (u.endsWith('/me')) return route.fulfill({ json: me, headers: { 'access-control-allow-origin': 'https://site.test', 'access-control-allow-credentials': 'true' } });
          if (u.endsWith('/form')) return route.fulfill({ json: { round, form }, headers: { 'access-control-allow-origin': 'https://site.test', 'access-control-allow-credentials': 'true' } });
        }
        return route.abort();
      });
      await pg.goto('https://site.test/recruit/' + hash);
      await pg.waitForTimeout(400);
      await pg.screenshot({ path: path.join(OUT, `${vp.n}-${name}.png`), fullPage: true });
      const overflow = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      const text = await pg.evaluate(() => document.getElementById('ntr-app').innerText + document.getElementById('ntr-app').innerHTML);
      const bad = [errs.length ? 'script error: ' + errs.join(' | ') : null, overflow ? 'scrolls sideways' : null, expect.test(text) ? null : `missing ${expect}`].filter(Boolean);
      if (bad.length) failures++;
      console.log(`${bad.length ? '✗' : '✓'} ${vp.n} ${name}${bad.length ? ': ' + bad.join('; ') : ''}`);
      await pg.close();
    }
  }
  await b.close();
  console.log(`screenshots: ${OUT}`);
  console.log(failures ? `\nERRORS: ${failures}` : '\nERRORS: none');
  process.exit(failures ? 1 : 0);
})();
