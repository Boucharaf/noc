import { toolLabel } from "./vocabulary";

/**
 * Dépendance des indicateurs envers les outils sources (INC-24, AM-23).
 *
 * Quand un outil est en erreur, les tuiles qui en dépendent le disent
 * (« iTop en erreur — données de 10:42 ») au lieu d'afficher un « — » ou un
 * chiffre périmé sans explication. Une seule table, lue par toutes les
 * tuiles, pour que le bandeau de situation et les tuiles disent la même
 * chose.
 */
const SUPERVISION = ["zabbix", "centreon", "netxms", "nagios", "nsp"];

export const SOURCE_DEPENDENCIES = {
  incidents: ["itop"],
  sla: ["itop"],
  // Latence, pertes, débits, CPU… : publiés par Zabbix et Centreon.
  metrics: ["zabbix", "centreon"],
  // États du parc et alertes techniques : tous les outils de supervision.
  fleet: SUPERVISION,
  alerts: SUPERVISION,
  // Interfaces et disponibilité calculée par l'agence : NetXMS.
  links: ["netxms"],
};

/**
 * Source qui ne fournit pas de données complètes et fraîches. Verdict du
 * backend (interop_service.source_state) : aucun écran ne le recalcule, sinon
 * l'état d'une source change d'une page à l'autre.
 */
export const isFailing = (tool) => Boolean(tool?.failing);

/** Outils en erreur parmi ceux dont dépend un indicateur. */
export function failingFor(tools, dependency) {
  const wanted = Array.isArray(dependency)
    ? dependency
    : SOURCE_DEPENDENCIES[dependency] ?? [dependency];
  return (tools ?? []).filter((tool) => wanted.includes(tool.tool) && isFailing(tool));
}

/** « Zabbix, iTop » */
export function toolNames(tools) {
  return tools.map((tool) => toolLabel(tool.tool)).join(", ");
}

/** « 2 sources en erreur : Zabbix, iTop → mesures et alertes, incidents et SLA incomplets » */
export function sourcesSentence(tools) {
  const failing = (tools ?? []).filter(isFailing);
  if (!failing.length) return null;
  const impacts = [...new Set(failing.flatMap((tool) => tool.kpis ?? []))];
  const shown = impacts.slice(0, 4).join(", ").toLowerCase();
  const detail = failing.map((tool) => `${toolLabel(tool.tool)} (${tool.state_label})`).join(", ");
  return `${failing.length} source${failing.length > 1 ? "s" : ""} en défaut : ${detail}${
    impacts.length
      ? ` → indicateurs incomplets : ${shown}${impacts.length > 4 ? ` et ${impacts.length - 4} autre${impacts.length > 5 ? "s" : ""}` : ""}`
      : ""
  }`;
}
