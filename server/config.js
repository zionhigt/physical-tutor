import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Configuration du serveur. Tout est surchargeable, pour les tests.
 */
export function createConfig(overrides = {}) {
  const root = overrides.root ?? projectRoot;
  return {
    root,
    sessionsDir: path.join(root, 'sessions'),
    profilePath: path.join(root, 'profil.md'),
    distDir: path.join(projectRoot, 'dist'),
    promptPath: path.join(projectRoot, 'server', 'agent', 'prompt.md'),
    port: Number(process.env.PORT ?? 3001),
    // Dossier de travail de l'agent, hors de l'arborescence du projet :
    // Claude Code ne doit charger ni le CLAUDE.md du projet ni ses réglages.
    agentDir: process.env.AGENT_DIR ?? path.join(os.homedir(), '.physical-tutor', 'agent'),
    claude: {
      bin: process.env.CLAUDE_BIN ?? 'claude',
      // Arguments placés avant ceux du serveur (les tests y mettent le chemin de l'agent factice).
      prefixArgs: [],
      model: process.env.AGENT_MODEL ?? 'sonnet',
      settingSources: process.env.AGENT_SETTING_SOURCES ?? 'project',
      mcpServerName: 'pedagogue',
    },
    turnTimeoutMs: Number(process.env.TURN_TIMEOUT_MS ?? 5 * 60_000),
    geogebraTimeoutMs: Number(process.env.GEOGEBRA_TIMEOUT_MS ?? 15_000),
    heartbeatMs: 15_000,
    ...overrides,
  };
}
