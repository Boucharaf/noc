import HelpTip from "./HelpTip";
import { glossaryEntry } from "../../lib/glossary";

/**
 * Terme technique dans un texte ou un en-tête (MTTR, SLA, CI, « ports libres
 * compris »…) : souligné en pointillé, avec son « ? » (AM-33). La fiche vient
 * du lexique de lib/glossary.js ; un terme inconnu s'affiche tel quel.
 *
 *   <Term name="TTR">TTR moyen</Term>
 */
export default function Term({ name, children, period, updatedAt }) {
  const entry = glossaryEntry(name);
  const text = children ?? name;
  if (!entry) return text;
  return (
    <span className="term">
      <span className="term-word">{text}</span>
      <HelpTip entry={entry} label={entry.term ?? name} size={11} period={period} updatedAt={updatedAt} />
    </span>
  );
}
