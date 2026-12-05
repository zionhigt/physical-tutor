import Panel from './Panel.jsx';
import PanelView from './PanelView.jsx';

/**
 * GeoGebra ne sait pas rendre une vue algèbre non modifiable : un objet figé
 * (setFixed) se modifie encore d'un clic. Les clics sur la vue algèbre sont
 * coupés en CSS (`.panel--agent .algebraView`), et toute frappe au clavier
 * est arrêtée ici avant d'atteindre GeoGebra. Seule la tabulation passe,
 * pour pouvoir quitter le panneau.
 *
 * Le clic droit (menu Supprimer, Paramètres…) est bloqué ici aussi, et non par
 * `enableRightClick: false` : ce réglage fige la poignée qui élargit la vue
 * algèbre, utile pour lire les longues formules.
 */
const blockRightClick = (e) => {
  if (e.type !== 'contextmenu' && e.button !== 2) return;
  e.preventDefault();
  e.stopPropagation();
};

const blockKeys = (e) => {
  if (e.key === 'Tab') return;
  e.preventDefault();
  e.stopPropagation();
};

const blockInput = (e) => {
  e.preventDefault();
  e.stopPropagation();
};

/** Panneau de l'agent : lecture seule pour l'apprenant. Le libellé de l'état courant s'affiche à côté du titre. */
export default function AgentPanel({ label, plot }) {
  return (
    <Panel
      tone="agent"
      title="Panneau de l'agent"
      ariaLabel="Panneau GeoGebra de l'agent (lecture seule)"
      meta={label && <span className="panel__file" title={label}>{label}</span>}
      onKeyDownCapture={blockKeys}
      onKeyPressCapture={blockKeys}
      onKeyUpCapture={blockKeys}
      onBeforeInputCapture={blockInput}
      onPasteCapture={blockInput}
      onPointerDownCapture={blockRightClick}
      onMouseDownCapture={blockRightClick}
      onContextMenuCapture={blockRightClick}
    >
      <PanelView>{plot}</PanelView>
    </Panel>
  );
}
