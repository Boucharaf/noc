import Panel from "../ui/Panel";
import { pluralS, duration, num, pct, MISSING } from "../../lib/format";
import HelpTip from "../ui/HelpTip";
import { glossaryEntry } from "../../lib/glossary";
import { updatedAtOf } from "../../lib/queryMeta";
import { useGeoOptions, useItopIncidents, useOverview } from "../../hooks/queries";

/**
 * Qualité des données (AM-12, zone Z6 de la maquette).
 *
 * Trois chiffres dont dépendent TOUS les autres : si les tickets ne sont pas
 * rattachés à un équipement, la carte des incidents est fausse ; si
 * l'inventaire n'a ni type ni site, les regroupements le sont ; si la
 * collecte est ancienne, tout l'écran l'est.
 */
function tone(value, good, fair) {
  if (value === null || value === undefined) return "var(--ink-3)";
  if (value >= good) return "var(--state-up)";
  if (value >= fair) return "var(--sev-medium)";
  return "var(--sev-critical)";
}

function Row({ label, value, color, detail, help, updatedAt }) {
  const entry = glossaryEntry(label) ?? (help ? { definition: help } : undefined);
  return (
    <li className="flex items-baseline gap-2 px-(--card-pad-x) py-1.5">
      <span className="text-[12px] flex-1 min-w-0">
        {label}
        {entry && (
          <span className="ml-1 align-middle">
            <HelpTip entry={entry} label={label} size={12} updatedAt={updatedAt} />
          </span>
        )}
        {detail && (
          <span className="block text-[12px]" style={{ color: "var(--ink-3)" }}>
            {detail}
          </span>
        )}
      </span>
      <span className="num font-semibold text-[13px]" style={{ color }}>
        {value}
      </span>
    </li>
  );
}

export default function DataQuality() {
  const overview = useOverview();
  const incidents = useItopIncidents({ limit: 1 });
  const options = useGeoOptions();
  const variants = options.data?.site_spelling_variants ?? [];
  const o = overview.data;
  const i = incidents.data;
  const stamp = updatedAtOf(overview);
  const ageMinutes = o?.snapshot_age_s != null ? o.snapshot_age_s / 60 : null;

  return (
    <Panel title="Qualité des données" scope={{ period: "live" }} flush>
      <ul className="divide-y" style={{ borderColor: "var(--border)" }}>
        <Row
          updatedAt={stamp}
          label="Tickets rattachés à un équipement"
          value={pct(i?.attachment_rate_pct, 0)}
          color={tone(i?.attachment_rate_pct, 95, 80)}
          detail={i && `cible ≥ 95 %, ${num(i.network_unlocated)} ticket${pluralS(i.network_unlocated)} sans équipement`}
        />
        <Row
          updatedAt={stamp}
          label="Couverture de supervision (CMDB)"
          value={pct(o?.cmdb_coverage_pct, 0)}
          color={tone(o?.cmdb_coverage_pct, 95, 80)}
          detail={
            o?.cmdb_nodes
              ? `cible ≥ 95 %, ${num(o.cmdb_supervised)} / ${num(o.cmdb_nodes)} équipement${pluralS(o.cmdb_nodes)} iTop supervisé${pluralS(o.cmdb_nodes)}`
              : "aucun équipement de la CMDB iTop dans le périmètre"
          }
        />
        <Row
          updatedAt={stamp}
          label="Inventaire complet (type et site)"
          value={pct(o?.inventory_complete_pct, 0)}
          color={tone(o?.inventory_complete_pct, 95, 80)}
          detail={
            o &&
            `${num(o.inventory_missing_type)} sans type déclaré${o.inventory_type_inferred ? ` (dont ${num(o.inventory_type_inferred)} déduits du nom)` : ""}, ${num(o.inventory_missing_site)} sans site`
          }
        />
        <Row
          updatedAt={stamp}
          label="Noms hors convention"
          value={num(o?.naming_nonconforming)}
          color={o?.naming_nonconforming ? "var(--sev-medium)" : "var(--state-up)"}
          detail={
            o?.naming_nonconforming
              ? `ex. ${(o.naming_examples ?? []).join(", ")}`
              : "tous les noms suivent la convention SITE-RÔLE-NN"
          }
        />
        <Row
          updatedAt={stamp}
          label="Sites écrits de plusieurs façons"
          value={num(variants.length)}
          color={variants.length ? "var(--sev-medium)" : "var(--state-up)"}
          detail={
            variants.length
              ? variants
                  .slice(0, 3)
                  .map((item) => item.names.join(" / "))
                  .join(", ") + (variants.length > 3 ? " …" : "")
              : "aucun doublon d'écriture"
          }
        />
        {options.data?.test_sites && (
          <Row
          updatedAt={stamp}
            label="Équipements sur un site de test"
            value={num(options.data.test_sites.removed + options.data.test_sites.cleared)}
            color={
              options.data.test_sites.removed + options.data.test_sites.cleared
                ? "var(--sev-medium)"
                : "var(--state-up)"
            }
            detail={`${num(options.data.test_sites.removed)} masqué${pluralS(options.data.test_sites.removed)}, ${num(options.data.test_sites.cleared)} supervisé${pluralS(options.data.test_sites.cleared)}, site vidé`}
          />
        )}
        <Row
          updatedAt={stamp}
          label="Fraîcheur de la collecte"
          value={ageMinutes == null ? MISSING.noData : duration(ageMinutes)}
          color={o?.stale ? "var(--sev-critical)" : "var(--state-up)"}
          detail={o?.stale ? "collecte interrompue : chiffres figés" : "âge du dernier instantané"}
        />
        <Row
          updatedAt={stamp}
          label="Équipements non supervisés"
          value={num(o?.nodes_unsupervised)}
          color={o?.nodes_unsupervised ? "var(--sev-medium)" : "var(--state-up)"}
          detail="sans observation récente, comptés à part"
        />
      </ul>
    </Panel>
  );
}
