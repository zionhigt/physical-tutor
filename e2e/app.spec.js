import { test, expect } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const API = 'http://127.0.0.1:3101';
let seq = 0;

/** Un thème neuf par test : les tests ne se voient pas entre eux. */
async function newTheme(request) {
  const name = `e2e-${Date.now().toString(36)}-${++seq}`;
  await request.post(`${API}/themes`, { data: { name } });
  return name;
}

const appletsReady = (page) =>
  page.waitForFunction(() => window.ggbUser && window.ggbAgent && window.ggbSandbox, null, { timeout: 90_000 });

/** Ouvre la page sur ce thème et attend que les trois applets et le panneau apprenant soient chargés. */
async function open(page, theme) {
  await page.addInitScript((t) => localStorage.setItem('physical-tutor.theme', t), theme);
  const loaded = page.waitForResponse((r) => r.url().includes(`/panel/user?theme=${theme}`), { timeout: 90_000 });
  await page.goto('/');
  await appletsReady(page);
  await loaded;
  await page.waitForTimeout(500);
}

/** Ce que fait l'apprenant : taper une formule dans la ligne de saisie de sa vue algèbre. */
async function typeFormula(page, formula) {
  await page.locator('#ggbUser-host .avInputItem').click();
  await page.keyboard.type(formula);
  await page.keyboard.press('Enter');
}

const userNames = (page) => page.evaluate(() => window.ggbUser.getAllObjectNames());
const serverPanel = async (request, theme) => (await request.get(`${API}/panel/user?theme=${theme}`)).json();

/** L'agent, simulé par des appels MCP directs (ce que ferait Claude). */
async function agentTools(theme) {
  const client = new Client({ name: 'e2e', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${API}/mcp?theme=${theme}`)));
  return {
    call: async (name, args = {}) => (await client.callTool({ name, arguments: args })).content.map((b) => b.text).join(''),
    close: () => client.close(),
  };
}

test('ma saisie arrive au serveur et revient au rechargement, vue algèbre comprise', async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);
  await typeFormula(page, 'f(x)=2x+1');

  await expect.poll(async () => (await serverPanel(request, theme)).objects.map((o) => o.value)).toEqual(['f(x) = 2x + 1']);

  await page.reload();
  await appletsReady(page);
  await expect.poll(() => userNames(page)).toEqual(['f']);
  await expect(page.locator('#ggbUser-host .algebraView')).toBeVisible();
});

test('Sauvegarder, Vider puis Ouvrir', async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);
  await typeFormula(page, 'f(x)=x^2');
  const file = page.locator('.panel--user .panel__file');

  page.once('dialog', (dialog) => dialog.accept('parabole'));
  await page.getByRole('button', { name: 'Sauvegarder' }).click();
  await expect(file).toHaveText('parabole.json');

  await page.getByRole('button', { name: 'Vider' }).click();
  await expect.poll(() => userNames(page)).toEqual([]);
  await expect(file).toHaveCount(0);

  await page.getByRole('button', { name: 'Ouvrir' }).click();
  await page.getByRole('button', { name: /parabole\.json/ }).click();
  await expect.poll(() => userNames(page)).toEqual(['f']);
  await expect(file).toHaveText('parabole.json');
  await expect.poll(async () => (await serverPanel(request, theme)).file).toBe('parabole');
});

test("le panneau agent : l'agent y trace, l'apprenant ne peut rien y modifier mais peut élargir la vue algèbre", async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);
  const agent = await agentTools(theme);

  const out = await agent.call('set_agent_panel', { commands: ['a = 2', 'b = 1', 'g(x) = a x + b', 'Erreur(('], label: 'droite' });
  expect(out).toContain('✓ g(x) = a x + b → g(x) = 2 x + 1');
  expect(out).toContain('✗ Erreur((');
  await expect(page.locator('.panel--agent .panel__file')).toHaveText('droite');
  await expect(page.locator('.log-note--agent')).toContainText('droite');

  // Lecture seule : clic + frappe dans la vue algèbre, clic droit, double-clic + frappe sur la courbe.
  const graph = await page.locator('.panel--agent .graph').boundingBox();
  await page.mouse.click(graph.x + 95, graph.y + 21);
  await page.keyboard.press('End');
  await page.keyboard.type('9');
  await page.keyboard.press('Enter');
  await page.mouse.click(graph.x + graph.width - 140, graph.y + 60, { button: 'right' });
  const openMenus = await page.evaluate(() => [...document.querySelectorAll('.gwt-PopupPanel, .contextMenu')].filter((el) => el.offsetParent !== null).length);
  expect(openMenus).toBe(0);
  await page.mouse.dblclick(graph.x + graph.width - 140, graph.y + 60);
  await page.keyboard.type('7');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => [window.ggbAgent.getValue('a'), window.ggbAgent.getAllObjectNames().join(',')])).toEqual([2, 'a,b,g']);

  // La poignée élargit la vue algèbre, pour lire les longues formules.
  const avWidth = () => page.evaluate(() => document.querySelector('#ggbAgent-host .algebraView').getBoundingClientRect().width);
  const before = await avWidth();
  const handle = await page.locator('#ggbAgent-host .splitPaneDragger').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 150, handle.y + handle.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(avWidth).toBeGreaterThan(before + 100);
  await agent.close();
});

test("le bac à sable évalue la formule de l'apprenant sans toucher aux panneaux", async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);
  await typeFormula(page, 'f(x)=2x+1');
  await expect.poll(async () => (await serverPanel(request, theme)).objects.length).toBe(1);
  const agent = await agentTools(theme);

  expect(await agent.call('read_user_panel')).toContain('f (function) : f(x) = 2x + 1');
  expect(await agent.call('test_geogebra', { commands: ['f(3)'], with_user_panel: true })).toMatch(/^✓ f\(3\) → \w+ = 7$/);
  expect(await userNames(page)).toEqual(['f']);
  expect(await page.evaluate(() => window.ggbAgent.getAllObjectNames())).toEqual([]);
  await agent.close();
});

test("le chat : mon message, puis la réponse et l'indice de l'agent, formules rendues", async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);

  await page.getByLabel("Message à l'agent").fill('Bonjour #hint');
  await page.getByRole('button', { name: 'Envoyer' }).click();

  await expect(page.locator('.msg--user')).toContainText('Bonjour #hint');
  const hint = page.locator('.msg--hint');
  await expect(hint).toContainText('Indice');
  await expect(hint.locator('.katex')).toHaveCount(1);
  await expect(page.locator('.msg--agent').last()).toContainText('Écho');
  await expect(page.locator('.console__status')).toHaveText('');
});

test('la page tient dans la fenêtre, sans défilement', async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1366, height: 650 },
    { width: 1280, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(300);
    const size = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }));
    expect(size, `${viewport.width}x${viewport.height}`).toEqual(viewport);
  }
});

test("la console se redimensionne, jusqu'à ne garder que son titre et sa zone de saisie", async ({ page, request }) => {
  const theme = await newTheme(request);
  await open(page, theme);
  const consoleHeight = async () => (await page.locator('.console').boundingBox()).height;
  const handle = page.getByRole('button', { name: 'Redimensionner la console' });
  const dragTo = async (y) => {
    const b = await handle.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, y, { steps: 12 });
    await page.mouse.up();
  };
  const start = await consoleHeight();

  // Vers le haut : la console grandit.
  await dragTo((await handle.boundingBox()).y - 150);
  expect(await consoleHeight()).toBeGreaterThan(start + 100);

  // Tout en bas : titre et zone de saisie seulement.
  await dragTo(899);
  const minimum = await page.evaluate(() => {
    const el = document.querySelector('.console');
    return el.querySelector('.console__head').offsetHeight + el.querySelector('.composer').offsetHeight + 2;
  });
  expect(Math.round(await consoleHeight())).toBe(minimum);
  await expect(page.locator('.console__log')).toBeHidden();
  await expect(page.getByLabel("Message à l'agent")).toBeVisible();

  // Tout en haut : les panneaux gardent au moins 160 px, et la page ne défile toujours pas.
  await dragTo(0);
  expect((await page.locator('.workspace').boundingBox()).height).toBeGreaterThanOrEqual(159);
  await expect(page.locator('.console__log')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(900);
});

test("l'agent crée un thème à ma demande : la page y bascule et la conversation y continue", async ({ page, request }) => {
  const theme = await newTheme(request);
  const target = `${theme}-suite`;
  await open(page, theme);
  const send = async (text) => {
    await page.getByLabel("Message à l'agent").fill(text);
    await page.getByRole('button', { name: 'Envoyer' }).click();
  };

  await send('premier');
  await expect(page.locator('.msg--agent')).toHaveCount(1);
  await send(`#create:${target} passons à la suite`);

  await expect(page.locator('.theme-picker select')).toHaveValue(target);
  await expect(page.locator('.toast')).toContainText(`« ${target} »`);
  await expect(page.locator('.msg--user .prose')).toHaveText([`#create:${target} passons à la suite`]);
  await expect(page.locator('.msg--agent')).toContainText(`[Nouvelle session 1 · thème « ${target} »]`);
  expect(await page.evaluate(() => localStorage.getItem('physical-tutor.theme'))).toBe(target);
});
