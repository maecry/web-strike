import { defineConfig } from 'vite';

export default defineConfig({
  base: '/',
  build: {
    outDir: 'dist',
    // Keep the client bundle out of /assets/, which the Go server reserves for generated game assets.
    assetsDir: 'static',
  },
});
