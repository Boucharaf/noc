/**
 * Heure de calcul des données d'une requête : celle que publie le serveur
 * (computed_at, generated_at, âge de l'instantané…), sinon l'heure de
 * réception par le navigateur.
 */
export function updatedAtOf(query) {
  const data = query?.data;
  if (!data || typeof data !== "object") return undefined;
  const iso =
    data.computed_at ??
    data.generated_at ??
    data.basis?.computed_at ??
    data.availability_basis?.computed_at ??
    data.itop_collected_at;
  if (iso) return iso;
  if (!query.dataUpdatedAt) return undefined;
  const ageMs = Number.isFinite(data.snapshot_age_s) ? data.snapshot_age_s * 1000 : 0;
  return new Date(query.dataUpdatedAt - ageMs).toISOString();
}
