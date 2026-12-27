import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/static/copilot/',
  build: {
    outDir: '../static/copilot',
    emptyOutDir: true,
    assetsDir: 'assets',
  },
});
