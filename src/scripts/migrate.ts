import 'dotenv/config';
import { migrate } from '../migrate.js';

const args = new Set(process.argv.slice(2));
const url = process.env.DATABASE_URL ?? 'postgres://bhoomi:bhoomi@localhost:5432/bhoomiproof';
const seedOnly = args.has('--seed-only');
await migrate(url, {
  migrations: !seedOnly,
  seed: seedOnly || args.has('--with-seed'),
  log: (m) => console.log(m),
});
console.log('database is up to date');
