# Basant

Rooftop kite fighting in three.js. You vs 5 bots, 3 kites per 5-minute round.

```bash
npm install
npm run dev        # http://localhost:5173 (also on your LAN IP for phone testing)
npm run sim -- 5   # headless all-bot balance check
```

Add `?round=60` to the URL for a 60-second round while testing.

## Controls

| Action | Desktop | Phone |
| --- | --- | --- |
| Pull (reels line in) | Space / W / left mouse | PULL button |
| Steer while pulling | A / D | Left joystick |
| Release (line out) | Shift / S / right mouse | RELEASE button |

## Layout

- `src/sim/` — pure game simulation, no three.js or DOM (ready to move to the server)
  - `config.js` — every tuning number
  - `world.js` — flight, pech (line cutting), looting, scoring, rounds
  - `bot.js` — bot pilots (use the same inputs as a player)
- `src/render/` — three.js city, kites, lines, sparks
- `src/input.js`, `src/hud.js`, `src/audio.js` — controls, overlay UI, synthesised sound
- `scripts/simulate.mjs` — runs rounds of bots and prints stats

The sim runs in a 2D "sky plane" (x = sideways, y = up/away); the renderer tilts that plane 50° back over the city.

## Multiplayer

Two processes in development:

```bash
npm run server   # game server on :2567 (lobby API, WebSocket rooms, Supabase or local SQLite)
npm run dev      # the client on :5173 (also reachable from a phone on the same Wi-Fi)
```

Production: `npm run build`, then `node server/index.js` serves the built client and the game on one port.

- **Locations** (`server/locations.js`: Lahore, Karachi, Rawalpindi, Islamabad F-9 Park, Peshawar, Multan; looks in `src/render/themes.js`) are rooms of up to 20 kites. Bots top a room up to 6 kites and give
  their seats to people as they arrive. Rounds repeat on their own: countdown, 5 minutes, results, next round.
- **Server-authoritative**: the server runs the same `src/sim` at 60 Hz and sends snapshots at 20 Hz.
  Clients only send inputs. Your own kite is predicted with the real physics (`stepKite`) and reconciled by
  replaying unacknowledged inputs; other kites are interpolated 100 ms behind.
- **Identity**: a nickname plus a random token kept in the browser (stored hashed on the server).
  Opening the game in a second tab moves you there. A player whose inputs stop for 1 s flies hands-off.
- **Leaderboards**: each finished round adds a row per human; the lobby shows this week / all time, per location.
- **Database**: Supabase (Postgres) when `DATABASE_URL` is set in `.env` (see `.env.example`), otherwise a local
  SQLite file in `data/`. Tables live in a `basant` schema with row-level security on, so Supabase's public API can't
  reach them; only the game server writes scores. `npm run db:copy-sqlite` copies local players and rounds into Supabase.

Dev URL options: `?guest=2` (a separate identity for this tab, to play yourself in two tabs),
`?lag=120` (adds 120 ms round trip to test prediction), `?server=http://host:port`.
Server env: `DATABASE_URL`, `DATABASE_SSL_CA`, `PORT`, `DB_PATH`, `ROUND_SECONDS`, `RESULTS_SECONDS`, `COUNTDOWN_SECONDS`.

`npm run nettest` starts a throwaway server and checks the multiplayer flow with headless clients;
`npm run nettest:pg` does the same against a throwaway Postgres (PGlite).

## Deploying (free)

- **Game server** on Render's free plan (Singapore). It sleeps after ~15 minutes without players; the lobby shows
  "Waking up the game server…" while the first visitor wakes it (up to a minute).
- **Client** (static files) on any web host, e.g. a Hostinger web plan. Hostinger web plans can't run the game
  server itself: they don't accept incoming WebSocket connections.
- **Database** on Supabase.

### 1. Game server on Render
1. Render dashboard -> **New -> Blueprint** -> connect this GitHub repo. It reads `render.yaml`.
2. Fill in `DATABASE_URL` (the Supabase session pooler URL from your `.env`) and `ALLOWED_ORIGINS`
   (your site's address, e.g. `https://basant.example.com`; add `https://www.` too if you use it).
3. Deploy, then open `https://<your-service>.onrender.com/api/health`: it should show `"storage":"postgres"`.

### 2. Client on Hostinger
1. Build it pointing at the Render server (the address is baked into the files):
   ```bash
   VITE_SERVER_URL=https://<your-service>.onrender.com npm run build
   ```
2. In hPanel, open the website's **File Manager** and upload the **contents** of `dist/` into its `public_html`
   folder (or a subdomain's folder, e.g. for `basant.example.com`).
3. Open the site: the lobby should list the six cities (after the server wakes up).

To update later: push to GitHub (Render redeploys the server by itself), and rebuild + re-upload `dist/` for client changes.
