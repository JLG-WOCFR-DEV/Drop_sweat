import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tools/bake-cli/test/**/*.test.ts', 'tools/bench/**/*.test.ts'],
    testTimeout: 60000,
  },
});
