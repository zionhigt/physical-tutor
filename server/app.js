import fs from 'node:fs';
import express from 'express';
import { mountMcp } from './mcp.js';

const HTTP_STATUS = { invalid_theme: 400, unknown_theme: 404, theme_exists: 409, invalid_save: 400, unknown_save: 404 };
const MAX_MESSAGE = 20_000;

export function createApp({ config, store, runner, broker }) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // ---- Thèmes ---------------------------------------------------------------

  app.get('/themes', async (req, res) => {
    res.json({ themes: await store.listThemes() });
  });

  app.post('/themes', async (req, res) => {
    const theme = await store.createTheme(req.body?.name);
    await store.announceThemes();
    res.status(201).json({ theme });
  });

  // ---- Messages de l'apprenant ----------------------------------------------

  app.post('/message', async (req, res) => {
    const theme = req.query.theme;
    await store.assertTheme(theme);
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) return res.status(400).json({ error: 'Message vide.' });
    if (text.length > MAX_MESSAGE) return res.status(413).json({ error: 'Message trop long.' });
    const event = await runner.submit(theme, text);
    res.status(202).json({ id: event.id });
  });

  // ---- Flux SSE -------------------------------------------------------------

  app.get('/events', async (req, res) => {
    const theme = req.query.theme;
    await store.assertTheme(theme);
    const lastId = Number(req.get('Last-Event-ID') ?? req.query.lastEventId ?? 0) || 0;

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    let sent = lastId;
    let live = false;
    const pending = [];
    const sendEvent = (event) => {
      if (event.id <= sent) return;
      sent = event.id;
      res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    const sendStatus = (status) => res.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`);
    const sendGeogebra = (request) => res.write(`event: geogebra\ndata: ${JSON.stringify(request)}\n\n`);
    // Liste des thèmes et bascule demandée par l'agent : pour toutes les pages, quel que soit leur thème.
    const onThemes = (payload) => res.write(`event: themes\ndata: ${JSON.stringify(payload)}\n\n`);
    const onEvent = (t, event) => {
      if (t !== theme) return;
      if (live) sendEvent(event);
      else pending.push(event);
    };
    const onStatus = (t, status) => t === theme && sendStatus(status);

    // Abonnement d'abord, puis l'historique : aucun événement ne passe entre les deux.
    store.on('event', onEvent);
    store.on('status', onStatus);
    store.on('themes', onThemes);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), config.heartbeatMs);
    // La dernière page connectée exécute les commandes GeoGebra de l'agent.
    const unregister = broker.register(theme, sendGeogebra);
    res.on('close', () => {
      unregister();
      clearInterval(heartbeat);
      store.off('event', onEvent);
      store.off('status', onStatus);
      store.off('themes', onThemes);
    });

    for (const event of await store.readBus(theme, { afterId: lastId })) sendEvent(event);
    pending.splice(0).forEach(sendEvent);
    live = true;
    sendStatus(runner.statusOf(theme));
  });

  // ---- Panneaux -------------------------------------------------------------

  app.get('/panel/:which', async (req, res) => {
    const { which } = req.params;
    if (which !== 'user' && which !== 'agent') return res.status(404).json({ error: 'Panneau inconnu.' });
    res.json(await store.readPanel(req.query.theme, which));
  });

  app.put('/panel/user', async (req, res) => {
    const { objects, ggb, file } = req.body ?? {};
    if (!Array.isArray(objects)) return res.status(400).json({ error: 'objects doit être une liste.' });
    const state = {
      file: typeof file === 'string' ? file : '',
      objects: objects.map(cleanObject),
      ...(typeof ggb === 'string' ? { ggb } : {}),
    };
    const { changed } = await store.writeUserPanel(req.query.theme, state);
    res.json({ changed });
  });

  // ---- Sauvegardes du panneau apprenant -------------------------------------

  app.get('/saves', async (req, res) => {
    const { theme, id } = req.query;
    if (id !== undefined) return res.json(await store.readSave(theme, 'user', id));
    res.json({ saves: await store.listSaves(theme, 'user') });
  });

  app.post('/saves', async (req, res) => {
    res.status(201).json(await store.saveUserPanel(req.query.theme, req.body?.name));
  });

  // ---- Résultats GeoGebra ---------------------------------------------------

  app.post('/geogebra/result', (req, res) => {
    const { id, ...reply } = req.body ?? {};
    if (!broker.settle(id, reply)) return res.status(404).json({ error: 'Demande inconnue ou expirée.' });
    res.json({ ok: true });
  });

  // ---- MCP ------------------------------------------------------------------

  mountMcp(app, { store, runner, broker });

  // ---- Page (build Vite, hors développement) ---------------------------------

  if (fs.existsSync(config.distDir)) app.use(express.static(config.distDir));

  // ---- Erreurs --------------------------------------------------------------

  app.use((err, req, res, next) => {
    const status = HTTP_STATUS[err.code];
    if (status) return res.status(status).json({ error: err.message });
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Erreur interne du serveur.' });
  });

  return app;
}

/** Champs d'un objet GeoGebra gardés dans user-panel.json. */
function cleanObject(o = {}) {
  const str = (v) => (typeof v === 'string' ? v : '');
  return {
    name: str(o.name),
    type: str(o.type),
    command: str(o.command),
    value: str(o.value),
    latex: str(o.latex),
    visible: o.visible !== false,
  };
}
