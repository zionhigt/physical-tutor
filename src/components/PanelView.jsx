/**
 * Corps d'un panneau : l'applet GeoGebra Calculatrice graphique, avec sa
 * propre vue algèbre (saisie, formules en notation mathématique, curseurs).
 */
export default function PanelView({ children }) {
  return <div className="graph">{children}</div>;
}
