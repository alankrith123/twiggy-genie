/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/web' },
  test: {
    include: ['tests/**/*.test.ts'],
    // Each test file starts its own in-memory Postgres, which takes a second or two.
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
