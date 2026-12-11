import { HelpCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { dateTime } from "../../lib/format";
import { periodText } from "../../lib/glossary";
import { useWindowStore, windowLabel } from "../../store/ui";

/**
 * Le « ? » d'aide d'un indicateur ou d'un terme (INC-37, AM-24, AM-26, AM-33).
 *
 * `entry` (lib/glossary.js) donne la fiche : définition, calcul, source,
 * période, plus une remarque et un exemple éventuels. L'écran ajoute ce
 * qu'il est seul à connaître : `period` (période réelle des chiffres
 * affichés) et `updatedAt` (heure de calcul des données). Les cinq rubriques
 * sont toujours présentes, dans le même ordre ; une rubrique inconnue est
 * dite « non précisée » plutôt que omise. `text` reste accepté pour une
 * aide libre (définition seule).
 *
 * Un vrai bouton, et non un `title` : la bulle s'ouvre au survol ET au
 * focus, se ferme avec Échap, et son texte est relié au bouton
 * (aria-describedby) pour les lecteurs d'écran.
 *
 * La bulle est rendue dans <body>, en position fixe calculée depuis le
 * bouton : dans un tableau ou un panneau défilant, elle n'est ni coupée ni
 * source d'une barre de défilement. Elle passe au-dessus du bouton quand la
 * place manque en bas, et reste dans la largeur de l'écran.
 */
const BUBBLE_WIDTH = 300;

function placement(button) {
  const rect = button.getBoundingClientRect();
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - BUBBLE_WIDTH / 2),
    window.innerWidth - BUBBLE_WIDTH - 8,
  );
  return rect.bottom + 260 > window.innerHeight && rect.top > 260
    ? { left, bottom: window.innerHeight - rect.top + 6 }
    : { left, top: rect.bottom + 6 };
}
export default function HelpTip({ entry, text, label, period, updatedAt, basis, size = 13 }) {
  const id = useId();
  const button = useRef(null);
  const [position, setPosition] = useState(null);
  const open = () => button.current && setPosition(placement(button.current));
  const close = () => setPosition(null);
  // Position fixe : au défilement, la bulle ne suivrait plus son bouton.
  useEffect(() => {
    if (!position) return undefined;
    const onScroll = () => setPosition(null);
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [position]);
  const hours = useWindowStore((s) => s.hours);
  // `basis` : provenance du chiffre (instantané, outil source). Elle suffit
  // à justifier une aide même sans fiche de glossaire.
  const fiche = entry ?? (text ? { definition: text } : basis ? {} : null);
  if (!fiche) return null;
  const rows = [
    ["Définition", fiche.definition],
    ["Calcul", fiche.formula],
    ["Source", fiche.source],
    ...(basis ? [["Base", basis]] : []),
    ["Période", period ?? periodText(fiche.period, windowLabel(hours))],
    ["Mise à jour", updatedAt ? dateTime(updatedAt) : undefined],
  ];
  return (
    <span className="help-tip">
      <button
        ref={button}
        type="button"
        className="help-tip-btn"
        aria-label={label ? `Aide : ${label}` : "Aide"}
        aria-describedby={id}
        aria-expanded={Boolean(position)}
        onMouseEnter={open}
        onMouseLeave={close}
        onFocus={open}
        onBlur={close}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
        }}
        // Dans une tuile cliquable, le « ? » ne doit pas suivre le lien.
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <HelpCircle size={size} aria-hidden="true" />
      </button>
      {createPortal(
      <span
        role="tooltip"
        id={id}
        className="help-tip-bubble"
        style={position ? { display: "block", ...position } : undefined}
      >
        {label && <span className="help-tip-title">{label}</span>}
        <span className="help-tip-grid">
          {rows.map(([name, value]) => (
            <span key={name} className="contents">
              <span className="help-tip-key">{name}</span>
              <span className={value ? undefined : "help-tip-missing"}>
                {value ?? (name === "Mise à jour" ? "à l'affichage de l'écran" : "non précisée")}
              </span>
            </span>
          ))}
        </span>
        {fiche.note && <span className="help-tip-note">{fiche.note}</span>}
        {fiche.example && <span className="help-tip-note">Exemple : {fiche.example}</span>}
      </span>,
      document.body,
      )}
    </span>
  );
}
