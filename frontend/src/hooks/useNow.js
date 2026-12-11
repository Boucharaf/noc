import { useEffect, useState } from "react";

/**
 * Heure courante pour le rendu, rafraîchie à intervalle régulier.
 *
 * Lire `Date.now()` pendant le rendu donne un résultat qui dépend du moment
 * où React rend le composant : un âge « > 24 h » ou le trait « maintenant »
 * ne bougeait qu'au hasard d'un autre rafraîchissement. Ici l'heure est un
 * état, mis à jour toutes les `intervalMs` (une minute par défaut).
 */
export default function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
