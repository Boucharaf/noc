import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
} from "chart.js";
import { Bar, Line } from "react-chartjs-2";
import { useRef, useState } from "react";

const BOM = String.fromCharCode(0xfeff);
const NEWLINE = String.fromCharCode(10);

import { canvasColor, useChartTheme } from "./useChartTheme";

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Filler,
  Tooltip,
  Legend,
);

function baseOptions(chrome, { legend = false, yTitle, xTicks = 8, stacked = false } = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 180 },
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: legend
        ? {
            display: true,
            position: "bottom",
            labels: {
              color: chrome.inkMuted,
              boxWidth: 8,
              boxHeight: 8,
              usePointStyle: true,
              font: { size: 11 },
            },
          }
        : { display: false },
      tooltip: {
        backgroundColor: chrome.surface,
        borderColor: chrome.border,
        borderWidth: 1,
        titleColor: chrome.ink,
        bodyColor: chrome.ink,
        padding: 8,
        cornerRadius: 3,
        displayColors: true,
        boxWidth: 8,
        boxHeight: 8,
        usePointStyle: true,
        titleFont: { size: 11, weight: "600" },
        bodyFont: { size: 11, family: "ui-monospace, monospace" },
      },
    },
    scales: {
      x: {
        stacked,
        grid: { display: false },
        border: { display: false },
        ticks: {
          color: chrome.inkMuted,
          font: { size: 10 },
          maxRotation: 0,
          autoSkip: true,
          maxTicksLimit: xTicks,
        },
      },
      y: {
        stacked,
        beginAtZero: true,
        grid: { color: chrome.grid, drawTicks: false },
        border: { display: false },
        title: yTitle
          ? { display: true, text: yTitle, color: chrome.inkMuted, font: { size: 10 } }
          : undefined,
        ticks: {
          color: chrome.inkMuted,
          font: { size: 10, family: "ui-monospace, monospace" },
          maxTicksLimit: 5,
          padding: 4,
        },
      },
    },
  };
}

/**
 * Courbe.
 *
 * `series` : [{ label, data:number[], color, fill?, dashed? }]
 * `bands`  : bandes min/max facultatives, dessinées en aire translucide
 *            sous la courbe — indispensable sur un agrégat réseau, où la
 *            moyenne seule masque qu'un site est à 100 % et un autre à 0.
 */
export function LineChart({ zoomable = false, labels, series, ...rest }) {
  const signature = `${labels.length}|${labels[0]}|${series[0]?.label}`;
  const [zoom, setZoom] = useState(null);
  // Autre mesure ou autre période : l'ancien zoom ne veut plus rien dire.
  const range = zoom?.signature === signature ? zoom : null;
  const [from, to] = range ? [range.from, range.to] : [0, labels.length - 1];
  const apply = (a, b) => {
    const lo = Math.max(0, Math.min(a, b));
    const hi = Math.min(labels.length - 1, Math.max(a, b));
    if (hi - lo >= 2) setZoom({ signature, from: lo, to: hi });
  };
  const scale = (factor) => {
    const middle = (from + to) / 2;
    const half = Math.max(1, ((to - from) / 2) * factor);
    if (half >= (labels.length - 1) / 2) setZoom(null);
    else apply(Math.floor(middle - half), Math.ceil(middle + half));
  };
  if (!zoomable) return <PlainLineChart labels={labels} series={series} {...rest} />;
  const cut = (values) => values?.slice(from, to + 1);
  return (
    <PlainLineChart
      {...rest}
      labels={cut(labels)}
      series={series.map((item) => ({
        ...item, data: cut(item.data), pointCounts: cut(item.pointCounts),
      }))}
      onSelect={(a, b) => apply(from + a, from + b)}
      toolbar={
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => scale(0.5)} disabled={to - from < 4} title="Zoomer (ou glisser sur la courbe)">
            Zoom +
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => scale(2)} disabled={!range}>
            Zoom −
          </button>
          {range && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setZoom(null)}>
              Tout afficher
            </button>
          )}
        </>
      }
    />
  );
}

function PlainLineChart({
  onSelect,
  toolbar,
  labels,
  series,
  height = 180,
  legend,
  yTitle,
  yMax,
  yMin,
  valueFormatter,
  targetLine,
  stacked = false,
  // AM-18 : nom de fichier des exports CSV / PNG ; sans lui, pas de bouton.
  exportName,
}) {
  const chrome = useChartTheme();
  const chartRef = useRef(null);
  const [drag, setDrag] = useState(null);
  const pointer = (event) => event.clientX - event.currentTarget.getBoundingClientRect().left;
  const finish = (event) => {
    if (!drag) return;
    const axis = chartRef.current?.scales?.x;
    const end = pointer(event);
    setDrag(null);
    if (!axis || Math.abs(end - drag.start) < 8) return;
    onSelect(
      Math.round(axis.getValueForPixel(drag.start)),
      Math.round(axis.getValueForPixel(end)),
    );
  };

  const data = {
    labels,
    datasets: series.map((s, index) => ({
      label: s.label,
      data: s.data,
      borderColor: canvasColor(s.color),
      backgroundColor:
        stacked ? canvasColor(s.color, 0.55) : s.fill ? canvasColor(s.color, 0.18) : canvasColor(s.color),
      borderWidth: s.width ?? 1.6,
      borderDash: s.dashed ? [4, 3] : undefined,
      // Aires empilées : chaque série remplit jusqu'à la précédente.
      fill: stacked ? (index === 0 ? "origin" : "-1") : (s.fill ?? false),
      tension: 0.25,
      pointRadius: 0,
      pointHoverRadius: 3,
      pointHitRadius: 12,
      pointCounts: s.pointCounts,
      spanGaps: true,
    })),
  };

  const options = baseOptions(chrome, {
    legend: legend ?? series.length > 1,
    yTitle,
  });
  options.scales.y.max = yMax;
  options.scales.y.min = yMin;
  if (stacked) {
    options.scales.y.stacked = true;
    options.interaction = { mode: "index", intersect: false };
  }
  if (valueFormatter) {
    options.plugins.tooltip.callbacks = {
      label: (context) => {
        const count = context.dataset.pointCounts?.[context.dataIndex];
        const contributors = Number.isFinite(count) ? ` · ${count} équipement${count > 1 ? "s" : ""}` : "";
        return `${context.dataset.label} : ${valueFormatter(context.parsed.y)}${contributors}`;
      },
    };
    options.scales.y.ticks.callback = (value) => valueFormatter(value);
  }

  // Ligne d'objectif : tracée comme une série constante plutôt qu'avec un
  // plugin d'annotation, pour ne pas ajouter une dépendance de plus.
  if (targetLine !== undefined && targetLine !== null) {
    data.datasets.push({
      label: "Objectif",
      data: labels.map(() => targetLine),
      borderColor: chrome.inkMuted,
      borderWidth: 1,
      borderDash: [3, 3],
      pointRadius: 0,
      fill: false,
    });
  }

  const download = (href, filename) => {
    const link = document.createElement("a");
    link.href = href;
    link.download = filename;
    link.click();
  };
  const exportCsv = () => {
    // Point-virgule et virgule décimale : ouvert tel quel par un tableur en
    // français. BOM UTF-8 pour que les accents des libellés passent.
    const cell = (value) =>
      value === null || value === undefined ? "" : String(value).replace(".", ",");
    const rows = [
      ["Horodatage", ...series.map((item) => `"${String(item.label).replace(/"/g, "'")}"`)].join(";"),
      ...labels.map((label, index) =>
        [label, ...series.map((item) => cell(item.data[index]))].join(";"),
      ),
    ];
    const url = URL.createObjectURL(new Blob([BOM + rows.join(NEWLINE)], { type: "text/csv" }));
    download(url, `${exportName}.csv`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportPng = () => {
    const image = chartRef.current?.toBase64Image?.("image/png", 1);
    if (image) download(image, `${exportName}.png`);
  };

  return (
    <div style={{ position: "relative" }}>
      {(exportName || toolbar) && (
        <div className="flex justify-end gap-1 mb-1">
          {toolbar}
          {exportName && (<>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv} title="Exporter les valeurs (CSV)">
            CSV
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportPng} title="Exporter l'image du graphique (PNG)">
            PNG
          </button>
          </>)}
        </div>
      )}
      <div
        style={{ height, position: "relative", cursor: onSelect ? "crosshair" : undefined }}
        onPointerDown={
          onSelect && ((event) => event.button === 0 && setDrag({ start: pointer(event), x: pointer(event) }))
        }
        onPointerMove={drag ? (event) => setDrag({ ...drag, x: pointer(event) }) : undefined}
        onPointerUp={finish}
        onPointerLeave={() => setDrag(null)}
      >
        <Line ref={chartRef} data={data} options={options} />
        {drag && (
          <div
            aria-hidden="true"
            style={{
              position: "absolute", top: 0, bottom: 0, pointerEvents: "none",
              left: Math.min(drag.start, drag.x), width: Math.abs(drag.x - drag.start),
              background: "var(--accent-soft)", opacity: 0.6,
            }}
          />
        )}
      </div>
    </div>
  );
}

/** Histogramme — répartition horaire, comparaison mensuelle, causes. */
export function BarChart({
  labels,
  series,
  height = 180,
  horizontal = false,
  stacked = false,
  legend,
  valueFormatter,
}) {
  const chrome = useChartTheme();

  const data = {
    labels,
    datasets: series.map((s) => ({
      label: s.label,
      data: s.data,
      backgroundColor: s.colors ? s.colors.map((c) => canvasColor(c)) : canvasColor(s.color),
      borderRadius: 2,
      borderSkipped: false,
      barPercentage: 0.82,
      categoryPercentage: 0.82,
    })),
  };

  const options = baseOptions(chrome, {
    legend: legend ?? series.length > 1,
    stacked,
    xTicks: horizontal ? 5 : 12,
  });
  options.indexAxis = horizontal ? "y" : "x";
  if (horizontal) {
    options.scales.x.grid = { color: chrome.grid, drawTicks: false };
    options.scales.y.grid = { display: false };
    options.scales.y.ticks.maxTicksLimit = 20;
  }
  if (valueFormatter) {
    options.plugins.tooltip.callbacks = {
      label: (context) =>
        `${context.dataset.label} : ${valueFormatter(horizontal ? context.parsed.x : context.parsed.y)}`,
    };
  }

  return (
    <div style={{ height }}>
      <Bar data={data} options={options} />
    </div>
  );
}

/**
 * Sparkline en SVG pur.
 *
 * Pas de Chart.js ici : une sparkline vit dans une cellule de tableau et
 * il peut y en avoir cinquante à l'écran. Cinquante canvas Chart.js, ce
 * sont cinquante contextes de rendu et une page qui rame ; cinquante
 * `<path>` ne coûtent rien.
 */
export function Sparkline({ values, color = "var(--accent)", width = 80, height = 20, fill = true }) {
  const points = (values ?? []).filter((v) => v !== null && v !== undefined);
  if (points.length < 2) {
    return (
      <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
        {points.length ? "1 seul point" : "pas de série"}
      </span>
    );
  }

  const min = Math.min(...points);
  const max = Math.max(...points);
  // Série plate : sans ce garde-fou, (max - min) vaut 0 et la ligne part
  // à l'infini.
  const span = max - min || 1;
  const step = width / (points.length - 1);

  const coords = points.map((value, index) => [
    index * step,
    height - ((value - min) / span) * (height - 2) - 1,
  ]);
  const line = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${line} L${width},${height} L0,${height} Z`;

  return (
    <svg width={width} height={height} style={{ display: "block", overflow: "visible" }} aria-hidden="true">
      {fill && <path d={area} fill={color} opacity="0.13" />}
      <path d={line} fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Carte de chaleur horaire (24 colonnes).
 *
 * Répond au besoin métier « à quelle heure tombent les pannes » — et,
 * indirectement, au dimensionnement des équipes de nuit. Une courbe sur
 * 24 points le dirait aussi, mais la bande de couleur se lit d'un coup
 * d'œil sans axe à décoder.
 */
export function HourHeatmap({ data, color = "var(--sev-high)", height = 34 }) {
  // Forme de GET /alerts/hour-distribution : { hour, count }.
  const byHour = new Map((data ?? []).map((row) => [row.hour, row.count]));
  const values = Array.from({ length: 24 }, (_, hour) => byHour.get(hour) ?? 0);
  const max = Math.max(...values, 1);

  return (
    <div>
      <div className="flex gap-[2px]" style={{ height }}>
        {values.map((value, hour) => (
          <div
            key={hour}
            className="flex-1 rounded-[2px]"
            title={`${String(hour).padStart(2, "0")} h — ${value} alerte${value > 1 ? "s" : ""}`}
            style={{
              background:
                value === 0
                  ? "var(--surface-3)"
                  : `color-mix(in srgb, ${color} ${Math.round(18 + (value / max) * 82)}%, transparent)`,
            }}
          />
        ))}
      </div>
      <div className="flex justify-between mt-1 text-[12px] num" style={{ color: "var(--ink-3)" }}>
        <span>00 h</span>
        <span>06 h</span>
        <span>12 h</span>
        <span>18 h</span>
        <span>23 h</span>
      </div>
    </div>
  );
}

/**
 * Anneau de répartition, en SVG.
 *
 * Chart.js sait le faire ; on s'en passe pour garder la maîtrise du trou
 * central, où l'on affiche le total — c'est cette valeur que l'œil
 * cherche en premier, pas la proportion des tranches.
 */
export function Donut({ segments, size = 116, thickness = 13, centerValue, centerLabel }) {
  const total = segments.reduce((sum, segment) => sum + (segment.value || 0), 0);
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--surface-3)"
          strokeWidth={thickness}
        />
        {total > 0 &&
          segments.map((segment) => {
            const fraction = (segment.value || 0) / total;
            const dash = fraction * circumference;
            const element = (
              <circle
                key={segment.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={segment.color}
                strokeWidth={thickness}
                strokeDasharray={`${dash} ${circumference - dash}`}
                strokeDashoffset={-offset}
              >
                <title>{`${segment.label} : ${segment.value}`}</title>
              </circle>
            );
            offset += dash;
            return element;
          })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
        <span className="stat-value" style={{ fontSize: Math.max(19, Math.round(size / 5.4)) }}>
          {centerValue}
        </span>
        {centerLabel && (
          <span className="text-[12px] uppercase tracking-[0.06em]" style={{ color: "var(--ink-3)" }}>
            {centerLabel}
          </span>
        )}
      </div>
    </div>
  );
}
