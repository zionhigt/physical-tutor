import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = `http://127.0.0.1:${process.env.PORT ?? 3001}`;

// En développement, Vite sert la page et relaie les routes du serveur Node.
// Claude Code se connecte à /mcp directement sur le port d'Express, sans passer par ici.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: Object.fromEntries(
      ['/themes', '/events', '/message', '/panel', '/saves', '/geogebra', '/agent'].map((route) => [route, api]),
    ),
  },
  test: {
    include: ['test/**/*.test.js'],
  },
});
