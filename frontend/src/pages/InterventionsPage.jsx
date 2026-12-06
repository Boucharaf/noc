import { Link, useSearchParams } from "react-router-dom";

import KpiRow from "../components/domain/KpiRow";
import { DashboardSummary } from "../components/domain/FleetInsights";
import Panel from "../components/ui/Panel";
import Stat from "../components/ui/Stat";
import DataTable from "../components/ui/Table";
import { Badge } from "../components/ui/Badge";
import { SearchField, Segmented, Toolbar } from "../components/ui/Controls";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary, SkeletonRows } from "../components/ui/States";
import { pluralS, dateTime, num } from "../lib/format";
import { useInterventions } from "../hooks/queries";
import { scopeLabel, useScopeStore } from "../store/scope";
import { useAuthStore } from "../store/auth";
import { homeRoute } from "../lib/permissions";

/**
 * Interventions — ordres de travail iTop, en LECTURE SEULE.
 *
 * Une intervention est un ORDRE DE TRAVAIL rattaché au ticket qui l'a
 * motivée (incident, demande, changement). Son affectation (équipe, agent),
 * ses dates et sa clôture se tiennent dans iTop ; le NOC les montre à côté
 * de l'état de l'équipement concerné, sans tenir un second circuit.
 */
const STATUSES = [
  { value: "open", label: "Ouvertes" },
  { value: "closed", label: "Clôturées" },
  { value: "all", label: "Toutes" },
];

export default function InterventionsPage() {
  const [params, setParams] = useSearchParams();
  const scope = useScopeStore();
  // Accueil de l'agent terrain : la page porte alors la tête commune des
  // tableaux de bord. Pour les autres profils, c'est un écran secondaire.
  const role = useAuthStore((s) => s.user?.role);
  const isHome = homeRoute(role) === "/interventions";
  const status = params.get("statut") || "open";
  const search = params.get("q") || "";
  const query = useInterventions(status);
  const data = query.data;

  const setParam = (key, value, fallback) => {
    const next = new URLSearchParams(params);
    if (value && value !== fallback) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const needle = search.trim().toLowerCase();
  const rows = (data?.work_orders ?? []).filter(
    (o) =>
      !needle ||
      [o.ref, o.title, o.agent, o.team, o.ticket?.ref, ...(o.nodes ?? []).map((n) => n.name)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle),
  );

  const columns = [
    {
      key: "status",
      header: "Statut",
      width: 96,
      render: (o) =>
        o.status === "closed" ? (
          <Badge color="var(--ink-3)">Clôturé</Badge>
        ) : (
          <Badge color="var(--accent-ink)">Ouvert</Badge>
        ),
    },
    { key: "title", header: "Ordre de travail", wrap: true, render: (o) => <span className="font-medium">{o.title}</span> },
    {
      key: "ticket",
      header: "Ticket iTop",
      width: 200,
      wrap: true,
      render: (o) =>
        o.ticket ? (
          <span className="text-[12px]">
            <span className="num">{o.ticket.ref ?? "Sans référence"}</span>
            {o.ticket.title && (
              <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                {o.ticket.title}
              </span>
            )}
          </span>
        ) : (
          <span style={{ color: "var(--ink-3)" }}>Aucun ticket rattaché</span>
        ),
    },
    {
      key: "where",
      header: "Équipement · localité",
      wrap: true,
      render: (o) =>
        o.nodes_total ? (
          <span className="text-[12px]">
            {o.nodes.slice(0, 2).map((node, index) => (
              <span key={node.id}>
                {index > 0 && ", "}
                <Link to={`/equipements/${encodeURIComponent(node.id)}`} style={{ color: "var(--accent-ink)" }}>
                  {node.name}
                </Link>
              </span>
            ))}
            {o.nodes_total > 2 && ` + ${num(o.nodes_total - 2)}`}
            <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
              {[o.nodes[0]?.site, o.nodes[0]?.province, o.nodes[0]?.region].filter(Boolean).join(" · ")}
            </span>
          </span>
        ) : (
          <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
            {o.cis?.length ? "CI non retrouvé dans la supervision" : "aucun CI sur le ticket"}
          </span>
        ),
    },
    {
      key: "who",
      header: "Équipe · agent",
      width: 170,
      render: (o) =>
        o.agent || o.team ? (
          [o.team, o.agent].filter(Boolean).join(" · ")
        ) : (
          <span style={{ color: "var(--sev-high)" }}>non affecté</span>
        ),
    },
    {
      key: "dates",
      header: "Début → fin",
      width: 220,
      render: (o) => (
        <span className="num text-[12px]">
          {dateTime(o.start)} → {o.end ? dateTime(o.end) : "fin non planifiée"}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={isHome ? "Tableau de bord terrain" : "Interventions"}
        subtitle={`Ordres de travail iTop — ${scopeLabel(scope)}`}
        actions={
          <Segmented ariaLabel="Statut" options={STATUSES} value={status} onChange={(v) => setParam("statut", v, "open")} />
        }
      />

      {/* Accueil de l'agent terrain : même tête que les autres tableaux de
          bord (AM-02) — bandeau de situation, 6 indicateurs clés — puis ses
          ordres de travail. */}
      {isHome && <DashboardSummary />}
      {isHome && <KpiRow />}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <Stat query={query} label="Interventions ouvertes" value={num(data?.counts?.open)} compact footer="instantané · iTop" />
        <Stat query={query}
          label="Interventions non affectées"
          value={num(data?.counts?.unassigned)}
          color={data?.counts?.unassigned ? "var(--sev-high)" : undefined}
          compact
          footer="instantané · iTop"
        />
        <Stat query={query} label="Clôturées (30 j)" value={num(data?.counts?.closed)} compact footer="30 j · iTop" />
      </div>

      <Panel scope={{ period: "live" }} title="Ordres de travail" flush>
        <div className="p-2 border-b" style={{ borderColor: "var(--border)" }}>
          <Toolbar
            right={
              <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
                <span className="num" style={{ color: "var(--ink-2)" }}>{num(rows.length)}</span> intervention{pluralS(rows.length)}
              </span>
            }
          >
            <SearchField
              value={search}
              onChange={(value) => setParam("q", value)}
              placeholder="Ordre, ticket, équipement, agent…"
              width={240}
              suggest="intervention"
            />
          </Toolbar>
        </div>
        <QueryBoundary
          query={query}
          skeleton={<SkeletonRows rows={6} columns={6} />}
          empty={() => rows.length === 0}
          emptyMessage="Aucune intervention dans ce périmètre"
          emptyHint="Les ordres de travail se créent et se suivent dans iTop."
        >
          {() => <DataTable columns={columns} rows={rows} rowKey={(o) => o.key} />}
        </QueryBoundary>
      </Panel>
    </div>
  );
}
