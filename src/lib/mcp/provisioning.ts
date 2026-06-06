/**
 * Shared provisioning for template-backed MCP servers. The collections POST
 * route uses this to mint a paired `knowledge` server in the same
 * transaction as the collection insert; the generic
 * `POST /api/mcp-servers` route uses the same code path for any template
 * (notably `file-workbench` for per-tenant file servers).
 *
 * Why a helper instead of inline: the template lookup + parameter Zod
 * validation + bearer mint + insert sequence is identical for every
 * template and is the natural choke point for future cross-cutting
 * concerns (audit, rate-limit, tenant tagging).
 */
import { and, eq } from "drizzle-orm";
import { type DB, db } from "@/lib/db/client";
import { embeddingModel, mcpServer } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import {
  assertUniqueTemplateToolNames,
  getMcpTemplate,
  validateToolDescriptionOverridesForTemplate,
} from "@/lib/mcp/templates";
import { buildParameterSchema } from "@/lib/mcp/templates/schema";
import {
  deriveCollectionBoundModels,
  isParamActive,
} from "@/lib/mcp/templates/collection-derived-models";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { loadDefaultCompletionModel } from "@/lib/providers/completion-models";
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";
import { addResourceTags } from "@/lib/resource-tags";
import type { McpToolOverrides } from "@/lib/mcp/tool-overrides";
import type { McpTemplate } from "./templates/types";
import type { McpServerAuthInput, McpServerPublic } from "./mcp-servers";
import "@/mcp-templates"; // side-effect: register built-in templates

export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type Executor = Tx | DB;

function mcpEndpointFor(slug: string): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/mcp/${slug}`;
}

/**
 * Fill in deployment-wide default model ids for any `embedding_model_single`,
 * `completion_model_single`, or `transcription_model_single` parameter the
 * caller omitted. We don't override values the caller explicitly supplied —
 * only fill genuinely missing keys. Throws no errors when defaults are absent;
 * the zod validation downstream surfaces the missing-required-param case with
 * the exact field path.
 *
 * `rerank_model_single` is deliberately NOT defaulted: a blank reranker means
 * "plain dense ranking", and auto-filling it would silently turn on reranking
 * (extra latency + per-search cost) on servers that never opted in. Rerank
 * stays an explicit operator pick.
 */
async function fillModelDefaults(
  template: McpTemplate,
  raw: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...raw };
  for (const [key, decl] of Object.entries(template.parameters)) {
    if (out[key] !== undefined) continue;
    // Don't default a field that's nested behind an off toggle (e.g. a paired
    // knowledge MCP's uploaded-file model when file upload is disabled).
    if (!isParamActive(template, decl, out)) continue;
    if (decl.type === "embedding_model_single") {
      const def = await loadDefaultEmbeddingModel();
      if (def) out[key] = def.id;
    } else if (decl.type === "completion_model_single") {
      const def = await loadDefaultCompletionModel();
      if (def) out[key] = def.id;
    } else if (decl.type === "transcription_model_single") {
      const def = await loadDefaultTranscriptionModel();
      if (def) out[key] = def.id;
    }
  }
  return out;
}

/**
 * The single parameter-resolution pipeline shared by every provisioning entry
 * path (REST, template-setup, and both operator-UI actions): fill deployment
 * defaults for omitted model params, THEN derive collection-bound models.
 *
 * Order matters — defaults fill first so collection-derivation can override the
 * embedding model when collections are present (uploaded files share their
 * collections' model). Does NOT validate; callers run
 * `buildParameterSchema(template).(safe)parse(...)` on the result.
 */
export async function resolveTemplateParameterValues(
  template: McpTemplate,
  raw: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const withDefaults = await fillModelDefaults(template, raw);
  return deriveCollectionBoundModels(template, withDefaults);
}

export type ProvisionTemplateArgs = {
  slug: string;
  name: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
  toolOverrides?: McpToolOverrides;
  auth?: McpServerAuthInput;
  /**
   * Lifecycle hint. `true` ⇒ provisioned by an upstream integration; the
   * operator UI collapses such rows. Defaults to `false` (operator owns).
   */
  externallyManaged?: boolean;
};

function buildAuthColumns(auth: McpServerAuthInput | undefined): {
  authMode: "api_key" | "oauth" | "none";
  requiredScopes: string[] | null;
} {
  const mode = auth?.mode ?? "api_key";
  if (mode === "api_key") return { authMode: "api_key", requiredScopes: null };
  if (mode === "none") return { authMode: "none", requiredScopes: null };
  return {
    authMode: "oauth",
    requiredScopes: auth && auth.mode === "oauth" ? (auth.requiredScopes ?? null) : null,
  };
}

/**
 * Validate `parameterValues` against the template's parameter schema and
 * insert the `mcp_server` row. Returns the public row. The new row is
 * created in `api_key` auth mode with no inline secret — operators grant
 * access by minting an `api_key` and scoping it to this server.
 *
 * Throws on unknown template (`unknown template`), invalid parameters
 * (zod issue list), or unique-slug collision (postgres 23505 bubbles up).
 */
export async function provisionMcpFromTemplate(
  args: ProvisionTemplateArgs,
  executor: Executor = db,
): Promise<McpServerPublic> {
  const template = getMcpTemplate(args.templateId);
  if (!template) {
    throw new Error(`unknown template: ${args.templateId}`);
  }

  // Fall back to deployment-wide defaults for any omitted model param, then
  // derive collection-bound models, before validating. Lets upstream
  // integrations (and curl smoke tests) provision servers without hardcoding
  // model ids — operators set the defaults once at /providers.
  const withDerived = await resolveTemplateParameterValues(template, args.parameterValues);

  const parsed = buildParameterSchema(template).safeParse(withDerived);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid parameterValues for template ${args.templateId}: ${msg}`);
  }
  assertUniqueTemplateToolNames(template, parsed.data);
  const toolOverrides = validateToolDescriptionOverridesForTemplate(
    template,
    parsed.data,
    args.toolOverrides,
  );

  const [row] = await executor
    .insert(mcpServer)
    .values({
      slug: args.slug,
      name: args.name,
      ...buildAuthColumns(args.auth),
      templateId: args.templateId,
      parameterValues: parsed.data,
      toolOverrides,
      externallyManaged: args.externallyManaged ?? false,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");

  if (template.tags?.length) {
    await addResourceTags(
      template.tags.map((tag) => ({
        resourceType: "mcp_server",
        resourceId: row.id,
        ...tag,
      })),
      executor,
    );
  }

  return { ...row, mcpEndpoint: mcpEndpointFor(row.slug) };
}

/**
 * Code-defined template servers seeded once per deployment. These are static,
 * deployment-wide endpoints (the admin control plane + chat grounding) with no
 * per-collection wiring — they're not auto-provisioned from a collection, so we
 * ensure them in code instead of relying on a now-removed creation wizard. Seed
 * values are minimal/blank where editable (grounding's org name) — operators
 * tune them afterwards; the ensure only *creates* when absent and never
 * overwrites, so those edits persist across restarts.
 */
const SYSTEM_TEMPLATE_SERVERS: ReadonlyArray<{
  slug: string;
  name: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
}> = [
  { slug: "management", name: "Management", templateId: "management", parameterValues: {} },
  {
    slug: "grounding",
    name: "Chat grounding",
    templateId: "grounding",
    parameterValues: { organization_name: "", language: "sv-SE", timezone: "Europe/Stockholm" },
  },
];

/**
 * The `templateId`s of the code-seeded system endpoints (the admin control plane
 * + chat grounding). These are deployment-wide infrastructure, not data
 * endpoints — surfaces that enumerate a grant's reachable endpoints (the Access
 * grant page) filter them out so they don't masquerade as the grant's own.
 */
export const SYSTEM_TEMPLATE_IDS: ReadonlySet<string> = new Set(
  SYSTEM_TEMPLATE_SERVERS.map((s) => s.templateId),
);

/**
 * Ensure the code-defined system template servers exist (idempotent — creates a
 * row only when its slug is absent, never overwrites). Run at boot and safe to
 * call repeatedly. Best-effort: a failure here must not block startup.
 */
export async function ensureSystemTemplateServers(executor: Executor = db): Promise<void> {
  for (const spec of SYSTEM_TEMPLATE_SERVERS) {
    const [existing] = await executor
      .select({ id: mcpServer.id })
      .from(mcpServer)
      .where(eq(mcpServer.slug, spec.slug))
      .limit(1);
    if (existing) continue;
    await provisionMcpFromTemplate(
      {
        slug: spec.slug,
        name: spec.name,
        templateId: spec.templateId,
        parameterValues: spec.parameterValues,
      },
      executor,
    );
  }
}

/**
 * Idempotent upsert of the **universal endpoint** for an embedding model — one
 * per `(embeddingModelId, authMode)`. A universal endpoint exposes the full tool
 * surface over *all* collections of its model, resolved dynamically at request
 * time (see `src/lib/mcp/templates/universal.ts`), so a collection "joins" it
 * simply by sharing the model — there is no per-collection row to create or
 * delete. Called when a collection is created so the endpoint always exists for
 * any model that has collections; safe to call repeatedly (returns the existing
 * row). The slug is deterministic from the model's `seq` so it's stable across
 * restarts and an operator can address it.
 */
export async function ensureUniversalEndpointForEmbeddingModel(
  embeddingModelId: string,
  authMode: "api_key" | "oauth" | "none" = "api_key",
  executor: Executor = db,
): Promise<McpServerPublic> {
  const find = async (): Promise<McpServerPublic | null> => {
    const [row] = await executor
      .select()
      .from(mcpServer)
      .where(
        and(
          eq(mcpServer.kind, "universal"),
          eq(mcpServer.embeddingModelId, embeddingModelId),
          eq(mcpServer.authMode, authMode),
        ),
      )
      .limit(1);
    return row ? { ...row, mcpEndpoint: mcpEndpointFor(row.slug) } : null;
  };

  const existing = await find();
  if (existing) return existing;

  const [model] = await executor
    .select({ name: embeddingModel.name, seq: embeddingModel.seq })
    .from(embeddingModel)
    .where(eq(embeddingModel.id, embeddingModelId))
    .limit(1);
  if (!model) throw new Error(`embedding_model ${embeddingModelId} not found`);

  // Slug is keyed on the model's stable seq; the auth mode is part of the
  // identity so the (rare) oauth/none universal endpoints don't collide with
  // the api_key one.
  const slug =
    authMode === "api_key" ? `universal-${model.seq}` : `universal-${model.seq}-${authMode}`;

  const inserted = await executor
    .insert(mcpServer)
    .values({
      slug,
      name: `Universal — ${model.name}`,
      kind: "universal",
      embeddingModelId,
      authMode,
      requiredScopes: null,
    })
    // The partial unique index on (embedding_model_id, auth_mode) where
    // kind='universal' makes a concurrent create a no-op; re-select below.
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return { ...inserted[0], mcpEndpoint: mcpEndpointFor(inserted[0].slug) };

  const raced = await find();
  if (!raced) throw new Error("universal endpoint upsert returned no row");
  return raced;
}
