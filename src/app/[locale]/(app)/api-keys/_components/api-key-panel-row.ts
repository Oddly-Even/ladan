import type { ApiKeyWithScope } from "@/lib/auth/api-keys";

/** Page size for the master panel's list — first page server-loaded, rest via load-more. */
export const API_KEY_PANEL_PAGE_SIZE = 25;

/**
 * Where a delivery runs: provisioned to an integration target (with a
 * human-readable label), owned by a completion endpoint (`chat`), or headless
 * (`null` — a plain MCP/REST bearer not installed anywhere).
 */
export type ApiKeyPanelDestination =
  | { type: "openwebui" | "eneo"; label: string }
  | { type: "chat" }
  | null;

/** The owning service when the grant is a service channel (serializable). */
export type ApiKeyPanelService = { id: string; slug: string; name: string; archived: boolean };

/**
 * Serializable row for the Åtkomster master panel. Deliberately excludes the
 * old table's enrichment (cost, bindings, creators) — the panel row only needs
 * counts + status + destination, which keeps the panel's server action at two
 * queries (page + bindings batch). ISO date strings keep the payload small
 * across the RSC / server-action boundary. Built via `toApiKeyPanelRows`
 * (api-key-panel-rows.server.ts), which batch-resolves destinations.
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
  destination: ApiKeyPanelDestination;
  /** Owning service, or null for a standalone grant. */
  service: ApiKeyPanelService | null;
};

export function toApiKeyPanelRow(
  k: ApiKeyWithScope & { groupKey: string | null; groupSize: number },
  destination: ApiKeyPanelDestination,
  service: ApiKeyPanelService | null,
): ApiKeyPanelRow {
  return {
    id: k.id,
    name: k.name,
    tokenPreview: k.tokenPreview,
    collectionCount: k.collectionIds?.length ?? 0,
    capabilityCount: k.capabilities === null ? null : k.capabilities.length,
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revoked: k.revokedAt !== null,
    groupKey: k.groupKey,
    groupSize: k.groupSize,
    destination,
    service,
  };
}
