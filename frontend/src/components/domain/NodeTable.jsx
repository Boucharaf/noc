import { useNavigate } from "react-router-dom";

import DataTable from "../ui/Table";
import { NodeStateBadge, StateDot } from "../ui/Badge";
import { Meter } from "../ui/Stat";
import { ageFrom, decimal, num, pct, MISSING } from "../../lib/format";
import { nodeTypeInfo, nodeTypeLabel, thresholdColor, toolLabel } from "../../lib/vocabulary";

/**
 * Inventaire des équipements.
 *
 * L'état (`state`) est calculé par le backend, pas ici — voir
 * `node_service._ENRICHED_NODES`. C'est ce qui permet de trier « les plus
 * dégradés d'abord » sur TOUT le parc et pas seulement sur la page
 * affichée : un tri côté client sur 50 lignes sorties d'un ordre
 * alphabétique ne remonterait jamais l'équipement en panne de la page 7.
 *
 * Les colonnes de métriques affichent la DERNIÈRE valeur connue (fenêtre
 * de 6 h). Une case vide y signifie « métrique non collectée pour cet
 * équipement » ; la colonne « Vu » dit quand un outil l'a observé pour la
 * dernière fois, et l'état « Inconnu » qu'aucune observation n'est récente.
 *
 * Largeur : le tableau tient dans sa carte, sans défilement horizontal.
 * Faute de place, « Modèle » passe sous le type, CPU et RAM se regroupent
 * dans une seule colonne, « Supervisé par » se retire (une absence de
 * source reste signalée sous le nom), puis pertes, latence et type ;
 * « Site » passe en dernier sous le nom. La fiche équipement garde tout.
 */
function MetricCell({ value, metricType, formatter, showBar = false, label }) {
  if (value === null || value === undefined) {
    return (
      <span className="text-[12px]" style={{ color: "var(--ink-3)" }} title="Mesure non publiée par les outils pour cet équipement">
        {label ? `${label} non collecté` : "non collecté"}
      </span>
    );
  }
  const color = thresholdColor(metricType, value);
  return (
    <div className="flex items-center gap-1.5 justify-end">
      {showBar && (
        <div style={{ width: 26 }}>
          <Meter value={value} color={color ?? "var(--accent)"} height={3} />
        </div>
      )}
      <span style={{ color: color ?? "var(--ink-2)" }}>{formatter(value)}</span>
    </div>
  );
}

export default function NodeTable({ nodes, sort, onSort, selectedId, onSelect, variant = "full" }) {
  const navigate = useNavigate();
  const compact = variant === "compact";

  const columns = [
    {
      key: "state",
      header: "État",
      width: compact ? 24 : 104,
      sortKey: compact ? undefined : "state",
      render: (row) =>
        compact ? (
          <StateDot state={row.state} />
        ) : (
          <NodeStateBadge state={row.state} />
        ),
    },
    {
      key: "name",
      header: "Équipement",
      width: compact ? undefined : 170,
      wrap: true,
      sortKey: compact ? undefined : "name",
      render: (row, _index, { hidden }) => (
        <div className="min-w-0">
          <span className="font-medium">{row.name}</span>
          {row.ip_address && !compact && (
            <span className="cell-sub mono-xs">{row.ip_address}</span>
          )}
          {hidden.has("type") && (
            <span className="cell-sub">{nodeTypeLabel(row.node_type) || MISSING.notProvided}</span>
          )}
          {hidden.has("locality") && (
            <span className="cell-sub" title={row.region ?? undefined}>
              {row.locality || MISSING.notProvided}
            </span>
          )}
          {hidden.has("tools") && !row.source_tools?.length && (
            <span className="cell-sub" style={{ color: "var(--sev-medium)" }}>aucune source</span>
          )}
        </div>
      ),
    },
    {
      key: "locality",
      header: "Site",
      width: 120,
      wrap: true,
      hideBelow: compact ? undefined : 600,
      sortKey: compact ? undefined : "locality",
      render: (row) => (
        <span style={{ color: "var(--ink-2)" }} title={row.region ?? undefined}>
          {row.locality || MISSING.notProvided}
        </span>
      ),
    },
  ];

  if (!compact) {
    // Type, rôle et modèle : trois champs distincts (INC-33, AM-32), normalisés
    // par le collecteur (normalize.classify_type).
    columns.push({
      key: "type",
      header: "Type",
      width: 110,
      wrap: true,
      hideBelow: 760,
      render: (row, _index, { hidden }) => (
        <span
          style={{ color: "var(--ink-3)" }}
          title={row.node_type_inferred ? "Déduit du nom de l'équipement, non déclaré dans un outil" : undefined}
        >
          {nodeTypeLabel(row.node_type) || MISSING.notProvided}
          {row.node_type_inferred && " *"}
          {row.role && (
            <span className="block text-[12px]" style={{ color: "var(--ink-2)" }}>
              {row.role}
            </span>
          )}
          {hidden.has("model") && (row.model ?? nodeTypeInfo(row.node_type).model) && (
            <span className="cell-sub">{row.model ?? nodeTypeInfo(row.node_type).model}</span>
          )}
        </span>
      ),
    });
    columns.push({
      key: "model",
      header: "Modèle",
      width: 120,
      hideBelow: 1560,
      render: (row) => {
        const model = row.model ?? nodeTypeInfo(row.node_type).model;
        return (
          <span className="truncate block" style={{ color: "var(--ink-3)" }} title={model ?? undefined}>
            {model || MISSING.notProvided}
          </span>
        );
      },
    });
    columns.push({
      key: "tools",
      header: "Supervisé par",
      width: 130,
      wrap: true,
      hideBelow: 1420,
      render: (row) =>
        row.source_tools?.length ? (
          <span className="mono-xs" style={{ color: "var(--ink-3)" }}>
            {row.source_tools.map(toolLabel).join(", ")}
          </span>
        ) : (
          // Un équipement présent dans dim_node sans aucune source est
          // une anomalie de collecte, pas un détail cosmétique.
          <span style={{ color: "var(--sev-medium)" }}>aucune source</span>
        ),
    });
  }

  columns.push(
    {
      key: "availability",
      header: "Dispo.",
      width: 78,
      align: "right",
      mono: true,
      sortKey: compact ? undefined : "availability",
      render: (row) => (
        <MetricCell
          value={row.availability_pct}
          metricType="availability_pct"
          formatter={(v) => pct(v, 1)}
        />
      ),
    },
    {
      key: "latency",
      header: "Latence",
      width: 76,
      hideBelow: compact ? undefined : 820,
      align: "right",
      mono: true,
      render: (row) => (
        <MetricCell
          value={row.latency_ms}
          metricType="latency_ms"
          formatter={(v) => `${decimal(v, 0)} ms`}
        />
      ),
    },
    {
      key: "loss",
      header: "Pertes",
      width: 70,
      hideBelow: compact ? undefined : 900,
      align: "right",
      mono: true,
      render: (row) => (
        <MetricCell
          value={row.packet_loss_pct}
          metricType="packet_loss_pct"
          formatter={(v) => pct(v, 1)}
        />
      ),
    },
  );

  if (!compact) {
    columns.push(
      {
        key: "cpu",
        header: "CPU",
        width: 84,
        hideBelow: 1260,
        align: "right",
        mono: true,
        render: (row) => (
          <MetricCell
            value={row.cpu_pct}
            metricType="cpu_pct"
            formatter={(v) => pct(v, 0)}
            showBar
          />
        ),
      },
      {
        key: "ram",
        header: "RAM",
        width: 84,
        hideBelow: 1260,
        align: "right",
        mono: true,
        render: (row) => (
          <MetricCell
            value={row.ram_pct}
            metricType="ram_pct"
            formatter={(v) => pct(v, 0)}
            showBar
          />
        ),
      },
      {
        // Repli des deux colonnes précédentes quand la carte est étroite.
        key: "cpu_ram",
        header: "CPU · RAM",
        width: 84,
        align: "right",
        mono: true,
        showBelow: 1260,
        hideBelow: 960,
        render: (row) => (
          <div className="flex flex-col gap-0.5">
            <MetricCell value={row.cpu_pct} metricType="cpu_pct" label="CPU" formatter={(v) => `CPU ${pct(v, 0)}`} />
            <MetricCell value={row.ram_pct} metricType="ram_pct" label="RAM" formatter={(v) => `RAM ${pct(v, 0)}`} />
          </div>
        ),
      },
    );
  }

  columns.push(
    {
      key: "open",
      header: "Inc. ouv.",
      width: 74,
      align: "right",
      mono: true,
      sortKey: compact ? undefined : "open_incidents",
      render: (row) => (
        <span
          style={{
            color: row.critical_incidents
              ? "var(--sev-critical)"
              : row.open_incidents
                ? "var(--sev-medium)"
                : "var(--ink-3)",
          }}
          title={
            row.critical_incidents
              ? `${row.critical_incidents} critique${Number(row.critical_incidents) > 1 ? "s" : ""} parmi les incidents ouverts`
              : undefined
          }
        >
          {num(row.open_incidents, "0")}
        </span>
      ),
    },
    {
      key: "seen",
      header: "Vu",
      width: 72,
      align: "right",
      mono: true,
      // Dernière OBSERVATION par un outil de supervision (backend :
      // live_service.last_seen_at). « jamais » = aucun outil de supervision
      // ne voit l'équipement (CMDB seule) : il est non supervisé.
      render: (row) => (
        <span
          style={{
            // KPI-17 : orange au-delà de 2 intervalles, rouge au-delà de 5.
            color: {
              fresh: "var(--ink-3)", late: "var(--sev-medium)", expired: "var(--sev-critical)",
            }[row.freshness] ?? "var(--ink-3)",
          }}
          title={
            row.last_seen_at
              ? row.seen_recently
                ? "Dernière observation par un outil de supervision"
                : "Dernière observation ancienne : l'outil ne répond plus, état non démontré"
              : "Aucun outil de supervision ne voit cet équipement : non supervisé"
          }
        >
          {row.last_seen_at ? ageFrom(row.last_seen_at) : "jamais"}
        </span>
      ),
    },
  );

  return (
    <DataTable
      columns={columns}
      rows={nodes ?? []}
      rowKey={(row) => row.node_id}
      sort={sort}
      onSort={onSort}
      selectedKey={selectedId}
      onRowClick={(row) =>
        onSelect ? onSelect(row) : navigate(`/equipements/${row.node_id}`)
      }
    />
  );
}
