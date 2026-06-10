import type { ApiKeyWithScope } from "@/lib/auth/api-keys";
import type { ApiKeySurface } from "@/lib/auth/surfaces";

/**
 * Serializable api-key row for the list/card UI. Counts (not id arrays) + ISO
 * date strings so the payload stays small and crosses the RSC / server-action
 * boundary cleanly. Built from `ApiKeyWithScope` via {@link toApiKeyListRow}.
 */
export type ApiKeyListRow = {
  id: string;
  name: string;
  tokenPreview: string;
  surfaces: ApiKeySurface[];
  capabilityCount: number | null;
  collectionCount: number;
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
  origin: string;
  groupLabel: string | null;
  tags: { key: string; label: string }[];
};

export function toApiKeyListRow(k: ApiKeyWithScope): ApiKeyListRow {
  return {
    id: k.id,
    name: k.name,
    tokenPreview: k.tokenPreview,
    surfaces: k.surfaces,
    capabilityCount: k.capabilities?.length ?? null,
    collectionCount: k.collectionIds.length,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revoked: k.revokedAt !== null,
    origin: k.origin,
    groupLabel: k.groupLabel,
    tags: k.tags.map((t) => ({ key: t.key, label: t.label })),
  };
}
