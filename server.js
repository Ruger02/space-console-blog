// Low Orbit Log server.
// Serves the console (site/), a private admin page for writing posts (admin/),
// and a small JSON API. Everything that must survive updates (posts, visitor
// counts, the login secret) lives in DATA_DIR, which is a Docker volume.
// Da Graham (the photo feed at /graham/) lives in graham.js; its photos and
// videos go to MEDIA_DIR, which can be a separate volume on a bigger drive.
// No npm packages: Node's built-in http, crypto, zlib and sqlite only.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CERTS_URL = process.env.GOOGLE_CERTS_URL || 'https://www.googleapis.com/oauth2/v3/certs';
const SITE_DIR = path.join(__dirname, 'site');
const ADMIN_DIR = path.join(__dirname, 'admin');
const APP_DIR = path.join(__dirname, 'graham');
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(DATA_DIR, 'media');

const STRATA = {
  sky: { letter: 'S', name: 'Stratos' },
  canopy: { letter: 'C', name: 'Canopy' },
  shore: { letter: 'H', name: 'Shoreline' },
  deep: { letter: 'D', name: 'Abyss' },
};

// ---------- data ----------
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'blog.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    stratum TEXT NOT NULL,
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS visits (
    day TEXT NOT NULL,
    visitor TEXT NOT NULL,
    PRIMARY KEY (day, visitor)
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    callsign TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass TEXT NOT NULL,
    banned INTEGER NOT NULL DEFAULT 0,
    session_gen INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board TEXT NOT NULL,
    title TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread_id);
  CREATE TABLE IF NOT EXISTS scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    score INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS scores_game ON scores (game, score DESC);
`);
// Older databases: add the Google link column if it isn't there yet.
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'google_sub'").get()) {
  db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users (google_sub) WHERE google_sub IS NOT NULL');
const BOARDS = ['signals', 'workbench', 'driftwood', 'deepend'];
const GAMES = ['astronaut', 'ship', 'whale'];

function setting(key, make) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (row) return row.value;
  const value = make();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, value);
  return value;
}
const SECRET = setting('secret', () => crypto.randomBytes(32).toString('hex'));

const wordsIn = (html) => html.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
const minsFor = (html) => Math.max(1, Math.round(wordsIn(html) / 220));

function publicPost(p) {
  return {
    id: p.id, stratum: p.stratum, code: p.code, title: p.title,
    date: p.date.replace(/-/g, '.'), mins: minsFor(p.body), body: p.body, placeholder: false, at: p.created_at,
  };
}
// Same order as the console: sky to sea, then S1, S2 ... S10 (not S1, S10, S2).
const STRATUM_ORDER = Object.keys(STRATA);
const codeNum = (code) => parseInt(String(code).slice(1), 10) || 0;
function publishedPosts() {
  return db.prepare("SELECT * FROM posts WHERE status = 'published'").all()
    .sort((a, b) => (STRATUM_ORDER.indexOf(a.stratum) - STRATUM_ORDER.indexOf(b.stratum)) || (codeNum(a.code) - codeNum(b.code)))
    .map(publicPost);
}
function nextCode(stratum) {
  const letter = STRATA[stratum].letter;
  const rows = db.prepare('SELECT code FROM posts WHERE stratum = ?').all(stratum);
  const max = rows.reduce((m, r) => Math.max(m, codeNum(r.code)), 0);
  return letter + (max + 1);
}

// ---------- auth (one admin, password from the environment) ----------
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const SESSION_DAYS = 30;
function makeSession() {
  const exp = String(Date.now() + SESSION_DAYS * 864e5);
  return exp + '.' + sign(exp);
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function isAdmin(req) {
  const s = cookies(req).session || '';
  const [exp, mac] = s.split('.');
  if (!exp || !mac || Number(exp) < Date.now()) return false;
  const want = Buffer.from(sign(exp)), got = Buffer.from(mac);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
function passwordOk(given) {
  if (!ADMIN_PASSWORD) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
const failedLogins = new Map(); // ip -> { n, until }

// ---------- visitor accounts (callsign + password) ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 32);
  return 'scrypt$' + salt.toString('hex') + '$' + key.toString('hex');
}
function checkPassword(pw, stored) {
  const [, salt, key] = String(stored || '').split('$');
  if (!salt || !key) return false;
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(got, Buffer.from(key, 'hex'));
}
// The cookie holds the user id, a "generation" (bumped to sign someone out
// everywhere, e.g. after a password reset or ban) and an expiry, all signed.
function makeUserSession(u) {
  const v = `${u.id}.${u.session_gen}.${Date.now() + 90 * 864e5}`;
  return v + '.' + sign('u' + v);
}
function currentUser(req) {
  const parts = (cookies(req).acct || '').split('.');
  if (parts.length !== 4) return null;
  const [id, gen, exp, mac] = parts;
  const want = Buffer.from(sign(`u${id}.${gen}.${exp}`)), got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got) || Number(exp) < Date.now()) return null;
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  if (!u || u.banned || String(u.session_gen) !== gen) return null;
  return u;
}
function acctCookie(req, value, maxAge) {
  const secure = (req.headers['x-forwarded-proto'] === 'https' || req.headers['cf-visitor']) ? '; Secure' : '';
  return `acct=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}
// Small per-key rate limiter: at most `n` actions per `ms`.
const buckets = new Map();
function limited(key, n, ms) {
  const now = Date.now(), list = (buckets.get(key) || []).filter((t) => t > now - ms);
  if (list.length >= n) { buckets.set(key, list); return true; }
  list.push(now); buckets.set(key, list);
  return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (!v.some((t) => t > now - 36e5)) buckets.delete(k); }, 6e5).unref();
const stampOf = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}.${p(d.getUTCMonth() + 1)}.${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };

// ---------- helpers ----------
function clientIp(req) {
  return req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
}
function send(req, res, status, body, type, extra = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', ...extra };
  if (buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && /text|json|javascript|svg/.test(type)) {
    buf = zlib.gzipSync(buf);
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
  }
  headers['Content-Length'] = buf.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const json = (req, res, status, obj, extra) => send(req, res, status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store', ...extra });
function readBody(req, limit = 2e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const today = () => new Date().toISOString().slice(0, 10);
const G = require('./graham.js')({ db, mediaDir: MEDIA_DIR, json, readBody, send, currentUser, isAdmin, limited });

// The console page with the live posts baked in, so it renders exactly like
// the prototype with no extra loading step. Rebuilt whenever posts change.
// The extra tags give shared links a title, a blurb and a picture.
const SITE_URL = (process.env.SITE_URL || 'https://loworbitlog.com').replace(/\/+$/, '');
const DESCRIPTION = 'A blog built like a rack console. Patch a cable into a jack to read a post.';
let pageCache = null;
function consolePage() {
  if (pageCache) return pageCache;
  const html = fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8');
  const data = JSON.stringify(publishedPosts()).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));
  const inject = `<meta name="viewport" content="width=device-width, initial-scale=1">\n`
    + `<meta name="description" content="${DESCRIPTION}">\n`
    + `<meta property="og:title" content="Low Orbit Log">\n<meta property="og:description" content="${DESCRIPTION}">\n`
    + `<meta property="og:type" content="website">\n<meta property="og:image" content="${SITE_URL}/og.jpg">\n<meta name="twitter:card" content="summary_large_image">\n`
    + `<meta name="theme-color" content="#050a1f">\n<link rel="icon" href="/favicon.svg" type="image/svg+xml">\n<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n`
    + `<script>window.__POSTS__ = ${data};</script>\n`
    + `<script src="/live.js"></script>\n`
    + `<script>try{fetch('/api/hit',{method:'POST',keepalive:true})}catch(e){}</script>\n`;
  // Kept ready-zipped with a fingerprint, so repeat visits can get a quick
  // "not changed" instead of the whole 600 KB page, and the server doesn't
  // re-zip it for every visitor.
  const buf = Buffer.from(inject + html);
  pageCache = { buf, gz: zlib.gzipSync(buf), etag: '"' + crypto.createHash('sha1').update(buf).digest('base64url') + '"' };
  return pageCache;
}
function sendConsole(req, res) {
  const pg = consolePage();
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'ETag': pg.etag, 'Vary': 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' };
  const seen = String(req.headers['if-none-match'] || '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (seen.includes(pg.etag)) { res.writeHead(304, headers); return res.end(); }
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = gz ? pg.gz : pg.buf;
  res.writeHead(200, { ...headers, ...(gz ? { 'Content-Encoding': 'gzip' } : {}), 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
function serveFile(req, res, dir, rel) {
  const file = path.normalize(path.join(dir, rel));
  if (!file.startsWith(dir + path.sep)) return send(req, res, 404, 'Not found', 'text/plain');
  fs.readFile(file, (err, buf) => {
    if (err) return send(req, res, 404, 'Not found', 'text/plain');
    send(req, res, 200, buf, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', { 'Cache-Control': 'public, max-age=300' });
  });
}

// ---------- API ----------
function cleanPost(input) {
  const stratum = STRATA[input.stratum] ? input.stratum : null;
  const title = String(input.title || '').trim().slice(0, 200);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : today();
  const body = String(input.body || '').slice(0, 1e6);
  const status = input.status === 'published' ? 'published' : 'draft';
  if (!stratum) return { error: 'Pick a layer for the post.' };
  if (!title) return { error: 'The post needs a title.' };
  return { stratum, title, date, body, status };
}

async function api(req, res, url) {
  const route = url.pathname.slice('/api/'.length);
  const m = req.method;

  if (route === 'health') return json(req, res, 200, { ok: true });

  if (route === 'hit' && m === 'POST') {
    if (!isAdmin(req)) {
      const day = today();
      const visitor = crypto.createHash('sha256').update(day + SECRET + clientIp(req) + (req.headers['user-agent'] || '')).digest('hex').slice(0, 24);
      db.prepare('INSERT OR IGNORE INTO visits (day, visitor) VALUES (?, ?)').run(day, visitor);
    }
    return json(req, res, 200, { ok: true });
  }

  if (route === 'stats' && m === 'GET') {
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));
    const since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
    const rows = db.prepare('SELECT day, COUNT(*) AS visitors FROM visits WHERE day >= ? GROUP BY day ORDER BY day').all(since);
    const byDay = Object.fromEntries(rows.map((r) => [r.day, r.visitors]));
    const series = [];
    for (let i = days - 1; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); series.push({ day: d, visitors: byDay[d] || 0 }); }
    return json(req, res, 200, { days: series, today: byDay[today()] || 0 });
  }

  if (route === 'posts' && m === 'GET' && !isAdmin(req)) return json(req, res, 200, publishedPosts());

  if (route.startsWith('account') || route.startsWith('forum') || route.startsWith('scores')) return live(req, res, route, m, url);
  if (route.startsWith('graham/')) return G.api(req, res, route.slice('graham/'.length), m, url);

  if (route === 'login' && m === 'POST') {
    const ip = clientIp(req), f = failedLogins.get(ip);
    if (f && f.until > Date.now()) return json(req, res, 429, { error: 'Too many tries. Wait a few minutes.' });
    if (!ADMIN_PASSWORD) return json(req, res, 503, { error: 'No admin password is set on the server yet (ADMIN_PASSWORD).' });
    const body = await readBody(req, 1e4).catch(() => ({}));
    if (!passwordOk(body.password || '')) {
      const n = (f ? f.n : 0) + 1;
      failedLogins.set(ip, { n, until: n >= 5 ? Date.now() + 5 * 60e3 : 0 });
      return json(req, res, 401, { error: 'Wrong password.' });
    }
    failedLogins.delete(ip);
    const secure = (req.headers['x-forwarded-proto'] === 'https' || req.headers['cf-visitor']) ? '; Secure' : '';
    return json(req, res, 200, { ok: true }, { 'Set-Cookie': `session=${makeSession()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}` });
  }
  if (route === 'logout' && m === 'POST') return json(req, res, 200, { ok: true }, { 'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  if (route === 'me') return json(req, res, 200, { admin: isAdmin(req), passwordSet: !!ADMIN_PASSWORD });

  // Everything below is admin only.
  if (!isAdmin(req)) return json(req, res, 401, { error: 'Log in first.' });
  // SameSite=Strict cookies already block cross-site posts; this is a second lock.
  if (m !== 'GET' && req.headers['x-requested-with'] !== 'admin') return json(req, res, 403, { error: 'Bad request.' });

  if (route === 'posts' && m === 'GET') {
    const rows = db.prepare('SELECT * FROM posts ORDER BY date DESC, updated_at DESC').all();
    return json(req, res, 200, rows.map((p) => ({ ...p, mins: minsFor(p.body), words: wordsIn(p.body) })));
  }
  if (route === 'posts' && m === 'POST') {
    const p = cleanPost(await readBody(req).catch(() => ({})));
    if (p.error) return json(req, res, 400, p);
    const id = 'p' + crypto.randomBytes(4).toString('hex'), now = Date.now();
    db.prepare('INSERT INTO posts (id, stratum, code, title, date, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, p.stratum, nextCode(p.stratum), p.title, p.date, p.body, p.status, now, now);
    pageCache = null;
    return json(req, res, 201, db.prepare('SELECT * FROM posts WHERE id = ?').get(id));
  }
  const one = route.match(/^posts\/([a-z0-9]+)$/);
  if (one) {
    const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(one[1]);
    if (!existing) return json(req, res, 404, { error: 'That post no longer exists.' });
    if (m === 'GET') return json(req, res, 200, existing);
    if (m === 'PUT') {
      const p = cleanPost(await readBody(req).catch(() => ({})));
      if (p.error) return json(req, res, 400, p);
      const code = p.stratum === existing.stratum ? existing.code : nextCode(p.stratum);
      db.prepare('UPDATE posts SET stratum = ?, code = ?, title = ?, date = ?, body = ?, status = ?, updated_at = ? WHERE id = ?')
        .run(p.stratum, code, p.title, p.date, p.body, p.status, Date.now(), existing.id);
      pageCache = null;
      return json(req, res, 200, db.prepare('SELECT * FROM posts WHERE id = ?').get(existing.id));
    }
    if (m === 'DELETE') {
      db.prepare('DELETE FROM posts WHERE id = ?').run(existing.id);
      pageCache = null;
      return json(req, res, 200, { ok: true });
    }
  }
  // ---- moderation ----
  if (route === 'admin/graham' || route.startsWith('admin/graham/')) return G.adminApi(req, res, route, m);
  if (route === 'admin/users' && m === 'GET') {
    const rows = db.prepare(`SELECT u.id, u.callsign, u.banned, u.created_at, (u.google_sub IS NOT NULL) AS google,
      (SELECT COUNT(*) FROM messages WHERE user_id = u.id) AS messages,
      (SELECT MAX(score) FROM scores WHERE user_id = u.id) AS best
      FROM users u ORDER BY u.created_at DESC`).all();
    return json(req, res, 200, rows);
  }
  const usr = route.match(/^admin\/users\/(\d+)$/);
  if (usr && m === 'POST') {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(usr[1]));
    if (!u) return json(req, res, 404, { error: 'No such account.' });
    const b = await readBody(req, 1e4).catch(() => ({}));
    if (typeof b.banned === 'boolean') db.prepare('UPDATE users SET banned = ?, session_gen = session_gen + 1 WHERE id = ?').run(b.banned ? 1 : 0, u.id);
    if (b.password) {
      if (String(b.password).length < 8) return json(req, res, 400, { error: 'Passwords need at least 8 characters.' });
      db.prepare('UPDATE users SET pass = ?, session_gen = session_gen + 1 WHERE id = ?').run(hashPassword(String(b.password)), u.id);
    }
    if (b.hideAll) { db.prepare('UPDATE messages SET hidden = 1 WHERE user_id = ?').run(u.id); db.prepare('UPDATE threads SET hidden = 1 WHERE user_id = ?').run(u.id); }
    return json(req, res, 200, { ok: true });
  }
  if (route === 'admin/forum' && m === 'GET') {
    const rows = db.prepare(`SELECT m.id, m.thread_id, m.text, m.hidden, m.created_at, u.callsign, t.title, t.board, t.hidden AS thread_hidden,
      (m.id = (SELECT MIN(id) FROM messages WHERE thread_id = t.id)) AS opener
      FROM messages m JOIN users u ON u.id = m.user_id JOIN threads t ON t.id = m.thread_id
      ORDER BY m.created_at DESC LIMIT 300`).all();
    return json(req, res, 200, rows);
  }
  const hideMsg = route.match(/^admin\/(messages|threads)\/(\d+)$/);
  if (hideMsg && m === 'POST') {
    const b = await readBody(req, 1e4).catch(() => ({}));
    db.prepare(`UPDATE ${hideMsg[1]} SET hidden = ? WHERE id = ?`).run(b.hidden ? 1 : 0, Number(hideMsg[2]));
    return json(req, res, 200, { ok: true });
  }
  if (route === 'admin/scores' && m === 'GET') {
    return json(req, res, 200, db.prepare('SELECT s.id, s.game, s.score, s.created_at, u.callsign FROM scores s JOIN users u ON u.id = s.user_id ORDER BY s.score DESC LIMIT 300').all());
  }
  const delScore = route.match(/^admin\/scores\/(\d+)$/);
  if (delScore && m === 'DELETE') {
    db.prepare('DELETE FROM scores WHERE id = ?').run(Number(delScore[1]));
    return json(req, res, 200, { ok: true });
  }
  return json(req, res, 404, { error: 'Unknown request.' });
}

// ---------- accounts, forum, leaderboard (public, for visitors) ----------
function forumThreads(viewer) {
  const threads = db.prepare(`SELECT t.id, t.board, t.title, t.created_at, u.callsign FROM threads t JOIN users u ON u.id = t.user_id
    WHERE t.hidden = 0 ORDER BY (SELECT MAX(created_at) FROM messages WHERE thread_id = t.id AND hidden = 0) DESC LIMIT 300`).all();
  if (!threads.length) return [];
  const msgs = db.prepare(`SELECT m.id, m.thread_id, m.text, m.created_at, m.user_id, u.callsign FROM messages m JOIN users u ON u.id = m.user_id
    WHERE m.hidden = 0 AND m.thread_id IN (${threads.map(() => '?').join(',')}) ORDER BY m.id`).all(...threads.map((t) => t.id));
  const by = new Map(threads.map((t) => [t.id, []]));
  for (const x of msgs) by.get(x.thread_id).push(x);
  return threads.filter((t) => by.get(t.id).length).map((t) => ({
    id: 't' + t.id, board: t.board, title: t.title, by: t.callsign, when: stampOf(t.created_at), at: t.created_at,
    msgs: by.get(t.id).map((x, i) => ({ by: x.callsign, when: stampOf(x.created_at), at: x.created_at, text: x.text, reply: i > 0, mine: !!viewer && viewer.id === x.user_id })),
  }));
}
function leaderboard(game, viewer) {
  const top = db.prepare(`SELECT u.callsign, MAX(s.score) AS score FROM scores s JOIN users u ON u.id = s.user_id
    WHERE s.game = ? AND u.banned = 0 GROUP BY s.user_id ORDER BY score DESC, MIN(s.created_at) LIMIT 10`).all(game);
  let me = null;
  if (viewer) {
    const best = db.prepare('SELECT MAX(score) AS score FROM scores WHERE game = ? AND user_id = ?').get(game, viewer.id).score;
    if (best != null) {
      const ahead = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT MAX(s.score) AS b FROM scores s JOIN users u ON u.id = s.user_id
        WHERE s.game = ? AND u.banned = 0 GROUP BY s.user_id) WHERE b > ?`).get(game, best).n;
      me = { callsign: viewer.callsign, score: best, rank: ahead + 1 };
    }
  }
  return { game, top, me };
}
// ---------- Google sign-in: check the ID token Google's button hands the page ----------
let googleKeys = { at: 0, keys: {} };
async function googleKey(kid) {
  if (!googleKeys.keys[kid] || Date.now() - googleKeys.at > 6 * 36e5) {
    const r = await fetch(GOOGLE_CERTS_URL);
    if (!r.ok) throw new Error('Could not reach Google.');
    const { keys } = await r.json();
    googleKeys = { at: Date.now(), keys: Object.fromEntries(keys.map((k) => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })])) };
  }
  return googleKeys.keys[kid];
}
async function verifyGoogle(token) {
  const [h, p, sig] = String(token || '').split('.');
  if (!h || !p || !sig) return null;
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  if (header.alg !== 'RS256') return null;
  const key = await googleKey(header.kid);
  if (!key || !crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), key, Buffer.from(sig, 'base64url'))) return null;
  const c = JSON.parse(Buffer.from(p, 'base64url'));
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(c.iss)) return null;
  if (c.aud !== GOOGLE_CLIENT_ID || !(c.exp * 1000 > Date.now()) || !c.sub) return null;
  return c;
}
const CALLSIGN = /^[A-Z0-9][A-Z0-9-]{1,16}[A-Z0-9]$/;

async function live(req, res, route, m, url) {
  const user = currentUser(req);
  const ip = clientIp(req);
  if (m !== 'GET' && req.headers['x-requested-with'] !== 'live') return json(req, res, 403, { error: 'Bad request.' });

  if (route === 'account' && m === 'GET') return json(req, res, 200, { user: user ? { callsign: user.callsign } : null, google: GOOGLE_CLIENT_ID || null });

  if (route === 'account/google' && m === 'POST') {
    if (!GOOGLE_CLIENT_ID) return json(req, res, 503, { error: 'Google sign-in is not set up yet.' });
    if (limited('google:' + ip, 20, 10 * 60e3)) return json(req, res, 429, { error: 'Too many tries. Wait a few minutes.' });
    const b = await readBody(req, 2e4).catch(() => ({}));
    // The Da Graham app signs in by redirect and parks the Google token in a cookie while the person picks a callsign.
    const fromCookie = !b.credential && cookies(req).gpend;
    const claims = await verifyGoogle(b.credential || cookies(req).gpend).catch(() => null);
    if (!claims) return json(req, res, 401, { error: 'Google sign-in failed. Try again.' });
    const done = (u) => ({ 'Set-Cookie': fromCookie ? [acctCookie(req, makeUserSession(u), 90 * 86400), 'gpend=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'] : acctCookie(req, makeUserSession(u), 90 * 86400) });
    let u = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(claims.sub);
    if (!u) {
      // First time with this Google account: they choose a callsign, which is all anyone else sees.
      const callsign = String(b.callsign || '').trim().toUpperCase().replace(/\s+/g, '-');
      if (!callsign) return json(req, res, 200, { needCallsign: true });
      if (limited('signup:' + ip, 5, 36e5)) return json(req, res, 429, { error: 'Too many new callsigns from here. Try again later.' });
      if (!CALLSIGN.test(callsign)) return json(req, res, 400, { error: 'Callsigns are 3 to 18 letters, numbers or dashes.', needCallsign: true });
      if (db.prepare('SELECT 1 FROM users WHERE callsign = ?').get(callsign)) return json(req, res, 409, { error: 'That callsign is taken.', needCallsign: true });
      const r = db.prepare("INSERT INTO users (callsign, pass, google_sub, created_at) VALUES (?, '', ?, ?)").run(callsign, claims.sub, Date.now());
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    }
    if (u.banned) return json(req, res, 403, { error: 'This callsign has been switched off.' });
    return json(req, res, 200, { user: { callsign: u.callsign } }, done(u));
  }

  if ((route === 'account/signup' || route === 'account/login') && m === 'POST') {
    const b = await readBody(req, 1e4).catch(() => ({}));
    const callsign = String(b.callsign || '').trim().toUpperCase().replace(/\s+/g, '-');
    const password = String(b.password || '');
    if (route === 'account/signup') {
      if (limited('signup:' + ip, 5, 36e5)) return json(req, res, 429, { error: 'Too many new callsigns from here. Try again later.' });
      if (!CALLSIGN.test(callsign)) return json(req, res, 400, { error: 'Callsigns are 3 to 18 letters, numbers or dashes.' });
      if (password.length < 8) return json(req, res, 400, { error: 'Passwords need at least 8 characters.' });
      if (db.prepare('SELECT 1 FROM users WHERE callsign = ?').get(callsign)) return json(req, res, 409, { error: 'That callsign is taken.' });
      const r = db.prepare('INSERT INTO users (callsign, pass, created_at) VALUES (?, ?, ?)').run(callsign, hashPassword(password), Date.now());
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
      return json(req, res, 201, { user: { callsign: u.callsign } }, { 'Set-Cookie': acctCookie(req, makeUserSession(u), 90 * 86400) });
    }
    if (limited('login:' + ip, 10, 10 * 60e3)) return json(req, res, 429, { error: 'Too many tries. Wait a few minutes.' });
    const u = db.prepare('SELECT * FROM users WHERE callsign = ?').get(callsign);
    if (!u || !checkPassword(password, u.pass)) return json(req, res, 401, { error: 'Callsign or password is wrong.' });
    if (u.banned) return json(req, res, 403, { error: 'This callsign has been switched off.' });
    return json(req, res, 200, { user: { callsign: u.callsign } }, { 'Set-Cookie': acctCookie(req, makeUserSession(u), 90 * 86400) });
  }
  if (route === 'account/logout' && m === 'POST') return json(req, res, 200, { ok: true }, { 'Set-Cookie': acctCookie(req, '', 0) });

  if (route === 'forum' && m === 'GET') return json(req, res, 200, forumThreads(user));

  if (route === 'forum/threads' && m === 'POST') {
    if (!user) return json(req, res, 401, { error: 'Sign in with your callsign first.' });
    if (limited('post:' + user.id, 4, 60e3) || limited('postday:' + user.id, 60, 864e5)) return json(req, res, 429, { error: 'Slow down a little. Try again in a minute.' });
    const b = await readBody(req, 5e4).catch(() => ({}));
    const title = String(b.title || '').trim().slice(0, 90), text = String(b.text || '').trim().slice(0, 5000);
    if (!BOARDS.includes(b.board) || !title || !text) return json(req, res, 400, { error: 'A thread needs a subject and a message.' });
    const now = Date.now();
    const r = db.prepare('INSERT INTO threads (board, title, user_id, created_at) VALUES (?, ?, ?, ?)').run(b.board, title, user.id, now);
    db.prepare('INSERT INTO messages (thread_id, user_id, text, created_at) VALUES (?, ?, ?, ?)').run(Number(r.lastInsertRowid), user.id, text, now);
    return json(req, res, 201, { id: 't' + r.lastInsertRowid, threads: forumThreads(user) });
  }
  const rep = route.match(/^forum\/threads\/t(\d+)\/replies$/);
  if (rep && m === 'POST') {
    if (!user) return json(req, res, 401, { error: 'Sign in with your callsign first.' });
    if (limited('post:' + user.id, 4, 60e3) || limited('postday:' + user.id, 60, 864e5)) return json(req, res, 429, { error: 'Slow down a little. Try again in a minute.' });
    const t = db.prepare('SELECT id FROM threads WHERE id = ? AND hidden = 0').get(Number(rep[1]));
    if (!t) return json(req, res, 404, { error: 'That thread is gone.' });
    const b = await readBody(req, 5e4).catch(() => ({}));
    const text = String(b.text || '').trim().slice(0, 5000);
    if (!text) return json(req, res, 400, { error: 'Write something first.' });
    db.prepare('INSERT INTO messages (thread_id, user_id, text, created_at) VALUES (?, ?, ?, ?)').run(t.id, user.id, text, Date.now());
    return json(req, res, 201, { threads: forumThreads(user) });
  }

  const board = route.match(/^scores\/([a-z]+)$/);
  if (board && m === 'GET' && GAMES.includes(board[1])) return json(req, res, 200, leaderboard(board[1], user));
  if (route === 'scores' && m === 'POST') {
    if (!user) return json(req, res, 401, { error: 'Sign in to post scores.' });
    const b = await readBody(req, 1e4).catch(() => ({}));
    const score = Math.floor(Number(b.score));
    if (!GAMES.includes(b.game) || !Number.isFinite(score) || score < 1 || score > 5e6) return json(req, res, 400, { error: 'Bad score.' });
    if (limited('score:' + user.id, 1, 5e3)) return json(req, res, 429, { error: 'Too fast.' });
    db.prepare('INSERT INTO scores (game, user_id, score, created_at) VALUES (?, ?, ?, ?)').run(b.game, user.id, score, Date.now());
    return json(req, res, 201, leaderboard(b.game, user));
  }
  return json(req, res, 404, { error: 'Unknown request.' });
}

// Google's sign-in button in redirect mode (used by the installed Da Graham app,
// where pop-ups don't work) posts the token here as a normal form.
async function googleRedirect(req, res) {
  const back = (where, cookie) => { res.writeHead(303, { Location: '/graham/' + where, ...(cookie ? { 'Set-Cookie': cookie } : {}) }); res.end(); };
  if (!GOOGLE_CLIENT_ID) return back('#signin-error=' + encodeURIComponent('Google sign-in is not set up yet.'));
  if (limited('google:' + clientIp(req), 20, 10 * 60e3)) return back('#signin-error=' + encodeURIComponent('Too many tries. Wait a few minutes.'));
  const raw = await new Promise((resolve) => { let s = ''; req.on('data', (c) => { s += c; if (s.length > 2e4) req.destroy(); }); req.on('end', () => resolve(s)); req.on('error', () => resolve('')); });
  const form = new URLSearchParams(raw);
  const csrf = cookies(req).g_csrf_token;
  if (csrf && csrf !== form.get('g_csrf_token')) return back('#signin-error=' + encodeURIComponent('Google sign-in failed. Try again.'));
  const credential = form.get('credential') || '';
  const claims = await verifyGoogle(credential).catch(() => null);
  if (!claims) return back('#signin-error=' + encodeURIComponent('Google sign-in failed. Try again.'));
  const u = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(claims.sub);
  if (u && u.banned) return back('#signin-error=' + encodeURIComponent('This callsign has been switched off.'));
  if (u) return back('', acctCookie(req, makeUserSession(u), 90 * 86400));
  const secure = (req.headers['x-forwarded-proto'] === 'https' || req.headers['cf-visitor']) ? '; Secure' : '';
  return back('#callsign', `gpend=${credential}; HttpOnly; SameSite=Lax; Path=/; Max-Age=900${secure}`);
}

// ---------- routes ----------
// A broken %-escape in an address is a bad link, not a server error.
const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return null; } };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname === '/graham/google' && req.method === 'POST') return await googleRedirect(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, 'Method not allowed', 'text/plain');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return sendConsole(req, res);
    }
    if (url.pathname === '/admin') { res.writeHead(301, { Location: '/admin/' }); return res.end(); }
    if (url.pathname === '/graham') { res.writeHead(301, { Location: '/graham/' }); return res.end(); }
    if (url.pathname.startsWith('/graham/')) {
      const rel = url.pathname.slice('/graham/'.length);
      // The app shell and its worker must never be stale, or updates won't reach installed phones.
      if (!rel || rel === 'index.html' || rel === 'sw.js') {
        return fs.readFile(path.join(APP_DIR, rel || 'index.html'), (err, buf) => err ? send(req, res, 404, 'Not found', 'text/plain')
          : send(req, res, 200, buf, TYPES[path.extname(rel || 'index.html')], { 'Cache-Control': 'no-cache' }));
      }
      const file = decode(rel);
      return file == null ? send(req, res, 400, 'Bad address', 'text/plain') : serveFile(req, res, APP_DIR, file);
    }
    if (url.pathname.startsWith('/media/')) return G.serveMedia(req, res, url.pathname.slice('/media/'.length));
    if (url.pathname.startsWith('/admin/')) {
      const rel = url.pathname.slice('/admin/'.length) || 'index.html';
      return serveFile(req, res, ADMIN_DIR, rel);
    }
    const file = decode(url.pathname.slice(1));
    return file == null ? send(req, res, 400, 'Bad address', 'text/plain') : serveFile(req, res, SITE_DIR, file);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(req, res, 500, 'Server error', 'text/plain');
  }
});

server.listen(PORT, () => {
  console.log(`Low Orbit Log on port ${PORT}. Data in ${DATA_DIR}.`);
  if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD is not set, so the admin page is locked.');
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
