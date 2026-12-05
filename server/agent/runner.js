import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

const STDERR_TAIL = 2000;

/**
 * Lance Claude Code CLI en mode flux JSON, un tour à la fois.
 *
 * - Un seul processus à la fois, tous thèmes confondus. Les messages reçus
 *   pendant un tour attendent dans une file ; ceux d'un même thème qui se
 *   suivent partent ensemble au tour suivant.
 * - Une session = un exercice. Session ouverte : `--resume <id>`. Sinon,
 *   session Claude fraîche.
 * - Le texte de l'agent va dans le bus en `message`, sa réflexion en `thought`.
 */
export class AgentRunner {
  constructor({ config, store }) {
    this.config = config;
    this.store = store;
    this.queue = [];
    this.current = null;
    this.statuses = new Map();
    this.mcpBaseUrl = null;
    this.idleWaiters = [];
  }

  setMcpBaseUrl(url) {
    this.mcpBaseUrl = url.replace(/\/$/, '');
  }

  /** Message de l'apprenant : ouvre une session si besoin, l'écrit au bus et le met en file. */
  async submit(theme, text) {
    await this.ensureOpenSession(theme);
    const event = await this.store.append(theme, { from: 'user', type: 'message', text });
    this.queue.push({ theme, texts: [text], forwarded: false });
    this.pump();
    return event;
  }

  /** Clôture demandée par l'agent (outil `end_session`). */
  async endSession(theme, { forward = false } = {}) {
    const meta = await this.store.readMeta(theme);
    if (!meta.open) return { ok: false, reason: 'Aucune session ouverte dans ce thème.' };
    await this.store.append(theme, { from: 'agent', type: 'session_end', ...(forward ? { forwarded: true } : {}) });
    await this.store.updateMeta(theme, () => ({ open: false, claude_session_id: null }));
    if (forward) {
      if (this.current?.theme === theme) this.current.forward = true;
      else return { ok: true, forwarded: false, reason: 'Aucun message en cours à transmettre.' };
    }
    return { ok: true, forwarded: forward };
  }

  /**
   * Changement de thème demandé par l'agent (outils `create_theme`, `switch_theme`).
   * Clôt la session en cours de l'ancien thème. Pendant un tour, la bascule de la
   * page (et la transmission du message) attend la fin du tour, pour que la
   * réponse de l'agent soit complète ; hors tour, la page bascule tout de suite.
   */
  async changeTheme(from, { target, forward = false }) {
    const meta = await this.store.readMeta(from);
    if (meta.open) {
      await this.store.append(from, { from: 'agent', type: 'session_end', theme_change: target });
      await this.store.updateMeta(from, () => ({ open: false, claude_session_id: null }));
    }
    if (this.current?.theme === from) {
      this.current.themeChange = { target, forward };
      return { deferred: true, forwarded: forward };
    }
    await this.store.announceThemes(target);
    return { deferred: false, forwarded: false };
  }

  /** Messages de l'apprenant du tour en cours dans ce thème, ou null hors tour. */
  learnerTexts(theme) {
    return this.current?.theme === theme ? this.current.texts : null;
  }

  statusOf(theme) {
    return this.statuses.get(theme) ?? { state: 'idle' };
  }

  /** Résolue quand aucun tour ne tourne et que la file est vide (utile aux tests). */
  idle() {
    if (!this.current && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  stop() {
    this.queue = [];
    this.current?.child?.kill('SIGTERM');
  }

  // ---- File -----------------------------------------------------------------

  pump() {
    if (this.current) return;
    if (this.queue.length === 0) {
      this.idleWaiters.splice(0).forEach((resolve) => resolve());
      return;
    }
    const first = this.queue.shift();
    const texts = [...first.texts];
    if (!first.forwarded) {
      while (this.queue.length && this.queue[0].theme === first.theme && !this.queue[0].forwarded) {
        texts.push(...this.queue.shift().texts);
      }
    }
    const turn = { theme: first.theme, texts, forwarded: first.forwarded, forward: false, child: null };
    this.current = turn;
    const reportError = (err) => this.store.append(turn.theme, { from: 'server', type: 'error', text: `Erreur du serveur : ${err.message}` }).catch(() => {});
    this.runTurn(turn)
      .catch(reportError)
      .then(() => this.afterTurn(turn))
      .catch(reportError)
      .finally(() => {
        this.current = null;
        this.pump();
      });
  }

  /** Suites d'un tour : message transmis à une session fraîche, changement de thème. */
  async afterTurn(turn) {
    if (turn.themeChange) {
      const { target, forward } = turn.themeChange;
      if (forward) {
        // Le message ouvre l'échange dans le nouveau thème : il y figure, comme s'il y avait été écrit.
        await this.ensureOpenSession(target);
        await this.store.append(target, { from: 'user', type: 'message', text: turn.texts.join('\n\n'), forwarded_from: turn.theme });
        this.queue.unshift({ theme: target, texts: turn.texts, forwarded: true });
      }
      await this.store.announceThemes(target);
    } else if (turn.forward) {
      this.queue.unshift({ theme: turn.theme, texts: turn.texts, forwarded: true });
    }
  }

  ensureOpenSession(theme) {
    return this.store.updateMeta(theme, (m) => (m.open ? m : { session: m.session + 1, open: true, claude_session_id: null }));
  }

  setStatus(theme, status) {
    this.statuses.set(theme, status);
    this.store.status(theme, status);
  }

  // ---- Un tour --------------------------------------------------------------

  async runTurn(turn) {
    const { theme } = turn;
    const meta = await this.ensureOpenSession(theme);
    turn.session = meta.session;
    const resumeId = meta.claude_session_id;

    const header = resumeId ? '' : `[Nouvelle session ${meta.session} · thème « ${theme} »]\n`;
    const content = header + (await this.panelNote(theme, meta, resumeId)) + turn.texts.join('\n\n');

    const { bin, prefixArgs } = this.config.claude;
    const args = [...prefixArgs, ...this.buildArgs(theme, resumeId)];
    fs.mkdirSync(this.config.agentDir, { recursive: true });

    this.setStatus(theme, { state: 'thinking' });
    const writes = [];
    const append = (event) => writes.push(this.store.append(theme, event));

    await new Promise((resolve) => {
      let gotResult = false;
      let timedOut = false;
      let stderr = '';

      const child = spawn(bin, args, { cwd: this.config.agentDir, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
      turn.child = child;

      const timer = setTimeout(() => {
        timedOut = true;
        append({ from: 'server', type: 'error', text: `L'agent n'a pas fini son tour en ${Math.round(this.config.turnTimeoutMs / 1000)} s : tour interrompu.` });
        child.kill('SIGTERM');
      }, this.config.turnTimeoutMs);

      child.on('error', (err) => {
        // Le processus n'a pas pu démarrer (CLI introuvable…). 'close' suit.
        stderr += `\n${err.message}`;
      });
      child.stdin.on('error', () => {});
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-STDERR_TAIL);
      });

      const lines = readline.createInterface({ input: child.stdout });
      lines.on('line', (line) => {
        if (process.env.AGENT_DEBUG) console.error(`[agent:flux] ${line.slice(0, 3000)}`);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (msg.type === 'system' && msg.subtype === 'init') {
          if (!resumeId && msg.session_id) this.recordClaudeSession(theme, turn.session, msg.session_id);
          console.log(`[agent] init · outils : ${(msg.tools ?? []).join(', ') || 'aucun'} · MCP : ${(msg.mcp_servers ?? []).map((s) => `${s.name} (${s.status})`).join(', ') || 'aucun'}`);
        } else if (msg.type === 'assistant') {
          for (const block of msg.message?.content ?? []) {
            if (block.type === 'text' && block.text?.trim()) {
              this.setStatus(theme, { state: 'writing' });
              append({ from: 'agent', type: 'message', text: block.text.trim() });
            } else if (block.type === 'thinking' && block.thinking?.trim()) {
              append({ from: 'agent', type: 'thought', text: block.thinking.trim() });
            } else if (block.type === 'tool_use') {
              this.setStatus(theme, { state: 'tool', tool: shortToolName(block.name, this.config.claude.mcpServerName) });
            }
          }
        } else if (msg.type === 'result') {
          gotResult = true;
          if (msg.session_id) this.recordClaudeSession(theme, turn.session, msg.session_id);
          if (msg.is_error) {
            append({ from: 'server', type: 'error', text: `L'agent a signalé une erreur : ${msg.result ?? msg.subtype ?? 'inconnue'}` });
          }
          child.stdin.end();
        }
      });

      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (!gotResult && !timedOut) {
          const detail = stderr.trim() ? ` : ${stderr.trim()}` : '';
          append({ from: 'server', type: 'error', text: `L'agent s'est arrêté sans répondre (code ${code ?? signal})${detail}` });
        }
        resolve();
      });

      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: content }] } }) + '\n');
    });

    await Promise.allSettled(writes);
    await this.pendingSessionWrite;
    this.setStatus(theme, { state: 'idle' });
  }

  /** Indique à l'agent s'il doit relire le panneau de l'apprenant, sans le lui envoyer. */
  async panelNote(theme, meta, resumeId) {
    if (!resumeId) {
      const { objects } = await this.store.readPanel(theme, 'user');
      return objects.length ? `[Panneau de l'apprenant : ${objects.length} objet(s), pas encore lu]\n` : '';
    }
    return meta.user_panel_rev !== meta.user_panel_read_rev ? "[Panneau de l'apprenant modifié depuis ta dernière lecture]\n" : '';
  }

  recordClaudeSession(theme, session, claudeSessionId) {
    this.pendingSessionWrite = this.store.updateMeta(theme, (m) =>
      m.open && m.session === session ? { claude_session_id: claudeSessionId } : m,
    );
  }

  buildArgs(theme, resumeId) {
    const { model, settingSources, mcpServerName } = this.config.claude;
    const mcpConfig = {
      mcpServers: { [mcpServerName]: { type: 'http', url: `${this.mcpBaseUrl}/mcp?theme=${encodeURIComponent(theme)}` } },
    };
    const args = [
      '-p',
      '--verbose',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--model', model,
      '--tools', '',
      '--strict-mcp-config',
      '--mcp-config', JSON.stringify(mcpConfig),
      '--allowedTools', `mcp__${mcpServerName}`,
      '--setting-sources', settingSources,
      // Les skills et commandes de l'utilisateur n'ont rien à faire dans le contexte du pédagogue.
      '--disable-slash-commands',
      '--append-system-prompt', this.systemPrompt(),
    ];
    if (resumeId) args.push('--resume', resumeId);
    return args;
  }

  systemPrompt() {
    this.prompt ??= fs.readFileSync(this.config.promptPath, 'utf8');
    return this.prompt;
  }
}

function shortToolName(name = '', server) {
  return name.replace(new RegExp(`^mcp__${server}__`), '');
}

/**
 * Environnement du processus agent : sans les marqueurs d'une éventuelle
 * session Claude Code parente (serveur lancé depuis un terminal Claude Code
 * ou l'extension VS Code). Les variables d'authentification sont gardées.
 */
function childEnv() {
  const env = { ...process.env };
  for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT']) delete env[key];
  return env;
}
