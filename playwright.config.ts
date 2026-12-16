import { defineConfig, devices } from '@playwright/test';

/**
 * Milestone 3 E2E suite for the public verification page (/v/{short_code}).
 * `npx playwright test` starts a dedicated API on :8181 with its own database (bhoomiproof_e2e)
 * and Redis DB 14, creates listing passes in every public state, then runs each spec on desktop
 * Chromium, a Pixel 7 (Chromium) and an iPhone 14 (WebKit, Safari's engine).
 */
const PORT = 8181;
export const E2E_ENV = {
  NODE_ENV: 'test',
  FIELDPACK_IMAGERY_PROVIDER: 'dev-basemap',
  PORT: String(PORT),
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://bhoomi:bhoomi@localhost:5432/bhoomiproof_e2e',
  REDIS_URL: process.env.E2E_REDIS_URL ?? 'redis://localhost:6379/14',
  AUTH_JWT_SECRET: 'e2e-only-secret-e2e-only-secret-0123456789',
  RAZORPAY_WEBHOOK_SECRET: 'e2e-webhook-secret-0123456789',
  RAZORPAY_MODE: 'mock',
  ENABLE_DEV_ENDPOINTS: 'true',
  WORKER_ENABLED: 'false',
  DEV_KEY_DIR: 'test-results/e2e-keys',
  ADKIT_STORAGE_DIR: 'test-results/e2e-cdn',
  CDN_BASE_URL: `http://localhost:${PORT}/cdn`,
  PUBLIC_BASE_URL: `http://localhost:${PORT}`,
  APP_STORE_URL: '',
  // Every browser in the suite shares 127.0.0.1, so lift the per-IP limits here only.
  PUBLIC_VIEW_RATE_LIMIT_PER_MINUTE: '100000',
  DISPUTE_RATE_LIMIT_PER_HOUR: '100000',
  OTP_IP_RATE_LIMIT_PER_HOUR: '100000',
  OTP_VERIFY_IP_RATE_LIMIT: '100000',
  SUBMIT_RATE_LIMIT_PER_MINUTE: '100000',
  // Milestone 4: the mobile app's web build is served by the API at /app (same origin).
  MOBILE_WEB_DIR: 'mobile/dist',
  PRIVATE_STORAGE_DIR: 'test-results/e2e-private',
  DEV_DYNAMIC_PLOT_FALLBACK: 'true',
  CORS_ORIGINS: '',
};

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/globalSetup.ts',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'pixel-7', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-14', use: { ...devices['iPhone 14'] } },
  ],
  webServer: {
    command: 'npx tsx src/scripts/e2eServer.ts',
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: E2E_ENV,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
