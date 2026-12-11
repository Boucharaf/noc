import { useScopeStore } from "../../store/scope";
import { windowLabel, useWindowStore } from "../../store/ui";

/**
 * Pastille « périmètre · période » d'un bloc (INC-28, INC-32, INC-34).
 *
 * Chaque bloc dit ce qui s'applique à LUI : l'exploitant ne devine plus si
 * la courbe suit le filtre ou la période choisis.
 *
 *   period="window"  → la période globale (« 30 j ») ;
 *   period="live"    → « instantané » : l'état à cet instant ;
 *   period="24 h"    → une fenêtre fixe, écrite telle quelle (historique
 *                      court, par exemple) ;
 *   territorial      → le bloc ne sait filtrer que par localité (agrégats
 *                      journaliers, journal historique) : si organisation ou
 *                      type sont choisis, la pastille le signale ;
 *   place            → l'objet du bloc quand ce n'est pas le périmètre de la
 *                      barre (« cet équipement », « tout le réseau »).
 */
export default function ScopePill({ period = "live", territorial = false, place: fixedPlace }) {
  const organisation = useScopeStore((s) => s.organisation);
  const nodeType = useScopeStore((s) => s.nodeType);
  const hours = useWindowStore((s) => s.hours);
  const ignored = !fixedPlace && territorial && Boolean(organisation || nodeType);

  // Le périmètre et la période de la barre sont affichés UNE fois, en haut
  // de l'écran. Le bloc ne parle que de ce qui s'en écarte : un autre objet
  // (« cet équipement »), une autre période (« instantané », un mois), ou
  // des filtres qu'il ne sait pas appliquer. Répéter « Tout le réseau · 30 j »
  // dans chaque en-tête noyait justement ces écarts.
  const parts = [];
  if (fixedPlace) parts.push(fixedPlace);
  if (period === "live") parts.push("instantané");
  else if (period === "window") {
    if (fixedPlace) parts.push(windowLabel(hours));
  } else parts.push(period);
  if (ignored) parts.push("sans les filtres organisation et type");
  if (!parts.length) return null;

  return (
    <span
      className="text-[12px] whitespace-nowrap"
      style={{ color: ignored ? "var(--sev-medium)" : "var(--ink-3)" }}
      title={
        ignored
          ? "Ce bloc est calculé par localité : les filtres Organisation et Type ne s'y appliquent pas."
          : "Ce bloc ne suit pas la période ou le périmètre de la barre de filtres"
      }
    >
      {parts.join(", ")}
    </span>
  );
}
