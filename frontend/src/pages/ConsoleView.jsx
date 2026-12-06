import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import AlertDrawer from "../components/domain/AlertDrawer";
import IncidentTable from "../components/domain/IncidentTable";
import NetworkVitals from "../components/domain/NetworkVitals";
import SlaAtRisk from "../components/domain/SlaAtRisk";
import { DashboardSummary } from "../components/domain/FleetInsights";
import Panel from "../components/ui/Panel";
import KpiRow from "../components/domain/KpiRow";
import { QueryBoundary, SkeletonRows } from "../components/ui/States";
import { PageHeader } from "../components/layout/TopBar";
import { Segmented } from "../components/ui/Controls";
import { StateDot } from "../components/ui/Badge";
import { pluralS, ageFrom, num } from "../lib/format";
import { severityMeta } from "../lib/vocabulary";
import { useWindowStore, windowLabel } from "../store/ui";
import {
  useAlertSummary,
  useNetworkKpi,
  useNodeStates,
  useNodesDown,
  useOpenAlerts,
} from "../hooks/queries";

/**
 * Console d'exploitation — NIVEAU 3 du document métier
 * (« Alertes temps réel | Incidents à traiter | Sites affectés |
 *   Historique | Actions en cours »).
 *
 * C'est l'écran du technicien NOC, celui qui reste ouvert huit heures.
 * Il est organisé autour d'UNE question : « qu'est-ce que je traite
 * maintenant ». D'où la file d'attente en pleine largeur à gauche et le
 * contexte réduit à droite — l'inverse (des vignettes partout et la file
 * reléguée en bas) est le défaut principal de l'ancienne interface.
 *
 * La file vient de /api/alerts/open et non de /api/incidents : cette
 * route renvoie déjà les incidents ouverts ET acquittés, hors fenêtres
 * de maintenance, triés par gravité puis par ancienneté — c'est-à-dire
 * exactement l'ordre de traitement, calculé par PostgreSQL.
 */
export default function ConsoleView() {

  const [queue, setQueue] = useState("todo");
  const [selectedId, setSelectedId] = useState(null);

  // Toutes les alertes techniques, acquittées ou non : les files se filtrent ici.
  const alertsQuery = useOpenAlerts({ limit: 150, acknowledged: undefined, kind: "technical" });
  const summary = useAlertSummary();
  const nodeStates = useNodeStates();
  const nodesDown = useNodesDown();
  // Les vitaux du réseau suivent la période de la barre (INC-34).
  const network = useNetworkKpi();
  const hours = useWindowStore((s) => s.hours);

  // On mémoïse à partir de `alertsQuery.data` et non d'un `?? []`
  // intermédiaire : ce dernier crée un nouveau tableau à chaque rendu,
  // ce qui invalide le useMemo en permanence et refiltre 150 lignes à
  // chaque battement d'horloge.
  const alerts = alertsQuery.data;

  const buckets = useMemo(() => {
    const list = alerts ?? [];
    // Plus de file « à moi » : les affectations sont tenues dans iTop. Les
    // files se lisent sur ce que disent les OUTILS.
    return {
      todo: list.filter((a) => !a.acknowledged),
      severe: list.filter((a) => a.severity === "critical" || a.severity === "high"),
      all: list,
    };
  }, [alerts]);

  const rows = buckets[queue] ?? [];

  const bySeverity = useMemo(() => {
    const counts = { critical: 0, high: 0, medium: 0, low: 0 };
    for (const alert of alerts ?? []) {
      if (counts[alert.severity] !== undefined) counts[alert.severity] += 1;
    }
    return counts;
  }, [alerts]);

  return (
    <div className="space-y-3.5">
      <PageHeader
        title="Console d'exploitation"
        subtitle="Alertes en cours, file de traitement et état du réseau en direct"
      />

      <DashboardSummary />

      {/* Z2 — les 6 indicateurs clés, communs aux quatre tableaux de bord
          (AM-02). La tension propre à la file (non acquittées, plus ancienne)
          est dans l'en-tête de la file de traitement. */}
      <KpiRow />

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-3.5 items-stretch">
        {/* --- File de traitement --- */}
        <div className="xl:col-span-3 min-w-0 flex">
          <Panel scope={{ period: "live" }}
            title="File de traitement"
            accent="var(--sev-critical)"
            subtitle={[
              summary.data?.oldest_unacknowledged_at
                ? `plus ancienne non acquittée : ${ageFrom(summary.data.oldest_unacknowledged_at)}`
                : "aucune alerte en attente d'acquittement",
              summary.data?.localities_affected != null
                ? `${num(summary.data.localities_affected)} site${pluralS(summary.data.localities_affected)} touché${pluralS(summary.data.localities_affected)}`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            flush
            className="w-full h-full"
            actions={
              <Segmented
                ariaLabel="Filtre de file"
                value={queue}
                onChange={setQueue}
                options={[
                  { value: "todo", label: `Non acquittées (${buckets.todo.length})` },
                  { value: "severe", label: `Critiques/majeures (${buckets.severe.length})` },
                  { value: "all", label: `Toutes (${buckets.all.length})` },
                ]}
              />
            }
          >
            <div
              style={{
                minHeight: "calc(var(--vh) - 360px)",
                maxHeight: "calc(var(--vh) - 260px)",
                overflow: "auto",
              }}
            >
              <QueryBoundary
                query={alertsQuery}
                skeleton={<SkeletonRows rows={8} columns={6} />}
                empty={() => rows.length === 0}
                emptyMessage={
                  queue === "severe"
                    ? "Aucune alerte critique ou majeure."
                    : queue === "todo"
                      ? "Toutes les alertes sont acquittées dans les outils."
                      : "Aucune alerte ouverte."
                }
                emptyHint={
                  queue === "all"
                    ? "Le réseau est normal, ou les outils ne remontent plus rien : vérifiez l'écran Collecte."
                    : undefined
                }
              >
                <IncidentTable
                  incidents={rows}
                  selectedId={selectedId}
                  onSelect={(row) => setSelectedId(row.id)}
                />
              </QueryBoundary>
            </div>
          </Panel>
        </div>

        {/* --- Contexte --- */}
        <div className="space-y-3.5 min-w-0">
          {/* En tête : les tickets à traiter avant qu'ils ne passent hors délai. */}
          <SlaAtRisk limit={5} />

          <Panel scope={{ period: "live" }}
            title="Équipements hors service"
            accent="var(--state-down)"
            to="/equipements?state=down"
            flush
          >
            <QueryBoundary
              query={nodesDown}
              compact
              emptyMessage="Aucun équipement injoignable"
              emptyHint="Un équipement est déclaré hors service sur incident bloquant ouvert ou disponibilité nulle."
            >
              {(items) => (
                <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
                  {items.slice(0, 10).map((node) => (
                    <li key={node.node_id}>
                      <Link
                        to={`/equipements/${node.node_id}`}
                        className="flex items-center gap-2 px-2.5 py-1.5 hover:bg-[var(--surface-2)]"
                        style={{ textDecoration: "none", color: "inherit" }}
                      >
                        <StateDot state="down" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12px] font-medium truncate">
                            {node.node_name}
                          </span>
                          <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                            {node.locality}
                          </span>
                        </span>
                        <span className="num text-[12px]" style={{ color: "var(--sev-critical)" }}>
                          {node.since ? ageFrom(node.since) : "Depuis : inconnu"}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </QueryBoundary>
          </Panel>

          <Panel title={`Réseau · ${windowLabel(hours)}`} to="/performance" toLabel="Analyser" scope={{ period: "window" }}>
            <div className="grid grid-cols-2 gap-2">
              <NetworkVitals
                query={network}
                hideDown
                data={network.data}
                expectedNodes={nodeStates.data?.total}
                compact
              />
            </div>
          </Panel>

          <Panel scope={{ period: "live" }} title="Répartition des alertes" flush>
            <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
              {["critical", "high", "medium", "low"].map((severity) => {
                const meta = severityMeta(severity);
                const count = bySeverity[severity];
                // `buckets.all` et non `alerts` : ce dernier vaut
                // `undefined` tant que la requête n'a pas répondu, et un
                // `.length` dessus fait planter tout l'écran au premier
                // rendu. `buckets` est memoïsé et toujours un tableau.
                const total = buckets.all.length;
                const share = total ? (count / total) * 100 : 0;
                return (
                  <li key={severity} className="flex items-center gap-2 px-2.5 py-1.5">
                    <span className="dot" style={{ background: meta.color }} />
                    <span className="text-[12px] flex-1">{meta.label}</span>
                    <div style={{ width: 60 }}>
                      <div
                        className="rounded-full overflow-hidden"
                        style={{ height: 4, background: "var(--surface-3)" }}
                      >
                        <div
                          style={{ width: `${share}%`, height: "100%", background: meta.color }}
                        />
                      </div>
                    </div>
                    <span className="num text-[12px]" style={{ width: 26, textAlign: "right" }}>
                      {count}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </div>
      </div>

      <AlertDrawer
        alertKey={selectedId}
        open={Boolean(selectedId)}
        onClose={() => setSelectedId(null)}
      />
    </div>
  );
}
