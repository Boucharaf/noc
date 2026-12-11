import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";

import { DASH, MISSING } from "../../lib/format";
import HelpTip from "./HelpTip";
import SourceWarning from "./SourceWarning";
import { glossaryEntry } from "../../lib/glossary";
import { updatedAtOf } from "../../lib/queryMeta";

/**
 * Tuile d'indicateur.
 *
 * Trois règles tenues partout :
 *
 * 1. La valeur domine (32 px Poppins, chiffres tabulaires), le libellé est
 *    secondaire. Un exploitant lit la colonne de chiffres en balayage
 *    vertical ; des libellés aussi gros que les valeurs cassent ce
 *    balayage.
 * 2. Une cible (`target`) est affichée telle quelle, sous la valeur —
 *    un KPI sans son seuil n'est pas interprétable : « MTTR 5 h 20 » ne
 *    dit rien tant qu'on ne sait pas que l'objectif est 4 h.
 * 3. La variation est colorée selon son SENS MÉTIER, pas son signe
 *    (`invertDelta` pour les indicateurs où monter est mauvais). Un
 *    « +12 incidents » en vert est une faute d'interprétation garantie.
 *
 * Représentations facultatives, pour comprendre sans lire :
 *   `gauge`     { value, target, max, higherIsBetter, color } — jauge avec
 *               un repère d'objectif : l'écart à la cible se voit ;
 *   `spark`     valeurs des dernières 24 h — mini-courbe, avec une flèche
 *               de tendance si `delta` n'est pas fourni ;
 *   `breakdown` segments { key, label, value, color } — barre de
 *               répartition, le « pourquoi » d'un chiffre ;
 *   `help`      définition affichée au survol ou au focus du « ? ».
 *
 * Chargement (INC-36, AM-36) : `query` (une requête react-query) ou
 * `loading`. Pendant le premier chargement, la valeur est un squelette de la
 * taille du chiffre : la tuile ne saute pas et n'affiche ni « — » ni un
 * « Non évaluable » qui ne serait pas encore établi. Si la requête échoue
 * sans donnée en cache : « Échec du chargement ».
 */
function Gauge({ value, target, max = 100, color = "var(--accent)" }) {
  const clamp = (v) => Math.min(100, Math.max(0, (100 * v) / max));
  const filled = value == null || !Number.isFinite(Number(value)) ? 0 : clamp(Number(value));
  return (
    <div className="relative mt-2 mb-0.5" style={{ height: 6 }} aria-hidden="true">
      <div className="absolute inset-0 rounded-full" style={{ background: "var(--surface-3)" }} />
      <div
        className="absolute left-0 top-0 bottom-0 rounded-full"
        style={{ width: `${filled}%`, background: color, transition: "width .3s ease" }}
      />
      {target != null && (
        <div
          className="absolute"
          style={{
            left: `calc(${clamp(target)}% - 1px)`,
            top: -3,
            bottom: -3,
            width: 2,
            background: "var(--ink)",
            borderRadius: 1,
          }}
          title={`Objectif : ${target}`}
        />
      )}
    </div>
  );
}

function MiniSpark({ values, color }) {
  const points = (values ?? []).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  if (points.length < 2) return null;
  const width = 84;
  const height = 28;
  // Échelle verticale d'au moins 5 % de la valeur (et d'une unité) :
  // ramenée à son propre min/max, une variation de 69,6 à 69,7 % dessinerait
  // une envolée. Seul un changement notable doit se voir.
  const low = Math.min(...points);
  const high = Math.max(...points);
  // INC-26 : une série sans variation dessinait un trait plat et un point
  // (rouge sur « Équipements hors service ») qui se lisait comme une alerte.
  // Rien à montrer : la tendance « = stable » est écrite en clair.
  if (high === low) return null;
  const span = Math.max(high - low, Math.abs(high) * 0.05, 1);
  const min = (low + high) / 2 - span / 2;
  const coords = points.map((v, i) => [
    (i / (points.length - 1)) * width,
    height - 2 - ((v - min) / span) * (height - 4),
  ]);
  const line = coords.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} className="shrink-0" aria-hidden="true">
      <path d={line} fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx={coords.at(-1)[0]} cy={coords.at(-1)[1]} r="1.8" fill={color} />
    </svg>
  );
}

/**
 * Période des chiffres d'une tuile, lue dans son pied (« 24 h · iTop »,
 * « … · du 01/11/2026 00:00 au 25/11/2026 10:42 · … ») quand il la donne.
 */
function periodFromFooter(footer) {
  if (typeof footer !== "string") return undefined;
  const parts = footer.split(" · ");
  const range = parts.find((part) => /^du .+ au .+$/.test(part));
  if (range) return range;
  const first = parts[0];
  return first && !/équip|supervis|^KPI-/.test(first) && /\d|instantan|mois|jour|semaine|heure|période/.test(first)
    ? first
    : undefined;
}

/**
 * Provenance du chiffre pour l'aide « ? » : le pied sans sa période (déjà
 * affichée sur la ligne « Période »), en phrase : « Journal historique »,
 * « 1 200 équip. supervisés, calculé le … ».
 */
function basisFromFooter(footer) {
  if (typeof footer !== "string") return undefined;
  const period = periodFromFooter(footer);
  const text = footer.split(" · ").filter((part) => part !== period).join(", ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}

function sparkDelta(values) {
  const points = (values ?? []).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  return points.length >= 2 ? points.at(-1) - points[0] : null;
}

export default function Stat({
  label,
  value,
  unit,
  hint,
  target,
  delta,
  deltaLabel,
  invertDelta = false,
  color,
  to,
  compact = false,
  status,
  gauge,
  spark,
  breakdown,
  help,
  // Dépendance envers un outil source (INC-24) : clé de lib/sources.js.
  sources,
  // Pied de tuile standard (AM-04) : fenêtre et source, « 24 h · iTop ».
  footer,
  // Tuile mise en avant (Santé réseau, zone Z2) : fond marine ANPTIC.
  emphasis = false,
  // Sans cadre : l'indicateur se pose sur la page (bande de la Direction).
  plain = false,
  query,
  loading = false,
  // Aide : période et mise à jour, quand le pied de tuile et la requête ne
  // suffisent pas à les donner.
  period,
  updatedAt,
}) {
  const pending = loading || Boolean(query?.isLoading);
  const failed = !pending && Boolean(query?.isError) && query?.data === undefined;
  if (pending || failed) {
    value = failed ? MISSING.loadFailed : value;
    hint = failed ? "Le NOC n'a pas pu obtenir cette donnée ; elle s'affichera à la prochaine actualisation." : undefined;
    delta = null;
    spark = undefined;
    gauge = undefined;
    breakdown = undefined;
    target = pending ? undefined : target;
  }
  // INC-37 / AM-24 : chaque indicateur a son « ? », lu dans le glossaire
  // quand l'écran n'en fournit pas.
  // Fiche du glossaire ; une aide propre à l'écran (`help`) s'y ajoute en
  // remarque, ou tient lieu de fiche (objet) — KPI du référentiel.
  const base = glossaryEntry(label);
  const entry =
    help && typeof help === "object"
      ? help
      : base
        ? help
          ? { ...base, note: help }
          : base
        : help
          ? { definition: help }
          : undefined;
  if ((delta === null || delta === undefined) && spark) {
    delta = sparkDelta(spark);
    // INC-34 : la série couvre la période affichée, pas forcément 24 h.
    deltaLabel = deltaLabel ?? "Variation sur la période affichée";
  }
  const hasDelta = delta !== null && delta !== undefined && Number.isFinite(Number(delta));
  const numericDelta = hasDelta ? Number(delta) : 0;
  const improving = invertDelta ? numericDelta < 0 : numericDelta > 0;
  const flat = Math.abs(numericDelta) < 0.005;

  const deltaColor = flat
    ? "var(--ink-3)"
    : improving
      ? "var(--state-up)"
      : "var(--sev-high)";
  const DeltaIcon = numericDelta > 0 ? ArrowUpRight : ArrowDownRight;

  // Maquette : un verdict en mots (« Non évaluable », « Non mesuré ») n'est
  // pas un chiffre — plus petit et atténué, pour ne pas crier un faux KPI.
  // Pied de tuile textuel (« instantané · iTop ») : c'est une note de
  // provenance, elle va dans l'aide « ? » au lieu d'occuper une ligne sous
  // chaque chiffre. Un pied composé (lien, action) reste affiché.
  const footerText = typeof footer === "string" ? footer : null;
  const visibleFooter = footerText ? null : footer;

  const textual = !pending && typeof value === "string" && !/\d/.test(value) && value !== DASH;
  const valueSize = textual ? (compact ? 15 : 19) : compact ? 24 : plain ? 28 : 32;

  const body = (
    <>
      <div className="flex min-w-0 items-start gap-1.5">
        <span
          className="stat-label min-w-0 break-words"
          style={{ overflowWrap: "anywhere" }}
        >
          {label}
        </span>
        <HelpTip
          entry={entry}
          label={typeof label === "string" ? label : undefined}
          period={period ?? periodFromFooter(footer)}
          updatedAt={updatedAt ?? updatedAtOf(query)}
          basis={basisFromFooter(footerText)}
        />
        {status && (
          <span
            className="dot"
            style={{ background: status, width: 6, height: 6 }}
            aria-hidden="true"
          />
        )}
      </div>

      <div className="flex min-w-0 flex-wrap items-baseline gap-1 mt-1">
        <span
          className="stat-value min-w-0 break-words"
          style={{
            fontSize: valueSize,
            color: textual ? "var(--ink-3)" : color ?? "var(--ink)",
            fontWeight: textual ? 600 : 700,
            overflowWrap: "anywhere",
          }}
        >
          {pending ? (
            <>
              <span
                className="skeleton stat-value-skeleton align-middle"
                style={{ height: Math.round(valueSize * 0.8) }}
                aria-hidden="true"
              />
              <span className="sr-only">Chargement…</span>
            </>
          ) : (
            value ?? MISSING.noData
          )}
        </span>
        {unit && !pending && !failed && (
          <span className="text-[14px] font-medium" style={{ color: "var(--ink-3)" }}>
            {unit}
          </span>
        )}
        {spark && (
          <span className="ml-auto self-center">
            {/* Couleur de la TENDANCE (vert si mieux, orange si pire), pas
                celle de la valeur : 3 équipements HS stables ne sont pas une
                courbe rouge. */}
            <MiniSpark values={spark} color={hasDelta ? deltaColor : color ?? "var(--accent)"} />
          </span>
        )}
      </div>

      {gauge && <Gauge {...gauge} color={gauge.color ?? color ?? "var(--accent)"} />}
      {sources && (
        <div className="mt-1">
          <SourceWarning sources={sources} />
        </div>
      )}
      {breakdown && (
        <div className="mt-1.5">
          <StackedBar segments={breakdown} height={5} />
        </div>
      )}

      {(target || hasDelta || hint) && (
        <div className="flex items-center gap-2 mt-1 flex-wrap">
          {target && (
            <span className="text-[12px] num" style={{ color: "var(--ink-3)" }}>
              cible {target}
            </span>
          )}
          {hasDelta && (
            <span
              className="text-[12px] num inline-flex items-center gap-0.5"
              style={{ color: deltaColor }}
              title={deltaLabel ?? "Variation vs mois précédent"}
            >
              {flat ? (
                // INC-26 : « → 0 » se lisait comme une valeur ; « = » dit « stable ».
                "= stable"
              ) : (
                <>
                  <DeltaIcon size={10} aria-hidden="true" />
                  {numericDelta > 0 ? "+" : "−"}
                  {Math.abs(numericDelta).toLocaleString("fr-FR", {
                    maximumFractionDigits: 2,
                  })}
                </>
              )}
            </span>
          )}
          {hint && (
            <span
              className="text-[12px] break-words"
              style={{ color: "var(--ink-3)", overflowWrap: "anywhere" }}
            >
              {hint}
            </span>
          )}
        </div>
      )}
      {visibleFooter && (
        <div className="stat-foot mt-2 text-[12px]" style={{ color: "var(--ink-3)" }}>
          {visibleFooter}
        </div>
      )}
    </>
  );

  const className = plain
    ? `stat-plain min-w-0 ${to ? "has-link" : ""}`
    : `panel stat-tile ${compact ? "compact" : ""} min-w-0 ${
        emphasis ? "stat-emphasis" : ""
      } ${to ? "has-link hover:border-[var(--accent)] transition-colors" : ""}`;

  return (
    <div className={className} aria-busy={pending || undefined}>
      {to && (
        <Link
          to={to}
          className="stat-link"
          aria-label={`${typeof label === "string" ? label : "Indicateur"} : voir le détail`}
        />
      )}
      {body}
    </div>
  );
}

/**
 * Barre de mesure horizontale — utilisée pour CPU/RAM/couverture.
 * Le remplissage est plafonné à 100 % mais la valeur affichée ne l'est
 * pas : masquer un CPU à 140 % (relevé aberrant d'un agent) ferait
 * disparaître exactement le signal qu'on veut voir.
 */
export function Meter({ value, max = 100, color = "var(--accent)", height = 4, track }) {
  const ratio = value === null || value === undefined ? 0 : Math.min(1, Math.max(0, value / max));
  return (
    <div
      className="w-full rounded-full overflow-hidden"
      style={{ height, background: track ?? "var(--surface-3)" }}
    >
      <div
        style={{
          width: `${ratio * 100}%`,
          height: "100%",
          background: color,
          transition: "width .3s ease",
        }}
      />
    </div>
  );
}

/**
 * Répartition en une seule barre segmentée.
 * Préférée à quatre barres empilées pour les compteurs de gravité :
 * l'information utile est la PROPORTION de critique dans le total, et
 * elle se lit d'un coup d'œil sur une barre unique.
 */
export function StackedBar({ segments, height = 6, title }) {
  const total = segments.reduce((sum, segment) => sum + (segment.value || 0), 0);
  if (!total) {
    return (
      <div
        className="w-full rounded-full"
        style={{ height, background: "var(--surface-3)" }}
        title={title}
      />
    );
  }
  // Une part à zéro ne dessine rien ; les parts sont séparées par 2 px de
  // fond (pas de bordure), extrémités arrondies. Largeur proportionnelle
  // à la valeur (flex-grow), l'écart de 2 px étant pris à part égale.
  const parts = segments.filter((segment) => (segment.value || 0) > 0);
  const summary = parts
    .map((segment) => `${segment.label} : ${segment.value} (${Math.round((100 * segment.value) / total)} %)`)
    .join(", ");
  return (
    <div
      className="w-full rounded-full overflow-hidden flex"
      style={{ height, gap: 2 }}
      title={title}
      role="img"
      aria-label={`${title ? `${title}. ` : ""}${summary}`}
    >
      {parts.map((segment) => (
        <div
          key={segment.key}
          style={{
            flex: `${segment.value} 1 0`,
            minWidth: 2,
            background: segment.color,
          }}
          title={`${segment.label} : ${segment.value} (${Math.round((100 * segment.value) / total)} %)`}
        />
      ))}
    </div>
  );
}

/** Ligne libellé / valeur, pour les fiches de détail. */
export function DefRow({ label, children, mono = false }) {
  return (
    <div className="flex items-baseline gap-2 py-[3px]">
      <span
        className="text-[12px] shrink-0"
        style={{ color: "var(--ink-3)", minWidth: 108 }}
      >
        {label}
      </span>
      <span className={`text-[12.5px] min-w-0 ${mono ? "num" : ""}`}>{children ?? MISSING.notProvided}</span>
    </div>
  );
}
