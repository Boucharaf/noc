import Panel from "../ui/Panel";
import Stat from "../ui/Stat";
import { EmptyState, QueryBoundary } from "../ui/States";
import { pluralS, dateTime, duration, num, availabilityPct, MISSING } from "../../lib/format";
import { nodeStateMeta, thresholdColor } from "../../lib/vocabulary";
import { useNodeHistory } from "../../hooks/queries";
import useNow from "../../hooks/useNow";
import { useWindowStore, windowDays, windowLabel } from "../../store/ui";

/**
 * Historique de disponibilité d'un équipement et de ses liens.
 *
 * Lu dans le journal du collecteur (collector/history.py) : périodes d'état
 * et vie des alertes. Le temps non observé (collecteur arrêté, outil muet)
 * est affiché à part ; il ne compte ni pour ni contre la disponibilité.
 */

/** Frise des états sur la fenêtre ; les trous restent des trous. */
function StateTimeline({ segments, days, label }) {
  const end = useNow();
  if (!segments?.length) return null;
  const start = end - days * 86_400_000;
  const span = end - start;
  return (
    <div>
      <div
        className="relative h-3 rounded overflow-hidden"
        style={{ background: "var(--border)" }}
        title="En gris : non observé"
      >
        {segments.map((segment) => {
          const from = Math.max(new Date(segment.start).getTime(), start);
          const to = Math.min(new Date(segment.end).getTime(), end);
          if (to <= from) return null;
          const meta = nodeStateMeta(segment.state);
          return (
            <span
              key={`${segment.start}-${segment.state}`}
              className="absolute top-0 bottom-0"
              style={{
                left: `${((from - start) / span) * 100}%`,
                width: `${Math.max(((to - from) / span) * 100, 0.15)}%`,
                background: meta.color,
              }}
              title={`${meta.label} : ${dateTime(segment.start)} → ${dateTime(segment.end)}`}
            />
          );
        })}
      </div>
      <div className="flex justify-between text-[12px] mt-0.5" style={{ color: "var(--ink-3)" }}>
        <span>il y a {label}</span>
        <span>maintenant</span>
      </div>
    </div>
  );
}


// Source maître des pannes d'un équipement (collector/downtime.py).
const SOURCE_LABELS = {
  netxms_downtime_log: "le journal de pannes NetXMS (downtime_log)",
  centreon_host_events: "les changements d'état de l'hôte dans Centreon",
  zabbix_trigger_events: "les événements de disponibilité de Zabbix (ICMP, agent)",
  nagios_host_events: "les changements d'état de l'hôte dans Nagios",
};

export default function AvailabilityHistory({ nodeId }) {
  // INC-20 / INC-34 : la période est celle de la barre de filtres, comme
  // partout ailleurs — plus de sélecteur propre au bloc. Le journal est tenu
  // au jour près : 6 h et 24 h se lisent sur la dernière journée.
  const hours = useWindowStore((s) => s.hours);
  const days = windowDays(hours);
  const span = windowLabel(days * 24 === hours ? hours : 24);
  const query = useNodeHistory(nodeId, days);

  return (
    <Panel
      title="Historique de disponibilité"
      subtitle={query.data?.since ? `journal tenu depuis le ${dateTime(query.data.since)}` : undefined}
      scope={{ period: span, place: "cet équipement" }}
    >
      <QueryBoundary
        query={query}
        compact
        empty={(data) => data?.available === false || !data?.node}
        emptyMessage={
          query.data?.available === false ? "Historique indisponible" : "Historique en construction"
        }
        emptyHint={
          query.data?.reason ??
          "Le journal se remplit à chaque cycle de collecte à partir de sa mise en service."
        }
      >
        {(data) => {
          const node = data.node;
          const downMinutes = node.minutes?.down ?? 0;
          return (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Stat query={query} period={span}
                  compact
                  label="Disponibilité"
                  value={availabilityPct(node.availability_pct, 2)}
                  color={thresholdColor("availability_pct", node.availability_pct) ?? undefined}
                  hint={
                    node.unobserved_minutes
                      ? `${duration(node.unobserved_minutes)} non observées`
                      : "période entièrement observée"
                  }
                />
                <Stat query={query} period={span} compact label="Hors service" value={duration(downMinutes)} />
                <Stat query={query} period={span} compact label="Pannes" value={num(node.down_count, "0")} />
                <Stat query={query} period={span} compact label="Durée moyenne d'une panne" value={duration(node.mttr_minutes)} />
                <Stat query={query} period={span}
                  compact
                  label="Entre deux pannes (MTBF)"
                  value={node.mtbf_hours != null ? duration(node.mtbf_hours * 60) : MISSING.notEvaluable}
                  hint={node.mtbf_hours == null ? "moins de deux pannes sur la période" : undefined}
                />
                <Stat query={query} period={span}
                  compact
                  label="MTTR des alertes"
                  value={duration(data.alerts?.mttr_minutes)}
                  hint={`${num(data.alerts?.opened, "0")} alerte${pluralS(data.alerts?.opened)} ouverte${pluralS(data.alerts?.opened)}`}
                />
              </div>
              <StateTimeline segments={node.segments} days={days} label={span} />
              {SOURCE_LABELS[node.source] && (
                // Pannes datées par l'outil source (NetXMS, Centreon) ;
                // l'écart avec ce que le NOC observait est publié.
                <p className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                  Pannes datées par {SOURCE_LABELS[node.source]}.
                  {node.reconciliation &&
                  (node.reconciliation.noc_only_down_minutes || node.reconciliation.source_only_down_minutes)
                    ? ` Écart avec les observations du NOC : ${duration(
                        node.reconciliation.source_only_down_minutes,
                      )} de panne non vues par le NOC, ${duration(
                        node.reconciliation.noc_only_down_minutes,
                      )} vues par le NOC seul.`
                    : ""}
                </p>
              )}

              {data.links?.length > 0 && (
                <div>
                  <h3
                    className="text-[12px] font-semibold mb-1"
                    style={{ color: "var(--ink-3)" }}
                  >
                    Liens surveillés ({data.links.length})
                  </h3>
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>Lien</th>
                        <th style={{ textAlign: "right" }}>Disponibilité</th>
                        <th style={{ textAlign: "right" }}>Coupé</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.links.slice(0, 12).map((link) => (
                        <tr key={link.subject_id}>
                          <td className="truncate-cell" title={link.name}>
                            {link.name?.split(" — ").slice(1).join(" — ") || link.name}
                          </td>
                          <td
                            className="num"
                            style={{
                              textAlign: "right",
                              color: thresholdColor("availability_pct", link.availability_pct) ?? undefined,
                            }}
                          >
                            {availabilityPct(link.availability_pct, 2)}
                          </td>
                          <td className="num" style={{ textAlign: "right" }}>
                            {duration(link.minutes?.down ?? 0)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {!data.links?.length && (
                <EmptyState
                  compact
                  message="Aucun lien surveillé"
                  hint="Seuls les liens que NetXMS attend actifs sont suivis un par un."
                />
              )}
            </div>
          );
        }}
      </QueryBoundary>
    </Panel>
  );
}
