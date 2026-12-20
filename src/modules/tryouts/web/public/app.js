/* NTNUI E-Sport · Tryouts page (ntnuiesport.com/tryouts/ and <bot web server>/recruit/).
 *
 * Served by the bot (src/modules/tryouts/web/public/app.js) so the page always matches the bot version. It reads and
 * changes the bot's recruitment data through /api/recruit/v1 (docs/API.md). Nothing secret is ever in this file or in
 * the page: the Discord id comes from the HttpOnly session cookie, every change needs the CSRF token from /me, and the
 * server checks every rule again.
 *
 * Views (location.hash):  (none) overview · #apply-<round id> application form · #my-application dashboard
 * The page needs <div id="ntr-app" data-api="https://…">. Plain JavaScript, no libraries, no tracking.
 */
(function () {
  'use strict';
  var root = document.getElementById('ntr-app');
  if (!root || root.getAttribute('data-ntr-ready')) return;
  root.setAttribute('data-ntr-ready', '1');
  var script = document.currentScript;
  var API = (root.getAttribute('data-api') || '').replace(/\/+$/, '');
  if (!API || API.indexOf('{{') === 0) { try { API = new URL(script.src).origin; } catch (e) { API = ''; } }
  var STANDALONE = root.getAttribute('data-standalone') === '1';
  var DISCORD = 'https://discord.gg/ntnuiesport';
  var TZ = 'Europe/Oslo';
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── Styles (scoped to .ntr) ─────────────────────────────────
  var CSS = [
    '.ntr{--bg:#0D0B10;--card:#1A1620;--line:#2A2433;--purple:#8C007E;--pink:#E05AD0;--t1:#F4F1F7;--t2:#CFC8D8;--t3:#A9A1B3;--cool:#7A6FE0;--live:#7CFFB2;--bad:#FF7A8A;color:var(--t1);font-family:Inter,system-ui,sans-serif;font-size:16px;line-height:1.5;text-align:left}',
    '.ntr *{box-sizing:border-box}',
    '.ntr h2,.ntr h3{font-family:Anton,Impact,sans-serif;text-transform:uppercase;font-weight:400;letter-spacing:.4px;margin:0;color:var(--t1)}',
    '.ntr h2{font-size:clamp(28px,5vw,40px);line-height:1.05}.ntr h3{font-size:22px;line-height:1.15}',
    '.ntr p{margin:0 0 10px;color:var(--t2)}.ntr a{color:var(--pink)}',
    '.ntr-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin:0 0 22px;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:var(--card)}',
    '.ntr-who{display:flex;align-items:center;gap:10px;color:var(--t2);font-size:14px}.ntr-who img{width:30px;height:30px;border-radius:50%}',
    '.ntr-btns{display:flex;flex-wrap:wrap;gap:8px}',
    '.ntr-btn{appearance:none;border:1px solid var(--line);background:#231d2b;color:var(--t1);font:600 15px/1 Inter,system-ui,sans-serif;padding:12px 16px;border-radius:999px;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:8px;min-height:44px;transition:transform .15s,border-color .15s,background .15s}',
    '.ntr-btn:hover{border-color:var(--pink);transform:translateY(-1px)}.ntr-btn:focus-visible{outline:2px solid var(--pink);outline-offset:2px}',
    '.ntr-btn.pri{background:linear-gradient(135deg,var(--purple),var(--pink));border-color:transparent;color:#fff}',
    '.ntr-btn.ghost{background:transparent}.ntr-btn.bad{border-color:#5a2633;color:#ffc2cb}.ntr-btn.small{padding:8px 12px;min-height:36px;font-size:14px}',
    '.ntr-btn[disabled]{opacity:.55;cursor:default;transform:none}',
    '.ntr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}',
    '.ntr-card{background:linear-gradient(160deg,#3A0634 0%,var(--card) 55%);border:1px solid var(--line);border-radius:18px;padding:20px;position:relative;overflow:hidden;transition:transform .2s,border-color .2s}',
    '.ntr-card.cool{background:linear-gradient(160deg,#1E1A36 0%,var(--card) 55%)}.ntr-card.flat{background:var(--card)}',
    '.ntr-card:hover{border-color:#4a3a57}.ntr-motion .ntr-card.lift:hover{transform:translateY(-3px)}',
    '.ntr-pills{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}',
    '.ntr-pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;letter-spacing:.3px;text-transform:uppercase;padding:5px 10px;border-radius:999px;border:1px solid var(--line);color:var(--t2);background:rgba(255,255,255,.03)}',
    '.ntr-pill.open{color:var(--live);border-color:rgba(124,255,178,.35)}.ntr-pill.open:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--live);box-shadow:0 0 8px var(--live)}',
    '.ntr-pill.upcoming{color:#cfc6ff;border-color:rgba(122,111,224,.5)}.ntr-pill.closed{color:var(--t3)}.ntr-pill.announced{color:#ffd27a;border-color:rgba(255,210,122,.35)}',
    '.ntr-pill.test{color:#ffd27a;border-color:#7a5a1a}',
    '.ntr-dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:12px 0;font-size:14px}.ntr-dl dt{color:var(--t3)}.ntr-dl dd{margin:0;color:var(--t1)}',
    '.ntr-sec{margin:34px 0 0}.ntr-sec>h2{margin-bottom:14px}',
    '.ntr-muted{color:var(--t3);font-size:14px}',
    '.ntr-msg{border-radius:14px;padding:14px 16px;margin:0 0 16px;border:1px solid var(--line);background:var(--card);color:var(--t2)}',
    '.ntr-msg strong{color:var(--t1)}.ntr-msg.ok{border-color:rgba(124,255,178,.4)}.ntr-msg.err{border-color:rgba(255,122,138,.5)}.ntr-msg.warn{border-color:rgba(255,210,122,.45)}',
    '.ntr-skel{height:170px;border-radius:18px;background:linear-gradient(90deg,#17131c,#221c29,#17131c);background-size:200% 100%;border:1px solid var(--line)}',
    '.ntr-motion .ntr-skel{animation:ntr-sh 1.4s linear infinite}@keyframes ntr-sh{to{background-position:-200% 0}}',
    '.ntr-steps{display:flex;gap:8px;margin:0 0 18px;padding:0;list-style:none;counter-reset:s;flex-wrap:wrap}',
    '.ntr-steps li{flex:1 1 120px;display:flex;align-items:center;gap:8px;font-size:13px;color:var(--t3);font-weight:600}',
    '.ntr-steps li:before{counter-increment:s;content:counter(s);display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;border:1px solid var(--line);background:var(--card);flex:none}',
    '.ntr-steps li.on{color:var(--t1)}.ntr-steps li.on:before{background:linear-gradient(135deg,var(--purple),var(--pink));border-color:transparent;box-shadow:0 0 14px rgba(224,90,208,.5)}',
    '.ntr-steps li.done:before{content:"✓";border-color:var(--pink);color:var(--pink)}',
    '.ntr-f{display:block;margin:0 0 16px}.ntr-f>span{display:block;font-weight:600;font-size:14px;margin-bottom:6px;color:var(--t1)}.ntr-f small{display:block;color:var(--t3);font-size:13px;margin-top:4px}',
    '.ntr input[type=text],.ntr textarea,.ntr select{width:100%;background:#120f16;border:1px solid var(--line);border-radius:12px;color:var(--t1);font:16px Inter,system-ui,sans-serif;padding:12px 14px;min-height:46px}',
    '.ntr textarea{min-height:90px;resize:vertical}.ntr input:focus,.ntr textarea:focus,.ntr select:focus{outline:none;border-color:var(--pink);box-shadow:0 0 0 3px rgba(224,90,208,.2)}',
    '.ntr-choices{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}',
    '.ntr-choice{display:flex;gap:10px;align-items:flex-start;padding:12px;border:1px solid var(--line);border-radius:12px;background:#120f16;cursor:pointer;min-height:46px}',
    '.ntr-choice input{margin-top:3px;accent-color:#E05AD0}.ntr-choice:has(input:checked){border-color:var(--pink);background:#24122a}',
    '.ntr-choice b{display:block;font-size:14px}.ntr-choice i{display:block;font-style:normal;color:var(--t3);font-size:12px}',
    '.ntr-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center;margin-top:20px}',
    '.ntr-review{display:grid;gap:12px}.ntr-review .ntr-card{padding:16px}.ntr-review h3{font-size:18px;display:flex;justify-content:space-between;align-items:center;gap:8px}',
    '.ntr-timeline{list-style:none;margin:0;padding:0}.ntr-timeline li{padding:8px 0 8px 18px;border-left:2px solid var(--line);position:relative;font-size:14px;color:var(--t2)}',
    '.ntr-timeline li:before{content:"";position:absolute;left:-6px;top:14px;width:10px;height:10px;border-radius:50%;background:var(--pink)}.ntr-timeline time{display:block;color:var(--t3);font-size:12px}',
    '.ntr details{border:1px solid var(--line);border-radius:12px;background:var(--card);margin:0 0 8px}.ntr summary{cursor:pointer;padding:14px 16px;font-weight:600;list-style:none}.ntr summary::-webkit-details-marker{display:none}',
    '.ntr summary:after{content:"+";float:right;color:var(--pink)}.ntr details[open] summary:after{content:"−"}.ntr details>div{padding:0 16px 14px;color:var(--t2)}',
    '.ntr-big{font-family:Anton,Impact,sans-serif;font-size:26px;text-transform:uppercase;color:var(--t1)}',
    '.ntr-status{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
    '.ntr-two{display:grid;grid-template-columns:1.4fr 1fr;gap:16px}@media(max-width:820px){.ntr-two{grid-template-columns:1fr}}',
    '.ntr-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}',
    '@media(max-width:560px){.ntr-card{padding:16px}.ntr-actions .ntr-btn{flex:1 1 auto;justify-content:center}.ntr-bar{padding:10px}}'
  ].join('');
  if (!document.getElementById('ntr-css')) { var st = document.createElement('style'); st.id = 'ntr-css'; st.textContent = CSS; document.head.appendChild(st); }
  root.classList.add('ntr');
  if (!reduced) root.classList.add('ntr-motion');

  // ── Helpers ─────────────────────────────────────────────────
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  /** Server texts may use **bold** (shared with Discord): escape first, then allow only bold. */
  function rich(s) { return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '$1'); }
  var fmtCache = {};
  function fmt(ms, kind) {
    if (!ms) return '';
    var o = kind === 'date' ? { weekday: 'short', day: 'numeric', month: 'short' } : kind === 'time' ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
    var k = kind || 'full';
    try { fmtCache[k] = fmtCache[k] || new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: TZ }, o)); return fmtCache[k].format(new Date(ms)); } catch (e) { return new Date(ms).toLocaleString(); }
  }
  function when(s) { return s.end ? fmt(s.start) + '–' + fmt(s.end, 'time') : fmt(s.start); }
  function pageUrl(hash) { var u = location.href.split('#')[0]; return u + (hash ? '#' + hash : ''); }
  function signInUrl(hash) { return API + '/api/recruit/v1/auth/login?return=' + encodeURIComponent(pageUrl(hash)); }
  function cap(s) { return String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1); }

  var state = { pub: null, me: null, forms: {}, err: null, notice: null, busy: false, step: {}, panel: null };

  function request(path, opt) {
    opt = opt || {};
    var headers = {};
    if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opt.method && opt.method !== 'GET' && state.me && state.me.csrf) headers['X-CSRF-Token'] = state.me.csrf;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, opt.timeout || 15000);
    return fetch(API + '/api/recruit/v1' + path, { method: opt.method || 'GET', credentials: 'include', headers: headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined, signal: ctl ? ctl.signal : undefined, cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, data: j || {} }; }); })
      .catch(function () { return { ok: false, status: 0, data: { error: 'The tryouts server can\'t be reached right now. Check your connection, or try again in a few minutes.', code: 'offline' } }; })
      .then(function (x) { clearTimeout(timer); return x; });
  }

  // ── Loading data ────────────────────────────────────────────
  function load() {
    state.err = null;
    render();
    return Promise.all([request('/public'), request('/me')]).then(function (r) {
      if (!r[0].ok) { state.err = r[0].data.error || 'Couldn\'t load the tryouts.'; state.pub = null; }
      else state.pub = r[0].data;
      state.me = r[1].ok ? r[1].data : { signedIn: false, signIn: state.pub ? state.pub.signIn : false, invite: DISCORD };
      if (state.pub && state.pub.invite) DISCORD = state.pub.invite;
      // came back from Discord sign-in but the browser didn't keep the cookie (third-party cookies blocked)
      var tried = false; try { tried = sessionStorage.getItem('ntr_signin') === '1'; sessionStorage.removeItem('ntr_signin'); } catch (e) { /* private mode */ }
      if (tried && !state.me.signedIn && !STANDALONE) state.notice = { kind: 'warn', html: 'Your browser didn\'t keep the sign-in. Open the <a href="' + esc(API + '/recruit/' + location.hash) + '">Tryouts page on our app server</a> instead; it works the same.' };
      render();
    });
  }
  function refreshMe() { return request('/me').then(function (r) { if (r.ok) state.me = r.data; render(); }); }
  function getForm(cid) {
    if (state.forms[cid]) return Promise.resolve(state.forms[cid]);
    return request('/rounds/' + encodeURIComponent(cid) + '/form').then(function (r) { if (r.ok && r.data.form) state.forms[cid] = r.data.form; return r.ok && r.data.form ? r.data.form : { error: r.data.error || 'Couldn\'t load the form.' }; });
  }
  function roundOf(cid) {
    var mine = myRound(cid);
    if (mine) return mine.round;
    var list = (state.pub && state.pub.rounds) || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === cid) return list[i];
    return null;
  }
  function myRound(cid) {
    var list = (state.me && state.me.rounds) || [];
    for (var i = 0; i < list.length; i++) if (list[i].round.id === cid) return list[i];
    return null;
  }
  function setMine(view) {
    if (!view || !state.me) return;
    var list = state.me.rounds || (state.me.rounds = []);
    for (var i = 0; i < list.length; i++) if (list[i].round.id === view.round.id) { list[i] = view; return; }
    list.push(view);
  }
  function act(method, path, body) {
    if (state.busy) return Promise.resolve({ ok: false, data: { error: 'Still working on the last change…' } });
    state.busy = true; render();
    return request(path, { method: method, body: body }).then(function (r) {
      state.busy = false;
      if (r.data && r.data.application) setMine(r.data.application);
      if (r.status === 401) { state.me = { signedIn: false, signIn: true, invite: DISCORD }; }
      if (r.data && r.data.reload) refreshMe();
      return r;
    });
  }

  // ── Router ──────────────────────────────────────────────────
  function route() {
    var h = decodeURIComponent((location.hash || '').slice(1));
    if (h.indexOf('signin-error=') === 0) {
      var why = h.split('=')[1];
      var text = { cancelled: 'Sign-in was cancelled.', expired: 'The sign-in link expired. Please try again.', 'discord-down': 'Discord isn\'t answering right now. Try again in a few minutes.' }[why] || 'Sign-in didn\'t work. Please try again.';
      state.notice = { kind: 'err', html: esc(text) };
      try { history.replaceState(null, '', pageUrl('')); } catch (e) { location.hash = ''; }
      return { view: 'home' };
    }
    if (h === 'my-application') return { view: 'mine' };
    if (h.indexOf('apply-') === 0) return { view: 'apply', cid: h.slice(6) };
    return { view: 'home' };
  }
  function go(hash) { if (location.hash.slice(1) === hash) render(); else location.hash = hash; window.scrollTo && root.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); }
  window.addEventListener('hashchange', function () { state.panel = null; render(); });

  // ── Rendering ───────────────────────────────────────────────
  function render() {
    var r = route();
    var html = bar() + (state.notice ? '<div class="ntr-msg ' + state.notice.kind + '" role="status">' + state.notice.html + '</div>' : '');
    if (!state.pub && !state.err) html += loading();
    else if (state.err && !state.pub) html += errorBox(state.err);
    else if (r.view === 'apply') html += applyView(r.cid);
    else if (r.view === 'mine') html += mineView();
    else html += homeView();
    var focus = document.activeElement && root.contains(document.activeElement) ? document.activeElement.getAttribute('data-k') : null;
    root.innerHTML = html;
    if (focus) { var el = root.querySelector('[data-k="' + focus + '"]'); if (el) el.focus(); }
  }
  function bar() {
    var me = state.me;
    if (!me) return '';
    var right = '';
    if (me.signedIn) {
      right = '<div class="ntr-btns"><a class="ntr-btn small" href="#my-application">My Application</a><button class="ntr-btn small ghost" data-act="logout">Sign out</button></div>';
      return '<div class="ntr-bar"><div class="ntr-who">' + (me.user.avatar ? '<img src="' + esc(me.user.avatar) + '" alt="">' : '') + '<span>Signed in as <strong>' + esc(me.user.name) + '</strong></span></div>' + right + '</div>';
    }
    if (!me.signIn) return '';
    return '<div class="ntr-bar"><div class="ntr-who"><span>Sign in with Discord to apply or see your application.</span></div><div class="ntr-btns"><a class="ntr-btn small pri" data-act="signin" href="' + esc(signInUrl(location.hash.slice(1))) + '">Sign in with Discord</a></div></div>';
  }
  function loading() { return '<div aria-busy="true"><span class="ntr-sr">Loading tryouts…</span><div class="ntr-grid"><div class="ntr-skel"></div><div class="ntr-skel"></div></div></div>'; }
  function errorBox(text) {
    return '<div class="ntr-card flat" role="alert"><h3>Tryouts can\'t load right now</h3><p>' + rich(text) + '</p><p class="ntr-muted">Applications and invitations still work on Discord.</p><div class="ntr-btns"><button class="ntr-btn pri" data-act="retry">Try again</button><a class="ntr-btn" href="' + esc(DISCORD) + '" target="_blank" rel="noopener">Open Discord</a></div></div>';
  }
  var STATUS_LABEL = { open: 'Applications open', upcoming: 'Opens soon', closed: 'Applications closed', announced: 'Teams announced' };

  function homeView() {
    var rounds = state.pub.rounds || [];
    var html = '';
    var mineCount = ((state.me && state.me.rounds) || []).filter(function (v) { return v.application || v.draft; }).length;
    if (mineCount) html += '<div class="ntr-msg ok">You have ' + (mineCount === 1 ? 'an application' : mineCount + ' applications') + ' in progress. <a href="#my-application">View My Application</a></div>';
    html += '<section class="ntr-sec" style="margin-top:0"><h2>Recruitment rounds</h2>';
    if (!rounds.length) {
      html += '<div class="ntr-card flat"><h3>Applications are closed</h3><p>You can\'t apply right now. Want to join a team? Ask in the <strong>#recruitment</strong> channel on our Discord, and keep an eye on it: new rounds are announced there, usually at the start of each semester.</p><div class="ntr-btns"><a class="ntr-btn pri" href="' + esc(DISCORD) + '" target="_blank" rel="noopener">Go to #recruitment on Discord</a></div></div>';
    } else {
      html += '<div class="ntr-grid">' + rounds.map(roundCard).join('') + '</div>';
    }
    html += '</section>';
    html += '<section class="ntr-sec"><h2>Competitive or Community</h2><div class="ntr-grid">' + (state.pub.tracks || []).map(function (t) {
      return '<div class="ntr-card ' + (t.id === 'community' ? 'cool' : '') + ' lift"><h3>' + esc(t.label) + '</h3><p>' + esc(t.blurb) + '</p></div>';
    }).join('') + '</div></section>';
    html += '<section class="ntr-sec"><h2>Who can join</h2><div class="ntr-card flat"><p>Our teams are mainly for <strong>NTNU students</strong>. Not at NTNU, not a student, or an alumnus and still want to play? Contact us first (open a ticket on Discord) and we\'ll see what we can do.</p><p>To play on a team you need:</p><ul style="color:var(--t2);margin:0 0 10px;padding-left:20px"><li>NTNUI membership (50 kr for NTNU students)</li><li>The NTNUI E-Sport kontingent (100 kr, Vipps to #623384)</li><li>A SiT training membership</li></ul><p class="ntr-muted">You can apply first and sort out the memberships before the season starts. Sign-in uses your Discord account, and tryouts, team channels and results all happen on Discord.</p></div></section>';
    html += '<section class="ntr-sec"><h2>FAQ</h2>' + (state.pub.faq || []).map(function (f) { return '<details><summary>' + esc(f.q) + '</summary><div>' + rich(f.a) + '</div></details>'; }).join('') + '</section>';
    return html;
  }
  function roundCard(r) {
    var mine = myRound(r.id);
    var a = mine && mine.application, dr = mine && mine.draft;
    var btn;
    if (a && !a.withdrawn) btn = '<a class="ntr-btn pri" href="#my-application">View My Application</a>';
    else if (dr && !dr.editing) btn = '<a class="ntr-btn pri" href="#apply-' + esc(r.id) + '">Continue Application</a>';
    else if (r.acceptsApplications) btn = '<a class="ntr-btn pri" href="#apply-' + esc(r.id) + '">Apply</a>';
    else btn = '<a class="ntr-btn" href="' + esc(DISCORD) + '" target="_blank" rel="noopener">' + (r.status === 'upcoming' ? 'Questions? Ask in #recruitment' : 'Missed it? Ask in #recruitment') + '</a>';
    var sess = (r.sessions || []).slice(0, 4).map(function (s) { return esc(when(s)) + (s.live ? ' <span class="ntr-pill open" style="padding:2px 8px">live</span>' : ''); }).join('<br>');
    return '<article class="ntr-card lift">' +
      '<div class="ntr-pills"><span class="ntr-pill ' + esc(r.status) + '">' + esc(STATUS_LABEL[r.status] || r.status) + '</span>' + (r.test ? '<span class="ntr-pill test">Test round (only managers see this)</span>' : '') + '</div>' +
      '<h3>' + esc(r.game.name) + '</h3><p class="ntr-muted" style="margin:2px 0 0">' + esc(r.name) + '</p>' +
      '<div class="ntr-pills">' + (r.tracks || []).map(function (t) { return '<span class="ntr-pill">' + esc(t.short) + '</span>'; }).join('') + '</div>' +
      '<dl class="ntr-dl">' +
      (r.status === 'upcoming' && r.opensAt ? '<dt>Opens</dt><dd>' + esc(fmt(r.opensAt)) + '</dd>' : '') +
      (r.deadline ? '<dt>Apply by</dt><dd>' + esc(fmt(r.deadline)) + '</dd>' : '') +
      (sess ? '<dt>Tryouts</dt><dd>' + sess + '</dd>' : '') +
      (r.announcedAt ? '<dt>Announced</dt><dd>' + esc(fmt(r.announcedAt, 'date')) + '</dd>' : r.announceAt ? '<dt>Teams out</dt><dd>' + esc(fmt(r.announceAt, 'date')) + '</dd>' : '') +
      '</dl>' +
      (r.requirements ? '<p style="font-size:14px">' + rich(r.requirements) + '</p>' : '') +
      (r.faq ? '<details><summary>About this round</summary><div>' + rich(r.faq) + '</div></details>' : '') +
      (btn ? '<div class="ntr-btns" style="margin-top:12px">' + btn + '</div>' : '') +
      '</article>';
  }

  // ── Gate: signed in and on the server ───────────────────────
  function gate(hash) {
    var me = state.me;
    if (!me || !me.signedIn) {
      if (me && me.signIn === false) return '<div class="ntr-card flat"><h3>Apply on Discord</h3><p>Website sign-in isn\'t switched on yet. Use the Team Recruitment panel on our Discord: it\'s the same application.</p><a class="ntr-btn pri" href="' + esc(DISCORD) + '" target="_blank" rel="noopener">Open Discord</a></div>';
      return '<div class="ntr-card flat"><h3>Sign in with Discord</h3><p>We use your Discord account so invitations, team channels and results reach you. We only see your Discord name and id.</p><div class="ntr-btns"><a class="ntr-btn pri" data-act="signin" href="' + esc(signInUrl(hash)) + '">Sign in with Discord</a><a class="ntr-btn ghost" href="#">Back</a></div></div>';
    }
    if (me.membership === 'not_member') return '<div class="ntr-card flat"><h3>Join our Discord first</h3><p>Tryouts, team channels and results all happen on the NTNUI E-Sport Discord server. Join it, then come back here.</p><div class="ntr-btns"><a class="ntr-btn pri" href="' + esc(me.invite || DISCORD) + '" target="_blank" rel="noopener">Join the Discord</a><button class="ntr-btn" data-act="recheck">I\'ve joined</button></div><p class="ntr-muted" style="margin-top:10px">It can take a few seconds before we see that you joined.</p></div>';
    if (me.membership === 'unknown') return '<div class="ntr-card flat" role="alert"><h3>Can\'t check Discord right now</h3><p>We couldn\'t check your server membership. The bot may be restarting.</p><button class="ntr-btn pri" data-act="recheck">Try again</button></div>';
    return null;
  }

  // ── Apply ───────────────────────────────────────────────────
  var STEP_NAMES = ['Player info', 'Team & roles', 'Availability', 'Review & submit'];
  function applyView(cid) {
    var g = gate('apply-' + cid);
    var r = roundOf(cid);
    if (!r) return '<div class="ntr-card flat"><h3>Round not found</h3><p>This recruitment round isn\'t available any more.</p><a class="ntr-btn" href="#">See all rounds</a></div>';
    var head = '<p class="ntr-muted" style="margin:0 0 4px"><a href="#">← All rounds</a></p><h2 style="margin-bottom:14px">' + esc(r.game.name) + ' application</h2>';
    if (g) return head + g;
    var mine = myRound(cid);
    var form = state.forms[cid];
    if (!form) { getForm(cid).then(function (f) { if (f.error) state.notice = { kind: 'err', html: rich(f.error) }; render(); }); return head + loading(); }
    var dr = mine && mine.draft;
    var a = mine && mine.application;
    if (!dr) {
      if (a && !a.withdrawn) return head + '<div class="ntr-msg">You have already applied for this round. <a href="#my-application">View My Application</a></div>';
      if (!r.acceptsApplications) return head + '<div class="ntr-msg warn">This round isn\'t taking applications right now.</div>';
      if (!state.busy) act('POST', '/rounds/' + encodeURIComponent(cid) + '/start', {}).then(function (x) { if (!x.ok) state.notice = { kind: 'err', html: rich(x.data.error) }; render(); });
      return head + loading();
    }
    var n = state.step[cid] || firstOpenStep(dr);
    state.step[cid] = n;
    var steps = '<ol class="ntr-steps">' + STEP_NAMES.map(function (name, i) { var k = i + 1; return '<li class="' + (k === n ? 'on' : '') + ((dr.done || []).indexOf(k) >= 0 && k !== n ? ' done' : '') + '">' + esc(name) + '</li>'; }).join('') + '</ol>';
    var intro = dr.editing ? '<div class="ntr-msg">You are editing your application. Changes are only saved when you press <strong>Save Changes</strong> on the last step.</div>' : dr.prefilled && n === 1 ? '<div class="ntr-msg">We filled in what we know from your inhouse profile. Check it, especially your ranks.</div>' : '';
    var err = state.stepErr && state.stepErr.cid === cid ? '<div class="ntr-msg err" role="alert">' + rich(state.stepErr.text) + '</div>' : '';
    var body = n === 4 ? review(cid, r, form, dr) : '<form class="ntr-card flat" data-form="step" data-cid="' + esc(cid) + '" data-n="' + n + '" novalidate><h3 style="margin-bottom:14px">' + esc(STEP_NAMES[n - 1]) + '</h3>' + stepFields(n, form, dr.answers || {}) + stepActions(n, dr) + '</form>';
    return head + steps + intro + err + body;
  }
  function firstOpenStep(dr) { for (var k = 1; k <= 3; k++) if ((dr.done || []).indexOf(k) < 0) return k; return 4; }
  function field(label, inner, hint) { return '<label class="ntr-f"><span>' + esc(label) + '</span>' + inner + (hint ? '<small>' + rich(hint) + '</small>' : '') + '</label>'; }
  function text(name, value, opt) { opt = opt || {}; return '<input type="text" name="' + esc(name) + '" data-k="' + esc(name) + '" value="' + esc(value || '') + '" maxlength="' + (opt.max || 100) + '"' + (opt.placeholder ? ' placeholder="' + esc(opt.placeholder) + '"' : '') + (opt.required ? ' required aria-required="true"' : '') + ' autocomplete="off">'; }
  function choice(type, name, value, checked, label, sub) { return '<label class="ntr-choice"><input type="' + type + '" name="' + esc(name) + '" value="' + esc(value) + '"' + (checked ? ' checked' : '') + '><span><b>' + esc(label) + '</b>' + (sub ? '<i>' + esc(sub) + '</i>' : '') + '</span></label>'; }
  function stepFields(n, form, x) {
    var h = '';
    if (n === 1) {
      form.account.forEach(function (f) { h += field(f.label + (f.required ? '' : ' (optional)'), text('account.' + f.id, (x.account || {})[f.id], { max: f.max, placeholder: f.placeholder, required: f.required }), f.hint); });
      form.ranks.forEach(function (f) { h += field(f.label + (f.required ? '' : ' (optional)'), text(f.id, x[f.id], { max: f.max, placeholder: f.placeholder, required: f.required }), f.hint || ('Write it like ' + form.rankHelp + '.')); });
    } else if (n === 2) {
      if (form.tracks.length > 1) h += '<fieldset style="border:0;padding:0;margin:0 0 16px"><legend class="ntr-f" style="margin:0 0 6px;font-weight:600;font-size:14px">Which teams are you applying for?</legend><div class="ntr-choices">' + form.tracks.map(function (t) { return choice('radio', 'track', t.id, x.track === t.id, t.label, t.blurb); }).join('') + '</div></fieldset>';
      else if (form.tracks[0]) h += '<p class="ntr-muted">This round is for <strong>' + esc(form.tracks[0].label) + '</strong>.</p>';
      h += field('Primary role', '<select name="primary" data-k="primary"><option value="">Pick a role</option>' + form.roles.map(function (r) { return '<option value="' + esc(r.id) + '"' + (x.primary === r.id ? ' selected' : '') + '>' + esc(r.label) + '</option>'; }).join('') + '</select>');
      h += field('Secondary role (optional)', '<select name="secondary" data-k="secondary"><option value="none">None</option>' + form.roles.map(function (r) { return '<option value="' + esc(r.id) + '"' + (x.secondary === r.id ? ' selected' : '') + '>' + esc(r.label) + '</option>'; }).join('') + '</select>');
      h += field('Team experience (optional)', '<textarea name="experience" data-k="experience" maxlength="' + form.limits.experience + '" placeholder="Earlier teams, leagues or tournaments">' + esc(x.experience || '') + '</textarea>');
    } else if (n === 3) {
      h += availabilityFields(form, x);
    }
    return h;
  }
  function availabilityFields(form, x) {
    var h = '<fieldset style="border:0;padding:0;margin:0 0 16px"><legend style="font-weight:600;font-size:14px;margin-bottom:6px">Days you can usually practise</legend><div class="ntr-choices">' + form.days.map(function (d) { return choice('checkbox', 'days', d.id, (x.days || []).indexOf(d.id) >= 0, d.label); }).join('') + '</div></fieldset>';
    h += '<fieldset style="border:0;padding:0;margin:0 0 16px"><legend style="font-weight:600;font-size:14px;margin-bottom:6px">How much can you practise?</legend><div class="ntr-choices">' + form.commitment.map(function (c) { return choice('radio', 'commitment', c.id, x.commitment === c.id, c.label); }).join('') + '</div></fieldset>';
    if (form.sessions.length) h += '<fieldset style="border:0;padding:0;margin:0 0 16px"><legend style="font-weight:600;font-size:14px;margin-bottom:6px">Can you attend the tryout?</legend><div class="ntr-choices">' + form.sessions.map(function (s) { return choice('checkbox', 'sessionAvail', s.id, (x.sessionAvail || []).indexOf(s.id) >= 0, 'Tryout · ' + when(s), ''); }).join('') + '</div><small class="ntr-muted">The tryout time is fixed. Tick it if you can make it; if you can\'t, tell us below.</small></fieldset>';
    h += field('Anything else? (optional)', '<textarea name="extra" data-k="extra" maxlength="' + form.limits.extra + '" placeholder="Exams, trips, anything we should know">' + esc(x.extra || '') + '</textarea>');
    return h;
  }
  function stepActions(n, dr) {
    var back = n > 1 ? '<button type="button" class="ntr-btn ghost" data-act="step" data-to="' + (n - 1) + '">Back</button>' : '<button type="button" class="ntr-btn ghost bad" data-act="discard">' + (dr.editing ? 'Cancel editing' : 'Discard application') + '</button>';
    return '<div class="ntr-actions">' + back + '<button type="submit" class="ntr-btn pri"' + (state.busy ? ' disabled' : '') + '>' + (state.busy ? 'Saving…' : 'Save and continue') + '</button></div>';
  }
  function readForm(f, n) {
    var get = function (name) { var el = f.elements[name]; return el ? el.value : ''; };
    var all = function (name) { return Array.prototype.slice.call(f.querySelectorAll('input[name="' + name + '"]:checked')).map(function (el) { return el.value; }); };
    if (n === 1) {
      var acc = {};
      Array.prototype.forEach.call(f.querySelectorAll('input[name^="account."]'), function (el) { acc[el.name.slice(8)] = el.value; });
      return { account: acc, current: get('current'), peak: get('peak') };
    }
    if (n === 2) { var tr = all('track'); return { track: tr[0] || '', primary: get('primary'), secondary: get('secondary'), experience: get('experience') }; }
    var com = all('commitment');
    return { days: all('days'), commitment: com[0] || '', sessionAvail: all('sessionAvail'), extra: get('extra') };
  }
  function review(cid, r, form, dr) {
    var x = dr.answers || {};
    var lab = function (list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].label; return '—'; };
    var acc = form.account.map(function (f) { return '<dt>' + esc(f.label) + '</dt><dd>' + esc((x.account || {})[f.id] || '—') + '</dd>'; }).join('');
    var sec = function (k, title, inner) { return '<div class="ntr-card flat"><h3>' + esc(title) + ' <button class="ntr-btn small ghost" data-act="step" data-to="' + k + '">Edit</button></h3><dl class="ntr-dl">' + inner + '</dl></div>'; };
    var sess = (x.sessionAvail || []).map(function (sid) { for (var i = 0; i < form.sessions.length; i++) if (form.sessions[i].id === sid) return 'Session #' + form.sessions[i].no + ' (' + when(form.sessions[i]) + ')'; return null; }).filter(Boolean);
    return '<div class="ntr-review">' +
      sec(1, 'Player info', acc + '<dt>Current rank</dt><dd>' + esc(x.current || '—') + '</dd><dt>Season peak</dt><dd>' + esc(x.peak || '—') + '</dd>') +
      sec(2, 'Team & roles', '<dt>Teams</dt><dd>' + esc(lab(form.tracks, x.track)) + '</dd><dt>Primary</dt><dd>' + esc(lab(form.roles, x.primary)) + '</dd><dt>Secondary</dt><dd>' + esc(x.secondary ? lab(form.roles, x.secondary) : 'None') + '</dd>' + (x.experience ? '<dt>Experience</dt><dd>' + esc(x.experience) + '</dd>' : '')) +
      sec(3, 'Availability', '<dt>Days</dt><dd>' + esc((x.days || []).map(function (d) { return lab(form.days, d); }).join(', ') || '—') + '</dd><dt>Practice</dt><dd>' + esc(lab(form.commitment, x.commitment)) + '</dd>' + (form.sessions.length ? '<dt>Sessions</dt><dd>' + esc(sess.join(', ') || 'None picked') + '</dd>' : '') + (x.extra ? '<dt>Notes</dt><dd>' + esc(x.extra) + '</dd>' : '')) +
      '<div class="ntr-actions"><button class="ntr-btn ghost" data-act="step" data-to="3">Back</button><button class="ntr-btn pri" data-act="submit" data-cid="' + esc(cid) + '"' + (state.busy ? ' disabled' : '') + '>' + (state.busy ? 'Sending…' : dr.editing ? 'Save Changes' : 'Submit Application') + '</button></div></div>';
  }

  // ── My Application ──────────────────────────────────────────
  function mineView() {
    var g = gate('my-application');
    var head = '<p class="ntr-muted" style="margin:0 0 4px"><a href="#">← All rounds</a></p><h2 style="margin-bottom:14px">My Application</h2>';
    if (g) return head + g;
    var list = (state.me.rounds || []).filter(function (v) { return v.application || v.draft; });
    if (!list.length) return head + '<div class="ntr-card flat"><h3>No applications yet</h3><p>When you apply for a round, on the website or on Discord, it shows up here.</p><a class="ntr-btn pri" href="#">See recruitment rounds</a></div>';
    return head + list.map(appCard).join('');
  }
  function appCard(v) {
    var r = v.round, a = v.application, dr = v.draft, cid = r.id, P = state.panel && state.panel.cid === cid ? state.panel : null;
    var h = '<section class="ntr-card flat" style="margin-bottom:18px"><div class="ntr-pills"><span class="ntr-pill ' + esc(r.status) + '">' + esc(STATUS_LABEL[r.status] || r.status) + '</span>' + (r.test ? '<span class="ntr-pill test">Test round</span>' : '') + '</div><h3>' + esc(r.game.name) + ' · ' + esc(r.name) + '</h3>';
    if (!a) {
      return h + '<p style="margin-top:8px">You started an application but haven\'t sent it yet. It\'s saved, so you can continue on the website or on Discord.</p><div class="ntr-btns">' + (r.acceptsApplications ? '<a class="ntr-btn pri" href="#apply-' + esc(cid) + '">Continue Application</a>' : '<span class="ntr-muted">This round has stopped taking applications.</span>') + '</div></section>';
    }
    h += '<div class="ntr-two" style="margin-top:12px"><div>';
    h += '<div class="ntr-status"><span class="ntr-big">' + esc(a.status.label) + '</span></div>';
    if (a.team) h += '<div class="ntr-msg ok" style="margin-top:10px">You\'re on <strong>' + esc(a.team.name) + '</strong>' + (a.team.type ? ' (' + esc(a.team.type) + ')' : '') + '. Your team channel is on Discord.</div>';
    h += '<p class="ntr-muted">Sent ' + esc(fmt(a.submittedAt)) + (a.updatedAt && a.updatedAt !== a.submittedAt ? ' · updated ' + esc(fmt(a.updatedAt)) : '') + '</p>';
    if (dr && dr.editing) h += '<div class="ntr-msg warn">You have unsaved edits. <a href="#apply-' + esc(cid) + '">Continue editing</a> or <button class="ntr-btn small ghost" data-act="discard" data-cid="' + esc(cid) + '">discard them</button></div>';
    // invitations
    (v.invites || []).forEach(function (iv) {
      var actionable = iv.canConfirm || iv.canReschedule;
      h += '<div class="ntr-card ' + (iv.status === 'pending' ? '' : 'cool') + '" style="margin:12px 0;padding:16px"><h3 style="font-size:18px">Tryout Session #' + esc(iv.no) + '</h3><p style="margin:4px 0">' + esc(when(iv)) + '</p><p class="ntr-muted" style="margin:0 0 8px">' + esc(iv.statusText) + '</p>' + (iv.notes ? '<p style="font-size:14px">' + rich(iv.notes) + '</p>' : '');
      if (actionable) {
        h += '<div class="ntr-btns">' + (iv.canConfirm ? '<button class="ntr-btn pri small" data-act="confirm" data-cid="' + esc(cid) + '" data-sid="' + esc(iv.sid) + '" data-ver="' + esc(iv.ver) + '"' + (state.busy ? ' disabled' : '') + '>' + (iv.reconfirm ? 'Confirm the New Time' : 'Confirm') + '</button>' : '') + (iv.canReschedule ? '<button class="ntr-btn small" data-act="panel" data-p="resched" data-cid="' + esc(cid) + '" data-sid="' + esc(iv.sid) + '">Can\'t Make It</button>' : '') + '</div>';
        if (P && P.p === 'resched' && P.sid === iv.sid) {
          h += '<form data-form="resched" data-cid="' + esc(cid) + '" data-sid="' + esc(iv.sid) + '" data-ver="' + esc(iv.ver) + '" style="margin-top:12px">' + (iv.otherSessions.length ? '<p style="font-weight:600;font-size:14px;margin-bottom:6px">Other tryout times you could make (if any)</p><div class="ntr-choices" style="margin-bottom:12px">' + iv.otherSessions.map(function (s) { return choice('checkbox', 'canAttend', s.id, false, 'Session #' + s.no, fmt(s.start)); }).join('') + '</div>' : '') + field('Note for the Tryout Managers (optional)', '<textarea name="note" data-k="note" maxlength="300"></textarea>') + '<div class="ntr-btns"><button class="ntr-btn pri small" type="submit"' + (state.busy ? ' disabled' : '') + '>Send</button><button type="button" class="ntr-btn ghost small" data-act="panel" data-p="">Cancel</button></div></form>';
        }
      }
      h += '</div>';
    });
    // actions
    var c = v.can || {};
    h += '<div class="ntr-btns" style="margin-top:12px">' +
      (c.edit ? '<button class="ntr-btn small" data-act="edit" data-cid="' + esc(cid) + '">Edit Application</button>' : '') +
      (c.availability ? '<button class="ntr-btn small" data-act="panel" data-p="avail" data-cid="' + esc(cid) + '">Update Availability</button>' : '') +
      (c.contact ? '<button class="ntr-btn small" data-act="panel" data-p="contact" data-cid="' + esc(cid) + '">Contact the Managers</button>' : '') +
      (c.withdraw ? '<button class="ntr-btn small bad" data-act="panel" data-p="withdraw" data-cid="' + esc(cid) + '">Withdraw</button>' : '') +
      (c.apply ? '<a class="ntr-btn small pri" href="#apply-' + esc(cid) + '">Apply Again</a>' : '') + '</div>';
    if (P && P.p === 'avail') {
      var form = state.forms[cid];
      if (!form) { getForm(cid).then(render); h += loading(); }
      else h += '<form class="ntr-card flat" data-form="avail" data-cid="' + esc(cid) + '" style="margin-top:12px;padding:16px">' + availabilityFields(form, a.answers || {}) + '<div class="ntr-btns"><button class="ntr-btn pri small" type="submit"' + (state.busy ? ' disabled' : '') + '>Save availability</button><button type="button" class="ntr-btn ghost small" data-act="panel" data-p="">Cancel</button></div></form>';
    }
    if (P && P.p === 'contact') h += '<form class="ntr-card flat" data-form="contact" data-cid="' + esc(cid) + '" style="margin-top:12px;padding:16px">' + field('Message to the Tryout Managers', '<textarea name="message" data-k="message" maxlength="1000" required></textarea>', 'They answer on Discord.') + '<div class="ntr-btns"><button class="ntr-btn pri small" type="submit"' + (state.busy ? ' disabled' : '') + '>Send</button><button type="button" class="ntr-btn ghost small" data-act="panel" data-p="">Cancel</button></div></form>';
    if (P && P.p === 'withdraw') h += '<div class="ntr-msg err" style="margin-top:12px"><p><strong>Withdraw your application?</strong> Your invitations end and you leave any tryout channels. You can apply again while the round is open.</p><div class="ntr-btns"><button class="ntr-btn bad small" data-act="withdraw" data-cid="' + esc(cid) + '"' + (state.busy ? ' disabled' : '') + '>Yes, withdraw</button><button class="ntr-btn ghost small" data-act="panel" data-p="">Keep my application</button></div></div>';
    h += '</div><div>';
    // summary + updates
    var L = a.labels || {}, x = a.answers || {};
    h += '<h3 style="font-size:18px;margin-bottom:6px">Your answers</h3><dl class="ntr-dl">' + (L.ign ? '<dt>Name</dt><dd>' + esc(L.ign) + '</dd>' : '') + '<dt>Rank</dt><dd>' + esc(x.current || '—') + (x.peak ? ' · peak ' + esc(x.peak) : '') + '</dd><dt>Teams</dt><dd>' + esc(L.track || '—') + '</dd><dt>Roles</dt><dd>' + esc([L.primary, L.secondary].filter(Boolean).join(', ') || '—') + '</dd><dt>Days</dt><dd>' + esc((L.days || []).join(', ') || '—') + '</dd><dt>Practice</dt><dd>' + esc(L.commitment || '—') + '</dd></dl>';
    if ((v.updates || []).length) h += '<h3 style="font-size:18px;margin:16px 0 6px">Updates</h3><ul class="ntr-timeline">' + v.updates.map(function (u) { return '<li><time>' + esc(fmt(u.at)) + '</time>' + rich(u.text) + '</li>'; }).join('') + '</ul>';
    h += '</div></div></section>';
    return h;
  }

  // ── Events ──────────────────────────────────────────────────
  function done(r, okText, next) {
    if (r.ok) { state.notice = okText ? { kind: 'ok', html: okText } : null; state.panel = null; if (next) next(); }
    else state.notice = { kind: 'err', html: rich(r.data.error || 'That didn\'t work. Please try again.') + (r.data.join ? ' <a href="' + esc(r.data.join) + '" target="_blank" rel="noopener">Join the Discord</a>' : '') };
    render();
  }
  root.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t || !root.contains(t)) return;
    var a = t.getAttribute('data-act'), cid = t.getAttribute('data-cid'), base = cid ? '/rounds/' + encodeURIComponent(cid) : '';
    if (a === 'signin') { try { sessionStorage.setItem('ntr_signin', '1'); } catch (x) { /* private mode */ } return; }
    e.preventDefault();
    if (a === 'retry') return load();
    if (a === 'recheck') { state.notice = null; return refreshMe(); }
    if (a === 'logout') return request('/auth/logout', { method: 'POST', body: {} }).then(function () { state.me = { signedIn: false, signIn: true, invite: DISCORD }; state.notice = { kind: 'ok', html: 'Signed out.' }; go(''); });
    if (a === 'step') { var cur = route().cid; state.stepErr = null; state.step[cur] = Number(t.getAttribute('data-to')); return render(); }
    if (a === 'panel') { state.panel = t.getAttribute('data-p') ? { p: t.getAttribute('data-p'), cid: cid, sid: t.getAttribute('data-sid') } : null; return render(); }
    if (a === 'discard') {
      var c2 = cid || route().cid;
      return act('DELETE', '/rounds/' + encodeURIComponent(c2) + '/draft').then(function (r) { if (r.ok) { var m = myRound(c2); if (m) m.draft = null; delete state.step[c2]; } done(r, 'Your unsaved changes were thrown away.', function () { go(myRound(c2) && myRound(c2).application ? 'my-application' : ''); }); });
    }
    if (a === 'submit') {
      var before = myRound(cid), editing = Boolean(before && before.draft && before.draft.editing);
      return act('POST', base + '/submit', {}).then(function (r) {
        if (!r.ok && r.data.step) { state.step[cid] = r.data.step; state.stepErr = { cid: cid, text: r.data.error }; return render(); }
        if (r.ok) { delete state.step[cid]; state.stepErr = null; }
        done(r, editing ? '<strong>Changes saved.</strong>' : '<strong>Application submitted.</strong> We\'ll message you on Discord, and you can follow it here.', function () { go('my-application'); });
      });
    }
    if (a === 'edit') return act('POST', base + '/edit', {}).then(function (r) { done(r, '', function () { state.step[cid] = 1; go('apply-' + cid); }); });
    if (a === 'withdraw') return act('POST', base + '/withdraw', {}).then(function (r) { done(r, 'Your application was withdrawn.'); });
    if (a === 'confirm') return act('POST', base + '/invites/' + encodeURIComponent(t.getAttribute('data-sid')) + '/confirm', { ver: t.getAttribute('data-ver') }).then(function (r) { done(r, '<strong>Confirmed.</strong> See you at the tryout. The voice channel opens on Discord shortly before it starts.'); });
  });
  root.addEventListener('submit', function (e) {
    var f = e.target, kind = f.getAttribute('data-form');
    if (!kind) return;
    e.preventDefault();
    var cid = f.getAttribute('data-cid'), base = '/rounds/' + encodeURIComponent(cid);
    if (kind === 'step') {
      var n = Number(f.getAttribute('data-n'));
      return act('PUT', base + '/steps/' + n, { input: readForm(f, n) }).then(function (r) {
        if (!r.ok) { state.stepErr = { cid: cid, text: r.data.error || 'Couldn\'t save that step.' }; return render(); }
        if (r.data.stepError) { state.stepErr = { cid: cid, text: r.data.stepError }; return render(); }
        state.stepErr = null; state.notice = null; state.step[cid] = n + 1; render();
        root.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      });
    }
    if (kind === 'avail') return act('POST', base + '/availability', readForm(f, 3)).then(function (r) { done(r, 'Your availability was updated.'); });
    if (kind === 'contact') return act('POST', base + '/contact', { message: f.elements.message.value }).then(function (r) { done(r, 'Message sent. The Tryout Managers answer on Discord.'); });
    if (kind === 'resched') {
      var picks = Array.prototype.slice.call(f.querySelectorAll('input[name="canAttend"]:checked')).map(function (el) { return el.value; });
      return act('POST', base + '/invites/' + encodeURIComponent(f.getAttribute('data-sid')) + '/reschedule', { ver: f.getAttribute('data-ver'), note: f.elements.note.value, canAttend: picks }).then(function (r) { done(r, 'Thanks for letting us know. The Tryout Managers will try to get back to you.'); });
    }
  });
  // Coming back to the tab: pick up changes made on Discord meanwhile (not while typing in a form)
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && state.me && state.me.signedIn && !root.querySelector('form')) refreshMe();
  });

  load();
  window.NTRecruit = { reload: load, version: 1 };
})();
