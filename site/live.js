// Live-site layer for the console. The design prototype calls into
// window.__LIVE__ at a few hook points (added by tools/import-prototype.js),
// so the prototype itself stays a plain design file and this script carries
// everything that needs the server: accounts, the forum, the leaderboard and
// the visitor graph on the scope.
(() => {
  'use strict';
  const api = async (path, body) => {
    const opts = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'live' }, body: JSON.stringify(body) };
    const res = await fetch('/api/' + path, { credentials: 'same-origin', ...opts });
    let data = {}; try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error(data.error || 'The relay is not answering. Try again.');
    return data;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}.${p2(d.getMonth() + 1)}.${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };

  const css = document.createElement('style');
  css.textContent = `
    .live-acct{display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; font-family:var(--f-data); font-size:18px; color:var(--ink-dim)}
    .live-acct b{color:var(--line); font-weight:400}
    .live-tabs{display:flex; gap:6px}
    .live-tabs button[aria-pressed=true]{background:var(--line); color:var(--void)}
    .live-tabs button[aria-pressed=false]{background:transparent; color:var(--ink-dim); box-shadow:inset 0 0 0 1px var(--ink-dim)}
    .live-err{color:var(--signal) !important}
    .live-board{margin-top:10px; text-align:left; font-family:var(--f-data); font-size:18px; line-height:1.25; min-width:220px}
    .live-board h4{margin:0 0 4px; font-family:var(--f-display); font-weight:400; font-size:10px; letter-spacing:.14em; color:var(--line)}
    .live-board ol{margin:0; padding-left:2.2em}
    .live-board li.me{color:var(--line)}
    .live-board li span{float:right; margin-left:16px}
    .live-board .dim{display:block; margin-top:6px}
    /* forum: keep the line breaks people type, and wrap very long words */
    .ow-msg p{white-space:pre-line; overflow-wrap:anywhere}
    .ow-log-h h2, .ow-thread .t{overflow-wrap:anywhere}
  `;
  document.head ? document.head.appendChild(css) : document.documentElement.appendChild(css);

  const L = window.__LIVE__ = {
    user: undefined, // undefined = not checked yet, null = signed out
    rerender: null,
  };
  let googleId = null, pendingCred = null;
  const ready = api('account').then((d) => { L.user = d.user; googleId = d.google; }).catch(() => { L.user = null; });

  // Google's sign-in button, loaded only when the server has a Google client id.
  let gsi = null;
  function loadGsi() {
    if (!gsi) gsi = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
      sc.onload = () => {
        google.accounts.id.initialize({ client_id: googleId, callback: (r) => googleSignIn(r.credential) });
        resolve();
      };
      sc.onerror = reject;
      document.head.appendChild(sc);
    });
    return gsi;
  }
  function renderGoogle() {
    const box = document.getElementById('live-gbtn');
    if (!box || !googleId) return;
    loadGsi().then(() => google.accounts.id.renderButton(box, { theme: 'filled_black', size: 'large', shape: 'rectangular', text: 'continue_with' })).catch(() => { box.textContent = 'Google sign-in could not load.'; });
  }
  async function googleSignIn(credential, callsign) {
    const form = document.getElementById('ow-acct');
    try {
      const d = await api('account/google', callsign ? { credential, callsign } : { credential });
      if (d.needCallsign) { pendingCred = credential; L.rerender && L.rerender(); return; }
      pendingCred = null; L.user = d.user; sig = ''; await refresh(true);
    } catch (err) {
      if (form) showError(form, err.message);
    }
  }

  // ---------- forum ----------
  let forum = [], sig = '', loaded = false, loading = false, lastFetch = 0, authTab = 'signup';
  function typing() {
    const t = document.getElementById('ow-text'), s = document.getElementById('ow-subj'), a = document.activeElement;
    return (t && t.value.trim()) || (s && s.value.trim()) || (a && a.closest && a.closest('#ow-log form'));
  }
  function setForum(list) {
    const next = JSON.stringify(list);
    if (next === sig) return false;
    sig = next;
    forum = list.map((t) => ({ ...t, when: stamp(t.at), msgs: t.msgs.map((m) => ({ ...m, when: stamp(m.at) })) }));
    return true;
  }
  async function refresh(force) {
    if (loading) return;
    loading = true; lastFetch = Date.now();
    try {
      const changed = setForum(await api('forum'));
      loaded = true;
      if ((changed || force) && L.rerender && (force || !typing())) L.rerender();
    } catch (e) { /* keep what we have */ }
    loading = false;
  }
  // The forum radar asks for the threads every frame, so this only fetches
  // when needed: once at first, then every 30 s while the forum is open.
  // A failed first load is retried every 5 s, not every frame.
  let firstQueued = false;
  L.threads = () => {
    if (!loaded) {
      if (!firstQueued && !loading && Date.now() - lastFetch > 5e3) { firstQueued = true; ready.then(() => refresh(true)).finally(() => { firstQueued = false; }); }
    } else if (!loading && Date.now() - lastFetch > 30e3 && document.body.classList.contains('offworld')) refresh(false);
    return forum;
  };

  // Called after the prototype draws the comms log: swap the "callsign" field
  // for real account controls.
  L.afterLog = (log, ow) => {
    const sub = document.querySelector('.ow-title small');
    if (sub) sub.textContent = sub.textContent.replace(' · placeholder threads', '');
    const meta = log.querySelector('.ow-log-h p');
    if (meta) meta.textContent = meta.textContent.replace(' · placeholder thread', '');
    const form = log.querySelector('#ow-form');
    if (!form) return;
    const callLabel = form.querySelector('#ow-call') && form.querySelector('#ow-call').closest('label');
    const note = form.querySelector('.ow-note');
    if (L.user) {
      if (callLabel) callLabel.outerHTML = `<div class="live-acct"><span>Transmitting as <b>${esc(L.user.callsign)}</b></span><button type="button" class="ow-btn" data-live="logout">Sign off</button></div>`;
      if (note) note.textContent = 'Everyone can read the relay. Be kind.';
      return;
    }
    if (pendingCred) {
      form.outerHTML = `<form class="ow-compose" id="ow-acct" data-google="1">
        <div class="live-acct"><span>Signed in with Google. One more step.</span><button type="button" class="ow-btn" data-live="cancel-google">Cancel</button></div>
        <label>Pick a callsign<input id="live-call" maxlength="18" placeholder="e.g. NIGHT-OWL" required></label>
        <div class="row"><span class="ow-note">Your callsign is the only name anyone sees. Your Google details stay private.</span><button class="ow-btn hot" type="submit">Register</button></div>
      </form>`;
      return;
    }
    const signup = authTab === 'signup';
    form.outerHTML = `<form class="ow-compose" id="ow-acct">
      <div class="live-acct"><span>${L.user === undefined ? 'Checking the relay…' : 'You need a callsign to transmit.'}</span>
        <span class="live-tabs"><button type="button" class="ow-btn" data-live="tab-signup" aria-pressed="${signup}">New callsign</button><button type="button" class="ow-btn" data-live="tab-login" aria-pressed="${!signup}">Sign in</button></span></div>
      <label>Callsign<input id="live-call" maxlength="18" autocomplete="username" placeholder="e.g. NIGHT-OWL" required></label>
      <label>Password<input id="live-pw" type="password" minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}" required></label>
      <div class="row"><span class="ow-note">${signup ? 'Pick a callsign and a password (8+ characters). No email needed.' : 'Welcome back.'}</span><button class="ow-btn hot" type="submit">${signup ? 'Register' : 'Sign in'}</button></div>
      ${googleId ? '<div class="live-acct"><span>or</span><div id="live-gbtn"></div></div>' : ''}
    </form>`;
    renderGoogle();
  };

  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-live]');
    if (!b) return;
    const what = b.dataset.live;
    if (what === 'tab-signup' || what === 'tab-login') { authTab = what === 'tab-signup' ? 'signup' : 'login'; L.rerender && L.rerender(); }
    if (what === 'cancel-google') { pendingCred = null; L.rerender && L.rerender(); }
    if (what === 'logout') { await api('account/logout', {}).catch(() => {}); L.user = null; sig = ''; await refresh(true); }
  });

  function showError(form, msg) {
    const note = form.querySelector('.ow-note');
    if (note) { note.textContent = msg; note.classList.add('live-err'); }
  }
  // Called for every form submitted in the forum. Returns true when handled.
  L.submit = (e, ow) => {
    const form = e.target;
    const btn = form.querySelector('button[type=submit]');
    const busy = (on) => { if (btn) btn.disabled = on; };
    if (form.id === 'ow-acct' && form.dataset.google) {
      busy(true);
      googleSignIn(pendingCred, form.querySelector('#live-call').value).finally(() => busy(false));
      return true;
    }
    if (form.id === 'ow-acct') {
      const callsign = form.querySelector('#live-call').value, password = form.querySelector('#live-pw').value;
      busy(true);
      api(authTab === 'signup' ? 'account/signup' : 'account/login', { callsign, password })
        .then((d) => { L.user = d.user; sig = ''; return refresh(true); })
        .catch((err) => { busy(false); showError(form, err.message); });
      return true;
    }
    if (form.id !== 'ow-form') return true;
    const text = (form.querySelector('#ow-text') || {}).value || '';
    if (!text.trim()) return true;
    busy(true);
    const newThread = ow.composing || !ow.thread;
    const req = newThread
      ? api('forum/threads', { board: ow.board, title: (form.querySelector('#ow-subj') || {}).value || '', text })
      : api(`forum/threads/${ow.thread}/replies`, { text });
    req.then((d) => {
      setForum(d.threads);
      if (newThread) { ow.thread = d.id; ow.composing = false; }
      L.rerender && L.rerender();
    }).catch((err) => { busy(false); showError(form, err.message); });
    return true;
  };

  // ---------- leaderboard ----------
  const boards = {};
  const NAMES = { astronaut: 'Astronaut maze', ship: 'Ship run', whale: 'Whale dive' };
  async function loadBoard(game) { try { boards[game] = await api('scores/' + game); } catch (e) {} }
  L.gameOver = (game, score, redraw) => {
    const done = () => redraw && redraw();
    ready.then(() => {
      if (L.user && score > 0) api('scores', { game, score }).then((d) => { boards[game] = d; boards[game].posted = score; done(); }).catch(() => loadBoard(game).then(done));
      else loadBoard(game).then(done);
    });
  };
  L.board = (game) => {
    const b = boards[game];
    if (!b) return '<div class="live-board"><span class="dim">Loading the leaderboard…</span></div>';
    const rows = b.top.slice(0, 5).map((r) => `<li class="${L.user && r.callsign === L.user.callsign ? 'me' : ''}">${esc(r.callsign)}<span>${r.score}</span></li>`).join('');
    let foot = '';
    if (!L.user) foot = 'Get a callsign in the Off World relay to join the board.';
    else if (b.me) foot = `${esc(b.me.callsign)}: best ${b.me.score}, rank #${b.me.rank}`;
    return `<div class="live-board"><h4>${NAMES[game] || game} · top pilots</h4>${rows ? `<ol>${rows}</ol>` : '<span class="dim">No scores yet. Be the first.</span>'}${foot ? `<span class="dim">${foot}</span>` : ''}</div>`;
  };
  ['astronaut', 'ship', 'whale'].forEach((g) => ready.then(() => loadBoard(g)));

  // ---------- visitors on the scope ----------
  let stats = null;
  // Called when the blue cable is patched into VISITORS, and again when fresh
  // numbers arrive (so a slow first load doesn't leave the "no feed" labels up).
  function scopeLabels() {
    const q = (s) => document.querySelector(s);
    if (!q('.scope-jacks .jack-cell[data-src="visitors"].live')) return;
    if (!stats) { const m = q('#nofeed-msg'); if (m) m.textContent = 'Tuning in to the visitor feed…'; return; }
    q('#nofeed').hidden = true;
    q('#scope-src').textContent = 'VISITORS · LAST 30 DAYS';
    q('#scope-note').textContent = stats.today + ' TODAY';
  }
  const loadStats = () => api('stats?days=30').then((s) => { stats = s; scopeLabels(); }).catch(() => {});
  loadStats(); setInterval(loadStats, 5 * 60e3);
  document.addEventListener('DOMContentLoaded', () => {
    const cap = document.querySelector('.jack-cell[data-src="visitors"] small');
    if (cap) cap.textContent = 'last 30 days';
  });
  L.scopeLabels = scopeLabels;
  L.drawVisitors = (c, w, h, top0, bot, dpr, cssVar, mode) => {
    if (!stats) return false;
    // Leave room under the SRC label for the PEAK line, so the two never overlap.
    const top = top0 + 14 * dpr;
    const days = stats.days, n = days.length, max = Math.max(4, ...days.map((d) => d.visitors));
    const col = cssVar('--line'), gap = 2 * dpr, bw = w / n;
    days.forEach((d, i) => {
      const bh = (d.visitors / max) * (bot - top), x = i * bw;
      c.fillStyle = col; c.globalAlpha = i === n - 1 ? 1 : .55;
      if (mode === 'hw' && i === n - 1) { c.shadowColor = col; c.shadowBlur = 10 * dpr; }
      if (mode === 'wire') { c.strokeStyle = col; c.lineWidth = 1 * dpr; c.strokeRect(x + gap / 2, bot - bh, bw - gap, bh); }
      else c.fillRect(x + gap / 2, bot - bh, bw - gap, Math.max(1 * dpr, bh));
      c.shadowBlur = 0;
    });
    c.globalAlpha = 1;
    c.fillStyle = cssVar('--ink-dim'); c.font = `${12 * dpr}px VT323, monospace`;
    c.fillText('PEAK ' + Math.max(...days.map((d) => d.visitors)) + ' A DAY', 8 * dpr, top0 + 8 * dpr);
    return true;
  };
})();
