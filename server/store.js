import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';

const THEME_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAVE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const EMPTY_META = {
  session: 0,
  open: false,
  claude_session_id: null,
  // Révision du panneau apprenant, et révision vue par l'agent à sa dernière lecture.
  user_panel_rev: 0,
  user_panel_read_rev: 0,
};
const EMPTY_PANEL = { objects: [] };
const PANEL_FILES = { user: 'userPanel', agent: 'agentPanel' };

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Seul accès aux fichiers de séance. Le serveur étant le seul écrivain,
 * chaque écriture est sérialisée par thème et diffusée par l'émetteur
 * (événement 'event' pour le bus, 'status' pour les statuts éphémères).
 */
export class Store extends EventEmitter {
  constructor(config) {
    super();
    // Chaque page ouverte écoute le bus, les statuts et les thèmes.
    this.setMaxListeners(100);
    this.config = config;
    this.locks = new Map();
    this.lastIds = new Map();
  }

  // ---- Thèmes -------------------------------------------------------------

  paths(theme) {
    if (typeof theme !== 'string' || !THEME_NAME.test(theme)) {
      throw new StoreError('invalid_theme', `Nom de thème invalide : ${theme}`);
    }
    const dir = path.join(this.config.sessionsDir, theme);
    return {
      dir,
      bus: path.join(dir, 'bus.jsonl'),
      meta: path.join(dir, 'meta.json'),
      userPanel: path.join(dir, 'user-panel.json'),
      agentPanel: path.join(dir, 'agent-panel.json'),
      saves: path.join(dir, 'saves'),
    };
  }

  async listThemes() {
    try {
      const entries = await fs.readdir(this.config.sessionsDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory() && THEME_NAME.test(e.name))
        .map((e) => e.name)
        .sort();
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  async createTheme(theme) {
    const p = this.paths(theme);
    try {
      await fs.mkdir(p.dir, { recursive: false });
    } catch (err) {
      if (err.code === 'EEXIST') throw new StoreError('theme_exists', `Le thème existe déjà : ${theme}`);
      if (err.code !== 'ENOENT') throw err;
      await fs.mkdir(p.dir, { recursive: true });
    }
    await fs.writeFile(p.bus, '');
    await writeJson(p.meta, EMPTY_META);
    return theme;
  }

  async assertTheme(theme) {
    const p = this.paths(theme);
    try {
      await fs.access(p.bus);
    } catch {
      throw new StoreError('unknown_theme', `Thème inconnu : ${theme}`);
    }
    return p;
  }

  // ---- Sérialisation des écritures ----------------------------------------

  withLock(theme, fn) {
    const previous = this.locks.get(theme) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    this.locks.set(theme, next.catch(() => {}));
    return next;
  }

  // ---- meta.json ----------------------------------------------------------

  async readMeta(theme) {
    const p = await this.assertTheme(theme);
    return { ...EMPTY_META, ...(await readJson(p.meta, EMPTY_META)) };
  }

  /** Modifie meta.json sous verrou. `fn` reçoit l'état courant et renvoie le nouvel état. */
  updateMeta(theme, fn) {
    return this.withLock(theme, async () => {
      const p = await this.assertTheme(theme);
      const current = { ...EMPTY_META, ...(await readJson(p.meta, EMPTY_META)) };
      const next = { ...current, ...fn(current) };
      await writeJson(p.meta, next);
      return next;
    });
  }

  // ---- Bus ----------------------------------------------------------------

  /** Ajoute une ligne au bus. Le serveur fixe id, ts et session. */
  append(theme, event) {
    return this.withLock(theme, async () => {
      const p = await this.assertTheme(theme);
      const meta = { ...EMPTY_META, ...(await readJson(p.meta, EMPTY_META)) };
      const id = (await this.lastId(theme, p)) + 1;
      const line = { id, ts: new Date().toISOString(), session: meta.session, ...event };
      await fs.appendFile(p.bus, JSON.stringify(line) + '\n');
      this.lastIds.set(theme, id);
      this.emit('event', theme, line);
      return line;
    });
  }

  async lastId(theme, p = this.paths(theme)) {
    if (this.lastIds.has(theme)) return this.lastIds.get(theme);
    const events = await readBusFile(p.bus);
    const last = events.length ? events[events.length - 1].id : 0;
    this.lastIds.set(theme, last);
    return last;
  }

  /** Lit le bus : lignes d'id > afterId, sans les types exclus, limitées aux `limit` dernières. */
  async readBus(theme, { afterId = 0, limit, exclude = [] } = {}) {
    const p = await this.assertTheme(theme);
    let events = (await readBusFile(p.bus)).filter((e) => e.id > afterId && !exclude.includes(e.type));
    if (limit !== undefined) events = events.slice(-limit);
    return events;
  }

  // ---- Statuts éphémères (jamais écrits) ----------------------------------

  status(theme, status) {
    this.emit('status', theme, status);
  }

  /** Annonce la liste des thèmes à toutes les pages ouvertes, et le thème sur lequel basculer s'il y en a un. */
  async announceThemes(switchTo) {
    this.emit('themes', { themes: await this.listThemes(), ...(switchTo ? { switch_to: switchTo } : {}) });
  }

  // ---- Panneaux -------------------------------------------------------------

  async readPanel(theme, which) {
    const p = await this.assertTheme(theme);
    return { ...EMPTY_PANEL, ...(await readJson(p[PANEL_FILES[which]], EMPTY_PANEL)) };
  }

  /**
   * Écrit l'état du panneau apprenant (objets, fichier ouvert, état GeoGebra).
   * La révision n'avance que si les objets ont changé.
   */
  writeUserPanel(theme, state) {
    return this.withLock(theme, async () => {
      const p = await this.assertTheme(theme);
      const previous = await readJson(p.userPanel, EMPTY_PANEL);
      await writeJson(p.userPanel, state);
      const changed = panelSignature(previous) !== panelSignature(state);
      if (changed) {
        const meta = { ...EMPTY_META, ...(await readJson(p.meta, EMPTY_META)) };
        await writeJson(p.meta, { ...meta, user_panel_rev: meta.user_panel_rev + 1 });
      }
      return { changed };
    });
  }

  markUserPanelRead(theme) {
    return this.updateMeta(theme, (m) => ({ user_panel_read_rev: m.user_panel_rev }));
  }

  /** Remplace le panneau agent, après avoir sauvegardé l'état précédent s'il n'était pas vide. */
  writeAgentPanel(theme, state) {
    return this.withLock(theme, async () => {
      const p = await this.assertTheme(theme);
      const previous = await readJson(p.agentPanel, EMPTY_PANEL);
      if (previous.objects?.length) {
        const dir = path.join(p.saves, 'agent');
        await fs.mkdir(dir, { recursive: true });
        const ts = new Date().toISOString();
        await writeJson(path.join(dir, `${agentSaveId(ts)}.json`), { ts, ...previous });
      }
      await writeJson(p.agentPanel, state);
    });
  }

  // ---- Sauvegardes ----------------------------------------------------------

  /** Sauvegardes d'un panneau (`user` ou `agent`), des plus récentes aux plus anciennes, sans leur contenu. */
  async listSaves(theme, which) {
    const p = await this.assertTheme(theme);
    const dir = path.join(p.saves, which);
    let files;
    try {
      files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const saves = await Promise.all(
      files.map(async (file) => {
        const save = await readJson(path.join(dir, file), {});
        const id = file.slice(0, -'.json'.length);
        return {
          id,
          ts: save.ts,
          ...(save.label !== undefined ? { label: save.label } : {}),
          names: (save.objects ?? []).flatMap((o) => o.names ?? (o.name ? [o.name] : [])),
        };
      }),
    );
    return saves.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  }

  async readSave(theme, which, id) {
    const p = await this.assertTheme(theme);
    if (typeof id !== 'string' || !SAVE_ID.test(id)) throw new StoreError('invalid_save', `Sauvegarde invalide : ${id}`);
    const save = await readJson(path.join(p.saves, which, `${id}.json`), null);
    if (!save) throw new StoreError('unknown_save', `Sauvegarde inconnue : ${id}`);
    return { id, ...save };
  }

  /** Sauvegarde le panneau apprenant sous un nom. Un nom déjà pris est écrasé. */
  saveUserPanel(theme, name) {
    const id = slugify(name);
    if (!SAVE_ID.test(id)) return Promise.reject(new StoreError('invalid_save', `Nom de sauvegarde invalide : ${name}`));
    return this.withLock(theme, async () => {
      const p = await this.assertTheme(theme);
      const state = { ...(await readJson(p.userPanel, EMPTY_PANEL)), file: id };
      const dir = path.join(p.saves, 'user');
      await fs.mkdir(dir, { recursive: true });
      const ts = new Date().toISOString();
      await writeJson(path.join(dir, `${id}.json`), { ts, ...state });
      await writeJson(p.userPanel, state);
      return { id, ts, names: state.objects.map((o) => o.name) };
    });
  }

  // ---- Profil -------------------------------------------------------------

  async readProfile() {
    try {
      return await fs.readFile(this.config.profilePath, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return '';
      throw err;
    }
  }

  /** Remplace le contenu d'une section `## <titre>` du profil. Relit le fichier à chaque fois : l'apprenant peut l'avoir corrigé à la main. */
  updateProfileSection(section, content) {
    return this.withLock('__profile__', async () => {
      const text = await this.readProfile();
      const updated = replaceSection(text, section, content);
      await writeAtomic(this.config.profilePath, updated);
      return updated;
    });
  }
}

// ---- Utilitaires ------------------------------------------------------------

async function readBusFile(file) {
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const events = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // Ligne illisible (fichier corrigé à la main ?) : ignorée plutôt que de tout bloquer.
    }
  }
  return events;
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJson(file, value) {
  await writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

async function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, file);
}

/** Ce qui compte pour l'agent : les objets, pas le fichier ouvert ni l'état GeoGebra brut. */
function panelSignature(panel) {
  return JSON.stringify((panel?.objects ?? []).map(({ name, type, command, value, visible }) => [name, type, command, value, visible]));
}

function agentSaveId(ts) {
  // 2026-12-05T10:15:00.123Z → 20261205-101500-123
  return ts.replace(/[-:]/g, '').replace('T', '-').replace('.', '-').replace('Z', '').toLowerCase();
}

export function slugify(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.json$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

const normalize = (s) =>
  s
    .replace(/^\s*\d+[.)]\s*/, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

export function listSections(markdown) {
  return [...markdown.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) => m[1]);
}

export function replaceSection(markdown, section, content) {
  const lines = markdown.split('\n');
  const start = lines.findIndex((l) => /^##\s+/.test(l) && normalize(l.replace(/^##\s+/, '')) === normalize(section));
  if (start === -1) {
    const available = listSections(markdown).join(', ') || 'aucune';
    throw new StoreError('unknown_section', `Section inconnue : « ${section} ». Sections disponibles : ${available}.`);
  }
  let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s+/.test(l));
  if (end === -1) end = lines.length;
  const body = content.replace(/\s+$/, '');
  const replacement = [lines[start], '', ...(body ? body.split('\n') : []), ''];
  return [...lines.slice(0, start), ...replacement, ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n');
}
