/**
 * Aides clavier communes (AM-26).
 *
 * `rowKeyHandler(action)` : une ligne de tableau cliquable (tabIndex=0)
 * s'active avec Entrée ou Espace comme au clic — sauf si la touche vient
 * d'un bouton ou d'un lien DANS la ligne, qui garde son propre comportement.
 */
export function rowKeyHandler(action) {
  return (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      action();
    }
  };
}
