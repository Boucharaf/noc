import Panel from "../ui/Panel";
import { LineChart } from "../charts";
import { QueryBoundary } from "../ui/States";
import { num } from "../../lib/format";
import { nodeStateMeta } from "../../lib/vocabulary";
import { useKpiTrend, useLiveTrend } from "../../hooks/queries";
import { useWindowStore, windowDays } from "../../store/ui";

/**
 * États du parc sur 24 h, en aires empilées.
 *
 * Une courbe de disponibilité moyenne reste plate à 99 % quand un site de
 * vingt équipements tombe : la panne se noie dans la moyenne. Empilés, les
 * états montrent la bande rouge des équipements en panne grossir ou
 * maigrir — c'est elle qu'on regarde.
 */
export function FleetStatesChart({ height = 190 }) {
  // INC-34 : la courbe suit la période globale. Jusqu'à 24 h, l'historique
  // court (un point par cycle) ; au-delà, les bilans journaliers.
  const hours = useWindowStore((s) => s.hours);
  const daily = hours > 24;
  const live = useLiveTrend();
  const days = useKpiTrend(windowDays(hours));
  const trend = daily ? days : live;
  const data = daily ? toDailyStates(days.data) : live.data;
  const labels = daily
    ? (data?.times ?? []).map((day) =>
        new Date(day).toLocaleDateString("fr-FR", { timeZone: "Africa/Ouagadougou", day: "2-digit", month: "2-digit" }),
      )
    : (data?.times ?? []).map((at) =>
        new Date(at).toLocaleTimeString("fr-FR", { timeZone: "Africa/Ouagadougou", hour: "2-digit", minute: "2-digit" }),
      );
  const order = ["down", "unknown", "degraded", "maintenance", "up"];
  // INC-15 : un périmètre élargi est annoncé en clair, pas en petite note.
  const widened = !daily && data?.approximate;

  return (
    <Panel
      title="États du parc"
      scope={{ period: "window", territorial: true }}
      subtitle={
        daily
          ? "moyenne journalière"
          : widened
            ? `Périmètre élargi : ${data?.place ?? ""} — le site n'a pas d'historique court propre`
            : data?.level === "network"
              ? "tout le réseau"
              : data?.place ?? ""
      }
    >
      <QueryBoundary
        query={trend}
        compact
        minHeight={height}
        empty={(d) => (d?.times?.length ?? 0) < 2}
        emptyMessage="Historique en construction"
        emptyHint="La courbe apparaît après deux cycles de collecte, dans quelques minutes."
      >
        <LineChart
          height={height}
          stacked
          legend
          labels={labels}
          valueFormatter={(value) => `${num(value)} équip.`}
          series={order.map((state) => ({
            label: nodeStateMeta(state).label,
            data: data?.states?.[state] ?? [],
            color: nodeStateMeta(state).color,
            width: 1,
          }))}
        />
      </QueryBoundary>
    </Panel>
  );
}

/** Bilans journaliers (kpi_daily) → séries par état, forme de l'historique court. */
function toDailyStates(rows) {
  if (!rows) return rows;
  const states = { down: [], unknown: [], degraded: [], maintenance: [], up: [] };
  for (const row of rows) {
    states.down.push(row.down ?? 0);
    states.degraded.push(row.degraded ?? 0);
    states.up.push(row.up ?? 0);
    // Les bilans ne distinguent pas inconnu et maintenance : le reste du parc.
    states.unknown.push(
      Math.max(0, (row.nodes ?? 0) - (row.up ?? 0) - (row.down ?? 0) - (row.degraded ?? 0)),
    );
    states.maintenance.push(0);
  }
  return { times: rows.map((row) => row.day), states };
}
