// The database as seen from the Worker: Supabase through Hyperdrive in production (env.HYPERDRIVE),
// or a plain DATABASE_URL (local testing). The tables already exist (npm run db:setup creates them).
// Each query opens its own connection, which is how Workers (and Hyperdrive's pooling) expect it.
import { openPostgresStore } from '../server/store-postgres.js';

/** serialize: one query at a time (in a room's Durable Object, which lives across many requests). */
export function workerStore(env, { log = () => {}, serialize = false } = {}) {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) throw new Error('no database: bind HYPERDRIVE or set DATABASE_URL');
  // Hyperdrive connects to Supabase over TLS itself; the hop from the Worker to Hyperdrive is internal.
  const ssl = env.HYPERDRIVE ? false : undefined;
  return openPostgresStore(url, { log, perQuery: true, serialize, setupSchema: false, ssl });
}
