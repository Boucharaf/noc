import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import StatusBulletin from "../components/domain/StatusBulletin";
import Panel from "../components/ui/Panel";
import { Meter } from "../components/ui/Stat";
import TerritoryMap from "../components/domain/TerritoryMap";
import { complianceColor } from "../lib/itop";
import { LineChart } from "../components/charts";
import { Notice } from "../components/ui/Controls";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary, SkeletonRows } from "../components/ui/States";
import { rowKeyHandler } from "../lib/a11y";
import { NodeStateBadge } from "../components/ui/Badge";
import { pluralS, plural, decimal, monthLabel, num, pct, availabilityPct } from "../lib/format";
import { LEVEL, localityKey } from "../lib/locality";
import { fleetColor, THRESHOLDS } from "../lib/vocabulary";
import { errorMessage } from "../api/client";
import { report } from "../api/noc";
import { saveBlob } from "../lib/download";
import { usePeriodStore, useWindowStore, windowDays, windowLabel } from "../store/ui";
import { useScopeStore } from "../store/scope";
import { usePermission } from "../hooks/useSession";
import { PERMISSIONS } from "../lib/permissions";
import {
  useGeoBreakdown,
  useIncidentKpis,
  useItopIncidents,
  useKpiTrend,
  useOverview,
  useSlaIncidents,
} from "../hooks/queries";
import Term from "../components/ui/Term";

/**
 * Vue de direction — réservée aux directeurs.
 *
 * Organisée pour être LUE EN UNE MINUTE, de haut en bas :
 *
 *   1. Le bulletin d'état : verdict en mots, puis les six indicateurs clés.
 *   2. Où, et quoi faire : la carte et les points à traiter, rédigés.
 *   3. Qui souffre : le classement des zones et la disponibilité
 *      quotidienne.
 *
 * Le détail des incidents (gravité, causes, grille de l'agence,
 * organisations, sites, équipements récurrents) sert au pilotage de
 * l'exploitation : il est dans la salle de supervision du Chef NOC
 * (onglet « Analyse des incidents », components/domain/IncidentAnalysis.jsx),
 * atteinte par un lien en bas.
 *
 * Tout suit le périmètre de la barre commune : choisir une région montre
 * ses provinces, une province ses sites, un site ses équipements.
 *
 * Un panneau sans donnée n'est PAS affiché — pas de cadre vide à l'écran —
 * et aucun geste d'exploitation n'est proposé ici.
 */

/** Points d'attention rédigés à partir des données, du plus grave au moins grave. */
function buildInsights({ overview, breakdown, sla, level, kpis, openIncidents, period }) {
  const insights = [];
  const rows = (breakdown?.rows ?? []).filter((row) => !row.unlocated);
  const levelLabel = LEVEL[level]?.label ?? "Zone";

  if (overview?.incidents_critical) {
    insights.push({
      tone: "critical",
      text: `${num(overview.incidents_critical)} incident${pluralS(overview.incidents_critical)} iTop critique${pluralS(overview.incidents_critical)} ouvert${pluralS(overview.incidents_critical)}.`,
      to: "/incidents?severity=critical",
    });
  }
  if (openIncidents?.critical_unassigned) {
    insights.push({
      tone: "critical",
      text: `${num(openIncidents.critical_unassigned)} incident${pluralS(openIncidents.critical_unassigned)} critique${pluralS(openIncidents.critical_unassigned)} sans agent : personne ne les traite.`,
      to: "/incidents?severity=critical",
    });
  }
  if (overview?.incidents_unassigned) {
    insights.push({
      tone: "warning",
      text: `${num(overview.incidents_unassigned)} incident${pluralS(overview.incidents_unassigned)} iTop sans agent affecté.`,
      to: "/incidents",
    });
  }
  if (sla?.totals?.breached) {
    insights.push({
      tone: "critical",
      text: `${num(sla.totals.breached)} engagement${pluralS(sla.totals.breached)} de délai non tenu${pluralS(sla.totals.breached)} sur ${period} (respect ${pct(
        sla.totals.compliance_pct,
        1,
      )}).`,
      to: "/sla",
    });
  }
  if (kpis?.recurrent_nodes) {
    insights.push({
      tone: "warning",
      text: `${num(kpis.recurrent_nodes)} équipement${pluralS(kpis.recurrent_nodes)} récurrent${pluralS(kpis.recurrent_nodes)} : ${num(
        kpis.recurrent_incidents,
      )} tickets sur ${period} (au moins ${kpis.recurrent_threshold} chacun).`,
    });
  }
  if (kpis?.without_cause_pct != null && kpis.without_cause_pct > 5) {
    insights.push({
      tone: "warning",
      text: `${pct(kpis.without_cause_pct, 0)} des incidents résolus sans cause identifiée dans iTop (cible ≤ 5 %).`,
    });
  }
  if (level !== "node") {
    const worst = rows
      .filter((row) => row.availability_pct != null && row.availability_pct < THRESHOLDS.fleet[0])
      .sort((a, b) => a.availability_pct - b.availability_pct)
      .slice(0, 3);
    for (const row of worst) {
      insights.push({
        tone: row.availability_pct < THRESHOLDS.fleet[1] ? "critical" : "warning",
        text: `${levelLabel} ${row.name} : parc en service ${availabilityPct(row.availability_pct, 1)}, ${num(
          row.down,
        )} équipement${pluralS(row.down)} hors service sur ${num(row.nodes)}.`,
        row,
      });
    }
  }
  for (const row of (sla?.rows ?? [])
    .filter((item) => item.compliance_pct != null && item.compliance_pct < 85 && item.evaluated >= 3)
    .slice(0, 2)) {
    insights.push({
      tone: "warning",
      text: `SLA de ${row.name} : ${pct(row.compliance_pct, 1)} de respect (${num(row.breached)} dépassement${pluralS(row.breached)}).`,
      to: "/sla",
    });
  }
  const unlocated = (breakdown?.rows ?? []).find((row) => row.unlocated);
  if (unlocated?.nodes_share_pct > 10) {
    insights.push({
      tone: "info",
      text: `${num(unlocated.nodes)} équipement${pluralS(unlocated.nodes)} (${pct(
        unlocated.nodes_share_pct,
        0,
      )}) sans ${levelLabel.toLowerCase()} renseignée dans les outils : comptés, mais non localisés.`,
    });
  }
  return insights;
}

// Une pastille de couleur par ligne, pas une icône : la couleur porte la
// gravité, le texte porte le reste.
const TONE = {
  critical: { color: "var(--sev-critical)" },
  warning: { color: "var(--sev-medium)" },
  info: { color: "var(--accent-ink)" },
};

function RankingTable({ rows, level, slaByName, onSelect }) {
  // Colonne SLA masquée tant qu'aucune ligne n'a de taux : une colonne
  // entière de « — » n'apprend rien et prend la place des autres.
  const showSla = rows.some(
    (row) => slaByName.get(level === "node" ? row.key : localityKey(row.name))?.compliance_pct != null,
  );
  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>{LEVEL[level]?.label}</th>
          <th style={{ width: 150 }}>{level === "node" ? "État" : "Parc en service"}</th>
          {level !== "node" && <th style={{ width: 56, textAlign: "right" }}>Panne</th>}
          <th style={{ width: 68, textAlign: "right" }}>Incidents</th>
          {showSla && <th style={{ width: 64, textAlign: "right" }}><Term name="SLA" /></th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const slaRow = slaByName.get(level === "node" ? row.key : localityKey(row.name));
          return (
            <tr
              key={row.key}
              className={row.unlocated ? "" : "row-clickable"}
              onClick={() => onSelect(row)}
              tabIndex={row.unlocated ? undefined : 0}
              onKeyDown={row.unlocated ? undefined : rowKeyHandler(() => onSelect(row))}
            >
              <td>
                <span
                  className="font-medium"
                  style={{
                    color: row.unlocated ? "var(--ink-3)" : undefined,
                    fontStyle: row.unlocated ? "italic" : undefined,
                  }}
                >
                  {row.name}
                </span>
                {level !== "node" && (
                  <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                    {plural(row.nodes, "équipement")}{row.sites != null ? `, ${plural(row.sites, "site")}` : ""}
                  </span>
                )}
              </td>
              <td>
                {level === "node" ? (
                  <NodeStateBadge state={row.state} />
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="flex-1">
                      <Meter value={row.availability_pct} color={fleetColor(row.availability_pct)} />
                    </div>
                    <span className="num text-[12px]" style={{ minWidth: 44, color: fleetColor(row.availability_pct) }}>
                      {availabilityPct(row.availability_pct, 1)}
                    </span>
                  </div>
                )}
              </td>
              {level !== "node" && (
                <td className="num" style={{ textAlign: "right", color: row.down ? "var(--state-down)" : undefined }}>
                  {num(row.down)}
                </td>
              )}
              <td className="num" style={{ textAlign: "right", color: row.incidents_critical ? "var(--sev-critical)" : undefined }}>
                {num(row.incidents)}
              </td>
              {showSla && (
                <td className="num" style={{ textAlign: "right", color: complianceColor(slaRow?.compliance_pct) }}>
                  {pct(slaRow?.compliance_pct, 0)}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function DirectionView() {
  const navigate = useNavigate();
  const { month, year } = usePeriodStore();
  const scope = useScopeStore();
  const canDownload = usePermission(PERMISSIONS.DOWNLOAD_REPORT);
  const national = !scope.region && !scope.province && !scope.site && !scope.search;

  const overview = useOverview();
  const breakdown = useGeoBreakdown();
  const level = breakdown.data?.level ?? "region";
  // Période globale (INC-34) : SLA, indicateurs incidents et tendance la
  // suivent ; plus de « 30 j » ni de « 6 mois » figés dans les blocs.
  const hours = useWindowStore((s) => s.hours);
  const days = windowDays(hours);
  const period = hours < 24 ? "1 j" : windowLabel(hours);
  const sla = useSlaIncidents({ groupBy: level, days });
  const trend = useKpiTrend(days);
  const kpis = useIncidentKpis({ days });
  // Compteurs seuls : la liste n'est pas affichée ici.
  const openIncidents = useItopIncidents({ limit: 1 });

  const [downloadError, setDownloadError] = useState(null);
  const [downloading, setDownloading] = useState(null);

  const o = overview.data;

  const slaByName = useMemo(() => {
    const index = new Map();
    for (const row of sla.data?.rows ?? []) {
      index.set(level === "node" ? row.key : localityKey(row.name), row);
    }
    return index;
  }, [sla.data, level]);

  const insights = buildInsights({
    overview: o,
    breakdown: breakdown.data,
    sla: sla.data,
    level,
    kpis: kpis.data,
    openIncidents: openIncidents.data,
    period,
  });
  const trendData = (trend.data ?? []).filter((point) => point.availability_pct != null);
  const showTrend = national && trendData.length > 1;

  const drill = (row) => {
    if (!row || row.unlocated) return;
    if (level === "node") navigate(`/equipements/${encodeURIComponent(row.key)}`);
    else if (level === "region") scope.setPath({ region: row.name });
    else if (level === "province") scope.setPath({ region: scope.region, province: row.name });
    else scope.setPath({ region: scope.region, province: scope.province, site: row.name });
  };

  const download = async (format) => {
    setDownloadError(null);
    setDownloading(format);
    try {
      const blob = await report.monthly({ month, year, format });
      await saveBlob(blob, `rapport-noc-${year}-${String(month).padStart(2, "0")}.${format}`);
    } catch (error) {
      setDownloadError(errorMessage(error));
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="space-y-3">
      <PageHeader
        title="Pilotage du réseau"
        subtitle={`État à l'instant, engagements sur ${period}`}
        actions={
          canDownload && (
            <div className="flex items-center gap-1">
              <span className="text-[12px] mr-1" style={{ color: "var(--ink-3)" }}>
                Rapport de {monthLabel(month, year)}
              </span>
              <button type="button" className="btn btn-sm" disabled={downloading !== null} onClick={() => download("pdf")}>
                {downloading === "pdf" ? "Génération…" : "PDF"}
              </button>
              <button type="button" className="btn btn-sm" disabled={downloading !== null} onClick={() => download("docx")}>
                {downloading === "docx" ? "Génération…" : "Word"}
              </button>
            </div>
          )
        }
      />

      {downloading && (
        <Notice tone="info">
          Génération du rapport en cours : 20 à 30 secondes, parfois davantage. Vous pouvez
          continuer à utiliser cet écran.
        </Notice>
      )}
      {downloadError && (
        <Notice tone="error" onClose={() => setDownloadError(null)}>
          {downloadError}
        </Notice>
      )}

      {/* Le bulletin d'état : verdict, constats, puis les six indicateurs
          clés (AM-02, AM-03, AM-04). Seul élément mis en avant de l'écran. */}
      <StatusBulletin />

      {/* Où, et quoi faire : la carte prend la place, la liste des points
          à traiter l'accompagne. */}
      <div className="grid grid-cols-12 gap-3 items-stretch">
        <Panel
          scope={{ period: "live" }}
          title={level === "region" ? "Parc en service par région" : "Carte du réseau"}
          className="col-span-12 xl:col-span-7"
          flush
        >
          <TerritoryMap level={level} rows={breakdown.data?.rows} region={scope.region} onSelect={drill} height={380} />
        </Panel>

        <Panel title="À traiter" className="col-span-12 xl:col-span-5">
          {overview.isLoading || breakdown.isLoading ? (
            <SkeletonRows rows={3} columns={1} />
          ) : overview.isError || breakdown.isError ? (
            <p className="text-[13px]" style={{ color: "var(--sev-medium)" }}>
              Points à traiter indisponibles : l'état du réseau n'a pas pu être lu. Ils
              s'afficheront à la prochaine actualisation.
            </p>
          ) : insights.length === 0 ? (
            <p className="text-[13px]" style={{ color: "var(--ink-2)" }}>
              Rien à traiter : disponibilité, incidents et engagements sont dans les objectifs.
            </p>
          ) : (
            <ul className="attention-list">
              {insights.map((item, index) => {
                const clickable = Boolean(item.to || item.row);
                return (
                  <li key={index}>
                    <span
                      className="dot shrink-0"
                      style={{ background: TONE[item.tone].color }}
                      aria-hidden="true"
                    />
                    {clickable ? (
                      <button
                        type="button"
                        onClick={() => (item.row ? drill(item.row) : navigate(item.to))}
                        className="attention-link"
                      >
                        {item.text}
                      </button>
                    ) : (
                      <span>{item.text}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-12 gap-3 items-stretch">
        <Panel
          scope={{ period: "live" }}
          title={`Classement des ${(LEVEL[level]?.plural ?? "zones").toLowerCase()}`}
          subtitle="les plus en difficulté en tête"
          className={`col-span-12 ${showTrend ? "xl:col-span-7" : ""}`}
          to="/territoire"
          toLabel="Explorer le territoire"
          flush
        >
          <div style={{ maxHeight: 360, overflow: "auto" }}>
            <QueryBoundary
              query={breakdown}
              skeleton={<SkeletonRows rows={8} columns={5} />}
              empty={(d) => !d?.rows?.length}
              emptyMessage="Aucun équipement dans ce périmètre"
            >
              {(d) => <RankingTable rows={d.rows} level={level} slaByName={slaByName} onSelect={drill} />}
            </QueryBoundary>
          </div>
        </Panel>

        {showTrend && (
          <Panel
            scope={{ period: "window", territorial: true }}
            title="Disponibilité quotidienne"
            className="col-span-12 xl:col-span-5"
          >
            <LineChart
              exportName={`evolution-disponibilite-${days}j`}
              height={220}
              labels={trendData.map((point) => point.label)}
              targetLine={THRESHOLDS.access[0]}
              valueFormatter={(value) => `${decimal(value, 1)} %`}
              series={[
                {
                  label: "Disponibilité",
                  data: trendData.map((point) => point.availability_pct),
                  color: "var(--series-1)",
                },
              ]}
            />
          </Panel>
        )}
      </div>

      {/* Le détail des incidents (gravité, causes, grille de l'agence,
          organisations, sites, équipements récurrents) est dans la salle
          de supervision : la vue Direction s'arrête à la synthèse. */}
      <p className="text-[13px]" style={{ color: "var(--ink-2)" }}>
        Le détail des incidents (engagements par gravité, causes, grille des indicateurs,
        organisations, sites et équipements récurrents) est dans l'onglet{" "}
        <Link to="/supervision?onglet=analyse" style={{ color: "var(--accent-ink)" }}>
          Analyse des incidents de la salle de supervision
        </Link>
        .
      </p>
    </div>
  );
}
