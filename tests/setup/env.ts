// Applied to every test file before imports run.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://bhoomi:bhoomi@localhost:5432/bhoomiproof_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';
process.env.AUTH_JWT_SECRET = 'test-secret-test-secret-test-secret-123456';
process.env.ENABLE_DEV_ENDPOINTS = 'true';
process.env.WORKER_ENABLED = 'false';
