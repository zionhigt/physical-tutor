import { createConfig } from './config.js';
import { Store } from './store.js';
import { AgentRunner } from './agent/runner.js';
import { GeogebraBroker } from './geogebra.js';
import { createApp } from './app.js';

const config = createConfig();
const store = new Store(config);
const runner = new AgentRunner({ config, store });
const broker = new GeogebraBroker({ timeoutMs: config.geogebraTimeoutMs });
const app = createApp({ config, store, runner, broker });

const server = app.listen(config.port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}`;
  runner.setMcpBaseUrl(url);
  console.log(`Serveur prêt sur ${url} (agent : ${config.claude.bin}, dossier ${config.agentDir})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    runner.stop();
    server.closeAllConnections();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
