import { useState } from "react";

import { useWindowStore, windowLabel } from "../store/ui";
import { Link, useSearchParams } from "react-router-dom";

import AlertDrawer from "../components/domain/AlertDrawer";
import { glossaryEntry } from "../lib/glossary";
import { updatedAtOf } from "../lib/queryMeta";
import HelpTip from "../components/ui/HelpTip";
import MaintenancePanel from "../components/domain/MaintenancePanel";
import ToolCollection from "../components/domain/ToolCollection";
import IncidentAnalysis from "../components/domain/IncidentAnalysis";
import IncidentTable from "../components/domain/IncidentTable";
import StatusBulletin from "../components/domain/StatusBulletin";
import SlaAtRisk from "../components/domain/SlaAtRisk";
import Panel from "../components/ui/Panel";
import { StackedBar } from "../components/ui/Stat";
import { LineChart } from "../components/charts";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary, SkeletonRows } from "../components/ui/States";
import { FilterSelect, Tabs } from "../components/ui/Controls";
import { NodeStateBadge, SeverityBadge } from "../components/ui/Badge";
import { pluralS, num, plural, time } from "../lib/format";
import { nodeTypeLabel, metricMeta, METRIC_TYPES } from "../lib/vocabulary";
import {
  useAlertSummary,
  useAlerts,
  useNetworkSeries,
  useNodeStates,
  useNodes,
  useOpenAlerts,
  useTopNodes,
} from "../hooks/queries";
import useNow from "../hooks/useNow";

/**
 * Salle de supervision — NIVEAU 2 du document métier
 * (« État du réseau | Incidents en cours | Alertes | Performance |
 *   Équipements critiques »).
 *
 * Écran du Chef NOC. Sa différence avec la console du technicien n'est
 * pas cosmétique : le technicien traite des lignes, le chef de salle
 * répartit la charge et arbitre. On y trouve donc deux blocs qui
 * n'existent nulle part ailleurs — la CHARGE PAR INTERVENANT (avec la
 * ligne « non affecté » en tête, qui est la vraie alerte de management)
 * et la SANTÉ DE LA COLLECTE, parce qu'un connecteur muet rend faux tout
 * le reste de l'écran sans qu'aucun compteur ne bouge.
 *
 * S'y ajoutent les incidents iTop en danger de SLA (le seul engagement sur
 * lequel la salle peut encore agir), les équipements les plus alertants et
 * l'heure d'apparition des alertes, qui sert à dimensionner l'astreinte.
 */

const DAY_MS = 86_400_000;

const STATE_WEIGHT = { down: 3, degraded: 2, unknown: 1, silent: 1 };
const SEVERITY_WEIGHT = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };

/** Équipements en panne ∪ les plus alertants, triés par urgence, 8 au plus. */
function mergeToTreat(down = [], alerting = []) {
  const byId = new Map();
  for (const node of [...(down ?? []), ...(alerting ?? [])]) {
    if (!node?.node_id) continue;
    if (node.state !== "down" && !node.alerts) continue;
    byId.set(node.node_id, { ...byId.get(node.node_id), ...node });
  }
  const urgency = (node) =>
    (STATE_WEIGHT[node.state] ?? 0) * 100 +
    (node.alerts ? SEVERITY_WEIGHT[node.worst_severity] ?? 0 : 0) * 10 +
    Math.min(9, node.alerts ?? 0);
  return [...byId.values()].sort((a, b) => urgency(b) - urgency(a)).slice(0, 8);
}

export default function SupervisionView() {
  const now = useNow();
  // Période et filtres viennent de la barre unique (AM-30) : la page n'a
  // plus de sélecteur propre, et organisation / type s'appliquent à TOUS
  // les blocs par le périmètre commun (useScopeParams).
  const hours = useWindowStore((s) => s.hours);
  const [metric, setMetric] = useState("availability_pct");
  const [selectedId, setSelectedId] = useState(null);
  // Onglet dans l'adresse (?onglet=analyse) : le lien de la vue Direction y
  // mène directement, et le bouton « retour » du navigateur le respecte.
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("onglet") === "analyse" ? "analyse" : "exploitation";
  const setTab = (value) =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        if (value === "analyse") next.set("onglet", "analyse");
        else next.delete("onglet");
        return next;
      },
    );


  const summary = useAlertSummary();
  const nodeStates = useNodeStates();
  const series = useNetworkSeries({ metricType: metric, hours });
  const alertsQuery = useOpenAlerts({ limit: 40, kind: "technical" });
  const allAlerts = useAlerts({ limit: 1000, kind: "technical", confirmed: true });
  const topNodes = useTopNodes(8);
  const criticalNodes = useNodes({ state: "down", limit: 8, sort: "state" });
  // INC-16 : une seule liste « à traiter », sans doublon entre les équipements
  // en panne et les plus alertants.
  const toTreat = mergeToTreat(criticalNodes.data?.items, topNodes.data);

  const s = summary.data;
  const states = nodeStates.data;

  // « > 24 h » se lit sur la liste des alertes déjà chargée.
  const openAlerts = (allAlerts.data?.alerts ?? []).filter((alert) => !alert.resolved_at);
  const ageing = openAlerts.filter(
    (alert) => alert.since && now - Date.parse(alert.since) > DAY_MS,
  ).length;

  const severitySegments = [
    { key: "critical", label: "Critiques", value: s?.critical, color: "var(--sev-critical)" },
    { key: "high", label: "Majeures", value: s?.high, color: "var(--sev-high)" },
    { key: "medium", label: "Moyennes", value: s?.medium, color: "var(--sev-medium)" },
    { key: "low", label: "Mineures", value: s?.low, color: "var(--sev-low)" },
  ];

  const stateSegments = [
    { key: "down", label: "Hors service", value: states?.down, color: "var(--state-down)" },
    { key: "degraded", label: "Perturbés", value: states?.degraded, color: "var(--state-degraded)" },
    { key: "unknown", label: "Inconnus", value: states ? (states.unknown ?? 0) + (states.silent ?? 0) : null, color: "var(--ink-3)" },
    { key: "maintenance", label: "Maintenance", value: states?.maintenance, color: "var(--state-maintenance)" },
    { key: "up", label: "Normaux", value: states?.up, color: "var(--state-up)" },
  ];


  const seriesData = series.data?.points ?? [];
  const metricLabels = seriesData.map((point) => time(point.time));

  return (
    <div className="space-y-3">
      <PageHeader
        title="Salle de supervision"
        subtitle={
          tab === "analyse"
            ? "Incidents iTop sur la période choisie : engagements, causes, organisations, récurrences"
            : "Ce qui demande une action, puis l'état du réseau et de la collecte"
        }
      />

      <Tabs
        ariaLabel="Vues de la salle de supervision"
        tabs={[
          { value: "exploitation", label: "Exploitation" },
          { value: "analyse", label: "Analyse des incidents" },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "analyse" ? (
        <div role="tabpanel" aria-label="Analyse des incidents">
          <IncidentAnalysis />
        </div>
      ) : (
        <div role="tabpanel" aria-label="Exploitation" className="space-y-3">

        {/* Bulletin compact : l'état du réseau en une ligne et les six
            indicateurs clés (AM-02, AM-03, AM-04). */}
        <StatusBulletin compact />

        {/* D'abord ce qui demande une action : alertes en cours (7 col) et
            incidents en danger de SLA (5 col). */}
        <div className="grid grid-cols-12 gap-3 items-stretch">
          <div className="col-span-12 xl:col-span-7 min-w-0 flex">
            <Panel
              title="Alertes en cours"
              scope={{ period: "live" }}
              to="/alertes"
              toLabel="Toute la file"
              sources="alerts"
              flush
              className="w-full"
            >
              {/* Résumé de la file en tête de liste : un seul bloc pour les
                  alertes (anciennement deux panneaux voisins). */}
              {summary.isLoading ? (
                <SkeletonRows rows={1} columns={4} />
              ) : (
                <div
                  className="flex flex-wrap items-center gap-x-5 gap-y-2 px-(--card-pad-x) py-2 border-b"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div className="flex items-baseline gap-2">
                    <span className="stat-value" style={{ fontSize: 28 }}>
                      {num(s?.total_open)}
                    </span>
                    <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                      ouverte{pluralS(s?.total_open)}, {plural(s?.localities_affected, "site touché")}
                    </span>
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <StackedBar segments={severitySegments} height={7} />
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-[12px]">
                      {severitySegments.map((segment) => (
                        <span key={segment.key} className="inline-flex items-center gap-1.5">
                          <span className="dot" style={{ background: segment.color }} aria-hidden="true" />
                          <span style={{ color: "var(--ink-2)" }}>{segment.label}</span>
                          <span className="num">{num(segment.value)}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                  <MiniStat
                    updatedAt={updatedAtOf(summary)}
                    label="Non acquittés"
                    value={num(s?.unacknowledged)}
                    color={s?.unacknowledged ? "var(--sev-medium)" : "var(--state-up)"}
                  />
                  <MiniStat
                    updatedAt={updatedAtOf(summary)}
                    label="> 24 h"
                    value={num(ageing, "0")}
                    color={ageing ? "var(--sev-critical)" : "var(--state-up)"}
                  />
                </div>
              )}
              <QueryBoundary
                query={alertsQuery}
                skeleton={<SkeletonRows rows={5} columns={6} />}
                emptyMessage="Aucune alerte ouverte"
              >
                {(items) => (
                  <IncidentTable
                    incidents={items.slice(0, 8)}
                    selectedId={selectedId}
                    onSelect={(row) => setSelectedId(row.id)}
                  />
                )}
              </QueryBoundary>
            </Panel>
          </div>
          <div className="col-span-12 xl:col-span-5 min-w-0 flex">
            <SlaAtRisk limit={6} className="w-full" />
          </div>
        </div>

        {/* Z6 — collecte des outils (4 col) · Z7 — équipements à traiter
            (8 col, INC-16 : fusion « HS » et « les plus alertants »). La
            qualité des données (hygiène de la CMDB) vit sur Intégrations. */}
        <div className="grid grid-cols-12 gap-3 items-stretch">
          <div className="col-span-12 lg:col-span-4 min-w-0 flex">
            <ToolCollection className="w-full" />
          </div>
          <div className="col-span-12 lg:col-span-8 min-w-0 flex">
            <Panel
              title="Équipements à traiter"
              scope={{ period: "live" }}
              subtitle="hors service ou en alerte, les plus urgents en tête"
              to="/equipements?state=down"
              flush
              sources="fleet"
              className="w-full"
            >
              <QueryBoundary
                query={criticalNodes.isLoading ? criticalNodes : topNodes}
                compact
                empty={() => toTreat.length === 0}
                emptyMessage="Aucun équipement hors service ni en alerte"
              >
                {() => (
                  <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
                    {toTreat.map((node) => (
                      <li key={node.node_id}>
                        <Link
                          to={`/equipements/${encodeURIComponent(node.node_id)}`}
                          className="flex items-center gap-2 px-(--card-pad-x) py-1.5 hover:bg-[var(--surface-2)]"
                          style={{ textDecoration: "none", color: "inherit" }}
                        >
                          <NodeStateBadge state={node.state} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-[12px] truncate font-medium">{node.name}</span>
                            <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                              {node.locality || "site inconnu"}, {nodeTypeLabel(node.node_type) || "type inconnu"}
                            </span>
                          </span>
                          {node.worst_severity && node.alerts > 0 && (
                            <SeverityBadge severity={node.worst_severity} short />
                          )}
                          <span className="num text-[12px]" style={{ minWidth: 58, textAlign: "right" }}>
                            {node.alerts ? `${node.alerts} alerte${node.alerts > 1 ? "s" : ""}` : "aucune alerte"}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </QueryBoundary>
            </Panel>
          </div>
        </div>

        {/* Puis l'analyse : tendance (8 col) et parc par statut (4 col). */}
        <div className="grid grid-cols-12 gap-3 items-stretch">
          <div className="col-span-12 xl:col-span-8 min-w-0 flex">
            <Panel
              title="Tendance réseau"
              scope={{ period: "window" }}
              sources="metrics"
              subtitle={`moyenne sur ${series.data?.contributing_nodes ?? 0} équipement${pluralS(series.data?.contributing_nodes)} mesuré${pluralS(series.data?.contributing_nodes)}`}
              to="/performance"
              toLabel="Analyser"
              className="w-full"
              actions={
                <FilterSelect
                  ariaLabel="Métrique affichée"
                  value={metric}
                  onChange={setMetric}
                  options={METRIC_TYPES.map(type => ({ value: type, label: metricMeta(type).label }))}
                  width={150}
                />
              }
            >
              <QueryBoundary
                query={series}
                compact
                minHeight={196}
          empty={(data) => !data?.points?.length}
                emptyMessage="Non mesuré sur cette période"
                // AM-23 / INC-05 : un état vide dit sa cause et quoi faire.
                emptyHint={`Aucun outil branché (Zabbix, Centreon) ne publie « ${metricMeta(metric).label} » pour ce périmètre sur ${windowLabel(hours)}. Vérifiez l'écran Collecte, ou choisissez une autre mesure.`}
              >
                <LineChart
                  exportName={`tendance-${metric}-${hours}h`}
                  labels={metricLabels}
                  height={196}
                  yMax={metricMeta(metric).unit === "%" ? 100 : undefined}
                  targetLine={metricMeta(metric).target}
                  valueFormatter={(value) =>
                    `${value} ${metricMeta(metric).unit}`
                  }
                  series={[
                    {
                      label: metricMeta(metric).label,
                      data: seriesData.map((point) => point.value),
                      pointCounts: seriesData.map((point) => point.nb_nodes),
                      color: "var(--series-1)",
                    },
                  ]}
                />
              </QueryBoundary>
            </Panel>
          </div>
          <div className="col-span-12 xl:col-span-4 min-w-0 flex">
            <Panel title="Parc supervisé" to="/equipements" scope={{ period: "live" }} sources="fleet" className="w-full">
              {/* Répartition lue à côté de ses chiffres : le total, une barre
                  segmentée fine sans texte, puis la liste nom / nombre — et
                  non un anneau, où les parts proches ne se comparent pas. */}
              <div className="flex flex-col gap-3">
                <p className="flex items-baseline gap-2">
                  <span className="stat-value" style={{ fontSize: 28 }}>{num(states?.total)}</span>
                  <span className="text-[13px]" style={{ color: "var(--ink-3)" }}>équipements</span>
                </p>
                <StackedBar segments={stateSegments} height={8} title="Répartition du parc par état" />
                <ul className="space-y-1 min-w-0">
                  {stateSegments.map((segment) => (
                    <li key={segment.key} className="flex items-center gap-2 text-[14px] py-0.5">
                      <span className="dot" style={{ background: segment.color }} />
                      <span className="flex-1 truncate" style={{ color: "var(--ink-2)" }}>
                        {segment.label}
                      </span>
                      <span className="num font-semibold">{num(segment.value)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </Panel>

          </div>
        </div>

        {/* Sous le premier écran : les maintenances. L'évolution des états
            du parc est sur Performance, le classement des sites sur
            Territoire : la salle garde ici l'instantané. */}
        <MaintenancePanel />

        </div>
      )}

      <AlertDrawer
        alertKey={selectedId}
        open={Boolean(selectedId)}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}

function MiniStat({ label, value, color, updatedAt }) {
  return (
    <div>
      <div className="stat-value text-[24px]" style={{ color }}>
        {value}
      </div>
      <div className="flex items-center gap-1 text-[12px]" style={{ color: "var(--ink-3)" }}>
        {label}
        <HelpTip entry={glossaryEntry(label)} label={label} size={12} updatedAt={updatedAt} />
      </div>
    </div>
  );
}
