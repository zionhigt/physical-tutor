import { defineConfig } from '@playwright/test';

// Tests de bout en bout dans un vrai navigateur (Chromium sans interface).
// Ports dédiés : ils tournent même pendant un `npm run dev` (3001/5173).
// GeoGebra est chargé depuis geogebra.org : connexion internet requise.
const API_PORT = 3101;
const PAGE_PORT = 5273;

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PAGE_PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/server.mjs',
      url: `http://127.0.0.1:${API_PORT}/themes`,
      env: { E2E_API_PORT: String(API_PORT) },
      reuseExistingServer: false,
    },
    {
      // --bypass-lock : Vite refuse sinon un second serveur de dev sur le même projet.
      command: `npx vite --port ${PAGE_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${PAGE_PORT}`,
      env: { PORT: String(API_PORT) },
      reuseExistingServer: false,
    },
  ],
});
