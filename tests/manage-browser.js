// ═══ Tryout Manager dashboard in a real browser (Chromium via Playwright) ═══
// Run with:  npm run test:browser          (needs Playwright + Chromium; skipped when they aren't installed)
//            SHOTS=folder npm run test:browser   also saves screenshots of every page (fictional applicants)
// Checks every page renders without script errors (incl. Admin and All games), the sidebar, round switcher and account
// menu, the profile drawer (tabs, J/K, unsaved notes kept) on several pages, presets, hidden-selection warning, empty
// export refused, bulk preview, confirm dialogs settling on Esc/✕, the live control room (drag onto a lobby card),
// drag-and-drop and keyboard placement in the builder (undo, save before leaving), team formation (LoL positions),
// the evaluation workspace, live updates from Discord, the offline state, and phone / tablet / laptop widths.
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
  let offline = false; let expect400 = false;
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\./.test(m.text()) && !(offline && /ERR_FAILED/.test(m.text())) && !(expect400 && /status of 400/.test(m.text()))) errors.push(`console: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => errors.push(`page error: ${e.message}`));
  const B = `${srv.base}/manage/tryouts/#/${c.id}`;
  const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
  const wait = (ms = 700) => page.waitForTimeout(ms);

  try {
    // every page renders
    const pages = [['overview', 'h1'], ['applications', 'table.t'], ['sessions', '.card'], ['games', '.gcard'], ['evaluations', '.chip'], ['teams', '.tcard'], ['announcement', 'h2'], ['settings', 'input'], ['admin', '.seg'], ['allgames', 'table.t']];
    for (const [k, [v, sel]] of pages.entries()) {
      await page.goto(`${B}/${v}`); await wait(900);
      check(await page.locator(sel).count() > 0, `${v}: nothing rendered`);
      await shot(`${String(k + 1).padStart(2, '0')}-${v}`);
    }
    await page.goto(`${B}/sessions`); await wait(600);
    await page.click('.seg button:has-text("Calendar")'); await wait(500);
    check(await page.locator('.cal').count() === 1, 'sessions calendar did not render');
    await shot('11b-sessions-calendar');
    await page.click('.seg button:has-text("List")');
    report.push('all 10 pages (incl. Admin and All games) render with 150 fictional applicants, no script errors');
    // sidebar: grouped, collapsible (remembered), connection and live chip apart
    check(await page.locator('.nav .ngh:has-text("Recruitment")').count() === 1 && await page.locator('.nav a:has-text("Live Tryouts")').count() === 1, 'sidebar groups / Live Tryouts name missing');
    await page.click('.navtoggle'); await wait(300);
    check(await page.locator('.app.navmin').count() === 1, 'sidebar did not collapse');
    await page.click('.navtoggle'); await wait(300);
    check(/Connected/.test(await page.textContent('.conn')) && await page.locator('.livechip').count() === 1, 'connection status and tryout-live chip are not separate');
    await page.click('.rsw'); await wait(300);
    check(await page.locator('.rmenu .opt').count() >= 2, 'round switcher menu empty');
    await page.keyboard.press('Escape'); await wait(200);
    await page.click('button.user'); await wait(300);
    check(await page.locator('.pop .opt:has-text("Log out")').count() === 1, 'no logout in the account menu');
    await page.keyboard.press('Escape');
    report.push('sidebar groups + collapse · round switcher · account menu with Log out · "Connected" apart from "Tryout live"');

    // applications: side panel, J/K, filters from the overview, bulk preview
    await page.goto(`${B}/overview`); await wait();
    await page.click('.stat:has-text("awaiting review")'); await wait();
    const shown = await page.locator('table.t tbody tr').count();
    check(shown === c.counts?.review || shown === Object.values(c.apps).filter((a) => a.status === 'submitted').length, `overview tile filter shows ${shown} rows`);
    await page.click('table.t tbody tr:nth-child(2)'); await wait();
    const n1 = await page.textContent('.drawer .nm');
    await page.keyboard.press('j'); await wait(400);
    const n2 = await page.textContent('.drawer .nm');
    check(n1 && n2 && n1 !== n2, 'J did not move to the next applicant');
    await page.click('.dtabs button:has-text("Evaluations")'); await wait(300);
    await page.fill('.drawer textarea', 'Clear shot-calling in the browser test');
    await page.click('.drawer .tag:has-text("Communication")');
    await page.click('.drawer button:has-text("Save observation")'); await wait();
    const uid = new URL(page.url()).hash.split('?')[0].split('/')[3];
    if (!c.apps[decodeURIComponent(uid)]?.notes?.some((n) => /browser test/.test(n.text))) errors.push(`toast: ${await page.textContent('#toasts')} url ${page.url()}`);
    check(c.apps[decodeURIComponent(uid)]?.notes?.some((n) => /browser test/.test(n.text) && n.tags?.includes('Communication')), 'observation from the side panel not saved');
    await shot('09-applicant-panel');
    // the drawer keeps an unsaved note when it closes and opens again
    await page.fill('.drawer textarea', 'half-written note');
    await page.keyboard.press('Escape'); await wait(300);
    await page.goto(`${B}/applications/${uid}`); await wait(500);
    await page.click('.dtabs button:has-text("Evaluations")'); await wait(300);
    check(await page.inputValue('.drawer textarea') === 'half-written note', 'the unsaved note was lost when the drawer closed');
    await page.fill('.drawer textarea', '');
    await page.keyboard.press('Escape'); await wait(300);
    for (const k of [1, 3, 4]) await page.click(`table.t tbody tr:nth-child(${k}) td.cb input`);
    await page.click('.bulkbar button:has-text("Mark reviewed")'); await wait();
    check(await page.locator('.modal').count() === 1, 'bulk preview did not open');
    await shot('10-bulk-preview');
    await page.click('.modal .mf .btn.pri'); await wait();
    check(/Marked 3/.test(await page.textContent('#toasts')), 'bulk review did not confirm');
    // hidden selection: select, then filter them away → the bar says so
    await page.click('table.t tbody tr:nth-child(1) td.cb input');
    await page.click('.qf:has-text("Returning")'); await wait(400);
    check(/hidden by filters/.test(await page.textContent('.bulkbar')), 'selected applicants hidden by a filter are not pointed out');
    await page.click('.bulkbar button:has-text("Clear selection")');
    await page.click('.qf:has-text("Returning")'); await wait(300);
    // a preset sets columns + filters
    await page.click('.presets button:has-text("Scheduling")'); await wait(400);
    check(await page.locator('table.t th:has-text("Free days")').count() === 1 && await page.locator('.fchip').count() >= 1, 'preset did not apply');
    // export of zero rows exports nobody (was: everyone)
    expect400 = true;
    const empty = await page.evaluate(async (cid) => (await fetch(`/api/manage/v1/rounds/${cid}/export.csv?pick=list&uids=&t=${encodeURIComponent((await (await fetch('/api/manage/v1/me')).json()).csrf)}`)).status, c.id);
    check(empty === 400, `an empty export did not refuse (${empty})`);
    await wait(200); expect400 = false;
    // keyboard: arrows move between rows, Enter opens
    await page.locator('table.t tbody tr').first().focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await wait(400);
    check(await page.locator('.drawer').count() === 1, 'keyboard row navigation did not open the profile');
    await page.keyboard.press('Escape'); await wait(200);
    report.push('applications: Overview number opens the filtered list · drawer tabs, J/K, observation with tags, unsaved note kept · bulk preview → confirm · hidden-selection warning · presets · empty export refused · arrow keys');

    // confirm dialogs always settle: Esc on "End session" closes it and nothing ends
    await page.goto(`${B}/games`); await wait(800);
    await page.click('.livehead button:has-text("End")'); await wait(300);
    await page.keyboard.press('Escape'); await wait(300);
    check(await page.locator('.modal').count() === 0 && c.sessions.s1.status === 'live', 'Esc did not close the confirm dialog cleanly');
    await page.click('.livehead button:has-text("End")'); await wait(300);
    await page.click('.modal .mh button'); await wait(300);
    check(await page.locator('.modal').count() === 0 && c.sessions.s1.status === 'live', 'the ✕ on a confirm dialog did not cancel');
    // drag from the overview straight onto a lobby card (2.3: was only possible inside the builder)
    const draftCard = page.locator('.gcard.draft').first();
    if (await draftCard.count()) {
      const before2 = JSON.stringify(Object.values(c.sessions.s1.games).filter((g) => g.status === 'draft').map((g) => g.teams));
      await page.locator('.pool .chip[draggable="true"]').first().dragTo(draftCard.locator('.side1')); await wait(1200);
      check(JSON.stringify(Object.values(c.sessions.s1.games).filter((g) => g.status === 'draft').map((g) => g.teams)) !== before2, `drag onto a lobby card in the overview was not saved (${await page.textContent('#toasts')})`);
    }
    check(await page.locator('.colR section h3:has-text("Alerts")').count() === 1, 'control room: no alerts panel');
    report.push('control room: three panels · confirm dialogs settle on Esc and ✕ · drag onto a lobby card from the overview');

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
    // a change made a moment before leaving the game is saved anyway (2.3 fix)
    await page.locator('.pool .chip:not(.quiet):not(.busy)').first().focus(); await page.keyboard.press('Enter'); await wait(150);
    await page.locator('.teamcol.s0 .slot').nth(1).focus(); await page.keyboard.press('Enter');
    const want = await page.evaluate(() => st.ui.build?.teams?.[0]?.jungle);
    await page.click('button:has-text("All games")'); await wait(1500);
    check(want && g3.teams[0].jungle === want, 'a lobby change made just before leaving the game was lost');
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
    // the profile drawer works on Team Formation too
    await page.locator('.tf .colL .chip button[aria-label^="Profile"]').first().click(); await wait(500);
    check(await page.locator('.drawer .dtabs').count() === 1, 'profile drawer does not open on Team Formation');
    await page.keyboard.press('Escape'); await wait(300);
    check(await page.locator('.proster .prow').count() >= 5, 'League rosters are not shown by position');
    await shot('13-team-positions');
    report.push('rotation matrix · team formation drag-and-drop · LoL position rosters · profile drawer on Team Formation');

    // evaluations: one game, many players, saved with the game
    const done = Object.values(c.sessions.s1.games).find((g) => g.status === 'done');
    if (done) {
      await page.goto(`${B}/evaluations?s=s1&g=${done.no}`); await wait(800);
      const boxes = page.locator('.wsrow textarea');
      check(await boxes.count() >= 6, 'game workspace does not list both teams');
      await boxes.nth(0).fill('Workspace note one'); await boxes.nth(5).fill('Workspace note two');
      await page.click('button:has-text("Save 2 observations")'); await wait(1200);
      const saved = Object.values(c.apps).flatMap((a) => a.notes ?? []).filter((n) => /Workspace note/.test(n.text) && n.ref?.sid === 's1' && n.ref?.gno === done.no).length;
      check(saved === 2, `game workspace saved ${saved} of 2 notes with the game`);
      await shot('14-evaluation-workspace');
      report.push('evaluations: game workspace writes for several players at once, saved with session and game');
    }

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
    const addBtn = page.locator('button:has-text("Add")').first();
    check(await addBtn.isDisabled() && /Offline/.test(await addBtn.getAttribute('title') ?? ''), 'write buttons stay enabled while offline');
    await addBtn.click({ force: true }).catch(() => {}); await wait(400);
    check(!c.handover.some((x) => x.text === 'should not be sent'), 'a change was sent while offline');
    await shot('15-offline');
    await page.unroute('**/api/manage/v1/**');
    await page.waitForSelector('.conn:not(.off):not(.wait)', { timeout: 25000 }).catch(() => errors.push('did not reconnect'));
    report.push('offline: banner shown, changes blocked; reconnects by itself');

    // phone
    await page.setViewportSize({ width: 390, height: 844 });
    for (const v of ['overview', 'games', 'teams']) {
      await page.goto(`${B}/${v}`); await wait(900);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(over <= 2, `${v}: the phone layout scrolls sideways (${over}px)`);
      if (v === 'overview') await shot('16-phone-overview');
    }
    await page.goto(`${B}/overview`); await wait(600);
    await page.click('.mobnav'); await wait(300);
    check(await page.locator('.app.navopen').count() === 1, 'phone menu did not open');
    await page.keyboard.press('Escape');
    for (const [w, hgt] of [[1024, 768], [1280, 800]]) {
      await page.setViewportSize({ width: w, height: hgt });
      for (const v of ['overview', 'applications', 'games', 'teams', 'evaluations', 'announcement']) {
        await page.goto(`${B}/${v}`); await wait(700);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        check(over <= 2, `${v} at ${w}px scrolls sideways (${over}px)`);
      }
    }
    report.push('phone (390 px), tablet (1024 px) and laptop (1280 px): no sideways scrolling; phone menu opens');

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
