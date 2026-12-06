import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import AvailabilityRanking from "../components/domain/AvailabilityRanking";
import NetworkVitals from "../components/domain/NetworkVitals";
import { FleetStatesChart } from "../components/domain/FleetInsights";
import Panel from "../components/ui/Panel";
import Stat from "../components/ui/Stat";
import { LineChart } from "../components/charts";
import KpiCatalogTiles from "../components/domain/KpiCatalogTiles";
import { PERMISSIONS } from "../lib/permissions";
import { usePermission } from "../hooks/useSession";
import { Meter } from "../components/ui/Stat";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary } from "../components/ui/States";
import { useWindowStore, windowLabel } from "../store/ui";
import {
  LINK_CLASS_LABEL,
  PERFORMANCE_METRICS,
  metricMeta,
  thresholdColor,
  thresholdLine,
  thresholdText,
} from "../lib/vocabulary";
import { pluralS, bandwidth, dateTime, decimal, duration, num, pct, smartTime } from "../lib/format";
import DegradedLinks from "../components/domain/DegradedLinks";
import {
  useNetworkKpi,
  useNetworkRanking,
  useNetworkSeries,
  useNodeStates,
} from "../hooks/queries";

/**
 * Performance réseau — les « KPI réseau » du document métier
 * (disponibilité, pertes, latence, bande passante).
 *
 * Deux lectures complémentaires, côte à côte :
 *
 *   · la COURBE agrégée répond à « comment se comporte le réseau » ;
 *   · le CLASSEMENT répond à « qui tire la moyenne vers le bas ».
 *
 * L'une sans l'autre est trompeuse : une latence moyenne de 40 ms peut
 * recouvrir 290 sites à 15 ms et 10 sites à 800 ms. Le classement suit
 * automatiquement le sens de la métrique — pire latence en tête, plus
 * mauvaise disponibilité en tête, plus gros débit en tête.
 */

/**
 * Valeurs de la période précédente, décalées sur les instants de la courbe.
 * Un instant sans mesure proche reste vide : rien n'est interpolé.
 */
function alignPrevious(points, previous, spanS) {
  if (!spanS) return [];
  return alignSeries(points, previous, spanS);
}

/** Valeurs d'une autre série, décalées de `shiftS`, sur les instants de `points`. */
function alignSeries(points, previous, shiftS) {
  if (!points.length) return [];
  const shifted = previous.map((point) => [Date.parse(point.time) + shiftS * 1000, point.value]);
  const times = points.map((point) => Date.parse(point.time));
  const steps = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b);
  const tolerance = Math.max(60_000, (steps[Math.floor(steps.length / 2)] ?? 0) * 0.75);
  let cursor = 0;
  return times.map((time) => {
    while (
      cursor + 1 < shifted.length &&
      Math.abs(shifted[cursor + 1][0] - time) <= Math.abs(shifted[cursor][0] - time)
    ) {
      cursor += 1;
    }
    const near = shifted[cursor];
    return near && Math.abs(near[0] - time) <= tolerance ? near[1] : null;
  });
}

const COMPANION = {
  bandwidth_in_mbps: "bandwidth_out_mbps",
  bandwidth_out_mbps: "bandwidth_in_mbps",
  latency_ms: "jitter_ms",
  jitter_ms: "latency_ms",
};

// Graphique vide : « pas publiée » et « historique en construction » ne
// demandent pas la même action (AM-36, INC-06).
const HISTORY_MESSAGES = {
  not_published: {
    title: "Mesure non publiée",
    hint: "Aucun outil branché ne publie cette mesure pour ce périmètre. Vérifier l'écran Collecte.",
  },
  building: {
    title: "Historique en construction",
    hint: "La mesure est publiée, mais les outils n'en ont pas encore d'historique sur cette période. Il se remplit à chaque cycle de collecte.",
  },
  source_error: {
    title: "Historique indisponible",
    hint: "Les outils sources n'ont pas répondu. Réessayer plus tard, ou vérifier l'écran Collecte.",
  },
};

export default function PerformancePage() {
  // Périmètre (localité, organisation, type) et période : barre unique
  // (AM-30, INC-28). La page n'a plus de « Périmètre » propre — une liste
  // plate de tous les sites — ni de second sélecteur de période.
  const hours = useWindowStore((s) => s.hours);
  const canCatalog = usePermission(PERMISSIONS.VIEW_KPI_CATALOG);
  // INC-27 : la mesure vient de l'adresse (« ?mesure=latency_ms ») quand on
  // arrive d'une tuile ; sinon Disponibilité, l'indicateur du haut de page.
  const [params, setParams] = useSearchParams();
  const asked = params.get("mesure");
  const metric = PERFORMANCE_METRICS.includes(asked) ? asked : "availability_pct";
  const setMetric = (type) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("mesure", type);
        return next;
      },
      { replace: true },
    );
  // Graphique MULTI-SÉRIES (AM-13) : la mesure compagne de même unité —
  // débit entrant avec sortant, latence avec gigue.
  const companion = COMPANION[metric];
  const [overlay, setOverlay] = useState(true);

  const nodeStates = useNodeStates();
  const network = useNetworkKpi();
  const series = useNetworkSeries({ metricType: metric, hours, sample: 15 });
  const top = useNetworkRanking({ metricType: metric, hours, sample: 15 });

  // AM-18 : lue seulement sur demande — elle double les appels aux outils.
  const [compare, setCompare] = useState(false);
  const before = useNetworkSeries({
    metricType: metric, hours, sample: 15, previous: true, enabled: compare,
  });
  const second = useNetworkSeries({
    metricType: companion ?? metric, hours, sample: 15, enabled: Boolean(companion && overlay),
  });

  const meta = metricMeta(metric);
  const points = series.data?.points ?? [];
  const beforeValues = compare
    ? alignPrevious(points, before.data?.points ?? [], before.data?.span_s)
    : null;
  const hasBefore = beforeValues?.some((value) => value !== null);
  const companionMeta = companion ? metricMeta(companion) : null;
  // Mesure compagne alignée sur les instants de la courbe principale.
  const secondValues =
    companion && overlay ? alignSeries(points, second.data?.points ?? [], 0) : null;
  const hasSecond = secondValues?.some((value) => value !== null);
  const history = series.data?.history_status;
  const emptyInfo = HISTORY_MESSAGES[history] ?? HISTORY_MESSAGES.building;

  const formatValue = (value) =>
    metric.startsWith("bandwidth")
      ? bandwidth(value)
      : `${decimal(value, meta.digits)}${meta.unit === "%" ? " %" : ` ${meta.unit}`}`;

  return (
    <div className="space-y-2.5">
      <PageHeader
        title="Performance réseau"
        subtitle={`Évolution des mesures du réseau · période ${windowLabel(hours)}`}
      />

      {/* Colonnes auto-ajustées : le nombre de tuiles dépend des mesures
          réellement collectées, la rangée ne doit pas rester à moitié vide. */}
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
        <NetworkVitals
          query={network}
          data={network.data}
          expectedNodes={nodeStates.data?.total}
          compact
        />
      </div>

      <p className="text-[12px]" style={{ color: "var(--ink-3)" }}>
        Trois mesures différentes : la tuile « Parc en service » est la part
        des équipements en service <strong>à cet instant</strong> ; le classement est une moyenne{" "}
        <strong>sur la période</strong>, pondérée par le temps supervisé (référence du NOC) ; les
        « Indicateurs NetXMS » sont calculés <strong>par NetXMS</strong> et relayés tels quels.
      </p>

      <LinksAndAgency data={network.data} />

      <AvailabilityRanking />

      <div className="flex flex-wrap gap-1">
        {PERFORMANCE_METRICS.map((type) => {
          const info = metricMeta(type);
          const active = type === metric;
          return (
            <button
              key={type}
              type="button"
              className="btn btn-sm"
              style={{
                background: active ? "var(--accent-soft)" : undefined,
                borderColor: active ? "var(--accent)" : undefined,
                color: active ? "var(--accent-ink)" : undefined,
              }}
              onClick={() => setMetric(type)}
              aria-pressed={active}
              title={info.derived ? `Calculée par le NOC : ${info.derived}` : undefined}
            >
              {info.label}
            </button>
          );
        })}
      </div>

      {canCatalog && (
        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))" }}>
          <KpiCatalogTiles ids={["KPI-19", "KPI-21", "KPI-22", "KPI-23", "KPI-24"]} />
        </div>
      )}

      <div className="grid grid-cols-12 gap-2.5">
        <div className="col-span-12 xl:col-span-8 min-w-0">
          <Panel scope={{ period: "window" }}
            title={meta.label}
            actions={
              <span className="flex items-center gap-3 text-[12px]">
                {companionMeta && (
                  <label className="flex items-center gap-1">
                    <input type="checkbox" checked={overlay} onChange={(event) => setOverlay(event.target.checked)} />
                    {companionMeta.label}
                  </label>
                )}
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={compare}
                    onChange={(event) => setCompare(event.target.checked)}
                  />
                  Période précédente
                </label>
              </span>
            }
            subtitle={
              series.data
                ? `moyenne sur ${series.data.contributing_nodes} équipement${pluralS(series.data?.contributing_nodes)} mesuré${pluralS(series.data?.contributing_nodes)}${points.length ? ` · ${hours <= 48 ? "données détaillées" : "moyennes horaires"}` : ""}${thresholdText(metric) ? ` · seuil ${LINK_CLASS_LABEL.default} : ${thresholdText(metric)}` : ""}${meta.derived ? ` · calculée : ${meta.derived}` : ""}`
                : undefined
            }
          >
            <QueryBoundary
              query={series}
              compact
              minHeight={280}
        empty={(data) => !data?.points?.length}
              emptyMessage={emptyInfo.title}
              emptyHint={emptyInfo.hint}
            >
              {history === "partial" && (
                <p className="text-[12px]" style={{ color: "var(--sev-medium)" }} role="status">
                  Historique en construction : les mesures ne couvrent pas encore la moitié de la période.
                </p>
              )}
              {compare && !before.isFetching && !hasBefore && (
                <p className="text-[12px]" style={{ color: "var(--sev-medium)" }} role="status">
                  {before.isError
                    ? "Période précédente indisponible : la source n'a pas répondu."
                    : "Aucune mesure sur la période précédente."}
                </p>
              )}
              <LineChart
                zoomable
                exportName={`performance-${metric}-${hours}h`}
                height={280}
                labels={points.map((point) => smartTime(point.time))}
                yMax={meta.unit === "%" ? 100 : undefined}
                targetLine={thresholdLine(metric)}
                valueFormatter={(value) =>
                  `${decimal(value, meta.digits)} ${meta.unit}`
                }
                legend
                series={[
                  {
                    label: `${meta.label} — moyenne`,
                    data: points.map((point) => point.value),
                    pointCounts: points.map((point) => point.nb_nodes),
                    color: meta.color,
                    fill: true,
                  },
                  ...(hasSecond
                    ? [
                        {
                          label: `${companionMeta.label} — moyenne`,
                          data: secondValues,
                          color: companionMeta.color,
                        },
                      ]
                    : []),
                  ...(hasBefore
                    ? [
                        {
                          label: "Période précédente",
                          data: beforeValues,
                          color: "var(--ink-3)",
                          dashed: true,
                        },
                      ]
                    : []),
                ]}
              />
            </QueryBoundary>
          </Panel>
        </div>

        <div className="col-span-12 xl:col-span-4 min-w-0">
          <Panel
            title={
              meta.higherIsBetter === true
                ? `Plus faible ${meta.label.toLowerCase()}`
                : meta.higherIsBetter === false
                  ? `Plus forte ${meta.label.toLowerCase()}`
                  : `Plus gros ${meta.label.toLowerCase()}`
            }
            // AM-17 : classement au 95e percentile (p95), sauf pour une mesure
            // où « plus haut est mieux » (disponibilité), classée en moyenne.
            subtitle={`${meta.higherIsBetter === true ? "moyenne" : "p95"} sur ${windowLabel(hours)} · top ${num(
              top.data?.length ?? 0,
            )}`}
            scope={{ period: "window" }}
            flush
          >
            <QueryBoundary
              query={top}
              compact
              emptyMessage="Aucun classement disponible"
            >
              {(items) => {
                const key = (item) =>
                  meta.higherIsBetter === true ? item.avg_value : item.p95_value ?? item.avg_value;
                const ranked = [...items].sort((left, right) =>
                  meta.higherIsBetter === true ? key(left) - key(right) : key(right) - key(left),
                );
                const max = Math.max(...ranked.map(key), 1);
                return (
                  <ul
                    className="divide-y"
                    style={{ borderColor: "var(--border)" }}
                  >
                    {ranked.map((item, index) => (
                      <li key={item.node_id} className="px-2.5 py-1.5">
                        <div className="flex items-baseline gap-2">
                          <span
                            className="num text-[12px]"
                            style={{ color: "var(--ink-3)", width: 16 }}
                          >
                            {index + 1}
                          </span>
                          <Link
                            to={`/equipements/${item.node_id}`}
                            className="text-[12px] font-medium truncate flex-1"
                            style={{
                              color: "var(--ink)",
                              textDecoration: "none",
                            }}
                          >
                            {item.node_name}
                          </Link>
                          <span
                            className="num text-[12px]"
                            style={{
                              color:
                                thresholdColor(metric, key(item), item.link_class) ??
                                "var(--ink)",
                            }}
                          >
                            {formatValue(key(item))}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-0.5 pl-6">
                          <span
                            className="text-[12px] flex-1 truncate"
                            style={{ color: "var(--ink-3)" }}
                          >
                            {item.site ?? item.locality}
                            {item.link_class && item.link_class !== "default"
                              ? ` · ${LINK_CLASS_LABEL[item.link_class]}`
                              : ""}
                            {meta.higherIsBetter !== true && item.p95_value != null
                              ? ` · moy. ${formatValue(item.avg_value)}`
                              : ""}{" "}
                            · max {formatValue(item.max_value)}{" "}
                            · <span className="num">{num(item.nb_points)}</span>{" "}
                            pts
                          </span>
                          <div style={{ width: 52 }}>
                            <Meter
                              value={key(item)}
                              max={max}
                              height={3}
                              color={
                                thresholdColor(metric, key(item), item.link_class) ??
                                "var(--accent)"
                              }
                            />
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                );
              }}
            </QueryBoundary>
          </Panel>
        </div>
      </div>

      <DegradedLinks />

      <FleetStatesChart height={200} />
    </div>
  );
}

/**
 * Liens et disponibilité calculée par l'agence — publiés par NetXMS
 * (état des interfaces, attributs personnalisés des nœuds). Rien n'est
 * affiché quand aucune source ne les publie sur le périmètre.
 */
/**
 * Le nombre de pannes NetXMS est-il compatible avec le MTBF affiché ? Sur
 * une année au plus, N pannes par équipement imposent un MTBF ≤ 8 760 h / N.
 * Un écart d'un facteur 2 signale un double comptage (INC-39).
 */
function agencyIncoherent(agency) {
  if (!agency?.failures || !agency.nodes || !agency.avg_mtbf_h) return false;
  const perNode = agency.failures / agency.nodes;
  return perNode >= 1 && agency.avg_mtbf_h > (2 * 8760) / perNode;
}

function LinksAndAgency({ data }) {
  const links = data?.links;
  const usage = data?.capacity_usage;
  const agency = data?.agency_availability;
  if (!links && !agency) return null;
  return (
    <div className="grid grid-cols-12 gap-2.5">
      {links && (
        <div className={`col-span-12 ${agency ? "lg:col-span-7" : ""}`}>
          <Panel
            title="Liens et interfaces"
            scope={{ period: "live" }}
            sources="links"
            subtitle={`état réel des interfaces · ${num(links.nodes)} équipement${pluralS(links.nodes)} mesuré${pluralS(links.nodes)}${
              links.unmeasured_nodes
                ? ` · ${num(links.unmeasured_nodes)} non mesuré${pluralS(links.unmeasured_nodes)}, exclus (non supervisés ou NetXMS sans réponse)`
                : ""
            }`}
          >
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
              <Stat
                compact
                label="Liens surveillés actifs"
                // INC-08 : sans lien attendu, « Non surveillé » et non « — ».
                value={links.watched ? pct(links.watched_up_pct, 2) : "Non surveillé"}
                color={
                  links.watched
                    ? thresholdColor("availability_pct", links.watched_up_pct) ?? undefined
                    : "var(--ink-3)"
                }
                hint={
                  links.watched
                    ? `${num(links.watched - links.watched_down, "0")} / ${num(links.watched, "0")} attendus actifs`
                    : "aucun lien déclaré « attendu actif » dans NetXMS"
                }
              />
              <Stat
                compact
                label="Interfaces activées actives"
                value={links.enabled_up + links.enabled_down ? pct(links.enabled_up_pct, 1) : "Non mesuré"}
                hint={`${num(links.enabled_up, "0")} / ${num(links.enabled_up + links.enabled_down, "0")} · ports libres compris`}
              />
              <Stat
                compact
                label="Liens surveillés coupés"
                // Un « 0 » vert sans lien surveillé se lisait « aucun défaut ».
                value={links.watched ? num(links.watched_down, "0") : "Non surveillé"}
                color={
                  !links.watched ? "var(--ink-3)" : links.watched_down ? "var(--sev-high)" : undefined
                }
                hint={!links.watched ? "déclarer les liens attendus dans NetXMS" : undefined}
              />
              <Stat
                compact
                label="Capacité installée"
                value={links.nodes ? bandwidth(links.capacity_bps / 1e6) : "Non mesuré"}
                hint="débit nominal des interfaces en service — pas le débit utilisé"
              />
              {/* INC-08 : capacité UTILISÉE, à part — calculée seulement là où
                  le débit (Zabbix, Centreon) et la capacité (NetXMS) d'un
                  même équipement sont connus, jamais extrapolée au parc. */}
              <Stat
                compact
                label="Capacité utilisée"
                value={usage ? bandwidth(usage.used_bps / 1e6) : "Non mesuré"}
                color={usage ? thresholdColor("bandwidth_util_pct", usage.utilisation_pct) ?? undefined : "var(--ink-3)"}
                hint={
                  usage
                    ? `${pct(usage.utilisation_pct, 1)} de ${bandwidth(usage.capacity_bps / 1e6)} · ${num(usage.nodes)} équip. dont débit et capacité sont connus`
                    : "aucun équipement dont le débit et la capacité sont tous deux mesurés"
                }
              />
            </div>
          </Panel>
        </div>
      )}
      {agency && (
        <div className={`col-span-12 ${links ? "lg:col-span-5" : ""}`}>
          <Panel scope={{ period: "live" }}
            title="Indicateurs NetXMS (calcul de l'agence)"
            // INC-42 : ce n'est PAS la disponibilité officielle du NOC ; ce
            // sont les attributs calculés dans NetXMS, relayés tels quels.
            subtitle={`attributs NetXMS, non recalculés par le NOC · ${num(agency.nodes)} équipement${pluralS(agency.nodes)}${
              agency.computed_at ? ` · calcul du ${dateTime(agency.computed_at)}` : ""
            }`}
          >
            {agencyIncoherent(agency) && (
              <p className="text-[12px] mb-2" style={{ color: "var(--sev-medium)" }} role="status">
                Incohérence : {num(agency.failures)} pannes pour {num(agency.nodes)} équipements (≈{" "}
                {num(agency.failures / agency.nodes)} chacun) ne correspond pas à un MTBF de{" "}
                {duration(agency.avg_mtbf_h * 60)}. Une même panne est probablement comptée à chaque
                alerte dans le calcul NetXMS. Le NOC compte, lui, des épisodes continus (Disponibilité,
                SLA).
              </p>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Stat
                compact
                label="Disponibilité NetXMS"
                value={pct(agency.avg_pct, 2)}
                color={thresholdColor("availability_pct", agency.avg_pct) ?? undefined}
              />
              <Stat
                compact
                label="MTTR moyen"
                value={duration(agency.avg_mttr_h != null ? agency.avg_mttr_h * 60 : null)}
                hint={`${num(agency.failures, "0")} pannes comptées`}
              />
              <Stat
                compact
                label="MTBF moyen"
                value={duration(agency.avg_mtbf_h != null ? agency.avg_mtbf_h * 60 : null)}
              />
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
