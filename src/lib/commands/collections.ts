/**
 * Collection commands — the transport-agnostic controller shared by the web
 * server actions (`src/app/actions/collections.ts`) and the management MCP
 * tools. Each command takes already-validated input (the view adapters parse
 * with the shared schema) and owns the RBAC check, audit, and service call.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { CollectionCreate, CollectionUpdate } from "@/lib/schemas/collection";
import {
  createCollectionWithPairedMcp,
  deleteCollectionBySlug,
  listCollections,
  loadCollectionBySlug,
  updateCollection,
} from "@/lib/providers/collections";
import { addResourceTags } from "@/lib/resource-tags";
import { actorFields } from "./audit";

export function listCollectionsCommand(authz: AuthzContext) {
  authz.require("read", "Collection");
  return listCollections();
}

export function createCollectionCommand(authz: AuthzContext, input: CollectionCreate) {
  authz.require("create", "Collection");
  return withAudit(
    {
      action: "admin.collection.create",
      ...actorFields(authz),
      targetType: "collection",
      resolveTargetId: (c) => c.collection.id,
      params: input,
    },
    () => createCollectionWithPairedMcp(input),
  );
}

export function updateCollectionCommand(
  authz: AuthzContext,
  slug: string,
  input: CollectionUpdate,
) {
  authz.require("update", "Collection");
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
export function setCollectionTagsCommand(
  authz: AuthzContext,
  slug: string,
  tags: { key: string; label: string }[],
) {
  authz.require("update", "Collection");
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "collection",
      params: { subtype: "set-tags", slug, tags },
    },
    async () => {
      const collection = await loadCollectionBySlug(slug);
      if (!collection) throw new Error(`collection ${slug} not found`);
      await addResourceTags(
        tags.map((tag) => ({
          resourceType: "collection" as const,
          resourceId: collection.id,
          key: tag.key,
          label: tag.label,
        })),
      );
      return { tagged: tags.length };
    },
  );
}

export function deleteCollectionCommand(authz: AuthzContext, slug: string) {
  authz.require("delete", "Collection");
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
