import { useEffect, useId, useRef, useState } from 'react';
import Panel from './Panel.jsx';
import PanelView from './PanelView.jsx';
import { FolderIcon, SaveIcon, TrashIcon } from './icons.jsx';

/** Panneau de l'apprenant : nom du fichier ouvert, Sauvegarder, Ouvrir (liste des sauvegardes) et Vider. */
export default function UserPanel({ file, plot, saves, onSave, onPick, onClear, onBlur }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const actionsRef = useRef(null);
  const menuId = useId();

  // Le menu se ferme au clic à l'extérieur et sur Échap.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (e) => {
      if (!actionsRef.current?.contains(e.target)) setMenuOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const actions = (
    <div className="panel__actions" ref={actionsRef}>
      <button type="button" className="btn" onClick={onSave}>
        <SaveIcon />
        Sauvegarder
      </button>
      <button
        type="button"
        className="btn"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        onClick={() => setMenuOpen((open) => !open)}
      >
        <FolderIcon />
        Ouvrir
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setMenuOpen(false);
          onClear();
        }}
      >
        <TrashIcon />
        Vider
      </button>

      {menuOpen && (
        <div className="menu" id={menuId}>
          {!saves.length && <p className="menu__empty">Aucune sauvegarde dans ce thème.</p>}
          {saves.map((save) => (
            <button
              key={save.id}
              type="button"
              className="menu__item"
              onClick={() => {
                setMenuOpen(false);
                onPick(save);
              }}
            >
              <span className="menu__name">{save.name}</span>
              <span className="menu__when">{save.when}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <Panel
      tone="user"
      title="Mon panneau"
      ariaLabel="Mon panneau GeoGebra"
      meta={file && <span className="panel__file" title={file}>{file}</span>}
      actions={actions}
      onBlur={onBlur}
    >
      <PanelView>{plot}</PanelView>
    </Panel>
  );
}
