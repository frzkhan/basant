// Picks the database: Postgres/Supabase when DATABASE_URL is set, otherwise a local SQLite file.
import { openPostgresStore } from './store-postgres.js';
import { openSqliteStore } from './store-sqlite.js';

export async function openStore({ databaseUrl, sqlitePath, log }) {
  if (databaseUrl) return openPostgresStore(databaseUrl, { log });
  return openSqliteStore(sqlitePath);
}
