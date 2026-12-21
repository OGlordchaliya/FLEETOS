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
    css: false,
    fileParallelism: false,
    testTimeout: 15_000,
    include: ['test/**/*.spec.ts', 'test/**/*.spec.tsx'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@fleetos/map-core': path.resolve(__dirname, '../../packages/map-core/src/index.ts'),
      '@fleetos/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
    },
  },
});
