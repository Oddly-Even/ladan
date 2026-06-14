/**
 * Collection commands — the transport-agnostic controller shared by the web
 * server actions (`src/app/actions/collections.ts`) and the management MCP
 * tools. Each command takes already-validated input (the view adapters parse
 * with the shared schema) and owns the RBAC check, audit, and service call.
 */
import { withAudit } from "@/lib/audit/audited";
import { AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { deriveDomainLabel, isDomainKey, normalizeDomainKey } from "@/lib/auth/domain-scope";
import type {
  CollectionCreate,
  CollectionDomains,
  CollectionUpdate,
} from "@/lib/schemas/collection";
import {
  createCollectionWithPairedMcp,
  deleteCollectionBySlug,
  listCollections,
  loadCollectionBySlug,
  updateCollection,
} from "@/lib/providers/collections";
import { addResourceTags, setCollectionDomainTags } from "@/lib/resource-tags";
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
  authz.requireOn(action, "Collection", [collection.id]);
  return collection.id;
}

export function listCollectionsCommand(authz: AuthzContext) {
  authz.require("read", "Collection");
  return listCollections(authz.scope);
}

export async function createCollectionCommand(authz: AuthzContext, input: CollectionCreate) {
  authz.require("create", "Collection");
  const { domainKey: rawDomainKey, ...createInput } = input;
  // An admin may optionally file the collection under any domain (delegation);
  // a scoped operator MUST file it under one of their own (else they would
  // create a collection they cannot see or edit). The key is normalised to the
  // `dept:*` namespace so a freehand `hr` and a picked `dept:hr` coincide.
  const domainKey = normalizeDomainKey(rawDomainKey);
  if (!authz.scope.unscoped) {
    if (!domainKey || !authz.scope.ownedDomainKeys.includes(domainKey)) {
      throw new AuthzError(
        "create",
        "Collection",
        "a scoped operator must create the collection in one of their own domains",
      );
    }
  }
  return withAudit(
    {
      action: "admin.collection.create",
      ...actorFields(authz),
      targetType: "collection",
      resolveTargetId: (c) => c.collection.id,
      params: input,
    },
    async () => {
      const created = await createCollectionWithPairedMcp(createInput);
      if (domainKey) {
        await addResourceTags([
          {
            resourceType: "collection" as const,
            resourceId: created.collection.id,
            key: domainKey,
            label: deriveDomainLabel(domainKey),
          },
        ]);
      }
      return created;
    },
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
) {
  // Domains (`dept:*`) are org structure, managed only via
  // `setCollectionDomainsCommand` — stop a scoped operator from co-filing their
  // collection into a foreign domain through the generic tag editor.
  if (tags.some((t) => isDomainKey(t.key))) {
    throw new AuthzError(
      "update",
      "Collection",
      "domain tags (dept:*) are managed via set_collection_domains, not generic tags",
    );
  }
  const collectionId = await requireWritableCollection(authz, "update", slug);
  if (!collectionId) throw new Error(`collection ${slug} not found`);
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "collection",
      targetId: collectionId,
      params: { subtype: "set-tags", slug, tags },
    },
    async () => {
      await addResourceTags(
        tags.map((tag) => ({
          resourceType: "collection" as const,
          resourceId: collectionId,
          key: tag.key,
          label: tag.label,
        })),
      );
      return { tagged: tags.length };
    },
  );
}

/**
 * Replace the operator domains (`dept:*` tags) a collection belongs to —
 * backfill an untagged collection, transfer it between domains, or co-file it
 * in several. **Admin-only**: assigning org structure is a delegation act, so a
 * scoped operator (who can only ever reach their own domains) cannot reassign a
 * collection's domains. Empty `domainKeys` clears all domains (shared).
 */
export async function setCollectionDomainsCommand(
  authz: AuthzContext,
  slug: string,
  input: CollectionDomains,
) {
  authz.require("update", "Collection");
  if (!authz.scope.unscoped) {
    throw new AuthzError(
      "update",
      "Collection",
      "assigning collection domains is an admin operation",
    );
  }
  const collection = await loadCollectionBySlug(slug);
  if (!collection) throw new Error(`collection ${slug} not found`);
  const domainKeys = [
    ...new Set(input.domainKeys.map((k) => normalizeDomainKey(k)).filter((k): k is string => !!k)),
  ];
  return withAudit(
    {
      action: "admin.collection.update",
      ...actorFields(authz),
      targetType: "collection",
      targetId: collection.id,
      params: { subtype: "set-domains", slug, domainKeys },
    },
    async () => {
      await setCollectionDomainTags(
        collection.id,
        domainKeys.map((key) => ({ key, label: deriveDomainLabel(key) })),
      );
      return { domains: domainKeys };
    },
  );
}

export async function deleteCollectionCommand(authz: AuthzContext, slug: string) {
  await requireWritableCollection(authz, "delete", slug);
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
