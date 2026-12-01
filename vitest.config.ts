import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Guards process.kill: tests may only signal processes they spawned.
    setupFiles: ['tests/setup.ts'],
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // The executable wrapper is run by the packed-archive smoke tests (tests/package).
      exclude: ['src/**/*.d.ts', 'src/cli/bin.ts'],
      reporter: ['text', 'lcov', 'html'],
      // Enforced by `npm run test:coverage`; the 1.x jest thresholds.
      thresholds: {
        branches: 85,
        functions: 90,
        lines: 95,
        statements: 95,
      },
    },
  },
});
