import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Where /api goes when mocks are off (npm run dev:backend).
// Default: the docker compose nginx on :3000. Set API_TARGET=http://localhost:8080 to hit `go run .` directly.
const apiTarget = process.env.API_TARGET ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: { '/api': apiTarget },
    watch: { ignored: ['**/e2e/**', '**/scratch/**', '**/playwright-report/**', '**/test-results/**'] },
  },
  preview: {
    proxy: { '/api': apiTarget },
  },
});
