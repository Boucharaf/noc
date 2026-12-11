import { useMemo } from "react";

import Panel from "../ui/Panel";
import { QueryBoundary } from "../ui/States";
import { smartTime } from "../../lib/format";
import { periodFromHours, useNodeSeries } from "../../hooks/queries";
import useNow from "../../hooks/useNow";
import { useWindowStore, windowLabel } from "../../store/ui";

/**
 * Bande d'état sur la PÉRIODE GLOBALE (INC-34) : une case par heure jusqu'à
 * 7 jours, au-delà une case par tranche (168 cases au plus), verte quand l'équipement
 * répondait, rouge quand il était coupé, orange entre les deux, grise sans
 * mesure. Au-dessus, une phrase en clair : « 3 coupures cette semaine,
 * la dernière il y a 2 h ». Lue chez l'outil source (disponibilité ICMP /
 * agent), comme la télémétrie.
 */
const MAX_CELLS = 168;

/** Durée lisible d'une case : « 1 h », « 4 h », « 2 j 4 h ». */
function cellLabel(hours) {
  if (hours < 24) return `${Math.round(hours)} h`;
  const days = Math.floor(hours / 24);
  const rest = Math.round(hours - days * 24);
  return rest ? `${days} j ${rest} h` : `${days} j`;
}

function colorOf(value) {
  if (value == null) return "var(--surface-3)";
  if (value >= 99) return "var(--state-up)";
  if (value <= 1) return "var(--state-down)";
  return "var(--sev-medium)";
}

export default function NodeStateStrip({ nodeId }) {
  const hours = useWindowStore((s) => s.hours);
  const cellsCount = Math.min(hours, MAX_CELLS);
  const cellHours = hours / cellsCount;
  const period = periodFromHours(hours);
  const series = useNodeSeries(nodeId, { metric: "availability_pct", period });
  // Au-delà de 24 h, l'outil rend des moyennes HORAIRES (tendances Zabbix) :
  // une coupure de 6 minutes y devient « 90 % sur l'heure ». Les coupures se
  // comptent donc sur les mesures brutes, des dernières 24 h au plus.
  const rawHours = Math.min(hours, 24);
  const recent = useNodeSeries(nodeId, { metric: "availability_pct", period: periodFromHours(rawHours) });

  const now = useNow();
  const { cells, outages, lastOutage, hoursHit, measured } = useMemo(() => {
    const cellMs = cellHours * 3600_000;
    const start = now - cellsCount * cellMs;
    const sums = new Array(cellsCount).fill(0);
    const counts = new Array(cellsCount).fill(0);
    for (const point of series.data ?? []) {
      const at = Date.parse(point.at ?? point.time);
      if (!Number.isFinite(at) || at < start) continue;
      const index = Math.min(cellsCount - 1, Math.floor((at - start) / cellMs));
      sums[index] += Number(point.value);
      counts[index] += 1;
    }
    const values = sums.map((sum, i) => (counts[i] ? sum / counts[i] : null));
    // Coupures comptées sur les mesures BRUTES : agrégées à l'heure, trois
    // coupures de 6 minutes dans la même heure n'en feraient qu'une.
    let outageCount = 0;
    let last = null;
    let wasDown = false;
    const rawStart = now - rawHours * 3600_000;
    const raw = (recent.data ?? [])
      .map((point) => ({ at: Date.parse(point.at ?? point.time), value: Number(point.value) }))
      .filter((point) => Number.isFinite(point.at) && point.at >= rawStart)
      .sort((a, b) => a.at - b.at);
    for (const point of raw) {
      const down = point.value < 99;
      if (down && !wasDown) outageCount += 1;
      if (down) last = point.at;
      wasDown = down;
    }
    return {
      cells: values.map((value, i) => ({ value, at: start + i * cellMs })),
      outages: outageCount,
      lastOutage: last,
      hoursHit: values.filter((value) => value != null && value < 99).length,
      measured: values.some((value) => value != null),
    };
  }, [series.data, recent.data, cellsCount, cellHours, rawHours, now]);

  const span = windowLabel(hours);
  const unit = cellHours === 1 ? "heure" : "case";
  const sentence = !measured
    ? `Aucune mesure de disponibilité sur ${span}.`
    : outages === 0 && hoursHit === 0
      ? `Aucune coupure sur ${span}.`
      : `${outages} coupure${outages > 1 ? "s" : ""} sur les dernières ${windowLabel(rawHours)}${
          lastOutage ? `, la dernière ${smartTime(new Date(lastOutage).toISOString())}` : ""
        }, ${hoursHit} ${unit}${hoursHit > 1 ? "s" : ""} touchée${hoursHit > 1 ? "s" : ""} sur ${span}.`;

  return (
    <Panel
      title={`Disponibilité sur ${span}`}
      subtitle={`une case = ${cellLabel(cellHours)}`}
      scope={{ period: "window", place: "cet équipement" }}
    >
      <QueryBoundary query={series} compact empty={() => false}>
        {() => (
          <>
            <p
              className="text-[12.5px] mb-1.5"
              style={{ color: !measured ? "var(--ink-3)" : outages ? "var(--sev-high)" : "var(--state-up)" }}
            >
              {sentence}
            </p>
            <div className="flex gap-[1px]" style={{ height: 22 }} role="img" aria-label={sentence}>
              {cells.map((cell) => (
                <div
                  key={cell.at}
                  className="flex-1 rounded-[1px]"
                  style={{ background: colorOf(cell.value) }}
                  title={`${new Date(cell.at).toLocaleString("fr-FR", { timeZone: "Africa/Ouagadougou", weekday: "short", hour: "2-digit", minute: "2-digit" })} : ${
                    cell.value == null ? "pas de mesure" : `${cell.value.toFixed(0)} % disponible`
                  }`}
                />
              ))}
            </div>
            <div className="flex justify-between text-[12px] mt-1" style={{ color: "var(--ink-3)" }}>
              <span>il y a {span}</span>
              <span className="flex items-center gap-2">
                {[
                  ["var(--state-up)", "disponible"],
                  ["var(--sev-medium)", "coupé une partie de la case"],
                  ["var(--state-down)", "coupé toute la case"],
                  ["var(--surface-3)", "sans mesure"],
                ].map(([color, label]) => (
                  <span key={label} className="flex items-center gap-1">
                    <span style={{ width: 8, height: 8, background: color, display: "inline-block", borderRadius: 1 }} />
                    {label}
                  </span>
                ))}
              </span>
              <span>maintenant</span>
            </div>
          </>
        )}
      </QueryBoundary>
    </Panel>
  );
}
