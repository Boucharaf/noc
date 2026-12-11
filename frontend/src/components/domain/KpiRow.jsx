import Stat from "../ui/Stat";
import { availabilityColor, classHint, thresholdTarget } from "../../lib/vocabulary";
import { complianceColor } from "../../lib/itop";
import { periodBasis, pluralS, num, pct } from "../../lib/format";
import {
  useHistoryRanking,
  useKpiTrend,
  useLiveTrend,
  useOverview,
  useSlaIncidents,
} from "../../hooks/queries";
import { useWindowStore, windowDays, windowLabel } from "../../store/ui";
import { usePermission } from "../../hooks/useSession";
import { PERMISSIONS } from "../../lib/permissions";

/**
 * Rangée des 6 indicateurs clés — zone Z2 de la maquette (AM-02, AM-04).
 *
 *   Santé réseau · Disponibilité · Équipements HS · Incidents ouverts ·
 *   Alertes critiques non acquittées · SLA respecté
 *
 * Toutes les tuiles suivent le même moule (AM-04) : valeur, cible, tendance
 * ou détail, et en pied la FENÊTRE et la SOURCE. Une tuile sans donnée dit
 * pourquoi (« Non évaluable », AM-23) au lieu d'afficher « — ».
 */
const COMPONENT_LABEL = {
  availability: "disponibilité",
  incidents: "incidents",
  alerts: "alertes critiques",
  coverage: "couverture",
};

function healthColor(score) {
  if (score === null || score === undefined) return "#b3b9db";
  if (score >= 90) return "#6fd4a3";
  if (score >= 75) return "#f5c46b";
  return "#ff8a80";
}

function healthHelp(health, o) {
  // Définition, calcul et source viennent du glossaire (« Santé réseau ») ;
  // ici, seulement ce que le calcul du jour a donné.
  const parts = [];
  if (health?.components) {
    parts.push(
      `Détail : ${Object.entries(health.components)
        .map(([key, value]) => `${COMPONENT_LABEL[key]} ${value == null ? "non mesurée" : Math.round(value)}`)
        .join(", ")}.`,
    );
  }
  if (health?.score != null) {
    parts.push(
      o?.health_availability_basis === "period"
        ? `Disponibilité : temps où les équipements répondent ÷ temps supervisé, ${o.health_availability_days === 1 ? "24 dernières heures" : `${o.health_availability_days} derniers jours`}.`
        : "Journal historique vide : le parc en service à l'instant remplace la disponibilité.",
    );
  }
  if (health?.missing?.length) {
    parts.push(
      `Écarté du calcul, faute de donnée : ${health.missing.map((key) => COMPONENT_LABEL[key]).join(", ")}.`,
    );
  }
  return parts.join(" ") || undefined;
}

/**
 * `variant="strip"` : les six indicateurs en bande, sans cartes, sous le
 * bulletin d'état de la Direction. Par défaut : la rangée de tuiles.
 */
export default function KpiRow({ variant } = {}) {
  const strip = variant === "strip" || variant === "strip-compact";
  const compact = variant === "strip-compact";
  const hours = useWindowStore((s) => s.hours);
  const days = windowDays(hours);
  const period = windowLabel(hours);
  const overview = useOverview();
  const history = useHistoryRanking({ kind: "node", days, hours, limit: 1 });
  const sla = useSlaIncidents({ days });
  const live = useLiveTrend();
  const daily = useKpiTrend(days);

  const o = overview.data;
  const health = o?.health;
  const availability = history.data?.available ? history.data.average_pct : null;
  const downSpark =
    hours > 24 ? (daily.data ?? []).map((row) => row.down) : live.data?.nodesDown;
  const totals = sla.data?.totals;
  const critical = o?.alerts_critical_unacknowledged;
  // Même rangée sur les quatre tableaux de bord : un lien n'est posé que si
  // le profil a droit à l'écran visé (l'agent terrain n'a pas /incidents).
  const canNodes = usePermission(PERMISSIONS.VIEW_NODES);
  const canIncidents = usePermission(PERMISSIONS.VIEW_INCIDENTS);
  const canAlerts = usePermission(PERMISSIONS.VIEW_ALERTS);
  const canSla = usePermission(PERMISSIONS.VIEW_SLA);

  return (
    <div className={strip ? "kpi-strip" : "grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3"}>
      <Stat plain={strip} compact={compact} query={overview}
        emphasis
        label="Santé réseau"
        value={health?.score == null ? "Non évaluable" : `${health.score}`}
        unit={health?.score == null ? undefined : "/ 100"}
        color={healthColor(health?.score)}
        target="≥ 90"
        hint={
          health?.score == null
            ? "aucun équipement supervisé"
            : health.missing?.length
              ? `sans ${health.missing.map((key) => COMPONENT_LABEL[key]).join(", ")}`
              : undefined
        }
        gauge={health?.score != null ? { value: health.score, target: 90, max: 100 } : undefined}
        help={healthHelp(health, o)}
        footer="instantané · calcul NOC"
      />
      <Stat plain={strip} compact={compact} query={history}
        label="Disponibilité"
        value={availability == null ? "Non évaluable" : pct(availability, 2)}
        color={availabilityColor(availability)}
        target={thresholdTarget("access")}
        hint={
          availability == null
            ? history.data?.available === false
              ? "journal historique indisponible"
              : "historique en construction"
            : classHint(history.data.classes) ??
              `parc en service à l'instant : ${pct(o?.fleet_availability_pct, 1)}`
        }
        footer={availability == null ? `${period} · journal historique` : periodBasis(history.data.basis)}
        sources="fleet"
      />
      <Stat plain={strip} compact={compact} query={overview}
        label="Équipements hors service"
        // Sans équipement supervisé, « 0 hors service » serait une affirmation
        // que rien ne mesure.
        value={o?.nodes_supervised ? num(o.nodes_by_state?.down ?? 0) : o ? "Non supervisé" : num(null)}
        color={
          !o?.nodes_supervised
            ? undefined
            : o.nodes_by_state?.down
              ? "var(--state-down)"
              : "var(--state-up)"
        }
        sources="fleet"
        hint={o?.nodes_unsupervised ? `${num(o.nodes_unsupervised)} non supervisé${pluralS(o.nodes_unsupervised)} à part` : undefined}
        spark={downSpark}
        invertDelta
        footer="instantané · outils de supervision"
        to={canNodes ? "/equipements?state=down" : undefined}
      />
      <Stat plain={strip} compact={compact} query={overview}
        label="Incidents ouverts"
        value={o && o.incidents_total == null ? "Indisponible" : num(o?.incidents_total)}
        color={o?.incidents_critical ? "var(--sev-critical)" : undefined}
        hint={o?.incidents_total != null && `${num(o.incidents_critical)} critique${pluralS(o.incidents_critical)}, ${num(o.incidents_unassigned)} non affecté${pluralS(o.incidents_unassigned)}`}
        footer="instantané · iTop"
        sources="incidents"
        to={canIncidents ? "/incidents" : undefined}
      />
      <Stat plain={strip} compact={compact} query={overview}
        label="Alertes critiques non acquittées"
        value={o && critical == null ? "Indisponible" : num(critical)}
        color={critical == null ? undefined : critical ? "var(--sev-critical)" : "var(--state-up)"}
        hint={o?.alerts_obsolete ? `dont ${num(o.alerts_obsolete_critical)} à revoir (> 30 j)` : undefined}
        footer="instantané · outils de supervision"
        sources="alerts"
        to={canAlerts ? "/alertes?severity=critical" : undefined}
      />
      <Stat plain={strip} compact={compact} query={sla}
        label="SLA respecté"
        value={
          sla.isError
            ? "Non évaluable"
            : totals?.compliance_pct == null
              ? "Non évaluable"
              : pct(totals.compliance_pct, 1)
        }
        color={complianceColor(totals?.compliance_pct)}
        target="≥ 95 %"
        hint={
          sla.isError
            ? "historique iTop indisponible"
            : totals?.compliance_pct == null
              ? "aucun incident évalué"
              : `sur ${num(totals.evaluated)} incident${pluralS(totals.evaluated)} évalué${pluralS(totals.evaluated)}`
        }
        footer={`${period} · iTop`}
        sources="sla"
        to={canSla ? "/sla" : undefined}
      />
    </div>
  );
}
