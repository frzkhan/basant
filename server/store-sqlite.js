// Players and leaderboards in SQLite (node:sqlite, built into Node 22.5+).
// Used for local development and tests when no DATABASE_URL is set. Same async interface as store-postgres.js.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const hashToken = (t) => createHash('sha256').update(t).digest('hex');

export function openSqliteStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rounds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      player_id TEXT NOT NULL REFERENCES players(id),
      location TEXT NOT NULL,
      points INTEGER NOT NULL,
      cuts INTEGER NOT NULL,
      won INTEGER NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rounds_ts ON rounds(ts);
    CREATE INDEX IF NOT EXISTS rounds_loc_ts ON rounds(location, ts);
  `);

  const q = {
    byToken: db.prepare('SELECT id, name FROM players WHERE token_hash = ?'),
    insert: db.prepare('INSERT INTO players (id, token_hash, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?)'),
    rename: db.prepare('UPDATE players SET name = ?, last_seen = ? WHERE id = ?'),
    touch: db.prepare('UPDATE players SET last_seen = ? WHERE id = ?'),
    round: db.prepare('INSERT INTO rounds (player_id, location, points, cuts, won, ts) VALUES (?, ?, ?, ?, ?, ?)'),
    board: db.prepare(`
      SELECT p.name AS name, SUM(r.points) AS points, SUM(r.cuts) AS cuts, SUM(r.won) AS wins, COUNT(*) AS rounds
      FROM rounds r JOIN players p ON p.id = r.player_id
      WHERE r.ts >= ? AND (? IS NULL OR r.location = ?)
      GROUP BY r.player_id
      ORDER BY points DESC, wins DESC
      LIMIT ?`),
  };

  return {
    kind: 'sqlite',
    /** Find the player behind a browser token, or make a new one. The token is only stored hashed. */
    async session(token, name) {
      const now = Date.now();
      if (typeof token === 'string' && token.length >= 32 && token.length <= 128) {
        const found = q.byToken.get(hashToken(token));
        if (found) {
          if (name && name !== found.name) q.rename.run(name, now, found.id);
          else q.touch.run(now, found.id);
          return { token, id: found.id, name: name || found.name };
        }
      }
      const fresh = randomBytes(24).toString('base64url');
      const id = randomUUID();
      q.insert.run(id, hashToken(fresh), name || 'Flier', now, now);
      return { token: fresh, id, name: name || 'Flier' };
    },

    async playerByToken(token) {
      if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
      return q.byToken.get(hashToken(token)) || null;
    },

    /** One row per human per finished round. */
    async recordRound(location, rows) {
      const ts = Date.now();
      db.exec('BEGIN');
      try {
        for (const r of rows) q.round.run(r.playerId, location, r.points, r.cuts, r.won ? 1 : 0, ts);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },

    async leaderboard({ period = 'week', location = null, limit = 20 } = {}) {
      const since = period === 'week' ? weekStart() : 0;
      return q.board.all(since, location, location, limit);
    },

    async close() { db.close(); },
  };
}

// Weeks start Monday 00:00 UTC.
export function weekStart(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return d.getTime() - day * 86400000;
}
