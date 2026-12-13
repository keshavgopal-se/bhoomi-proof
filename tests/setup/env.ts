// Applied to every test file before imports run.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://bhoomi:bhoomi@localhost:5432/bhoomiproof_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';
process.env.AUTH_JWT_SECRET = 'test-secret-test-secret-test-secret-123456';
process.env.ENABLE_DEV_ENDPOINTS = 'true';
process.env.WORKER_ENABLED = 'false';
process.env.RAZORPAY_WEBHOOK_SECRET = 'test-webhook-secret-0123456789';
// Ephemeral key + ad-kit storage per test run (never the developer's .keys/ or storage/).
{
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'bhoomiproof-test-'));
  process.env.DEV_KEY_DIR = join(dir, 'keys');
  process.env.ADKIT_STORAGE_DIR = join(dir, 'cdn');
  process.env.CDN_BASE_URL = 'http://cdn.test/cdn';
}
