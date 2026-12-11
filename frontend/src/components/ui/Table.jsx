import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { rowKeyHandler } from "../../lib/a11y";

/**
 * Tableau dense.
 *
 * Rendu direct, sans virtualisation : les listes sont paginées côté
 * serveur (200 lignes au maximum par page), et une grille virtualisée
 * casse la recherche du navigateur (Ctrl+F) — que les exploitants
 * utilisent en permanence pour retrouver un nom d'équipement.
 *
 * Chaque colonne est décrite par :
 *   key       identifiant unique
 *   header    libellé d'en-tête
 *   render    (row) => ReactNode
 *   align     "left" | "right" | "center"   (les nombres à droite)
 *   width     largeur CSS fixe
 *   sortKey   valeur à passer à onSort si la colonne est triable
 *   wrap      autorise le retour à la ligne (descriptions, noms, sites)
 *   hideBelow largeur (px) de la carte sous laquelle la colonne est masquée
 *   showBelow largeur (px) à partir de laquelle elle est masquée : colonne
 *             de repli, qui regroupe des colonnes retirées faute de place
 *
 * Largeur adaptée à la carte : le tableau mesure la place dont il dispose
 * et retire, des moins utiles aux plus utiles, les colonnes marquées
 * `hideBelow`, plutôt que d'imposer un défilement horizontal. `render`
 * reçoit en troisième argument `{ width, hidden }` (largeur mesurée et
 * clés des colonnes masquées) : une colonne voisine peut alors reprendre
 * l'information d'une colonne retirée, sur une seconde ligne.
 *
 * Clavier (AM-26) : un en-tête triable est un bouton ; une ligne cliquable
 * se prend au Tab et s'ouvre avec Entrée ou Espace, comme au clic.
 */
export default function DataTable({
  columns,
  rows,
  rowKey = (row, index) => row.id ?? index,
  onRowClick,
  selectedKey,
  rowClassName,
  sort,
  onSort,
  dense = false,
  stickyHeader = true,
}) {
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(null);

  useLayoutEffect(() => {
    const element = wrapRef.current;
    if (!element) return undefined;
    const measure = () => setWidth(Math.round(element.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const hidden = new Set(
    width === null
      ? []
      : columns
          .filter(
            (column) =>
              (column.hideBelow && width < column.hideBelow) ||
              (column.showBelow && width >= column.showBelow),
          )
          .map((column) => column.key),
  );
  // Avant la première mesure, les colonnes de repli restent masquées.
  if (width === null) {
    columns.filter((column) => column.showBelow).forEach((column) => hidden.add(column.key));
  }
  const visibleColumns = columns.filter((column) => !hidden.has(column.key));
  const context = { width: width ?? Infinity, hidden };

  const handleSort = (column) => {
    if (!column.sortKey || !onSort) return;
    onSort(column.sortKey);
  };

  return (
    <div ref={wrapRef} className="tbl-fit">
      <table className="tbl">
        <thead style={stickyHeader ? undefined : { position: "static" }}>
          <tr>
            {visibleColumns.map((column) => {
              const sortable = Boolean(column.sortKey && onSort);
              const active = sortable && sort?.key === column.sortKey;
              return (
                <th
                  key={column.key}
                  className={`${sortable ? "sortable" : ""} ${column.wrap ? "wrap" : ""}`}
                  style={{
                    width: column.width,
                    textAlign: column.align ?? "left",
                  }}
                  aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
                >
                  {sortable ? (
                    <button
                      type="button"
                      className="th-sort inline-flex items-center gap-1"
                      onClick={() => handleSort(column)}
                    >
                      {column.header}
                      {active &&
                        (sort.direction === "asc" ? (
                          <ChevronUp size={11} aria-hidden="true" />
                        ) : (
                          <ChevronDown size={11} aria-hidden="true" />
                        ))}
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1">{column.header}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const key = rowKey(row, index);
            const extra = rowClassName?.(row) ?? "";
            return (
              <tr
                key={key}
                className={`${onRowClick ? "row-clickable" : ""} ${
                  selectedKey !== undefined && selectedKey === key ? "row-selected" : ""
                } ${extra}`}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={onRowClick ? rowKeyHandler(() => onRowClick(row)) : undefined}
                aria-current={selectedKey !== undefined && selectedKey === key ? "true" : undefined}
              >
                {visibleColumns.map((column) => (
                  <td
                    key={column.key}
                    className={`${column.wrap ? "wrap" : ""} ${column.mono ? "num" : ""}`}
                    style={{
                      textAlign: column.align ?? "left",
                      height: dense ? 24 : undefined,
                    }}
                  >
                    {column.render(row, index, context)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Pagination — affiche toujours le total, jamais seulement « page 2/7 ». */
export function Pagination({ page, pages, total, pageSize, onChange, label = "éléments" }) {
  if (!total) return null;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);

  return (
    <div
      className="flex items-center justify-between gap-3 px-(--card-pad-x) py-1.5 border-t"
      style={{ borderColor: "var(--border)" }}
    >
      <span className="text-[12px]" style={{ color: "var(--ink-3)" }}>
        <span className="num">{first}</span>–<span className="num">{last}</span> sur{" "}
        <span className="num" style={{ color: "var(--ink-2)" }}>
          {total}
        </span>{" "}
        {label}
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="btn btn-sm"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          Précédent
        </button>
        <span className="num text-[12px] px-1.5" style={{ color: "var(--ink-2)" }}>
          {page} / {pages}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          disabled={page >= pages}
          onClick={() => onChange(page + 1)}
        >
          Suivant
        </button>
      </div>
    </div>
  );
}
