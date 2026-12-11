import { ChevronRight, MapPin } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";

import Panel from "../components/ui/Panel";
import Stat, { Meter } from "../components/ui/Stat";
import DataTable from "../components/ui/Table";
import TerritoryMap from "../components/domain/TerritoryMap";
import SlaBreakdown from "../components/domain/SlaBreakdown";
import { complianceColor } from "../lib/itop";
import { NodeStateBadge, SeverityBadge, ToolTag } from "../components/ui/Badge";
import { EmptyState, QueryBoundary, SkeletonRows } from "../components/ui/States";
import { periodBasis, dateTime, pluralS, decimal, num, pct, smartTime, availabilityPct } from "../lib/format";
import { LEVEL } from "../lib/locality";
import { availabilityColor, classHint, fleetColor, nodeTypeLabel, thresholdTarget, toolLabel, zoneMeta } from "../lib/vocabulary";
import { useGeoBreakdown, useGeoSite, useHistoryRanking, useSlaIncidents } from "../hooks/queries";
import { useScopeStore } from "../store/scope";
import { useWindowStore, windowDays, windowLabel } from "../store/ui";

/**
 * Territoire — la désagrégation, du pays jusqu'à l'équipement.
 *
 *   Burkina Faso › Région › Province › Site › Équipement
 *
 * Chaque niveau montre ses indicateurs (disponibilité, parc en service, pannes, alertes des
 * outils, incidents iTop, SLA) et la liste de ses subdivisions : un clic sur
 * une ligne ou sur la carte descend d'un niveau, le fil d'Ariane remonte.
 * Le niveau courant EST le périmètre de la barre commune : descendre ici
 * filtre aussi tous les autres tableaux de bord, et inversement.
 *
 * Au niveau du site : sa position sur la carte, ses équipements, ses
 * incidents et ses alertes, et le respect des SLA équipement par équipement.
 */
function Breadcrumb({ region, province, site, setPath }) {
  const items = [
    { label: "Burkina Faso", path: {} },
    region && { label: region, path: { region } },
    province && { label: province, path: { region, province } },
    site && { label: site, path: { region, province, site } },
  ].filter(Boolean);
  return (
    <nav className="flex items-center gap-1 flex-wrap text-[13px]" aria-label="Fil d'Ariane">
      {items.map((item, index) => {
        const last = index === items.length - 1;
        return (
          <span key={item.label} className="flex items-center gap-1">
            {index > 0 && <ChevronRight size={13} style={{ color: "var(--ink-3)" }} />}
            {last ? (
              <strong>{item.label}</strong>
            ) : (
              <button
                type="button"
                className="hover:underline"
                style={{ color: "var(--accent-ink)" }}
                onClick={() => setPath(item.path)}
              >
                {item.label}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

function KpiRow({ totals: loaded, level, count, query }) {
  const hours = useWindowStore((s) => s.hours);
  const history = useHistoryRanking({ kind: "node", days: windowDays(hours), hours, limit: 1 });
  // Pendant le chargement, la rangée garde sa place (INC-36) : squelettes.
  if (!loaded && !query?.isLoading && !query?.isError) return null;
  const totals = loaded ?? {};
  const availability = history.data?.available ? history.data.average_pct : null;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-3">
      {/* INC-01 : sur la durée (KPI-01) et à l'instant (KPI-02), séparément. */}
      <Stat query={history}
        label="Disponibilité"
        value={availability == null ? "Non évaluable" : pct(availability, 2)}
        color={availabilityColor(availability)}
        target={thresholdTarget("access")}
        hint={classHint(history.data?.classes)}
        footer={availability == null ? `${windowLabel(hours)} · journal historique` : periodBasis(history.data.basis)}
      />
      <Stat query={query}
        label="Parc en service"
        value={availabilityPct(totals.availability_pct, 1)}
        color={fleetColor(totals.availability_pct)}
        target={thresholdTarget("fleet")}
        // Base = équipements supervisés ; les non supervisés sont à part (AM-29).
        hint={`${num(totals.up)} / ${num(totals.supervised)} supervisés en service${
          totals.unsupervised ? `, ${num(totals.unsupervised)} non supervisé${pluralS(totals.unsupervised)}` : ""
        }`}
        footer={totals.computed_at ? `instantané · calculé le ${dateTime(totals.computed_at)}` : undefined}
      />
      <Stat query={query} label="Équipements" value={num(totals.nodes)} hint={`${num(totals.maintenance)} en maintenance`} />
      <Stat query={query}
        label="Hors service"
        value={num(totals.down)}
        color={totals.down ? "var(--state-down)" : "var(--state-up)"}
        hint={`${num(totals.degraded)} perturbés, ${num((totals.unknown ?? 0) + (totals.silent ?? 0))} inconnus`}
      />
      <Stat query={query}
        label="Alertes outils"
        value={num(totals.alerts)}
        color={totals.alerts_critical ? "var(--sev-critical)" : undefined}
        hint={`${num(totals.alerts_critical)} critiques`}
        to="/alertes"
      />
      <Stat query={query}
        label="Incidents iTop"
        value={num(totals.incidents)}
        color={totals.incidents_critical ? "var(--sev-critical)" : undefined}
        hint={`${num(totals.incidents_critical)} critiques, ${num(totals.incidents_unassigned)} non affectés`}
        to="/incidents"
      />
      <Stat query={query}
        label={level === "node" ? "Équipements situés" : LEVEL[level].plural}
        value={num(level === "node" ? totals.located_nodes : count)}
        hint={level === "node" ? "avec coordonnées GPS" : "dans ce périmètre"}
      />
    </div>
  );
}

function childColumns(level) {
  const columns = [
    {
      key: "name",
      header: LEVEL[level].label,
      wrap: true,
      render: (row) => (
        <span className="flex items-center gap-1.5">
          <span
            className="font-medium"
            style={{ color: row.unlocated ? "var(--ink-3)" : undefined, fontStyle: row.unlocated ? "italic" : undefined }}
          >
            {row.name}
          </span>
          {!row.unlocated && <ChevronRight size={12} style={{ color: "var(--ink-3)" }} />}
        </span>
      ),
    },
    { key: "nodes", header: "Équip.", width: 58, align: "right", render: (r) => num(r.nodes) },
    {
      key: "availability",
      header: "Parc en service",
      width: 140,
      render: (r) => (
        <div className="flex items-center gap-2">
          <div className="flex-1">
            <Meter value={r.availability_pct} color={fleetColor(r.availability_pct)} />
          </div>
          <span className="num text-[12px]" style={{ minWidth: 44, color: fleetColor(r.availability_pct) }}>
            {availabilityPct(r.availability_pct, 1)}
          </span>
        </div>
      ),
    },
    {
      key: "down",
      header: "Panne",
      width: 56,
      align: "right",
      render: (r) => <span style={{ color: r.down ? "var(--state-down)" : undefined }}>{num(r.down)}</span>,
    },
    {
      key: "alerts",
      header: "Alertes",
      width: 64,
      align: "right",
      render: (r) => (
        <span title={`${num(r.alerts_critical)} critiques`} style={{ color: r.alerts_critical ? "var(--sev-critical)" : undefined }}>
          {num(r.alerts)}
        </span>
      ),
    },
    {
      key: "incidents",
      header: "Incidents",
      width: 70,
      align: "right",
      render: (r) => (
        <span style={{ color: r.incidents_critical ? "var(--sev-critical)" : undefined }}>{num(r.incidents)}</span>
      ),
    },
  ];
  if (level === "region" || level === "province") {
    columns.splice(2, 0, { key: "sites", header: "Sites", width: 50, align: "right", render: (r) => num(r.sites) });
  }
  return columns;
}

const NODE_COLUMNS = [
  { key: "state", header: "État", width: 100, render: (r) => <NodeStateBadge state={r.state} /> },
  {
    key: "name",
    header: "Équipement",
    wrap: true,
    render: (r) => (
      <span>
        <span className="font-medium">{r.name}</span>
        <span className="block text-[12px] num" style={{ color: "var(--ink-3)" }}>
          {[r.ip, nodeTypeLabel(r.node_type), r.role, r.model].filter(Boolean).join(", ")}
        </span>
      </span>
    ),
  },
  {
    key: "tools",
    header: "Vu par",
    width: 150,
    wrap: true,
    render: (r) => (
      <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
        {(r.tools ?? []).map(toolLabel).join(", ")}
      </span>
    ),
  },
  {
    key: "alerts",
    header: "Alertes",
    width: 64,
    align: "right",
    render: (r) => <span style={{ color: r.alerts_critical ? "var(--sev-critical)" : undefined }}>{num(r.alerts)}</span>,
  },
  { key: "incidents", header: "Incidents", width: 70, align: "right", render: (r) => num(r.incidents) },
];

/** Ligne de la fiche site : la valeur, ou « Non disponible » et pourquoi. */
function SiteRow({ label, children, missing }) {
  const empty = children == null || children === false || children === "";
  return (
    <>
      <dt style={{ color: "var(--ink-3)" }}>{label}</dt>
      <dd className="min-w-0" style={{ overflowWrap: "anywhere" }}>
        {empty ? (
          <span style={{ color: "var(--ink-3)" }} title={missing}>
            Non disponible{missing ? ` : ${missing}` : ""}
          </span>
        ) : (
          children
        )}
      </dd>
    </>
  );
}

/**
 * AM-15 : contacts d'intervention qu'iTop rattache au lieu des équipements
 * du site. Téléphone et courriel cliquables : l'agent les appelle du terrain.
 */
function SiteContacts({ contacts, total }) {
  return (
    <ul className="space-y-1.5">
      {contacts.map((contact, index) => {
        const phones = [contact.mobile, contact.phone].filter(Boolean);
        return (
          <li key={`${contact.name}-${index}`}>
            <span className="font-medium">{contact.name}</span>
            {(contact.function || contact.organisation) && (
              <span style={{ color: "var(--ink-3)" }}>
                {" "}
                · {[contact.function, contact.organisation].filter(Boolean).join(", ")}
              </span>
            )}
            {(phones.length > 0 || contact.email) && (
              <span className="block text-[12px]">
                {phones.map((phone) => (
                  <a key={phone} href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="hover:underline num mr-2">
                    {phone}
                  </a>
                ))}
                {contact.email && (
                  <a href={`mailto:${contact.email}`} className="hover:underline">
                    {contact.email}
                  </a>
                )}
              </span>
            )}
          </li>
        );
      })}
      {total > contacts.length && (
        <li className="text-[12px]" style={{ color: "var(--ink-3)" }}>
          Et {num(total - contacts.length)} autre{pluralS(total - contacts.length)} dans iTop.
        </li>
      )}
    </ul>
  );
}

function SitePanels({ site }) {
  const detail = useGeoSite(site);
  const data = detail.data;
  return (
    <div className="grid grid-cols-12 gap-3 items-stretch">
      <Panel scope={{ period: "live", place: site }} title="Fiche du site" className="col-span-12 lg:col-span-4">
        <QueryBoundary query={detail} compact>
          {() => {
            const k = data.kpis;
            const zone = zoneMeta(k);
            return (
              <div className="text-[12.5px] space-y-1.5">
                {/* État général : même règle que la couleur du site sur la carte. */}
                <div className="flex items-center gap-1.5">
                  <span className="dot" style={{ background: zone.color }} aria-hidden="true" />
                  <span className="font-semibold" style={{ color: zone.color }}>{zone.label}</span>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                  <SiteRow label="Région">{data.region}</SiteRow>
                  <SiteRow label="Province">{data.province}</SiteRow>
                  <SiteRow label="Coordonnées GPS">
                    {k.latitude != null ? (
                      <a
                        className="hover:underline num"
                        href={`https://www.openstreetmap.org/?mlat=${k.latitude}&mlon=${k.longitude}#map=16/${k.latitude}/${k.longitude}`}
                        target="_blank"
                        rel="noreferrer"
                        title="Ouvrir dans OpenStreetMap"
                      >
                        <MapPin size={11} className="inline mr-0.5" />
                        {decimal(k.latitude, 5)}, {decimal(k.longitude, 5)}
                      </a>
                    ) : null}
                  </SiteRow>
                  <SiteRow label="Équipements">
                    {k.nodes != null &&
                      `${num(k.nodes)}, ${num(k.down)} hors service${k.maintenance ? `, ${num(k.maintenance)} en maintenance` : ""}`}
                  </SiteRow>
                  <SiteRow label="Parc en service">{k.availability_pct != null && availabilityPct(k.availability_pct, 1)}</SiteRow>
                  <SiteRow label="Alertes">
                    {k.alerts != null && `${num(k.alerts)} dont ${num(k.alerts_critical)} critique${pluralS(k.alerts_critical)}`}
                  </SiteRow>
                  <SiteRow label="Incidents iTop">{k.incidents != null && `${num(k.incidents)} ouvert${pluralS(k.incidents)}`}</SiteRow>
                  {data.organisations.length > 0 && <SiteRow label="Structures">{data.organisations.join(", ")}</SiteRow>}
                  {/* AM-14 / KPI-25 : rubriques attendues, vides tant qu'aucune
                      source ne les publie — avec la raison, jamais une estimation. */}
                  {(data.facilities ?? []).map((item) => (
                    <SiteRow key={item.key} label={item.label} missing={item.available ? undefined : item.missing}>
                      {Array.isArray(item.value) ? <SiteContacts contacts={item.value} total={item.total} /> : item.value}
                    </SiteRow>
                  ))}
                </dl>
              </div>
            );
          }}
        </QueryBoundary>
      </Panel>
      <Panel scope={{ period: "live", place: site }} title="Incidents iTop du site" className="col-span-12 lg:col-span-4" to="/incidents" toLabel="Tous">
        <QueryBoundary query={detail} compact empty={(d) => !d?.incidents?.length} emptyMessage="Aucun incident iTop ouvert">
          {() => (
            <ul className="space-y-1 max-h-[220px] overflow-auto">
              {data.incidents.map((incident) => (
                <li key={incident.key} className="flex items-start gap-1.5 text-[12px]">
                  <SeverityBadge severity={incident.severity} short />
                  <span className="min-w-0">
                    <Link to={`/incidents?id=${encodeURIComponent(incident.key)}`} className="hover:underline">
                      {incident.ticket_ref ?? incident.ref} : {incident.message}
                    </Link>
                    <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                      {smartTime(incident.since)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </QueryBoundary>
      </Panel>
      <Panel scope={{ period: "live", place: site }} title="Alertes des outils" className="col-span-12 lg:col-span-4" to="/alertes" toLabel="Toutes">
        <QueryBoundary query={detail} compact empty={(d) => !d?.alerts?.length} emptyMessage="Aucune alerte active">
          {() => (
            <ul className="space-y-1 max-h-[220px] overflow-auto">
              {data.alerts.map((alert) => (
                <li key={alert.key} className="flex items-start gap-1.5 text-[12px]">
                  <SeverityBadge severity={alert.severity} short source={alert.source_severity} tool={alert.tool} />
                  <span className="min-w-0">
                    {alert.message}
                    <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                      <ToolTag tool={alert.tool} />, {alert.node_name}, {smartTime(alert.since)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </QueryBoundary>
      </Panel>
    </div>
  );
}

export default function TerritoryPage() {
  const navigate = useNavigate();
  const { region, province, site, setPath } = useScopeStore();
  const breakdown = useGeoBreakdown();
  const data = breakdown.data;
  const level = data?.level ?? (site ? "node" : province ? "site" : region ? "province" : "region");
  const slaGroup = level;
  // INC-34 : sur la période de la barre, pas sur 30 jours fixes.
  const hours = useWindowStore((s) => s.hours);
  const sla = useSlaIncidents({ groupBy: slaGroup, days: windowDays(hours) });

  const drill = (row) => {
    if (level === "node") {
      navigate(`/equipements/${encodeURIComponent(row.key)}`);
      return;
    }
    if (row.unlocated) return;
    if (level === "region") setPath({ region: row.name });
    else if (level === "province") setPath({ region, province: row.name });
    else if (level === "site") setPath({ region, province, site: row.name });
  };

  const drillSla = (row) => {
    if (level === "node") return row.key !== "__none__" && navigate(`/equipements/${encodeURIComponent(row.key)}`);
    return drill({ ...row, unlocated: row.name?.endsWith("non renseignée") });
  };

  const title = site ?? province ?? region ?? "Burkina Faso";
  const slaTotals = sla.data?.totals;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <Breadcrumb region={region} province={province} site={site} setPath={setPath} />
        <span className="ml-auto text-[12px]" style={{ color: "var(--ink-3)" }}>
          Respect SLA (30 j) :{" "}
          <strong className="num" style={{ color: complianceColor(slaTotals?.compliance_pct) }}>
            {pct(slaTotals?.compliance_pct, 1)}
          </strong>{" "}
          sur {num(slaTotals?.evaluated)} incident{pluralS(slaTotals?.evaluated)} évalué{pluralS(slaTotals?.evaluated)}
        </span>
      </div>

      <KpiRow totals={data?.totals} level={level} count={data?.rows?.length} query={breakdown} />

      <div className="grid grid-cols-12 gap-3 items-stretch">
        <Panel scope={{ period: "live" }}
          title={level === "region" ? "Carte des régions" : `Carte de ${title}`}
          subtitle={level === "region" ? "couleur selon le parc en service" : undefined}
          className="col-span-12 xl:col-span-7"
          flush
        >
          <TerritoryMap
            level={level}
            rows={data?.rows}
            region={region}
            onSelect={drill}
            height={level === "node" ? 340 : 400}
          />
        </Panel>

        <Panel scope={{ period: "live" }}
          title={level === "node" ? `Équipements du site` : `${LEVEL[level].plural} de ${title}`}
          subtitle={`${num(data?.rows?.length)} élément${pluralS(data?.rows?.length)}, les plus en souffrance d'abord`}
          className="col-span-12 xl:col-span-5"
          flush
        >
          <div style={{ maxHeight: level === "node" ? 340 : 400, overflow: "auto" }}>
            <QueryBoundary
              query={breakdown}
              skeleton={<SkeletonRows rows={8} columns={6} />}
              empty={(d) => !d?.rows?.length}
              emptyMessage="Aucun équipement dans ce périmètre"
              emptyHint="Vérifiez la recherche saisie dans la barre de périmètre."
            >
              {(d) => (
                <DataTable
                  dense
                  columns={level === "node" ? NODE_COLUMNS : childColumns(level)}
                  rows={d.rows}
                  rowKey={(row) => row.key}
                  onRowClick={drill}
                />
              )}
            </QueryBoundary>
          </div>
        </Panel>
      </div>

      {site && <SitePanels site={site} />}

      {/* Sans incident sur la période, le panneau n'est pas affiché : le taux
          (« — sur 0 incident ») est déjà rappelé en tête de page. */}
      {(sla.isLoading || sla.isError || (sla.data?.rows?.length ?? 0) > 0) && (
      <Panel scope={{ period: "window" }}
        title={`Respect des SLA des incidents iTop par ${LEVEL[slaGroup].label.toLowerCase()}`}
        subtitle={`${hours < 24 ? "24 h" : windowLabel(hours)}, délais de résolution comparés aux objectifs par gravité`}
        to="/sla"
        toLabel="Écran SLA"
        flush
      >
        {sla.isError ? (
          <EmptyState
            compact
            message="SLA indisponibles"
            hint={sla.error?.response?.data?.detail?.detail ?? "iTop n'a pas répondu."}
          />
        ) : (
          <SlaBreakdown query={sla} groupBy={slaGroup} onSelect={drillSla} maxHeight={300} />
        )}
      </Panel>
      )}
    </div>
  );
}
