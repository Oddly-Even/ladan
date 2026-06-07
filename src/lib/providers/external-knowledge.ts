/**
 * External-knowledge-provider provisioning — the service behind the
 * `POST /api/collections` (provisioning-bearer path) and
 * `GET /api/collections/{slug}/mcp` routes an external host (e.g. Eneo) drives
 * to create a collection and get back a live, per-collection MCP endpoint.
 *
 * The endpoint itself is the shared **universal** endpoint for the collection's
 * embedding model (`ensureUniversalEndpointForEmbeddingModel`, idempotent), so
 * there is no per-collection endpoint sprawl. Per-collection isolation comes from
 * the **token**, not the endpoint: each provisioned collection gets a dedicated
 * `api_key` scoped to exactly that collection (its `api_key_collection` ceiling).
 * `resolveMcpServerForRequest` clamps retrieval to the key's ceiling, so the
 * bearer handed back only ever searches its own collection through the shared
 * endpoint.
 *
 * The minted key id is recorded on `collection.mcpApiKeyId` so the GET fallback
 * can rotate + re-issue the token (cleartext is never stored).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { createApiKey, rotateApiKey } from "@/lib/auth/api-keys";
import { ensureUniversalEndpointForEmbeddingModel } from "@/lib/mcp/provisioning";
import { slugify } from "@/lib/text/slug";
import type { McpServerPublic } from "@/lib/mcp/mcp-servers";
import { createCollectionWithPairedMcp, loadCollectionBySlug } from "./collections";
import type { CollectionRow } from "./types";

/** The MCP block an external provider needs to register the endpoint. */
export type ExternalKnowledgeMcpBlock = {
  /** Streamable-HTTP MCP endpoint scoped to this collection. */
  endpoint: string;
  /** Per-collection bearer the provider presents to the endpoint. */
  token: string;
};

/** The full provisioning response. */
export type ExternalKnowledgeProvision = {
  id: string;
  slug: string;
  name: string;
  mcp: ExternalKnowledgeMcpBlock;
};

export type ProvisionInput = {
  name: string;
  /** Optional explicit slug; derived from `name` when absent (the usual case). */
  slug?: string;
  /** Optional embedding model; defaults to the deployment default when absent. */
  embeddingModelId?: string;
};

function toMcpBlock(mcpServer: McpServerPublic, token: string): ExternalKnowledgeMcpBlock {
  return { endpoint: mcpServer.mcpEndpoint, token };
}

/** Build the public provisioning shape from its parts. */
function toProvision(
  col: { id: string; slug: string; name: string },
  mcpServer: McpServerPublic,
  token: string,
): ExternalKnowledgeProvision {
  return { id: col.id, slug: col.slug, name: col.name, mcp: toMcpBlock(mcpServer, token) };
}

/**
 * Mint a per-collection retrieval key scoped to exactly this collection +
 * endpoint, record it on the collection row, and return the cleartext token.
 * `apiAccess:false` — the token is for `/mcp/{slug}` calls only, not the REST
 * surface.
 */
async function mintCollectionToken(col: CollectionRow, mcpServerId: string): Promise<string> {
  const key = await createApiKey({
    name: `External knowledge — ${col.name}`,
    scopeKind: "restricted",
    mcpServerIds: [mcpServerId],
    collectionIds: [col.id],
    // `knowledge` = retrieval; `ingest` = durable file ingest into this
    // collection (the `ingest_documents` tool), so the host can add operator-
    // attached files via signed URL. Not `file_workbench` (ephemeral scratch).
    capabilities: ["knowledge", "ingest"],
    apiAccess: false,
  });
  await db.update(collection).set({ mcpApiKeyId: key.id }).where(eq(collection.id, col.id));
  return key.cleartext;
}

/** Derive a slug unique against existing `collection.slug` values. */
async function uniqueCollectionSlug(name: string): Promise<string> {
  const base = slugify(name, "collection");
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? base : `${base.slice(0, 76)}-${i + 1}`;
    const existing = await loadCollectionBySlug(candidate);
    if (!existing) return candidate;
  }
}

/**
 * Provision a collection on behalf of an external knowledge provider: create the
 * collection + its (shared) universal MCP endpoint, mint a per-collection token,
 * and return the wire block. The endpoint is live the instant this returns
 * (the universal endpoint is upserted in `createCollectionWithPairedMcp`).
 */
export async function provisionExternalKnowledgeCollection(
  input: ProvisionInput,
): Promise<ExternalKnowledgeProvision> {
  const slug = input.slug ?? (await uniqueCollectionSlug(input.name));
  const { collection: col, mcpServer } = await createCollectionWithPairedMcp({
    slug,
    name: input.name,
    embeddingModelId: input.embeddingModelId,
    externallyManaged: true,
  });
  const token = await mintCollectionToken(col, mcpServer.id);
  return toProvision(col, mcpServer, token);
}

/**
 * Return the MCP block for an already-provisioned collection — the
 * `GET /api/collections/{slug}/mcp` fallback. Since cleartext is never stored,
 * **rotate** the recorded per-collection key to recover a usable token (GET is
 * only called when the create response wasn't captured, so re-issuing is the
 * correct recovery). Mints a key on demand if the collection has none yet (e.g.
 * an operator-created collection). Returns `null` when the slug is unknown.
 */
export async function getExternalKnowledgeMcpBlock(
  slug: string,
): Promise<ExternalKnowledgeProvision | null> {
  const col = await loadCollectionBySlug(slug);
  if (!col) return null;
  const mcpServer = await ensureUniversalEndpointForEmbeddingModel(col.embeddingModelId, "api_key");

  if (col.mcpApiKeyId) {
    const rotated = await rotateApiKey(col.mcpApiKeyId);
    if (rotated) return toProvision(col, mcpServer, rotated.cleartext);
    // The recorded key was deleted out from under us — mint a fresh one.
  }
  const token = await mintCollectionToken(col, mcpServer.id);
  return toProvision(col, mcpServer, token);
}
