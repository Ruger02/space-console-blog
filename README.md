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
plugs in the forum, leaderboard and visitor graph. If a design change breaks a patch, the script stops and says which.

## Run it locally

```
ADMIN_PASSWORD=something node server.js
```

Then open http://localhost:8080 and http://localhost:8080/admin.

## Settings (environment variables)

- `ADMIN_PASSWORD`: password for `/admin`. Required for the admin page.
- `GOOGLE_CLIENT_ID`: turns on "Continue with Google". Leave empty to hide it.
- `PORT` (8080), `DATA_DIR` (/data).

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
