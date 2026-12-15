/**
 * API server for the Playwright suite (started by playwright.config.ts). It recreates its own
 * database (name must end in _e2e) from migrations + seeds on every run, uses its own Redis DB, and
 * never touches the development or unit-test databases.
 */
import pg from 'pg';
import { Redis } from 'ioredis';
import { migrate } from '../migrate.js';

const url = process.env.DATABASE_URL ?? '';
const dbName = new URL(url).pathname.slice(1);
if (!/^[a-z0-9_]+_e2e$/.test(dbName)) throw new Error(`Refusing to recreate non-e2e database "${dbName}"`);
const admin = new URL(url);
admin.pathname = '/postgres';
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
await client.query(`CREATE DATABASE ${dbName}`);
await client.end();
await migrate(url, { seed: true });
const redis = new Redis(process.env.REDIS_URL ?? '');
await redis.flushdb();
redis.disconnect();

await import('../server.js');
