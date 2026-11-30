import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Each test opens its own temp SQLite file; no shared state across workers.
    pool: 'forks',
  },
});
