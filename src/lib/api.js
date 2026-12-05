// Appels au serveur Node (relayés par Vite en développement).

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

const q = (theme) => `theme=${encodeURIComponent(theme)}`;

export const listThemes = () => request('GET', '/themes').then((d) => d.themes);
export const createTheme = (name) => request('POST', '/themes', { name }).then((d) => d.theme);

export const postMessage = (theme, text) => request('POST', `/message?${q(theme)}`, { text });

export const getUserPanel = (theme) => request('GET', `/panel/user?${q(theme)}`);
export const putUserPanel = (theme, state) => request('PUT', `/panel/user?${q(theme)}`, state);
export const getAgentPanel = (theme) => request('GET', `/panel/agent?${q(theme)}`);

export const listSaves = (theme) => request('GET', `/saves?${q(theme)}`).then((d) => d.saves);
export const getSave = (theme, id) => request('GET', `/saves?${q(theme)}&id=${encodeURIComponent(id)}`);
export const createSave = (theme, name) => request('POST', `/saves?${q(theme)}`, { name });

export const postGeogebraResult = (reply) => request('POST', '/geogebra/result', reply);

export const eventsUrl = (theme) => `/events?${q(theme)}`;

/** Même règle que le serveur pour les noms de thème et de sauvegarde. */
export function slugify(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.json$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}
