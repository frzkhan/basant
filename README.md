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
  Opening the game in a second tab, or joining another location, moves you there (one seat per player). A player whose inputs stop for 1 s flies hands-off.
- **Leaderboards**: each finished round adds a row per human; the lobby shows this week / all time, per location.
- **Database**: Supabase (Postgres) when `DATABASE_URL` is set in `.env` (see `.env.example`), otherwise a local
  SQLite file in `data/`. Tables live in a `basant` schema with row-level security on, so Supabase's public API can't
  reach them; only the game server writes scores. `npm run db:copy-sqlite` copies local players and rounds into Supabase.

Dev URL options: `?guest=2` (a separate identity for this tab, to play yourself in two tabs),
`?lag=120` (adds 120 ms round trip to test prediction), `?server=http://host:port`.
Server env: `DATABASE_URL`, `DATABASE_SSL_CA`, `PORT`, `DB_PATH`, `ROUND_SECONDS`, `RESULTS_SECONDS`, `COUNTDOWN_SECONDS`.

`npm run nettest` starts a throwaway server and checks the multiplayer flow with headless clients;
`npm run nettest:pg` does the same against a throwaway Postgres (PGlite).

## Deploying on Cloudflare (free, recommended)

Everything runs on Cloudflare's free Workers plan, from one address (e.g. `https://basant.<you>.workers.dev`):

- the **client** is served as static files;
- the **lobby API** runs in a Worker (`worker/index.js`);
- each **location** is a Durable Object (`worker/room-do.js`): one small always-on server per city, created on
  demand near Pakistan, running the same room code as the Node server (`server/room.js`);
- the **database** stays on Supabase, reached through Cloudflare Hyperdrive (the password is stored in
  Cloudflare, not in this repo).

No sleeping and no "waking up" wait.

**Free plan limits** (reset daily at 00:00 UTC, 5 am in Pakistan):

| Limit | Roughly |
|---|---|
| Durable Object time | ~28 room-hours a day (a room only runs while someone is in it) |
| Requests | 100,000 a day; game inputs are batched, so ~27 player-hours a day |

Past a limit, joining fails until the reset. The Workers Paid plan ($5/month) lifts them if it ever gets that
popular. To save the free allowance:

- a room pauses when nobody has sent anything for 5 seconds;
- players idle for 3 minutes go back to the lobby;
- the lobby refreshes every 10 seconds, only while it's on screen.

### One-time setup
1. Make sure the tables exist in Supabase (safe to re-run): `npm run db:setup`
2. Log in to Cloudflare (opens the browser; a free account is enough): `npx wrangler login`
3. Create the database link: Cloudflare dashboard -> **Storage & Databases -> Hyperdrive -> Create**.
   - Paste the Supabase **session pooler** connection string, the same one as in your `.env`, password included.
     Typing it in the dashboard keeps it out of your shell history.
   - Copy the Hyperdrive **ID** it shows.
4. In `wrangler.jsonc`, uncomment the `"hyperdrive"` line and paste that ID. The ID isn't secret.

### Deploy (and every update after)
```bash
npm run cf:deploy
```
It builds the client and uploads everything, then prints your address. Open `<address>/api/health`: it should say
`"host":"cloudflare"`.

**Your own domain:**
- Add it in the dashboard under Workers -> basant -> Settings -> Domains & Routes. The domain must use
  Cloudflare's DNS. For a Hostinger domain, switch its nameservers to Cloudflare's.
- Or keep using the free `workers.dev` address.

### Testing the Cloudflare version locally
`npm run nettest:cf` runs the whole headless test suite against the Worker under `wrangler dev`, on a throwaway
Postgres (PGlite). It never reads `.env`, so it never touches Supabase.

## Deploying on Render (alternative)

The Node server (`server/index.js`) also deploys to Render's free plan via `render.yaml`. Its drawbacks:

- it sleeps after ~15 minutes without players;
- the first visitor then waits up to a minute; the lobby shows "Waking up the game server…".

The client can be served by the same server, or uploaded to any static host (e.g. Hostinger).

1. Render dashboard -> **New -> Blueprint** -> connect this GitHub repo.
2. Fill in `DATABASE_URL` (the Supabase session pooler URL from your `.env`) and `ALLOWED_ORIGINS` (your site's
   address).
3. Optional, to serve the client from another host:
   - build it with the server's address baked in: `VITE_SERVER_URL=https://<your-service>.onrender.com npm run build`;
   - upload the contents of `dist/` to the host, e.g. Hostinger's `public_html`.
