import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/carvo-web/viewer/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
