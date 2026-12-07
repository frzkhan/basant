// One-off: copy players and rounds from the local SQLite file into Postgres/Supabase.
// Run: npm run db:copy-sqlite   (reads DATABASE_URL from .env; SQLite path from DB_PATH or data/basant.db)
// Safe to re-run: players already there are skipped, and rounds are only copied into an empty table.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPostgresStore } from '../server/store-postgres.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sqlitePath = process.env.DB_PATH || join(root, 'data/basant.db');
if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL in .env first (see .env.example).'); process.exit(1); }
if (!existsSync(sqlitePath)) { console.error(`No SQLite file at ${sqlitePath}`); process.exit(1); }

const lite = new DatabaseSync(sqlitePath, { readOnly: true });
const players = lite.prepare('SELECT id, token_hash, name, created_at, last_seen FROM players').all();
const rounds = lite.prepare('SELECT player_id, location, points, cuts, won, ts FROM rounds ORDER BY id').all();

const store = await openPostgresStore(process.env.DATABASE_URL, {
  log: console.log, ca: process.env.DATABASE_SSL_CA ? readFileSync(process.env.DATABASE_SSL_CA, 'utf8') : undefined,
});
const db = await store.pool.connect();
try {
  await db.query('BEGIN');
  let added = 0;
  for (const p of players) {
    const r = await db.query(
      `INSERT INTO basant.players (id, token_hash, name, created_at, last_seen)
       VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), to_timestamp($5 / 1000.0)) ON CONFLICT DO NOTHING`,
      [p.id, p.token_hash, p.name, p.created_at, p.last_seen],
    );
    added += r.rowCount;
  }
  const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM basant.rounds');
  let copiedRounds = 0;
  if (n === 0) {
    for (const r of rounds) {
      await db.query(
        'INSERT INTO basant.rounds (player_id, location, points, cuts, won, ts) VALUES ($1, $2, $3, $4, $5, to_timestamp($6 / 1000.0))',
        [r.player_id, r.location, r.points, r.cuts, !!r.won, r.ts],
      );
      copiedRounds++;
    }
  }
  await db.query('COMMIT');
  console.log(`players: ${added} copied (${players.length - added} already there)`);
  console.log(n === 0 ? `rounds: ${copiedRounds} copied` : `rounds: skipped, Postgres already has ${n}`);
} catch (err) {
  await db.query('ROLLBACK');
  console.error(`Nothing was copied: ${err.message}`);
  process.exitCode = 1;
} finally {
  db.release();
  await store.close();
}
