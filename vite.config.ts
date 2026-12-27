/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/web' },
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: 'tests/helpers/postgres.ts',
    testTimeout: 20_000,
  },
});
