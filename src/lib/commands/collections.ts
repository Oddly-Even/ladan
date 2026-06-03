/**
 * Collection commands — the transport-agnostic controller shared by the web
 * server actions (`src/app/actions/collections.ts`) and the management MCP
 * tools. Each command takes already-validated input (the view adapters parse
 * with the shared schema) and owns the RBAC check, audit, and service call.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { CollectionCreateWithMcp, CollectionUpdate } from "@/lib/schemas/collection";
import {
  createCollectionWithOptionalMcp,
  deleteCollectionBySlug,
  listCollections,
  updateCollection,
} from "@/lib/providers/collections";
import { actorFields } from "./audit";

export function listCollectionsCommand(authz: AuthzContext) {
  authz.require("read", "Collection");
  return listCollections();
}

export function createCollectionCommand(authz: AuthzContext, input: CollectionCreateWithMcp) {
  authz.require("create", "Collection");
  return withAudit(
    {
      action: "admin.collection.create",
      ...actorFields(authz),
      targetType: "collection",
      resolveTargetId: (c) => c.collection.id,
      params: input,
    },
    () => createCollectionWithOptionalMcp(input),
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
