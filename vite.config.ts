import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'admin',
  base: '/admin/',
  plugins: [react()],
  // No data: URLs: the admin CSP only loads files from this origin.
  build: { outDir: '../dist/admin', emptyOutDir: true, chunkSizeWarningLimit: 900, assetsInlineLimit: 0 },
  server: {
    port: 5173,
    proxy: { '/admin-api': 'http://localhost:4000', '/lp': 'http://localhost:4000', '/a': 'http://localhost:4000', '/m': 'http://localhost:4000' },
  },
});
