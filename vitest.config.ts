import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'], pool: 'forks', testTimeout: 30000, hookTimeout: 30000,
    coverage: {
      provider: 'v8', include: ['src/**'], reporter: ['text-summary', 'lcov', 'json-summary'],
      // the floor sits a little under what the suite reaches today, so a change that drops tests fails the build
      thresholds: { lines: 75, statements: 75, functions: 80, branches: 70 },
    },
  },
});
