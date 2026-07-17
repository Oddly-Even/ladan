import type { ApiKeyWithScope } from "@/lib/auth/api-keys";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import {
  toApiKeyPanelRow,
  type ApiKeyPanelDestination,
  type ApiKeyPanelRow,
} from "./api-key-panel-row";

/**
 * Server-side row assembly for the Åtkomster panel: one batched
 * `grant_target_binding` query resolves each grant's destination (integration
 * target with a readable label, completion-endpoint chat, or headless) and one
 * batched `service_channel` query resolves the owning service. Kept out of
 * `api-key-panel-row.ts` because that module is imported by the client panel
 * and must stay db-free.
 */
export async function toApiKeyPanelRows(
  rows: (ApiKeyWithScope & { groupKey: string | null; groupSize: number })[],
): Promise<ApiKeyPanelRow[]> {
  const [bindings, serviceMap] = await Promise.all([
    findBindingsForGrants(rows.map((r) => r.id)),
    mapServicesByGrantIds(rows.map((r) => r.id)),
  ]);
  const bindingByGrant = new Map(bindings.map((b) => [b.apiKeyId, b]));
  return rows.map((row) => {
    const binding = bindingByGrant.get(row.id);
    let destination: ApiKeyPanelDestination = null;
    if (binding) {
      // Eneo records the space name in targetMeta (targetRef is a UUID);
      // OpenWebUI's targetRef is the model id, which is already readable.
      destination = {
        type: binding.targetType as "openwebui" | "eneo",
        label:
          binding.targetType === "eneo"
            ? (binding.targetMeta?.spaceName ?? binding.targetRef)
            : binding.targetRef,
      };
    } else if (row.surfaces.includes("chat")) {
      destination = { type: "chat" };
    }
    const owner = serviceMap.get(row.id);
    return toApiKeyPanelRow(
      row,
      destination,
      owner ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived } : null,
    );
  });
}
