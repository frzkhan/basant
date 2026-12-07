// Players and leaderboards in Postgres (Supabase in production).
//
// Security: the tables live in their own `basant` schema with row-level security on and no policies,
// and Supabase's public roles (anon, authenticated) get no access. So Supabase's auto-generated web API
// can't read or write them; only this server, connecting with the database password, can.
//
// Runs both in Node (server/index.js, a connection pool) and in the Cloudflare Worker (worker/, a fresh
// connection per query, which is how Workers and Hyperdrive expect it). So no node:fs or process.env here.
import pg from 'pg';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { weekStart } from './week.js';

const hashToken = (t) => createHash('sha256').update(t).digest('hex');
const validToken = (t) => typeof t === 'string' && t.length >= 32 && t.length <= 128;

export const SCHEMA = `
CREATE SCHEMA IF NOT EXISTS basant;

CREATE TABLE IF NOT EXISTS basant.players (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS basant.rounds (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  player_id uuid NOT NULL REFERENCES basant.players(id) ON DELETE CASCADE,
  location text NOT NULL,
  points integer NOT NULL,
  cuts integer NOT NULL,
  won boolean NOT NULL,
  ts timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rounds_ts ON basant.rounds (ts);
CREATE INDEX IF NOT EXISTS rounds_loc_ts ON basant.rounds (location, ts);
CREATE INDEX IF NOT EXISTS rounds_player ON basant.rounds (player_id);

ALTER TABLE basant.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE basant.rounds ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  -- Supabase's API roles: make sure they can't touch the game's tables.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA basant FROM anon, authenticated;
    REVOKE ALL ON SCHEMA basant FROM anon, authenticated;
  END IF;
END $$;
`;

const isLocal = (url) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(url).hostname);

/**
 * Supabase signs its database certificates with its own CA. With `ca` (the PEM text of that certificate,
 * from Database settings -> SSL) the server's identity is verified; without it the connection is still
 * encrypted but not verified.
 */
export function sslOptions(url, ca) {
  if (isLocal(url)) return false;
  return ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false };
}

/**
 * @param {string} url
 * @param {{ log?: Function, ca?: string, perQuery?: boolean, setupSchema?: boolean, ssl?: any }} opts
 *   perQuery: open a connection for each query and close it after (Cloudflare Workers).
 *   serialize: with perQuery, run one query at a time (a Durable Object: stays under Workers' 6 open connections).
 *   setupSchema: create the tables if they're missing (Node does this at startup; the Worker doesn't).
 */
export async function openPostgresStore(url, { log = () => {}, ca, perQuery = false, serialize = false, setupSchema = true, ssl } = {}) {
  ssl ??= sslOptions(url, ca);
  let pool;
  if (perQuery) {
    let chain = Promise.resolve();
    const run = async (sql, params) => {
      const client = new pg.Client({ connectionString: url, ssl });
      let done = false; // closing the connection after the query is normal, not an error
      client.on('error', (err) => { if (!done) log(`database connection error: ${err.message}`); });
      await client.connect();
      try { return await client.query(sql, params); } finally { done = true; client.end().catch(() => {}); }
    };
    pool = {
      query: (sql, params) => {
        if (!serialize) return run(sql, params);
        const p = chain.then(() => run(sql, params));
        chain = p.catch(() => {});
        return p;
      },
      end: async () => {},
    };
  } else {
    pool = new pg.Pool({ connectionString: url, ssl, max: 5, idleTimeoutMillis: 30000 });
    pool.on('error', (err) => log(`database connection error: ${err.message}`)); // never crash the game
    if (!ca && ssl) log('database: encrypted, certificate not verified (set DATABASE_SSL_CA to verify)');
  }
  if (setupSchema) await pool.query(SCHEMA);

  return {
    kind: 'postgres',
    pool,

    /** Find the player behind a browser token, or make a new one. The token is only stored hashed. */
    async session(token, name) {
      if (validToken(token)) {
        const { rows } = await pool.query(
          `UPDATE basant.players SET last_seen = now(), name = COALESCE(NULLIF($2, ''), name)
           WHERE token_hash = $1 RETURNING id, name`,
          [hashToken(token), name || ''],
        );
        if (rows[0]) return { token, id: rows[0].id, name: rows[0].name };
      }
      const fresh = randomBytes(24).toString('base64url');
      const id = randomUUID();
      await pool.query('INSERT INTO basant.players (id, token_hash, name) VALUES ($1, $2, $3)', [id, hashToken(fresh), name || 'Flier']);
      return { token: fresh, id, name: name || 'Flier' };
    },

    async playerByToken(token) {
      if (!validToken(token)) return null;
      const { rows } = await pool.query('SELECT id, name FROM basant.players WHERE token_hash = $1', [hashToken(token)]);
      return rows[0] || null;
    },

    /** One row per human per finished round, written in a single statement. */
    async recordRound(location, rows) {
      if (!rows.length) return;
      await pool.query(
        `INSERT INTO basant.rounds (player_id, location, points, cuts, won)
         SELECT p, $1, pts, c, w FROM unnest($2::uuid[], $3::int[], $4::int[], $5::bool[]) AS t(p, pts, c, w)`,
        [location, rows.map((r) => r.playerId), rows.map((r) => r.points), rows.map((r) => r.cuts), rows.map((r) => !!r.won)],
      );
    },

    async leaderboard({ period = 'week', location = null, limit = 20 } = {}) {
      const since = new Date(period === 'week' ? weekStart() : 0);
      const { rows } = await pool.query(
        `SELECT p.name, SUM(r.points)::int AS points, SUM(r.cuts)::int AS cuts,
                SUM(r.won::int)::int AS wins, COUNT(*)::int AS rounds
         FROM basant.rounds r JOIN basant.players p ON p.id = r.player_id
         WHERE r.ts >= $1 AND ($2::text IS NULL OR r.location = $2)
         GROUP BY r.player_id, p.name
         ORDER BY points DESC, wins DESC
         LIMIT $3`,
        [since, location, limit],
      );
      return rows;
    },

    async close() { await pool.end(); },
  };
}
