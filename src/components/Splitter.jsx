import { useRef, useState } from 'react';

const STEPS = {
  vertical: { small: 2, large: 10, less: 'ArrowLeft', more: 'ArrowRight' },
  horizontal: { small: 16, large: 64, less: 'ArrowDown', more: 'ArrowUp' },
};

const bound = (limit) => (typeof limit === 'function' ? limit() : limit);

/**
 * Poignée de redimensionnement entre deux zones. Se règle à la souris, au doigt ou aux flèches du clavier.
 * - `vertical` (défaut) : barre verticale entre deux panneaux côte à côte ; `value` est la largeur de la zone
 *   de gauche, en % du parent.
 * - `horizontal` : barre horizontale entre deux zones empilées ; `value` est la hauteur de la zone du bas, en px.
 * `value` est borné entre `min` et `max` (nombres, ou fonctions quand les bornes dépendent de la mise en page).
 */
export default function Splitter({ value, onChange, min = 20, max = 80, orientation = 'vertical', label = 'Redimensionner les panneaux' }) {
  const [dragging, setDragging] = useState(false);
  const start = useRef(null);
  const horizontal = orientation === 'horizontal';
  const clamp = (v) => Math.max(bound(min), Math.min(bound(max), v));

  const onPointerDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY, value, width: e.currentTarget.parentElement.getBoundingClientRect().width };
    setDragging(true);
  };

  const onPointerMove = (e) => {
    const s = start.current;
    if (!dragging || !s) return;
    onChange(clamp(horizontal ? s.value + (s.y - e.clientY) : s.value + ((e.clientX - s.x) / s.width) * 100));
  };

  const stop = () => setDragging(false);

  const onKeyDown = (e) => {
    const keys = STEPS[orientation];
    const step = e.shiftKey ? keys.large : keys.small;
    if (e.key === keys.less) onChange(clamp(value - step));
    else if (e.key === keys.more) onChange(clamp(value + step));
    else return;
    e.preventDefault();
  };

  return (
    <button
      type="button"
      className={`splitter splitter--${orientation}${dragging ? ' is-dragging' : ''}`}
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={onKeyDown}
    >
      <span className="splitter__grip" aria-hidden="true" />
    </button>
  );
}
