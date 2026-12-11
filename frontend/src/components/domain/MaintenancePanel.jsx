import Panel from "../ui/Panel";
import { QueryBoundary } from "../ui/States";
import { dateTime, num, pluralS, time } from "../../lib/format";
import { useMaintenanceWindows } from "../../hooks/queries";

/**
 * Maintenances planifiées (changements iTop, maintenances Zabbix), en
 * lecture seule.
 *
 *   upcoming = false : en cours seulement (salle, console) ;
 *   upcoming = true  : en cours puis à venir (accueil terrain : l'agent
 *                      prépare ses déplacements).
 */
export default function MaintenancePanel({ upcoming = false, limit = 6, className = "" }) {
  // « active » partage le cache de la salle de supervision ; « all » celui
  // de l'écran Maintenances.
  const query = useMaintenanceWindows(upcoming ? "all" : "active");
  const pick = (data) =>
    (data?.windows ?? []).filter((w) => w.timing === "active" || (upcoming && w.timing === "upcoming"));

  return (
    <Panel
      scope={{ period: "live" }}
      title={upcoming ? "Maintenances en cours et à venir" : "Maintenances en cours"}
      to="/maintenances"
      flush
      className={className}
    >
      <QueryBoundary
        query={query}
        compact
        empty={(d) => pick(d).length === 0}
        emptyMessage={upcoming ? "Aucune maintenance en cours ni prévue" : "Aucune maintenance en cours"}
        emptyHint="Planifiées dans iTop (changements) ou Zabbix, elles apparaissent ici."
      >
        {(data) => (
          <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
            {pick(data)
              .slice(0, limit)
              .map((window) => (
                <li key={window.key} className="px-(--card-pad-x) py-1.5">
                  <div className="text-[12px] truncate">
                    {window.kind === "change" && window.ref ? `${window.ref}, ` : ""}
                    {window.title}
                  </div>
                  <div className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                    {window.nodes_total
                      ? `${num(window.nodes_total)} équipement${pluralS(window.nodes_total)}${window.sites?.[0] ? `, ${window.sites[0]}` : ""}`
                      : "aucun équipement retrouvé"}
                    {", "}
                    <span className="num">
                      {window.timing === "upcoming"
                        ? `à partir du ${dateTime(window.start)}`
                        : window.end
                          ? `jusqu'à ${time(window.end)}`
                          : "fin non planifiée"}
                    </span>
                  </div>
                </li>
              ))}
          </ul>
        )}
      </QueryBoundary>
    </Panel>
  );
}
