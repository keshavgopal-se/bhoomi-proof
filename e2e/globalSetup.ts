import { execFileSync } from 'node:child_process';
import { E2E_ENV } from '../playwright.config';

/** Create listing passes in every public state on the e2e API, and save their short codes. */
export default async function globalSetup() {
  execFileSync('npx', ['tsx', 'src/scripts/uatM3.ts', '--fixtures', 'e2e/.fixtures.json'], {
    stdio: 'pipe',
    env: { ...process.env, ...E2E_ENV, UAT_API_URL: `http://localhost:${E2E_ENV.PORT}`, E2E_SPARE_PASSES: '12' },
  });
}
