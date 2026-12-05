/**
 * Carte d'un panneau GeoGebra : pastille de couleur, titre, infos et actions dans l'en-tête.
 * `tone` vaut `user` (bleu) ou `agent` (orange).
 */
export default function Panel({ tone, title, ariaLabel, meta, actions, children, ...rest }) {
  return (
    <section className={`card panel panel--${tone}`} aria-label={ariaLabel} {...rest}>
      <div className="panel__head">
        <div className="panel__title">
          <span className="dot" aria-hidden="true" />
          <h2>{title}</h2>
          {meta}
        </div>
        {actions}
      </div>
      <div className="panel__body">{children}</div>
    </section>
  );
}
