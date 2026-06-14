import type { ApiKeyWithScope } from "@/lib/auth/api-keys";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import type { GrantTargetBinding, GrantTargetType } from "@/lib/grants/target-bindings";
import type { Capability } from "@/lib/mcp/tools/capabilities";

/**
 * Serializable api-key row for the list/card UI. Carries the raw capability
 * scope + resolved collection NAMES (not just counts) so the list can show what
 * a grant reaches, plus the integration it is provisioned to. ISO date strings
 * keep the payload small across the RSC / server-action boundary. Built from
 * `ApiKeyWithScope` via {@link toApiKeyListRow}.
 */
export type ApiKeyListRow = {
  id: string;
  name: string;
  tokenPreview: string;
  surfaces: ApiKeySurface[];
  /** Raw capability scope; null = every capability (labels resolved client-side). */
  capabilities: Capability[] | null;
  /** Collection ceiling, resolved to names; empty = unrestricted. */
  collections: { id: string; name: string }[];
  /** The integration this grant is provisioned to, or null when unprovisioned. */
  binding: { targetType: GrantTargetType; connectionLabel: string; ref: string | null } | null;
  createdAt: string;
  lastUsedAt: string | null;
  revoked: boolean;
  origin: string;
  groupLabel: string | null;
  tags: { key: string; label: string }[];
};

export type ToApiKeyListRowOptions = {
  /** Resolve a collection id to its display name. */
  collectionName: (id: string) => string | undefined;
  /** The grant's integration binding, or null when not provisioned. */
  binding: GrantTargetBinding | null;
  /** Resolve a connection id (OpenWebUI/Eneo) to its operator-facing label. */
  connectionLabel: (id: string) => string | undefined;
};

export function toApiKeyListRow(k: ApiKeyWithScope, opts: ToApiKeyListRowOptions): ApiKeyListRow {
  return {
    id: k.id,
    name: k.name,
    tokenPreview: k.tokenPreview,
    surfaces: k.surfaces,
    capabilities: k.capabilities,
    collections: k.collectionIds.map((id) => ({ id, name: opts.collectionName(id) ?? id })),
    binding: opts.binding
      ? {
          targetType: opts.binding.targetType,
          connectionLabel: opts.connectionLabel(opts.binding.connectionId) ?? "—",
          // The Eneo targetRef is an opaque spaceId uuid — only OpenWebUI's
          // model id is human-meaningful, so suppress the rest.
          ref: opts.binding.targetType === "openwebui" ? opts.binding.targetRef : null,
        }
      : null,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revoked: k.revokedAt !== null,
    origin: k.origin,
    groupLabel: k.groupLabel,
    tags: k.tags.map((t) => ({ key: t.key, label: t.label })),
  };
}
