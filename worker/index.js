// Basant on Cloudflare: the lobby API, game connections routed to one Durable Object per location,
// and the built client (dist/) served as static assets from the same address.
import { cleanName } from '../src/net/protocol.js';
import { LOCATIONS } from '../server/locations.js';
import { workerStore } from './store.js';

export { RoomDO } from './room-do.js';
export { LobbyDO } from './lobby-do.js';

const LOCATION_IDS = new Set(LOCATIONS.map((l) => l.id));

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
}

/** The game's own pages, plus any listed in ALLOWED_ORIGINS (e.g. a Vite dev server). */
function originAllowed(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return true; // not a browser page (browsers always send it with WebSockets and cross-site fetches)
  return origin === new URL(request.url).origin || allowedOrigins(env).includes(origin);
}

function json(request, env, status, body) {
  const origin = request.headers.get('origin');
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'origin' };
  if (origin && originAllowed(request, env)) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-headers'] = 'content-type';
  }
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

async function api(request, env, url) {
  if (request.method === 'OPTIONS') return json(request, env, 204);
  const store = await workerStore(env, { log: console.log });

  if (url.pathname === '/api/session' && request.method === 'POST') {
    const text = await request.text();
    if (text.length > 2048) return json(request, env, 400, { error: 'bad request' });
    const body = JSON.parse(text || '{}');
    return json(request, env, 200, await store.session(body?.token, cleanName(body?.name)));
  }
  if (url.pathname === '/api/health') return json(request, env, 200, { ok: true, storage: 'postgres', host: 'cloudflare' });
  if (url.pathname === '/api/locations') {
    const live = await env.LOBBY.get(env.LOBBY.idFromName('lobby')).rooms();
    return json(request, env, 200, LOCATIONS.map((l) => ({
      id: l.id, name: l.name, blurb: l.blurb, seats: 20, humans: 0, bots: 0, phase: 'idle', ...live[l.id],
    })).map(({ at, ...info }) => info));
  }
  if (url.pathname === '/api/leaderboard') {
    const period = url.searchParams.get('period') === 'all' ? 'all' : 'week';
    const loc = url.searchParams.get('location');
    return json(request, env, 200, await store.leaderboard({ period, location: LOCATION_IDS.has(loc) ? loc : null }));
  }
  return json(request, env, 404, { error: 'not found' });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/ws') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('expected a WebSocket', { status: 426 });
      if (!originAllowed(request, env)) return new Response('origin not allowed', { status: 401 });
      const location = url.searchParams.get('location');
      if (!LOCATION_IDS.has(location)) return new Response('unknown location', { status: 404 });
      const room = env.ROOMS.get(env.ROOMS.idFromName(location), { locationHint: env.LOCATION_HINT || 'apac' });
      const headers = new Headers(request.headers);
      headers.set('x-basant-location', location);
      return room.fetch(new Request(request, { headers }));
    }

    if (url.pathname.startsWith('/api/')) {
      try {
        return await api(request, env, url);
      } catch (err) {
        if (err instanceof SyntaxError) return json(request, env, 400, { error: 'bad request' });
        console.log(`api error: ${err.message}`); // e.g. the database is unreachable
        return json(request, env, 503, { error: 'unavailable' });
      }
    }

    return env.ASSETS.fetch(request);
  },
};
