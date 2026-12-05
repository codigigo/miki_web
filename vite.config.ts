import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE_PATH || '/miki_web/',
  resolve: {
    alias: {
      '@codigigo/miki-core': path.resolve(
        __dirname,
        '../miki_core/build/compileSync/js/main/productionLibrary/kotlin/@codigigo/miki-core.mjs'
      ),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
  },
});
