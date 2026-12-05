import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createConfig } from '../server/config.js';
import { Store } from '../server/store.js';
import { AgentRunner } from '../server/agent/runner.js';
import { GeogebraBroker } from '../server/geogebra.js';
import { createApp } from '../server/app.js';

const FAKE_CLAUDE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-claude.js');
const PROFILE = '# Profil\n\n## Acquis\n\n- Linéaire\n\n## Journal de progression\n\nVide.\n';

let root, config, store, runner, broker, server, baseUrl, logFile;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tutor-server-'));
  logFile = path.join(root, 'claude-calls.jsonl');
  process.env.FAKE_CLAUDE_LOG = logFile;
  process.env.CLAUDECODE = '1'; // comme si le serveur tournait dans un terminal Claude Code
  await fs.writeFile(path.join(root, 'profil.md'), PROFILE);

  config = createConfig({ root, agentDir: path.join(root, 'agent'), turnTimeoutMs: 1500, heartbeatMs: 60_000 });
  config.claude = { ...config.claude, bin: process.execPath, prefixArgs: [FAKE_CLAUDE] };
  store = new Store(config);
  runner = new AgentRunner({ config, store });
  broker = new GeogebraBroker({ timeoutMs: 800 });
  const app = createApp({ config, store, runner, broker });
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  runner.setMcpBaseUrl(baseUrl);
  await store.createTheme('expo');
});

afterEach(async () => {
  runner.stop();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(root, { recursive: true, force: true });
});

// ---- Outils de test ---------------------------------------------------------

const post = (url, body) =>
  fetch(baseUrl + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function send(text, theme = 'expo') {
  const res = await post(`/message?theme=${theme}`, { text });
  expect(res.status).toBe(202);
  return res.json();
}

async function sendAndWait(text) {
  await send(text);
  await runner.idle();
}

const bus = (theme = 'expo') => store.readBus(theme);
const meta = (theme = 'expo') => store.readMeta(theme);
const calls = async () => (await fs.readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
const argOf = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

async function waitFor(check, timeout = 3000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error('waitFor : délai dépassé');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function openEvents(theme = 'expo', lastEventId, onEvent) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/events?theme=${theme}`, {
    headers: lastEventId ? { 'Last-Event-ID': String(lastEventId) } : {},
    signal: controller.signal,
  });
  const received = [];
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const fields = {};
          for (const line of block.split('\n')) {
            const m = line.match(/^(\w+): ?(.*)$/);
            if (m) fields[m[1]] = m[2];
          }
          if (fields.data) {
            const event = { event: fields.event ?? 'message', id: fields.id, data: JSON.parse(fields.data) };
            received.push(event);
            onEvent?.(event);
          }
        }
      }
    } catch {
      // flux interrompu par le test
    }
  })();
  return { res, received, close: () => controller.abort() };
}

async function mcpClient(theme = 'expo') {
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp?theme=${theme}`)));
  return client;
}

const toolText = (result) => result.content.map((b) => b.text).join('');

// ---- Thèmes -----------------------------------------------------------------

describe('routes des thèmes', () => {
  it('liste, crée et refuse doublons, noms invalides et thèmes inconnus', async () => {
    expect((await post('/themes', { name: 'accumulation' })).status).toBe(201);
    expect(await (await fetch(`${baseUrl}/themes`)).json()).toEqual({ themes: ['accumulation', 'expo'] });
    expect((await post('/themes', { name: 'expo' })).status).toBe(409);
    expect((await post('/themes', { name: '../x' })).status).toBe(400);
    expect((await post('/message?theme=inconnu', { text: 'a' })).status).toBe(404);
    expect((await post('/message?theme=expo', { text: '   ' })).status).toBe(400);
  });
});

// ---- Cycle de session -------------------------------------------------------

describe('cycle de session', () => {
  it("ouvre une session au premier message et lance une session Claude fraîche, isolée", async () => {
    await sendAndWait('Bonjour, un sujet sur le refroidissement ?');

    const events = await bus();
    expect(events.map((e) => [e.from, e.type, e.session])).toEqual([
      ['user', 'message', 1],
      ['agent', 'message', 1],
    ]);
    expect(events[1].text).toContain('[Nouvelle session 1 · thème « expo »]');
    expect(events[1].text).toContain('Bonjour, un sujet sur le refroidissement ?');

    const [call] = await calls();
    expect(await meta()).toMatchObject({ session: 1, open: true, claude_session_id: call.sessionId });
    expect(call.args).not.toContain('--resume');
    expect(call.args).toEqual(expect.arrayContaining(['-p', '--verbose', '--strict-mcp-config', '--disable-slash-commands']));
    expect(argOf(call.args, '--input-format')).toBe('stream-json');
    expect(argOf(call.args, '--output-format')).toBe('stream-json');
    expect(argOf(call.args, '--tools')).toBe('');
    expect(argOf(call.args, '--allowedTools')).toBe('mcp__pedagogue');
    expect(argOf(call.args, '--model')).toBe('sonnet');
    expect(argOf(call.args, '--append-system-prompt')).toContain('agent pédagogue');
    expect(JSON.parse(argOf(call.args, '--mcp-config')).mcpServers.pedagogue.url).toBe(`${baseUrl}/mcp?theme=expo`);
    expect(call.cwd).toBe(config.agentDir);
    expect(call.claudecode).toBeNull();
  });

  it('reprend la session Claude ouverte aux messages suivants', async () => {
    await sendAndWait('premier');
    await sendAndWait('second');
    const [first, second] = await calls();
    expect(argOf(second.args, '--resume')).toBe(first.sessionId);
    const events = await bus();
    expect(events.at(-1)).toMatchObject({ from: 'agent', session: 1, text: 'Écho : second' });
  });

  it("clôt la session sur end_session, puis en ouvre une fraîche au message suivant", async () => {
    await sendAndWait('premier');
    await sendAndWait('trouvé ! #end');
    expect(await meta()).toMatchObject({ session: 1, open: false, claude_session_id: null });
    expect((await bus()).some((e) => e.type === 'session_end' && e.session === 1)).toBe(true);

    await sendAndWait('un nouveau sujet');
    const third = (await calls())[2];
    expect(third.args).not.toContain('--resume');
    expect((await meta()).session).toBe(2);
    expect((await bus()).at(-1)).toMatchObject({ session: 2 });
    expect((await bus()).at(-1).text).toContain('[Nouvelle session 2');
  });

  it('transmet tel quel à une session fraîche le message qui demande un nouveau sujet', async () => {
    await sendAndWait('premier');
    await sendAndWait("#forward passons à l'accumulation");

    const events = await bus();
    const learner = events.filter((e) => e.from === 'user');
    expect(learner).toHaveLength(2); // le message n'est pas dupliqué dans le chat
    expect(events.find((e) => e.type === 'session_end')).toMatchObject({ session: 1, forwarded: true });

    const all = await calls();
    expect(all).toHaveLength(3);
    expect(all[2].args).not.toContain('--resume');
    const answer = events.at(-1);
    expect(answer).toMatchObject({ from: 'agent', type: 'message', session: 2 });
    expect(answer.text).toContain("[Nouvelle session 2 · thème « expo »]\n#forward passons à l'accumulation");
    expect(await meta()).toMatchObject({ session: 2, open: true, claude_session_id: all[2].sessionId });
  });

  it('regroupe en un seul tour les messages arrivés pendant un tour', async () => {
    await send('A');
    await send('B');
    await send('C');
    await runner.idle();
    const all = await calls();
    expect(all).toHaveLength(2);
    expect((await bus()).at(-1).text).toBe('Écho : B\n\nC');
  });
});

// ---- Flux de l'agent ---------------------------------------------------------

describe("flux de l'agent", () => {
  it('range la réflexion en thought et les publications typées dans le bus', async () => {
    await sendAndWait('#think #hint');
    const events = await bus();
    expect(events.map((e) => e.type)).toEqual(['message', 'hint', 'thought', 'message']);
    expect(events[1]).toMatchObject({ from: 'agent', type: 'hint', text: 'Que vaut $E(0)$ ?' });
    expect(events[2]).toMatchObject({ from: 'agent', type: 'thought', text: 'Je réfléchis.' });
  });

  it("signale un agent qui s'arrête sans répondre, et repart au message suivant", async () => {
    await sendAndWait('#crash');
    const error = (await bus()).at(-1);
    expect(error).toMatchObject({ from: 'server', type: 'error' });
    expect(error.text).toContain('boom');

    await sendAndWait('encore là ?');
    expect((await bus()).at(-1).text).toBe('Écho : encore là ?');
  });

  it('interrompt un tour trop long', async () => {
    await sendAndWait('#slow');
    const error = (await bus()).at(-1);
    expect(error).toMatchObject({ from: 'server', type: 'error' });
    expect(error.text).toContain("n'a pas fini son tour");
  });

  it("signale un CLI introuvable", async () => {
    config.claude.bin = path.join(root, 'nexiste-pas');
    await sendAndWait('allô');
    expect((await bus()).at(-1)).toMatchObject({ from: 'server', type: 'error' });
  });
});

// ---- SSE --------------------------------------------------------------------

describe('flux SSE', () => {
  it("envoie l'historique, l'état de l'agent, puis les nouveaux événements en direct", async () => {
    await sendAndWait('premier');
    const stream = await openEvents();
    expect(stream.res.headers.get('content-type')).toContain('text/event-stream');
    await waitFor(() => stream.received.length >= 3);
    expect(stream.received.slice(0, 2).map((e) => e.id)).toEqual(['1', '2']);
    expect(stream.received[2]).toEqual({ event: 'status', id: undefined, data: { state: 'idle' } });

    await sendAndWait('second');
    await waitFor(() => stream.received.filter((e) => e.event === 'message').length === 4);
    const statuses = stream.received.filter((e) => e.event === 'status').map((e) => e.data.state);
    expect(statuses).toEqual(expect.arrayContaining(['thinking', 'writing', 'idle']));
    stream.close();
  });

  it('reprend après coupure grâce à Last-Event-ID', async () => {
    await sendAndWait('premier');
    await sendAndWait('second');
    const stream = await openEvents('expo', 2);
    await waitFor(() => stream.received.some((e) => e.event === 'status'));
    expect(stream.received.filter((e) => e.event === 'message').map((e) => e.id)).toEqual(['3', '4']);
    stream.close();
  });

  it("n'envoie que les événements du thème demandé", async () => {
    await store.createTheme('autre');
    const stream = await openEvents('autre');
    await sendAndWait('dans expo');
    await new Promise((r) => setTimeout(r, 50));
    expect(stream.received.filter((e) => e.event === 'message')).toEqual([]);
    stream.close();
  });
});

// ---- Outils MCP -------------------------------------------------------------

describe('outils MCP', () => {
  it('expose tous les outils du CDC', async () => {
    const client = await mcpClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'create_theme',
      'end_session',
      'list_saves',
      'post_message',
      'read_history',
      'read_profile',
      'read_user_panel',
      'restore_agent_panel',
      'set_agent_panel',
      'switch_theme',
      'test_geogebra',
      'update_profile',
    ]);
    await client.close();
  });

  it("lit l'historique sans la réflexion, et le profil", async () => {
    await sendAndWait('#think');
    const client = await mcpClient();
    const history = toolText(await client.callTool({ name: 'read_history', arguments: {} }))
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(history.map((e) => e.type)).toEqual(['message', 'message']);
    expect(toolText(await client.callTool({ name: 'read_profile', arguments: {} }))).toBe(PROFILE);
    await client.close();
  });

  it('met à jour une section du profil, ou explique pourquoi il ne peut pas', async () => {
    await sendAndWait('#profile');
    expect(await store.readProfile()).toContain('## Journal de progression\n\n- 2026-12-05 · test\n');

    const client = await mcpClient();
    const result = await client.callTool({ name: 'update_profile', arguments: { section: 'Météo', content: 'x' } });
    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain('Acquis, Journal de progression');
    await client.close();
  });

  it('refuse un type de publication non prévu', async () => {
    const client = await mcpClient();
    const result = await client.callTool({ name: 'post_message', arguments: { type: 'message', text: 'x' } });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("refuse de clore une session qui n'est pas ouverte", async () => {
    const client = await mcpClient();
    const result = await client.callTool({ name: 'end_session', arguments: {} });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it('refuse un thème inconnu', async () => {
    await expect(mcpClient('inconnu')).rejects.toThrow();
  });
});

// ---- Panneaux et GeoGebra ---------------------------------------------------

/** Page factice : exécute les demandes GeoGebra comme le ferait la page, sans GeoGebra. */
async function openPage(theme = 'expo', { reply } = {}) {
  const requests = [];
  const answer =
    reply ??
    ((request) => ({
      results: request.commands.map((command) =>
        command.includes('ERR')
          ? { command, ok: false, error: 'Erreur de syntaxe' }
          : { command, ok: true, labels: [command.match(/^\s*([A-Za-z]\w*)/)?.[1]].filter(Boolean), values: [{ name: 'v', value: `valeur(${command})` }] },
      ),
    }));
  const stream = await openEvents(theme, undefined, (event) => {
    if (event.event !== 'geogebra') return;
    requests.push(event.data);
    const response = answer(event.data);
    if (response) post('/geogebra/result', { id: event.data.id, ...response });
  });
  await waitFor(() => stream.received.some((e) => e.event === 'status'));
  return { ...stream, requests };
}

const put = (url, body) =>
  fetch(baseUrl + url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const OBJ_F = { name: 'f', type: 'function', command: '', value: 'f(x) = 90 - 7x', latex: 'f(x) = 90 - 7x', visible: true };
const OBJ_A = { name: 'A', type: 'point', command: '', value: 'A = (0, 90)', latex: 'A = (0, 90)', visible: true };

describe('panneau apprenant', () => {
  it("s'écrit et se relit, la révision n'avance que si les objets changent", async () => {
    expect(await (await fetch(`${baseUrl}/panel/user?theme=expo`)).json()).toEqual({ objects: [] });
    expect(await (await put('/panel/user?theme=expo', { objects: [OBJ_F], ggb: 'BASE64', file: '' })).json()).toEqual({ changed: true });
    expect(await (await put('/panel/user?theme=expo', { objects: [OBJ_F], ggb: 'AUTRE', file: 'x' })).json()).toEqual({ changed: false });
    expect(await (await fetch(`${baseUrl}/panel/user?theme=expo`)).json()).toEqual({ file: 'x', objects: [OBJ_F], ggb: 'AUTRE' });
    expect((await meta()).user_panel_rev).toBe(1);
    expect((await put('/panel/user?theme=expo', { objects: 'nope' })).status).toBe(400);
  });

  it("est lu par l'agent sans le fichier GeoGebra brut, et la lecture est notée", async () => {
    await put('/panel/user?theme=expo', { objects: [OBJ_F, { ...OBJ_A, visible: false }], ggb: 'BASE64', file: 'cafe' });
    const client = await mcpClient();
    const out = toolText(await client.callTool({ name: 'read_user_panel', arguments: {} }));
    expect(out).toBe('Fichier ouvert : cafe\nf (function) : f(x) = 90 - 7x\nA (point) (masqué) : A = (0, 90)');
    expect(await meta()).toMatchObject({ user_panel_rev: 1, user_panel_read_rev: 1 });
    await client.close();
  });

  it("signale à l'agent un panneau non lu ou modifié, jamais un panneau déjà lu", async () => {
    await put('/panel/user?theme=expo', { objects: [OBJ_F] });
    await sendAndWait('premier');
    expect((await bus()).at(-1).text).toContain("[Panneau de l'apprenant : 1 objet(s), pas encore lu]");

    const client = await mcpClient();
    await client.callTool({ name: 'read_user_panel', arguments: {} });
    await sendAndWait('second');
    expect((await bus()).at(-1).text).toBe('Écho : second');

    await put('/panel/user?theme=expo', { objects: [OBJ_F, OBJ_A] });
    await sendAndWait('troisième');
    expect((await bus()).at(-1).text).toBe("Écho : [Panneau de l'apprenant modifié depuis ta dernière lecture]\ntroisième");
    await client.close();
  });
});

describe("sauvegardes de l'apprenant", () => {
  it('sauvegarde sous un nom, liste, relit, et le fichier devient le fichier ouvert', async () => {
    await put('/panel/user?theme=expo', { objects: [OBJ_F], ggb: 'BASE64' });
    const created = await post('/saves?theme=expo', { name: 'Glaçons v2' });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id: 'glacons-v2', names: ['f'] });

    const { saves } = await (await fetch(`${baseUrl}/saves?theme=expo`)).json();
    expect(saves).toEqual([{ id: 'glacons-v2', ts: expect.any(String), names: ['f'] }]);
    expect(await (await fetch(`${baseUrl}/saves?theme=expo&id=glacons-v2`)).json()).toMatchObject({ id: 'glacons-v2', objects: [OBJ_F], ggb: 'BASE64' });
    expect((await (await fetch(`${baseUrl}/panel/user?theme=expo`)).json()).file).toBe('glacons-v2');
  });

  it('écrase une sauvegarde du même nom, refuse les noms vides et les sauvegardes inconnues', async () => {
    await put('/panel/user?theme=expo', { objects: [OBJ_F] });
    await post('/saves?theme=expo', { name: 'cafe' });
    await put('/panel/user?theme=expo', { objects: [OBJ_F, OBJ_A] });
    await post('/saves?theme=expo', { name: 'cafe.json' });
    const { saves } = await (await fetch(`${baseUrl}/saves?theme=expo`)).json();
    expect(saves).toEqual([expect.objectContaining({ id: 'cafe', names: ['f', 'A'] })]);
    expect((await post('/saves?theme=expo', { name: '!!!' })).status).toBe(400);
    expect((await fetch(`${baseUrl}/saves?theme=expo&id=inconnue`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/saves?theme=expo&id=../x`)).status).toBe(400);
  });
});

describe('commandes GeoGebra via la page', () => {
  it("trace dans le panneau agent, garde les commandes acceptées et signale le changement", async () => {
    const page = await openPage();
    const client = await mcpClient();
    const out = toolText(await client.callTool({ name: 'set_agent_panel', arguments: { commands: ['f(x) = x^2', 'ERR'], label: 'parabole' } }));
    expect(out).toBe('✓ f(x) = x^2 → valeur(f(x) = x^2)\n✗ ERR → Erreur de syntaxe\n1 commande(s) refusée(s), non tracée(s).');
    expect(page.requests[0]).toMatchObject({ target: 'agent', commands: ['f(x) = x^2', 'ERR'] });
    expect(await (await fetch(`${baseUrl}/panel/agent?theme=expo`)).json()).toEqual({ label: 'parabole', objects: [{ command: 'f(x) = x^2', names: ['f'] }] });
    expect((await bus()).at(-1)).toMatchObject({ from: 'agent', type: 'panel_update', text: 'parabole' });
    await client.close();
    page.close();
  });

  it("sauvegarde l'état précédent du panneau agent, le liste et le recharge", async () => {
    const page = await openPage();
    const client = await mcpClient();
    await client.callTool({ name: 'set_agent_panel', arguments: { commands: ['f(x) = x^2'], label: 'parabole' } });
    await client.callTool({ name: 'set_agent_panel', arguments: { commands: ['g(x) = 2x'], label: 'droite' } });

    const listed = toolText(await client.callTool({ name: 'list_saves', arguments: {} }));
    expect(listed).toMatch(/^\d{8}-\d{6}-\d{3} · .+ · parabole · f$/);
    const id = listed.split(' · ')[0];

    const restored = toolText(await client.callTool({ name: 'restore_agent_panel', arguments: { id } }));
    expect(restored).toContain('✓ f(x) = x^2');
    expect((await (await fetch(`${baseUrl}/panel/agent?theme=expo`)).json()).label).toBe('parabole');
    expect(toolText(await client.callTool({ name: 'list_saves', arguments: {} })).split('\n')).toHaveLength(2);
    // Les sauvegardes de l'agent ne se mêlent pas à celles de l'apprenant.
    expect(await (await fetch(`${baseUrl}/saves?theme=expo`)).json()).toEqual({ saves: [] });
    await client.close();
    page.close();
  });

  it("teste dans le bac à sable, avec ou sans les objets de l'apprenant", async () => {
    const page = await openPage();
    const client = await mcpClient();
    const out = toolText(await client.callTool({ name: 'test_geogebra', arguments: { commands: ['f(0)'], with_user_panel: true } }));
    expect(out).toBe('✓ f(0) → valeur(f(0))');
    expect(page.requests[0]).toMatchObject({ target: 'sandbox', commands: ['f(0)'], withUserPanel: true });
    expect(await (await fetch(`${baseUrl}/panel/agent?theme=expo`)).json()).toEqual({ objects: [] });
    await client.close();
    page.close();
  });

  it('confie les commandes au dernier onglet connecté, puis au précédent quand il se ferme', async () => {
    const first = await openPage();
    const second = await openPage();
    const client = await mcpClient();
    await client.callTool({ name: 'test_geogebra', arguments: { commands: ['1+1'] } });
    expect([first.requests.length, second.requests.length]).toEqual([0, 1]);
    second.close();
    await waitFor(async () => {
      const r = await client.callTool({ name: 'test_geogebra', arguments: { commands: ['1+1'] } });
      return !r.isError && first.requests.length === 1;
    });
    await client.close();
    first.close();
  });

  it("répond une erreur claire sans page ouverte, si la page se tait, ou si elle signale un problème", async () => {
    const client = await mcpClient();
    let r = await client.callTool({ name: 'set_agent_panel', arguments: { commands: ['f(x) = x'] } });
    expect(r.isError).toBe(true);
    expect(toolText(r)).toContain("La page n'est pas ouverte");

    const silent = await openPage('expo', { reply: () => null });
    r = await client.callTool({ name: 'test_geogebra', arguments: { commands: ['1+1'] } });
    expect(toolText(r)).toContain("n'a pas répondu");
    silent.close();

    const broken = await openPage('expo', { reply: () => ({ error: "GeoGebra n'est pas encore chargé." }) });
    r = await client.callTool({ name: 'test_geogebra', arguments: { commands: ['1+1'] } });
    expect(r.isError).toBe(true);
    expect(toolText(r)).toBe("GeoGebra n'est pas encore chargé.");
    broken.close();
    expect((await post('/geogebra/result', { id: 'inconnu', results: [] })).status).toBe(404);
    await client.close();
  });
});

// ---- Changement de thème par l'agent -----------------------------------------

describe("changement de thème par l'agent", () => {
  it("crée le thème demandé explicitement, y transmet le message et fait basculer toutes les pages", async () => {
    await store.createTheme('autre');
    const page = await openEvents('expo');
    const elsewhere = await openEvents('autre');
    await sendAndWait('premier');
    await sendAndWait('#create:suites passons aux suites géométriques');

    // Ancien thème : session close, avec le thème d'arrivée.
    expect(await meta()).toMatchObject({ open: false });
    expect((await bus()).find((e) => e.type === 'session_end')).toMatchObject({ theme_change: 'suites' });

    // Nouveau thème : le message de l'apprenant, puis la réponse d'une session fraîche.
    const arrived = await bus('suites');
    expect(arrived[0]).toMatchObject({ from: 'user', type: 'message', forwarded_from: 'expo', session: 1 });
    expect(arrived.at(-1).text).toContain('[Nouvelle session 1 · thème « suites »]');
    expect(arrived.at(-1).text).toContain('#create:suites passons aux suites géométriques');
    expect(argOf((await calls()).at(-1).args, '--mcp-config')).toContain('theme=suites');

    // Toutes les pages, quel que soit leur thème, reçoivent la liste et la bascule.
    for (const stream of [page, elsewhere]) {
      await waitFor(() => stream.received.some((e) => e.event === 'themes'));
      expect(stream.received.find((e) => e.event === 'themes').data).toEqual({ themes: ['autre', 'expo', 'suites'], switch_to: 'suites' });
    }
    page.close();
    elsewhere.close();
  });

  it("refuse sans les mots de l'apprenant, et ne crée rien", async () => {
    await sendAndWait('premier');
    await sendAndWait('#noapproval:suites on continue');
    expect((await bus()).at(-1).text).toContain('Refusé : Approbation manquante');
    expect(await store.listThemes()).toEqual(['expo']);
    expect(await meta()).toMatchObject({ open: true });
  });

  it("passe dans un thème existant hors tour, après l'accord donné dans le dernier message", async () => {
    await store.createTheme('autre');
    const page = await openEvents('expo');
    await sendAndWait('Tu proposes de passer au thème autre ? Oui, vas-y !');
    const client = await mcpClient();
    const out = toolText(await client.callTool({ name: 'switch_theme', arguments: { theme: 'autre', learner_words: 'oui, vas-y' } }));
    expect(out).toContain('La page bascule maintenant sur le thème « autre »');
    await waitFor(() => page.received.some((e) => e.event === 'themes'));
    expect(page.received.find((e) => e.event === 'themes').data.switch_to).toBe('autre');
    expect(await meta()).toMatchObject({ open: false });
    await client.close();
    page.close();
  });

  it('refuse un thème inconnu, le thème courant, un doublon, une approbation inventée', async () => {
    await store.createTheme('autre');
    await sendAndWait('allons dans autre');
    const client = await mcpClient();
    const call = (name, args) => client.callTool({ name, arguments: { learner_words: 'allons dans autre', ...args } });
    for (const [name, args, message] of [
      ['switch_theme', { theme: 'inconnu' }, 'Thème inconnu'],
      ['switch_theme', { theme: 'expo' }, 'déjà sur le thème'],
      ['create_theme', { name: 'Autre' }, 'existe déjà'],
      ['switch_theme', { theme: 'autre', learner_words: 'je veux tout casser' }, 'Approbation manquante'],
    ]) {
      const r = await call(name, args);
      expect(r.isError, name).toBe(true);
      expect(toolText(r)).toContain(message);
    }
    await client.close();
  });

  it('diffuse aussi aux autres onglets un thème créé depuis la page', async () => {
    const page = await openEvents('expo');
    await post('/themes', { name: 'nouveau' });
    await waitFor(() => page.received.some((e) => e.event === 'themes'));
    expect(page.received.find((e) => e.event === 'themes').data).toEqual({ themes: ['expo', 'nouveau'] });
    page.close();
  });
});
