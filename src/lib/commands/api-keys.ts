/**
 * API-key (Access grant) commands — shared controller for
 * `src/app/actions/api-keys.ts` and the management MCP tools. The schemas are
 * flat objects, so the management tool's wire `inputSchema` is simply
 * `Schema.shape` — one validator for both adapters.
 */
import { z } from "@/lib/openapi/zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  assertCollectionsExist,
  createApiKey,
  deleteApiKey,
  duplicateApiKey,
  getApiKeyDataSources,
  listApiKeys,
  loadApiKeyWithScope,
  revokeApiKey,
  rotateApiKey,
  setApiKeyDataSources,
  setApiKeyGrouping,
  setApiKeyScope,
  updateApiKey,
} from "@/lib/auth/api-keys";
import { replaceResourceTags } from "@/lib/resource-tags";
import { slugify } from "@/lib/text/slug";
import {
  CAPABILITIES,
  isExplicitOnlyCapability,
  unsatisfiedCapabilityDependencies,
  type Capability,
} from "@/lib/mcp/tools/capabilities";
import { OPERATOR_GRANT_SURFACES, type ApiKeySurface } from "@/lib/auth/surfaces";
import { assertGrantNotServiceOwned } from "@/lib/services/ownership";
import { ServiceCommandError } from "@/lib/services/errors";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import { actorFields } from "./audit";

const NameSchema = z.string().min(1).max(120);

/**
 * Grouping/tagging axes shared by create + the dedicated set commands. `origin`
 * is the navigation source (defaults to `manual` at the service layer when
 * omitted); `groupLabel` is the single collapsible bucket; `tags` are freeform
 * labels (the command derives each `resource_tag.key` via `slugify`).
 */
const OriginField = z
  .string()
  .min(1)
  .max(120)
  .optional()
  .describe("Navigation origin for this grant (who minted it). Omit for 'manual'.");
const GroupLabelField = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("Grouping bucket (parent object) for the grant list. Omit for Ungrouped.");
const TagsField = z
  .array(z.string().min(1).max(60))
  .max(50)
  .optional()
  .describe("Freeform tag labels to attach to the grant.");

/** Map create/set tag labels to `resource_tag` (key,label) pairs. */
function toTagPairs(labels: string[]): { key: string; label: string }[] {
  return labels.map((label) => ({ key: slugify(label, "tag"), label }));
}

/**
 * The two caller-scope axes (collections + capabilities), shared by create and
 * set-scope. Both narrow only: omit `collections` for "all collections", omit
 * `capabilities` for "all retrieval capabilities".
 */
const CollectionsField = z
  .array(z.string().uuid())
  .optional()
  .describe(
    "Collection-id ceiling. Omit for all collections; otherwise the key's retrieval is clamped to exactly these. An EMPTY array is an explicit empty ceiling (reaches no collection at all), not 'all'.",
  );
const CapabilitiesField = z
  .array(z.enum(CAPABILITIES))
  .min(1)
  .optional()
  .superRefine((caps, ctx) => {
    // Dependent bundles (CAPABILITY_REQUIRES, ANY-OF) must travel with a
    // prerequisite — e.g. `introspection` without any retrieval bundle would
    // grant tools that trace/price retrieval the key can't perform.
    if (!caps) return;
    for (const violation of unsatisfiedCapabilityDependencies(caps)) {
      ctx.addIssue({
        code: "custom",
        message: `${violation.capability} requires at least one of: ${violation.requiresAnyOf.join(", ")}`,
      });
    }
  })
  .describe(
    "Capability-bundle ceiling (knowledge, deep_retrieve, overview, file_workbench, feeds, eservices, introspection). Omit for all retrieval capabilities. file_workbench is all-or-nothing (includes upload, Q&A, summarize, tables, audio). introspection (get_lineage, estimate_cost) requires at least one retrieval bundle (knowledge, deep_retrieve, overview, or deep_research). 'management' and 'openwebui_admin' are explicit-only privileged control planes: omitting never grants them, and only a caller that itself carries them may mint them.",
  );
/**
 * End-user (subject) ABAC bindings — the second auth axis on top of the grant
 * scope. Optional: a grant with no bindings exposes its full ceiling to every
 * authorized end-user. Bindings narrow the ceiling per verified-identity claim
 * on `oauth`-mode endpoints (the grant is set as `mcp_server.grant_id`). See
 * `src/lib/auth/identity/bindings.ts`.
 */
const BindingsField = z
  .array(
    z.object({
      claimType: z.enum(["role", "group"]),
      claimValue: z.string().min(1).max(200),
      tagKey: z.string().min(1).max(120),
    }),
  )
  .max(200)
  .optional()
  .describe("ABAC bindings: map an end-user role/group claim to a collection tag key.");

const UnmappedUserAccessField = z
  .enum(["none", "ceiling"])
  .optional()
  .describe(
    "What an end-user matching no ABAC binding gets when bindings exist: 'none' (no collections) or 'ceiling' (the grant's full ceiling). Omit for 'none'.",
  );

/**
 * Where the grant's bearer is valid. `chat` is internal-only (minted by the
 * service) and never settable here.
 */
const SurfacesField = z
  .array(z.enum(OPERATOR_GRANT_SURFACES))
  .min(1)
  .describe(
    "Where the bearer is valid: 'mcp' (the /mcp endpoints + their OpenAPI projection), 'rest' (upload staging + push data sources).",
  );

/** Content-tag slice of the knowledge axis (avgränsning). */
const KnowledgeTagsField = z
  .array(
    z
      .string()
      .min(1)
      .max(60)
      .regex(/^[a-z0-9][a-z0-9-]*$/),
  )
  .max(16)
  .nullable()
  .optional()
  .describe(
    "Restrict the grant's retrieval to content carrying ANY of these vocabulary tag keys (matched on the document or its owning source). Null/omitted/empty = no slice (the whole reachable corpus). Callers of the grant's tools can only narrow further, never widen.",
  );

const ApiKeyCreateObject = z.object({
  name: NameSchema,
  surfaces: SurfacesField.optional().describe(
    "Where the bearer is valid. Omit for ['mcp','rest'].",
  ),
  collections: CollectionsField,
  capabilities: CapabilitiesField,
  knowledgeTags: KnowledgeTagsField,
  origin: OriginField,
  groupLabel: GroupLabelField,
  tags: TagsField,
  bindings: BindingsField,
  unmappedUserAccess: UnmappedUserAccessField,
});
export const ApiKeyCreateSchema = ApiKeyCreateObject;
export type ApiKeyCreateInput = z.infer<typeof ApiKeyCreateSchema>;

/** Flat wire shape for the management tool (the refined schema is the validator). */
export const ApiKeyCreateWireShape = ApiKeyCreateObject.shape;

/** Set a grant's grouping axis (origin and/or group bucket). */
export const ApiKeyGroupingSchema = z.object({
  origin: OriginField,
  groupLabel: z
    .string()
    .min(1)
    .max(200)
    .nullable()
    .optional()
    .describe(
      "Grouping bucket. Pass null to move the grant to Ungrouped; omit to leave unchanged.",
    ),
});
export const ApiKeyGroupingShape = ApiKeyGroupingSchema.shape;
export type ApiKeyGroupingInput = z.infer<typeof ApiKeyGroupingSchema>;

/** Replace a grant's freeform tags wholesale. */
export const ApiKeyTagsSchema = z.object({
  tags: z
    .array(z.string().min(1).max(60))
    .max(50)
    .describe("The full set of tag labels (replaces existing)."),
});
export const ApiKeyTagsShape = ApiKeyTagsSchema.shape;
export type ApiKeyTagsInput = z.infer<typeof ApiKeyTagsSchema>;

export const ApiKeyUpdateSchema = z.object({ name: NameSchema.optional() });
export const ApiKeyUpdateShape = ApiKeyUpdateSchema.shape;
export type ApiKeyUpdateInput = z.infer<typeof ApiKeyUpdateSchema>;

/** Duplicate a grant: clone its config into a new grant with its own token. */
export const ApiKeyDuplicateSchema = z.object({
  apiKeyId: z.uuid().describe("The grant to duplicate."),
  name: NameSchema.optional().describe("Name for the copy. Omit for '<source name> (copy)'."),
});
export const ApiKeyDuplicateShape = ApiKeyDuplicateSchema.shape;
export type ApiKeyDuplicateInput = z.infer<typeof ApiKeyDuplicateSchema>;

const ApiKeyScopeObject = z.object({
  surfaces: SurfacesField,
  collections: CollectionsField,
  capabilities: CapabilitiesField,
  knowledgeTags: KnowledgeTagsField,
  bindings: BindingsField,
  unmappedUserAccess: UnmappedUserAccessField,
});
export const ApiKeyScopeSchema = ApiKeyScopeObject;
export type ApiKeyScopeInput = z.infer<typeof ApiKeyScopeSchema>;

export const ApiKeyScopeWireShape = ApiKeyScopeObject.shape;

/**
 * The end-user (ABAC) plane alone — bindings + unmapped-user fallback. Split
 * from the scope command so it stays editable on SERVICE-OWNED grants: the
 * service is authoritative for collections/capabilities/surfaces, but mapping
 * verified end-user claims onto that ceiling is advanced access
 * administration, not service policy.
 */
const ApiKeyAccessMappingObject = z.object({
  bindings: BindingsField,
  unmappedUserAccess: UnmappedUserAccessField,
});
export const ApiKeyAccessMappingSchema = ApiKeyAccessMappingObject;
export type ApiKeyAccessMappingInput = z.infer<typeof ApiKeyAccessMappingSchema>;
export const ApiKeyAccessMappingShape = ApiKeyAccessMappingObject.shape;

/** Add collections to a grant's ceiling (union with its existing scope). */
export const AddApiKeyCollectionsSchema = z.object({
  collections: z
    .array(z.uuid())
    .min(1)
    .describe(
      "Collection ids to add to the grant's ceiling. Unioned with the grant's existing collections; if the grant is currently unrestricted it stays unrestricted (it already reaches them).",
    ),
});
export const AddApiKeyCollectionsShape = AddApiKeyCollectionsSchema.shape;
export type AddApiKeyCollectionsInput = z.infer<typeof AddApiKeyCollectionsSchema>;

/**
 * Creator-ceiling attenuation ("Anna can't grant salaries"): when the *calling*
 * credential is itself an api-key, a newly minted/edited child scope must be
 * ⊆ the caller's own grant on EVERY axis — surfaces, collections, capabilities,
 * the content-tag slice, and the push-source set. Operators (UI) are
 * unrestricted. This is the server-side gate behind the UI's picker narrowing —
 * defense-in-depth so a scoped key can never mint a broader one (which would be
 * a privilege-escalation hole).
 *
 * The authority floor is deliberately NOT an axis here. It is a Biba integrity
 * level rather than a reach ceiling, so it attenuates in the opposite direction
 * (a delegated caller may raise a floor, never lower it), and it is service
 * policy — it lives on `service_runtime_policy`, not on the grant. The check
 * belongs with the command that writes it.
 */
export async function assertWithinCallerCeiling(
  authz: AuthzContext,
  child: {
    collections?: string[] | null;
    capabilities?: Capability[];
    surfaces?: ApiKeySurface[];
    knowledgeTags?: string[] | null;
    dataSources?: string[];
  },
): Promise<void> {
  if (authz.actorKind !== "api-key" || !authz.actorRef) return;
  const parent = await loadApiKeyWithScope(authz.actorRef);
  if (!parent) throw new Error("minting api key not found");
  // Surfaces: the child's set must be ⊆ the parent's (an mcp-only key can't
  // mint a rest-capable one). The default (omitted) child set is mcp+rest.
  const childSurfaces = child.surfaces ?? ["mcp", "rest"];
  const parentSurfaces = new Set(parent.surfaces);
  const outsideSurfaces = childSurfaces.filter((surface) => !parentSurfaces.has(surface));
  if (outsideSurfaces.length > 0) {
    throw new Error(`surface(s) outside the minting key's grant: ${outsideSurfaces.join(", ")}`);
  }
  if (parent.collectionIds !== null) {
    // The parent has an explicit ceiling (possibly empty). A child that asks
    // for unrestricted collections always exceeds it.
    const childCols = child.collections;
    if (childCols === null || childCols === undefined) {
      throw new Error(
        "a collection-scoped api key cannot mint a key with unrestricted collections",
      );
    }
    const allowed = new Set(parent.collectionIds);
    const outside = childCols.filter((id) => !allowed.has(id));
    if (outside.length > 0) {
      throw new Error(`collection(s) outside the minting key's ceiling: ${outside.join(", ")}`);
    }
  }
  if (parent.capabilities !== null) {
    const childCaps = child.capabilities ?? [];
    if (childCaps.length === 0) {
      throw new Error(
        "a capability-scoped api key cannot mint a key with unrestricted capabilities",
      );
    }
    const allowed = new Set(parent.capabilities);
    const outside = childCaps.filter((c) => !allowed.has(c));
    if (outside.length > 0) {
      throw new Error(`capabilit(ies) outside the minting key's ceiling: ${outside.join(", ")}`);
    }
  } else {
    // A `null` parent scope means "all implicit capabilities" — it never
    // confers the explicit-only control planes, so a key can't escalate by
    // minting a management-capable child it couldn't use itself.
    const explicit = (child.capabilities ?? []).filter(isExplicitOnlyCapability);
    if (explicit.length > 0) {
      throw new Error(
        `explicit-only capabilit(ies) not carried by the minting key: ${explicit.join(", ")}`,
      );
    }
  }
  if (parent.knowledgeTags !== null && parent.knowledgeTags.length > 0) {
    // The parent is sliced to a tag set, so the child must be sliced too and
    // within it. Dropping the slice (null/empty) would reach the parent's whole
    // corpus — a widening, exactly like unrestricted collections.
    const childTags = child.knowledgeTags;
    if (childTags === null || childTags === undefined || childTags.length === 0) {
      throw new Error("a tag-sliced api key cannot mint a key without a content-tag slice");
    }
    const allowed = new Set(parent.knowledgeTags);
    const outside = childTags.filter((key) => !allowed.has(key));
    if (outside.length > 0) {
      throw new Error(`content tag(s) outside the minting key's slice: ${outside.join(", ")}`);
    }
  }
  if (child.dataSources !== undefined) {
    // Push-source axis: when the minting key is itself source-clamped (rows
    // present), the child's set must be a non-empty subset — an empty set means
    // "every push source", which would widen past the parent.
    const parentSources = await getApiKeyDataSources(authz.actorRef);
    if (parentSources.length > 0) {
      if (child.dataSources.length === 0) {
        throw new Error("a source-clamped api key cannot grant unrestricted push-source access");
      }
      const allowed = new Set(parentSources);
      const outside = child.dataSources.filter((dsId) => !allowed.has(dsId));
      if (outside.length > 0) {
        throw new Error(`data source(s) outside the minting key's ceiling: ${outside.join(", ")}`);
      }
    }
  }
}

export function listApiKeysCommand(authz: AuthzContext) {
  authz.require("manage", "ApiKey");
  return listApiKeys();
}

export function loadApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return loadApiKeyWithScope(id);
}

export function createApiKeyCommand(authz: AuthzContext, input: ApiKeyCreateInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.create",
      ...actorFields(authz),
      targetType: "api_key",
      resolveTargetId: (k) => k.id,
      params: {
        name: input.name,
        surfaces: input.surfaces ?? ["mcp", "rest"],
        ...(input.collections ? { collections: input.collections } : {}),
        ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        ...(input.knowledgeTags?.length ? { knowledgeTags: input.knowledgeTags } : {}),
        ...(input.origin ? { origin: input.origin } : {}),
        ...(input.groupLabel ? { groupLabel: input.groupLabel } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.bindings ? { bindings: input.bindings } : {}),
        ...(input.unmappedUserAccess ? { unmappedUserAccess: input.unmappedUserAccess } : {}),
      },
    },
    async () => {
      await assertCollectionsExist(input.collections ?? []);
      await assertWithinCallerCeiling(authz, {
        collections: input.collections,
        capabilities: input.capabilities,
        surfaces: input.surfaces,
        knowledgeTags: input.knowledgeTags,
      });
      return createApiKey({
        name: input.name,
        surfaces: input.surfaces,
        collectionIds: input.collections,
        capabilities: input.capabilities,
        knowledgeTags: input.knowledgeTags ?? null,
        origin: input.origin,
        groupLabel: input.groupLabel ?? null,
        tags: input.tags ? toTagPairs(input.tags) : undefined,
        bindings: input.bindings,
        unmappedUserAccess: input.unmappedUserAccess,
      });
    },
  );
}

/**
 * Duplicate a grant: clone its config into a NEW grant with its own fresh token,
 * so a new consumer/destination gets the same access without rotating (and
 * breaking) the source's existing holders. The clone is unprovisioned and linked
 * back to the source (`derivedFromApiKeyId`). The copied scope is ceiling-checked
 * against the caller, exactly like create.
 */
export function duplicateApiKeyCommand(authz: AuthzContext, input: ApiKeyDuplicateInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.duplicate",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: input.apiKeyId,
      params: { duplicatedFrom: input.apiKeyId, ...(input.name ? { name: input.name } : {}) },
    },
    async () => {
      const src = await loadApiKeyWithScope(input.apiKeyId);
      if (!src) throw new Error(`api_key ${input.apiKeyId} not found`);
      // The clone carries the source's scope, so it must clear the caller ceiling
      // too (no-op for operators; enforced for api-key callers).
      await assertWithinCallerCeiling(authz, {
        collections: src.collectionIds,
        capabilities: src.capabilities ?? undefined,
        surfaces: src.surfaces,
        knowledgeTags: src.knowledgeTags,
      });
      const created = await duplicateApiKey(input.apiKeyId, { name: input.name });
      if (!created) throw new Error(`api_key ${input.apiKeyId} not found`);
      return created;
    },
  );
}

export function setApiKeyGroupingCommand(
  authz: AuthzContext,
  id: string,
  input: ApiKeyGroupingInput,
) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.set_grouping",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await setApiKeyGrouping(id, input);
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}

export function setApiKeyTagsCommand(authz: AuthzContext, id: string, input: ApiKeyTagsInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.set_tags",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      const existing = await loadApiKeyWithScope(id);
      if (!existing) throw new Error(`api_key ${id} not found`);
      await replaceResourceTags("api_key", id, toTagPairs(input.tags));
      return { id, tags: input.tags };
    },
  );
}

export function updateApiKeyCommand(authz: AuthzContext, id: string, input: ApiKeyUpdateInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.update",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await updateApiKey(id, input);
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}

export function setApiKeyScopeCommand(authz: AuthzContext, id: string, input: ApiKeyScopeInput) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.set_scope",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      // A service channel's scope is the service's declaration — edit it there.
      await assertGrantNotServiceOwned(id);
      await assertCollectionsExist(input.collections ?? []);
      await assertWithinCallerCeiling(authz, {
        collections: input.collections,
        capabilities: input.capabilities,
        surfaces: input.surfaces,
        knowledgeTags: input.knowledgeTags,
      });
      const updated = await setApiKeyScope(id, {
        surfaces: input.surfaces,
        // Both axes are a full replace from the UI/MCP caller — pass through
        // even when absent so clearing a scope works (omitted collections ⇒
        // unrestricted; `null` capabilities ⇒ all capabilities). An operator
        // clearing the picker means "every collection", so absent maps to
        // `null`, never to the explicit empty ceiling: that shape belongs to
        // the service publish path, which passes `[]` deliberately.
        collectionIds: input.collections ?? null,
        capabilities: input.capabilities ?? null,
        // The tag slice follows the same full-replace rule: a cleared picker
        // means "no slice", so absent maps to null.
        knowledgeTags: input.knowledgeTags ?? null,
        // End-user plane: full replace when present. Editor always sends bindings
        // so clearing them works; omit leaves them untouched.
        bindings: input.bindings,
        unmappedUserAccess: input.unmappedUserAccess,
      });
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}

/**
 * Add collections to a grant's ceiling without disturbing the rest of its scope —
 * a UNION, unlike the full-replace `setApiKeyScopeCommand`. Used by the goal
 * funnel when an operator builds a new space *for* an existing grant: that grant
 * is already wired to its client, so we widen its reach rather than mint a new
 * one. A currently unrestricted grant (no collection rows) already reaches the
 * new space, so this is a no-op that leaves it unrestricted.
 */
export function addApiKeyCollectionsCommand(
  authz: AuthzContext,
  id: string,
  input: AddApiKeyCollectionsInput,
) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.add_collections",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      // Widening a service channel would break the exact-scope invariant.
      await assertGrantNotServiceOwned(id);
      const existing = await loadApiKeyWithScope(id);
      if (!existing) throw new Error(`api_key ${id} not found`);
      // Unrestricted ⇒ already reaches every collection; widening is a no-op.
      if (existing.collectionIds === null) return existing;
      const merged = Array.from(new Set([...existing.collectionIds, ...input.collections]));
      await assertCollectionsExist(input.collections);
      // Only the collection axis changes; pass the unchanged surfaces/capabilities
      // so the caller-ceiling check reflects the real (unaltered) scope.
      await assertWithinCallerCeiling(authz, {
        collections: merged,
        capabilities: existing.capabilities ?? undefined,
        surfaces: existing.surfaces,
        knowledgeTags: existing.knowledgeTags,
      });
      const updated = await setApiKeyScope(id, { collectionIds: merged });
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}

/** The data-source ids a restricted key is explicitly granted, for the editor. */
export function getApiKeyDataSourcesCommand(authz: AuthzContext, id: string): Promise<string[]> {
  authz.require("read", "ApiKey");
  return getApiKeyDataSources(id);
}

/** Replace a key's push-source grants (idempotent). Returns the stored ids. */
export function setApiKeyDataSourcesCommand(
  authz: AuthzContext,
  id: string,
  dataSourceIds: string[],
) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.set_data_sources",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { dataSourceIds },
    },
    async () => {
      await assertWithinCallerCeiling(authz, { dataSources: dataSourceIds });
      const result = await setApiKeyDataSources(id, dataSourceIds);
      if (!result) throw new Error(`api_key ${id} not found`);
      return result;
    },
  );
}

export function rotateApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.rotate",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      // A service channel rotates from the service (rotate_service_channel),
      // which knows whether the bearer must be re-installed downstream.
      await assertGrantNotServiceOwned(id);
      // A provisioned standalone grant's bearer lives inside the target — raw
      // rotation would silently break it. Sync re-provisions: it rotates AND
      // installs the new bearer atomically.
      const binding = await findBindingForGrant(id);
      if (binding) {
        throw new ServiceCommandError(
          "GRANT_PROVISIONED_ROTATION",
          {},
          "this grant is provisioned to an integration — run sync_grant_provisioning instead (it rotates and installs the new bearer atomically)",
        );
      }
      const rotated = await rotateApiKey(id);
      if (!rotated) throw new Error(`api_key ${id} not found`);
      return rotated;
    },
  );
}

export function revokeApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.revoke",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      // Revoking a channel behind the service's back would leave a dead
      // channel — unpublish it from the service instead.
      await assertGrantNotServiceOwned(id);
      const revoked = await revokeApiKey(id);
      if (!revoked) throw new Error(`api_key ${id} not found or already revoked`);
      return revoked;
    },
  );
}

export function deleteApiKeyCommand(authz: AuthzContext, id: string) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.delete",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: { id },
    },
    async () => {
      await assertGrantNotServiceOwned(id);
      const ok = await deleteApiKey(id);
      return { found: ok };
    },
  );
}

/**
 * Replace a grant's end-user access mapping (ABAC bindings + unmapped-user
 * fallback) WITHOUT touching the scope axes. Deliberately allowed on
 * service-owned grants — see `ApiKeyAccessMappingSchema`.
 */
export function setApiKeyAccessMappingCommand(
  authz: AuthzContext,
  id: string,
  input: ApiKeyAccessMappingInput,
) {
  authz.require("manage", "ApiKey");
  return withAudit(
    {
      action: "admin.api_key.set_access_mapping",
      ...actorFields(authz),
      targetType: "api_key",
      targetId: id,
      params: input,
    },
    async () => {
      const existing = await loadApiKeyWithScope(id);
      if (!existing) throw new Error(`api_key ${id} not found`);
      // Full replace of the end-user plane only: always pass bindings so
      // clearing works; the scope axes are omitted and stay untouched.
      const updated = await setApiKeyScope(id, {
        bindings: input.bindings ?? [],
        unmappedUserAccess: input.unmappedUserAccess ?? "none",
      });
      if (!updated) throw new Error(`api_key ${id} not found`);
      return updated;
    },
  );
}
