import { Link, useSearchParams } from "react-router-dom";

import DownNodesPanel from "../components/domain/DownNodesPanel";
import MaintenancePanel from "../components/domain/MaintenancePanel";
import StatusBulletin from "../components/domain/StatusBulletin";
import Panel from "../components/ui/Panel";
import DataTable from "../components/ui/Table";
import { Badge, NodeStateBadge } from "../components/ui/Badge";
import { SearchField, Segmented, Toolbar } from "../components/ui/Controls";
import { PageHeader } from "../components/layout/TopBar";
import { QueryBoundary, SkeletonRows } from "../components/ui/States";
import { pluralS, dateTime, num } from "../lib/format";
import { useInterventions } from "../hooks/queries";
import { useAuthStore } from "../store/auth";
import { homeRoute } from "../lib/permissions";

/**
 * Interventions — ordres de travail iTop, en LECTURE SEULE.
 *
 * Une intervention est un ORDRE DE TRAVAIL rattaché au ticket qui l'a
 * motivée (incident, demande, changement). Son affectation (équipe, agent),
 * ses dates et sa clôture se tiennent dans iTop ; le NOC les montre à côté
 * de l'état de l'équipement concerné (première colonne), sans tenir un
 * second circuit.
 *
 * En accueil de l'agent terrain, une colonne de contexte s'ajoute : les
 * équipements hors service du périmètre et les maintenances en cours ou à
 * venir.
 */
const STATUSES = [
  { value: "open", label: "Ouvertes" },
  { value: "closed", label: "Clôturées" },
  { value: "all", label: "Toutes" },
];

// État le plus grave des équipements d'un ordre de travail : c'est lui qui
// dit à l'agent s'il doit partir, et après sa réparation si c'est revenu.
const STATE_RANK = { down: 5, degraded: 4, unknown: 3, silent: 3, maintenance: 2, up: 1 };
function worstState(nodes = []) {
  let worst = null;
  for (const node of nodes) {
    if ((STATE_RANK[node.state] ?? 0) > (STATE_RANK[worst] ?? 0)) worst = node.state;
  }
  return worst;
}

export default function InterventionsPage() {
  const [params, setParams] = useSearchParams();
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
    {
      key: "state",
      header: "Équipement",
      width: 130,
      render: (o) => {
        const state = worstState(o.nodes);
        return state ? (
          <NodeStateBadge state={state} />
        ) : (
          <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>non suivi</span>
        );
      },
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
      header: "Équipement et localité",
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
              {[o.nodes[0]?.site, o.nodes[0]?.province, o.nodes[0]?.region].filter(Boolean).join(", ")}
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
      header: "Équipe et agent",
      width: 170,
      render: (o) =>
        o.agent || o.team ? (
          [o.team, o.agent].filter(Boolean).join(", ")
        ) : (
          <span style={{ color: "var(--sev-high)" }}>non affecté</span>
        ),
    },
    {
      key: "dates",
      header: "Début et fin",
      width: 200,
      render: (o) => (
        <span className="num text-[12px]">
          {dateTime(o.start)}
          <span className="block" style={{ color: "var(--ink-3)" }}>
            {o.end ? `jusqu'au ${dateTime(o.end)}` : "fin non planifiée"}
          </span>
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <PageHeader
        title={isHome ? "Tableau de bord terrain" : "Interventions"}
        subtitle="Ordres de travail iTop, en lecture seule"
        actions={
          <Segmented ariaLabel="Statut" options={STATUSES} value={status} onChange={(v) => setParam("statut", v, "open")} />
        }
      />

      {/* Accueil de l'agent terrain : le même bulletin compact que les écrans
          d'exploitation (AM-02), puis ses ordres de travail, qui sont
          l'essentiel de l'écran. */}
      {isHome && <StatusBulletin compact />}

      <div className={isHome ? "grid grid-cols-12 gap-3 items-start" : undefined}>
        <Panel
          scope={{ period: "live" }}
          title="Ordres de travail"
          className={isHome ? "col-span-12 xl:col-span-8 min-w-0" : ""}
          subtitle={
            data?.counts && (
              <>
                {num(data.counts.open)} ouvert{pluralS(data.counts.open)},{" "}
                <span style={{ color: data.counts.unassigned ? "var(--sev-high)" : undefined }}>
                  {num(data.counts.unassigned)} non affecté{pluralS(data.counts.unassigned)}
                </span>
                , {num(data.counts.closed)} clôturé{pluralS(data.counts.closed)} sur 30 j
              </>
            )
          }
          flush
        >
          <div className="px-(--card-pad-x) py-2 border-b" style={{ borderColor: "var(--border)" }}>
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

        {/* Accueil terrain : ce qu'il faut savoir avant de partir. Les pannes
            sans ordre de travail (l'agent est souvent le premier sur place)
            et les coupures planifiées sur ses sites. */}
        {isHome && (
          <div className="col-span-12 xl:col-span-4 min-w-0 space-y-3">
            <DownNodesPanel title="Hors service dans le périmètre" limit={8} />
            <MaintenancePanel upcoming limit={5} />
          </div>
        )}
      </div>
    </div>
  );
}
