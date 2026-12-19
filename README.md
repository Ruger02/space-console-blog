# Low Orbit Log

The live version of the space console blog: the console itself, a private
admin page ("Transmission Desk") for writing posts, visitor accounts
(callsign + password, or Google), the Off World forum, the mini-game
leaderboard, and a visitor graph on the scope.

## What's where

| Path | What it is |
| --- | --- |
| `site/index.html` | The console. Made from the design prototype by `tools/import-prototype.js`. |
| `site/live.js` | Everything the console needs from the server: accounts, forum, leaderboard, visitor graph. Hooks into the prototype through `window.__LIVE__`. |
| `admin/index.html` | The admin page, at `/admin`. |
| `graham/` | Da Graham, the photo feed app at `/graham/` (installable on phones). |
| `graham.js` | Da Graham's part of the server: friends, posts, likes, comments, reports, photo storage. |
| `server.js` | The server. No npm packages, just Node 24. |
| `Dockerfile` | Packs everything into one container. |
| `docker-compose.yml` | What ZimaOS installs: the blog plus a Cloudflare Tunnel. |
| `.github/workflows/docker.yml` | Builds the container on GitHub after each change to `main`. |

## Folding in a new design round

```
node tools/import-prototype.js path/to/space-console-blog.html
```

This copies the prototype and applies a few small patches: real posts instead
of placeholders, empty layers don't crash, and hook points where `live.js`
plugs in the forum, leaderboard and visitor graph. It also adds things that only
the live site has: the gold DA GRAHAM key next to the docking tubes, and a few
fixes (the mini-games' and the seabed's effect functions shared a name, which
froze games opened from the console). If a design change breaks a patch, the
script stops and says which. The server keeps the page in memory, so restart it
after an import.

## Run it locally

```
ADMIN_PASSWORD=something node server.js
```

Then open http://localhost:8080 and http://localhost:8080/admin.

## Settings (environment variables)

- `ADMIN_PASSWORD`: password for `/admin`. Required for the admin page.
- `GOOGLE_CLIENT_ID`: turns on "Continue with Google". Leave empty to hide it.
- `PORT` (8080), `DATA_DIR` (/data).
- `MEDIA_DIR`: where Da Graham keeps photos and videos (default `/data/media`). Point it at a volume on a big drive.
- `SITE_URL` (https://loworbitlog.com): used for the picture in link previews (`site/og.jpg`).

## Da Graham

A bare-bones photo feed for members, at `/graham/`. Same accounts as the site.
Posts are up to 4 photos or videos (videos 5 seconds max) plus a caption.
Friends are mutual requests, posts are friends-only, the feed is newest first.
No DMs, no alerts, no follower counts. People can report posts; reports and a
delete button for any post are on the admin page under "Da Graham".

Photos are shrunk to 1600px JPEG in the browser before upload, which also
strips location data. Files are only served to the poster's friends and the admin.

On phones, open `/graham/` and use Add to Home Screen. For Google sign-in inside
the installed app, Google needs `https://loworbitlog.com/graham/google` added as an
Authorized redirect URI on the OAuth client (the app can't use Google's pop-up).

## Data

Everything that must survive updates lives in `/data` inside the container
(`blog.db`, a SQLite file). Back up that one file and you've backed up the blog.

## API

- `GET /api/posts`: published posts
- `POST /api/hit`: counts one visitor per day (anonymous: a daily hash, no IPs stored)
- `GET /api/stats?days=30`: visitors per day, for the scope graph
- Accounts: `GET /api/account`, `POST /api/account/signup|login|logout|google`
- Forum: `GET /api/forum`, `POST /api/forum/threads`, `POST /api/forum/threads/:id/replies`
- Leaderboard: `GET /api/scores/:game`, `POST /api/scores`
- Admin only: `POST /api/login`, `GET/POST /api/posts`, `GET/PUT/DELETE /api/posts/:id`
