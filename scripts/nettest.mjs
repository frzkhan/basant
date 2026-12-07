// Headless multiplayer test: starts a server, connects real clients (the same NetClient the browser uses),
// and checks joining, snapshots, prediction, round cycling, leaderboards, tab takeover, full rooms and stale input.
// Run: npm run nettest        (SQLite)
//      npm run nettest:pg     (real Postgres, in-process via PGlite: same SQL the server runs on Supabase)
//      npm run nettest:cf     (the Cloudflare Worker + Durable Objects under `wrangler dev`, on PGlite)
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NetClient } from '../src/net/client.js';
import { CONFIG } from '../src/sim/config.js';

const PORT = 2600 + Math.floor(Math.random() * 300);
const HTTP = `http://127.0.0.1:${PORT}`;
const WS = `ws://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'basant-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
};

// --pg: run a throwaway Postgres (PGlite, real Postgres compiled to WebAssembly) and point the server at it.
const useWorker = process.argv.includes('--worker');
const usePg = useWorker || process.argv.includes('--pg');
let pgServer = null, pgUrl = '';
if (usePg) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const pgPort = PORT + 1000;
  pgServer = new PGLiteSocketServer({ db: await PGlite.create(), port: pgPort, host: '127.0.0.1' });
  await pgServer.start();
  pgUrl = `postgresql://postgres:postgres@127.0.0.1:${pgPort}/postgres`;
  console.log('using Postgres (PGlite)');
}

const testVars = { ROUND_SECONDS: '12', RESULTS_SECONDS: '2', COUNTDOWN_SECONDS: '2', QUIET: '1' };
let server;
if (useWorker) {
  if (!existsSync('dist/index.html')) execFileSync('npx', ['vite', 'build'], { stdio: 'ignore' });
  console.log('using the Cloudflare Worker (wrangler dev)');
  // The Worker expects the tables to exist (npm run db:setup does this for Supabase).
  const { SCHEMA } = await import('../server/store-postgres.js');
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: pgUrl });
  await c.connect();
  await c.query(SCHEMA);
  await c.end();
  // DATABASE_URL is passed explicitly, and wrangler is told not to read .env, so the test never reaches Supabase.
  const vars = Object.entries({ ...testVars, DATABASE_URL: pgUrl }).flatMap(([k, v]) => ['--var', `${k}:${v}`]);
  server = spawn(join('node_modules', '.bin', 'wrangler'), ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', join(dir, 'wrangler'), '--log-level', 'error', ...vars], {
    // The Hyperdrive binding is pointed at the test database too.
    env: { ...process.env, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: pgUrl },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
} else {
  server = spawn(process.execPath, ['server/index.js'], {
    // DATABASE_URL is always set explicitly so a test never touches a real database from your shell.
    env: { ...process.env, ...testVars, DATABASE_URL: pgUrl, DATABASE_SSL_CA: '', PORT: String(PORT), DB_PATH: join(dir, 'test.db') },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}
const stop = () => { server.kill(); pgServer?.stop(); rmSync(dir, { recursive: true, force: true }); };
process.on('exit', stop);

async function waitForServer() {
  for (let i = 0; i < 400; i++) {
    try { if ((await fetch(`${HTTP}/api/health`)).ok) return; } catch { await sleep(100); }
  }
  throw new Error('server did not start');
}

async function session(name, token) {
  const r = await fetch(`${HTTP}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, token }) });
  return r.json();
}

// Drive clients at 60 Hz like a browser would.
function drive(clients, policy) {
  let step = 0;
  const t0 = performance.now();
  const timer = setInterval(() => {
    const target = Math.floor((performance.now() - t0) / 1000 / CONFIG.step);
    while (step < target) {
      step++;
      for (const c of clients) if (!c.paused) c.stepLocal(policy(c, step));
    }
  }, 5);
  return () => clearInterval(timer);
}

// A fidgety human: pulls in bursts and steers back and forth.
const fidget = (c, n) => ({ tug: Math.sin(n / 37 + c.seq % 7) > 0.2, release: Math.sin(n / 53) < -0.85, steer: Math.sin(n / 29) * 0.8 });

await waitForServer();

// ---- Identity and names ----
const sa = await session('Asha');
const sb = await session('<img src=x onerror=alert(1)>');
check(sa.token && sa.id && sa.name === 'Asha', 'session creates a player with a token');
if (useWorker) {
  // Prove the Worker is writing to the test database before going any further.
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: pgUrl });
  await c.connect();
  const { rows } = await c.query('SELECT name FROM basant.players WHERE id = $1', [sa.id]);
  await c.end();
  if (rows[0]?.name !== 'Asha') { console.log('FAIL  the Worker is not using the test database: stopping'); stop(); process.exit(1); }
  check(true, 'the Worker writes to the test database');
}
check(!/[<>=()]/.test(sb.name), 'nicknames are cleaned', JSON.stringify(sb.name));
const again = await session('Asha K', sa.token);
check(again.id === sa.id && again.name === 'Asha K', 'same token returns the same player and renames');

// ---- Join a location ----
const A = new NetClient({ url: WS, token: sa.token, location: 'lahore' });
const B = new NetClient({ url: WS, token: sb.token, location: 'lahore', lag: 120 });
await A.connect();
await B.connect();
const eventsA = [];
A.onEvents = (e) => eventsA.push(...e);
check(A.id === sa.id, 'welcome carries your player id');
await sleep(300);
const humans = [...A.roster.values()].filter((p) => !p.isBot).length;
check(A.roster.size === 6 && humans === 2, 'bots top the room up to 6 kites', `${A.roster.size} kites, ${humans} humans`);
const seats = [...A.roster.values()].map((p) => p.seat);
check(new Set(seats).size === seats.length, 'every kite has its own seat', seats.join(','));
const locs = await (await fetch(`${HTTP}/api/locations`)).json();
check(locs.find((l) => l.id === 'lahore').humans === 2, 'lobby shows live seat counts');

// ---- Play: snapshots, acks, prediction ----
const stopDrive = drive([A, B], fidget);
const s0 = A.stats.snaps;
await sleep(2000);
const rate = (A.stats.snaps - s0) / 2;
check(rate > 17 && rate < 23, 'snapshots arrive at ~20 Hz', `${rate.toFixed(1)}/s`);
await sleep(5000); // into the round
check(A.latest.phase === 'playing', 'round is playing', A.latest.phase);
check(A.latest.ack > 0 && A.seq - A.latest.ack < 20, 'server acks inputs promptly', `seq ${A.seq}, ack ${A.latest.ack}`);
check(B.pending.length < 40, 'lagged client keeps a short replay buffer', `${B.pending.length} pending`);
const vA = A.view(), meA = vA.players.find((p) => p.id === A.id);
const vB = B.view(), aSeenByB = vB.players.find((p) => p.id === A.id);
check(!!meA && !!aSeenByB, 'both clients see each other');
console.log(`      prediction error  A (no lag): last ${A.stats.lastError.toFixed(2)} m, max ${A.stats.maxError.toFixed(2)} m | B (120 ms): last ${B.stats.lastError.toFixed(2)} m, max ${B.stats.maxError.toFixed(2)} m`);
check(A.stats.maxError < 3, 'prediction stays close to the server (no lag)');
check(B.stats.maxError < 6, 'prediction stays close to the server (120 ms lag)');

// ---- Round end -> results -> next round ----
const round1 = A.latest.round;
for (let i = 0; i < 160 && A.latest.round === round1; i++) await sleep(100);
check(eventsA.some((e) => e.type === 'roundEnd'), 'round ends with results');
check(A.latest.round === round1 + 1, 'next round starts by itself', `round ${A.latest.round}`);
const board = await (await fetch(`${HTTP}/api/leaderboard?period=week`)).json();
check(board.length === 2 && board.every((r) => r.rounds >= 1), 'leaderboard has a row per human', JSON.stringify(board.map((r) => [r.name, r.points])));
const locBoard = await (await fetch(`${HTTP}/api/leaderboard?period=all&location=karachi`)).json();
check(locBoard.length === 0, 'per-location leaderboard filters');

// ---- Stale input: a hidden tab stops sending; its kite must not keep pulling ----
for (let i = 0; i < 100 && !(A.latest.phase === 'playing' && A.latest.players.get(A.id)?.alive); i++) await sleep(100);
stopDrive();
const holdTug = drive([A, B], (c) => (c === A ? { tug: true, release: false, steer: 0 } : fidget(c, 0)));
await sleep(400);
const tugging = A.latest.players.get(A.id)?.input.tug;
A.paused = true;
await sleep(1600);
const stillTugging = A.latest.players.get(A.id)?.input.tug;
check(tugging === true && stillTugging === false, 'stale input goes hands-off after ~1 s', `${tugging} -> ${stillTugging}`);
A.paused = false;
holdTug();

// ---- Same player in a second tab takes over ----
let closedReason = null;
A.onClose = (r) => (closedReason = r);
const A2 = new NetClient({ url: WS, token: sa.token, location: 'lahore' });
await A2.connect();
await sleep(400);
check(closedReason === 'replaced', 'a second tab replaces the first', closedReason);
check([...A2.roster.values()].filter((p) => p.id === sa.id).length === 1 && A2.roster.size === 6, 'and the player still has exactly one kite', `${A2.roster.size} kites`);

// ---- ...and joining another location leaves the first one ----
let closed2 = null;
A2.onClose = (r) => (closed2 = r);
const A3 = new NetClient({ url: WS, token: sa.token, location: 'karachi' });
await A3.connect();
await sleep(600);
const lahoreNow = (await (await fetch(`${HTTP}/api/locations`)).json()).find((l) => l.id === 'lahore');
check(closed2 === 'replaced' && lahoreNow.humans === 1, 'joining another location frees the first seat', `${closed2}, lahore ${lahoreNow.humans} humans`);
A3.close();

// ---- Bad tokens and full rooms ----
const bad = await new NetClient({ url: WS, token: 'x'.repeat(40), location: 'multan' }).connect().then(() => 'joined', (e) => e.message);
check(bad === 'auth', 'unknown tokens are refused', bad);
const crowd = [];
for (let i = 0; i < 20; i++) {
  const s = await session(`Flier ${i}`);
  crowd.push(await new NetClient({ url: WS, token: s.token, location: 'multan' }).connect());
}
await sleep(300);
check(crowd[0].roster.size === 20 && [...crowd[0].roster.values()].every((p) => !p.isBot), '20 humans fill a location and the bots leave', `${crowd[0].roster.size} kites`);
const extra = await session('Late');
const full = await new NetClient({ url: WS, token: extra.token, location: 'multan' }).connect().then(() => 'joined', (e) => e.message);
check(full === 'full', 'the 21st flier is turned away', full);
crowd.slice(0, 18).forEach((c) => c.close());
await sleep(400);
check(crowd[19].roster.size === 6, 'bots come back when people leave', `${crowd[19].roster.size} kites`);

// ---- Junk from a hostile client must not take the server down ----
for (const junk of ['null', '42', '"x"', '{"t":"hello","token":null}', 'x'.repeat(5000)]) {
  const ws = new WebSocket(`${WS}/ws?location=islamabad`);
  await new Promise((r) => { ws.onopen = () => { ws.send(junk); ws.send('null'); setTimeout(r, 100); }; ws.onerror = r; });
  ws.close();
}
const raw = new WebSocket(`${WS}/ws?location=islamabad`);
await new Promise((r) => (raw.onopen = r));
raw.send(JSON.stringify({ t: 'hello', token: sb.token, location: 'islamabad' }));
await sleep(200);
for (const junk of ['null', '[]', '{"t":"i","s":"x","k":{},"st":"nan"}', '{"t":"i","s":1e99,"k":-1,"st":1e9}']) raw.send(junk);
await sleep(300);
const alive = await fetch(`${HTTP}/api/locations`).then((r) => r.ok, () => false);
check(alive, 'server survives junk and oversized messages');
raw.close();

if (usePg) {
  // PGlite serves one connection at a time: stop the game server so the test can look inside.
  [A2, B, ...crowd].forEach((c) => c.close());
  server.kill();
  await sleep(800);
  const pg = (await import('pg')).default;
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  const { rows } = await client.query(`SELECT relname, relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'basant' AND relkind = 'r' ORDER BY relname`);
  check(rows.length === 2 && rows.every((r) => r.relrowsecurity), 'Postgres tables have row-level security on', rows.map((r) => `${r.relname}:${r.relrowsecurity}`).join(' '));
  const { rows: [t] } = await client.query('SELECT count(*)::int AS players, (SELECT count(*)::int FROM basant.rounds) AS rounds FROM basant.players');
  check(t.players === 23 && t.rounds >= 2, 'players and rounds are stored in Postgres', `${t.players} players, ${t.rounds} rounds`);
  await client.end();
}

[A2, B, ...crowd].forEach((c) => c.close());
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
stop();
process.exit(failures ? 1 : 0);
