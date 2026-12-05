import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import { slugify } from './store.js';

const text = (value) => ({ content: [{ type: 'text', text: value }] });
const failure = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

const commandList = z.array(z.string().min(1)).min(1).max(100).describe('Commandes GeoGebra, une par élément, en syntaxe anglaise (ex. "f(x) = 20 + 60*0.9^x").');

/** Résultats GeoGebra, une ligne par commande, lisibles et courts. */
function formatResults(results = []) {
  return results
    .map((r) => {
      if (!r.ok) return `✗ ${r.command} → ${r.error || 'refusée par GeoGebra'}`;
      const values = (r.values ?? []).map((v) => v.value).filter(Boolean);
      return `✓ ${r.command}${values.length ? ` → ${values.join(' ; ')}` : ''}`;
    })
    .join('\n');
}

function formatUserPanel(panel) {
  const lines = [panel.file ? `Fichier ouvert : ${panel.file}` : 'Aucun fichier ouvert.'];
  if (!panel.objects.length) return [...lines, 'Panneau vide.'].join('\n');
  for (const o of panel.objects) {
    const hidden = o.visible === false ? ' (masqué)' : '';
    const definition = o.command ? `${o.name} = ${o.command}` : o.value;
    const value = o.command && o.value && o.value !== definition ? ` [valeur : ${o.value}]` : '';
    lines.push(`${o.name} (${o.type})${hidden} : ${definition}${value}`);
  }
  return lines.join('\n');
}

/** Pour comparer une citation et un message : casse, espaces et ponctuation autour ne comptent pas. */
function normalizeWords(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/^[\s«"'.,;:!?…]+|[\s»"'.,;:!?…]+$/g, '')
    .trim();
}

/** Outils de l'agent pour un thème donné. */
export function buildMcpServer({ store, runner, broker, theme }) {
  const server = new McpServer({ name: 'pedagogue', version: '0.1.0' });

  /** Trace dans le panneau agent, sauvegarde l'état précédent, signale le changement au bus. */
  async function drawAgentPanel(commands, label) {
    const reply = await broker.request(theme, { target: 'agent', commands });
    const results = reply.results ?? [];
    const objects = results.filter((r) => r.ok).map((r) => ({ command: r.command, names: r.labels ?? [] }));
    await store.writeAgentPanel(theme, { ...(label ? { label } : {}), objects });
    await store.append(theme, { from: 'agent', type: 'panel_update', text: label ?? '' });
    const refused = results.filter((r) => !r.ok).length;
    const summary = refused ? `${refused} commande(s) refusée(s), non tracée(s).` : 'Tout est tracé.';
    return text(`${formatResults(results)}\n${summary}`);
  }

  const guard = (fn) => async (args) => {
    try {
      return await fn(args);
    } catch (err) {
      return failure(err.message);
    }
  };

  server.registerTool(
    'read_user_panel',
    {
      description:
        "Lit le panneau GeoGebra de l'apprenant : fichier ouvert et objets (nom, type, définition, valeur). À appeler quand le message signale que le panneau a changé.",
    },
    guard(async () => {
      const panel = await store.readPanel(theme, 'user');
      await store.markUserPanelRead(theme);
      return text(formatUserPanel(panel));
    }),
  );

  server.registerTool(
    'test_geogebra',
    {
      description:
        "Exécute des commandes GeoGebra dans un bac à sable invisible, sans toucher aux panneaux, puis le vide. Renvoie pour chaque commande : acceptée ou refusée, erreur, valeur obtenue. Avec with_user_panel, les objets de l'apprenant y sont chargés d'abord (pour évaluer sa formule, ex. f(0) ou f(1000)).",
      inputSchema: { commands: commandList, with_user_panel: z.boolean().optional() },
    },
    guard(async ({ commands, with_user_panel = false }) => {
      const reply = await broker.request(theme, { target: 'sandbox', commands, withUserPanel: with_user_panel });
      return text(formatResults(reply.results));
    }),
  );

  server.registerTool(
    'set_agent_panel',
    {
      description:
        "Remplace le contenu de ton panneau GeoGebra (lecture seule pour l'apprenant) par ces commandes. L'état précédent est sauvegardé. Le libellé nomme le nouvel état, pour le retrouver avec list_saves. Teste d'abord tes commandes avec test_geogebra.",
      inputSchema: { commands: commandList, label: z.string().max(120).optional() },
    },
    guard(({ commands, label }) => drawAgentPanel(commands, label)),
  );

  server.registerTool(
    'list_saves',
    {
      description: 'Liste les sauvegardes de ton panneau, des plus récentes aux plus anciennes : identifiant, date, libellé, objets.',
      inputSchema: { limit: z.number().int().min(1).max(50).optional().describe('Nombre de sauvegardes (10 par défaut).') },
    },
    guard(async ({ limit = 10 }) => {
      const saves = (await store.listSaves(theme, 'agent')).slice(0, limit);
      if (!saves.length) return text('Aucune sauvegarde.');
      return text(saves.map((s) => `${s.id} · ${s.ts} · ${s.label || 'sans libellé'} · ${s.names.join(', ') || 'aucun objet'}`).join('\n'));
    }),
  );

  server.registerTool(
    'restore_agent_panel',
    {
      description: "Recharge une sauvegarde dans ton panneau (identifiant donné par list_saves). L'état actuel est sauvegardé avant.",
      inputSchema: { id: z.string().min(1) },
    },
    guard(async ({ id }) => {
      const save = await store.readSave(theme, 'agent', id);
      return drawAgentPanel(
        save.objects.map((o) => o.command),
        save.label,
      );
    }),
  );

  server.registerTool(
    'read_history',
    {
      description: "Renvoie les dernières lignes du bus du thème (conversation et actions), une ligne JSON par événement, sans la réflexion interne.",
      inputSchema: { limit: z.number().int().min(1).max(200).optional().describe('Nombre de lignes (20 par défaut).') },
    },
    async ({ limit = 20 }) => {
      const events = await store.readBus(theme, { limit, exclude: ['thought'] });
      return text(events.map((e) => JSON.stringify(e)).join('\n') || '(historique vide)');
    },
  );

  server.registerTool(
    'read_profile',
    { description: "Renvoie le profil d'apprenant (profil.md)." },
    async () => text((await store.readProfile()) || '(profil vide)'),
  );

  server.registerTool(
    'update_profile',
    {
      description: "Remplace le contenu d'une section du profil d'apprenant (titre de niveau 2, par exemple « Défauts récurrents »). Le titre est conservé, seul le contenu est remplacé.",
      inputSchema: {
        section: z.string().min(1).describe('Titre de la section, sans le numéro.'),
        content: z.string().describe('Nouveau contenu complet de la section, en Markdown.'),
      },
    },
    async ({ section, content }) => {
      try {
        await store.updateProfileSection(section, content);
        return text(`Section « ${section} » mise à jour.`);
      } catch (err) {
        return failure(err.message);
      }
    },
  );

  server.registerTool(
    'post_message',
    {
      description:
        "Publie un événement typé dans le chat : énoncé d'exercice (exercise), indice (hint) ou verdict sur une formule (check). Les messages ordinaires n'en ont pas besoin : écris-les directement en texte. Formules entre $…$.",
      inputSchema: {
        type: z.enum(['exercise', 'hint', 'check']),
        text: z.string().min(1).describe('Texte du message, formules entre $…$.'),
      },
    },
    async ({ type, text: body }) => {
      const event = await store.append(theme, { from: 'agent', type, text: body });
      return text(`Publié (${type}, id ${event.id}).`);
    },
  );

  // ---- Changement de thème --------------------------------------------------

  /**
   * Approbation obligatoire : les mots cités doivent figurer dans le message de
   * l'apprenant du tour en cours (ou, hors tour, dans son dernier message).
   */
  async function checkApproval(learnerWords) {
    const quote = normalizeWords(learnerWords);
    if (quote.length < 2) throw new Error("Cite les mots exacts de l'apprenant qui demandent ou approuvent ce changement de thème.");
    const texts =
      runner.learnerTexts(theme) ??
      [(await store.readBus(theme)).filter((e) => e.from === 'user' && e.type === 'message').at(-1)?.text ?? ''];
    if (!texts.some((t) => normalizeWords(t).includes(quote))) {
      throw new Error(
        "Approbation manquante : ces mots ne figurent pas dans le message de l'apprenant. Propose-lui d'abord le changement de thème et attends sa réponse, ou cite exactement sa demande s'il l'a faite.",
      );
    }
  }

  async function moveTo(target, forward) {
    const result = await runner.changeTheme(theme, { target, forward });
    const transmitted = result.forwarded ? ' Le message de l\'apprenant y est transmis à une session fraîche.' : '';
    const when = result.deferred ? 'à la fin de ce tour' : 'maintenant';
    return text(`La page bascule ${when} sur le thème « ${target} ».${transmitted} N'ajoute qu'un mot bref : la suite se passe dans ce thème.`);
  }

  const themeChangeFields = {
    learner_words: z
      .string()
      .min(1)
      .describe("Mots exacts de l'apprenant, tirés de son message en cours : sa demande explicite, ou sa réponse à ta proposition."),
    forward_message: z
      .boolean()
      .optional()
      .describe("Transmet le message de l'apprenant à une session fraîche dans le nouveau thème (quand il y demande déjà un exercice)."),
  };

  server.registerTool(
    'create_theme',
    {
      description:
        "Crée un thème et y fait basculer la page. Seulement avec l'accord de l'apprenant : s'il le demande explicitement, fais-le ; sinon propose-le et attends sa réponse. Mets le profil à jour avant si un exercice était en cours. La session en cours est close.",
      inputSchema: { name: z.string().min(1).describe('Nom du thème (ex. « suites géométriques », converti en suites-geometriques).'), ...themeChangeFields },
    },
    guard(async ({ name, learner_words, forward_message = false }) => {
      const target = slugify(name);
      if (!target) throw new Error(`Nom de thème invalide : ${name}`);
      await checkApproval(learner_words);
      if ((await store.listThemes()).includes(target)) throw new Error(`Le thème « ${target} » existe déjà : utilise switch_theme.`);
      await store.createTheme(target);
      return moveTo(target, forward_message);
    }),
  );

  server.registerTool(
    'switch_theme',
    {
      description:
        "Fait basculer la page sur un thème existant (chacun garde ses panneaux et son historique). Seulement avec l'accord de l'apprenant : s'il le demande explicitement, fais-le ; sinon propose-le et attends sa réponse. Mets le profil à jour avant si un exercice était en cours. La session en cours est close.",
      inputSchema: { theme: z.string().min(1).describe('Thème existant.'), ...themeChangeFields },
    },
    guard(async ({ theme: requested, learner_words, forward_message = false }) => {
      const themes = await store.listThemes();
      const target = themes.includes(requested) ? requested : slugify(requested);
      if (!themes.includes(target)) throw new Error(`Thème inconnu : « ${requested} ». Thèmes existants : ${themes.join(', ')}.`);
      if (target === theme) throw new Error(`La page est déjà sur le thème « ${theme} ».`);
      await checkApproval(learner_words);
      return moveTo(target, forward_message);
    }),
  );

  server.registerTool(
    'end_session',
    {
      description:
        "Clôt la session en cours (l'exercice), quand la solution est atteinte ou que l'apprenant passe au suivant. Mets le profil à jour avant. Avec forward_message, le dernier message de l'apprenant est transmis tel quel à une session fraîche (quand il demande déjà un nouveau sujet).",
      inputSchema: { forward_message: z.boolean().optional() },
    },
    async ({ forward_message = false }) => {
      const result = await runner.endSession(theme, { forward: forward_message });
      if (!result.ok) return failure(result.reason);
      if (forward_message && !result.forwarded) return text(`Session close. ${result.reason}`);
      return text(forward_message ? 'Session close. Le message sera transmis à une session fraîche.' : 'Session close.');
    },
  );

  return server;
}

/** Monte le MCP en transport HTTP, sans état : un serveur et un transport par requête. */
export function mountMcp(app, { store, runner, broker }) {
  app.post('/mcp', async (req, res) => {
    const theme = req.query.theme;
    try {
      await store.assertTheme(theme);
    } catch (err) {
      return res.status(404).json({ jsonrpc: '2.0', error: { code: -32000, message: err.message }, id: null });
    }
    const server = buildMcpServer({ store, runner, broker, theme });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const notAllowed = (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Méthode non prise en charge.' }, id: null });
  app.get('/mcp', notAllowed);
  app.delete('/mcp', notAllowed);
}
