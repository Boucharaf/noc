import { useState } from "react";
import { Link } from "react-router-dom";

import LocationLink from "./LocationLink";
import { Drawer } from "../ui/Overlay";
import { Badge, NodeStateBadge, SeverityBadge, ToolTag } from "../ui/Badge";
import { DefRow } from "../ui/Stat";
import { EmptyState, ErrorState, LoadingState } from "../ui/States";
import { dateTime, duration, smartTime, MISSING } from "../../lib/format";
import Term from "../ui/Term";
import { LINK_SOURCE, STAGE_LABEL, itopStatusMeta, priorityLabel, slaStatusMeta } from "../../lib/itop";
import { toolLabel } from "../../lib/vocabulary";
import { PERMISSIONS } from "../../lib/permissions";
import { errorMessage } from "../../api/client";
import { useItopIncident, useTicketLink } from "../../hooks/queries";
import { usePermission } from "../../hooks/useSession";
import { Notice, SearchField } from "../ui/Controls";
import { useScopeStore } from "../../store/scope";

/**
 * Fiche d'un incident iTop.
 *
 * Deux regards sur le même problème, côte à côte :
 *   1. ce qu'en dit iTop — le ticket, qui le traite, depuis quand, avec
 *      quel engagement de délai ;
 *   2. ce qu'en disent les OUTILS — l'état de l'équipement concerné chez
 *      Zabbix, Centreon, NetXMS, Nagios ou NSP, et les alertes techniques
 *      en cours qui expliquent l'incident.
 *
 * Aucune action de traitement ici : un incident se traite dans iTop, qui
 * reste la référence. Le NOC éclaire la décision, il ne double pas l'outil.
 * Seule exception, le RATTACHEMENT (AM-19) : un ticket sans CI exploitable
 * peut être rattaché à un équipement par l'exploitation ; c'est journalisé,
 * et la correction durable reste à faire dans iTop.
 */
function Section({ title, children, aside }) {
  return (
    <section className="mb-3">
      <div className="flex items-center gap-2 mb-1">
        <h3
          className="text-[12px] font-semibold uppercase tracking-[0.07em]"
          style={{ color: "var(--ink-3)" }}
        >
          {title}
        </h3>
        {aside && <span className="ml-auto">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function SlaLine({ label, value, target }) {
  if (value == null && target == null) return <DefRow label={label}>Aucun objectif ni mesure dans iTop</DefRow>;
  const over = value != null && target != null && value > target;
  return (
    <DefRow label={label}>
      <span style={{ color: over ? "var(--sev-critical)" : undefined }}>{duration(value)}</span>
      {target != null && (
        <span className="text-[12px] ml-1.5" style={{ color: "var(--ink-3)" }}>
          objectif {duration(target)}
        </span>
      )}
    </DefRow>
  );
}

export default function ItopIncidentDrawer({ incidentKey, open, onClose }) {
  const query = useItopIncident(open ? incidentKey : null);
  const setPath = useScopeStore((s) => s.setPath);
  const incident = query.data;
  const sla = incident?.sla ?? {};
  const slaMeta = slaStatusMeta(sla.ttr_status);
  const status = itopStatusMeta(incident?.status);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={620}
      title={incident ? `${incident.ref ?? incident.key} — ${incident.title}` : "Incident"}
      badge={incident && <SeverityBadge severity={incident.severity} />}
      subtitle={
        incident && (
          <span className="flex flex-wrap items-center gap-2">
            <Badge color={status.color}>
              {incident.stage ? `${STAGE_LABEL[incident.stage]} · ` : ""}
              {status.label}
            </Badge>
            <span title={sla.sla_reason ?? slaMeta.hint}>
              <Badge color={slaMeta.color}>SLA : {slaMeta.label}</Badge>
            </span>
            <span>ouvert {smartTime(incident.opened_at)}</span>
            {incident.agent ? <span>· {incident.agent}</span> : <span>· non affecté</span>}
          </span>
        )
      }
    >
      {query.isLoading && <LoadingState />}
      {query.isError && <ErrorState error={query.error} onRetry={query.refetch} />}
      {incident && (
        <div className="grid gap-x-4 sm:grid-cols-2">
          <Section title="Ticket iTop">
            <DefRow label="Référence" mono>{incident.ref}</DefRow>
            <DefRow label="Type">{incident.class === "UserRequest" ? "Demande" : "Incident"}</DefRow>
            <DefRow label="Priorité">{priorityLabel(incident.priority)}</DefRow>
            <DefRow label="Urgence / impact">
              {[incident.itop?.urgency, incident.itop?.impact].filter(Boolean).join(" / ") || MISSING.notProvided}
            </DefRow>
            <DefRow label="Organisation">{incident.organisation}</DefRow>
            <DefRow label="Demandeur">{incident.caller}</DefRow>
            <DefRow label="Équipe">{incident.team}</DefRow>
            <DefRow label="Agent">{incident.agent ?? "non affecté"}</DefRow>
            {incident.trigger && (
              <DefRow label="Événement Zabbix" mono>
                {incident.trigger.ref}
                <span className="ml-1.5 text-[12px]" style={{ color: "var(--ink-3)" }}>
                  {incident.trigger.active ? "problème en cours" : "problème clos dans Zabbix"}
                </span>
              </DefRow>
            )}
          </Section>

          <Section title="Délais et engagement">
            <DefRow label="Ouvert le">{dateTime(incident.opened_at)}</DefRow>
            <DefRow label="Pris en charge">{dateTime(incident.assigned_at)}</DefRow>
            <SlaLine
              label="Prise en charge"
              value={sla.tto_minutes}
              target={sla.tto_target_minutes}
            />
            <SlaLine
              label={sla.ttr_minutes != null ? "Résolution" : "Écoulé"}
              value={sla.ttr_minutes ?? sla.elapsed_minutes}
              target={sla.ttr_target_minutes}
            />
            {(sla.ttr_status === "not_evaluable" || sla.ttr_status === "no_target") && (
              <DefRow label="SLA">
                <span style={{ color: "var(--ink-2)" }}>
                  Non évaluable : {sla.sla_reason ?? slaMeta.hint}
                </span>
              </DefRow>
            )}
            {sla.ttr_remaining_minutes != null && (
              <DefRow label="Reste">{duration(sla.ttr_remaining_minutes)}</DefRow>
            )}
          </Section>

          <Section
            title="Localisation"
            aside={
              incident.site && (
                <Link
                  to="/territoire"
                  className="btn btn-ghost btn-sm"
                  onClick={() =>
                    setPath({
                      region: incident.region ?? null,
                      province: incident.province ?? null,
                      site: incident.site,
                    })
                  }
                >
                  Voir le site ›
                </Link>
              )
            }
          >
            <DefRow label="Lieu">
              <LocationLink
                site={incident.site}
                province={incident.province}
                region={incident.region}
                position={incident.position}
                name={incident.node_name}
              />
            </DefRow>
            <DefRow label={incident.cis?.some((ci) => ci.from_title) ? "Équipement" : <Term name="CI">CI iTop</Term>}>
              {incident.cis?.length
                ? incident.cis.map((ci) => ci.name).filter(Boolean).join(", ")
                : "aucun CI rattaché"}
              {incident.cis?.some((ci) => ci.from_title) && (
                <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
                  cité dans le titre du ticket — aucun CI lié dans iTop
                </span>
              )}
            </DefRow>
            <TicketLinkSection incident={incident} />
          </Section>

          <Section
            title="Vue des outils"
            aside={
              incident.node && (
                <Link
                  to={`/equipements/${encodeURIComponent(incident.node.id)}`}
                  className="btn btn-ghost btn-sm"
                >
                  Fiche équipement ›
                </Link>
              )
            }
          >
            {!incident.tool_views?.length ? (
              <EmptyState
                compact
                message="Équipement non retrouvé dans la supervision"
                hint="Le CI iTop ne correspond à aucun équipement supervisé (nom ou référence)."
              />
            ) : (
              incident.tool_views.map((view) => (
                <div key={view.node_key} className="mb-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] font-medium truncate">{view.name}</span>
                    <NodeStateBadge state={view.state} />
                  </div>
                  <div className="flex flex-wrap gap-x-3 text-[12px]" style={{ color: "var(--ink-3)" }}>
                    {Object.entries(view.sources).map(([tool, ref]) => (
                      <span key={tool} title={`Référence ${toolLabel(tool)} : ${ref}`}>
                        {toolLabel(tool)}
                        {view.state_conflict?.[tool] ? ` : ${view.state_conflict[tool]}` : ""}
                      </span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </Section>

          <div className="sm:col-span-2">
            <Section
              title={`Alertes techniques liées (${incident.alerts?.length ?? 0})`}
            >
              {!incident.alerts?.length ? (
                <EmptyState
                  compact
                  message="Aucune alerte en cours sur cet équipement"
                  hint="Les outils de supervision ne signalent rien actuellement."
                />
              ) : (
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={{ width: 92 }}>Gravité</th>
                      <th style={{ width: 80 }}>Outil</th>
                      <th>Alerte</th>
                      <th style={{ width: 90 }}>Depuis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incident.alerts.map((alert) => (
                      <tr key={alert.key}>
                        <td>
                          <SeverityBadge severity={alert.severity} short source={alert.source_severity} tool={alert.tool} />
                        </td>
                        <td>
                          <ToolTag tool={alert.tool} />
                        </td>
                        <td className="wrap">
                          {alert.message}
                          {alert.key === incident.trigger?.key && (
                            <Badge color="var(--accent-ink)" className="ml-1.5">
                              à l'origine du ticket
                            </Badge>
                          )}
                        </td>
                        <td>{smartTime(alert.since)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          </div>
        </div>
      )}
    </Drawer>
  );
}

/**
 * Rattachement du ticket à un équipement (AM-19) : d'où il vient, qui l'a
 * posé, et — pour l'exploitation — le poser, le changer ou le retirer.
 * Interdit quand iTop lie déjà un CI reconnu : la CMDB fait foi.
 */
function TicketLinkSection({ incident }) {
  const canLink = usePermission(PERMISSIONS.LINK_TICKETS);
  const { link, unlink } = useTicketLink();
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState(null);
  const [note, setNote] = useState("");
  const source = incident.link_source;
  const editable = canLink && source !== "ci";
  const error = link.error ?? unlink.error;
  const history = incident.link_history ?? [];

  return (
    <div className="mt-1.5">
      <DefRow label="Rattachement">
        {source ? LINK_SOURCE[source] : "aucun équipement identifié"}
        {source === "manual" && incident.link && (
          <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
            {incident.link.node_name} · le {dateTime(incident.link.created_at)}
            {incident.link.note ? ` · « ${incident.link.note} »` : ""}
          </span>
        )}
        {source === "ci" && canLink && (
          <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
            Lié à un CI dans iTop : à corriger dans iTop si l&apos;équipement est faux.
          </span>
        )}
      </DefRow>

      {editable && (
        <div className="mt-1.5 space-y-1.5">
          <SearchField
            value={draft}
            onChange={setDraft}
            placeholder="Équipement à rattacher (nom, IP, site)…"
            width="100%"
            suggest="equipment"
            onPick={(item) => {
              if (item.kind !== "node") return false;
              setPicked(item);
              setDraft(item.label);
              return true;
            }}
          />
          {picked && (
            <input
              className="input w-full"
              value={note}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Motif (facultatif) : ex. confirmé avec le demandeur"
              aria-label="Motif du rattachement"
            />
          )}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!picked || link.isPending}
              onClick={() =>
                link.mutate(
                  { ticketKey: incident.key, nodeId: picked.id, note },
                  {
                    onSuccess: () => {
                      setPicked(null);
                      setDraft("");
                      setNote("");
                    },
                  },
                )
              }
            >
              {link.isPending ? "Rattachement…" : source === "manual" ? "Changer d'équipement" : "Rattacher"}
            </button>
            {source === "manual" && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={unlink.isPending}
                onClick={() => unlink.mutate(incident.key)}
              >
                {unlink.isPending ? "Retrait…" : "Retirer le rattachement"}
              </button>
            )}
          </div>
          {error && <Notice tone="error">{errorMessage(error)}</Notice>}
          <p className="text-[12px]" style={{ color: "var(--ink-3)" }}>
            Le rattachement est appliqué dans le NOC et journalisé ; iTop n&apos;est pas modifié.
            Pensez à lier le CI dans iTop pour une correction durable.
          </p>
        </div>
      )}

      {history.length > 0 && (
        <details className="mt-1.5 text-[12px]">
          <summary className="cursor-pointer" style={{ color: "var(--ink-3)" }}>
            Historique du rattachement ({history.length})
          </summary>
          <ul className="mt-1 space-y-0.5">
            {history.map((entry) => (
              <li key={`${entry.at}-${entry.action}`}>
                <span className="num">{dateTime(entry.at)}</span> · {entry.by ?? "compte supprimé"} ·{" "}
                {entry.action === "incident.ci_linked"
                  ? `rattaché à ${entry.detail?.node?.to ?? "?"}${entry.detail?.node?.from ? ` (avant : ${entry.detail.node.from})` : ""}`
                  : `rattachement retiré (${entry.detail?.node?.from ?? "?"})`}
                {entry.detail?.note ? ` · « ${entry.detail.note} »` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
