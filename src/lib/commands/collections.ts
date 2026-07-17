/**
 * Collection commands — the transport-agnostic controller shared by the web
 * server actions (`src/app/actions/collections.ts`) and the management MCP
 * tools. Each command takes already-validated input (the view adapters parse
 * with the shared schema) and owns the RBAC check, audit, and service call.
 */
import { withAudit } from "@/lib/audit/audited";
import { type AuthzContext } from "@/lib/auth/authz-context";
import type { CollectionCreate, CollectionUpdate } from "@/lib/schemas/collection";
import {
  createCollectionWithPairedMcp,
  deleteCollectionBySlug,
  listCollections,
  loadCollectionBySlug,
  updateCollection,
} from "@/lib/providers/collections";
import { addResourceTags, replaceResourceTags, type ResourceTagScope } from "@/lib/resource-tags";
import { db } from "@/lib/db/client";
import { assertCollectionNotServiceAttached } from "@/lib/services/ownership";
import { actorFields } from "./audit";

/**
 * Resolve a collection slug to its id, asserting the operator's domain scope
 * may MUTATE it (throws `AuthzError` for a foreign-domain collection). Returns
 * `null` for an unknown slug **without** throwing — the caller decides what a
 * missing collection means (an idempotent delete returns `{ found: false }`; an
 * update lets the service throw not-found). The CASL gate still runs in both
 * cases, so a viewer is denied even on a missing slug. Used by every mutating
 * command, so the single instance guard covers the web action AND the MCP op.
 */
async function requireWritableCollection(
  authz: AuthzContext,
  action: "update" | "delete",
  slug: string,
): Promise<string | null> {
  const collection = await loadCollectionBySlug(slug);
  if (!collection) {
    authz.require(action, "Collection");
    return null;
  }
  authz.require(action, "Collection");
  return collection.id;
}

export function listCollectionsCommand(authz: AuthzContext) {
  authz.require("read", "Collection");
  return listCollections();
}

export async function createCollectionCommand(authz: AuthzContext, input: CollectionCreate) {
  authz.require("create", "Collection");
  return withAudit(
    {
      action: "admin.collection.create",
      ...actorFields(authz),
      targetType: "collection",
      resolveTargetId: (c) => c.collection.id,
      params: input,
    },
    async () => createCollectionWithPairedMcp(input),
  );
}

export async function updateCollectionCommand(
  authz: AuthzContext,
  slug: string,
  input: CollectionUpdate,
) {
  await requireWritableCollection(authz, "update", slug);
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "collection",
      resolveTargetId: (c) => c.id,
      params: input,
    },
    async () => {
      const updated = await updateCollection(slug, input);
      if (!updated) throw new Error(`collection ${slug} not found`);
      return updated;
    },
  );
}

/**
 * Add operator tags to a collection. Add-semantics (the unique index makes a
 * re-apply a no-op), so a bulk "tag these N spaces" never clobbers existing
 * tags. Audited under `admin.collection.update` with a `subtype`, mirroring
 * `setSourceTagsCommand`. `resource_tag` keys on the collection id, so we
 * resolve the slug first.
 */
export async function setCollectionTagsCommand(
  authz: AuthzContext,
  slug: string,
  tags: { key: string; label: string }[],
  scope: ResourceTagScope = "content",
) {
  const collectionId = await requireWritableCollection(authz, "update", slug);
  if (!collectionId) throw new Error(`collection ${slug} not found`);
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "collection",
      targetId: collectionId,
      params: { subtype: "set-tags", slug, scope, tags },
    },
    async () => {
      await addResourceTags(
        tags.map((tag) => ({
          resourceType: "collection" as const,
          resourceId: collectionId,
          key: tag.key,
          label: tag.label,
          scope,
        })),
      );
      return { tagged: tags.length };
    },
  );
}

/**
 * Replace a collection's user CONTENT tags wholesale — the per-resource tag
 * editor ("Add tags" sheet). Unlike {@link setCollectionTagsCommand} (add-only,
 * used by the bulk action), this is the full desired set: tags absent from
 * `tags` are removed. System tags and domain tags are left untouched
 * (`replaceResourceTags` only deletes `kind='user' AND scope='content'`).
 */
export async function setCollectionContentTagsCommand(
  authz: AuthzContext,
  slug: string,
  tags: { key: string; label: string }[],
) {
  const collectionId = await requireWritableCollection(authz, "update", slug);
  if (!collectionId) throw new Error(`collection ${slug} not found`);
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "collection",
      targetId: collectionId,
      params: { subtype: "set-tags", slug, scope: "content", tags },
    },
    async () => {
      await replaceResourceTags(
        "collection",
        collectionId,
        tags.map((tag) => ({ key: tag.key, label: tag.label })),
        db,
        "content",
      );
      return { tagged: tags.length };
    },
  );
}

export async function deleteCollectionCommand(authz: AuthzContext, slug: string) {
  const collectionId = await requireWritableCollection(authz, "delete", slug);
  // A collection that is a service's declared knowledge cannot be deleted —
  // deleting it would hollow out the service's policy behind its back. Detach
  // it from the service(s) first. Runs before the audit row so a blocked
  // attempt is a clean error, and covers the web action, the MCP op, and the
  // bulk delete alike.
  if (collectionId) await assertCollectionNotServiceAttached(collectionId);
  return withAudit(
    {
      action: "admin.collection.delete",
      ...actorFields(authz),
      targetType: "collection",
      resolveTargetId: (r) => r.id,
      params: { slug },
    },
    async () => {
      const id = await deleteCollectionBySlug(slug);
      return { found: id !== null, id };
    },
  );
}
