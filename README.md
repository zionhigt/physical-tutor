## PHYSICAL TUTOR

Atelier de modélisation physique : un agent pédagogue (Claude Code CLI) et deux panneaux GeoGebra. Spécification : [doc/CDC-outil-pedagogue-geogebra.md](doc/CDC-outil-pedagogue-geogebra.md).

```sh
npm install
npm run dev      # serveur Node (3001) + Vite (5173) → http://localhost:5173
npm test         # tests unitaires et d'intégration (Vitest, agent factice)
npm run e2e      # tests de bout en bout dans Chromium (ports 3101/5273, agent factice)
```

Les tests e2e chargent GeoGebra depuis geogebra.org (connexion internet requise) et utilisent le Chromium de Playwright (`npx playwright install chromium-headless-shell` s'il manque). Sous Debian/WSL, il lui faut ces bibliothèques système :

```sh
sudo apt install libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libxkbcommon0 libxdamage1 libasound2t64
```
