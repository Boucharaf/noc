import { useMemo, useState } from "react";

import AlertDrawer from "../components/domain/AlertDrawer";
import DownNodesPanel from "../components/domain/DownNodesPanel";
import MaintenancePanel from "../components/domain/MaintenancePanel";
import OpenInterventions from "../components/domain/OpenInterventions";
import ToolCollection from "../components/domain/ToolCollection";
import IncidentTable from "../components/domain/IncidentTable";
import NetworkVitals from "../components/domain/NetworkVitals";
import SlaAtRisk from "../components/domain/SlaAtRisk";
import StatusBulletin from "../components/domain/StatusBulletin";
import Panel from "../components/ui/Panel";
import { QueryBoundary, SkeletonRows } from "../components/ui/States";
import { PageHeader } from "../components/layout/TopBar";
import { Segmented } from "../components/ui/Controls";
import { pluralS, ageFrom, num } from "../lib/format";
import {
  useAlertSummary,
  useNetworkKpi,
  useNodeStates,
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
 * Le contexte, à droite, répond à « pourquoi » et « qui s'en occupe » :
 * SLA en danger, collecte des outils (une file vide n'est rassurante que si
 * les outils parlent), équipements hors service, interventions en cours sur
 * le terrain, maintenances, vitaux du réseau.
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
  // Les vitaux du réseau suivent la période de la barre (INC-34).
  const network = useNetworkKpi();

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

  return (
    <div className="space-y-3">
      <PageHeader
        title="Console d'exploitation"
        subtitle="Ce qui est à traiter maintenant, et l'état du réseau en direct"
      />

      {/* Bulletin compact : l'état du réseau en une ligne et les six
          indicateurs clés (AM-02). Ici, l'élément mis en avant est la file
          de traitement juste dessous : le bulletin reste discret. */}
      <StatusBulletin compact />

      <div className="grid grid-cols-1 xl:grid-cols-4 gap-3 items-stretch">
        {/* --- File de traitement --- */}
        <div className="xl:col-span-3 min-w-0 flex">
          <Panel scope={{ period: "live" }}
            title="File de traitement"
            subtitle={[
              summary.data?.oldest_unacknowledged_at
                ? `plus ancienne non acquittée : ${ageFrom(summary.data.oldest_unacknowledged_at)}`
                : "aucune alerte en attente d'acquittement",
              summary.data?.localities_affected != null
                ? `${num(summary.data.localities_affected)} site${pluralS(summary.data.localities_affected)} touché${pluralS(summary.data.localities_affected)}`
                : null,
            ]
              .filter(Boolean)
              .join(", ")}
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
        <div className="space-y-3 min-w-0">
          {/* En tête : les tickets à traiter avant qu'ils ne passent hors délai. */}
          <SlaAtRisk limit={5} />

          {/* Un outil muet vide la file sans bruit : la collecte vient
              juste sous les SLA, avant tout le reste. */}
          <ToolCollection />

          <DownNodesPanel limit={8} />

          {/* « Actions en cours » du document métier : un agent est-il déjà
              sur place ? Puis les maintenances, qui expliquent un silence. */}
          <OpenInterventions limit={5} />

          <MaintenancePanel limit={4} />

          <Panel title="Vitaux du réseau" to="/performance" toLabel="Analyser" scope={{ period: "window" }}>
            <div className="grid grid-cols-2 gap-3">
              <NetworkVitals
                query={network}
                hideDown
                // « Parc en service » répétait l'indicateur Disponibilité
                // de la bande du haut.
                hideFleet
                data={network.data}
                expectedNodes={nodeStates.data?.total}
                compact
              />
            </div>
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
