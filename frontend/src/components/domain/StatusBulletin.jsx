import KpiRow from "./KpiRow";
import { useNetworkSummary } from "../../hooks/useNetworkSummary";
import { num, pct, pluralS } from "../../lib/format";

/**
 * Bulletin d'état — tête de la vue Direction.
 *
 * Ce qu'un directeur lit en premier, rédigé comme une relève de quart : le
 * taux du parc en service en grand, le verdict, puis les constats en
 * phrases. Il est posé à même la page, sans carte : c'est le seul élément
 * mis en avant de l'écran, tout le reste est volontairement plus calme.
 *
 * `compact` : version des écrans d'exploitation (Supervision, Console). Le
 * même bulletin sur une ligne et des indicateurs plus petits, pour que la
 * file de travail reste dans le premier écran : là, c'est elle l'élément
 * mis en avant, pas le taux.
 *
 * Le texte vient du même diagnostic que le bandeau de synthèse des autres
 * écrans (useNetworkSummary) : il ne dit rien que l'écran ne montre pas.
 */
const VERDICT = {
  ok: "Réseau normal",
  warn: "Réseau perturbé",
  bad: "Réseau fortement perturbé",
};

const sentence = (text) => {
  const trimmed = text.trim();
  return trimmed ? `${trimmed[0].toUpperCase()}${trimmed.slice(1)}.` : "";
};

export default function StatusBulletin({ compact = false }) {
  const summary = useNetworkSummary();

  return (
    <section className={`bulletin ${compact ? "bulletin-compact" : ""}`} aria-label="État du réseau">
      {summary ? <BulletinHead summary={summary} /> : <BulletinSkeleton />}
      <KpiRow variant={compact ? "strip-compact" : "strip"} />
    </section>
  );
}

function BulletinHead({ summary }) {
  const { tone, color, availability, parts, network } = summary;

  // Aucun équipement supervisé : pas de taux à afficher en grand, le
  // constat suffit (AM-29 : ce n'est pas un réseau « perturbé »).
  if (tone === "info") {
    return (
      <div className="bulletin-head">
        <div className="min-w-0">
          <h2 className="bulletin-title">{sentence(parts[0]).slice(0, -1)}</h2>
          <p className="bulletin-text">{parts.slice(1).map(sentence).join(" ")}</p>
        </div>
      </div>
    );
  }

  const down = network?.nodes_down ?? 0;
  const supervised = network?.nodes_supervised ?? network?.nodes_total ?? 0;
  const facts = [
    ...(tone === "ok"
      ? []
      : [`${num(down)} équipement${pluralS(down)} hors service sur ${num(supervised)} supervisé${pluralS(supervised)}`]),
    ...parts.slice(1),
  ];

  return (
    <div className="bulletin-head">
      <div className="bulletin-figure-block">
        <p className="bulletin-figure" style={{ color }}>
          {pct(availability, 1)}
        </p>
        <p className="bulletin-caption">du parc supervisé en service</p>
      </div>
      <div className="min-w-0">
        <h2 className="bulletin-title">{VERDICT[tone]}</h2>
        {facts.length > 0 && <p className="bulletin-text">{facts.map(sentence).join(" ")}</p>}
      </div>
    </div>
  );
}

function BulletinSkeleton() {
  return (
    <div className="bulletin-head" aria-busy="true">
      <span className="skeleton" style={{ width: 168, height: 44 }} aria-hidden="true" />
      <span className="skeleton" style={{ width: 360, height: 20 }} aria-hidden="true" />
      <span className="sr-only">Chargement de l'état du réseau…</span>
    </div>
  );
}
