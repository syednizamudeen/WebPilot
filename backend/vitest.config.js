import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./test/global-setup.js'],
    setupFiles: ['./test/setup.js'],
    // Integration tests share one test database (webpilot_test); run files one at a time.
    fileParallelism: false,
    testTimeout: 20000,
  },
});
