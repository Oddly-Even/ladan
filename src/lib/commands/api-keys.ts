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
  assertModelOverridesExist,
  createApiKey,
  deleteApiKey,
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
import { HEADER_PROFILES } from "@/lib/auth/identity/header-profiles";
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
    "Collection-id ceiling. Omit for all collections; otherwise the key's retrieval is clamped to exactly these.",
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
const ToolExposureField = z
  .enum(["flat", "discovery", "code"])
  .optional()
  .describe(
    "How MCP tools are exposed to this integration: 'flat' (default) lists every tool up front — the broadest client compatibility; 'discovery' exposes only search_tools/load_tools so the model loads tools on demand (good for large surfaces; needs a client that supports tools/list_changed); 'code' exposes search_docs/run_code so the model orchestrates the tools by writing sandboxed JS (most token-efficient for large tool sets). Omit for 'flat'.",
  );
const CompletionModelField = z
  .string()
  .uuid()
  .nullable()
  .optional()
  .describe(
    "Pin the chat/completion model behind this grant's qa, summarize, deep_retrieve, overview, and deep_research tools. Configuration, not access — exempt from creator-ceiling attenuation. Applies on universal endpoints only; template-backed servers keep their configured model. Omit/null for the deployment default.",
  );
const TranscriptionModelField = z
  .string()
  .uuid()
  .nullable()
  .optional()
  .describe(
    "Pin the transcription model behind this grant's audio uploads and transcribe tools. Configuration, not access — exempt from creator-ceiling attenuation. Applies on universal endpoints only; template-backed servers keep their configured model. Omit/null for the deployment default.",
  );

/**
 * End-user (subject) policy + ABAC bindings — the second auth axis on top of the
 * grant scope. Optional everywhere: a grant with no policy is all-permissive
 * (legacy behaviour). Field names mirror `UserPolicyInput` so the command passes
 * the parsed value straight through. See `src/lib/auth/identity/policy.ts`.
 */
const emailList = z.array(z.string().min(3).max(254)).nullable().optional();
const stringList = z.array(z.string().min(1).max(200)).nullable().optional();
const UserPolicyField = z
  .object({
    trustForwardedUser: z.boolean().optional(),
    forwardedHeaderProfile: z.enum(HEADER_PROFILES).nullable().optional(),
    requireUser: z.boolean().optional(),
    minAssurance: z.enum(["none", "asserted", "verified"]).optional(),
    userAllowEmails: emailList,
    userAllowDomains: stringList,
    userDenyEmails: emailList,
    allowedTenants: stringList,
    ipAllowCidrs: stringList,
    unmappedUserAccess: z.enum(["none", "ceiling"]).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    // A header profile only makes sense with forwarded-user trust enabled.
    if (v.forwardedHeaderProfile != null && v.trustForwardedUser !== true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["forwardedHeaderProfile"],
        message: "forwardedHeaderProfile requires trustForwardedUser: true",
      });
    }
    // An api-key grant asserts identity via headers (max 'asserted'); it can
    // never present a verified JWT, so 'verified' would lock everyone out.
    if (v.minAssurance === "verified") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["minAssurance"],
        message:
          "minAssurance 'verified' is not reachable for an api-key grant (header identity is 'asserted'); use an OAuth-mode server instead",
      });
    }
  })
  .optional()
  .describe("End-user access policy (forwarded-header trust, allow/deny, assurance, IP/tenant).");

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

/**
 * Where the grant's bearer is valid. `chat` is internal-only (minted by the
 * completion-endpoint service) and never settable here; `provisioning` is
 * exclusive (refined below).
 */
const SurfacesField = z
  .array(z.enum(OPERATOR_GRANT_SURFACES))
  .min(1)
  .describe(
    "Where the bearer is valid: 'mcp' (the /mcp endpoints + their OpenAPI projection), 'rest' (upload staging + push data sources), 'provisioning' (collection-provisioning routes; exclusive — cannot combine with other surfaces).",
  );

function refineSurfaces(surfaces: readonly string[] | undefined, ctx: z.RefinementCtx): void {
  if (surfaces?.includes("provisioning") && surfaces.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["surfaces"],
      message: "a provisioning grant is exclusive — it cannot carry other surfaces",
    });
  }
}

const ApiKeyCreateObject = z.object({
  name: NameSchema,
  surfaces: SurfacesField.optional().describe(
    "Where the bearer is valid. Omit for ['mcp','rest'].",
  ),
  collections: CollectionsField,
  capabilities: CapabilitiesField,
  toolExposure: ToolExposureField,
  completionModelId: CompletionModelField,
  transcriptionModelId: TranscriptionModelField,
  origin: OriginField,
  groupLabel: GroupLabelField,
  tags: TagsField,
  userPolicy: UserPolicyField,
  bindings: BindingsField,
});
export const ApiKeyCreateSchema = ApiKeyCreateObject.superRefine((v, ctx) =>
  refineSurfaces(v.surfaces, ctx),
);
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

const ApiKeyScopeObject = z.object({
  surfaces: SurfacesField,
  collections: CollectionsField,
  capabilities: CapabilitiesField,
  toolExposure: ToolExposureField,
  completionModelId: CompletionModelField,
  transcriptionModelId: TranscriptionModelField,
  userPolicy: UserPolicyField,
  bindings: BindingsField,
});
export const ApiKeyScopeSchema = ApiKeyScopeObject.superRefine((v, ctx) =>
  refineSurfaces(v.surfaces, ctx),
);
export type ApiKeyScopeInput = z.infer<typeof ApiKeyScopeSchema>;

export const ApiKeyScopeWireShape = ApiKeyScopeObject.shape;

/**
 * Creator-ceiling attenuation ("Anna can't grant salaries"): when the *calling*
 * credential is itself an api-key, a newly minted/edited child scope must be
 * ⊆ the caller's own grant on EVERY axis — surfaces, collections, and
 * capabilities. Operators (UI) are unrestricted. This is the server-side gate
 * behind the UI's picker narrowing — defense-in-depth so a scoped key can
 * never mint a broader one (which would be a privilege-escalation hole).
 * `provisioning` is never key-mintable at all — it is created only via the
 * dedicated operator-session command in `commands/eneo.ts`.
 *
 * The model overrides (completionModelId / transcriptionModelId) are
 * deliberately NOT attenuated: they are configuration (which registered model
 * the tools run on), not an access axis — a scoped child grant may pin any
 * registered model.
 */
async function assertWithinCallerCeiling(
  authz: AuthzContext,
  child: { collections?: string[]; capabilities?: Capability[]; surfaces?: ApiKeySurface[] },
): Promise<void> {
  if (authz.actorKind !== "api-key" || !authz.actorRef) return;
  // A provisioning credential creates collections — minting one is an
  // operator-only act, never something a key can do to itself or a child.
  if (child.surfaces?.includes("provisioning")) {
    throw new Error("an api key cannot mint or edit a provisioning grant");
  }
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
  if (parent.collectionIds.length > 0) {
    const childCols = child.collections ?? [];
    if (childCols.length === 0) {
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
      params: {
        name: input.name,
        surfaces: input.surfaces ?? ["mcp", "rest"],
        ...(input.collections ? { collections: input.collections } : {}),
        ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        ...(input.toolExposure ? { toolExposure: input.toolExposure } : {}),
        ...(input.completionModelId ? { completionModelId: input.completionModelId } : {}),
        ...(input.transcriptionModelId ? { transcriptionModelId: input.transcriptionModelId } : {}),
        ...(input.origin ? { origin: input.origin } : {}),
        ...(input.groupLabel ? { groupLabel: input.groupLabel } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.userPolicy ? { userPolicy: input.userPolicy } : {}),
        ...(input.bindings ? { bindings: input.bindings } : {}),
      },
    },
    async () => {
      await assertCollectionsExist(input.collections ?? []);
      await assertModelOverridesExist(input);
      await assertWithinCallerCeiling(authz, {
        collections: input.collections,
        capabilities: input.capabilities,
        surfaces: input.surfaces,
      });
      return createApiKey({
        name: input.name,
        surfaces: input.surfaces,
        collectionIds: input.collections,
        capabilities: input.capabilities,
        toolExposure: input.toolExposure,
        completionModelId: input.completionModelId ?? null,
        transcriptionModelId: input.transcriptionModelId ?? null,
        origin: input.origin,
        groupLabel: input.groupLabel ?? null,
        tags: input.tags ? toTagPairs(input.tags) : undefined,
        userPolicy: input.userPolicy,
        bindings: input.bindings,
      });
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
      await assertCollectionsExist(input.collections ?? []);
      await assertModelOverridesExist(input);
      await assertWithinCallerCeiling(authz, {
        collections: input.collections,
        capabilities: input.capabilities,
        surfaces: input.surfaces,
      });
      const updated = await setApiKeyScope(id, {
        surfaces: input.surfaces,
        // Both axes are a full replace from the UI/MCP caller — pass through
        // even when empty/absent so clearing a scope works (empty array ⇒
        // unrestricted collections; `null` capabilities ⇒ all capabilities).
        collectionIds: input.collections ?? [],
        capabilities: input.capabilities ?? null,
        // Full replace too: omitting resets to the default flat exposure.
        toolExposure: input.toolExposure ?? "flat",
        // Model overrides: full replace — omitting clears back to the
        // deployment default (configuration, not access).
        completionModelId: input.completionModelId ?? null,
        transcriptionModelId: input.transcriptionModelId ?? null,
        // End-user plane: full replace when present. Editor always sends both so
        // clearing a policy/binding set works; omit leaves them untouched.
        userPolicy: input.userPolicy,
        bindings: input.bindings,
      });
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
      // Attenuation on the data-source axis: when the minting key is itself
      // source-clamped (rows present), the child's set must be a non-empty
      // subset — an empty set now means "every push source", which would
      // widen past the parent.
      if (authz.actorKind === "api-key" && authz.actorRef) {
        const parentSources = await getApiKeyDataSources(authz.actorRef);
        if (parentSources.length > 0) {
          if (dataSourceIds.length === 0) {
            throw new Error(
              "a source-clamped api key cannot grant unrestricted push-source access",
            );
          }
          const allowed = new Set(parentSources);
          const outside = dataSourceIds.filter((dsId) => !allowed.has(dsId));
          if (outside.length > 0) {
            throw new Error(
              `data source(s) outside the minting key's scope: ${outside.join(", ")}`,
            );
          }
        }
      }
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
      const ok = await deleteApiKey(id);
      return { found: ok };
    },
  );
}
