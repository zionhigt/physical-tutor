import { useCallback, useEffect, useRef, useState } from 'react';
import * as server from '../lib/api.js';
import { applyCommands, freezeAll, serial } from '../lib/geogebra.js';

/**
 * Panneau de l'agent, en lecture seule : rejoue les commandes de
 * agent-panel.json, ou celles qu'envoie l'agent (set_agent_panel).
 */
export default function useAgentPanel(theme, { onError }) {
  const apiRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [label, setLabel] = useState('');
  const queue = useRef(serial());
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const reloadTimer = useRef();
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  /** Vide le panneau et exécute les commandes. Renvoie le résultat de chacune. */
  const apply = useCallback(
    (commands) =>
      queue.current(async () => {
        const api = apiRef.current;
        if (!api) throw new Error("Le panneau GeoGebra de l'agent n'est pas encore chargé.");
        api.newConstruction();
        const results = await applyCommands(api, commands);
        freezeAll(api);
        return results;
      }),
    [],
  );

  const reload = useCallback(async () => {
    if (!apiRef.current || !themeRef.current) return;
    const panel = await server.getAgentPanel(themeRef.current);
    setLabel(panel.label ?? '');
    await apply((panel.objects ?? []).map((o) => o.command));
  }, [apply]);

  /** Plusieurs `panel_update` d'affilée (historique au chargement) ne déclenchent qu'un rechargement. */
  const scheduleReload = useCallback(() => {
    clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => reload().catch((err) => onErrorRef.current?.(err.message)), 150);
  }, [reload]);

  const onReady = useCallback((api) => {
    apiRef.current = api;
    api.setErrorDialogsActive?.(false);
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready && theme) scheduleReload();
  }, [ready, theme, scheduleReload]);

  return { ready, label, onReady, apply, scheduleReload };
}
