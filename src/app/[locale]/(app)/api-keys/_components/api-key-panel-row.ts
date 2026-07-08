import type { ApiKeyWithScope } from "@/lib/auth/api-keys";

/** Page size for the master panel's list — first page server-loaded, rest via load-more. */
export const API_KEY_PANEL_PAGE_SIZE = 25;

/**
 * Serializable row for the Åtkomst master panel. Deliberately excludes the old
 * table's enrichment (cost, bindings, creators) — the 2-line panel row only
 * needs counts + status, which keeps the panel's server action a single query.
 * ISO date strings keep the payload small across the RSC / server-action
 * boundary. Built from the grouped-page query via {@link toApiKeyPanelRow}.
 */
export type ApiKeyPanelRow = {
  id: string;
  name: string;
  /** Last 4 chars of the bearer, rendered as the mono `…{token}` suffix. */
  tokenPreview: string;
  /** Collection ceiling size; 0 ⇒ unrestricted ("Alla kunskapsytor"). */
  collectionCount: number;
  /** Capability ceiling size; null ⇒ every capability. */
  capabilityCount: number | null;
  lastUsedAt: string | null;
  revoked: boolean;
  groupKey: string | null;
  groupSize: number;
};

export function toApiKeyPanelRow(
  k: ApiKeyWithScope & { groupKey: string | null; groupSize: number },
): ApiKeyPanelRow {
  return {
    id: k.id,
    name: k.name,
    tokenPreview: k.tokenPreview,
    collectionCount: k.collectionIds.length,
    capabilityCount: k.capabilities === null ? null : k.capabilities.length,
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revoked: k.revokedAt !== null,
    groupKey: k.groupKey,
    groupSize: k.groupSize,
  };
}
