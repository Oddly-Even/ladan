/**
 * Collection fixtures for the runtime generation.
 *
 * `seedCollectionWithChannel` is the CANONICAL fixture: collection + service +
 * published direct-MCP channel, matching what the product actually serves
 * (`/mcp/runtime/{channelRef}`, tools derived from the channel grant's
 * ceiling). Store-level writes only — no publish gates, so an empty corpus is
 * fine for fixtures. Tests that only need a corpus call `createCollection`
 * directly.
 */
import {
  createCollection,
  type CollectionPublic,
  type CreateCollectionInput,
} from "@/lib/providers/collections";
import { createApiKey, type ApiKeyWithCleartext } from "@/lib/auth/api-keys";
import {
  attachServiceChannel,
  attachServiceCollection,
  createService,
  type ServiceRow,
} from "@/lib/services/store";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export type SeededChannel = {
  collection: CollectionPublic;
  service: ServiceRow;
  /** The channel's grant, cleartext included — the bearer for the runtime URL. */
  grant: ApiKeyWithCleartext;
  channel: Awaited<ReturnType<typeof attachServiceChannel>>;
};

/**
 * A COLLECTION-LESS service channel — the runtime generation's file-workbench
 * / audio shape: the channel grant carries an explicit EMPTY ceiling (reaches
 * no corpus) and the session tools materialize from the deployment-default
 * models alone. Returns a `{ id, slug }` surface stand-in whose id is the
 * `service_channel.id` (the real surface identity for storage keys and
 * `performMcpUpload`'s runtime branch).
 */
export async function seedWorkbenchChannel(
  slug: string,
  opts?: {
    capabilities?: Capability[];
    credentialMode?: "api_key" | "enterprise_oauth" | "none";
  },
): Promise<{
  surface: { id: string; slug: string };
  service: ServiceRow;
  grant: ApiKeyWithCleartext;
  channel: Awaited<ReturnType<typeof attachServiceChannel>>;
}> {
  const service = await createService({ slug, name: `Workbench ${slug}` });
  const grant = await createApiKey({
    name: `${slug} kanal`,
    surfaces: ["mcp"],
    collectionIds: [],
    ...(opts?.capabilities ? { capabilities: opts.capabilities } : {}),
  });
  const channel = await attachServiceChannel(service.id, grant.id, slug, "direct_mcp", {
    ...(opts?.credentialMode ? { credentialMode: opts.credentialMode } : {}),
  });
  return { surface: { id: channel.id, slug: service.slug }, service, grant, channel };
}

/**
 * Collection + service + attached direct-MCP channel — the fixture matching
 * the runtime generation. The channel grant's ceiling is exactly the one
 * collection; `capabilities` defaults to the all-implicit `null` scope (the
 * most permissive fixture, mirroring `mintGlobalApiKey`).
 */
export async function seedCollectionWithChannel(
  input: CreateCollectionInput,
  opts?: {
    capabilities?: Capability[];
    credentialMode?: "api_key" | "enterprise_oauth" | "none";
  },
): Promise<SeededChannel> {
  const collection = await createCollection(input);
  // Suffix with the collection id so the fixture never collides on
  // `service_slug_unique`, even when a test's TRUNCATE list resets
  // collections but not services.
  const service = await createService({
    slug: `svc-${collection.slug}-${collection.id.slice(0, 8)}`.slice(0, 80),
    name: collection.name,
  });
  await attachServiceCollection(service.id, collection.id);
  const grant = await createApiKey({
    name: `${collection.name} kanal`,
    surfaces: ["mcp"],
    collectionIds: [collection.id],
    ...(opts?.capabilities ? { capabilities: opts.capabilities } : {}),
  });
  const channel = await attachServiceChannel(service.id, grant.id, collection.name, "direct_mcp", {
    ...(opts?.credentialMode ? { credentialMode: opts.credentialMode } : {}),
  });
  return { collection, service, grant, channel };
}
