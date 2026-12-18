#!/usr/bin/env node
// Copies the design prototype into site/index.html and applies the few small
// patches the live site needs. Run this after each new design round:
//   node tools/import-prototype.js path/to/space-console-blog.html
// Each patch must match exactly once, so if a design change breaks one,
// this script stops and says which.
const fs = require('fs');
const path = require('path');

const src = process.argv[2];
if (!src) { console.error('Usage: node tools/import-prototype.js <prototype.html>'); process.exit(1); }
let html = fs.readFileSync(src, 'utf8');

const patches = [
  {
    name: 'posts come from the server (placeholders only when there are none)',
    find: 'const POSTS = [',
    replace: 'const POSTS = (window.__POSTS__ && window.__POSTS__.length) ? window.__POSTS__ : [',
  },
  {
    name: 'placeholder tag only on placeholder posts',
    find: '<span class="tag">PLACEHOLDER POST</span>',
    replace: '${p.placeholder === false ? \'\' : \'<span class="tag">PLACEHOLDER POST</span>\'}',
    all: true, // main receiver and receiver 2
  },
  {
    name: 'empty layers are skipped instead of crashing',
    find: 'let next = list[0];',
    replace: 'let next = list[0]; if (!next) return;',
  },
  // ---- hooks for the live server (live.js defines window.__LIVE__). Without
  // live.js (the design prototype as an artifact) every hook is skipped. ----
  {
    name: 'forum: no placeholder threads on the live site',
    find: 'const THREADS = [',
    replace: 'const THREADS = window.__LIVE__ ? [] : [',
  },
  {
    name: 'forum: threads come from the server',
    find: 'function allThreads(){',
    replace: 'function allThreads(){ if (window.__LIVE__) return window.__LIVE__.threads();',
  },
  {
    name: 'forum: live.js can redraw the forum',
    find: 'function renderOW(){',
    replace: 'function renderOW(){ if (window.__LIVE__) window.__LIVE__.rerender = renderOW;',
  },
  {
    name: 'forum: account controls in the comms log',
    find: 'function renderLog(){',
    replace: 'function renderLog(){ renderLog0(); if (window.__LIVE__) window.__LIVE__.afterLog($(\'#ow-log-body\'), ow); }\nfunction renderLog0(){',
  },
  {
    name: 'forum: posting goes to the server',
    find: "owEl.addEventListener('submit', e => {\n  e.preventDefault();",
    replace: "owEl.addEventListener('submit', e => {\n  e.preventDefault();\n  if (window.__LIVE__ && window.__LIVE__.submit(e, ow)) return;",
  },
  {
    name: 'games: send the final score',
    find: "    store.set('best-' + game.type, Math.max(bestOf(game.type), Math.floor(game.score)));",
    replace: "    if (window.__LIVE__) window.__LIVE__.gameOver(game.type, Math.floor(game.score), gameMsg);\n    store.set('best-' + game.type, Math.max(bestOf(game.type), Math.floor(game.score)));",
  },
  {
    name: 'games: leaderboard on the game over screen',
    find: '<span class="dim">Space or tap to play again. Esc to go back to the post.</span></div>`;',
    replace: '<span class="dim">Space or tap to play again. Esc to go back to the post.</span>${window.__LIVE__ ? window.__LIVE__.board(game.type) : \'\'}</div>`;',
  },
  {
    name: 'scope: real visitor labels',
    find: "  $('#scope-note').textContent = src === 'reading' ? '60 SEC' : src === 'visitors' ? 'PLACEHOLDER' : '--';\n}",
    replace: "  $('#scope-note').textContent = src === 'reading' ? '60 SEC' : src === 'visitors' ? 'PLACEHOLDER' : '--';\n  if (window.__LIVE__ && src === 'visitors') window.__LIVE__.scopeLabels($);\n}",
  },
  {
    name: 'scope: real visitor graph',
    find: "  } else {\n    sctx.strokeStyle = cssVar('--hot'); sctx.globalAlpha = .55;",
    replace: "  } else if (state.scope === 'visitors' && window.__LIVE__ && window.__LIVE__.drawVisitors(sctx, w, h, top, bot, dpr, cssVar, state.mode)){\n  } else {\n    sctx.strokeStyle = cssVar('--hot'); sctx.globalAlpha = .55;",
  },
  {
    name: 'branding: no "placeholder name" note under the Low Orbit Log logo',
    find: '<small>Blog name is a placeholder · prototype v0.1</small>',
    replace: '<small>loworbitlog.com</small>',
  },
  {
    name: 'footer: no "prototype" note on the live site',
    find: '<span><b>PROTOTYPE</b> Posts and the blog name are stand-ins.</span>\n    <span>Readouts only show real things from your own visit. Visitor counts stay off until there is a real feed.</span>',
    replace: '<span><b>LOW ORBIT LOG</b> Patch a cable into any jack to read a post.</span>\n    <span>Readouts only show your own visit. The visitor scope counts visits, not who made them.</span>',
  },

  // ---- Da Graham key: a chunky gold key next to the two tubes in the header
  // that opens the photo feed at /graham/. Hardware and Wireframe looks. ----
  {
    name: 'da graham key: styles',
    find: '/* ---------- responsive ---------- */',
    replace: `/* ---------- Da Graham key (live site only, added by tools/import-prototype.js) ---------- */
.gkey{position:relative; z-index:2; display:flex; align-items:center; gap:10px; color:inherit; text-decoration:none; -webkit-tap-highlight-color:transparent}
.gkey-cap{position:relative; display:flex; align-items:center; gap:9px; padding:11px 15px 12px; font-family:var(--f-display); font-size:11px; letter-spacing:.12em; text-transform:uppercase; white-space:nowrap; transition:transform .08s, box-shadow .08s, background .15s, color .15s}
.gkey-cap .led{width:8px; height:8px; border-radius:50%; flex:none}
body[data-mode="hw"] .gkey-cap{color:#2b1a00; border-radius:5px; text-shadow:0 1px 0 rgba(255,244,200,.55);
  background:radial-gradient(circle, rgba(120,72,0,.38) 0 1.3px, transparent 1.9px) 7px 4px/12px 9px repeat-x,
    radial-gradient(circle, rgba(120,72,0,.38) 0 1.3px, transparent 1.9px) 7px calc(100% - 3px)/12px 9px repeat-x,
    radial-gradient(ellipse 90% 70% at 50% 30%, rgba(255,250,222,.85), transparent 66%),
    linear-gradient(180deg,#ffe8a0 0%,#f7cd42 38%,#e2a915 74%,#bd8709 100%);
  box-shadow:inset 0 1px 0 #fff6d2, inset 0 -3px 0 rgba(120,70,0,.35), inset 2px 0 0 rgba(255,255,255,.35), inset -2px 0 0 rgba(120,70,0,.22), 0 1px 0 #8c6508, 0 4px 0 #6b4c05, 0 5px 0 #241802, 0 10px 12px rgba(0,0,0,.6)}
body[data-mode="hw"] .gkey:hover .gkey-cap .led, body[data-mode="hw"] .gkey:focus-visible .gkey-cap .led, body[data-mode="hw"] .gkey:active .gkey-cap .led{background:radial-gradient(circle at 35% 30%, #fff 0 1px, var(--led) 3px, #6a0c06) !important; box-shadow:0 0 0 1px #000, 0 0 8px var(--led) !important}
body[data-mode="hw"] .gkey:active .gkey-cap{transform:translateY(4px);
  box-shadow:inset 0 1px 0 #fff6d2, inset 0 -1px 0 rgba(120,70,0,.35), inset 0 2px 5px rgba(0,0,0,.15), 0 1px 0 #241802, 0 3px 5px rgba(0,0,0,.5)}
body[data-mode="wire"] .gkey-cap{color:var(--line); border:1px solid var(--line); background:transparent}
body[data-mode="wire"] .gkey-cap .led{border-radius:0; border:1px solid var(--ink-dim)}
body[data-mode="wire"] .gkey:hover .gkey-cap, body[data-mode="wire"] .gkey:focus-visible .gkey-cap{background:var(--line); color:var(--void)}
body[data-mode="wire"] .gkey:hover .gkey-cap .led, body[data-mode="wire"] .gkey:focus-visible .gkey-cap .led{border-color:var(--void); background:var(--void)}
body[data-mode="wire"] .gkey:active .gkey-cap{transform:translateY(2px)}

/* ---------- responsive ---------- */`,
  },
  {
    name: 'da graham key: on the console, next to the Off World and Under da sea tubes',
    find: '<span class="dock-cap"><b>Under da sea</b>tube 02</span>\n      </div>\n',
    replace: '<span class="dock-cap"><b>Under da sea</b>tube 02</span>\n      </div>\n'
      + '      <a class="gkey" href="/graham/" aria-label="Da Graham: the photo feed for members">\n'
      + '        <span class="gkey-cap"><span class="led"></span>Da Graham</span>\n'
      + '        <span class="dock-cap"><b>Photo feed</b>friends only</span>\n'
      + '      </a>\n',
  },

  // ---- fixes to the console itself (the design prototype has these too) ----
  {
    // The seabed (Under da sea) declares its own drawFx, which silently replaced
    // the games' drawFx. Games opened from the console froze on their first
    // frame, and from the arcade they could freeze when the jellyfish drew.
    name: 'games: the seabed effects get their own name (1/2)',
    find: 'function drawFx(t, F, fs, flick, on, subM, g3){',
    replace: 'function drawSeaFx(t, F, fs, flick, on, subM, g3){',
  },
  {
    name: 'games: the seabed effects get their own name (2/2)',
    find: '  drawFx(t, F, fs, flick, on, subM, g3);',
    replace: '  drawSeaFx(t, F, fs, flick, on, subM, g3);',
  },
  {
    name: 'games: a short pause after game over, so mashing Space or the pad does not skip the score and leaderboard',
    find: "function startRun(){ newRun(game.type, 'play'); }",
    replace: "function startRun(){ if (game.state === 'over' && performance.now() - (game.overAt || 0) < 900) return; newRun(game.type, 'play'); }",
  },
  {
    name: 'games: remember when the run ended',
    find: "    game.state = 'over';\n",
    replace: "    game.state = 'over'; game.overAt = performance.now();\n",
  },
  {
    name: 'patch bay: post titles with quotes, < or & show as typed',
    find: 'aria-label="Patch the receiver to: ${p.title}"><span class="led"></span></button><span class="jack-cap"><em>${p.code}</em>${p.title}</span>`;',
    replace: 'aria-label="Patch the receiver to: ${escTitle(p.title)}"><span class="led"></span></button><span class="jack-cap"><em>${p.code}</em>${escTitle(p.title)}</span>`;',
  },
  {
    name: 'patch bay: title escaping helper',
    find: '/* ---------- build patch bay ---------- */',
    replace: "/* ---------- build patch bay ---------- */\nconst escTitle = s => String(s).replace(/[&<>\"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '\"':'&quot;' }[c]));",
  },
  {
    name: 'start on the newest post (placeholders still start on S1)',
    find: "selectPost(POSTS.some(p => p.id === fromHash) ? fromHash : 's1', { silentHash:true });",
    replace: "selectPost(POSTS.some(p => p.id === fromHash) ? fromHash : POSTS.some(p => p.id === 's1') ? 's1' : POSTS.reduce((a, b) => (b.date > a.date || (b.date === a.date && (b.at || 0) > (a.at || 0))) ? b : a).id, { silentHash:true });",
  },
  {
    name: 'forum: "1 thread", not "1 threads"',
    find: "$('#ow-count').textContent = list.length + ' threads';",
    replace: "$('#ow-count').textContent = list.length + (list.length === 1 ? ' thread' : ' threads');",
  },
];

for (const p of patches) {
  const n = html.split(p.find).length - 1;
  if (p.all ? n < 1 : n !== 1) { console.error(`Patch "${p.name}" matched ${n} times (expected ${p.all ? 'at least 1' : '1'}). The prototype changed; update this patch.`); process.exit(1); }
  html = html.split(p.find).join(p.replace);
}

const out = path.join(__dirname, '..', 'site', 'index.html');
fs.writeFileSync(out, html);
console.log(`Wrote ${out} (${(html.length / 1024).toFixed(0)} KB), ${patches.length} patches applied.`);
