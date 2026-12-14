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
];

for (const p of patches) {
  const n = html.split(p.find).length - 1;
  if (p.all ? n < 1 : n !== 1) { console.error(`Patch "${p.name}" matched ${n} times (expected ${p.all ? 'at least 1' : '1'}). The prototype changed; update this patch.`); process.exit(1); }
  html = html.split(p.find).join(p.replace);
}

const out = path.join(__dirname, '..', 'site', 'index.html');
fs.writeFileSync(out, html);
console.log(`Wrote ${out} (${(html.length / 1024).toFixed(0)} KB), ${patches.length} patches applied.`);
