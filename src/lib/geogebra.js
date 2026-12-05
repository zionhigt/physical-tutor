// Pilotage des applets GeoGebra : chargement, lecture des objets, exécution de commandes.

const DEPLOY_URL = 'https://www.geogebra.org/apps/deployggb.js';
const LOAD_TIMEOUT = 45_000;

// GeoGebra Calculatrice graphique : vue algèbre native (saisie et rendu mathématique) et graphique.
const DEFAULTS = {
  appName: 'graphing',
  language: 'fr',
  showMenuBar: false,
  showToolBar: false,
  showAlgebraInput: false,
  showResetIcon: false,
  showFullscreenButton: false,
  showZoomButtons: true,
  enableFileFeatures: false,
  enableShiftDragZoom: true,
  preventFocus: true,
  borderColor: '#FFFFFF',
};

let deployPromise;
function loadDeploy() {
  deployPromise ??= new Promise((resolve, reject) => {
    if (window.GGBApplet) return resolve(window.GGBApplet);
    const script = document.createElement('script');
    script.src = DEPLOY_URL;
    script.async = true;
    script.onload = () => resolve(window.GGBApplet);
    script.onerror = () => {
      deployPromise = undefined;
      reject(new Error("GeoGebra n'a pas pu être chargé depuis geogebra.org (connexion internet ?)."));
    };
    document.head.appendChild(script);
  });
  return deployPromise;
}

// Les applets sont créés l'un après l'autre : deployggb.js partage son chargement entre eux.
let creation = Promise.resolve();

/** Crée un applet dans l'élément d'id `${id}-host`. Résout avec son API. */
export function createApplet(id, params) {
  const run = () =>
    loadDeploy().then(
      (GGBApplet) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('GeoGebra met trop de temps à se charger.')), LOAD_TIMEOUT);
          const applet = new GGBApplet(
            {
              ...DEFAULTS,
              ...params,
              id,
              appletOnLoad: (api) => {
                clearTimeout(timer);
                resolve(api ?? window[id]);
              },
            },
            true,
          );
          applet.inject(`${id}-host`);
        }),
    );
  const created = creation.then(run, run);
  creation = created.catch(() => {});
  return created;
}

const safe = (fn, fallback = '') => {
  try {
    return fn() ?? fallback;
  } catch {
    return fallback;
  }
};

/** Liste des objets au format du CDC (nom, type, commande, valeur, LaTeX, visibilité). */
export function readObjects(api) {
  return safe(() => api.getAllObjectNames(), []).map((name) => ({
    name,
    type: safe(() => api.getObjectType(name)),
    command: safe(() => api.getCommandString(name, false)),
    value: safe(() => api.getValueString(name, false)),
    latex: safe(() => api.getLaTeXString(name)),
    visible: safe(() => api.getVisible(name), true) !== false,
  }));
}

const errorText = (err) => (typeof err === 'string' ? err : err?.message || String(err ?? '')).trim();

/**
 * Exécute les commandes une à une. Pour chacune : acceptée ou refusée,
 * message d'erreur, objets créés et leurs valeurs.
 */
export async function applyCommands(api, commands) {
  const results = [];
  for (const command of commands) {
    const before = new Set(safe(() => api.getAllObjectNames(), []));
    let ok = false;
    let error = '';
    let labels = [];
    try {
      const out =
        typeof api.asyncEvalCommandGetLabels === 'function'
          ? await api.asyncEvalCommandGetLabels(command)
          : api.evalCommandGetLabels(command);
      ok = out !== null && out !== undefined && out !== false;
      if (ok && out) labels = String(out).split(',').map((s) => s.trim()).filter(Boolean);
    } catch (err) {
      error = errorText(err);
    }
    if (ok && !labels.length) labels = safe(() => api.getAllObjectNames(), []).filter((n) => !before.has(n));
    if (!ok && !error) error = 'Commande refusée par GeoGebra (syntaxe, ou objet inconnu).';
    const values = labels.filter((n) => safe(() => api.exists(n), false)).map((name) => ({ name, value: safe(() => api.getValueString(name, false)) }));
    results.push({ command, ok, ...(error ? { error } : {}), labels, values });
  }
  return results;
}

/** Fige les objets : ni déplaçables ni sélectionnables (panneau de l'agent). */
export function freezeAll(api) {
  for (const name of safe(() => api.getAllObjectNames(), [])) safe(() => api.setFixed(name, true, false));
}

export function getBase64(api) {
  return new Promise((resolve) => {
    const sync = api.getBase64((b64) => resolve(b64));
    if (typeof sync === 'string' && sync) resolve(sync);
  });
}

export function setBase64(api, b64) {
  return new Promise((resolve) => {
    api.setBase64(b64, () => resolve());
    // Certaines versions n'appellent pas le rappel : on n'attend pas indéfiniment.
    setTimeout(resolve, 3000);
  });
}

/** File d'attente : les opérations sur un même applet ne se chevauchent jamais. */
export function serial() {
  let tail = Promise.resolve();
  return (op) => {
    const run = tail.then(op, op);
    tail = run.catch(() => {});
    return run;
  };
}
