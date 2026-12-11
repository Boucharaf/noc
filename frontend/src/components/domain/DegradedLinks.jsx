import { Link } from "react-router-dom";

import Panel from "../ui/Panel";
import { Meter } from "../ui/Stat";
import { QueryBoundary } from "../ui/States";
import { bandwidth, num, pct, pluralS } from "../../lib/format";
import { LINK_CLASS_LABEL, thresholdColor, thresholdText } from "../../lib/vocabulary";
import { useDegradedLinks } from "../../hooks/queries";

/**
 * Top des liens dégradés, à l'instant (AM-36).
 *
 * Deux listes, parce que ce sont deux problèmes :
 *   · liens SURVEILLÉS hors service (NetXMS), un par un, les plus gros d'abord ;
 *   · équipements aux liens les plus CHARGÉS — débit ÷ capacité installée.
 *     Les outils publient le débit par équipement, pas par interface : la
 *     charge est donc dite par équipement.
 *
 * Sans lien surveillé, la liste dit « non surveillé », jamais « 0 panne ».
 * Pour la disponibilité d'un lien sur la durée : classement « Lien » de la
 * disponibilité, plus haut sur l'écran.
 */
function Row({ to, name, detail, value, color, meter }) {
  return (
    <li className="px-(--card-pad-x) py-1.5">
      <div className="flex items-baseline gap-2">
        <Link to={to} className="text-[12px] font-medium truncate flex-1" style={{ color: "var(--ink)", textDecoration: "none" }}>
          {name}
        </Link>
        <span className="num text-[12px]" style={{ color: color ?? "var(--ink)" }}>{value}</span>
      </div>
      <div className="flex items-center gap-2 mt-0.5">
        <span className="text-[12px] flex-1 truncate" style={{ color: "var(--ink-3)" }}>{detail}</span>
        {meter && (
          <div style={{ width: 52 }}>
            <Meter value={meter.value} max={100} height={3} color={color ?? "var(--accent)"} />
          </div>
        )}
      </div>
    </li>
  );
}

const linkClassSuffix = (row) => (row.link_class && row.link_class !== "default" ? `, ${LINK_CLASS_LABEL[row.link_class]}` : "");

export default function DegradedLinks({ limit = 10 }) {
  const query = useDegradedLinks(limit);
  const data = query.data;
  return (
    <div className="grid grid-cols-12 gap-3">
      <div className="col-span-12 lg:col-span-6 min-w-0">
        <Panel
          title="Liens surveillés hors service"
          subtitle={
            data
              ? data.watched_links
                ? `${num(data.links_down)} sur ${num(data.watched_links)} lien${pluralS(data.watched_links)} surveillé${pluralS(data.watched_links)}${data.links_unknown ? `, ${num(data.links_unknown)} d'état inconnu` : ""}${data.unmeasured_nodes ? `, ${num(data.unmeasured_nodes)} équip. non mesuré${pluralS(data.unmeasured_nodes)}, exclus` : ""}`
                : "aucun lien surveillé sur le périmètre"
              : undefined
          }
          scope={{ period: "live" }}
          sources="links"
          flush
        >
          <QueryBoundary
            query={query}
            compact
            empty={(d) => !d?.down?.length}
            emptyMessage={data?.watched_links ? "Aucun lien surveillé hors service" : "Liens non surveillés"}
            emptyHint={
              data?.watched_links
                ? undefined
                : "NetXMS ne déclare aucun lien attendu actif sur ce périmètre : l'absence de panne n'est pas mesurée."
            }
          >
            {(d) => (
              <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
                {d.down.map((row) => (
                  <Row
                    key={`${row.node_id}-${row.link}`}
                    to={`/equipements/${encodeURIComponent(row.node_id)}`}
                    name={`${row.node_name} — ${row.link}`}
                    detail={`${row.site ?? "site non renseigné"}${linkClassSuffix(row)}`}
                    value={row.speed_bps ? bandwidth(row.speed_bps / 1e6) : "débit inconnu"}
                    color="var(--state-down)"
                  />
                ))}
              </ul>
            )}
          </QueryBoundary>
        </Panel>
      </div>
      <div className="col-span-12 lg:col-span-6 min-w-0">
        <Panel
          title="Liens les plus chargés"
          subtitle={
            data
              ? `débit ÷ capacité installée, par équipement, ${num(data.loaded_nodes)} équip. mesuré${pluralS(data.loaded_nodes)}, seuil ${thresholdText("bandwidth_util_pct")}`
              : undefined
          }
          scope={{ period: "live" }}
          sources="links"
          flush
        >
          <QueryBoundary
            query={query}
            compact
            empty={(d) => !d?.loaded?.length}
            emptyMessage="Utilisation non mesurée"
            emptyHint="Il faut, pour un même équipement, le débit (Zabbix ou Centreon) et la capacité des interfaces (NetXMS)."
          >
            {(d) => (
              <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
                {d.loaded.map((row) => {
                  const color = thresholdColor("bandwidth_util_pct", row.utilisation_pct, row.link_class) ?? undefined;
                  return (
                    <Row
                      key={row.node_id}
                      to={`/equipements/${encodeURIComponent(row.node_id)}`}
                      name={row.node_name}
                      detail={`${row.site ?? "site non renseigné"}, ${bandwidth(row.used_bps / 1e6)} sur ${bandwidth(row.capacity_bps / 1e6)}${linkClassSuffix(row)}`}
                      value={pct(row.utilisation_pct, 1)}
                      color={color}
                      meter={{ value: Math.min(100, row.utilisation_pct) }}
                    />
                  );
                })}
              </ul>
            )}
          </QueryBoundary>
        </Panel>
      </div>
    </div>
  );
}
