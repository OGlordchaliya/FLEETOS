import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  oxc: {
    jsx: {
      runtime: 'automatic',
    },
  },
  test: {
    environment: 'jsdom',
    fileParallelism: false,
    testTimeout: 15_000,
    include: ['test/**/*.spec.ts', 'test/**/*.spec.tsx'],
  },
  resolve: {
    alias: {
      '@fleetos/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
    },
  },
});
