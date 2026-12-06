import Stat from "../ui/Stat";
import { decimal, num, MISSING } from "../../lib/format";
import { useKpiCatalog } from "../../hooks/queries";
import { useWindowStore, windowLabel } from "../../store/ui";

/**
 * Valeur d'un KPI du référentiel, telle que le backend la calcule
 * (app/services/kpi_catalog.py). Aucun calcul ici : le texte seul.
 */
export function kpiValue(kpi) {
  if (!kpi) return MISSING.noData;
  if (kpi.status !== "ok" || kpi.value == null) return "Indisponible";
  if (typeof kpi.value === "string") return kpi.value;
  const digits = Number.isInteger(kpi.value) ? 0 : kpi.unit === "%" ? 1 : 2;
  const text = digits ? decimal(kpi.value, digits) : num(kpi.value);
  return kpi.unit && kpi.unit !== "nb" ? `${text} ${kpi.unit}` : text;
}

/** Ce qui manque, en une phrase : « indisponible — donnée (source) ». */
export function kpiMissing(kpi) {
  return kpi?.status === "ok" ? kpi.basis : `${kpi?.missing ?? "donnée absente"} (${kpi?.missing_source ?? "source inconnue"})`;
}

/** Tuiles des KPI du référentiel dans leur écran cible. */
export default function KpiCatalogTiles({ ids }) {
  const catalog = useKpiCatalog(ids);
  const hours = useWindowStore((s) => s.hours);
  const byId = Object.fromEntries((catalog.data?.kpis ?? []).map((kpi) => [kpi.id, kpi]));
  return ids.map((id) => {
    const kpi = byId[id];
    return (
      <Stat
        key={id}
        label={kpi?.name ?? id}
        query={catalog}
        value={kpiValue(kpi)}
        color={kpi && kpi.status !== "ok" ? "var(--ink-3)" : undefined}
        hint={kpi ? kpiMissing(kpi) : undefined}
        help={
          kpi
            ? {
                definition: kpi.definition,
                formula: `${kpi.formula} (${kpi.unit})`,
                source: kpi.source,
                note: `Fréquence : ${kpi.frequency}. Seuils ${kpi.thresholds_status ?? "proposés"} : ${kpi.thresholds}.`,
              }
            : undefined
        }
        period={`période choisie (${windowLabel(hours)})`}
        updatedAt={catalog.data?.computed_at}
        footer={kpi ? `${id} · ${kpi.frequency}` : id}
      />
    );
  });
}
