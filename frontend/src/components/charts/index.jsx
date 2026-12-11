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

/**
 * Couleurs de série (identité), dans un ordre FIXE : la 1re série prend
 * toujours --series-1, la 2e --series-2. Validées au contrôle daltonisme
 * (validate_palette, clair et sombre). Une couleur d'état (--sev-*,
 * --state-*) ne sert qu'à une série qui SIGNIFIE un état.
 */
const SERIES_COLORS = ["var(--series-1)", "var(--series-2)"];
const seriesColor = (index) => SERIES_COLORS[index] ?? "var(--ink-3)";

/**
 * Réticule : un filet vertical suit le pointeur et se cale sur l'abscisse
 * la plus proche (le lecteur vise une date, pas une ligne de 2 px).
 */
const crosshair = {
  id: "nocCrosshair",
  afterDatasetsDraw(chart, _args, options) {
    const active = chart.tooltip?.getActiveElements?.() ?? [];
    if (!active.length || chart.config.type !== "line") return;
    const { ctx, chartArea } = chart;
    const x = active[0].element.x;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.lineWidth = 1;
    ctx.strokeStyle = options.color ?? "rgba(128,128,128,.5)";
    ctx.stroke();
    ctx.restore();
  },
};
ChartJS.register(crosshair);

function baseOptions(chrome, { legend = false, yTitle, xTicks = 8, stacked = false, mark = "line" } = {}) {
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
              // La clé de légende reprend la marque : un trait pour une
              // courbe, un carré pour une barre.
              boxWidth: mark === "line" ? 14 : 8,
              boxHeight: 8,
              usePointStyle: true,
              pointStyle: mark === "line" ? "line" : "rect",
              font: { size: 12, family: chrome.font },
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
        cornerRadius: 4,
        displayColors: true,
        boxWidth: 12,
        boxHeight: 8,
        usePointStyle: true,
        titleFont: { size: 12, weight: "600", family: chrome.font },
        bodyFont: { size: 12, family: chrome.font },
        callbacks: {
          // Clé en trait (courbe) ou en carré (barre), jamais une pastille.
          labelPointStyle: () => ({ pointStyle: mark === "line" ? "line" : "rect", rotation: 0 }),
        },
      },
      nocCrosshair: { color: chrome.crosshair },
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
  const [showTable, setShowTable] = useState(false);
  series = series.map((item, index) => ({ ...item, color: item.color ?? seriesColor(index) }));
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
      borderColor: canvasColor(s.color ?? seriesColor(index)),
      backgroundColor:
        stacked ? canvasColor(s.color, 0.55) : s.fill ? canvasColor(s.color, 0.1) : canvasColor(s.color),
      // Courbe : 2 px, extrémités et jonctions arrondies. Aires empilées :
      // le trait prend la couleur du fond et sépare les couches (2 px).
      ...(stacked
        ? { borderColor: chrome.surface, borderWidth: 2 }
        : { borderWidth: s.width ?? 2 }),
      borderCapStyle: "round",
      borderJoinStyle: "round",
      borderDash: s.dashed ? [4, 3] : undefined,
      // Aires empilées : chaque série remplit jusqu'à la précédente.
      fill: stacked ? (index === 0 ? "origin" : "-1") : (s.fill ?? false),
      tension: 0.25,
      pointRadius: 0,
      // Point de survol : 8 px, cerclé de 2 px couleur du fond.
      pointHoverRadius: 4,
      pointHoverBorderWidth: 2,
      pointHoverBorderColor: chrome.surface,
      pointHoverBackgroundColor: canvasColor(s.color),
      pointHitRadius: 12,
      pointCounts: s.pointCounts,
      spanGaps: true,
    })),
  };

  const options = baseOptions(chrome, {
    legend: legend ?? series.length > 1,
    yTitle,
  });
  const format = valueFormatter ?? ((value) => (value ?? "").toLocaleString?.("fr-FR") ?? value);
  options.scales.y.max = yMax;
  options.scales.y.min = yMin;
  if (stacked) {
    options.scales.y.stacked = true;
    options.interaction = { mode: "index", intersect: false };
  }
  if (valueFormatter) {
    // La valeur d'abord, le nom de la série ensuite : au survol, le
    // lecteur connaît la série et cherche le chiffre.
    options.plugins.tooltip.callbacks.label = (context) => {
      const count = context.dataset.pointCounts?.[context.dataIndex];
      const contributors = Number.isFinite(count) ? `, ${count} équipement${count > 1 ? "s" : ""}` : "";
      return `${valueFormatter(context.parsed.y)}  ${context.dataset.label}${contributors}`;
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
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-pressed={showTable}
            onClick={() => setShowTable((value) => !value)}
            title="Afficher les valeurs sous forme de tableau"
          >
            {showTable ? "Graphique" : "Tableau"}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportCsv} title="Exporter les valeurs (CSV)">
            CSV
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={exportPng} title="Exporter l'image du graphique (PNG)">
            PNG
          </button>
          </>)}
        </div>
      )}
      {showTable && <ChartTable labels={labels} series={series} format={format} height={height} />}
      <div
        hidden={showTable}
        role="img"
        aria-label={`Courbe : ${series.map((item) => item.label).join(", ")}. Valeurs dans le tableau qui suit.`}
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
      {!showTable && <ChartTable labels={labels} series={series} format={format} srOnly />}
    </div>
  );
}

/**
 * Vue tableau d'un graphique : les mêmes valeurs, lisibles sans la couleur
 * ni le survol. Visible à la demande (bouton « Tableau »), toujours
 * présente pour les lecteurs d'écran.
 */
function ChartTable({ labels, series, format, height, srOnly = false }) {
  return (
    <div className={srOnly ? "sr-only" : "overflow-auto"} style={srOnly ? undefined : { maxHeight: height }}>
      <table className="tbl">
        <thead>
          <tr>
            <th scope="col">Abscisse</th>
            {series.map((item) => (
              <th key={item.label} scope="col" style={{ textAlign: "right" }}>
                {item.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {labels.map((label, index) => (
            <tr key={`${label}-${index}`}>
              <th scope="row" style={{ fontWeight: 400, textAlign: "left" }}>{label}</th>
              {series.map((item) => (
                <td key={item.label} className="num" style={{ textAlign: "right" }}>
                  {item.data?.[index] === null || item.data?.[index] === undefined ? "—" : format(item.data[index])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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
    datasets: series.map((s, index) => ({
      label: s.label,
      data: s.data,
      backgroundColor: s.colors
        ? s.colors.map((c) => canvasColor(c))
        : canvasColor(s.color ?? seriesColor(index)),
      // Barre fine (24 px au plus), bout arrondi de 4 px côté donnée,
      // carrée sur la ligne de base.
      borderRadius: 4,
      borderSkipped: "start",
      maxBarThickness: 24,
      // Barres voisines d'un même groupe : 2 px de fond entre elles.
      borderWidth: series.length > 1 ? { left: 1, right: 1, top: 0, bottom: 0 } : 0,
      borderColor: chrome.surface,
      barPercentage: 0.82,
      categoryPercentage: 0.82,
    })),
  };

  const options = baseOptions(chrome, {
    legend: legend ?? series.length > 1,
    stacked,
    xTicks: horizontal ? 5 : 12,
    mark: "bar",
  });
  options.indexAxis = horizontal ? "y" : "x";
  if (horizontal) {
    options.scales.x.grid = { color: chrome.grid, drawTicks: false };
    options.scales.y.grid = { display: false };
    options.scales.y.ticks.maxTicksLimit = 20;
  }
  if (valueFormatter) {
    options.plugins.tooltip.callbacks.label = (context) =>
      `${valueFormatter(horizontal ? context.parsed.x : context.parsed.y)}  ${context.dataset.label}`;
  }
  const format = valueFormatter ?? ((value) => value?.toLocaleString?.("fr-FR") ?? value);

  return (
    <div>
      <div
        style={{ height }}
        role="img"
        aria-label={`Histogramme : ${series.map((item) => item.label).join(", ")}. Valeurs dans le tableau qui suit.`}
      >
        <Bar data={data} options={options} />
      </div>
      <ChartTable labels={labels} series={series} format={format} srOnly />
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
      {fill && <path d={area} fill={color} opacity="0.1" />}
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
  // Échelle d'une seule teinte, du pâle (peu) au plein (beaucoup) ; une
  // heure sans alerte reste à la couleur de piste.
  const shade = (value) =>
    value === 0
      ? "var(--surface-3)"
      : `color-mix(in srgb, ${color} ${Math.round(18 + (value / max) * 82)}%, var(--surface))`;
  const hourLabel = (hour) => `${String(hour).padStart(2, "0")} h`;
  const alerts = (value) => `${value} alerte${value > 1 ? "s" : ""}`;
  const peak = values.indexOf(Math.max(...values));

  return (
    <div>
      <div
        className="flex gap-[2px]"
        style={{ height }}
        role="img"
        aria-label={`Alertes par heure. Pic à ${hourLabel(peak)} (${alerts(values[peak])}). Détail dans le tableau qui suit.`}
      >
        {values.map((value, hour) => (
          <div
            key={hour}
            className="flex-1 rounded-[2px]"
            title={`${hourLabel(hour)} — ${alerts(value)}`}
            style={{ background: shade(value) }}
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
      {/* Légende de l'échelle : sans elle, la couleur ne dit pas combien. */}
      <div className="flex items-center gap-1.5 mt-1.5 text-[12px]" style={{ color: "var(--ink-3)" }}>
        <span>0</span>
        <span
          aria-hidden="true"
          className="rounded-[2px]"
          style={{
            width: 72,
            height: 6,
            background: `linear-gradient(90deg, ${shade(0)}, ${shade(1)} 8%, ${shade(max)})`,
          }}
        />
        <span className="num">{alerts(max)} au plus par heure</span>
      </div>
      <ChartTable
        srOnly
        labels={values.map((_, hour) => hourLabel(hour))}
        series={[{ label: "Alertes", data: values }]}
        format={(value) => String(value)}
      />
    </div>
  );
}
