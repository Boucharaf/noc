import { AlertTriangle, CheckCircle2, Info } from "lucide-react";

import {
  useGeoBreakdown,
  useItopIncidents,
  useNetworkKpi,
  useSourceHealth,
} from "./queries";
import { usePermission } from "./useSession";
import { pluralS, num, pct } from "../lib/format";
import { LEVEL } from "../lib/locality";
import { PERMISSIONS } from "../lib/permissions";
import { sourcesSentence } from "../lib/sources";
import { THRESHOLDS } from "../lib/vocabulary";

/**
 * Diagnostic du périmètre : verdict, couleur et constats, calculés une fois
 * pour le bandeau de synthèse (Supervision, Console) et pour le bulletin
 * d'état de la Direction. `null` tant que l'état du parc n'est pas connu.
 */
export function useNetworkSummary() {
  const network = useNetworkKpi();
  // L'agent terrain n'a pas accès à /api/incidents (403) : pas de requête.
  const canIncidents = usePermission(PERMISSIONS.VIEW_INCIDENTS);
  const incidents = useItopIncidents({ limit: 1 }, { enabled: canIncidents });
  const breakdown = useGeoBreakdown();
  const health = useSourceHealth();

  const n = network.data;
  const i = incidents.data;
  if (!n) return null;

  const total = n.nodes_total ?? 0;
  const down = n.nodes_down ?? 0;
  const availability = n.availability_pct;
  const worst = [...(breakdown.data?.rows ?? [])]
    .filter((row) => (row.down ?? 0) > 0 && !String(row.name).endsWith("non renseignée"))
    .sort((a, b) => (b.down ?? 0) - (a.down ?? 0))[0];
  const childLevel = breakdown.data?.level;

  const tone =
    availability == null
      ? "info"
      : availability >= THRESHOLDS.fleet[0]
        ? "ok"
        : availability >= THRESHOLDS.fleet[1]
          ? "warn"
          : "bad";
  const Icon = tone === "ok" ? CheckCircle2 : tone === "info" ? Info : AlertTriangle;
  const color = {
    ok: "var(--state-up)",
    warn: "var(--sev-medium)",
    bad: "var(--sev-critical)",
    info: "var(--ink-3)",
  }[tone];

  const parts = [];
  const unsupervised = n.nodes_unsupervised ?? 0;
  parts.push(
    tone === "ok"
      ? `Réseau normal (${pct(availability, 1)} du parc supervisé en service)`
      : tone === "info"
        ? // AM-29 : aucun équipement supervisé n'est pas « perturbé ».
          `Aucun équipement supervisé sur ce périmètre (${num(total)} au parc)`
        : `Réseau ${tone === "bad" ? "fortement perturbé" : "perturbé"} : ${num(down)} équipement${pluralS(down)} hors service sur ${num(
            n.nodes_supervised ?? total,
          )} supervisé${pluralS(n.nodes_supervised ?? total)}`,
  );
  if (unsupervised && tone !== "info") {
    parts.push(`${num(unsupervised)} non supervisé${pluralS(unsupervised)}, comptés à part`);
  }
  if (worst && tone !== "ok") {
    parts.push(
      `le plus touché : ${worst.name}${childLevel && LEVEL[childLevel] ? ` (${LEVEL[childLevel].label.toLowerCase()})` : ""}, ${num(worst.down)} hors service`,
    );
  }
  if (i && !i.itop_collected_at) {
    parts.push("incidents iTop indisponibles (iTop jamais lu)");
  } else if (i) {
    parts.push(
      `${num(i.total)} incident${pluralS(i.total)} iTop ouvert${pluralS(i.total)}${
        // INC-38 : sans données iTop à jour, le dépassement n'est pas affirmé.
        i.sla_evaluable === false
          ? i.itop_stale
            ? " (délais non évaluables : iTop indisponible)"
            : ""
          : i.sla_breached
            ? `, dont ${num(i.sla_breached)} hors délai`
            : ""
      }${
        i.unassigned ? ` et ${num(i.unassigned)} non affecté${pluralS(i.unassigned)}` : ""
      }`,
    );
  }
  if (n.alerts_critical) parts.push(`${num(n.alerts_critical)} alerte${pluralS(n.alerts_critical)} critique${pluralS(n.alerts_critical)} dans les outils`);
  // INC-24 : le bandeau dit quelle source manque et ce qu'elle rend incomplet.
  const sources = sourcesSentence(health.data?.tools);
  if (sources) parts.push(sources);
  return { tone, color, Icon, availability, parts, network: n };
}

