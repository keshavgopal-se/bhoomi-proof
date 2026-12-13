import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function sqlFiles(dir: string): Promise<string[]> {
  return (await readdir(path.join(root, dir))).filter((f) => f.endsWith('.sql')).sort();
}

/** Apply pending migrations in order (each in its own transaction), then optionally the seeds. */
export async function migrate(databaseUrl: string, opts: { seed: boolean; migrations?: boolean; log?: (m: string) => void }) {
  const log = opts.log ?? (() => undefined);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    if (opts.migrations !== false) {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
      const applied = new Set((await client.query<{ filename: string }>('SELECT filename FROM schema_migrations')).rows.map((r) => r.filename));
      for (const file of await sqlFiles('migrations')) {
        if (applied.has(file)) continue;
        const sql = await readFile(path.join(root, 'migrations', file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
          await client.query('COMMIT');
          log(`applied migration ${file}`);
        } catch (err) {
          await client.query('ROLLBACK');
          throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
        }
      }
    }
    if (opts.seed) {
      for (const file of await sqlFiles('seeds')) {
        await client.query(await readFile(path.join(root, 'seeds', file), 'utf8'));
        log(`applied seed ${file}`);
      }
    }
  } finally {
    await client.end();
  }
}
