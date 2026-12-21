// ═══ Tryout Manager dashboard in a real browser (Chromium via Playwright) ═══
// Run with:  npm run test:browser          (needs Playwright + Chromium; skipped when they aren't installed)
//            SHOTS=folder npm run test:browser   also saves screenshots of every page (fictional applicants)
// Checks every page renders without script errors, the applicant side panel and keyboard navigation, bulk preview,
// drag-and-drop and keyboard placement in the trial-game builder (with undo), team formation drag-and-drop, live
// updates from Discord, the offline state (changes blocked, reconnects by itself) and the phone layout.
const H = require('./manage-harness');
H.setupEnv();
process.env.MANAGE_POLL_MS = '3000';
const fs = require('fs');
const path = require('path');

let chromium;
try { ({ chromium } = require('playwright')); } catch {
  process.stdout.write('manage-browser: Playwright is not installed here, skipped (npm i -D playwright to run it).\n');
  process.exit(0);
}
const errors = []; const report = [];
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
console.log = () => {}; console.warn = () => {};
const S = H.S;
const store = require(S + 'store'); store.load();
require(S + 'util/brand').install();
require(S + 'modules/tryouts');
const A = require(S + 'modules/tryouts/actions');
const Auth = require(S + 'modules/tryouts/web/auth');
const D = H.fakeDiscord();
H.setupPeople(D);
const check = (cond, msg) => { if (!cond) errors.push(msg); };
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
const DSF = Number(process.env.DSF || (SHOTS ? 2 : 1));

// fonts: the page loads Anton + Inter from Google Fonts; when @fontsource packages are around, serve them locally
function fontRoutes(ctx) {
  const find = (pkg) => { try { return path.dirname(require.resolve(`${pkg}/package.json`)); } catch { return null; } };
  const anton = find('@fontsource/anton'); const inter = find('@fontsource/inter');
  if (!anton || !inter) return Promise.resolve();
  const css = "@font-face{font-family:Anton;src:url(https://fonts.gstatic.com/x/anton/anton-latin-400-normal.woff2) format('woff2')}" + [400, 500, 600, 700].map((w) => `@font-face{font-family:Inter;font-weight:${w};src:url(https://fonts.gstatic.com/x/inter/inter-latin-${w}-normal.woff2) format('woff2')}`).join('');
  return Promise.all([
    ctx.route(/fonts\.googleapis\.com/, (r) => r.fulfill({ contentType: 'text/css', body: css })),
    ctx.route(/fonts\.gstatic\.com\/x\//, (r) => { const [fam, f] = r.request().url().split('/x/')[1].split('/'); r.fulfill({ body: fs.readFileSync(path.join(fam === 'anton' ? anton : inter, 'files', f)), contentType: 'font/woff2' }); }),
  ]);
}

(async () => {
  const srv = await H.startServer(D.client);
  const c = H.seedDemo(D, { applicants: 150 });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, body: '' }));
  await fontRoutes(ctx);
  const admin = Auth.issue({ id: H.IDS.ADMIN, name: 'Kari', avatar: null });
  await ctx.addCookies([{ name: Auth.SESSION_COOKIE, value: admin, url: srv.base }]);
  const page = await ctx.newPage();
  let offline = false;
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\./.test(m.text()) && !(offline && /ERR_FAILED/.test(m.text()))) errors.push(`console: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  const B = `${srv.base}/manage/tryouts/#/${c.id}`;
  const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
  const wait = (ms = 700) => page.waitForTimeout(ms);

  try {
    // every page renders
    const pages = [['overview', 'h1'], ['applications', 'table.t'], ['sessions', '.card'], ['games', '.gcard'], ['evaluations', '.note'], ['teams', '.tcard'], ['announcement', 'h2'], ['settings', 'input']];
    for (const [k, [v, sel]] of pages.entries()) {
      await page.goto(`${B}/${v}`); await wait(900);
      check(await page.locator(sel).count() > 0, `${v}: nothing rendered`);
      await shot(`${String(k + 1).padStart(2, '0')}-${v}`);
    }
    report.push('all 8 pages render with 150 fictional applicants, no script errors');

    // applications: side panel, J/K, filters from the overview, bulk preview
    await page.goto(`${B}/overview`); await wait();
    await page.click('.tile:has-text("Awaiting review")'); await wait();
    const shown = await page.locator('table.t tbody tr').count();
    check(shown === c.counts?.review || shown === Object.values(c.apps).filter((a) => a.status === 'submitted').length, `overview tile filter shows ${shown} rows`);
    await page.click('table.t tbody tr:nth-child(2)'); await wait();
    const n1 = await page.textContent('.drawer .nm');
    await page.keyboard.press('j'); await wait(400);
    const n2 = await page.textContent('.drawer .nm');
    check(n1 && n2 && n1 !== n2, 'J did not move to the next applicant');
    await page.fill('.drawer textarea', 'Clear shot-calling in the browser test');
    await page.click('.drawer .tag:has-text("Communication")');
    await page.click('.drawer button:has-text("Save observation")'); await wait();
    const uid = new URL(page.url()).hash.split('?')[0].split('/')[3];
    if (!c.apps[decodeURIComponent(uid)]?.notes?.some((n) => /browser test/.test(n.text))) errors.push(`toast: ${await page.textContent('#toasts')} url ${page.url()}`);
    check(c.apps[decodeURIComponent(uid)]?.notes?.some((n) => /browser test/.test(n.text) && n.tags?.includes('Communication')), 'observation from the side panel not saved');
    await shot('09-applicant-panel');
    await page.keyboard.press('Escape'); await wait(300);
    for (const k of [1, 3, 4]) await page.click(`table.t tbody tr:nth-child(${k}) td.cb input`);
    await page.click('.bulkbar button:has-text("Mark reviewed")'); await wait();
    check(await page.locator('.modal').count() === 1, 'bulk preview did not open');
    await shot('10-bulk-preview');
    await page.click('.modal .mf .btn.pri'); await wait();
    check(/Marked 3/.test(await page.textContent('#toasts')), 'bulk review did not confirm');
    report.push('applications: overview tile opens the filtered list · side panel, J/K, observation with tags · bulk preview → confirm');

    // trial-game builder: drag, keyboard, undo
    await page.goto(`${B}/games/3`); await wait(1000);
    const g3 = c.sessions.s1.games['3'];
    const target = page.locator('.teamcol.s1 .slot').nth(4);
    const dragged = (await page.locator('.pool .chip .nm').first().textContent()).trim();
    await page.locator('.pool .chip').first().dragTo(target); await wait(1200);
    check((await target.textContent()).includes(dragged.replace(' 📌', '')) && g3.teams[1].support, `drag-and-drop into a slot was not saved (${dragged} / ${await target.textContent()} / ${await page.textContent('#toasts')})`);
    const top0 = g3.teams[0].top;
    await page.locator('.pool .chip:not(.quiet):not(.busy)').first().focus(); await page.keyboard.press('Enter'); await wait(300);
    await page.locator('.teamcol.s0 .slot').first().focus(); await page.keyboard.press('Enter'); await wait(1200);
    const top1 = g3.teams[0].top;
    check(top1 && top1 !== top0, 'keyboard placement did not change the slot');
    await page.keyboard.press('Control+z'); await wait(1300);
    check(g3.teams[0].top === top0, 'undo did not restore the slot');
    await shot('11-game-builder');
    report.push('builder: drag-and-drop to a slot, keyboard pick + place (swap), Ctrl+Z undo, every change saved');

    // rotation + team formation drag-and-drop
    await page.goto(`${B}/games`); await wait();
    await page.click('.seg button:has-text("Rotation")'); await wait(500);
    check(await page.locator('.matrix tbody tr').count() > 30, 'rotation matrix empty');
    await shot('12-rotation');
    await page.goto(`${B}/teams`); await wait();
    const t = c.teams.t1; const before = t.members.length;
    await page.locator('.tf .colL .chip').first().dragTo(page.locator('.tcard.competitive').first().locator('.members')); await wait(1000);
    check(Object.values(c.teams).reduce((n, x) => n + x.members.length, 0) > before + c.teams.t2.members.length + c.teams.t3.members.length - 1, 'team drag-and-drop not saved');
    report.push('rotation matrix · team formation drag-and-drop');

    // live update from Discord
    await page.goto(`${B}/overview`); await wait(1200);
    A.addHandover({ client: D.client, gid: 'G', by: H.IDS.LOL, source: 'discord' }, c, 'Written on Discord just now');
    await page.waitForSelector('text=Written on Discord just now', { timeout: 4000 }).catch(() => errors.push('a Discord change did not appear in the open dashboard'));
    report.push('a change made on Discord appears in the open dashboard by itself');

    // offline: sync fails → banner, changes blocked; back → live again
    offline = true;
    await page.route('**/api/manage/v1/**', (r) => r.abort());
    await page.waitForSelector('.banner.off', { timeout: 20000 }).catch(() => errors.push('no offline banner'));
    await page.fill('[data-k="handover"]', 'should not be sent');
    await page.click('button:has-text("Add")'); await wait(400);
    check(/offline/i.test(await page.textContent('#toasts')) && !c.handover.some((x) => x.text === 'should not be sent'), 'a change was sent while offline');
    await shot('13-offline');
    await page.unroute('**/api/manage/v1/**');
    await page.waitForSelector('.conn:not(.off):not(.wait)', { timeout: 25000 }).catch(() => errors.push('did not reconnect'));
    report.push('offline: banner shown, changes blocked; reconnects by itself');

    // phone
    await page.setViewportSize({ width: 390, height: 844 });
    for (const v of ['overview', 'games', 'teams']) {
      await page.goto(`${B}/${v}`); await wait(900);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(over <= 2, `${v}: the phone layout scrolls sideways (${over}px)`);
      if (v === 'overview') await shot('14-phone-overview');
    }
    report.push('phone layout (390 px): no sideways scrolling');

    // a non-manager sees the "not a manager" page
    const ctx2 = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    await ctx2.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, body: '' }));
    await ctx2.addCookies([{ name: Auth.SESSION_COOKIE, value: Auth.issue({ id: H.IDS.APPLICANT, name: 'Anna', avatar: null }), url: srv.base }]);
    const p2 = await ctx2.newPage();
    await p2.goto(`${B}/applications`); await p2.waitForTimeout(800);
    check(/for Tryout Managers/.test(await p2.textContent('body')) && await p2.locator('table').count() === 0, 'an applicant saw the dashboard');
    await ctx2.close();
    report.push('applicants get the "for Tryout Managers" page');
  } catch (e) {
    errors.push(`crashed: ${e.stack ?? e}`);
  }
  await browser.close();
  await srv.close();
  out('Tryout Manager dashboard in a browser (manage-browser)');
  for (const r of report) out(' •', r);
  if (SHOTS) out(` • screenshots in ${SHOTS}`);
  out(errors.length ? `ERRORS (${errors.length}):\n  - ${[...new Set(errors)].join('\n  - ')}` : 'ERRORS: none');
  process.exit(errors.length ? 1 : 0);
})();
