import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { num } from "../../lib/format";
import { localityKey } from "../../lib/locality";
import { DependencyNotice } from "../ui/Controls";

/**
 * Sélecteur de site avec recherche, sites regroupés par région (INC-29).
 *
 * Désactivé tant qu'aucune province n'est choisie, comme une liste en
 * cascade. Ouvert, il montre les sites de la province courante sous
 * l'en-tête de leur région ; dès qu'on tape, la recherche porte sur TOUT le
 * parc — sans tenir compte des accents ni de la casse (« bobo » trouve
 * « Bobo-Dioulasso ») — et les résultats restent rangés par région, avec
 * leur province. Choisir un site d'une autre province repositionne tout le
 * chemin région › province › site : deux sites homonymes de provinces
 * différentes restent deux entrées distinctes.
 */
export default function SitePicker({
  regions, region, province, site, onPick, onClear, onBlocked, notice, width = 220,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const boxRef = useRef(null);
  const inputRef = useRef(null);
  const disabled = !province;

  // Liste à plat de tous les sites, chacun avec son chemin complet.
  const all = useMemo(
    () =>
      regions.flatMap((r) =>
        r.provinces.flatMap((p) =>
          p.sites.map((s) => ({
            region: r.name,
            province: p.name,
            site: s.name,
            nodes: s.nodes,
            key: localityKey(s.name),
          })),
        ),
      ),
    [regions],
  );

  const groups = useMemo(() => {
    const needle = localityKey(query);
    const items = needle
      ? all.filter((item) => item.key.includes(needle))
      : all.filter((item) => item.region === region && item.province === province);
    const byRegion = new Map();
    for (const item of items.slice(0, 200)) {
      if (!byRegion.has(item.region)) byRegion.set(item.region, []);
      byRegion.get(item.region).push(item);
    }
    // Région courante en tête : c'est là qu'on cherche le plus souvent.
    return [...byRegion.entries()].sort(([a], [b]) => (b === region) - (a === region));
  }, [all, query, region, province]);
  const flat = groups.flatMap(([, items]) => items);
  // Rang de chaque site dans la liste à plat, pour la navigation au clavier.
  const rank = new Map(flat.map((item, position) => [item, position]));

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const toggle = () => {
    if (!open) {
      setQuery("");
      setActive(0);
    }
    setOpen(!open);
  };

  const choose = (item) => {
    onPick(item);
    setOpen(false);
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      setOpen(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, flat.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter" && flat[active]) {
      event.preventDefault();
      choose(flat[active]);
    }
  };

  return (
    <div className="flex items-center gap-1 text-[12px]" style={{ color: "var(--ink-3)" }} ref={boxRef}>
      <span id="site-picker-label">Site</span>
      <div className="relative" style={{ width, maxWidth: "100%" }}>
        <button
          type="button"
          className="select text-left truncate flex items-center"
          style={{ paddingRight: site ? 44 : 26, backgroundImage: "none" }}
          // Pas de `disabled` natif : le clic doit pouvoir expliquer qu'il
          // faut d'abord choisir une province (bulle `notice`).
          aria-disabled={disabled || undefined}
          onClick={disabled ? onBlocked : toggle}
          aria-haspopup="listbox"
          aria-expanded={disabled ? undefined : open}
          aria-labelledby="site-picker-label"
          title={disabled ? undefined : "Site — recherche sur tout le réseau"}
        >
          <span className="truncate" style={{ color: site ? "var(--ink)" : "var(--ink-3)" }}>
            {disabled ? "Choisir d'abord une province" : site || "Tous les sites"}
          </span>
        </button>
        <ChevronDown
          size={13}
          className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none"
          aria-hidden="true"
        />
        {site && !disabled && (
          <button
            type="button"
            className="absolute right-6 top-1/2 -translate-y-1/2"
            onClick={onClear}
            aria-label="Tous les sites"
            title="Tous les sites"
          >
            <X size={12} />
          </button>
        )}
        <DependencyNotice>{notice}</DependencyNotice>
        {open && (
          <div
            className="absolute left-0 top-full mt-1 z-[1500] panel"
            style={{ width: "min(340px, calc(100vw - 20px))", boxShadow: "0 12px 32px rgba(0,0,0,.35)" }}
          >
            <div className="relative p-1.5 border-b" style={{ borderColor: "var(--border)" }}>
              <Search size={13} className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={inputRef}
                className="input"
                style={{ paddingLeft: 24 }}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                onKeyDown={onKeyDown}
                placeholder="Rechercher un site sur tout le réseau…"
                role="combobox"
                aria-expanded="true"
                aria-controls="site-picker-list"
                aria-autocomplete="list"
                aria-label="Rechercher un site"
              />
            </div>
            <ul id="site-picker-list" role="listbox" className="py-1 overflow-auto" style={{ maxHeight: 320 }}>
              {!query && (
                <li
                  role="option"
                  aria-selected={!site}
                  className="px-2.5 py-1.5 cursor-pointer text-[12px]"
                  style={{ color: "var(--ink-2)" }}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onClear();
                    setOpen(false);
                  }}
                >
                  Tous les sites de {province}
                </li>
              )}
              {flat.length === 0 && (
                <li className="px-2.5 py-1.5 text-[12px]">Aucun site ne correspond à « {query.trim()} »</li>
              )}
              {groups.map(([regionName, items]) => (
                <li key={regionName} role="presentation">
                  <div
                    className="px-2.5 pt-1.5 pb-0.5 text-[12px] font-semibold"
                    style={{ color: "var(--accent-ink)" }}
                    role="presentation"
                  >
                    {regionName}
                  </div>
                  <ul role="group" aria-label={`Région ${regionName}`}>
                    {items.map((item) => {
                      const current = rank.get(item);
                      const selected = item.site === site && item.province === province;
                      return (
                        <li
                          key={`${item.province}/${item.site}`}
                          role="option"
                          aria-selected={selected}
                          className="px-2.5 py-1 cursor-pointer flex items-baseline gap-2 text-[12px]"
                          style={{
                            background: current === active ? "var(--surface-2)" : undefined,
                            color: "var(--ink)",
                            fontWeight: selected ? 600 : undefined,
                          }}
                          onMouseEnter={() => setActive(current)}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            choose(item);
                          }}
                        >
                          <span className="truncate flex-1">{item.site}</span>
                          <span className="shrink-0" style={{ color: "var(--ink-3)" }}>
                            {item.province}, {num(item.nodes)} équip.
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
