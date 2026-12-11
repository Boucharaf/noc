import { Link } from "react-router-dom";

import Panel from "../ui/Panel";
import { QueryBoundary } from "../ui/States";
import { StateDot } from "../ui/Badge";
import { ageFrom } from "../../lib/format";
import { useNodesDown } from "../../hooks/queries";

/**
 * Équipements hors service du périmètre, les plus anciens en panne d'abord
 * selon l'ordre du serveur. Console du technicien et accueil terrain.
 */
export default function DownNodesPanel({ title = "Équipements hors service", subtitle, limit = 10, className = "" }) {
  const nodesDown = useNodesDown();
  return (
    <Panel
      scope={{ period: "live" }}
      title={title}
      subtitle={subtitle}
      to="/equipements?state=down"
      flush
      className={className}
    >
      <QueryBoundary
        query={nodesDown}
        compact
        emptyIcon={null}
        emptyMessage="Aucun équipement injoignable"
        emptyHint="Un équipement est déclaré hors service sur incident bloquant ouvert ou disponibilité nulle."
      >
        {(items) => (
          <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
            {items.slice(0, limit).map((node) => (
              <li key={node.node_id}>
                <Link
                  to={`/equipements/${encodeURIComponent(node.node_id)}`}
                  className="flex items-center gap-2 px-(--card-pad-x) py-1.5 hover:bg-[var(--surface-2)]"
                  style={{ textDecoration: "none", color: "inherit" }}
                >
                  <StateDot state="down" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] font-medium truncate">{node.node_name}</span>
                    <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                      {node.locality || "site inconnu"}
                    </span>
                  </span>
                  <span className="num text-[12px]" style={{ color: "var(--sev-critical)" }}>
                    {node.since ? ageFrom(node.since) : "depuis : inconnu"}
                  </span>
                </Link>
              </li>
            ))}
            {items.length > limit && (
              <li className="px-(--card-pad-x) py-1.5 text-[12px]" style={{ color: "var(--ink-3)" }}>
                et {items.length - limit} autre{items.length - limit > 1 ? "s" : ""}
              </li>
            )}
          </ul>
        )}
      </QueryBoundary>
    </Panel>
  );
}
