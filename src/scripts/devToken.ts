import 'dotenv/config';
import pg from 'pg';
import { signSessionToken } from '../auth.js';
import { loadConfig } from '../config.js';

// Usage: npm run dev:token -- +919900000001 OWNER
const [phone = '+919900000001', role = 'OWNER'] = process.argv.slice(2);
const cfg = loadConfig();
if (cfg.nodeEnv === 'production') throw new Error('dev tokens are not available in production');
const client = new pg.Client({ connectionString: cfg.databaseUrl });
await client.connect();
const { rows } = await client.query<{ user_id: string }>(
  `INSERT INTO users (phone_e164, role) VALUES ($1, $2)
   ON CONFLICT (phone_e164) DO UPDATE SET role = EXCLUDED.role RETURNING user_id`,
  [phone, role],
);
await client.end();
console.log(await signSessionToken(cfg.authJwtSecret, { userId: rows[0]!.user_id, role: role as 'OWNER' }));
