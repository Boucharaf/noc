import {
  CauseList,
  IncidentScorecard,
  OrganisationTable,
  RecurrentTable,
  TopSitesTable,
} from "./IncidentInsights";
import Panel from "../ui/Panel";
import { Meter } from "../ui/Stat";
import { SeverityBadge } from "../ui/Badge";
import { QueryBoundary, SkeletonRows } from "../ui/States";
import { complianceColor } from "../../lib/itop";
import { duration, num, pct } from "../../lib/format";
import { useWindowStore, windowDays, windowLabel } from "../../store/ui";
import {
  useGeoBreakdown,
  useIncidentKpis,
  useItopIncidents,
  useOrganisations,
  useSlaIncidents,
} from "../../hooks/queries";

/**
 * Analyse des incidents iTop : engagements par gravité, causes, grille des
 * indicateurs fixés par l'agence, organisations, sites les plus touchés et
 * équipements récurrents.
 *
 * Ce détail sert à piloter l'exploitation : il occupe l'onglet « Analyse
 * des incidents » de la salle de supervision du Chef NOC
 * (/supervision?onglet=analyse). La vue Direction n'en garde que la
 * synthèse et renvoie ici par un lien.
 *
 * Mêmes requêtes que la vue Direction (SLA ventilé au niveau de la carte,
 * indicateurs sur la période de la barre) : le cache est partagé entre les
 * deux écrans.
 */
export default function IncidentAnalysis() {
  const hours = useWindowStore((s) => s.hours);
  const days = windowDays(hours);
  const period = hours < 24 ? "1 j" : windowLabel(hours);

  const breakdown = useGeoBreakdown();
  const level = breakdown.data?.level ?? "region";
  const sla = useSlaIncidents({ groupBy: level, days });
  const kpis = useIncidentKpis({ days });
  // Compteurs seuls : la liste n'est pas affichée ici.
  const openIncidents = useItopIncidents({ limit: 1 });
  const organisations = useOrganisations();

  const causeItems = (kpis.data?.causes ?? []).slice(0, 6);
  const orgRows = (organisations.data ?? []).slice(0, 12);
  const recurrentRows = kpis.data?.recurrent ?? [];
  const topSites = kpis.data?.top_sites ?? [];
  const severityRows = sla.data?.by_severity ?? [];

  return (
    <div className="space-y-3">
      {(severityRows.length > 0 || causeItems.length > 0) && (
        <div className="grid grid-cols-12 gap-3">
          {severityRows.length > 0 && (
            <Panel
              title="Engagements par gravité"
              to="/sla"
              toLabel="Détail des SLA"
              className={`col-span-12 ${causeItems.length ? "xl:col-span-7" : ""}`}
              flush
            >
              <table className="tbl">
                <thead>
                  <tr>
                    <th style={{ width: 100 }}>Gravité</th>
                    <th style={{ textAlign: "right" }}>Incidents</th>
                    <th style={{ textAlign: "right" }}>Résolution moy.</th>
                    <th style={{ textAlign: "right" }}>Objectif</th>
                    <th style={{ width: 170 }}>Respect</th>
                  </tr>
                </thead>
                <tbody>
                  {severityRows.map((row) => (
                    <tr key={row.severity}>
                      <td>
                        <SeverityBadge severity={row.severity} />
                      </td>
                      <td className="num" style={{ textAlign: "right" }}>{num(row.incidents)}</td>
                      <td className="num" style={{ textAlign: "right" }}>{duration(row.mttr_minutes)}</td>
                      <td className="num" style={{ textAlign: "right", color: "var(--ink-3)" }}>
                        {duration(sla.data.targets?.[row.severity]?.ttr)}
                      </td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="flex-1">
                            <Meter value={row.compliance_pct} color={complianceColor(row.compliance_pct)} />
                          </div>
                          <span className="num text-[12px]" style={{ minWidth: 44, color: complianceColor(row.compliance_pct) }}>
                            {pct(row.compliance_pct, 0)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}
          {causeItems.length > 0 && (
            <Panel
              title="Principales causes"
              subtitle={`selon le code de résolution iTop${
                kpis.data?.without_cause_pct != null
                  ? `, ${pct(kpis.data.without_cause_pct, 0)} sans cause`
                  : ""
              }`}
              className={`col-span-12 ${severityRows.length ? "xl:col-span-5" : ""}`}
            >
              <CauseList causes={causeItems} />
            </Panel>
          )}
        </div>
      )}

      <div className="grid grid-cols-12 gap-3 items-stretch">
        <Panel
          title="Grille des indicateurs incidents"
          subtitle="cibles fixées par l'agence"
          className={`col-span-12 ${orgRows.length ? "xl:col-span-6" : ""}`}
          to="/incidents"
          toLabel="Voir les incidents"
          flush
        >
          <QueryBoundary query={kpis} skeleton={<SkeletonRows rows={8} columns={4} />}>
            {(data) => (
              <IncidentScorecard kpis={data} open={openIncidents.data} sla={sla.data?.totals} period={period} />
            )}
          </QueryBoundary>
        </Panel>
        {orgRows.length > 0 && (
          <Panel
            title="Parc en service par organisation"
            subtitle="ministères et structures"
            className="col-span-12 xl:col-span-6"
            flush
          >
            <div style={{ maxHeight: 420, overflow: "auto" }}>
              <OrganisationTable organisations={orgRows} incidents={kpis.data?.by_organisation} />
            </div>
          </Panel>
        )}
      </div>

      {(topSites.length > 0 || recurrentRows.length > 0) && (
        <div className="grid grid-cols-12 gap-3 items-stretch">
          {topSites.length > 0 && (
            <Panel
              title="Sites les plus touchés par les incidents"
              className={`col-span-12 ${recurrentRows.length ? "xl:col-span-6" : ""}`}
              to="/territoire"
              toLabel="Explorer le territoire"
              flush
            >
              <TopSitesTable rows={topSites} />
            </Panel>
          )}
          {recurrentRows.length > 0 && (
            <Panel
              title="Équipements récurrents"
              subtitle={`au moins ${kpis.data.recurrent_threshold} tickets chacun`}
              className={`col-span-12 ${topSites.length ? "xl:col-span-6" : ""}`}
              flush
            >
              <RecurrentTable rows={recurrentRows} />
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}
