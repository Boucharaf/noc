import Panel from "../components/ui/Panel";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary } from "../components/ui/States";
import { kpiMissing, kpiValue } from "../components/domain/KpiCatalogTiles";
import { dateTime } from "../lib/format";
import { useKpiCatalog } from "../hooks/queries";
import { useWindowStore, windowLabel } from "../store/ui";

/**
 * Référentiel des 29 KPI (feuille « KPI NOC référence ») : pour chacun, sa
 * fiche et sa valeur sur le périmètre et la période choisis — ou pourquoi il
 * n'est pas calculable, et ce qu'il faudrait pour qu'il le soit.
 */
export default function KpiCatalogPage() {
  const hours = useWindowStore((s) => s.hours);
  const catalog = useKpiCatalog();
  const kpis = catalog.data?.kpis ?? [];
  const groups = [...new Set(kpis.map((kpi) => kpi.group))];
  const unavailable = kpis.filter((kpi) => kpi.status !== "ok").length;

  return (
    <div className="space-y-2.5">
      <PageHeader
        title="Référentiel des KPI"
        subtitle={`29 indicateurs · période ${windowLabel(hours)}${
          catalog.data ? ` · calculé le ${dateTime(catalog.data.computed_at)}` : ""
        }${kpis.length ? ` · ${unavailable} indisponible${unavailable > 1 ? "s" : ""}` : ""}`}
      />
      <p className="text-[12px]" style={{ color: "var(--ink-3)" }}>
        Les seuils sont des propositions du référentiel, à valider par les responsables
        techniques et métier. Un indicateur indisponible n&apos;a jamais de valeur de
        remplacement : la donnée manquante, sa source et les prérequis sont indiqués.
      </p>
      <QueryBoundary query={catalog} minHeight={300}>
        {() =>
          groups.map((group) => (
            <Panel scope={{ period: "window" }} key={group} title={group} flush>
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: 70 }}>KPI</th>
                    <th style={{ width: 170 }}>Indicateur</th>
                    <th style={{ width: 120, textAlign: "right" }}>Valeur</th>
                    <th className="wrap">Base ou donnée manquante</th>
                    <th className="wrap">Définition et formule</th>
                    <th className="wrap" style={{ width: 170 }}>Seuils proposés</th>
                    <th className="wrap" style={{ width: 150 }}>Source · fréquence</th>
                    <th className="wrap" style={{ width: 120 }}>Écran</th>
                  </tr>
                </thead>
                <tbody>
                  {kpis.filter((kpi) => kpi.group === group).map((kpi) => (
                    <tr key={kpi.id}>
                      <td className="num">{kpi.id}</td>
                      <td className="font-medium">{kpi.name}</td>
                      <td
                        className="num"
                        style={{
                          textAlign: "right",
                          color: kpi.status === "ok" ? undefined : "var(--ink-3)",
                        }}
                      >
                        {kpiValue(kpi)}
                      </td>
                      <td className="wrap" style={{ fontSize: 12, color: kpi.status === "ok" ? "var(--ink-2)" : "var(--sev-medium)" }}>
                        {kpiMissing(kpi)}
                        {kpi.status !== "ok" && kpi.prerequisites && (
                          <span className="block" style={{ color: "var(--ink-3)" }}>
                            Prérequis : {kpi.prerequisites}
                          </span>
                        )}
                      </td>
                      <td className="wrap" style={{ fontSize: 12 }}>
                        {kpi.definition}
                        <span className="block" style={{ color: "var(--ink-3)" }}>
                          {kpi.formula} · {kpi.unit}
                        </span>
                      </td>
                      <td className="wrap" style={{ fontSize: 12, color: "var(--ink-2)" }}>{kpi.thresholds}</td>
                      <td className="wrap" style={{ fontSize: 12, color: "var(--ink-2)" }}>
                        {kpi.source}
                        <span className="block" style={{ color: "var(--ink-3)" }}>{kpi.frequency}</span>
                      </td>
                      <td className="wrap" style={{ fontSize: 12, color: "var(--ink-3)" }}>{kpi.screen}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          ))
        }
      </QueryBoundary>
    </div>
  );
}
