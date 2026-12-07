// Basant game server: lobby API, location rooms over WebSockets, leaderboards in SQLite.
// Run: node server/index.js   (env: DATABASE_URL, ALLOWED_ORIGINS, PORT, DB_PATH, ROUND_SECONDS, RESULTS_SECONDS; all optional)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { CONFIG } from '../src/sim/config.js';
import { SERVER_PORT, cleanName } from '../src/net/protocol.js';
import { openStore } from './store.js';
import { LocationRoom } from './room.js';
import { LOCATIONS } from './locations.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || SERVER_PORT;
const quiet = process.env.QUIET === '1';
const log = (...a) => { if (!quiet) console.log(new Date().toISOString().slice(11, 19), ...a); };

// Supabase/Postgres when DATABASE_URL is set (see .env.example), otherwise a local SQLite file.
let store;
try {
  store = await openStore({ databaseUrl: process.env.DATABASE_URL, sqlitePath: process.env.DB_PATH || join(root, 'data/basant.db'), log });
} catch (err) {
  console.error(`Could not open the database: ${err.message}`);
  if (process.env.DATABASE_URL) console.error('Check DATABASE_URL in .env (password filled in? special characters encoded, e.g. @ as %40?).');
  process.exit(1);
}
log(`storage: ${store.kind}`);
const rooms = new Map(
  LOCATIONS.map((loc) => [loc.id, new LocationRoom(loc, {
    store, log,
    roundSeconds: Number(process.env.ROUND_SECONDS) || CONFIG.roundSeconds,
    resultsSeconds: Number(process.env.RESULTS_SECONDS) || 10,
    countdownSeconds: Number(process.env.COUNTDOWN_SECONDS) || 5,
  })]),
);

// ---------------- HTTP: lobby API (+ the built client in production) ----------------
// Which web pages may use this server, e.g. "https://basant.example.com,https://www.basant.example.com".
// Unset (local dev): any page may. Browsers enforce this for the API; the WebSocket check is done here.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
const originAllowed = (origin) => !ALLOWED_ORIGINS.length || (!!origin && ALLOWED_ORIGINS.includes(origin));
if (ALLOWED_ORIGINS.length) log(`allowed origins: ${ALLOWED_ORIGINS.join(', ')}`);

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

function sendJson(res, status, body) {
  const origin = res.req?.headers.origin;
  res.writeHead(status, {
    'content-type': 'application/json',
    // The client is served from another address (Vite in dev, your website in production).
    'access-control-allow-origin': !ALLOWED_ORIGINS.length ? '*' : originAllowed(origin) ? origin : 'null',
    vary: 'origin',
    'access-control-allow-headers': 'content-type',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 2048) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') return sendJson(res, 204, {});

    if (url.pathname === '/api/session' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const name = cleanName(body.name);
      return sendJson(res, 200, await store.session(body.token, name));
    }
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, storage: store.kind });
    if (url.pathname === '/api/locations') {
      return sendJson(res, 200, [...rooms.values()].map((r) => r.info()));
    }
    if (url.pathname === '/api/leaderboard') {
      const period = url.searchParams.get('period') === 'all' ? 'all' : 'week';
      const loc = url.searchParams.get('location');
      const location = loc && rooms.has(loc) ? loc : null;
      return sendJson(res, 200, await store.leaderboard({ period, location }));
    }
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });

    // Static files from dist/ (after `npm run build`), for running everything from one port.
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    if (rel.includes('..')) return sendJson(res, 400, { error: 'bad path' });
    const file = join(root, 'dist', rel || 'index.html');
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found. In development, open the Vite dev server instead (npm run dev).');
    }
  } catch (err) {
    if (err instanceof SyntaxError || err.message === 'too large') return sendJson(res, 400, { error: 'bad request' });
    log(`api error: ${err.message}`); // e.g. the database is unreachable
    sendJson(res, 503, { error: 'unavailable' });
  }
});

// ---------------- WebSocket: one connection = one player in one location ----------------
const wss = new WebSocketServer({
  server,
  maxPayload: 4096,
  // Only your website's pages may open a game connection (stops other sites embedding the game).
  verifyClient: ({ origin }) => originAllowed(origin),
});
const connections = new Map(); // playerId -> { ws, room } (one seat per player across all locations)

wss.on('connection', (ws) => {
  let player = null;
  let room = null;
  const send = (msg) => {
    if (ws.readyState === ws.OPEN) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  };
  // The first message must be a hello carrying the player's token.
  const helloTimer = setTimeout(() => ws.close(4000, 'no hello'), 5000);

  let greeting = false; // a hello is being checked against the database

  ws.on('message', async (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (!player) {
      if (msg.t !== 'hello' || greeting) return;
      greeting = true;
      clearTimeout(helloTimer);
      let found;
      try { found = await store.playerByToken(msg.token); }
      catch (err) { log(`hello lookup failed: ${err.message}`); send({ t: 'error', reason: 'unavailable' }); ws.close(4005, 'unavailable'); return; }
      if (ws.readyState !== ws.OPEN) return; // left while we were looking them up
      if (!found) { send({ t: 'error', reason: 'auth' }); ws.close(4001, 'auth'); return; }
      const target = rooms.get(msg.location);
      if (!target) { send({ t: 'error', reason: 'location' }); ws.close(4002, 'location'); return; }
      // The same player opening a second tab: the newer tab takes over.
      const old = connections.get(found.id);
      if (old) {
        connections.delete(found.id);
        old.room.leave(found.id); // free the seat now; the old socket's close handler will find nothing to do
        old.ws.send(JSON.stringify({ t: 'error', reason: 'replaced' }));
        old.ws.close(4003, 'replaced');
      }
      if (!target.join(found, send)) { send({ t: 'error', reason: 'full' }); ws.close(4004, 'full'); return; }
      player = found;
      room = target;
      connections.set(found.id, { ws, room });
      return;
    }
    if (connections.get(player.id)?.ws !== ws) return; // replaced by a newer tab
    if (msg.t === 'i') {
      if (msg.b) room.inputBatch(player.id, msg.b);
      else room.input(player.id, msg.s, msg.k | 0, msg.st);
    }
    else if (msg.t === 'ping') send({ t: 'pong', c: msg.c });
  });

  ws.on('error', () => {}); // oversized or malformed frames: ws closes the socket; never crash the server

  ws.on('close', () => {
    clearTimeout(helloTimer);
    if (!player || connections.get(player.id)?.ws !== ws) return;
    connections.delete(player.id);
    room.leave(player.id);
  });
});

// ---------------- Fixed-step loop for every active room ----------------
let last = performance.now();
let acc = 0;
setInterval(() => {
  const now = performance.now();
  acc += Math.min(0.25, (now - last) / 1000);
  last = now;
  while (acc >= CONFIG.step) {
    for (const r of rooms.values()) r.update(CONFIG.step);
    acc -= CONFIG.step;
  }
}, 4);

server.listen(PORT, '0.0.0.0', () => log(`basant server on :${PORT} (${rooms.size} locations)`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await store.close().catch(() => {}); process.exit(0); });
