// Caducidad efectiva de una entrada (2.1, núcleo compartido, sin dependencias).
/**
 * Caducidad que cuenta para avisar (2.1): la más próxima entre la de la entrada y las de sus
 * credenciales. Sirve con la entrada completa o con su versión pública.
 */
export function effectiveExpiry(e: { expiresAt?: number; customFields?: { expiresAt?: number }[] } | null | undefined): number | undefined {
  let min = e?.expiresAt;
  for (const f of e?.customFields || []) {
    if (typeof f?.expiresAt === 'number' && (min === undefined || f.expiresAt < min)) min = f.expiresAt;
  }
  return min;
}
