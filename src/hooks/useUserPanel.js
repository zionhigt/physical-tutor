import { useCallback, useEffect, useRef, useState } from 'react';
import * as server from '../lib/api.js';
import { UserPanelSync } from '../lib/userPanelSync.js';

const POLL_MS = 1500;

/**
 * Panneau de l'apprenant, branché sur le serveur : envoi au fil de l'eau,
 * forcé à la perte du focus et avant chaque message ; Sauvegarder, Ouvrir, Vider.
 */
export default function useUserPanel(theme, { onError }) {
  const apiRef = useRef(null);
  const syncRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [file, setFile] = useState('');
  const [saves, setSaves] = useState([]);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const onReady = useCallback((api) => {
    apiRef.current = api;
    syncRef.current = new UserPanelSync({
      api,
      server,
      onFile: setFile,
      onError: (message) => onErrorRef.current?.(message),
    });
    syncRef.current.attach();
    setReady(true);
  }, []);

  const refreshSaves = useCallback(async () => {
    const sync = syncRef.current;
    if (sync?.theme) setSaves(await server.listSaves(sync.theme));
  }, []);

  // Filet de sécurité : rattrape tout changement que les écouteurs GeoGebra n'auraient pas signalé.
  useEffect(() => {
    if (!ready) return undefined;
    const timer = setInterval(() => syncRef.current.syncQuietly(), POLL_MS);
    return () => clearInterval(timer);
  }, [ready]);

  useEffect(() => () => syncRef.current?.dispose(), []);

  useEffect(() => {
    if (!ready || !theme) return;
    syncRef.current
      .switchTheme(theme)
      .then((loaded) => loaded && refreshSaves())
      .catch((err) => onErrorRef.current?.(`Panneau du thème non chargé : ${err.message}`));
  }, [ready, theme, refreshSaves]);

  const flushNow = useCallback(() => syncRef.current?.sync(), []);
  const flushQuietly = useCallback(() => syncRef.current?.syncQuietly(), []);

  const save = useCallback(
    async (name) => {
      const created = await syncRef.current.save(name);
      await refreshSaves();
      return created;
    },
    [refreshSaves],
  );
  const open = useCallback((id) => syncRef.current.open(id), []);
  const clear = useCallback(() => syncRef.current.clear(), []);

  return { apiRef, ready, file, saves, onReady, flushNow, flushQuietly, save, open, clear };
}
