export class GeogebraError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Aller-retour des commandes GeoGebra entre le serveur et la page.
 *
 * L'agent n'a pas d'écran : ses commandes partent vers la page par SSE
 * (événement `geogebra`), la page les exécute dans l'applet visé et renvoie
 * le résultat par `POST /geogebra/result`, retrouvé grâce à l'identifiant.
 * Si plusieurs onglets sont ouverts, seul le dernier connecté exécute.
 */
export class GeogebraBroker {
  constructor({ timeoutMs = 15_000 } = {}) {
    this.timeoutMs = timeoutMs;
    this.executors = new Map();
    this.pending = new Map();
    this.seq = 0;
  }

  /** Enregistre une page connectée au thème. Renvoie la fonction de désinscription. */
  register(theme, send) {
    const entry = { send };
    const list = this.executors.get(theme) ?? [];
    list.push(entry);
    this.executors.set(theme, list);
    return () => {
      const current = this.executors.get(theme) ?? [];
      this.executors.set(
        theme,
        current.filter((e) => e !== entry),
      );
    };
  }

  /** Envoie une demande à la page et attend son résultat. */
  request(theme, payload) {
    const executor = this.executors.get(theme)?.at(-1);
    if (!executor) {
      return Promise.reject(
        new GeogebraError('no_page', "La page n'est pas ouverte sur ce thème : impossible d'exécuter des commandes GeoGebra."),
      );
    }
    const id = `g${++this.seq}-${Date.now().toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new GeogebraError('timeout', `La page n'a pas répondu en ${Math.round(this.timeoutMs / 1000)} s.`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      executor.send({ id, ...payload });
    });
  }

  /** Résultat renvoyé par la page. Faux si la demande est inconnue ou expirée. */
  settle(id, reply) {
    const pending = this.pending.get(id);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (reply?.error) pending.reject(new GeogebraError('page_error', reply.error));
    else pending.resolve(reply);
    return true;
  }
}
