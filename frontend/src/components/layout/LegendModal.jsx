import { Modal } from "../ui/Overlay";
import { NodeStateBadge, SeverityBadge } from "../ui/Badge";
import { TERMS, glossaryEntry } from "../../lib/glossary";

// Règle de chaque état (AM-25, INC-04) : ce qu'il faut pour l'afficher.
const STATE_RULES = [
  ["up", "un outil a observé l'équipement récemment et il répond. Jamais déduit de la seule absence d'alerte."],
  ["degraded", "il répond, avec des anomalies (pertes, service en défaut)."],
  ["down", "un outil confirme qu'il est injoignable."],
  ["unknown", "aucune observation récente (outil sans réponse, CMDB seule, états contradictoires). Ni en service, ni hors service : compté à part."],
  ["maintenance", "couvert par une maintenance planifiée : exclu des taux."],
];

/**
 * Légende commune du NOC : ce que veulent dire les couleurs et les mots.
 *
 * Une seule page de référence plutôt que des explications éparpillées :
 * un nouvel exploitant l'ouvre une fois et lit ensuite tous les écrans de
 * la même façon.
 */
const MEANING = [
  ["var(--state-up)", "Vert", "Tout va bien : normal, dans les délais, objectif tenu."],
  ["var(--sev-medium)", "Orange", "À surveiller : perturbé, proche du seuil, en attente."],
  ["var(--sev-critical)", "Rouge", "Action requise : hors service, critique, hors délai."],
  ["var(--state-maintenance)", "Violet", "Maintenance planifiée (iTop ou Zabbix) : coupure voulue, exclue des indicateurs."],
  ["var(--ink-3)", "Gris", "Pas de donnée : non collecté, inconnu, sans objectif."],
];

// Conventions de lecture de l'interface. Les définitions des indicateurs et
// des termes techniques ne sont PAS ici : elles sont lues dans le glossaire
// (lib/glossary.js), le même texte que les « ? » des écrans.
const GLOSSARY = [
  ["Incident", "Ticket ouvert dans iTop : une prise en charge, avec un responsable et un délai. Les incidents ne viennent que d'iTop."],
  ["Alerte", "Signal technique d'un outil de supervision (Zabbix, Centreon, NetXMS, Nagios, NSP). Elle explique un incident, elle n'en est pas un."],
  ["À revoir", "Alerte active depuis plus de 30 jours sans acquittement : équipement retiré ou alerte oubliée."],
  ["Gravité d'une alerte", "Affichée telle que l'outil la classe (« Désastre », « Majeure »…) ; la couleur suit l'échelle commune."],
  ["Mini-courbe", "Évolution sur la période choisie dans la barre de filtres."],
  ["Pastille « Balé · 30 j »", "Périmètre et période appliqués au bloc ; « instantané » = l'état à cet instant."],
  ["Repère sur une jauge", "L'objectif à atteindre (ou à ne pas dépasser)."],
];

// Indicateurs clés à côté des termes : les deux mesures de disponibilité.
const LEXICON_EXTRA = ["Parc en service", "Disponibilité"];

export default function LegendModal({ open, onClose }) {
  return (
    <Modal open={open} onClose={onClose} title="Légende du NOC" subtitle="couleurs, états et vocabulaire" width={720}>
      <div className="grid gap-4 sm:grid-cols-2">
        <section>
          <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] mb-1.5" style={{ color: "var(--ink-3)" }}>
            Couleurs
          </h3>
          <ul className="space-y-1.5">
            {MEANING.map(([color, name, text]) => (
              <li key={name} className="flex gap-2 text-[12px]">
                <span className="shrink-0 mt-[3px]" style={{ width: 12, height: 12, borderRadius: 3, background: color }} />
                <span><strong>{name}</strong> — {text}</span>
              </li>
            ))}
          </ul>

          <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] mt-3 mb-1.5" style={{ color: "var(--ink-3)" }}>
            États des équipements
          </h3>
          <ul className="space-y-1 text-[12px]">
            {STATE_RULES.map(([state, rule]) => (
              <li key={state} className="flex items-start gap-2">
                <span className="shrink-0" style={{ minWidth: 104 }}>
                  <NodeStateBadge state={state} />
                </span>
                <span style={{ color: "var(--ink-2)" }}>{rule}</span>
              </li>
            ))}
          </ul>

          <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] mt-3 mb-1.5" style={{ color: "var(--ink-3)" }}>
            Gravité (incidents et alertes)
          </h3>
          <div className="flex flex-wrap gap-1.5 text-[12px]">
            {["critical", "high", "medium", "low", "info"].map((severity) => (
              <SeverityBadge key={severity} severity={severity} />
            ))}
          </div>
        </section>

        <section>
          <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] mb-1.5" style={{ color: "var(--ink-3)" }}>
            Vocabulaire
          </h3>
          <dl className="space-y-1.5 text-[12px]">
            {GLOSSARY.map(([term, text]) => (
              <div key={term}>
                <dt className="font-semibold inline">{term} : </dt>
                <dd className="inline" style={{ color: "var(--ink-2)" }}>{text}</dd>
              </div>
            ))}
          </dl>
          <p className="text-[12px] mt-2" style={{ color: "var(--ink-3)" }}>
            Le « ? » à côté d&apos;un indicateur ou d&apos;un terme souligné s&apos;ouvre au survol ou
            au clavier : définition, calcul, source, période et dernière mise à jour.
          </p>
        </section>
      </div>

      <section className="mt-4">
        <h3 className="text-[12px] font-semibold uppercase tracking-[0.07em] mb-1.5" style={{ color: "var(--ink-3)" }}>
          Termes techniques et indicateurs clés
        </h3>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2 text-[12px]">
          {[...LEXICON_EXTRA.map((label) => [label, glossaryEntry(label)]), ...TERMS.map((entry) => [entry.term, entry])]
            .filter(([, entry]) => entry)
            .map(([name, entry]) => (
              <div key={name}>
                <dt className="font-semibold">{name}</dt>
                <dd style={{ color: "var(--ink-2)" }}>
                  {entry.definition}
                  {entry.formula && (
                    <span className="block" style={{ color: "var(--ink-3)" }}>
                      Calcul : {entry.formula}
                    </span>
                  )}
                  {entry.example && (
                    <span className="block" style={{ color: "var(--ink-3)" }}>
                      Exemple : {entry.example}
                    </span>
                  )}
                </dd>
              </div>
            ))}
        </dl>
      </section>
    </Modal>
  );
}
