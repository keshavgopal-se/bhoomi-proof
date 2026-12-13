import pg from 'pg';
import { migrate } from '../../src/migrate.js';

/** Recreate the PostGIS test database from migrations + seeds once per test run. */
export default async function globalSetup() {
  const testUrl = process.env.TEST_DATABASE_URL ?? 'postgres://bhoomi:bhoomi@localhost:5432/bhoomiproof_test';
  const url = new URL(testUrl);
  const dbName = url.pathname.slice(1);
  if (!/^[a-z0-9_]+_test$/.test(dbName)) throw new Error(`Refusing to recreate non-test database "${dbName}"`);
  const admin = new URL(testUrl);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(`Cannot reach Postgres at ${admin.host}. Start it with: docker compose up -d --wait\n${(err as Error).message}`);
  }
  await client.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${dbName}`);
  await client.end();
  await migrate(testUrl, { seed: true });
}
