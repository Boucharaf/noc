import Stat from "../ui/Stat";
import { pluralS, availabilityBasis, bandwidth, decimal, num, pct } from "../../lib/format";
import { fleetColor, METRIC_BANDS, THRESHOLDS, thresholdColor, thresholdTarget, thresholdText } from "../../lib/vocabulary";
import { useKpiTrend, useLiveTrend } from "../../hooks/queries";
import { useWindowStore, windowDays, windowLabel } from "../../store/ui";

/**
 * Constantes vitales du réseau.
 *
 * Les six mesures que le document métier appelle « KPI réseau » :
 * disponibilité, pertes, latence, bande passante, CPU, mémoire — plus le
 * nombre d'équipements qui remontent effectivement des données.
 *
 * Ce DERNIER chiffre est le plus important de la rangée, et c'est celui
 * qu'aucun dashboard générique n'affiche : une latence moyenne de 12 ms
 * calculée sur 4 équipements au lieu de 300 n'est pas une bonne
 * nouvelle, c'est une panne de collecte. La tuile passe donc en alerte
 * quand la couverture s'effondre, au lieu d'afficher fièrement une
 * moyenne flatteuse.
 */
// Jauge « objectif » de chaque mesure : la cible est un repère sur la
// barre, l'écart se voit sans lire. Pour une mesure où plus bas est mieux
// (latence, pertes), la jauge se remplit vers le seuil à NE PAS dépasser.
// Repère = borne ORANGE publiée par le backend (config.METRIC_BANDS).
const band = (metric) => METRIC_BANDS[metric]?.default ?? [null, null];
const GAUGES = {
  get availability_pct() {
    return { target: THRESHOLDS.fleet[0], max: 100 };
  },
  get packet_loss_pct() {
    return { target: band("packet_loss_pct")[0], max: Math.max(5, band("packet_loss_pct")[1] * 2) };
  },
  get latency_ms() {
    return { target: band("latency_ms")[0], max: Math.max(200, band("latency_ms")[1] * 2) };
  },
  get bandwidth_util_pct() {
    return { target: band("bandwidth_util_pct")[0], max: 100 };
  },
  get cpu_pct() {
    return { target: band("cpu_pct")[0], max: 100 };
  },
  get ram_pct() {
    return { target: band("ram_pct")[0], max: 100 };
  },
  get disk_pct() {
    return { target: band("disk_pct")[0], max: 100 };
  },
};

/** Variation entre le premier et le dernier point d'une série. */
function trendDelta(series) {
  const values = (series ?? []).filter((value) => value !== null && value !== undefined);
  if (values.length < 2) return "évolution non disponible";
  const change = Math.round(values[values.length - 1] - values[0]);
  if (change === 0) return "= stable";
  return change > 0 ? `▲ +${num(change)}` : `▼ ${num(change)}`;
}

// `hideDown` : sans la tuile « Équipements hors service », quand l'écran la montre déjà
// (rangée de KPI et liste des équipements hors service de la console).
export default function NetworkVitals({ data, expectedNodes, compact = false, query, hideDown = false }) {
  // INC-34 : la tendance « HS » suit la période globale — historique court
  // jusqu'à 24 h, bilans journaliers au-delà.
  const hours = useWindowStore((s) => s.hours);
  const live = useLiveTrend();
  const daily = useKpiTrend(windowDays(hours));
  const downSeries =
    hours > 24 ? (daily.data ?? []).map((row) => row.down) : live.data?.nodesDown;
  const downDelta = trendDelta(downSeries);

  // Avant la première réponse, « 0 / 9 mesures, toutes non collectées »
  // serait faux : on réserve la place avec des tuiles en chargement (INC-36).
  if (query?.isLoading) {
    return ["Parc en service", "Perte paquets", "Équip. supervisés", "Équipements hors service"].map((label) => (
      <Stat key={label} label={label} loading compact={compact} />
    ));
  }
  if (query?.isError && !data) {
    return <Stat label="Mesures réseau" query={query} compact={compact} sources="metrics" />;
  }
  // Ce que l'ETL publie RÉELLEMENT : une métrique absente de cette liste
  // n'est pas à zéro, elle n'est pas collectée. La distinction est faite
  // ici une fois pour toutes.
  const available = data?.metric_types_available ?? [];
  const has = (type) => available.includes(type);

  const reporting = data?.nodes_reporting ?? null;
  const coverageRatio = expectedNodes && reporting !== null ? reporting / expectedNodes : null;
  const reportingColor =
    coverageRatio === null
      ? undefined
      : coverageRatio >= 0.9
        ? "var(--state-up)"
        : coverageRatio >= 0.6
          ? "var(--sev-medium)"
          : "var(--sev-critical)";

  const tiles = [
    {
      key: "availability_pct",
      label: "Parc en service",
      value: has("availability_pct") ? pct(data?.availability_pct, 2) : null,
      color: fleetColor(data?.availability_pct),
      target: thresholdTarget("fleet"),
    },
    {
      key: "packet_loss_pct",
      label: "Perte paquets",
      value: has("packet_loss_pct") ? pct(data?.packet_loss_pct, 2) : null,
      raw: data?.packet_loss_pct,
      color: thresholdColor("packet_loss_pct", data?.packet_loss_pct),
      target: thresholdText("packet_loss_pct"),
    },
    {
      // KPI-19 : la latence se lit au 95e percentile (la moyenne masque les
      // équipements lents derrière les rapides).
      key: "latency_ms",
      label: "Latence p95",
      value: has("latency_ms") && data?.p95_latency_ms != null ? `${decimal(data.p95_latency_ms, 0)} ms` : null,
      raw: data?.p95_latency_ms,
      color: thresholdColor("latency_ms", data?.p95_latency_ms),
      target: thresholdText("latency_ms"),
    },
    {
      key: "bandwidth_in_mbps",
      label: "Débit entrant",
      value: has("bandwidth_in_mbps") ? bandwidth(data?.avg_bandwidth_in_mbps) : null,
      color: undefined,
      target: null,
    },
    {
      key: "bandwidth_out_mbps",
      label: "Débit sortant",
      value: has("bandwidth_out_mbps") ? bandwidth(data?.avg_bandwidth_out_mbps) : null,
      color: undefined,
      target: null,
    },
    {
      // KPI-22 : seulement là où le débit ET la capacité installée sont connus.
      key: "bandwidth_util_pct",
      label: "Utilisation bande passante",
      value: data?.capacity_usage ? pct(data.capacity_usage.utilisation_pct, 1) : null,
      raw: data?.capacity_usage?.utilisation_pct,
      color: thresholdColor("bandwidth_util_pct", data?.capacity_usage?.utilisation_pct),
      target: thresholdText("bandwidth_util_pct"),
      nodes: data?.capacity_usage?.nodes,
    },
    {
      key: "cpu_pct",
      label: "CPU moyen",
      value: has("cpu_pct") ? pct(data?.avg_cpu_pct, 0) : null,
      raw: data?.avg_cpu_pct,
      color: thresholdColor("cpu_pct", data?.avg_cpu_pct),
      target: thresholdText("cpu_pct"),
    },
    {
      key: "ram_pct",
      label: "Mémoire moy.",
      value: has("ram_pct") ? pct(data?.avg_ram_pct, 0) : null,
      raw: data?.avg_ram_pct,
      color: thresholdColor("ram_pct", data?.avg_ram_pct),
      target: thresholdText("ram_pct"),
    },
    {
      key: "disk_pct",
      label: "Disque moyen",
      value: has("disk_pct") ? pct(data?.avg_disk_pct, 0) : null,
      raw: data?.avg_disk_pct,
      color: thresholdColor("disk_pct", data?.avg_disk_pct),
      target: thresholdText("disk_pct"),
    },
    {
      key: "uptime",
      label: "Uptime moyen",
      value: has("uptime") ? `${decimal(data?.avg_uptime, 1)} j` : null,
      color: thresholdColor("uptime", data?.avg_uptime),
      target: null,
    },
  ];

  // Seules les mesures COLLECTÉES ont une tuile ; les autres sont nommées dans
  // une tuile unique. Sept cases « — » côte à côte occupaient une rangée
  // entière de l'écran pour dire une seule chose : « non collecté ».
  const collected = tiles.filter((tile) => tile.value);
  const missing = tiles.filter((tile) => !tile.value);

  return (
    <>
      {collected.map((tile) => (
        <Stat
          query={query}
          key={tile.key}
          label={tile.label}
          value={tile.value}
          color={tile.color}
          target={tile.target}
          compact={compact}
          sources={tile.key === "availability_pct" ? "fleet" : "metrics"}
          // INC-27 : la tuile ouvre l'écran Performance SUR SA mesure.
          to={tile.key === "uptime" ? undefined : `/performance?mesure=${tile.key}`}
          gauge={
            GAUGES[tile.key] && {
              ...GAUGES[tile.key],
              value: tile.key === "availability_pct" ? data?.availability_pct : tile.raw,
            }
          }

          // Une moyenne sur 6 équipements d'un parc de 1 300 doit le dire.
          // Parc en service : base du calcul affichée (AM-34).
          hint={
            tile.key === "availability_pct"
              ? availabilityBasis(data?.availability_basis)
              : tile.nodes != null
                ? `sur ${num(tile.nodes)} équip. dont débit et capacité sont connus`
                : data?.metric_nodes?.[tile.key] != null
                ? `sur ${num(data.metric_nodes[tile.key])} équip. mesuré${pluralS(data.metric_nodes[tile.key])}`
                : undefined
          }
        />
      ))}
      {missing.length > 0 && (
        <Stat
          query={query}
          // INC-06 : une couverture (mesures publiées / mesures suivies), et
          // non un « 8 » sans unité.
          label="Couverture des mesures"
          value={`${num(collected.length)} / ${num(tiles.length)}`}
          unit="mesures"
          color={collected.length ? "var(--sev-medium)" : "var(--sev-critical)"}
          compact={compact}
          // On dit lesquelles et pourquoi : sans cela la case vide passe pour
          // un défaut d'affichage alors qu'aucun connecteur ne la publie.
          hint={`non collectées : ${missing.map((tile) => tile.label.toLowerCase()).join(", ")}`}
          sources="metrics"
        />
      )}
      <Stat
        query={query}
        label="Équip. supervisés"
        value={num(reporting)}
        color={reportingColor}
        compact={compact}
        hint={
          expectedNodes
            ? `sur ${num(expectedNodes)} au parc${
                data?.nodes_unsupervised ? ` · ${num(data.nodes_unsupervised)} non supervisé${pluralS(data.nodes_unsupervised)}` : ""
              }`
            : "aucune référence de parc"
        }
        status={
          coverageRatio !== null && coverageRatio < 0.6 ? "var(--sev-critical)" : undefined
        }
      />
      {!hideDown && <Stat
        query={query}
        label="Équipements hors service"
        value={num(data?.nodes_down)}
        color={data?.nodes_down ? "var(--state-down)" : "var(--state-up)"}
        compact={compact}
        // INC-26 : la variation est écrite en clair (« = » ou « ▲ +2 »).
        hint={`${downDelta} sur ${windowLabel(hours)}`}
        spark={downSeries}
        invertDelta
      />}
    </>
  );
}
