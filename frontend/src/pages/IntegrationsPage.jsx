import { useState } from "react";
import { Link } from "react-router-dom";

import Panel from "../components/ui/Panel";
import DataQuality from "../components/domain/DataQuality";
import Stat, { Meter } from "../components/ui/Stat";
import { LineChart } from "../components/charts";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary } from "../components/ui/States";
import HelpTip from "../components/ui/HelpTip";
import { glossaryEntry } from "../lib/glossary";
import { updatedAtOf } from "../lib/queryMeta";
import { Pagination } from "../components/ui/Table";
import { ToolStateBadge } from "../components/ui/Badge";
import { pluralS, ageFrom, dateTime, num, pct, MISSING } from "../lib/format";
import { toolLabel } from "../lib/vocabulary";
import {
  useCoverage,
  useCoverageTrend,
  useHealth,
  useInterop,
  useMergeReport,
  useNodeStates,
  useToolsHistory,
} from "../hooks/queries";

/**
 * Santé de la chaîne de collecte.
 *
 * Écran le moins spectaculaire et le plus important de l'application :
 * tous les autres affichent des données que CELUI-CI garantit. Un
 * connecteur arrêté ne fait baisser aucun compteur — il fige simplement
 * les chiffres, et un NOC qui regarde un tableau figé croit que tout va
 * bien.
 *
 * D'où la mise en avant de la DATE DE DERNIÈRE COLLECTE par outil, plus
 * que du nombre d'objets remontés : « 4 210 équipements » est rassurant
 * même quand la valeur date de trois jours.
 */
export default function IntegrationsPage() {
  const [coveragePage, setCoveragePage] = useState(1);
  const interop = useInterop();
  const coverage = useCoverage();
  const trend = useCoverageTrend(60);
  const health = useHealth();
  const toolsHistory = useToolsHistory(30);
  const nodeStates = useNodeStates();
  const merge = useMergeReport();

  const trendPoints = trend.data ?? [];
  const toolsHealthy = interop.data?.tools_healthy;
  const toolsTotal = interop.data?.tools_total;
  const staleStreams = Object.entries(interop.data?.source_data ?? {}).flatMap(
    ([tool, streams]) =>
      Object.entries(streams)
        .filter(([, stream]) => stream.stale || stream.available === false)
        .map(([collection, stream]) => ({
          tool,
          collection,
          collectedAt: stream.collected_at,
          available: stream.available,
        })),
  );

  return (
    <div className="space-y-3">
      <PageHeader
        title="Collecte et interopérabilité"
      />

      <div className="kpi-grid">
        <Stat
          label="Sources opérationnelles"
          query={interop}
          value={toolsTotal ? `${toolsHealthy}/${toolsTotal}` : "Aucun outil configuré"}
          color={
            toolsTotal > 0 && toolsHealthy === 0
              ? "var(--sev-critical)"
              : toolsHealthy < toolsTotal
                ? "var(--sev-medium)"
                : "var(--state-up)"
          }
        />
        <Stat
          label="Intervalle de collecte"
          query={interop}
          value={
            interop.data?.collector?.interval_s
              ? `${Math.round(interop.data.collector.interval_s / 60)} min`
              : "Collecteur muet"
          }
          hint={interop.data && !interop.data.collector?.interval_s ? "aucun cycle de collecte publié" : undefined}
        />
        <Stat
          label="Plateforme"
          query={health}
          value={
            health.data?.status === "ok"
                ? "opérationnelle"
                : "perturbée"
          }
          color={health.data?.status === "ok" ? "var(--state-up)" : "var(--sev-critical)"}
        />
        <Stat
          label="Équipements connus"
          query={nodeStates}
          value={num(nodeStates.data?.total, MISSING.noData)}
          to="/equipements"
        />
        <Stat
          label="État inconnu"
          query={nodeStates}
          value={num((nodeStates.data?.unknown ?? 0) + (nodeStates.data?.silent ?? 0))}
          color={nodeStates.data?.unknown ? "var(--sev-medium)" : "var(--state-up)"}
          to="/equipements?state=unknown"
          hint="aucune mesure récente"
        />
      </div>

      <Panel title="Disponibilité des outils" subtitle="30 derniers jours, temps observé">
        <QueryBoundary
          query={toolsHistory}
          empty={(data) => !data?.tools?.length}
          emptyMessage="Historique en construction"
          emptyHint="Le journal des collectes se remplit à chaque cycle ; revenez après le premier cycle complet."
          compact
        >
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ color: "var(--ink-3)" }}>
                <th className="text-left font-normal py-1">Outil</th>
                <th className="text-right font-normal">Disponibilité</th>
                <th className="text-right font-normal">Observé</th>
                <th className="text-right font-normal">Interruptions</th>
                <th className="text-left font-normal pl-4">Dernière interruption</th>
              </tr>
            </thead>
            <tbody>
              {(toolsHistory.data?.tools ?? []).map((tool) => {
                const last = tool.outages[0];
                return (
                  <tr key={tool.tool}>
                    <td className="py-1">{toolLabel(tool.tool)}</td>
                    <td className="text-right num">{pct(tool.availability_pct, 2)}</td>
                    <td className="text-right num">{num(Math.round(tool.observed_hours))} h</td>
                    <td className="text-right num">{num(tool.interruptions)}</td>
                    <td className="pl-4" title={last?.error ?? undefined}>
                      {last
                        ? `${dateTime(last.started_at)}, ${last.ended_at ? `${num(Math.round(last.minutes))} min` : "en cours"}${last.state === "partial" ? ", partielle" : ""}`
                        : "Aucune interruption"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </QueryBoundary>
      </Panel>

      <Panel title="Outils de supervision" flush>
        <QueryBoundary
          query={interop}
          empty={(data) => !data?.tools?.length}
          emptyMessage="Aucun outil configuré"
        >
          {(data) => (
            <table className="tbl">
              <thead>
                <tr>
                  <th style={{ width: 140 }}>Outil</th>
                  <th style={{ width: 130 }}>État</th>
                  <th style={{ width: 150 }}>Dernière collecte réussie</th>
                  <th style={{ width: 110 }}>Âge de la donnée</th>
                  <th style={{ textAlign: "right", width: 90 }}>Équipements</th>
                  <th style={{ textAlign: "right", width: 105 }}>Alertes techniques</th>
                  <th style={{ textAlign: "right", width: 90 }}>Tickets ITSM</th>
                  <th style={{ textAlign: "right", width: 90 }}>Métriques</th>
                  <th className="wrap">Dernière erreur connue</th>
                  <th className="wrap">KPI impactés</th>
                </tr>
              </thead>
              <tbody>
                {data.tools.map((tool) => (
                  <tr key={tool.tool}>
                    <td className="font-medium">{toolLabel(tool.tool)}</td>
                    <td>
                      <ToolStateBadge state={tool.state} />
                    </td>
                    <td className="num" title={tool.last_run_at ? `dernier essai : ${dateTime(tool.last_run_at)}` : undefined}>
                      {tool.last_success_at ? dateTime(tool.last_success_at) : "jamais"}
                    </td>
                    <td
                      className="num"
                      style={{
                        color: { late: "var(--sev-medium)", expired: "var(--sev-critical)" }[tool.freshness] ?? "var(--ink-2)",
                      }}
                    >
                      {tool.last_success_at ? ageFrom(tool.last_success_at) : "Jamais collecté"}
                    </td>
                    <td className="num" style={{ textAlign: "right" }}>
                      {num(tool.nb_nodes, MISSING.noData)}
                    </td>
                    <td className="num" style={{ textAlign: "right" }}>
                      {num(tool.nb_technical_alerts, MISSING.noData)}
                    </td>
                    <td className="num" style={{ textAlign: "right" }}>
                      {num(tool.nb_itsm_tickets, MISSING.noData)}
                    </td>
                    <td className="num" style={{ textAlign: "right" }}>
                      {num(tool.nb_metrics, MISSING.noData)}
                    </td>
                    <td className="wrap" style={{ color: "var(--ink-3)", fontSize: 12 }}>
                      {tool.not_configured ? (
                        tool.detail
                      ) : tool.last_error ? (
                        <>
                          {tool.last_error_at && (
                            <span className="num">{dateTime(tool.last_error_at)} — </span>
                          )}
                          {tool.last_error}
                          {!tool.failing && " (rétablie depuis)"}
                        </>
                      ) : (
                        "aucune"
                      )}
                    </td>
                    <td
                      className="wrap"
                      style={{
                        color: tool.failing ? "var(--sev-medium)" : "var(--ink-3)",
                        fontSize: 12,
                      }}
                    >
                      {tool.failing ? tool.kpis.join(", ") : "aucun"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </QueryBoundary>
      </Panel>

      <Panel
        title="Qualité du rapprochement"
        subtitle="Les cas ambigus restent séparés ; les états contradictoires ne sont pas masqués."
      >
        <QueryBoundary query={merge} compact>
          {(data) => (
            <div className="space-y-2 text-[12px]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Row updatedAt={updatedAtOf(merge)} label="Équipements fusionnés" value={num(data.duplicates_resolved, "0")} />
                <Row updatedAt={updatedAtOf(merge)} label="Identités confirmées" value={num(data.matched_by_verified_identity, "0")} />
                <Row updatedAt={updatedAtOf(merge)} label="Correspondances ambiguës" value={num(data.ambiguous_total, "0")} />
                <Row updatedAt={updatedAtOf(merge)} label="Conflits d'état" value={num(data.state_conflicts?.length, "0")} />
              </div>
              {!!data.ambiguities?.length && (
                <ul className="space-y-1 border-t pt-2" style={{ borderColor: "var(--border)" }}>
                  {data.ambiguities.slice(0, 5).map((item, index) => (
                    <li key={`${item.reason}-${item.identity}-${index}`} className="flex gap-2">
                      <span style={{ color: "var(--sev-medium)" }}>{item.reason}</span>
                      <span className="truncate" title={item.identity}>{item.identity}</span>
                      <span style={{ color: "var(--ink-3)" }}>{item.sources}</span>
                    </li>
                  ))}
                </ul>
              )}
              {!!data.state_conflicts?.length && (
                <p style={{ color: "var(--sev-medium)" }}>
                  États non consolidés : {data.state_conflicts.slice(0, 5).map((item) => item.id).join(", ")}
                </p>
              )}
              {!!staleStreams.length && (
                <ul
                  className="space-y-1 border-t pt-2"
                  style={{ borderColor: "var(--border)", color: "var(--sev-medium)" }}
                >
                  {staleStreams.map((stream) => (
                    <li key={`${stream.tool}-${stream.collection}`}>
                      {toolLabel(stream.tool)} — {stream.collection}: dernier succès{" "}
                      {stream.collectedAt ? dateTime(stream.collectedAt) : "inconnu"}
                      {!stream.available && " (aucune donnée antérieure)"}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </QueryBoundary>
      </Panel>

      {/* Hygiène de la CMDB (nommage, sites, inventaire) : déplacée de la
          salle de supervision, où elle ne se traite pas en direct. */}
      <DataQuality />

      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-12 lg:col-span-6">
          <Panel
            title="Vus par un seul outil"
            subtitle="si cet outil tombe, l'équipement sort de la vue sans que rien ne le signale"
            flush
          >
            <QueryBoundary
              query={merge}
              compact
              empty={(d) => !d?.single_source_nodes?.length}
              emptyMessage="Chaque équipement est vu par au moins deux outils"
            >
              {(data) => (
                <>
                  <p className="px-(--card-pad-x) pt-2 text-[12px]" style={{ color: "var(--ink-3)" }}>
                    {num(data.single_source_total ?? data.single_source_nodes.length)} équipement{pluralS(data.single_source_total ?? data.single_source_nodes.length)}
                    {data.single_source_total > data.single_source_nodes.length &&
                      ` — les ${data.single_source_nodes.length} premiers`}
                  </p>
                  <ul className="max-h-64 overflow-auto px-(--card-pad-x) py-2 space-y-1 text-[12px]">
                    {data.single_source_nodes.map((item) => (
                      <li key={item.id ?? item.name} className="flex items-center gap-2">
                        {item.id ? (
                          <Link to={`/equipements/${encodeURIComponent(item.id)}`} className="truncate hover:underline">
                            {item.name}
                          </Link>
                        ) : (
                          <span className="truncate">{item.name}</span>
                        )}
                        {item.tool && (
                          <span className="ml-auto shrink-0 text-[12px]" style={{ color: "var(--ink-3)" }}>
                            {toolLabel(item.tool)} seul
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </QueryBoundary>
          </Panel>
        </div>
        <div className="col-span-12 lg:col-span-6">
          <Panel
            title="Alertes sans équipement"
            subtitle="la source cite un équipement absent de l'inventaire collecté"
            flush
          >
            <QueryBoundary
              query={merge}
              compact
              empty={(d) => !d?.orphan_alerts}
              emptyMessage="Toutes les alertes sont rattachées à un équipement"
            >
              {(data) => (
                <>
                  <p className="px-(--card-pad-x) pt-2 text-[12px]" style={{ color: "var(--sev-medium)" }}>
                    {num(data.orphan_alerts)} alerte{pluralS(data.orphan_alerts)} ou ticket{pluralS(data.orphan_alerts)} non rattaché{pluralS(data.orphan_alerts)}
                    {data.orphan_samples?.length < data.orphan_alerts &&
                      ` — les ${data.orphan_samples.length} premiers`}
                  </p>
                  <ul className="max-h-64 overflow-auto px-(--card-pad-x) py-2 space-y-1.5 text-[12px]">
                    {(data.orphan_samples ?? []).map((alert) => (
                      <li key={alert.key}>
                        <span className="font-medium">{toolLabel(alert.tool)}</span>
                        {alert.kind === "itsm_ticket" && " (ticket)"} — {alert.message}
                        <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                          équipement cité : {alert.node_name || alert.node_ref || "aucun"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </QueryBoundary>
          </Panel>
        </div>
      </div>

      <div className="grid grid-cols-12 gap-3 items-stretch">
        <div className="col-span-12 lg:col-span-4 flex min-w-0">
          <Panel title="Couverture de supervision" className="w-full" bodyClassName="flex flex-col">
            <QueryBoundary query={coverage} compact empty={(d) => !d}>
              {(data) => (
                <>
                  {/* Un ratio face à sa limite : une jauge, pas un anneau à
                      deux tranches. Piste d'un cran plus clair que le
                      remplissage, même teinte. */}
                  <div className="mb-3">
                    <p className="flex items-baseline gap-2 mb-1.5">
                      <span className="stat-value" style={{ fontSize: 28 }}>{pct(data.coverage_pct, 0)}</span>
                      <span className="text-[13px]" style={{ color: "var(--ink-3)" }}>du parc couvert</span>
                    </p>
                    <div role="img" aria-label={`Couverture : ${pct(data.coverage_pct, 0)}`}>
                      <Meter
                        value={data.coverage_pct}
                        height={8}
                        color="var(--series-1)"
                        track="color-mix(in srgb, var(--series-1) 18%, var(--surface))"
                      />
                    </div>
                  </div>
                  <div>
                    <div className="text-[12px] space-y-1">
                      <Row label="Parc total" value={num(data.total_assets)} />
                      <Row label="En maintenance (hors taux)" value={num(data.maintenance_assets)} />
                      <Row label="Supervisés" value={num(data.monitored_assets)} />
                      <Row label="Non supervisés" value={num(data.unmonitored_assets)} />
                      <Row label="Arrêté au" value={dateTime(data.as_of)} />
                      <Row label="Source" value={data.source} />
                    </div>
                  </div>
                  {!data.is_complete_inventory && (
                    <p
                      className="text-[12px] mt-2 pt-2 border-t"
                      style={{ borderColor: "var(--border)", color: "var(--sev-medium)" }}
                    >
                      Ce taux compare le parc aux équipements que les outils remontent —
                      soit aujourd'hui le même ensemble. Il ne deviendra significatif que
                      lorsqu'un inventaire théorique complet (CMDB iTop) alimentera
                      <code className="mono-xs"> dim_node</code>.
                    </p>
                  )}
                </>
              )}
            </QueryBoundary>
          </Panel>
        </div>

        <div className="col-span-12 lg:col-span-8 min-w-0 flex">
          <Panel title="Évolution de la couverture" subtitle="60 derniers jours" className="w-full">
            <QueryBoundary
              query={trend}
              compact
              emptyMessage="Historique en construction"
              emptyHint="Un point de couverture est enregistré chaque jour ; la courbe apparaît après deux jours."
              minHeight={200}>
              <LineChart
                height={200}
                labels={trendPoints.map((point) => point.date)}
                legend
                series={[
                  {
                    label: "Parc total",
                    data: trendPoints.map((point) => point.total_assets),
                    color: "var(--ink-3)",
                    dashed: true,
                  },
                  {
                    label: "Supervisés",
                    data: trendPoints.map((point) => point.monitored_assets),
                    color: "var(--series-1)",
                  },
                ]}
              />
            </QueryBoundary>
          </Panel>
        </div>
      </div>

      <Panel title="Couverture par site" flush>
        <QueryBoundary query={coverage} compact empty={(d) => !d?.by_locality?.length}>
          {(data) => (
            <>
            <div style={{ maxHeight: 360, overflow: "auto" }}>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>Région</th>
                    <th className="wrap">Ministère</th>
                    <th style={{ textAlign: "right" }}>Total</th>
                    <th style={{ textAlign: "right" }}>Supervisés</th>
                    <th style={{ textAlign: "right" }}>Manquants</th>
                    <th style={{ width: 120 }}>Couverture</th>
                  </tr>
                </thead>
                <tbody>
                  {data.by_locality
                    .slice((coveragePage - 1) * 25, coveragePage * 25)
                    .map((row, index) => (
                    <tr key={`${row.locality_id ?? row.locality}-${index}`}>
                      <td>{row.locality}</td>
                      <td style={{ color: "var(--ink-3)" }}>{row.region}</td>
                      <td className="truncate-cell" style={{ color: "var(--ink-3)" }}>
                        {row.ministry}
                      </td>
                      <td className="num" style={{ textAlign: "right" }}>
                        {num(row.total_assets)}
                      </td>
                      <td className="num" style={{ textAlign: "right", color: "var(--state-up)" }}>
                        {num(row.monitored_assets)}
                      </td>
                      <td
                        className="num"
                        style={{
                          textAlign: "right",
                          color: row.unmonitored_assets ? "var(--sev-high)" : "var(--ink-3)",
                        }}
                      >
                        {num(row.unmonitored_assets)}
                      </td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <Meter
                            value={row.coverage_pct}
                            color={
                              (row.coverage_pct ?? 0) >= 95
                                ? "var(--state-up)"
                                : (row.coverage_pct ?? 0) >= 80
                                  ? "var(--sev-medium)"
                                  : "var(--sev-critical)"
                            }
                          />
                          <span className="num text-[12px]" style={{ width: 40, textAlign: "right" }}>
                            {pct(row.coverage_pct, 0)}
                          </span>
                        </div>
                      </td>
                    </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={coveragePage}
              pages={Math.max(1, Math.ceil(data.by_locality.length / 25))}
              total={data.by_locality.length}
              pageSize={25}
              onChange={setCoveragePage}
              label="sites"
            />
            </>
          )}
        </QueryBoundary>
      </Panel>
    </div>
  );
}

function Row({ label, value, color, updatedAt }) {
  const entry = glossaryEntry(label);
  return (
    <div className="flex justify-between gap-2">
      <span className="inline-flex items-center gap-1" style={{ color: "var(--ink-2)" }}>
        {label}
        {entry && <HelpTip entry={entry} label={label} size={11} updatedAt={updatedAt} />}
      </span>
      <span className="num truncate" style={{ color: color ?? "var(--ink)" }}>
        {value}
      </span>
    </div>
  );
}
