import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useWindowStore } from "../store/ui";
import { ArrowLeft } from "lucide-react";

import AlertDrawer from "../components/domain/AlertDrawer";
import AvailabilityHistory from "../components/domain/AvailabilityHistory";
import LocationLink from "../components/domain/LocationLink";
import NodeStateStrip from "../components/domain/NodeStateStrip";
import SourceFacts from "../components/domain/SourceFacts";
import Panel from "../components/ui/Panel";
import Stat, { DefRow } from "../components/ui/Stat";
import { LineChart } from "../components/charts";
import {
  NodeStateBadge,
  SeverityBadge,
  ToolTag,
} from "../components/ui/Badge";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary, SkeletonBlock } from "../components/ui/States";
import { rowKeyHandler } from "../lib/a11y";
import {
  ageFrom,
  bandwidth,
  dateTime,
  decimal,
  smartTime,
  MISSING,
} from "../lib/format";
import {
  METRIC_TYPES,
  metricMeta,
  nodeStateMeta,
  nodeTypeInfo,
  nodeTypeLabel,
  linkClassOf,
  thresholdColor,
  thresholdLine,
  toolLabel,
} from "../lib/vocabulary";
import {
  periodFromHours,
  useNode,
  useNodeIncidents,
  useNodeLatest,
  useNodeSeries,
} from "../hooks/queries";

/**
 * Fiche d'équipement — NIVEAU 4 du document métier
 * (« Équipement | Interface | CPU | RAM | trafic | latence | pertes |
 *   historique »).
 *
 * C'est l'écran d'arrivée de tous les drill-downs : un clic sur un nom
 * d'équipement, où qu'il apparaisse dans l'application, mène ici.
 *
 * Les onglets de métrique n'affichent QUE les séries réellement
 * collectées pour cet équipement (`metric_types`, renvoyé par le
 * backend). Proposer sept onglets dont cinq sont vides laisse croire à
 * une panne de l'interface, alors que le vrai message est « Centreon ne
 * publie pas la mémoire pour ce type de sonde ».
 */


// Échelle des jauges pour les mesures sans borne naturelle.
const GAUGE_MAX = { latency_ms: 400, packet_loss_pct: 10, temp_cpu: 100, if_errors: 10 };

export default function NodeDetailPage() {
  const { nodeId } = useParams();
  const navigate = useNavigate();
  // Les identifiants de fusion sont textuels (par ex. `netxms:123`).
  const id = nodeId;

  // Période globale de la barre unique (INC-20) : la même fenêtre partout.
  const hours = useWindowStore((s) => s.hours);
  const [metric, setMetric] = useState(null);
  const [selectedIncident, setSelectedIncident] = useState(null);

  const nodeQuery = useNode(id);
  const latest = useNodeLatest(id);
  const incidents = useNodeIncidents(id);

  const node = nodeQuery.data;
  // Seuils de la classe de liaison de CET équipement (VSAT, faisceau, fibre).
  const linkClass = linkClassOf(node?.role);
  // Seules les mesures que l'outil source publie pour CET équipement ont une
  // tuile et un bouton de télémétrie ; les autres sont nommées sur une ligne.
  const collected = latest.data
    ? METRIC_TYPES.filter((type) => latest.data[type]?.value != null)
    : METRIC_TYPES;
  const missing = latest.data ? METRIC_TYPES.filter((type) => !collected.includes(type)) : [];
  const availableMetrics = collected.length ? collected : METRIC_TYPES;
  const activeMetric = metric ?? availableMetrics[0] ?? null;
  const series = useNodeSeries(id, {
    metric: activeMetric,
    period: periodFromHours(hours),
  });

  const meta = activeMetric ? metricMeta(activeMetric) : null;
  // Date de la plus récente des dernières mesures publiées par les outils.
  const lastMeasure = Object.values(latest.data ?? {})
    .map((point) => point?.time)
    .filter(Boolean)
    .sort()
    .at(-1);
  const stateMeta = node ? nodeStateMeta(node.state) : null;

  return (
    <div className="space-y-2.5">
      <PageHeader
        title={node?.name ?? "Équipement"}
        subtitle={
          node
            ? [node.locality, node.region, node.organisation]
                .filter(Boolean)
                .join(" · ") || "Aucun rattachement géographique connu"
            : undefined
        }
        actions={
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => navigate(-1)}
          >
            <ArrowLeft size={13} /> Retour
          </button>
        }
      >
        {node && (
          <div className="flex items-center gap-2 ml-3">
            <NodeStateBadge state={node.state} />
            {node.maintenance_until && (
              <span
                className="text-[12px]"
                style={{ color: "var(--state-maintenance)" }}
              >
                maintenance jusqu'à {smartTime(node.maintenance_until)}
              </span>
            )}
            {node.state === "maintenance" &&
              node.measured_state &&
              node.measured_state !== "maintenance" && (
                <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                  état mesuré :{" "}
                  <span style={{ color: nodeStateMeta(node.measured_state).color }}>
                    {nodeStateMeta(node.measured_state).label}
                  </span>
                </span>
              )}
          </div>
        )}
      </PageHeader>

      <QueryBoundary query={nodeQuery} empty={(d) => !d}>
        {(data) => (
          <>
            {/* Connu du seul inventaire : rien ne mesure son état (AM-23). */}
            {!data.source_tools?.length && (
              <p
                className="text-[12.5px] px-2.5 py-2 rounded"
                style={{ color: "var(--ink-2)", background: "var(--surface-2)", border: "1px solid var(--border)" }}
                role="status"
              >
                <strong>{MISSING.unsupervised}</strong> : connu de l&apos;inventaire, aucun outil de
                supervision ne mesure son état. Il n&apos;est jamais compté hors service ni dans les taux.
                Action : le déclarer dans un outil de supervision (Zabbix, Centreon, NetXMS…).
              </p>
            )}

            {/* --- Dernières mesures --- */}
            {latest.isLoading && <SkeletonBlock height={96} />}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {collected.map((type) => {
                const info = metricMeta(type);
                const point = latest.data?.[type];
                const value = point?.value ?? null;
                return (
                  <Stat
                    query={latest}
                    updatedAt={point?.time}
                    period="dernière mesure (6 h au plus)"
                    key={type}
                    compact
                    label={info.label}
                    value={
                      value === null
                        ? MISSING.noData
                        : type.startsWith("bandwidth")
                          ? bandwidth(value)
                          : `${decimal(value, info.digits)}${info.unit === "%" ? " %" : info.unit ? ` ${info.unit}` : ""}`
                    }
                    color={
                      value === null
                        ? "var(--ink-3)"
                        : (thresholdColor(type, value, linkClass) ?? undefined)
                    }
                    hint={point ? ageFrom(point.time) : "non collectée"}
                    gauge={
                      value !== null && thresholdLine(type, linkClass) != null && info.higherIsBetter !== null
                        ? {
                            value,
                            target: thresholdLine(type, linkClass),
                            max:
                              info.unit === "%"
                                ? 100
                                : Math.max(GAUGE_MAX[type] ?? 0, thresholdLine(type, linkClass) * 2, value),
                          }
                        : undefined
                    }
                  />
                );
              })}
            </div>
            {missing.length > 0 && (
              <p className="text-[12px] -mt-1 px-0.5" style={{ color: "var(--ink-3)" }}>
                Non publiées par {data.source_tools?.map(toolLabel).join(", ") || "l'outil"} pour cet équipement :{" "}
                {missing.map((type) => metricMeta(type).label.toLowerCase()).join(", ")}.
              </p>
            )}

            <NodeStateStrip nodeId={id} />

            <div className="grid grid-cols-12 gap-2.5">
              {/* --- Séries temporelles --- */}
              <div className="col-span-12 xl:col-span-8 min-w-0">
                <Panel
                  title="Télémétrie"
                  subtitle={
                    activeMetric
                      ? `${meta.label}${meta.unit ? ` (${meta.unit})` : ""}`
                      : undefined
                  }
                  scope={{ period: "window", place: "cet équipement" }}
                >
                  <>
                    <div className="flex flex-wrap gap-1 mb-2">
                      {availableMetrics.map((type) => {
                        const info = metricMeta(type);
                        const active = type === activeMetric;
                        return (
                          <button
                            key={type}
                            type="button"
                            className="btn btn-sm"
                            aria-pressed={active}
                            style={{
                              background: active
                                ? "var(--accent-soft)"
                                : undefined,
                              borderColor: active ? "var(--accent)" : undefined,
                              color: active ? "var(--accent-ink)" : undefined,
                            }}
                            onClick={() => setMetric(type)}
                          >
                            {info.label}
                          </button>
                        );
                      })}
                    </div>
                    <QueryBoundary
                      query={series}
                      compact
                      emptyMessage="Aucune mesure sur cette période"
                      emptyHint={`Vérifier si ${(data.source_tools ?? []).map(toolLabel).join(", ") || "une source"} publie cette métrique.`} minHeight={230}>
                      {(points) => (
                        <>
                          <LineChart
                            height={230}
                            labels={points.map((point) =>
                              // L'API date les points par `at`.
                              smartTime(point.at ?? point.time),
                            )}
                            yMax={meta.unit === "%" ? 100 : undefined}
                            targetLine={thresholdLine(activeMetric, linkClass)}
                            valueFormatter={(value) =>
                              `${decimal(value, meta.digits)} ${meta.unit}`
                            }
                            series={[
                              {
                                label: meta.label,
                                data: points.map((point) => point.value),
                                color: meta.color,
                                fill: true,
                              },
                            ]}
                          />
                          <div
                            className="flex gap-5 mt-2 pt-2 border-t text-[12px]"
                            style={{ borderColor: "var(--border)" }}
                          >
                            <SeriesStat
                              label="Minimum"
                              points={points}
                              pick={Math.min}
                              meta={meta}
                              metricType={activeMetric}
                            />
                            <SeriesStat
                              label="Moyenne"
                              points={points}
                              pick={null}
                              meta={meta}
                              metricType={activeMetric}
                            />
                            <SeriesStat
                              label="Maximum"
                              points={points}
                              pick={Math.max}
                              meta={meta}
                              metricType={activeMetric}
                            />
                            <span
                              style={{ color: "var(--ink-3)" }}
                              className="ml-auto"
                            >
                              <span className="num">{points.length}</span>{" "}
                              points ·{" "}
                              {hours <= 48
                                ? "données brutes"
                                : "agrégat horaire"}
                            </span>
                          </div>
                        </>
                      )}
                    </QueryBoundary>
                  </>
                </Panel>
              </div>

              {/* --- Identité --- */}
              <div className="col-span-12 xl:col-span-4 space-y-2.5">
                <Panel scope={{ period: "live", place: "cet équipement" }} title="Identité">
                  <DefRow label="Nom">{data.name}</DefRow>
                  <DefRow label="Adresse IP" mono>
                    {data.ip_address || MISSING.notProvided}
                  </DefRow>
                  <DefRow label="Type">
                    {nodeTypeLabel(data.node_type) || "non renseigné"}
                    {data.node_type_inferred && " (déduit du nom)"}
                  </DefRow>
                  <DefRow label="Rôle">{data.role || MISSING.notProvided}</DefRow>
                  <DefRow label="Modèle">
                    {data.model ??
                      nodeTypeInfo(data.node_type).model ??
                      Object.values(data.details ?? {}).find((facts) => facts?.inventory?.model)?.inventory.model ??
                      MISSING.notProvided}
                  </DefRow>
                  <DefRow label="État">
                    <span style={{ color: stateMeta?.color }}>
                      {stateMeta?.label ?? "inconnu"}
                    </span>
                    <span
                      className="block text-[12px]"
                      style={{ color: "var(--ink-3)" }}
                    >
                      {stateMeta?.hint ?? ""}
                    </span>
                  </DefRow>
                  <DefRow label="Lieu">
                    <LocationLink
                      site={data.site}
                      province={data.province}
                      region={data.region}
                      position={data.position}
                      name={data.name}
                    />
                  </DefRow>
                  <DefRow label="Organisation">{data.organisation || MISSING.notProvided}</DefRow>
                  <DefRow label="Dernière mesure" mono>
                    {lastMeasure ? dateTime(lastMeasure) : "aucune"}
                  </DefRow>
                  {data.down_since && (
                    <DefRow label="Hors service depuis" mono>
                      <span style={{ color: "var(--sev-critical)" }}>
                        {dateTime(data.down_since)} ({ageFrom(data.down_since)})
                      </span>
                    </DefRow>
                  )}
                  {data.boot_time && (
                    <DefRow label="Démarré le" mono>
                      {dateTime(data.boot_time)}
                      <span className="ml-1.5 text-[12px]" style={{ color: "var(--ink-3)" }}>
                        en service depuis {ageFrom(data.boot_time)}
                      </span>
                    </DefRow>
                  )}
                </Panel>

                <Panel scope={{ period: "live", place: "cet équipement" }} title="Supervision" subtitle="identifiants par outil">
                  {data.source_refs?.length ? (
                    <ul className="space-y-1">
                      {data.source_refs.map((ref) => (
                        <li
                          key={`${ref.source_tool}-${ref.external_ref}`}
                          className="flex items-center gap-2 text-[12px]"
                        >
                          <span
                            className="font-medium"
                            style={{ minWidth: 84 }}
                          >
                            {toolLabel(ref.source_tool)}
                          </span>
                          <span
                            className="mono-xs truncate"
                            style={{ color: "var(--ink-3)" }}
                          >
                            {ref.external_ref}
                          </span>
                          <SourceState node={data} tool={ref.source_tool} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p
                      className="text-[12px]"
                      style={{ color: "var(--sev-medium)" }}
                    >
                      Aucun outil ne déclare cet équipement. Il est présent dans
                      l'inventaire mais n'est supervisé par personne.
                    </p>
                  )}
                </Panel>

                <SourceFacts details={data.details} />

                {(data.maintenances?.length > 0 || data.work_orders?.length > 0) && (
                  <Panel scope={{ period: "live", place: "cet équipement" }} title="Maintenances et interventions" subtitle="iTop et Zabbix">
                    <ul className="space-y-1.5 text-[12px]">
                      {(data.maintenances ?? []).map((window) => (
                        <li key={window.key}>
                          <span className="font-medium">
                            {window.kind === "change" ? `Changement ${window.ref ?? ""}` : "Maintenance Zabbix"}
                          </span>{" "}
                          — {window.title}
                          <span className="block text-[12px] num" style={{ color: "var(--ink-3)" }}>
                            {dateTime(window.start)} → {window.end ? dateTime(window.end) : "non bornée"}
                          </span>
                        </li>
                      ))}
                      {(data.work_orders ?? []).map((order) => (
                        <li key={order.key}>
                          <span className="font-medium">Ordre de travail</span> — {order.title}
                          <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                            {order.status === "closed" ? "clôturé" : "ouvert"}
                            {order.ticket?.ref ? ` · ${order.ticket.ref}` : ""}
                            {order.agent || order.team ? ` · ${[order.team, order.agent].filter(Boolean).join(" · ")}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </Panel>
                )}

                <AvailabilityHistory nodeId={id} />
              </div>
            </div>

            {/* --- Incidents de cet équipement --- */}
            <Panel scope={{ period: "live", place: "cet équipement" }}
              title="Alertes des outils sur cet équipement"
              subtitle="en cours"
              flush
              to={`/alertes?q=${encodeURIComponent(data.name)}`}
              toLabel="Toutes les alertes"
            >
              <QueryBoundary
                query={incidents}
                compact
                emptyMessage="Aucun incident enregistré"
                emptyHint="Cet équipement n'a jamais déclenché d'alerte dans les outils de supervision."
              >
                {(items) => (
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th style={{ width: 82 }}>Gravité</th>
                        <th style={{ width: 110 }}>Détecté</th>
                        <th>Description</th>
                        <th style={{ width: 84 }}>Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((incident) => (
                        <tr
                          key={incident.id}
                          className={`row-clickable sev-edge sev-edge-${incident.severity}`}
                          onClick={() => setSelectedIncident(incident.id)}
                          tabIndex={0}
                          onKeyDown={rowKeyHandler(() => setSelectedIncident(incident.id))}
                        >
                          <td>
                            <SeverityBadge severity={incident.severity} source={incident.source_severity} tool={incident.tool} />
                          </td>
                          <td className="num" style={{ color: "var(--ink-3)" }}>
                            {smartTime(incident.detected_at)}
                          </td>
                          <td
                            className="truncate-cell"
                            title={incident.description ?? ""}
                          >
                            {incident.description || "Sans description"}
                          </td>
                          <td>
                            <ToolTag tool={incident.source_tool} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </QueryBoundary>
            </Panel>
          </>
        )}
      </QueryBoundary>

      <AlertDrawer
        alertKey={selectedIncident}
        open={Boolean(selectedIncident)}
        onClose={() => setSelectedIncident(null)}
      />
    </div>
  );
}

/**
 * Ce que dit UN outil de l'équipement, quand ce n'est pas l'état consolidé :
 * outil momentanément muet (dernier état connu), ou état contradictoire
 * avec un autre outil.
 */
function SourceState({ node, tool }) {
  const stale = node.stale_sources?.includes(tool);
  const lastKnown = node.last_known_states?.[tool];
  const conflict = node.state_conflict?.[tool];
  if (!stale && !conflict) return null;
  const state = conflict ?? lastKnown;
  return (
    <span
      className="ml-auto shrink-0 text-[12px]"
      style={{ color: stale ? "var(--sev-medium)" : "var(--ink-3)" }}
      title={
        stale
          ? "L'outil n'a pas répondu au dernier cycle : état mémorisé, pas une observation actuelle."
          : "Cet outil ne voit pas le même état que les autres."
      }
    >
      {stale ? "sans réponse" : "voit"}
      {state ? ` — ${stale ? "dernier état " : ""}${nodeStateMeta(state).label.toLowerCase()}` : ""}
    </span>
  );
}

/** Min / moyenne / max d'une série — le résumé qu'un graphe seul ne donne pas. */
function SeriesStat({ label, points, pick, meta, metricType }) {
  const values = points
    .map((point) => point.value)
    .filter((value) => value !== null);
  if (values.length === 0) return null;
  const value = pick
    ? pick(...values)
    : values.reduce((sum, current) => sum + current, 0) / values.length;
  return (
    <span>
      <span style={{ color: "var(--ink-3)" }}>{label} </span>
      <span
        className="num"
        style={{ color: thresholdColor(metricType, value) ?? "var(--ink)" }}
      >
        {decimal(value, meta.digits)} {meta.unit}
      </span>
    </span>
  );
}
