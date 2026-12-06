import { MISSING } from "./format";
/**
 * Vocabulaire métier partagé : sévérités, statuts, états d'équipement,
 * métriques, outils sources.
 *
 * Un seul endroit pour chaque correspondance « valeur backend → libellé
 * français + couleur ». Dupliquer ces tables dans chaque page produit
 * immanquablement un écran où « high » s'affiche « Élevé » et un autre
 * « Majeur », avec deux oranges différents — le genre d'incohérence qui
 * fait douter un exploitant de ce qu'il lit.
 *
 * Les couleurs sont des variables CSS et non des hex : le thème clair les
 * redéfinit, et une valeur codée en dur ici y deviendrait illisible.
 */

/* ------------------------------------------------------------------ */
/* Sévérité — vocabulaire NORMALISÉ produit par la vue v_incident      */
/* ------------------------------------------------------------------ */
export const SEVERITIES = ["critical", "high", "medium", "low", "info", "unknown"];

export const SEVERITY = {
  critical: { label: "Critique", plural: "Critiques", short: "Critique", color: "var(--sev-critical)", rank: 0 },
  // Accord au féminin (« une gravité, une alerte ») — INC-17 : une seule
  // échelle, écrite pareil partout.
  high: { label: "Majeure", plural: "Majeures", short: "Majeure", color: "var(--sev-high)", rank: 1 },
  medium: { label: "Moyenne", plural: "Moyennes", short: "Moyenne", color: "var(--sev-medium)", rank: 2 },
  low: { label: "Mineure", plural: "Mineures", short: "Mineure", color: "var(--sev-low)", rank: 3 },
  info: { label: "Information", short: "Information", color: "var(--sev-info)", rank: 4 },
  unknown: { label: "Inconnue", short: "Inconnue", color: "var(--sev-unknown)", rank: 5 },
};

export const severityMeta = (value) => SEVERITY[value] ?? SEVERITY.unknown;

/* ------------------------------------------------------------------ */
/* Statut d'incident                                                    */
/* ------------------------------------------------------------------ */
export const STATUSES = ["open", "acknowledged", "resolved", "closed"];

export const STATUS = {
  open: { label: "Ouvert", color: "var(--sev-critical)" },
  acknowledged: { label: "Acquitté", color: "var(--sev-medium)" },
  resolved: { label: "Résolu", color: "var(--state-up)" },
  closed: { label: "Clos", color: "var(--ink-3)" },
};

export const statusMeta = (value) => STATUS[value] ?? { label: value ?? MISSING.notProvided, color: "var(--ink-3)" };

/* ------------------------------------------------------------------ */
/* État d'un équipement — miroir de integrations/models.py::NODE_STATES */
/* ------------------------------------------------------------------ */
// « unknown » DOIT figurer ici : sans lui, les équipements à l'état inconnu
// (états contradictoires entre outils, CI vus par la seule CMDB) n'étaient
// comptés dans aucune tuile, et le total ne se retrouvait pas.
// « silent » (muet) est fusionné dans « unknown » par le collecteur.
export const NODE_STATES = ["down", "degraded", "maintenance", "up", "unknown"];

export const NODE_STATE = {
  down: {
    label: "Hors service",
    color: "var(--state-down)",
    hint: "Panne confirmée par un outil de supervision, sur une mesure récente.",
  },
  degraded: {
    label: "Perturbé",
    color: "var(--state-degraded)",
    hint: "Répond, mais avec une anomalie : pertes de paquets, service en défaut, alerte moyenne ou plus.",
  },
  // Fusionné dans « Inconnu » : un équipement dont l'outil ne remonte plus
  // rien n'est ni en marche ni en panne connue.
  silent: {
    label: "Inconnu",
    color: "var(--state-unknown)",
    hint: "État non mesuré : l'outil ne remonte rien sur cet équipement.",
  },
  maintenance: {
    label: "Maintenance",
    color: "var(--state-maintenance)",
    hint: "Couvert par une fenêtre de maintenance planifiée : exclu du calcul de disponibilité.",
  },
  up: { label: "Normal", color: "var(--state-up)", hint: "Mesure récente et indicateurs dans les seuils (aucune alerte moyenne ou plus)." },
  unknown: {
    label: "Inconnu",
    color: "var(--state-unknown)",
    hint: "Non observé : aucune mesure récente ne confirme son état, ou il n'est connu que de l'inventaire.",
  },
  inactive: {
    label: "Désactivé",
    color: "var(--state-inactive)",
    hint: "Marqué inactif dans l'inventaire — hors périmètre de supervision.",
  },
};

export const nodeStateMeta = (value) =>
  NODE_STATE[value] ?? { label: value ?? MISSING.noData, color: "var(--ink-3)", hint: "" };

/* ------------------------------------------------------------------ */
/* Métriques — miroir de etl/transform/normalize_metrics.py            */
/* ------------------------------------------------------------------ */
export const METRICS = {
  availability_pct: {
    label: "Disponibilité",
    unit: "%",
    digits: 2,
    // `higherIsBetter` pilote à la fois le sens des classements et la
    // couleur d'un seuil franchi : sans lui, une latence basse
    // s'afficherait en rouge.
    higherIsBetter: true,
    target: 99,
    color: "var(--state-up)",
  },
  latency_ms: {
    label: "Latence",
    unit: "ms",
    digits: 0,
    higherIsBetter: false,
    target: 100,
    color: "var(--sev-info)",
  },
  packet_loss_pct: {
    label: "Perte de paquets",
    unit: "%",
    digits: 2,
    higherIsBetter: false,
    target: 2,
    color: "var(--sev-high)",
  },
  cpu_pct: {
    label: "CPU",
    unit: "%",
    digits: 0,
    higherIsBetter: false,
    target: 80,
    color: "var(--sev-medium)",
  },
  ram_pct: {
    label: "Mémoire",
    unit: "%",
    digits: 0,
    higherIsBetter: false,
    target: 85,
    color: "var(--state-maintenance)",
  },
  bandwidth_in_mbps: {
    label: "Débit entrant",
    unit: "Mb/s",
    digits: 1,
    higherIsBetter: null, // ni bon ni mauvais : c'est une charge, pas un score
    target: null,
    color: "var(--accent)",
  },
  bandwidth_out_mbps: {
    label: "Débit sortant",
    unit: "Mb/s",
    digits: 1,
    higherIsBetter: null,
    target: null,
    color: "var(--sev-low)",
  },
  // Mesures CALCULÉES par le NOC (backend : metrics_service._fetch_metric).
  jitter_ms: {
    label: "Gigue",
    unit: "ms",
    digits: 1,
    higherIsBetter: false,
    target: null,
    color: "var(--sev-low)",
    derived: "écart entre deux mesures de latence successives (RFC 3550)",
  },
  bandwidth_util_pct: {
    label: "Utilisation bande passante",
    unit: "%",
    digits: 1,
    higherIsBetter: false,
    target: null,
    color: "var(--accent)",
    derived: "débit le plus chargé des deux sens ÷ capacité installée (NetXMS)",
  },
  disk_pct: {
    label: "Disque", unit: "%", digits: 0, higherIsBetter: false, target: 90, color: "var(--sev-high)",
  },
  temp_cpu: {
    label: "Temp. CPU", unit: "°C", digits: 1, higherIsBetter: false, target: 75, color: "var(--sev-high)",
  },
  cpu_load: {
    label: "Charge (Load)", unit: "", digits: 2, higherIsBetter: false, target: null, color: "var(--sev-info)",
  },
  proc_count: {
    label: "Processus", unit: "", digits: 0, higherIsBetter: null, target: null, color: "var(--ink-2)",
  },
  uptime: {
    label: "Uptime", unit: " j", digits: 1, higherIsBetter: true, target: null, color: "var(--state-up)",
  },
  if_errors: {
    label: "Err. réseau", unit: "", digits: 0, higherIsBetter: false, target: 0, color: "var(--sev-critical)",
  },
  dci_custom: {
    label: "Sonde divers", unit: "", digits: 1, higherIsBetter: null, target: null, color: "var(--accent)",
  },
  rssi: {
    label: "Signal Radio", unit: "dBm", digits: 0, higherIsBetter: true, target: -70, color: "var(--state-up)",
  },
};

export const METRIC_TYPES = Object.keys(METRICS);

/** Onglets de l'écran Performance : les mesures de référence d'abord. */
export const PERFORMANCE_METRICS = [
  "availability_pct", "latency_ms", "packet_loss_pct", "jitter_ms",
  "bandwidth_in_mbps", "bandwidth_out_mbps", "bandwidth_util_pct", "if_errors",
  "cpu_pct", "ram_pct", "disk_pct",
  ...METRIC_TYPES.filter((type) => ![
    "availability_pct", "latency_ms", "packet_loss_pct", "jitter_ms", "bandwidth_in_mbps",
    "bandwidth_out_mbps", "bandwidth_util_pct", "if_errors", "cpu_pct", "ram_pct", "disk_pct",
  ].includes(type)),
];

/**
 * Seuils de PERFORMANCE [orange, rouge] par classe de liaison (KPI-19 à 24) :
 * vert sous l'orange, rouge au-delà du rouge. Valeurs par défaut ; le backend
 * publie celles qui sont configurées (config.METRIC_BANDS, variables
 * THRESHOLD_*) via /overview. Une latence de 600 ms est normale en VSAT.
 */
export const METRIC_BANDS = {
  latency_ms: { default: [50, 150], radio: [80, 200], vsat: [700, 1000] },
  packet_loss_pct: { default: [0.5, 2], radio: [1, 3], vsat: [1, 3] },
  jitter_ms: { default: [30, 30], radio: [30, 30], vsat: [50, 50] },
  bandwidth_util_pct: { default: [70, 85], radio: [70, 85], vsat: [70, 85] },
  cpu_pct: { default: [80, 90], radio: [80, 90], vsat: [80, 90] },
  ram_pct: { default: [80, 90], radio: [80, 90], vsat: [80, 90] },
  disk_pct: { default: [80, 90], radio: [80, 90], vsat: [80, 90] },
};

export const LINK_CLASS_LABEL = { default: "fibre / LAN", radio: "faisceau hertzien", vsat: "VSAT" };

/** Classe de liaison d'un équipement d'après son rôle — miroir de config.link_class. */
export const linkClassOf = (role) =>
  ({ "Faisceau hertzien": "radio", "Terminal VSAT": "vsat" })[role] ?? "default";

function bandsOf(metricType, linkClass = "default") {
  const bands = METRIC_BANDS[metricType];
  return bands ? bands[linkClass] ?? bands.default : null;
}

/** Libellé d'un seuil : « vert < 50 · rouge > 150 ms », ou « objectif < 30 ms ». */
export function thresholdText(metricType, linkClass = "default") {
  const band = bandsOf(metricType, linkClass);
  if (!band) return null;
  const unit = metricMeta(metricType).unit === "%" ? " %" : ` ${metricMeta(metricType).unit}`;
  const [orange, red] = band.map((value) => String(value).replace(".", ","));
  return band[0] === band[1] ? `objectif < ${orange}${unit}` : `vert < ${orange} · rouge > ${red}${unit}`;
}

/** Borne de dégradation (orange) d'une mesure, pour la ligne de seuil d'un graphique. */
export function thresholdLine(metricType, linkClass = "default") {
  return bandsOf(metricType, linkClass)?.[0] ?? metricMeta(metricType).target ?? null;
}

export const metricMeta = (type) =>
  METRICS[type] ?? { label: type, unit: "", digits: 2, higherIsBetter: null, target: null };

/**
 * Couleur d'une valeur selon son seuil métier.
 * Renvoie `null` quand la métrique n'a pas de seuil (trafic) : l'appelant
 * doit alors garder l'encre neutre plutôt que d'inventer un verdict.
 */
export function thresholdColor(metricType, value, linkClass = "default") {
  const meta = metricMeta(metricType);
  if (value === null || value === undefined) return null;
  const v = Number(value);
  const band = bandsOf(metricType, linkClass);
  if (band) {
    if (v < band[0]) return "var(--state-up)";
    if (v <= band[1] && band[0] !== band[1]) return "var(--sev-medium)";
    return "var(--sev-critical)";
  }
  if (meta.target === null) return null;
  if (meta.higherIsBetter) {
    if (v >= meta.target) return "var(--state-up)";
    if (v >= meta.target - 2) return "var(--sev-medium)";
    return "var(--sev-critical)";
  }
  if (v <= meta.target) return "var(--state-up)";
  if (v <= meta.target * 1.5) return "var(--sev-medium)";
  return "var(--sev-critical)";
}

/**
 * Seuils [vert, orange] de l'agence (feuille « KPI NOC référence ») :
 * KPI-01 pour la disponibilité sur la durée (cœur, accès), KPI-02 pour le
 * parc en service. Valeurs par défaut ; le backend publie celles qui sont
 * configurées (AVAILABILITY_THRESHOLDS_*, FLEET_THRESHOLDS).
 */
export const THRESHOLDS = { core: [99.9, 99], access: [99, 97], fleet: [98, 90] };

export function applyThresholds(values, metricBands) {
  for (const key of Object.keys(THRESHOLDS)) {
    if (Array.isArray(values?.[key]) && values[key].length === 2) THRESHOLDS[key] = values[key];
  }
  for (const [metric, classes] of Object.entries(metricBands ?? {})) {
    for (const [linkClass, band] of Object.entries(classes ?? {})) {
      if (Array.isArray(band) && band.length === 2) {
        METRIC_BANDS[metric] = { ...(METRIC_BANDS[metric] ?? {}), [linkClass]: band };
      }
    }
  }
}

function levelColor(value, [green, orange]) {
  if (value === null || value === undefined) return "var(--ink-3)";
  if (value >= green) return "var(--state-up)";
  if (value >= orange) return "var(--sev-medium)";
  return "var(--sev-critical)";
}

const shown = (value) => String(value).replace(".", ",");

/** Cible affichée sous une tuile : « ≥ 99 % ». */
export function thresholdTarget(kind) {
  return `≥ ${shown(THRESHOLDS[kind][0])} %`;
}

/** Disponibilité sur la durée (KPI-01). Sans classe connue : accès. */
export function availabilityColor(value, kind = "access") {
  return levelColor(value, THRESHOLDS[kind] ?? THRESHOLDS.access);
}

/** « cœur 98,20 % · accès 73,10 % » : leurs seuils diffèrent (KPI-01). */
export function classHint(classes) {
  const parts = [["core", "cœur"], ["access", "accès"]]
    .filter(([key]) => classes?.[key]?.average_pct != null)
    .map(([key, label]) => `${label} ${classes[key].average_pct.toFixed(2).replace(".", ",")} %`);
  return parts.length ? parts.join(" · ") : undefined;
}

/** Parc en service à l'instant (KPI-02). */
export function fleetColor(value) {
  return levelColor(value, THRESHOLDS.fleet);
}

/** Légende des couleurs du parc en service : [couleur, libellé]. */
export function fleetLegend() {
  const [green, orange] = THRESHOLDS.fleet;
  return [
    ["var(--state-up)", `≥ ${shown(green)} %`],
    ["var(--sev-medium)", `${shown(orange)}–${shown(green)} %`],
    ["var(--sev-critical)", `< ${shown(orange)} % ou ≥ 1 panne / critique`],
  ];
}

/**
 * État d'une ZONE (région, province, site) — règle UNIQUE de la carte et de
 * la fiche site (INC-18) : le PIRE état de ses équipements prime sur la
 * moyenne. Verdict du backend (formulas.zone_state) :
 *   critical      au moins un équipement hors service ou une alerte critique
 *                 confirmée → rouge, quelle que soit la disponibilité ;
 *   unsupervised  aucun équipement supervisé → gris, jamais vert ;
 *   rated         couleur des seuils du parc en service (KPI-02).
 * Les tickets iTop n'entrent PAS dans la couleur : leur absence ne prouve pas
 * qu'un site fonctionne.
 */
export function zoneMeta(row) {
  if (!row) return { color: "var(--state-unknown)", label: "Inconnu" };
  if (row.zone_state === "critical") {
    return {
      color: "var(--sev-critical)",
      label: row.down ? "Panne en cours" : "Alerte critique en cours",
    };
  }
  if (row.zone_state === "unsupervised" || row.availability_pct == null) {
    return { color: "var(--state-unknown)", label: "Non supervisé" };
  }
  const [green, orange] = THRESHOLDS.fleet;
  const value = row.availability_pct;
  if (value >= green) return { color: "var(--state-up)", label: "Nominal" };
  if (value >= orange) return { color: "var(--sev-medium)", label: "Dégradé" };
  return { color: "var(--sev-critical)", label: "Critique" };
}

/** Légende de zoneMeta : [couleur, libellé], dans l'ordre de gravité. */
export function zoneLegend() {
  return [...fleetLegend(), ["var(--state-unknown)", "non supervisé"]];
}

/** Légende des états d'équipement (carte au niveau du site). */
export function nodeStateLegend() {
  return ["up", "degraded", "down", "maintenance", "unknown"]
    .filter((state) => NODE_STATE[state])
    .map((state) => [NODE_STATE[state].color, NODE_STATE[state].label]);
}

/* ------------------------------------------------------------------ */
/* Type d'équipement (INC-33, AM-32)                                    */
/* ------------------------------------------------------------------ */
// Les outils publient leurs valeurs brutes, en anglais et à des niveaux
// différents : « host » (Centreon), « NetworkDevice » (classe iTop),
// « 7750 SR-7 » (un MODÈLE Nokia, pas un type). Un seul dictionnaire, en
// français ; une valeur qui ressemble à une référence de modèle est
// affichée comme modèle d'un « Équipement réseau ».
const NODE_TYPE = {
  host: "Hôte",
  networkdevice: "Équipement réseau",
  router: "Routeur",
  switch: "Commutateur",
  firewall: "Pare-feu",
  server: "Serveur",
  virtualmachine: "Machine virtuelle",
  vm: "Machine virtuelle",
  pc: "Poste de travail",
  printer: "Imprimante",
  storagesystem: "Stockage",
  nas: "Stockage",
  san: "Stockage",
  wifi: "Borne Wi-Fi",
  accesspoint: "Borne Wi-Fi",
  ups: "Onduleur",
  ne: "Équipement réseau",
};

export function nodeTypeInfo(raw) {
  if (!raw) return { type: null, model: null };
  const key = String(raw).replace(/[\s_-]/g, "").toLowerCase();
  if (NODE_TYPE[key]) return { type: NODE_TYPE[key], model: null };
  // « 7750 SR-7 », « 7210 SAS-M » : une référence de modèle.
  if (/\d/.test(raw)) return { type: "Équipement réseau", model: String(raw) };
  return { type: String(raw), model: null };
}

export const nodeTypeLabel = (raw) => nodeTypeInfo(raw).type;

/* ------------------------------------------------------------------ */
/* Outils sources                                                       */
/* ------------------------------------------------------------------ */
export const TOOL_LABEL = {
  zabbix: "Zabbix",
  itop: "iTop",
  netxms: "NetXMS",
  centreon: "Centreon",
  nagios: "Nagios",
  nsp: "Nokia NSP",
};

export const toolLabel = (tool) => TOOL_LABEL[tool] ?? tool ?? MISSING.notProvided;

/* ------------------------------------------------------------------ */
/* État d'un collecteur ETL (services/interop_service.py)              */
/* ------------------------------------------------------------------ */
export const TOOL_STATE = {
  ok: { label: "Opérationnelle", color: "var(--state-up)" },
  partial: { label: "Lecture partielle", color: "var(--sev-medium)" },
  no_data: { label: "Aucune donnée", color: "var(--sev-medium)" },
  stale: { label: "En retard", color: "var(--sev-medium)" },
  stopped: { label: "Source arrêtée", color: "var(--sev-high)" },
  error: { label: "Indisponible", color: "var(--sev-critical)" },
  not_configured: { label: "Non configuré", color: "var(--ink-3)" },
  unknown: { label: "Jamais collecté", color: "var(--state-silent)" },
};

export const toolStateMeta = (state) =>
  TOOL_STATE[state] ?? { label: state ?? MISSING.noData, color: "var(--ink-3)" };

/* ------------------------------------------------------------------ */
/* Statuts d'intervention terrain                                       */
/* ------------------------------------------------------------------ */
export const FIELD_STATUS = {
  scheduled: { label: "Planifiée", color: "var(--ink-2)" },
  en_route: { label: "En route", color: "var(--sev-info)" },
  on_site: { label: "Sur site", color: "var(--sev-medium)" },
  done: { label: "Terminée", color: "var(--state-up)" },
  cancelled: { label: "Annulée", color: "var(--ink-3)" },
};

export const fieldStatusMeta = (status) =>
  FIELD_STATUS[status] ?? { label: status ?? MISSING.notProvided, color: "var(--ink-3)" };

/* ------------------------------------------------------------------ */
/* Actions de la chronologie d'un incident                              */
/* ------------------------------------------------------------------ */
export const TIMELINE_ACTION = {
  created: "Création",
  acknowledged: "Acquittement",
  assigned: "Affectation",
  escalated: "Escalade",
  commented: "Commentaire",
  resolved: "Résolution",
  reopened: "Réouverture",
};

export const timelineActionLabel = (action) => TIMELINE_ACTION[action] ?? action;
