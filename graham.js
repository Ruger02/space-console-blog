// Da Graham: a bare-bones photo feed for Low Orbit Log members.
// Posts (up to 4 photos or short videos + a caption), mutual friends, likes,
// comments, and reports that land on the admin page. Nothing else on purpose:
// no follower counts, no algorithm (newest first), no DMs, no alerts.
//
// Photos are shrunk in the browser before upload (which also strips location
// data), so the server only checks and stores them. Videos are kept as sent,
// after checking they are MP4/MOV and at most MAX_VIDEO_SECONDS long.
// Files live in MEDIA_DIR, which can point at an external drive.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ITEMS = 4;
const MAX_PHOTO_BYTES = 6e6;
const MAX_VIDEO_BYTES = 60e6;
const MAX_VIDEO_SECONDS = 5.5; // "5 seconds", with a little slack for how phones round
const PAGE = 15;

module.exports = function graham({ db, mediaDir, json, readBody, send, currentUser, isAdmin, limited }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS g_friends (
      user_id INTEGER NOT NULL, friend_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, friend_id)
    );
    CREATE TABLE IF NOT EXISTS g_requests (
      from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (from_id, to_id)
    );
    CREATE INDEX IF NOT EXISTS g_requests_to ON g_requests (to_id);
    CREATE TABLE IF NOT EXISTS g_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS g_posts_user ON g_posts (user_id, id DESC);
    CREATE TABLE IF NOT EXISTS g_media (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, post_id INTEGER, pos INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL, ext TEXT NOT NULL, bytes INTEGER NOT NULL, w INTEGER, h INTEGER, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS g_media_post ON g_media (post_id, pos);
    CREATE TABLE IF NOT EXISTS g_likes (
      post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (post_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS g_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS g_comments_post ON g_comments (post_id, id);
    CREATE TABLE IF NOT EXISTS g_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0
    );
  `);

  // ---------- storage ----------
  let storageError = '';
  function checkStorage() {
    try {
      fs.mkdirSync(mediaDir, { recursive: true });
      const probe = path.join(mediaDir, '.write-test');
      fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe);
      storageError = '';
    } catch (e) {
      storageError = `Can't save photos to ${mediaDir} (${e.code || e.message}).`;
    }
    return !storageError;
  }
  if (!checkStorage()) console.warn('Da Graham: ' + storageError);
  const fileOf = (m) => path.join(mediaDir, m.id + '.' + m.ext);
  function removeMedia(rows) {
    for (const m of rows) fs.rm(fileOf(m), { force: true }, () => {});
    if (rows.length) db.prepare(`DELETE FROM g_media WHERE id IN (${rows.map(() => '?').join(',')})`).run(...rows.map((m) => m.id));
  }
  // Uploads that never became part of a post (closed the app mid-post) are cleared after a day.
  setInterval(() => {
    removeMedia(db.prepare('SELECT * FROM g_media WHERE post_id IS NULL AND created_at < ?').all(Date.now() - 864e5));
  }, 36e5).unref();

  function readRaw(req, limit) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] || 0);
      if (declared > limit) { req.resume(); return reject(Object.assign(new Error('too big'), { tooBig: true })); }
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { req.destroy(); reject(Object.assign(new Error('too big'), { tooBig: true })); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }
  function photoInfo(buf) {
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      // Walk JPEG markers to the frame header for the size.
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const mk = buf[i + 1], len = buf.readUInt16BE(i + 2);
        if (mk >= 0xc0 && mk <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mk)) return { ext: 'jpg', h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        i += 2 + len;
      }
      return { ext: 'jpg', w: null, h: null };
    }
    if (buf.length > 24 && buf.toString('latin1', 1, 4) === 'PNG') return { ext: 'png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.length > 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', w: null, h: null };
    return null;
  }
  // MP4 and MOV share the same box layout: find moov > mvhd for the length.
  function boxes(buf, start, end, fn) {
    let i = start;
    while (i + 8 <= end) {
      let size = buf.readUInt32BE(i), head = 8;
      const type = buf.toString('latin1', i + 4, i + 8);
      if (size === 1) { if (i + 16 > end) return; size = Number(buf.readBigUInt64BE(i + 8)); head = 16; }
      else if (size === 0) size = end - i;
      if (size < head || i + size > end) return;
      if (fn(type, i + head, i + size) === false) return;
      i += size;
    }
  }
  function videoInfo(buf) {
    if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return null;
    const brand = buf.toString('latin1', 8, 12);
    let seconds = null;
    boxes(buf, 0, buf.length, (type, s, e) => {
      if (type !== 'moov') return;
      boxes(buf, s, e, (t, a) => {
        if (t !== 'mvhd') return;
        const v = buf[a];
        const scale = buf.readUInt32BE(a + (v === 1 ? 20 : 12));
        const dur = v === 1 ? Number(buf.readBigUInt64BE(a + 24)) : buf.readUInt32BE(a + 16);
        if (scale) seconds = dur / scale;
        return false;
      });
      return false;
    });
    return { ext: brand === 'qt  ' ? 'mov' : 'mp4', seconds };
  }

  // ---------- who is who ----------
  const areFriends = (a, b) => !!db.prepare('SELECT 1 FROM g_friends WHERE user_id = ? AND friend_id = ?').get(a, b);
  const canSee = (viewer, ownerId) => viewer && (viewer.id === ownerId || areFriends(viewer.id, ownerId));
  const byCallsign = (c) => db.prepare('SELECT id, callsign, banned FROM users WHERE callsign = ?').get(String(c || ''));
  function relation(me, other) {
    if (me.id === other.id) return 'me';
    if (areFriends(me.id, other.id)) return 'friends';
    if (db.prepare('SELECT 1 FROM g_requests WHERE from_id = ? AND to_id = ?').get(me.id, other.id)) return 'sent';
    if (db.prepare('SELECT 1 FROM g_requests WHERE from_id = ? AND to_id = ?').get(other.id, me.id)) return 'incoming';
    return 'none';
  }

  // ---------- posts ----------
  function shape(rows, viewer, allComments) {
    if (!rows.length) return [];
    const ids = rows.map((p) => p.id), qs = ids.map(() => '?').join(',');
    const media = db.prepare(`SELECT id, post_id, kind, ext, w, h FROM g_media WHERE post_id IN (${qs}) ORDER BY pos`).all(...ids);
    const likes = db.prepare(`SELECT post_id, COUNT(*) AS n, MAX(user_id = ?) AS mine FROM g_likes WHERE post_id IN (${qs}) GROUP BY post_id`).all(viewer.id, ...ids);
    const comments = db.prepare(`SELECT c.id, c.post_id, c.text, c.created_at, c.user_id, u.callsign FROM g_comments c JOIN users u ON u.id = c.user_id
      WHERE c.post_id IN (${qs}) AND u.banned = 0 ORDER BY c.id`).all(...ids);
    const out = new Map(rows.map((p) => [p.id, {
      id: p.id, by: p.callsign, at: p.created_at, caption: p.caption, mine: p.user_id === viewer.id,
      media: [], likes: 0, liked: false, comments: [], commentCount: 0,
    }]));
    for (const m of media) out.get(m.post_id).media.push({ kind: m.kind, src: `/media/${m.id}.${m.ext}`, w: m.w, h: m.h });
    for (const l of likes) Object.assign(out.get(l.post_id), { likes: l.n, liked: !!l.mine });
    for (const c of comments) {
      const p = out.get(c.post_id);
      p.commentCount++;
      p.comments.push({ id: c.id, by: c.callsign, at: c.created_at, text: c.text, mine: c.user_id === viewer.id, canDelete: c.user_id === viewer.id || p.mine });
    }
    return [...out.values()].map((p) => (allComments ? p : { ...p, comments: p.comments.slice(-2) }));
  }
  function feed(viewer, before) {
    const rows = db.prepare(`SELECT p.*, u.callsign FROM g_posts p JOIN users u ON u.id = p.user_id
      WHERE u.banned = 0 AND p.id < ? AND (p.user_id = ? OR p.user_id IN (SELECT friend_id FROM g_friends WHERE user_id = ?))
      ORDER BY p.id DESC LIMIT ?`).all(before, viewer.id, viewer.id, PAGE);
    return { posts: shape(rows, viewer), more: rows.length === PAGE };
  }
  function postFor(viewer, id) {
    const p = db.prepare('SELECT p.*, u.callsign, u.banned FROM g_posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?').get(id);
    if (!p || p.banned || !canSee(viewer, p.user_id)) return null;
    return p;
  }
  function deletePost(id) {
    removeMedia(db.prepare('SELECT * FROM g_media WHERE post_id = ?').all(id));
    for (const t of ['g_likes', 'g_comments', 'g_reports']) db.prepare(`DELETE FROM ${t} WHERE post_id = ?`).run(id);
    db.prepare('DELETE FROM g_posts WHERE id = ?').run(id);
  }

  // ---------- member API: /api/graham/... ----------
  async function api(req, res, route, m, url) {
    const me = currentUser(req);
    if (m !== 'GET' && req.headers['x-requested-with'] !== 'live') return json(req, res, 403, { error: 'Bad request.' });
    if (!me) return json(req, res, 401, { error: 'Sign in first.' });

    if (route === 'feed' && m === 'GET') {
      const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
      return json(req, res, 200, feed(me, before));
    }

    if (route === 'media' && m === 'POST') {
      if (!checkStorage()) return json(req, res, 507, { error: 'The server has nowhere to save photos right now. Tell the admin.' });
      if (limited('gmedia:' + me.id, 40, 36e5)) return json(req, res, 429, { error: 'That is a lot of uploads. Take a breather and try again later.' });
      const isVideo = /^video\//.test(req.headers['content-type'] || '');
      let buf;
      try { buf = await readRaw(req, isVideo ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES); }
      catch (e) { return json(req, res, 413, { error: isVideo ? 'That video file is too big (60 MB max).' : 'That photo is too big.' }); }
      let info, kind;
      if (isVideo) {
        info = videoInfo(buf); kind = 'video';
        if (!info) return json(req, res, 415, { error: 'Videos need to be MP4 or MOV.' });
        if (info.seconds == null) return json(req, res, 415, { error: "Couldn't read how long that video is." });
        if (info.seconds > MAX_VIDEO_SECONDS) return json(req, res, 400, { error: 'Videos can be 5 seconds at most. Trim it and try again.' });
      } else {
        info = photoInfo(buf); kind = 'photo';
        if (!info) return json(req, res, 415, { error: 'That file is not a photo we can use.' });
      }
      const id = crypto.randomBytes(12).toString('base64url');
      try { fs.writeFileSync(path.join(mediaDir, id + '.' + info.ext), buf); }
      catch (e) { storageError = `Can't save photos to ${mediaDir} (${e.code || e.message}).`; return json(req, res, 507, { error: 'The server could not save that file. Tell the admin.' }); }
      db.prepare('INSERT INTO g_media (id, user_id, kind, ext, bytes, w, h, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, me.id, kind, info.ext, buf.length, info.w || null, info.h || null, Date.now());
      return json(req, res, 201, { id });
    }

    if (route === 'posts' && m === 'POST') {
      if (limited('gpost:' + me.id, 30, 864e5)) return json(req, res, 429, { error: "That's a lot of posts for one day. Try again tomorrow." });
      const b = await readBody(req, 2e4).catch(() => ({}));
      const ids = Array.isArray(b.media) ? [...new Set(b.media.map(String))].slice(0, MAX_ITEMS) : [];
      const caption = String(b.caption || '').trim().slice(0, 2200);
      const rows = ids.map((id) => db.prepare('SELECT * FROM g_media WHERE id = ? AND user_id = ? AND post_id IS NULL').get(id, me.id));
      if (!rows.length || rows.some((r) => !r)) return json(req, res, 400, { error: 'Add a photo or video first.' });
      const r = db.prepare('INSERT INTO g_posts (user_id, caption, created_at) VALUES (?, ?, ?)').run(me.id, caption, Date.now());
      const postId = Number(r.lastInsertRowid);
      rows.forEach((row, i) => db.prepare('UPDATE g_media SET post_id = ?, pos = ? WHERE id = ?').run(postId, i, row.id));
      return json(req, res, 201, shape([postFor(me, postId)], me, true)[0]);
    }

    const one = route.match(/^posts\/(\d+)(?:\/(like|comments|report))?$/);
    if (one) {
      const p = postFor(me, Number(one[1]));
      if (!p) return json(req, res, 404, { error: 'That post is gone, or only their friends can see it.' });
      const what = one[2];
      if (!what && m === 'GET') return json(req, res, 200, shape([p], me, true)[0]);
      if (!what && m === 'DELETE') {
        if (p.user_id !== me.id) return json(req, res, 403, { error: 'You can only delete your own posts.' });
        deletePost(p.id);
        return json(req, res, 200, { ok: true });
      }
      if (what === 'like' && m === 'POST') {
        const b = await readBody(req, 1e3).catch(() => ({}));
        if (b.on === false) db.prepare('DELETE FROM g_likes WHERE post_id = ? AND user_id = ?').run(p.id, me.id);
        else db.prepare('INSERT OR IGNORE INTO g_likes (post_id, user_id, created_at) VALUES (?, ?, ?)').run(p.id, me.id, Date.now());
        const n = db.prepare('SELECT COUNT(*) AS n FROM g_likes WHERE post_id = ?').get(p.id).n;
        return json(req, res, 200, { likes: n, liked: b.on !== false });
      }
      if (what === 'comments' && m === 'POST') {
        if (limited('gcomment:' + me.id, 10, 60e3) || limited('gcommentday:' + me.id, 300, 864e5)) return json(req, res, 429, { error: 'Slow down a little. Try again in a minute.' });
        const b = await readBody(req, 1e4).catch(() => ({}));
        const text = String(b.text || '').trim().slice(0, 1000);
        if (!text) return json(req, res, 400, { error: 'Write something first.' });
        db.prepare('INSERT INTO g_comments (post_id, user_id, text, created_at) VALUES (?, ?, ?, ?)').run(p.id, me.id, text, Date.now());
        return json(req, res, 201, shape([p], me, true)[0]);
      }
      if (what === 'report' && m === 'POST') {
        if (limited('greport:' + me.id, 10, 36e5)) return json(req, res, 429, { error: 'Too many reports. Try again later.' });
        const b = await readBody(req, 5e3).catch(() => ({}));
        if (!db.prepare('SELECT 1 FROM g_reports WHERE post_id = ? AND user_id = ? AND resolved = 0').get(p.id, me.id)) {
          db.prepare('INSERT INTO g_reports (post_id, user_id, reason, created_at) VALUES (?, ?, ?, ?)').run(p.id, me.id, String(b.reason || '').trim().slice(0, 500), Date.now());
        }
        return json(req, res, 200, { ok: true });
      }
    }
    const com = route.match(/^comments\/(\d+)$/);
    if (com && m === 'DELETE') {
      const c = db.prepare('SELECT c.*, p.user_id AS owner FROM g_comments c JOIN g_posts p ON p.id = c.post_id WHERE c.id = ?').get(Number(com[1]));
      if (!c || (c.user_id !== me.id && c.owner !== me.id)) return json(req, res, 404, { error: 'That comment is gone.' });
      db.prepare('DELETE FROM g_comments WHERE id = ?').run(c.id);
      return json(req, res, 200, { ok: true });
    }

    // ---- people and friends ----
    const prof = route.match(/^people\/([A-Za-z0-9-]+)$/);
    if (prof && m === 'GET') {
      const u = byCallsign(prof[1]);
      if (!u || u.banned) return json(req, res, 404, { error: 'No one goes by that callsign.' });
      const rel = relation(me, u);
      const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
      let posts = null, more = false;
      if (rel === 'me' || rel === 'friends') {
        const rows = db.prepare('SELECT p.*, u.callsign FROM g_posts p JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND p.id < ? ORDER BY p.id DESC LIMIT ?').all(u.id, before, PAGE * 2);
        posts = shape(rows, me); more = rows.length === PAGE * 2;
      }
      return json(req, res, 200, { callsign: u.callsign, relation: rel, posts, more });
    }
    if (route === 'people' && m === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 18);
      if (q.length < 2) return json(req, res, 200, []);
      const rows = db.prepare(`SELECT id, callsign FROM users WHERE banned = 0 AND id != ? AND callsign LIKE ? ESCAPE '\\'
        ORDER BY (callsign = ?) DESC, length(callsign), callsign LIMIT 20`).all(me.id, q.replace(/[%_\\]/g, '\\$&') + '%', q);
      return json(req, res, 200, rows.map((u) => ({ callsign: u.callsign, relation: relation(me, u) })));
    }
    if (route === 'friends' && m === 'GET') {
      const list = (sql) => db.prepare(sql).all(me.id).map((r) => r.callsign);
      return json(req, res, 200, {
        friends: list('SELECT u.callsign FROM g_friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? AND u.banned = 0 ORDER BY u.callsign'),
        incoming: list('SELECT u.callsign FROM g_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? AND u.banned = 0 ORDER BY r.created_at DESC'),
        sent: list('SELECT u.callsign FROM g_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = ? AND u.banned = 0 ORDER BY r.created_at DESC'),
      });
    }
    const fr = route.match(/^friends\/([A-Za-z0-9-]+)$/);
    if (fr && m === 'POST') {
      const u = byCallsign(fr[1]);
      if (!u || u.banned || u.id === me.id) return json(req, res, 404, { error: 'No one goes by that callsign.' });
      const b = await readBody(req, 1e3).catch(() => ({}));
      const rel = relation(me, u), now = Date.now();
      const befriend = () => {
        db.prepare('DELETE FROM g_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').run(me.id, u.id, u.id, me.id);
        db.prepare('INSERT OR IGNORE INTO g_friends (user_id, friend_id, created_at) VALUES (?, ?, ?), (?, ?, ?)').run(me.id, u.id, now, u.id, me.id, now);
      };
      if (b.action === 'request') {
        if (rel === 'incoming') befriend(); // they already asked: that's a yes from both
        else if (rel === 'none') {
          if (limited('greq:' + me.id, 50, 864e5)) return json(req, res, 429, { error: 'That is a lot of requests for one day.' });
          db.prepare('INSERT OR IGNORE INTO g_requests (from_id, to_id, created_at) VALUES (?, ?, ?)').run(me.id, u.id, now);
        }
      } else if (b.action === 'accept' && rel === 'incoming') befriend();
      else if (b.action === 'decline' || b.action === 'cancel') {
        db.prepare('DELETE FROM g_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').run(me.id, u.id, u.id, me.id);
      } else if (b.action === 'remove') {
        db.prepare('DELETE FROM g_friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(me.id, u.id, u.id, me.id);
      }
      return json(req, res, 200, { relation: relation(me, u) });
    }
    return json(req, res, 404, { error: 'Unknown request.' });
  }

  // ---------- admin API: /api/admin/graham/... ----------
  async function adminApi(req, res, route, m) {
    if (route === 'admin/graham' && m === 'GET') {
      checkStorage();
      const reports = db.prepare(`SELECT r.id, r.post_id, r.reason, r.created_at, ru.callsign AS reporter, pu.callsign AS author, p.caption, p.created_at AS posted_at
        FROM g_reports r JOIN g_posts p ON p.id = r.post_id JOIN users ru ON ru.id = r.user_id JOIN users pu ON pu.id = p.user_id
        WHERE r.resolved = 0 ORDER BY r.created_at DESC`).all();
      const media = db.prepare(`SELECT id, post_id, kind, ext FROM g_media WHERE post_id IN (SELECT post_id FROM g_reports WHERE resolved = 0) ORDER BY pos`).all();
      for (const r of reports) r.media = media.filter((x) => x.post_id === r.post_id).map((x) => ({ kind: x.kind, src: `/media/${x.id}.${x.ext}` }));
      const recent = db.prepare(`SELECT p.id, p.caption, p.created_at, u.callsign,
        (SELECT id || '.' || ext FROM g_media WHERE post_id = p.id ORDER BY pos LIMIT 1) AS first,
        (SELECT kind FROM g_media WHERE post_id = p.id ORDER BY pos LIMIT 1) AS kind
        FROM g_posts p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT 60`).all();
      const totals = db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM g_media WHERE post_id IS NOT NULL').get();
      const posts = db.prepare('SELECT COUNT(*) AS n FROM g_posts').get().n;
      let free = null, size = null;
      try { const s = fs.statfsSync(mediaDir); free = s.bavail * s.bsize; size = s.blocks * s.bsize; } catch (e) {}
      return json(req, res, 200, {
        reports, recent: recent.map((p) => ({ ...p, first: p.first ? '/media/' + p.first : null })),
        storage: { dir: mediaDir, ok: !storageError, error: storageError, posts, files: totals.files, bytes: totals.bytes, free, size },
      });
    }
    const del = route.match(/^admin\/graham\/posts\/(\d+)$/);
    if (del && m === 'DELETE') { deletePost(Number(del[1])); return json(req, res, 200, { ok: true }); }
    const rep = route.match(/^admin\/graham\/reports\/(\d+)$/);
    if (rep && m === 'POST') { db.prepare('UPDATE g_reports SET resolved = 1 WHERE id = ?').run(Number(rep[1])); return json(req, res, 200, { ok: true }); }
    return json(req, res, 404, { error: 'Unknown request.' });
  }

  // ---------- files: /media/<id>.<ext>, only for the poster's friends ----------
  const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime' };
  function serveMedia(req, res, name) {
    const mm = String(name).match(/^([A-Za-z0-9_-]{16})\.(jpg|png|webp|mp4|mov)$/);
    const row = mm && db.prepare('SELECT m.*, p.user_id AS owner FROM g_media m LEFT JOIN g_posts p ON p.id = m.post_id WHERE m.id = ? AND m.ext = ?').get(mm[1], mm[2]);
    if (!row) return send(req, res, 404, 'Not found', 'text/plain');
    const viewer = currentUser(req);
    const ok = isAdmin(req) || (viewer && (row.post_id == null ? row.user_id === viewer.id : canSee(viewer, row.owner)));
    if (!ok) return send(req, res, 404, 'Not found', 'text/plain');
    const file = fileOf(row);
    let st;
    try { st = fs.statSync(file); } catch (e) { return send(req, res, 404, 'Not found', 'text/plain'); }
    const headers = { 'Content-Type': MIME[row.ext], 'Cache-Control': 'private, max-age=31536000, immutable', 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
    // Phones ask for videos in pieces (Range requests); Safari won't play them otherwise.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  return { api, adminApi, serveMedia };
};
