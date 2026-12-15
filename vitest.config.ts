import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests share one PostGIS test database and one Redis DB,
    // so files run sequentially.
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    globalSetup: ['tests/setup/globalSetup.ts'],
    setupFiles: ['tests/setup/env.ts'],
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
