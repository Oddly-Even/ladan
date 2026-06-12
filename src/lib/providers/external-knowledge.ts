/**
 * External-knowledge-provider provisioning — the service behind the
 * `POST /api/collections` (provisioning-bearer path) and
 * `GET /api/collections/{slug}/mcp` routes an external host (e.g. Eneo) drives
 * to create a collection and get back a live, per-collection MCP endpoint.
 *
 * The endpoint is the collection's **paired knowledge endpoint**
 * (`ensurePairedKnowledgeEndpoint`, minted with the collection and recorded on
 * `collection.paired_mcp_server_id`). Isolation is belt-and-braces: the
 * endpoint is scoped to exactly this collection, AND the minted token is a
 * dedicated `api_key` ceilinged to it (`api_key_collection`), which
 * `resolveMcpServerForRequest` clamps retrieval to.
 *
 * The minted grant id is recorded on `collection.provisionedGrantId` — an
 * ordinary, Access-page-visible grant — so the GET fallback can rotate +
 * re-issue the token (cleartext is never stored).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { createApiKey, rotateApiKey, setApiKeyGrouping } from "@/lib/auth/api-keys";
import { replaceResourceTags } from "@/lib/resource-tags";
import { ensurePairedKnowledgeEndpoint } from "@/lib/mcp/provisioning";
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
  /**
   * Optional grouping bucket for the minted grant (the provider's parent object,
   * e.g. an Eneo assistant/space). Surfaces in the operator grant list.
   */
  group?: string;
  /** Optional freeform tags (labels) for the minted grant. */
  tags?: string[];
  /**
   * Navigation origin recorded on the minted grant. Defaults to
   * `"external-knowledge"` so the shared provider stays vendor-neutral; a named
   * provider (e.g. Eneo) passes its own constant.
   */
  origin?: string;
  /** End-user-facing audience metadata, stored on the minted collection. */
  audienceDescription?: string;
  exampleQuestions?: string[];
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
 * Mint a per-collection retrieval key scoped to exactly this collection,
 * record it on the collection row, and return the cleartext token. Surfaces
 * `["mcp"]` — the token is for `/mcp/{slug}` calls only, not the REST surface.
 */
type GrantGrouping = { group?: string; tags?: string[]; origin?: string };

async function mintCollectionToken(col: CollectionRow, grouping?: GrantGrouping): Promise<string> {
  const key = await createApiKey({
    name: `External knowledge — ${col.name}`,
    surfaces: ["mcp"],
    collectionIds: [col.id],
    // `knowledge` = retrieval; `ingest` = durable file ingest into this
    // collection (the `ingest_documents` tool), so the host can add operator-
    // attached files via signed URL. Not `file_workbench` (ephemeral scratch).
    capabilities: ["knowledge", "ingest"],
    origin: grouping?.origin ?? "external-knowledge",
    groupLabel: grouping?.group,
    tags: grouping?.tags?.map((t) => ({ key: slugify(t, "tag"), label: t })),
  });
  await db.update(collection).set({ provisionedGrantId: key.id }).where(eq(collection.id, col.id));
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
 * collection + its paired knowledge MCP endpoint, mint a per-collection token,
 * and return the wire block. The endpoint is live the instant this returns
 * (minted in the same transaction by `createCollectionWithPairedMcp`).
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
    audienceDescription: input.audienceDescription,
    exampleQuestions: input.exampleQuestions,
  });
  const token = await mintCollectionToken(col, {
    group: input.group,
    tags: input.tags,
    origin: input.origin,
  });
  return toProvision(col, mcpServer, token);
}

/**
 * Re-group / re-tag the grant of an already-provisioned collection (the
 * `PATCH /api/collections/{slug}/mcp` path). The provisioning bearer can only
 * set grouping at create time otherwise; this lets the provider move a grant to
 * a new bucket or change its tags without re-minting. Returns the collection
 * `id`/`slug`, or `null` when the slug is unknown or has no minted grant.
 */
export async function regroupProvisionedCollectionGrant(
  slug: string,
  input: { group?: string | null; tags?: string[] },
): Promise<{ id: string; slug: string } | null> {
  const col = await loadCollectionBySlug(slug);
  if (!col?.provisionedGrantId) return null;
  if (input.group !== undefined) {
    await setApiKeyGrouping(col.provisionedGrantId, { groupLabel: input.group });
  }
  if (input.tags !== undefined) {
    await replaceResourceTags(
      "api_key",
      col.provisionedGrantId,
      input.tags.map((t) => ({ key: slugify(t, "tag"), label: t })),
    );
  }
  return { id: col.id, slug: col.slug };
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
  // Re-ensure covers an operator having deleted the paired endpoint by hand.
  const mcpServer = await ensurePairedKnowledgeEndpoint(col);

  if (col.provisionedGrantId) {
    const rotated = await rotateApiKey(col.provisionedGrantId);
    if (rotated) return toProvision(col, mcpServer, rotated.cleartext);
    // The recorded key was deleted out from under us — mint a fresh one.
  }
  const token = await mintCollectionToken(col);
  return toProvision(col, mcpServer, token);
}
