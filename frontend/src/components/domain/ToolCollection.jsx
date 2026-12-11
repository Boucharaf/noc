import Panel from "../ui/Panel";
import { QueryBoundary } from "../ui/States";
import { ToolStateBadge } from "../ui/Badge";
import { toolLabel } from "../../lib/vocabulary";
import { useNodeCoverage, useSourceHealth } from "../../hooks/queries";

/**
 * Collecte des outils : chaque connecteur (Zabbix, Centreon, iTop…), son
 * état et le nombre d'équipements qu'il suit.
 *
 * Indispensable à côté d'une file d'alertes : un outil muet vide la file
 * sans qu'aucun compteur ne bouge, et un écran calme ne veut alors pas dire
 * un réseau calme. Utilisé par la salle de supervision et la console.
 *
 * Lit l'état léger des sources (/interop/status) et la couverture par
 * outil, pas l'inventaire complet que charge l'écran Collecte.
 */
export default function ToolCollection({ className = "" }) {
  const health = useSourceHealth();
  const coverage = useNodeCoverage();
  const nodesByTool = Object.fromEntries((coverage.data ?? []).map((row) => [row.tool, row.nodes]));
  const data = health.data;

  return (
    <Panel
      scope={{ period: "live", place: "Tout le réseau" }}
      title="Collecte des outils"
      subtitle={data ? `${data.tools_healthy} sur ${data.tools_total} opérationnels` : undefined}
      to="/integrations"
      flush
      className={className}
    >
      <QueryBoundary query={health} compact empty={(d) => !d?.tools?.length}>
        {(d) => (
          <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
            {d.tools.map((tool) => (
              <li key={tool.tool} className="flex items-center gap-2 px-(--card-pad-x) py-1.5">
                <span className="text-[12px] font-medium flex-1">{toolLabel(tool.tool)}</span>
                <span className="num text-[12px]" style={{ color: "var(--ink-3)" }}>
                  {nodesByTool[tool.tool] ? `${nodesByTool[tool.tool]} éq.` : ""}
                </span>
                <ToolStateBadge state={tool.state} />
              </li>
            ))}
          </ul>
        )}
      </QueryBoundary>
    </Panel>
  );
}
