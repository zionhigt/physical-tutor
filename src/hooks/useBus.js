import { useEffect, useRef, useState } from 'react';
import { eventsUrl } from '../lib/api.js';

/**
 * Flux SSE du thème : lignes du bus, statut de l'agent, demandes GeoGebra,
 * et liste des thèmes (avec la bascule demandée par l'agent).
 * EventSource se reconnecte seul et renvoie Last-Event-ID : rien n'est perdu.
 */
export default function useBus(theme, { onGeogebra, onPanelUpdate, onThemes } = {}) {
  const [events, setEvents] = useState([]);
  const [status, setStatus] = useState({ state: 'idle' });
  const [connected, setConnected] = useState(false);
  const handlers = useRef({});
  handlers.current = { onGeogebra, onPanelUpdate, onThemes };

  useEffect(() => {
    setEvents([]);
    setStatus({ state: 'idle' });
    if (!theme) return undefined;

    const source = new EventSource(eventsUrl(theme));
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (e) => {
      const event = JSON.parse(e.data);
      setEvents((list) => (list.length && list.at(-1).id >= event.id ? list : [...list, event]));
      if (event.type === 'panel_update') handlers.current.onPanelUpdate?.(event);
    };
    source.addEventListener('status', (e) => setStatus(JSON.parse(e.data)));
    source.addEventListener('geogebra', (e) => handlers.current.onGeogebra?.(JSON.parse(e.data)));
    source.addEventListener('themes', (e) => handlers.current.onThemes?.(JSON.parse(e.data)));
    return () => source.close();
  }, [theme]);

  return { events, status, connected };
}
