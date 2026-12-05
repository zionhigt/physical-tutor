import { describe, expect, it, vi } from 'vitest';
import { UserPanelSync } from '../src/lib/userPanelSync.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Faux applet GeoGebra. Variantes :
 * - `forgetsListeners` : newConstruction et setBase64 effacent les écouteurs ;
 * - `silent` : les écouteurs ne sont jamais appelés.
 */
function fakeApplet({ forgetsListeners = false, silent = false } = {}) {
  const objects = new Map();
  const listeners = new Map();
  const fire = (type) => {
    if (silent) return;
    for (const name of listeners.get(type) ?? []) globalThis[name]?.();
  };
  const api = {
    objects,
    getAllObjectNames: () => [...objects.keys()],
    getObjectType: (n) => objects.get(n).type,
    getCommandString: () => '',
    getValueString: (n) => objects.get(n).value,
    getLaTeXString: (n) => objects.get(n).latex,
    getVisible: () => true,
    getBase64: (cb) => {
      const b64 = Buffer.from(JSON.stringify([...objects])).toString('base64');
      cb?.(b64);
      return b64;
    },
    setBase64: (b64, cb) => {
      objects.clear();
      for (const [k, v] of JSON.parse(Buffer.from(b64, 'base64').toString())) objects.set(k, v);
      if (forgetsListeners) listeners.clear();
      fire('Clear');
      cb?.();
    },
    newConstruction: () => {
      objects.clear();
      if (forgetsListeners) listeners.clear();
      fire('Clear');
    },
    /** Ce que fait l'apprenant en tapant dans la barre de saisie. */
    type(name, value, latex = value) {
      objects.set(name, { type: 'function', value, latex });
      fire('Add');
    },
  };
  for (const type of ['Add', 'Remove', 'Update', 'Rename', 'Clear']) {
    api[`register${type}Listener`] = (name) => listeners.set(type, new Set([...(listeners.get(type) ?? []), name]));
    api[`unregister${type}Listener`] = (name) => listeners.get(type)?.delete(name);
  }
  return api;
}

const b64 = (entries) => Buffer.from(JSON.stringify(entries)).toString('base64');

function setup(appletOptions, serverState = { objects: [] }) {
  const api = fakeApplet(appletOptions);
  const server = {
    getUserPanel: vi.fn(async () => serverState),
    putUserPanel: vi.fn(async () => ({ changed: true })),
    createSave: vi.fn(async (theme, name) => ({ id: name })),
    getSave: vi.fn(async () => ({ objects: [], ggb: b64([['g', { type: 'function', value: 'g(x) = 3', latex: '3' }]]) })),
  };
  const shown = [];
  const sync = new UserPanelSync({ api, server, onObjects: (o) => shown.push(o), debounceMs: 20, settleMs: 5 });
  sync.attach();
  return { api, server, sync, shown };
}

describe('synchronisation du panneau apprenant', () => {
  it("affiche tout de suite une formule saisie, puis l'envoie au serveur", async () => {
    const { api, server, sync, shown } = setup();
    await sync.switchTheme('expo');
    api.type('f', 'f(x) = 90 - 7x');
    expect(shown.at(-1).map((o) => o.name)).toEqual(['f']);
    await wait(60);
    expect(server.putUserPanel).toHaveBeenCalledTimes(1);
    const [theme, state] = server.putUserPanel.mock.calls[0];
    expect(theme).toBe('expo');
    expect(state.objects[0]).toMatchObject({ name: 'f', value: 'f(x) = 90 - 7x' });
    expect(state.ggb).toBeTruthy();
  });

  it("n'envoie rien si rien n'a changé, et ne renvoie pas au serveur l'état qu'il vient de donner", async () => {
    const { server, sync } = setup({}, { file: 'cafe', objects: [], ggb: b64([['f', { type: 'function', value: 'f(x) = 1', latex: '1' }]]) });
    await sync.switchTheme('expo');
    await sync.sync();
    await sync.sync();
    expect(server.putUserPanel).not.toHaveBeenCalled();
    expect(sync.file).toBe('cafe');
  });

  it('rattrape les changements même si GeoGebra efface ses écouteurs au chargement', async () => {
    const { api, server, sync } = setup({ forgetsListeners: true });
    await sync.switchTheme('expo'); // newConstruction : écouteurs effacés, puis réinstallés
    api.type('f', 'f(x) = x');
    await wait(60);
    expect(server.putUserPanel).toHaveBeenCalledTimes(1);
  });

  it("rattrape les changements même si les écouteurs ne se déclenchent jamais (envoi forcé ou périodique)", async () => {
    const { api, server, sync } = setup({ silent: true });
    await sync.switchTheme('expo');
    api.type('f', 'f(x) = x');
    await wait(60);
    expect(server.putUserPanel).not.toHaveBeenCalled();
    await sync.sync(); // avant l'envoi d'un message, ou à intervalle régulier
    expect(server.putUserPanel).toHaveBeenCalledTimes(1);
  });

  it("envoie le changement en cours au thème qu'on quitte, pas au nouveau", async () => {
    const { api, server, sync } = setup();
    await sync.switchTheme('expo');
    api.type('f', 'f(x) = x');
    await sync.switchTheme('autre');
    expect(server.putUserPanel.mock.calls.map(([theme]) => theme)).toEqual(['expo']);
    expect(api.objects.size).toBe(0);
  });

  it("ouvre une sauvegarde comme fichier courant, et vide sans fichier", async () => {
    const { server, sync, shown } = setup();
    await sync.switchTheme('expo');
    await sync.open('glacons-v2');
    expect(shown.at(-1).map((o) => o.name)).toEqual(['g']);
    expect(server.putUserPanel.mock.calls.at(-1)[1]).toMatchObject({ file: 'glacons-v2', objects: [{ name: 'g' }] });

    await sync.clear();
    expect(server.putUserPanel.mock.calls.at(-1)[1]).toMatchObject({ file: '', objects: [] });
  });

  it('sauvegarde sous un nom, qui devient le fichier ouvert', async () => {
    const { api, server, sync } = setup();
    await sync.switchTheme('expo');
    api.type('f', 'f(x) = x');
    const created = await sync.save('cafe');
    expect(created.id).toBe('cafe');
    expect(server.createSave).toHaveBeenCalledWith('expo', 'cafe');
    expect(sync.file).toBe('cafe');
    expect(server.putUserPanel.mock.calls.at(-1)[1].file).toBe('cafe');
  });

  it('rétablit la vue algèbre et graphique après le chargement d’un état', async () => {
    const { api, sync } = setup({}, { objects: [], ggb: b64([['f', { type: 'function', value: 'f(x) = 1', latex: '1' }]]) });
    api.setPerspective = vi.fn();
    await sync.switchTheme('expo');
    expect(api.setPerspective).toHaveBeenCalledWith('AG');
  });

  it("n'envoie rien avant qu'un thème soit chargé", async () => {
    const { api, server, sync } = setup();
    api.type('f', 'f(x) = x');
    await sync.sync();
    expect(server.putUserPanel).not.toHaveBeenCalled();
  });
});

