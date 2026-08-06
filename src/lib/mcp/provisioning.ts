/**
 * Shared provisioning for template-backed MCP servers, used by
 * `POST /api/mcp-servers` for any template (notably `file-workbench` for
 * per-tenant file servers) and by the system-endpoint seeder.
 *
 * Configured endpoints are a hand-made specialist surface now: collections no
 * longer mint one, and a published service channel serves its own derived
 * endpoint instead (see docs/runtime-endpoint.md).
 *
 * Why a helper instead of inline: the template lookup + parameter Zod
 * validation + bearer mint + insert sequence is identical for every
 * template and is the natural choke point for future cross-cutting
 * concerns (audit, rate-limit, tenant tagging).
 */
import { eq } from "drizzle-orm";
import { type DB, db } from "@/lib/db/client";
import { RUNTIME_SLUG } from "@/lib/runtime/urls";
import { mcpServer } from "@/lib/db/schema";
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

/**
 * Endpoint slugs Ladan owns. `runtime` is the static segment in
 * `/mcp/runtime/{channelRef}`, the derived surface every published service
 * channel serves. Next resolves a static segment before `[slug]`, so an
 * `mcp_server` row called `runtime` would be permanently unreachable — a
 * confusing dead row rather than a security hole, and cheap to refuse outright.
 * See docs/runtime-endpoint.md.
 */
const RESERVED_ENDPOINT_SLUGS: ReadonlySet<string> = new Set([RUNTIME_SLUG]);

function assertSlugNotReserved(slug: string): void {
  if (RESERVED_ENDPOINT_SLUGS.has(slug)) {
    throw new Error(`"${slug}" is a reserved endpoint slug`);
  }
}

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
 * path (REST and both operator-UI actions): fill deployment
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
  authMode: "api_key" | "oauth" | "enterprise_oauth" | "none";
  requiredScopes: string[] | null;
} {
  const mode = auth?.mode ?? "api_key";
  if (mode === "api_key") return { authMode: "api_key", requiredScopes: null };
  if (mode === "none") return { authMode: "none", requiredScopes: null };
  return {
    authMode: mode,
    requiredScopes:
      auth && (auth.mode === "oauth" || auth.mode === "enterprise_oauth")
        ? (auth.requiredScopes ?? null)
        : null,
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
  assertSlugNotReserved(args.slug);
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
// Every templateId here must be listed in SYSTEM_TEMPLATE_IDS
// (src/lib/mcp/system-endpoints.ts) — that leaf set drives the UI filtering.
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
