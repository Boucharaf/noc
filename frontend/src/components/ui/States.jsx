import { AlertTriangle, Inbox, Loader2, RotateCw, ShieldOff, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";

import { errorMessage } from "../../api/client";
import { MISSING, dateTime } from "../../lib/format";

/**
 * États non nominaux d'un panneau : vide, en chargement, en erreur.
 *
 * Trois messages distincts, jamais confondus — c'est le point le plus
 * important de ce fichier. « Aucun incident critique » et « impossible de
 * joindre le backend » produisent tous deux un tableau vide, et un NOC qui
 * affiche le premier alors qu'il faut lire le second ne voit pas une
 * panne majeure. Chaque état a donc son icône, son ton et son message.
 */

/**
 * `message` : le constat (« Aucune alerte sur la période ») ; `hint` : la
 * cause et l'action suggérée (AM-23) ; `lastSeen` : la dernière donnée connue.
 */
export function EmptyState({ message = MISSING.noData, hint, lastSeen, icon: Icon = Inbox, compact = false, minHeight }) {
  return (
    <div
      role="status"
      className={`flex flex-col items-center justify-center text-center gap-1.5 ${
        compact ? "py-5" : "py-10"
      }`}
      style={{ color: "var(--ink-3)", minHeight }}
    >
      {/* `icon={null}` : message seul, sans pictogramme. */}
      {Icon && <Icon size={compact ? 16 : 20} strokeWidth={1.6} aria-hidden="true" />}
      <p className="text-[12.5px]">{message}</p>
      {hint && <p className="text-[12px] max-w-[42ch] leading-snug">{hint}</p>}
      {lastSeen && (
        <p className="text-[12px] num">Dernière donnée reçue : {dateTime(lastSeen)}</p>
      )}
    </div>
  );
}

/**
 * Chargement. Au-delà de `slowAfterMs` (10 s), le bloc le DIT (INC-19) au
 * lieu de tourner sans fin : un squelette éternel se lit comme « l'écran
 * est cassé » alors que c'est souvent la source qui ne répond pas.
 * `minHeight` réserve la place du contenu (INC-36) : la page ne saute pas
 * quand la courbe arrive.
 */
export function LoadingState({
  label = "Chargement…",
  compact = false,
  slowMessage = "La source de données tarde à répondre. Les chiffres s'afficheront dès réception ; si cela dure, vérifiez l'écran Collecte.",
  slowAfterMs = 10_000,
  minHeight,
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), slowAfterMs);
    return () => clearTimeout(timer);
  }, [slowAfterMs]);
  return (
    <div
      className={`flex flex-col items-center justify-center gap-1 ${compact ? "py-5" : "py-10"}`}
      style={{ color: "var(--ink-3)", minHeight }}
      role="status"
    >
      <span className="flex items-center gap-2">
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        <span className="text-[12px]">{label}</span>
      </span>
      {slow && (
        <span className="text-[12px] text-center max-w-md px-3" style={{ color: "var(--sev-medium)" }}>
          {slowMessage}
        </span>
      )}
    </div>
  );
}

/**
 * Erreur de chargement.
 *
 * Distingue explicitement le 403 (droits insuffisants — normal, pas une
 * panne) de la coupure réseau et de l'erreur serveur : l'utilisateur ne
 * doit pas alerter l'astreinte parce qu'un écran lui est simplement
 * interdit.
 */
export function ErrorState({ error, onRetry, compact = false }) {
  const forbidden = error?.isForbidden || error?.response?.status === 403;
  const offline = error?.isNetworkError;

  const Icon = forbidden ? ShieldOff : offline ? WifiOff : AlertTriangle;
  const color = forbidden ? "var(--ink-3)" : "var(--sev-high)";
  const title = forbidden
    ? "Accès non autorisé"
    : offline
      ? "Service momentanément injoignable"
      : "Échec du chargement";

  return (
    <div
      className={`flex flex-col items-center justify-center text-center gap-1.5 ${
        compact ? "py-5" : "py-10"
      }`}
      style={{ color }}
      role="alert"
    >
      <Icon size={compact ? 16 : 20} strokeWidth={1.6} aria-hidden="true" />
      <p className="text-[12.5px] font-medium">{title}</p>
      <p className="text-[12px] max-w-[46ch] leading-snug" style={{ color: "var(--ink-3)" }}>
        {forbidden
          ? "Votre profil ne donne pas accès à cette information."
          : errorMessage(error)}
      </p>
      {onRetry && !forbidden && (
        <button type="button" className="btn btn-sm mt-1.5" onClick={onRetry}>
          Réessayer
        </button>
      )}
    </div>
  );
}

/**
 * Une actualisation a échoué mais des données sont déjà à l'écran : on les
 * GARDE (la dernière donnée connue vaut mieux qu'un bloc d'erreur) en disant
 * de quand elles datent et pourquoi elles ne bougent plus.
 */
export function StaleNotice({ error, updatedAt, onRetry }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 text-[12px]"
      style={{ color: "var(--sev-medium)", background: "var(--signal-soft)" }}
      role="status"
    >
      <AlertTriangle size={12} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0">
        Actualisation impossible ({errorMessage(error)}) — données affichées du{" "}
        <span className="num">{dateTime(updatedAt)}</span>.
      </span>
      {onRetry && (
        <button type="button" className="btn btn-sm btn-ghost ml-auto" onClick={() => onRetry()}>
          <RotateCw size={11} aria-hidden="true" /> Réessayer
        </button>
      )}
    </div>
  );
}

/** Lignes fantômes calquées sur la hauteur réelle d'une ligne (28 px). */
export function SkeletonRows({ rows = 6, columns = 4 }) {
  return (
    <div className="p-2 space-y-1.5" role="status" aria-busy="true">
      <span className="sr-only">Chargement…</span>
      {Array.from({ length: rows }).map((_, rowIndex) => (
        <div key={rowIndex} className="flex gap-2" aria-hidden="true">
          {Array.from({ length: columns }).map((_, colIndex) => (
            <div
              key={colIndex}
              className="skeleton h-[18px]"
              style={{ flex: colIndex === 0 ? 2 : 1 }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonBlock({ height = 120 }) {
  return (
    <div className="skeleton w-full" style={{ height }} role="status" aria-busy="true">
      <span className="sr-only">Chargement…</span>
    </div>
  );
}

/**
 * Enveloppe standard d'un panneau alimenté par une requête.
 * Évite de réécrire la même cascade if(isLoading)/if(error)/if(empty)
 * dans quarante composants — et donc d'en oublier une.
 */
export function QueryBoundary({
  query,
  children,
  empty,
  emptyMessage = MISSING.noData,
  emptyHint,
  emptyIcon,
  skeleton,
  compact = false,
  slowMessage,
  minHeight,
}) {
  if (query.isLoading) {
    return (
      skeleton ?? (
        <LoadingState
          compact={compact}
          minHeight={minHeight}
          {...(slowMessage ? { slowMessage } : {})}
        />
      )
    );
  }
  // Données déjà reçues puis actualisation en échec : on garde la dernière
  // donnée connue, datée, au lieu de la remplacer par un bloc d'erreur.
  const stale = query.isError && query.data !== undefined;
  if (query.isError && !stale) {
    return <ErrorState error={query.error} onRetry={query.refetch} compact={compact} />;
  }
  const isEmpty =
    typeof empty === "function"
      ? empty(query.data)
      : Array.isArray(query.data)
        ? query.data.length === 0
        : query.data === null || query.data === undefined;

  if (isEmpty) {
    return (
      <EmptyState
        message={emptyMessage}
        hint={emptyHint}
        icon={emptyIcon}
        compact={compact}
        minHeight={minHeight}
      />
    );
  }
  const content = typeof children === "function" ? children(query.data) : children;
  return stale ? (
    <>
      <StaleNotice error={query.error} updatedAt={query.dataUpdatedAt} onRetry={query.refetch} />
      {content}
    </>
  ) : (
    content
  );
}
