// Creates the game's tables in Postgres/Supabase if they're missing (the Node server also does this at startup;
// the Cloudflare Worker doesn't). Run: npm run db:setup   (reads DATABASE_URL from .env)
import { readFileSync } from 'node:fs';
import { openPostgresStore } from '../server/store-postgres.js';

if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL in .env first (see .env.example).'); process.exit(1); }
const ca = process.env.DATABASE_SSL_CA ? readFileSync(process.env.DATABASE_SSL_CA, 'utf8') : undefined;
const store = await openPostgresStore(process.env.DATABASE_URL, { log: console.log, ca });
await store.close();
console.log('tables ready');
