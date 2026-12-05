// Serveur isolé pour les tests e2e : dossier temporaire, port dédié, agent factice.
// Aucun appel à Claude, et les données de sessions/ ne sont jamais touchées.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfig } from '../server/config.js';
import { Store } from '../server/store.js';
import { AgentRunner } from '../server/agent/runner.js';
import { GeogebraBroker } from '../server/geogebra.js';
import { createApp } from '../server/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.E2E_API_PORT ?? 3101);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tutor-e2e-'));
fs.copyFileSync(path.join(here, '..', 'profil.md'), path.join(root, 'profil.md'));

const config = createConfig({ root, port, agentDir: path.join(root, 'agent'), distDir: path.join(root, 'pas-de-build'), turnTimeoutMs: 20_000 });
config.claude = { ...config.claude, bin: process.execPath, prefixArgs: [path.join(here, '..', 'test', 'fake-claude.js')] };

const store = new Store(config);
const runner = new AgentRunner({ config, store });
const broker = new GeogebraBroker({ timeoutMs: 20_000 });
const server = createApp({ config, store, runner, broker }).listen(port, '127.0.0.1', () => {
  runner.setMcpBaseUrl(`http://127.0.0.1:${port}`);
  console.log(`Serveur e2e prêt sur ${port} (${root})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    runner.stop();
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(0);
  });
}
