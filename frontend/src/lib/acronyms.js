import { TERMS } from "./glossary";

/**
 * Sigles expliqués au survol (bulle après une seconde d'arrêt du curseur,
 * voir components/ui/AcronymHint.jsx).
 *
 * Les sigles du lexique (MTTR, SLA, CI…) reprennent la définition de
 * lib/glossary.js : une seule rédaction à tenir. Les autres sont décrits
 * ici. Les sigles restent dans les écrans, à la demande de l'agence ; cette
 * table ne sert qu'à les expliquer.
 */
const EXTRA = {
  NOC: "Network Operations Center : centre de supervision du réseau.",
  KPI: "Key Performance Indicator : indicateur clé de performance, suivi par rapport à une cible.",
  ETL: "Extract, Transform, Load : la chaîne qui lit les outils de supervision, met leurs données au même format et les charge dans le NOC.",
  HS: "Hors service : l'équipement ne répond plus.",
  CPU: "Processeur : taux d'utilisation du calcul de l'équipement.",
  RAM: "Mémoire vive : taux d'occupation de la mémoire de l'équipement.",
  IP: "Adresse réseau de l'équipement (Internet Protocol).",
  ICMP: "Internet Control Message Protocol : le « ping », qui vérifie qu'un équipement répond.",
};

const ACRONYMS = new Map(Object.entries(EXTRA));
for (const entry of TERMS) {
  // Seuls les vrais sigles (« MTTR »), pas les termes en mots (« Perturbé »).
  if (/^[A-Z]{2,6}$/.test(entry.term)) ACRONYMS.set(entry.term, entry.definition);
}

/** Explication d'un sigle, ou undefined. Accepte le pluriel (« CIs », « KPIs »). */
export function acronymText(word) {
  if (!word) return undefined;
  return ACRONYMS.get(word) ?? (word.endsWith("s") ? ACRONYMS.get(word.slice(0, -1)) : undefined);
}
