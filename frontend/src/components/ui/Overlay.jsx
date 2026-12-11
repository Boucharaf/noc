import { LogOut, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

/**
 * Fenêtres ouvertes, de la plus ancienne à la plus récente. Une fenêtre peut
 * s'ouvrir au-dessus d'une autre (la carte d'un site depuis le tiroir d'une
 * alerte) : seule la dernière répond au clavier, sans quoi Échap fermait la
 * carte ET le tiroir.
 */
const openOverlays = [];

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** Tab et Maj+Tab tournent dans la fenêtre au lieu de passer dessous. */
function trapTab(event, panel) {
  const items = [...panel.querySelectorAll(FOCUSABLE)].filter(
    (element) => element.getClientRects().length > 0,
  );
  if (!items.length) {
    event.preventDefault();
    panel.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const outside = !panel.contains(active) || active === panel;
  if (event.shiftKey && (active === first || outside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || outside)) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Comportement commun des fenêtres (AM-26) :
 *
 * · Échap ferme la fenêtre du dessus, et elle seule ;
 * · le focus entre dans la fenêtre à l'ouverture (sauf si un champ
 *   `autoFocus` l'a déjà pris), y reste, et revient à l'élément d'origine
 *   à la fermeture : l'opérateur au clavier retrouve la ligne qu'il
 *   traitait ;
 * · le défilement de fond est bloqué. Ce n'est pas cosmétique : sans lui,
 *   la molette au-dessus du tiroir fait défiler la liste d'incidents en
 *   dessous, et l'opérateur perd la ligne qu'il était en train de traiter.
 *
 * `onClose` est lu dans une ref : les écrans le passent en fonction
 * fléchée, et en faire une dépendance relançait l'effet à chaque rendu,
 * ce qui remettait la fenêtre en haut de la pile et lui rendait le focus.
 */
function useOverlay(open, onClose) {
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return undefined;
    const token = {};
    openOverlays.push(token);
    const isTop = () => openOverlays[openOverlays.length - 1] === token;

    const previousFocus = document.activeElement;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();

    const onKeyDown = (event) => {
      if (!isTop()) return;
      if (event.key === "Escape") {
        onCloseRef.current?.();
      } else if (event.key === "Tab" && panel) {
        trapTab(event, panel);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      openOverlays.splice(openOverlays.indexOf(token), 1);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [open]);

  return panelRef;
}

export function Modal({ open, onClose, title, subtitle, children, footer, width = 480, centered = false }) {
  const panelRef = useOverlay(open, onClose);
  if (!open) return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[2000] flex justify-center p-4 overflow-auto ${
        centered ? "items-center" : "items-start sm:p-8"
      }`}
      style={{ background: "rgba(10, 20, 40, .55)" }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="panel w-full my-auto"
        style={{ maxWidth: width, boxShadow: "0 20px 60px rgba(0,0,0,.5)", outline: "none" }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="panel-head">
          <div className="min-w-0">
            <h2 className="panel-title">{title}</h2>
            {subtitle && (
              <p className="text-[12px] normal-case tracking-normal" style={{ color: "var(--ink-3)" }}>
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm ml-auto"
            onClick={onClose}
            aria-label="Fermer"
          >
            <X size={13} />
          </button>
        </header>
        <div className="panel-body">{children}</div>
        {footer && (
          <footer
            className="flex items-center justify-end gap-2 px-2.5 py-2 border-t"
            style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}
          >
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmModal({ open, onClose, onConfirm, title, children, pending = false }) {
  // Dialogue de confirmation : 360 px, centré à l'écran, boutons de même
  // largeur. Une confirmation qui occupe 480 px de large donne à une
  // simple question oui/non le poids d'un formulaire.
  return (
    <Modal
      open={open}
      onClose={pending ? undefined : onClose}
      title={title}
      width={360}
      centered
      footer={
        <div className="grid grid-cols-2 gap-2 w-full">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            Annuler
          </button>
          <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={pending}>
            {pending ? "…" : "Confirmer"}
          </button>
        </div>
      }
    >
      <div className="confirm-body">
        <div className="confirm-icon" aria-hidden="true">
          <LogOut size={18} />
        </div>
        {children}
      </div>
    </Modal>
  );
}

/**
 * Tiroir latéral — support du détail d'un incident ou d'un équipement.
 *
 * Un tiroir plutôt qu'une page pleine : l'opérateur garde sous les yeux
 * la file d'attente pendant qu'il traite une ligne, et n'a pas à
 * reconstruire son contexte de filtre au retour.
 */
export function Drawer({ open, onClose, title, subtitle, badge, children, footer, width = 560 }) {
  const panelRef = useOverlay(open, onClose);
  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[2000] flex justify-end"
      style={{ background: "rgba(0,0,0,.5)" }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <aside
        ref={panelRef}
        tabIndex={-1}
        className="h-full flex flex-col"
        style={{
          outline: "none",
          width: "100%",
          maxWidth: width,
          background: "var(--surface)",
          borderLeft: "1px solid var(--border-strong)",
          boxShadow: "-16px 0 48px rgba(0,0,0,.4)",
        }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="panel-head shrink-0">
          <div className="min-w-0 flex items-center gap-2">
            <h2 className="panel-title truncate">{title}</h2>
            {badge}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm ml-auto"
            onClick={onClose}
            aria-label="Fermer"
          >
            <X size={13} />
          </button>
        </header>
        {subtitle && (
          <div
            className="px-2.5 py-1.5 text-[12px] border-b shrink-0"
            style={{ color: "var(--ink-2)", borderColor: "var(--border)", background: "var(--surface-2)" }}
          >
            {subtitle}
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-2.5">{children}</div>
        {footer && (
          <footer
            className="flex items-center gap-2 px-2.5 py-2 border-t shrink-0 flex-wrap"
            style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}
          >
            {footer}
          </footer>
        )}
      </aside>
    </div>,
    document.body,
  );
}

/** Confirmation d'une action irréversible (suppression, désactivation). */
export function ConfirmDialog({ open, onClose, onConfirm, title, message, confirmLabel = "Confirmer", danger = true, pending = false }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      width={380}
      centered
      footer={
        <>
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={pending}>
            Annuler
          </button>
          <button
            type="button"
            className={`btn btn-sm ${danger ? "btn-danger" : "btn-primary"}`}
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? "…" : confirmLabel}
          </button>
        </>
      }
    >
      <p className="text-[12.5px]" style={{ color: "var(--ink-2)" }}>
        {message}
      </p>
    </Modal>
  );
}
