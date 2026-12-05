import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createConfig } from '../server/config.js';
import { Store, replaceSection } from '../server/store.js';

let root;
let store;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tutor-store-'));
  store = new Store(createConfig({ root }));
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe('thèmes', () => {
  it('crée, liste et refuse les doublons et les noms invalides', async () => {
    expect(await store.listThemes()).toEqual([]);
    await store.createTheme('exponentielle');
    await store.createTheme('accumulation');
    expect(await store.listThemes()).toEqual(['accumulation', 'exponentielle']);
    await expect(store.createTheme('exponentielle')).rejects.toMatchObject({ code: 'theme_exists' });
    for (const bad of ['../etc', 'Majuscule', '', 'a/b', undefined]) {
      await expect(store.createTheme(bad)).rejects.toMatchObject({ code: 'invalid_theme' });
    }
  });

  it("démarre sans session ouverte", async () => {
    await store.createTheme('expo');
    expect(await store.readMeta('expo')).toEqual({
      session: 0,
      open: false,
      claude_session_id: null,
      user_panel_rev: 0,
      user_panel_read_rev: 0,
    });
  });
});

describe('bus', () => {
  it('numérote les lignes, horodate, porte la session et diffuse chaque ajout', async () => {
    await store.createTheme('expo');
    await store.updateMeta('expo', () => ({ session: 3, open: true }));
    const seen = [];
    store.on('event', (theme, e) => seen.push([theme, e.id]));
    const a = await store.append('expo', { from: 'user', type: 'message', text: 'a' });
    const b = await store.append('expo', { from: 'agent', type: 'message', text: 'b' });
    expect([a.id, b.id]).toEqual([1, 2]);
    expect(a.session).toBe(3);
    expect(Date.parse(a.ts)).not.toBeNaN();
    expect(seen).toEqual([['expo', 1], ['expo', 2]]);
  });

  it("reprend la numérotation depuis le disque", async () => {
    await store.createTheme('expo');
    await store.append('expo', { type: 'message', text: 'a' });
    await store.append('expo', { type: 'message', text: 'b' });
    const fresh = new Store(store.config);
    expect((await fresh.append('expo', { type: 'message', text: 'c' })).id).toBe(3);
  });

  it("garde l'ordre des ajouts concurrents, une ligne entière par événement", async () => {
    await store.createTheme('expo');
    await Promise.all(Array.from({ length: 50 }, (_, i) => store.append('expo', { type: 'message', text: `m${i}` })));
    const events = await store.readBus('expo');
    expect(events.map((e) => e.id)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(events.map((e) => e.text)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i}`));
  });

  it('lit après un id, sans les types exclus, en limitant aux dernières lignes', async () => {
    await store.createTheme('expo');
    for (const type of ['message', 'thought', 'message', 'hint', 'thought']) await store.append('expo', { type });
    expect((await store.readBus('expo', { afterId: 2 })).map((e) => e.id)).toEqual([3, 4, 5]);
    expect((await store.readBus('expo', { exclude: ['thought'] })).map((e) => e.id)).toEqual([1, 3, 4]);
    expect((await store.readBus('expo', { exclude: ['thought'], limit: 2 })).map((e) => e.id)).toEqual([3, 4]);
  });

  it('refuse un thème inconnu', async () => {
    await expect(store.append('inconnu', { type: 'message' })).rejects.toMatchObject({ code: 'unknown_theme' });
  });
});

describe('profil', () => {
  const profile = ['# Profil', '', '## Acquis', '', '- Linéaire', '', '## Défauts récurrents', '', '- Variable t oubliée', '', '## Journal de progression', '', 'Une ligne par session.', ''].join('\n');

  it("remplace le contenu d'une section, en gardant les autres", () => {
    const out = replaceSection(profile, 'défauts recurrents', '- Signes inversés (2026-12-05)');
    expect(out).toContain('## Défauts récurrents\n\n- Signes inversés (2026-12-05)\n\n## Journal');
    expect(out).toContain('- Linéaire');
    expect(out).not.toContain('Variable t oubliée');
  });

  it('remplace la dernière section', () => {
    const out = replaceSection(profile, 'Journal de progression', '- 2026-12-05 · expo');
    expect(out.endsWith('## Journal de progression\n\n- 2026-12-05 · expo\n')).toBe(true);
  });

  it('ignore la numérotation des titres', () => {
    const numbered = '## 2. Acquis\n\n- Linéaire\n';
    expect(replaceSection(numbered, 'Acquis', '- Composition')).toBe('## 2. Acquis\n\n- Composition\n');
  });

  it('refuse une section inconnue en listant les sections', () => {
    expect(() => replaceSection(profile, 'Météo', 'x')).toThrow(/Acquis, Défauts récurrents, Journal de progression/);
  });

  it('écrit le profil sur disque', async () => {
    await fs.writeFile(store.config.profilePath, profile);
    await store.updateProfileSection('Acquis', '- Linéaire (2026-12-01)');
    expect(await store.readProfile()).toContain('- Linéaire (2026-12-01)');
  });
});
