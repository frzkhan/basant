// Picks the database: Postgres/Supabase when DATABASE_URL is set, otherwise a local SQLite file.
import { openPostgresStore } from './store-postgres.js';
import { openSqliteStore } from './store-sqlite.js';
import { readFileSync } from 'node:fs';

export async function openStore({ databaseUrl, sqlitePath, log }) {
  const caFile = process.env.DATABASE_SSL_CA;
  if (databaseUrl) return openPostgresStore(databaseUrl, { log, ca: caFile ? readFileSync(caFile, 'utf8') : undefined });
  return openSqliteStore(sqlitePath);
}
