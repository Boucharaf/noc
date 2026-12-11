import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { acronymText } from "../../lib/acronyms";

/**
 * Bulle d'explication des sigles (MTTR, SLA, CI, KPI…).
 *
 * Montée une seule fois à la racine : elle couvre TOUS les écrans sans
 * balisage dans les pages. Quand le curseur reste immobile plus d'une
 * seconde sur un mot, on lit ce mot sous le curseur (caretPositionFromPoint)
 * et, s'il figure dans lib/acronyms.js, la bulle s'affiche sous lui. Elle
 * se ferme dès que le curseur quitte le mot, au défilement, au clic et à
 * la frappe.
 *
 * Le délai évite qu'une bulle surgisse à chaque passage de la souris sur un
 * tableau. Sans souris (tactile, clavier), les mêmes définitions restent
 * accessibles par les « ? » et la légende du NOC.
 */
const DELAY_MS = 1000;
const WIDTH = 280;
const WORD = /[A-Za-z0-9]/;
const SKIP = "input, textarea, select, [contenteditable], .help-tip-bubble, .acronym-hint";

function caretAt(x, y) {
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    return position && { node: position.offsetNode, offset: position.offset };
  }
  if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    return range && { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

/** Sigle connu sous le point (x, y), avec le rectangle du mot ; sinon null. */
function acronymAt(x, y) {
  const caret = caretAt(x, y);
  const node = caret?.node;
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  if (node.parentElement?.closest(SKIP)) return null;
  const text = node.data;
  let start = caret.offset;
  let end = caret.offset;
  while (start > 0 && WORD.test(text[start - 1])) start -= 1;
  while (end < text.length && WORD.test(text[end])) end += 1;
  const word = text.slice(start, end);
  const definition = acronymText(word);
  if (!definition) return null;
  // Le point d'insertion le plus proche peut être à côté du mot : on vérifie
  // que le curseur est bien SUR le mot.
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const rect = [...range.getClientRects()].find(
    (r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1,
  );
  return rect ? { word, definition, rect } : null;
}

function place(rect) {
  const left = Math.min(Math.max(8, rect.left + rect.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - 8);
  return rect.bottom + 120 > window.innerHeight
    ? { left, bottom: window.innerHeight - rect.top + 6 }
    : { left, top: rect.bottom + 6 };
}

export default function AcronymHint() {
  const [hint, setHint] = useState(null);

  useEffect(() => {
    // Pas de survol sur un écran tactile seul : rien à écouter.
    if (!window.matchMedia("(hover: hover)").matches) return undefined;
    let timer = null;
    let shown = null;

    const hide = () => {
      clearTimeout(timer);
      if (shown) {
        shown = null;
        setHint(null);
      }
    };
    const onMove = (event) => {
      const { clientX: x, clientY: y } = event;
      if (shown) {
        const r = shown.rect;
        if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return;
        hide();
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        const found = acronymAt(x, y);
        if (!found) return;
        shown = found;
        setHint({ ...found, position: place(found.rect) });
      }, DELAY_MS);
    };

    document.addEventListener("mousemove", onMove, { passive: true });
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("mouseleave", hide);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("keydown", hide, true);
      document.removeEventListener("mouseleave", hide);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  if (!hint) return null;
  return createPortal(
    <div className="acronym-hint" role="tooltip" style={{ ...hint.position, width: WIDTH }}>
      <b>{hint.word}</b> {hint.definition}
    </div>,
    document.body,
  );
}
