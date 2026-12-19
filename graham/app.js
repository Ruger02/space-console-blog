// Da Graham: the app. Plain JavaScript, no build step.
// Screens (by the part of the address after #): feed, new post, friends,
// someone's page, one post with all its comments, and the sign-in gate.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const view = $('#view'), sheet = $('#sheet');
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  async function api(path, method, body) {
    const opts = { credentials: 'same-origin', headers: {} };
    if (method) { opts.method = method; opts.headers['X-Requested-With'] = 'live'; }
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch('/api/' + path, opts);
    let data = {}; try { data = await res.json(); } catch (e) {}
    if (res.status === 401 && path.startsWith('graham/')) { me = null; route(); throw new Error('Sign in first.'); }
    if (!res.ok) throw new Error(data.error || "Can't reach the server. Try again.");
    return data;
  }
  function toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
  }
  const COLORS = ['#f4c21b', '#4cb8ff', '#ff7b1c', '#f3e6c4', '#e3261e', '#7fd1a8', '#b9a3ff'];
  function avatar(name, big) {
    let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return `<span class="av${big ? ' big' : ''}" style="background:${COLORS[h % COLORS.length]}">${esc(name[0] || '?')}</span>`;
  }
  function ago(ms) {
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    if (s < 7 * 86400) return Math.floor(s / 86400) + 'd';
    return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }
  const ICON = {
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 20.5s-8-4.9-8-11A4.5 4.5 0 0 1 12 6.6 4.5 4.5 0 0 1 20 9.5c0 6.1-8 11-8 11z"/></svg>',
    heartOn: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 20.5s-8-4.9-8-11A4.5 4.5 0 0 1 12 6.6 4.5 4.5 0 0 1 20 9.5c0 6.1-8 11-8 11z"/></svg>',
    comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20.5 11.5a8.5 8.5 0 0 1-12.4 7.6L3.5 20.5l1.4-4.4A8.5 8.5 0 1 1 20.5 11.5z"/></svg>',
    muted: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6M16 9l6 6"/></svg>',
    sound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l13-7.5z"/></svg>',
    stack: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 3h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM3 8v11a2 2 0 0 0 2 2h11v-2H5V8z"/></svg>',
    photo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="18" height="15" rx="3"/><circle cx="12" cy="12.5" r="3.8"/><path d="M8.5 5 10 2.8h4L15.5 5"/></svg>',
  };

  // ---------- account ----------
  let me, googleId = null;
  async function loadMe() {
    try { const d = await api('account'); me = d.user && d.user.callsign; googleId = d.google; }
    catch (e) { me = null; }
  }

  // ---------- router ----------
  let gen = 0; // bumps on every screen change so slow loads don't draw over a newer screen
  function route() {
    gen++;
    stopVideos();
    const h = location.hash.replace(/^#/, '');
    if (h.startsWith('signin-error=')) { const msg = decodeURIComponent(h.slice(13)); history.replaceState(null, '', '#/'); return gate(msg); }
    if (h === 'callsign') return pickCallsign();
    if (!me) return gate();
    $('#tabs').classList.remove('hidden');
    const parts = h.replace(/^\//, '').split('/');
    const tab = { '': 'feed', new: 'new', friends: 'friends', me: 'me' }[parts[0]] || (parts[0] === 'u' && parts[1] && parts[1].toUpperCase() === me ? 'me' : '');
    for (const a of document.querySelectorAll('#tabs a')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
    window.scrollTo(0, 0);
    if (parts[0] === 'new') return compose();
    if (parts[0] === 'friends') return friends();
    if (parts[0] === 'me') return profile(me);
    if (parts[0] === 'u' && parts[1]) return profile(decodeURIComponent(parts[1]));
    if (parts[0] === 'p' && parts[1]) return onePost(parts[1]);
    return feed();
  }
  addEventListener('hashchange', route);

  // ---------- sign in ----------
  let authMode = 'login';
  function gate(error) {
    $('#tabs').classList.add('hidden');
    const signup = authMode === 'signup';
    view.innerHTML = `<div class="gate">
      <div class="hello"><img src="/graham/icon-192.png" alt=""><h1>Da Graham</h1><p>Posts, friends, comments, likes. That's it.</p></div>
      <div class="seg"><button type="button" data-mode="login" aria-pressed="${!signup}">Sign in</button><button type="button" data-mode="signup" aria-pressed="${signup}">New callsign</button></div>
      <form id="auth">
        <label class="f">Callsign<input type="text" id="cs" autocomplete="username" autocapitalize="characters" spellcheck="false" required maxlength="18"></label>
        <label class="f">Password<input type="password" id="pw" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="${signup ? 8 : 1}"></label>
        <p class="err" id="aerr">${error ? esc(error) : ''}</p>
        <button class="btn" style="width:100%" type="submit">${signup ? 'Make my callsign' : 'Sign in'}</button>
        <p class="muted" style="font-size:12px; text-align:center; margin-top:12px">Same account as the rest of loworbitlog.com.${signup ? ' No email needed.' : ''}</p>
      </form>
      ${googleId ? '<div class="or">or</div><div id="gbtn"></div>' : ''}
    </div>`;
    for (const b of view.querySelectorAll('.seg button')) b.onclick = () => { authMode = b.dataset.mode; gate(); };
    $('#auth').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
      try {
        const d = await api('account/' + authMode, 'POST', { callsign: $('#cs').value, password: $('#pw').value });
        me = d.user.callsign; location.hash = '#/'; route();
      } catch (err) { $('#aerr').textContent = err.message; btn.disabled = false; }
    };
    if (googleId) googleButton();
  }
  // Google's script loads once; switching between "Sign in" and "New callsign" just redraws the button.
  let gsi = null;
  function googleButton() {
    if (!gsi) gsi = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => {
        // Installed apps can't use Google's pop-up, so they sign in by a full-page trip to Google and back.
        const cfg = standalone
          ? { client_id: googleId, ux_mode: 'redirect', login_uri: location.origin + '/graham/google' }
          : { client_id: googleId, callback: (r) => googleDone(r.credential) };
        google.accounts.id.initialize(cfg);
        resolve();
      };
      s.onerror = () => { gsi = null; reject(); };
      document.head.appendChild(s);
    });
    gsi.then(() => { const box = $('#gbtn'); if (box) google.accounts.id.renderButton(box, { theme: 'filled_black', size: 'large', text: 'continue_with', shape: 'rectangular', width: 300 }); })
      .catch(() => { const box = $('#gbtn'); if (box) box.textContent = 'Google sign-in could not load.'; });
  }
  let pendingCredential = null;
  async function googleDone(credential, callsign) {
    try {
      const body = credential ? { credential } : {};
      if (callsign) body.callsign = callsign;
      const d = await api('account/google', 'POST', body);
      if (d.needCallsign) { pendingCredential = credential; return pickCallsign(); }
      pendingCredential = null; me = d.user.callsign; location.hash = '#/'; route();
    } catch (err) {
      if ($('#cerr')) $('#cerr').textContent = err.message; else gate(err.message);
    }
  }
  function pickCallsign() {
    $('#tabs').classList.add('hidden');
    view.innerHTML = `<div class="gate">
      <div class="hello"><img src="/graham/icon-192.png" alt=""><h1>One last thing</h1><p>Pick a callsign. It's the only name anyone sees, here and on the rest of the site.</p></div>
      <form id="cform">
        <label class="f">Callsign<input type="text" id="cs" autocapitalize="characters" spellcheck="false" required maxlength="18"></label>
        <p class="err" id="cerr"></p>
        <button class="btn" style="width:100%" type="submit">That's me</button>
      </form></div>`;
    $('#cform').onsubmit = (e) => { e.preventDefault(); googleDone(pendingCredential, $('#cs').value); };
  }

  // ---------- posts ----------
  function postHTML(p, full) {
    const n = p.media.length;
    const first = p.media[0] || {};
    const ratio = first.w && first.h ? Math.min(1.91, Math.max(0.8, first.w / first.h)) : 1;
    const slides = p.media.map((m) => m.kind === 'video'
      ? `<video src="${m.src}#t=0.001" muted loop playsinline preload="metadata"></video>`
      : `<img src="${m.src}" alt="" loading="lazy" decoding="async">`).join('');
    const comments = p.comments.map((c) => `<p class="cm" data-c="${c.id}"><span><b><a href="#/u/${encodeURIComponent(c.by)}">${esc(c.by)}</a></b>${esc(c.text)}</span>${full && c.canDelete ? '<button type="button" data-act="delc">delete</button>' : ''}</p>`).join('');
    return `<article class="card post" data-id="${p.id}">
      <header><a class="who" href="#/u/${encodeURIComponent(p.by)}">${avatar(p.by)}<span>${esc(p.by)}</span></a><time>${ago(p.at)}</time><button class="more" type="button" data-act="menu" aria-label="More">⋯</button></header>
      <div class="media" style="aspect-ratio:${ratio}">
        <div class="slides">${slides}</div>
        ${n > 1 ? `<div class="dots">${p.media.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div><span class="count">1/${n}</span>
        <button class="step prev" type="button" data-act="prev" aria-label="Previous photo" hidden>‹</button><button class="step next" type="button" data-act="next" aria-label="Next photo">›</button>` : ''}
        ${p.media.some((m) => m.kind === 'video') ? `<button class="sound${first.kind === 'video' ? '' : ' hidden'}" type="button" data-act="sound" aria-label="Sound">${ICON.muted}</button>` : ''}
      </div>
      <div class="acts"><button class="like${p.liked ? ' on' : ''}" type="button" data-act="like" aria-label="Like">${p.liked ? ICON.heartOn : ICON.heart}</button><button type="button" data-act="comment" aria-label="Comment">${ICON.comment}</button></div>
      <div class="body">
        <div class="likes">${p.likes ? p.likes + (p.likes === 1 ? ' like' : ' likes') : '&nbsp;'}</div>
        ${p.caption ? `<p class="cap"><b><a href="#/u/${encodeURIComponent(p.by)}">${esc(p.by)}</a></b>${esc(p.caption)}</p>` : ''}
        ${!full && p.commentCount > p.comments.length ? `<a class="allc" href="#/p/${p.id}">View all ${p.commentCount} comments</a>` : ''}
        <div class="cms">${comments}</div>
        <form class="addc"><input type="text" placeholder="Add a comment…" maxlength="1000" enterkeyhint="send" aria-label="Add a comment"><button type="submit" disabled>Post</button></form>
      </div>
    </article>`;
  }
  const posts = new Map(); // id -> post data on screen
  function drawPosts(list, into, full) {
    into.insertAdjacentHTML('beforeend', list.map((p) => { posts.set(String(p.id), p); return postHTML(p, full); }).join(''));
    for (const el of into.querySelectorAll('article.post:not([data-wired])')) wire(el);
  }
  function wire(el) {
    el.dataset.wired = '1';
    const slides = $('.slides', el), dots = el.querySelectorAll('.dots i'), count = $('.count', el), sound = $('.sound', el);
    const prev = $('.step.prev', el), next = $('.step.next', el);
    slides.addEventListener('scroll', () => {
      const i = Math.round(slides.scrollLeft / slides.clientWidth);
      dots.forEach((d, j) => d.classList.toggle('on', i === j));
      if (count) count.textContent = `${i + 1}/${dots.length}`;
      if (prev) { prev.hidden = i <= 0; next.hidden = i >= dots.length - 1; }
      const cur = slides.children[i];
      if (sound) sound.classList.toggle('hidden', !(cur && cur.tagName === 'VIDEO'));
      for (const v of slides.querySelectorAll('video')) if (v !== cur) v.pause(); else if (visible.has(el)) v.play().catch(() => {});
    }, { passive: true });
    for (const v of slides.querySelectorAll('video')) v.addEventListener('loadedmetadata', () => {
      if (v === slides.firstElementChild && v.videoWidth) $('.media', el).style.aspectRatio = Math.min(1.91, Math.max(0.8, v.videoWidth / v.videoHeight));
    }, { once: true });
    let lastTap = 0;
    slides.addEventListener('click', () => {
      const now = Date.now();
      if (now - lastTap < 320) { lastTap = 0; like(el, true); burst(el); } else lastTap = now;
    });
    const input = $('.addc input', el), sendBtn = $('.addc button', el);
    input.addEventListener('input', () => { sendBtn.disabled = !input.value.trim(); });
    $('.addc', el).addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim(); if (!text) return;
      sendBtn.disabled = true; input.disabled = true;
      try {
        const p = await api(`graham/posts/${el.dataset.id}/comments`, 'POST', { text });
        input.value = ''; replacePost(el, p, el.closest('.full') != null);
      } catch (err) { toast(err.message); sendBtn.disabled = false; }
      input.disabled = false;
    });
    observer.observe(el);
  }
  function replacePost(el, p, full) {
    // The server sends every comment back; feed cards show only the last two, like on first load.
    if (!full) p = { ...p, comments: p.comments.slice(-2) };
    posts.set(String(p.id), p);
    const box = document.createElement('div'); box.innerHTML = postHTML(p, full);
    const fresh = box.firstElementChild;
    // keep the same slide showing
    const at = $('.slides', el).scrollLeft;
    observer.unobserve(el); visible.delete(el);
    el.replaceWith(fresh); wire(fresh); $('.slides', fresh).scrollLeft = at;
  }
  function burst(el) {
    const b = document.createElement('div'); b.className = 'burst'; b.innerHTML = ICON.heartOn;
    $('.media', el).appendChild(b); setTimeout(() => b.remove(), 900);
  }
  async function like(el, forceOn) {
    const p = posts.get(el.dataset.id); if (!p) return;
    const on = forceOn ? true : !p.liked;
    if (on === p.liked && forceOn) return;
    p.liked = on; p.likes += on ? 1 : -1; paintLike(el, p);
    try { const r = await api(`graham/posts/${p.id}/like`, 'POST', { on }); p.likes = r.likes; p.liked = r.liked; paintLike(el, p); }
    catch (err) { p.liked = !on; p.likes += on ? -1 : 1; paintLike(el, p); toast(err.message); }
  }
  function paintLike(el, p) {
    const b = $('.like', el); b.classList.toggle('on', p.liked); b.innerHTML = p.liked ? ICON.heartOn : ICON.heart;
    $('.likes', el).innerHTML = p.likes ? p.likes + (p.likes === 1 ? ' like' : ' likes') : '&nbsp;';
  }
  view.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const el = b.closest('article.post'); if (!el) return;
    const p = posts.get(el.dataset.id);
    const act = b.dataset.act;
    if (act === 'like') like(el);
    if (act === 'comment') $('.addc input', el).focus();
    if (act === 'prev' || act === 'next') { const s = $('.slides', el); s.scrollBy({ left: (act === 'next' ? 1 : -1) * s.clientWidth, behavior: 'smooth' }); }
    if (act === 'sound') {
      const slides = $('.slides', el), v = slides.children[Math.round(slides.scrollLeft / slides.clientWidth)];
      if (v && v.tagName === 'VIDEO') { v.muted = !v.muted; b.innerHTML = v.muted ? ICON.muted : ICON.sound; if (!v.muted) v.play().catch(() => {}); }
    }
    if (act === 'delc') {
      const c = b.closest('[data-c]');
      try { await api('graham/comments/' + c.dataset.c, 'DELETE'); onePost(el.dataset.id, true); } catch (err) { toast(err.message); }
    }
    if (act === 'menu' && p) postMenu(el, p);
  });
  function openSheet(html) {
    sheet.innerHTML = `<div class="sheet">${html}</div>`;
    sheet.showModal();
    sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
  }
  function postMenu(el, p) {
    const rows = [];
    if (p.mine) rows.push('<button class="row red" data-m="delete">Delete post</button>');
    else rows.push('<button class="row red" data-m="report">Report post</button>');
    rows.push(`<button class="row" data-m="open">Open post</button>`, '<button class="row" data-m="cancel">Cancel</button>');
    openSheet(rows.join(''));
    sheet.querySelector('.sheet').onclick = async (e) => {
      const m = e.target.closest('[data-m]'); if (!m) return;
      if (m.dataset.m === 'cancel') return sheet.close();
      if (m.dataset.m === 'open') { sheet.close(); location.hash = '#/p/' + p.id; return; }
      if (m.dataset.m === 'delete') {
        if (!m.dataset.sure) { m.dataset.sure = '1'; m.textContent = 'Tap again to delete for good'; return; }
        try { await api('graham/posts/' + p.id, 'DELETE'); sheet.close(); el.remove(); toast('Post deleted.'); if (location.hash.startsWith('#/p/')) location.hash = '#/'; }
        catch (err) { toast(err.message); }
      }
      if (m.dataset.m === 'report') {
        openSheet(`<p style="margin:6px 4px 0; font-weight:600">Report this post?</p><p class="muted" style="margin:4px 4px 0; font-size:13px">Only the site admin sees reports. ${esc(p.by)} won't know it was you.</p>
          <textarea id="why" rows="3" maxlength="500" placeholder="What's wrong with it? (optional)"></textarea>
          <button class="row red" data-r="send">Send report</button><button class="row" data-r="cancel">Cancel</button>`);
        sheet.querySelector('.sheet').onclick = async (ev) => {
          const r = ev.target.closest('[data-r]'); if (!r) return;
          if (r.dataset.r === 'send') {
            try { await api(`graham/posts/${p.id}/report`, 'POST', { reason: $('#why').value }); toast('Thanks. The admin will take a look.'); } catch (err) { toast(err.message); }
          }
          sheet.close();
        };
      }
    };
  }

  // Videos play (muted, looping) only while they're on screen.
  const visible = new Set();
  const observer = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const el = en.target, slides = $('.slides', el);
      const cur = slides && slides.children[Math.round(slides.scrollLeft / (slides.clientWidth || 1))];
      if (en.isIntersecting) { visible.add(el); if (cur && cur.tagName === 'VIDEO') cur.play().catch(() => {}); }
      else { visible.delete(el); for (const v of el.querySelectorAll('video')) v.pause(); }
    }
  }, { threshold: 0.6 });
  function stopVideos() {
    for (const el of visible) for (const v of el.querySelectorAll('video')) v.pause();
    visible.clear(); observer.disconnect(); posts.clear();
  }

  // ---------- feed ----------
  async function feed() {
    const g = gen;
    view.innerHTML = installHint() + '<div id="list"></div><span class="spin" id="more-spin"></span>';
    wireInstall();
    let before = 0, done = false, loading = false;
    const list = $('#list');
    async function more() {
      if (loading || done) return; loading = true;
      try {
        const d = await api('graham/feed' + (before ? '?before=' + before : ''));
        if (g !== gen) return;
        if (!before && !d.posts.length) {
          list.innerHTML = `<div class="empty"><h2>Nothing here yet</h2><p>Your feed shows your posts and your friends' posts, newest first. That's the whole algorithm.</p>
            <p style="margin-top:18px; display:flex; gap:8px; justify-content:center; flex-wrap:wrap"><a class="btn" href="#/new">Post something</a><a class="btn ghost" href="#/friends">Find friends</a></p></div>`;
        }
        drawPosts(d.posts, list);
        if (d.posts.length) before = d.posts[d.posts.length - 1].id;
        done = !d.more;
        if (done) { const s = $('#more-spin'); if (s) s.remove(); if (list.querySelectorAll('article').length > 2) list.insertAdjacentHTML('beforeend', '<p class="empty" style="padding:20px">You\'re all caught up.</p>'); }
      } catch (err) { if (g === gen) { const s = $('#more-spin'); if (s) s.outerHTML = `<p class="empty">${esc(err.message)}</p>`; } }
      loading = false;
    }
    await more();
    const spin = $('#more-spin');
    if (spin && !done) new IntersectionObserver((en, obs) => { if (g !== gen) return obs.disconnect(); if (en[0].isIntersecting) more(); }, { rootMargin: '600px' }).observe(spin);
  }

  // Installed apps on iPhone have no back button, so pages you drill into get one.
  // The trail remembers the pages visited inside the app, so Back never leaves Da Graham.
  const trail = [location.hash];
  addEventListener('hashchange', () => {
    if (trail.length > 1 && trail[trail.length - 2] === location.hash) trail.pop(); else trail.push(location.hash);
  });
  const backLink = () => `<button type="button" class="back" id="back">‹ Back</button>`;
  function wireBack() {
    const b = $('#back');
    if (b) b.onclick = () => { if (trail.length > 1) history.back(); else location.hash = '#/'; };
  }
  async function onePost(id, keepScroll) {
    const g = gen, y = scrollY;
    if (!keepScroll) view.innerHTML = '<span class="spin"></span>';
    try {
      const p = await api('graham/posts/' + encodeURIComponent(id));
      if (g !== gen) return;
      stopVideos();
      view.innerHTML = backLink() + '<div class="full" id="list"></div>';
      wireBack();
      drawPosts([p], $('#list'), true);
      if (keepScroll) scrollTo(0, y);
    } catch (err) { if (g === gen) { view.innerHTML = `${backLink()}<div class="empty"><h2>Can't open that post</h2><p>${esc(err.message)}</p></div>`; wireBack(); } }
  }

  // ---------- new post ----------
  const MAX_ITEMS = 4, MAX_SIDE = 1600;
  let picks = []; // { file, kind, url, blob, el }
  function compose() {
    view.innerHTML = `<div class="card compose">
      <h2>New post</h2>
      <input type="file" id="files" accept="image/*,video/mp4,video/quicktime" multiple hidden>
      <div id="picks"></div>
      <textarea id="caption" placeholder="Write a caption… (optional)" maxlength="2200"></textarea>
      <p class="err" id="perr"></p>
      <div class="row"><span class="muted" style="font-size:12px">Up to 4 photos or videos. Videos: 5 seconds max.</span><button class="btn" id="share" type="button" disabled>Share</button></div>
    </div>`;
    $('#files').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
    $('#share').onclick = share;
    drawPicks();
  }
  function drawPicks() {
    const box = $('#picks'); if (!box) return;
    if (!picks.length) {
      box.innerHTML = `<button type="button" class="drop" id="pickbtn">${ICON.photo}<b>Choose photos or a video</b><span style="font-size:13px">From your camera roll, or take one now</span></button>`;
    } else {
      box.innerHTML = `<div class="picks">${picks.map((p, i) => `<div class="pick">${p.kind === 'video' ? `<video src="${p.url}#t=0.001" muted playsinline preload="metadata"></video>` : `<img src="${p.url}" alt="">`}<button type="button" data-i="${i}" aria-label="Remove">×</button><i class="bar"></i></div>`).join('')}${picks.length < MAX_ITEMS ? '<button type="button" class="addmore" id="pickbtn" aria-label="Add more">+</button>' : ''}</div>`;
      for (const b of box.querySelectorAll('.pick button')) b.onclick = () => { const p = picks.splice(Number(b.dataset.i), 1)[0]; URL.revokeObjectURL(p.url); drawPicks(); };
    }
    const pb = $('#pickbtn'); if (pb) pb.onclick = () => $('#files').click();
    const s = $('#share'); if (s) s.disabled = !picks.length;
  }
  function videoSeconds(url) {
    return new Promise((resolve) => {
      const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
      v.onloadedmetadata = () => resolve(v.duration); v.onerror = () => resolve(NaN); v.src = url;
      setTimeout(() => resolve(NaN), 8000);
    });
  }
  async function addFiles(files) {
    const err = $('#perr'); err.textContent = '';
    for (const file of files) {
      if (picks.length >= MAX_ITEMS) { err.textContent = 'Four per post, max.'; break; }
      const url = URL.createObjectURL(file);
      if (file.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(file.name)) {
        if (!/^video\/(mp4|quicktime|x-m4v)$/.test(file.type) && !/\.(mov|mp4|m4v)$/i.test(file.name)) { err.textContent = 'Videos need to be MP4 or MOV.'; URL.revokeObjectURL(url); continue; }
        const secs = await videoSeconds(url);
        if (secs > 5.5) { err.textContent = `That video is ${Math.round(secs)} seconds. Videos can be 5 seconds max, so trim it in your Photos app first.`; URL.revokeObjectURL(url); continue; }
        if (file.size > 60e6) { err.textContent = 'That video file is too big (60 MB max).'; URL.revokeObjectURL(url); continue; }
        picks.push({ file, kind: 'video', url });
      } else if (file.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(file.name)) {
        picks.push({ file, kind: 'photo', url });
      } else { err.textContent = "That file isn't a photo or video."; URL.revokeObjectURL(url); }
    }
    drawPicks();
  }
  // Shrink a photo to phone size and re-save it as JPEG (this also drops hidden location data).
  async function shrink(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) {
      src = await new Promise((resolve, reject) => { const im = new Image(); im.onload = () => resolve(im); im.onerror = () => reject(new Error("Couldn't open that photo. Try a JPEG or PNG.")); im.src = URL.createObjectURL(file); });
    }
    const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
    const k = Math.min(1, MAX_SIDE / Math.max(w0, h0));
    const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(src, 0, 0, c.width, c.height);
    return new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.84));
  }
  function upload(blob, type, bar) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/graham/media');
      x.setRequestHeader('Content-Type', type);
      x.setRequestHeader('X-Requested-With', 'live');
      x.upload.onprogress = (e) => { if (e.lengthComputable && bar) bar.style.width = (100 * e.loaded / e.total) + '%'; };
      x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch (e) {} x.status < 300 ? resolve(d.id) : reject(new Error(d.error || 'Upload failed. Try again.')); };
      x.onerror = () => reject(new Error('Upload failed. Check your connection.'));
      x.send(blob);
    });
  }
  async function share() {
    const btn = $('#share'), err = $('#perr'); btn.disabled = true; err.textContent = '';
    btn.textContent = 'Sharing…';
    const bars = view.querySelectorAll('.pick .bar');
    try {
      const ids = [];
      for (let i = 0; i < picks.length; i++) {
        const p = picks[i];
        if (!p.id) {
          if (p.kind === 'photo') { p.blob = p.blob || await shrink(p.file); p.id = await upload(p.blob, 'image/jpeg', bars[i]); }
          else p.id = await upload(p.file, /quicktime|\.mov$/i.test(p.file.type || p.file.name) ? 'video/quicktime' : 'video/mp4', bars[i]);
        }
        ids.push(p.id);
      }
      await api('graham/posts', 'POST', { media: ids, caption: $('#caption').value });
      for (const p of picks) URL.revokeObjectURL(p.url);
      picks = [];
      location.hash = '#/';
      toast('Posted.');
    } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = 'Share'; }
  }

  // ---------- friends ----------
  const relBtns = (c, rel) => ({
    none: `<button class="btn small" data-f="request" data-who="${esc(c)}">Add friend</button>`,
    sent: `<button class="btn small ghost" data-f="cancel" data-who="${esc(c)}">Requested</button>`,
    incoming: `<button class="btn small" data-f="accept" data-who="${esc(c)}">Accept</button><button class="btn small ghost" data-f="decline" data-who="${esc(c)}">Decline</button>`,
    friends: `<button class="btn small ghost" data-f="remove" data-who="${esc(c)}">Friends</button>`,
    me: '',
  }[rel] || '');
  const personRow = (c, rel) => `<li><a href="#/u/${encodeURIComponent(c)}">${avatar(c)}<span>${esc(c)}</span></a><span class="acts2">${relBtns(c, rel)}</span></li>`;
  async function friends() {
    const g = gen;
    view.innerHTML = `<input type="search" id="q" placeholder="Find people by callsign" autocapitalize="characters" spellcheck="false" style="font-size:16px">
      <ul class="people card hidden" id="results" style="margin-top:8px"></ul><div id="flist"><span class="spin"></span></div>`;
    let t;
    $('#q').oninput = (e) => {
      clearTimeout(t);
      const q = e.target.value.trim();
      t = setTimeout(async () => {
        const box = $('#results'); if (!box) return;
        if (q.length < 2) { box.classList.add('hidden'); return; }
        try {
          const rows = await api('graham/people?q=' + encodeURIComponent(q));
          box.classList.remove('hidden');
          box.innerHTML = rows.length ? rows.map((r) => personRow(r.callsign, r.relation)).join('') : '<li class="muted">No callsigns start with that.</li>';
        } catch (err) { toast(err.message); }
      }, 250);
    };
    await friendList(g);
  }
  async function friendList(g) {
    try {
      const d = await api('graham/friends');
      if (g !== gen || !$('#flist')) return;
      $('#flist').innerHTML = `
        ${d.incoming.length ? `<div class="sect">Friend requests</div><ul class="people card">${d.incoming.map((c) => personRow(c, 'incoming')).join('')}</ul>` : ''}
        <div class="sect">Friends</div>
        ${d.friends.length ? `<ul class="people card">${d.friends.map((c) => personRow(c, 'friends')).join('')}</ul>` : '<p class="muted" style="font-size:14px">No friends yet. Search for someone\'s callsign above. When they accept, you see each other\'s posts.</p>'}
        ${d.sent.length ? `<div class="sect">Waiting on them</div><ul class="people card">${d.sent.map((c) => personRow(c, 'sent')).join('')}</ul>` : ''}
        <p class="muted" style="font-size:12px; margin-top:24px">Friends are mutual and only you see your list. No follower counts here.</p>`;
    } catch (err) { if (g === gen && $('#flist')) $('#flist').innerHTML = `<p class="empty">${esc(err.message)}</p>`; }
  }
  view.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    const who = b.dataset.who, action = b.dataset.f;
    if (action === 'remove' && !b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Unfriend?'; b.classList.add('danger'); b.classList.remove('ghost'); return; }
    b.disabled = true;
    try {
      const r = await api('graham/friends/' + encodeURIComponent(who), 'POST', { action });
      const holder = b.closest('.acts2, .row');
      if (holder) holder.innerHTML = relBtns(who, r.relation);
      if (action === 'accept') toast(`You and ${who} are friends now.`);
      if (location.hash.startsWith('#/u/') || location.hash === '#/me') route();
      else if ($('#flist')) friendList(gen); // keep the lists below the search box up to date
    } catch (err) { toast(err.message); b.disabled = false; }
  });

  // ---------- someone's page ----------
  async function profile(callsign) {
    const g = gen;
    view.innerHTML = '<span class="spin"></span>';
    try {
      const d = await api('graham/people/' + encodeURIComponent(callsign));
      if (g !== gen) return;
      const mine = d.relation === 'me';
      view.innerHTML = `${mine ? '' : backLink()}<div class="prof">${avatar(d.callsign, true)}<div><h1>${esc(d.callsign)}</h1>
        <div class="row">${mine ? '<button class="btn small ghost" id="signout">Sign out</button>' : relBtns(d.callsign, d.relation)}</div></div></div>
        <div id="pgrid"></div>`;
      wireBack();
      if (mine) $('#signout').onclick = async () => { await api('account/logout', 'POST').catch(() => {}); me = null; location.hash = '#/'; route(); };
      const box = $('#pgrid');
      const tile = (p) => {
        const m = p.media[0];
        if (!m) return '';
        const thumb = m.kind === 'video' ? `<video src="${m.src}#t=0.001" muted playsinline preload="metadata"></video>` : `<img src="${m.src}" alt="" loading="lazy">`;
        const badge = p.media.length > 1 ? ICON.stack : m.kind === 'video' ? ICON.play : '';
        return `<a href="#/p/${p.id}">${thumb}${badge ? `<span class="badge">${badge}</span>` : ''}</a>`;
      };
      if (!d.posts) {
        box.innerHTML = `<div class="empty"><h2>Friends only</h2><p>${d.relation === 'incoming' ? `${esc(d.callsign)} wants to be friends. Accept to see each other's posts.` : d.relation === 'sent' ? 'Request sent. Once they accept, their posts show up here and in your feed.' : `Add ${esc(d.callsign)} as a friend to see their posts.`}</p></div>`;
      } else if (!d.posts.length) {
        box.innerHTML = `<div class="empty"><p>${mine ? 'You haven\'t posted yet.' : 'No posts yet.'}</p>${mine ? '<a class="btn" href="#/new">Post something</a>' : ''}</div>`;
      } else {
        box.innerHTML = `<div class="grid">${d.posts.map(tile).join('')}</div>`;
        // Older posts load in pages, with a button at the end of the grid.
        let more = d.more, last = d.posts[d.posts.length - 1].id;
        const addMore = () => {
          if (!more) return;
          box.insertAdjacentHTML('beforeend', '<button class="btn ghost more-posts" type="button" id="pmore">Show older posts</button>');
          $('#pmore').onclick = async (e) => {
            e.target.disabled = true;
            try {
              const n = await api('graham/people/' + encodeURIComponent(callsign) + '?before=' + last);
              if (g !== gen) return;
              e.target.remove();
              $('.grid', box).insertAdjacentHTML('beforeend', n.posts.map(tile).join(''));
              if (n.posts.length) last = n.posts[n.posts.length - 1].id;
              more = n.more && n.posts.length > 0; addMore();
            } catch (err) { toast(err.message); e.target.disabled = false; }
          };
        };
        addMore();
      }
    } catch (err) { if (g === gen) { view.innerHTML = `${backLink()}<div class="empty"><h2>Not found</h2><p>${esc(err.message)}</p></div>`; wireBack(); } }
  }

  // ---------- "add to home screen" hint ----------
  let installEvt = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; const b = $('#installbtn'); if (b) b.classList.remove('hidden'); });
  function installHint() {
    if (standalone || localStorage.getItem('dg-install-hidden') || !matchMedia('(pointer: coarse)').matches) return '';
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const how = ios ? 'Tap <b>Share</b>, then <b>Add to Home Screen</b>.' : 'Use your browser\'s <b>Install</b> or <b>Add to Home screen</b> option.';
    return `<div class="card install" id="install"><img src="/graham/icon-192.png" alt="" width="40" height="40" style="border-radius:9px"><p>Put Da Graham on your phone like an app. ${how}</p>
      <button class="btn small${installEvt ? '' : ' hidden'}" id="installbtn">Install</button><button class="x" id="installx" aria-label="Hide">×</button></div>`;
  }
  function wireInstall() {
    const x = $('#installx'); if (x) x.onclick = () => { localStorage.setItem('dg-install-hidden', '1'); $('#install').remove(); };
    const b = $('#installbtn'); if (b) b.onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('#install').remove(); };
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/graham/sw.js', { scope: '/graham/' }).catch(() => {});
  loadMe().then(route);
})();
