import { getBase64, readObjects, setBase64 } from './geogebra.js';

const LISTENER_TYPES = ['Add', 'Remove', 'Update', 'Rename', 'Clear'];
let instances = 0;

/**
 * Synchronise le panneau GeoGebra de l'apprenant avec le serveur.
 *
 * Ne dépend pas des écouteurs GeoGebra pour être juste : `sync()` compare
 * l'état de l'applet à celui que le serveur a reçu en dernier, et n'envoie
 * que s'il diffère. Les écouteurs (déclarés par nom, et réinstallés après
 * chaque chargement, car certaines versions les oublient) ne servent qu'à
 * réagir plus vite ; la page appelle aussi `sync()` à intervalle régulier.
 */
export class UserPanelSync {
  constructor({ api, server, onObjects = () => {}, onFile = () => {}, onError = () => {}, debounceMs = 600, settleMs = 150 }) {
    Object.assign(this, { api, server, onObjects, onFile, onError, debounceMs, settleMs });
    this.theme = null;
    this.file = '';
    this.loading = true; // aucun envoi tant qu'un thème n'est pas chargé
    this.saved = null; // signature de l'état connu du serveur
    this.shown = null; // signature de la liste affichée
    this.timer = null;
    this.chain = Promise.resolve();
    this.token = 0;
    this.errorShown = false;
    this.listener = `__ggbUserPanelChanged${++instances}`;
    globalThis[this.listener] = () => this.changed();
  }

  /** (Ré)installe les écouteurs, sans doublon. */
  attach() {
    for (const type of LISTENER_TYPES) {
      try {
        this.api[`unregister${type}Listener`]?.(this.listener);
      } catch {
        // pas encore installé
      }
      try {
        this.api[`register${type}Listener`]?.(this.listener);
      } catch {
        // version de l'API sans cet écouteur
      }
    }
  }

  /** Un objet a changé : liste à jour tout de suite, envoi après un court délai. */
  changed() {
    if (this.loading) return;
    this.refresh();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.syncQuietly(), this.debounceMs);
  }

  /** Met à jour la liste affichée si elle a changé. Renvoie les objets. */
  refresh() {
    const objects = readObjects(this.api);
    const signature = JSON.stringify(objects);
    if (signature !== this.shown) {
      this.shown = signature;
      this.onObjects(objects);
    }
    return objects;
  }

  setFile(file) {
    this.file = file;
    this.onFile(file);
  }

  /** Envoie l'état au serveur s'il a changé. Les appels sont traités l'un après l'autre. */
  sync() {
    const run = async () => {
      clearTimeout(this.timer);
      if (this.loading || !this.theme) return;
      const theme = this.theme;
      const objects = this.refresh();
      const signature = JSON.stringify([this.file, objects]);
      if (signature === this.saved) return;
      const ggb = await getBase64(this.api);
      await this.server.putUserPanel(theme, { file: this.file, objects, ggb });
      this.saved = signature;
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }

  /** Comme `sync()`, mais signale une erreur une seule fois tant qu'elle dure. */
  syncQuietly() {
    return this.sync().then(
      () => {
        this.errorShown = false;
      },
      (err) => {
        if (this.errorShown) return;
        this.errorShown = true;
        this.onError(`Sauvegarde du panneau impossible : ${err.message}`);
      },
    );
  }

  /**
   * Charge un état dans l'applet sans rien envoyer pendant le chargement.
   * `persisted` : l'état vient du serveur, inutile de le lui renvoyer.
   */
  async load(state, { persisted = false } = {}) {
    this.loading = true;
    try {
      if (state?.ggb) {
        await setBase64(this.api, state.ggb);
        // L'état chargé impose sa disposition (un ancien état « graphique seul » masquerait la vue algèbre).
        this.api.setPerspective?.('AG');
      } else {
        this.api.newConstruction();
      }
      this.attach();
      this.setFile(state?.file ?? '');
      this.shown = null;
      const objects = this.refresh();
      if (persisted) this.saved = JSON.stringify([this.file, objects]);
    } finally {
      // GeoGebra peut encore signaler le chargement juste après.
      await new Promise((resolve) => setTimeout(resolve, this.settleMs));
      this.loading = false;
    }
  }

  /** Enregistre le thème précédent, puis charge le panneau du nouveau thème. */
  async switchTheme(theme) {
    const token = ++this.token;
    await this.syncQuietly();
    this.loading = true;
    this.theme = theme;
    const state = await this.server.getUserPanel(theme);
    if (token !== this.token) return false; // un autre changement de thème a pris le relais
    await this.load(state, { persisted: true });
    return true;
  }

  /** Sauvegarder : sous le nom du fichier ouvert, ou sous un nouveau nom. */
  async save(name) {
    await this.sync();
    const created = await this.server.createSave(this.theme, name);
    this.setFile(created.id);
    await this.sync();
    return created;
  }

  /** Ouvrir : la sauvegarde remplace le panneau et devient le fichier ouvert. */
  async open(id) {
    await this.sync();
    const saved = await this.server.getSave(this.theme, id);
    await this.load({ ...saved, file: id });
    await this.sync();
  }

  /** Vider : panneau vide, plus de fichier ouvert, rien n'est sauvegardé avant. */
  async clear() {
    await this.load(null);
    await this.sync();
  }

  dispose() {
    clearTimeout(this.timer);
    delete globalThis[this.listener];
  }
}
