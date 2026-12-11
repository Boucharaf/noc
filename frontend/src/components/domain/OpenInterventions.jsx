import Panel from "../ui/Panel";
import { QueryBoundary } from "../ui/States";
import { NodeStateBadge } from "../ui/Badge";
import { num, pluralS } from "../../lib/format";
import { useInterventions } from "../../hooks/queries";

/**
 * Interventions ouvertes sur le terrain (ordres de travail iTop), pour la
 * console : avant d'escalader une panne, le technicien voit qu'un agent est
 * déjà en route ou sur place. Les non affectées passent en tête.
 */
export default function OpenInterventions({ limit = 5, className = "" }) {
  const query = useInterventions("open");
  const counts = query.data?.counts;
  return (
    <Panel
      scope={{ period: "live" }}
      title="Interventions en cours"
      subtitle={
        counts
          ? `${num(counts.open)} ouverte${pluralS(counts.open)}, ${num(counts.unassigned)} non affectée${pluralS(counts.unassigned)}`
          : undefined
      }
      to="/interventions"
      flush
      className={className}
    >
      <QueryBoundary
        query={query}
        compact
        empty={(d) => !d?.work_orders?.length}
        emptyMessage="Aucune intervention ouverte"
        emptyHint="Les ordres de travail se créent et se suivent dans iTop."
      >
        {(data) => (
          <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
            {[...data.work_orders]
              .sort((a, b) => Number(Boolean(a.agent || a.team)) - Number(Boolean(b.agent || b.team)))
              .slice(0, limit)
              .map((order) => {
                const node = order.nodes?.[0];
                const who = [order.team, order.agent].filter(Boolean).join(", ");
                return (
                  <li key={order.key} className="flex items-center gap-2 px-(--card-pad-x) py-1.5">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12px] font-medium truncate">{order.title}</span>
                      <span className="block text-[12px] truncate" style={{ color: "var(--ink-3)" }}>
                        {node?.site || node?.name || "lieu inconnu"},{" "}
                        <span style={{ color: who ? undefined : "var(--sev-high)" }}>{who || "non affectée"}</span>
                      </span>
                    </span>
                    {node?.state && <NodeStateBadge state={node.state} />}
                  </li>
                );
              })}
          </ul>
        )}
      </QueryBoundary>
    </Panel>
  );
}
