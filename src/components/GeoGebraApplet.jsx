import { useEffect, useRef, useState } from 'react';
import { createApplet } from '../lib/geogebra.js';

/**
 * Applet GeoGebra qui remplit son conteneur. Créé une seule fois (même en
 * StrictMode), redimensionné avec son conteneur. `onReady` reçoit l'API.
 */
export default function GeoGebraApplet({ id, params, onReady }) {
  const ref = useRef(null);
  const apiRef = useRef(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const [error, setError] = useState('');

  useEffect(() => {
    const el = ref.current;
    if (!el || el.dataset.started) return;
    el.dataset.started = '1';
    const { width, height } = el.getBoundingClientRect();
    createApplet(id, { width: Math.max(240, Math.round(width)), height: Math.max(180, Math.round(height)), ...params })
      .then((api) => {
        apiRef.current = api;
        const box = el.getBoundingClientRect();
        if (box.width > 0 && box.height > 0) api.setSize(Math.round(box.width), Math.round(box.height));
        onReadyRef.current?.(api);
      })
      .catch((err) => setError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (apiRef.current && width > 0 && height > 0) apiRef.current.setSize(Math.round(width), Math.round(height));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="ggb" ref={ref}>
      <div id={`${id}-host`} />
      {error && <p className="ggb__error">{error}</p>}
    </div>
  );
}
