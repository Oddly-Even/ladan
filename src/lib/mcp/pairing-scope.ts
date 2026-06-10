/**
 * Derive a pairing key's grant scope from the endpoints an integration chose
 * to expose. With no server axis on grants, "expose these endpoints into
 * Eneo/OpenWebUI" no longer scopes the callback key by itself — instead the
 * pairing derives a **collection ceiling** (the collections those endpoints
 * reach today) and any **explicit-only capabilities** (a deliberately exposed
 * management / openwebui-models endpoint implies the matching control-plane
 * capability). Re-derived on every re-pair, so the ceiling tracks the exposed
 * set rather than silently widening to the whole deployment.
 *
 * Note the semantic: the ceiling is a snapshot. A collection added to an
 * embedding model AFTER pairing is not reachable until the next re-pair —
 * the price of not handing integrations an unbounded grant.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, mcpServer } from "@/lib/db/schema";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export type DerivedPairingScope = {
  /**
   * Collection ceiling for the callback key. `undefined` when the exposed set
   * resolves to no collection-bearing endpoint (nothing to anchor on — the key
   * is left unceilinged rather than minted reaching nothing).
   */
  collectionIds: string[] | undefined;
  /** Explicit-only capabilities implied by deliberately exposed control planes. */
  explicitCapabilities: Capability[];
};

/** Every string / string[] parameter value — the collection-slug candidates. */
function parameterSlugCandidates(parameterValues: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const value of Object.values(parameterValues)) {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) for (const el of value) if (typeof el === "string") out.push(el);
  }
  return out;
}

export async function derivePairingScope(serverIds: string[]): Promise<DerivedPairingScope> {
  if (serverIds.length === 0) return { collectionIds: undefined, explicitCapabilities: [] };

  const [servers, collections] = await Promise.all([
    db
      .select({
        id: mcpServer.id,
        kind: mcpServer.kind,
        templateId: mcpServer.templateId,
        embeddingModelId: mcpServer.embeddingModelId,
        parameterValues: mcpServer.parameterValues,
      })
      .from(mcpServer)
      .where(inArray(mcpServer.id, serverIds)),
    db
      .select({
        id: collection.id,
        slug: collection.slug,
        embeddingModelId: collection.embeddingModelId,
      })
      .from(collection),
  ]);

  const idsByModel = new Map<string, string[]>();
  const idBySlug = new Map<string, string>();
  for (const c of collections) {
    idBySlug.set(c.slug, c.id);
    const arr = idsByModel.get(c.embeddingModelId);
    if (arr) arr.push(c.id);
    else idsByModel.set(c.embeddingModelId, [c.id]);
  }

  const collectionIds = new Set<string>();
  const explicit = new Set<Capability>();
  for (const s of servers) {
    if (s.templateId === "management") explicit.add("management");
    if (s.templateId === "openwebui-models") explicit.add("openwebui_admin");
    if (s.kind === "universal" && s.embeddingModelId) {
      for (const id of idsByModel.get(s.embeddingModelId) ?? []) collectionIds.add(id);
    } else if (s.templateId) {
      for (const slug of parameterSlugCandidates(s.parameterValues ?? {})) {
        const id = idBySlug.get(slug);
        if (id) collectionIds.add(id);
      }
    }
  }

  return {
    collectionIds: collectionIds.size > 0 ? [...collectionIds] : undefined,
    explicitCapabilities: [...explicit],
  };
}
