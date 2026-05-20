/**
 * Shared provisioning for template-backed MCP servers. The collections POST
 * route uses this to mint a paired `knowledge` server in the same
 * transaction as the collection insert; the generic
 * `POST /api/mcp-servers` route uses the same code path for any template
 * (notably `file-workbench` for eneo's per-tenant file servers).
 *
 * Why a helper instead of inline: the template lookup + parameter Zod
 * validation + bearer mint + insert sequence is identical for every
 * template and is the natural choke point for future cross-cutting
 * concerns (audit, rate-limit, tenant tagging). See
 * `.claude/plans/integration-with-eneo.md` Phases A + C.
 */
import { type DB, db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { mintBearer } from "@/lib/auth/bearer";
import { loadConfig } from "@/lib/config";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { buildParameterSchema } from "@/lib/mcp/templates/schema";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { loadDefaultCompletionModel } from "@/lib/providers/completion-models";
import type { McpTemplate } from "./templates/types";
import type { McpServerWithBearer } from "./mcp-servers";
import "@/mcp-templates"; // side-effect: register built-in templates

export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type Executor = Tx | DB;

function mcpEndpointFor(slug: string): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/mcp/${slug}`;
}

/**
 * Fill in deployment-wide default model ids for any `embedding_model_single`
 * or `completion_model_single` parameter the caller omitted. We don't
 * override values the caller explicitly supplied — only fill genuinely
 * missing keys. Throws no errors when defaults are absent; the zod
 * validation downstream surfaces the missing-required-param case with the
 * exact field path.
 */
async function fillModelDefaults(
  template: McpTemplate,
  raw: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...raw };
  for (const [key, decl] of Object.entries(template.parameters)) {
    if (out[key] !== undefined) continue;
    if (decl.type === "embedding_model_single") {
      const def = await loadDefaultEmbeddingModel();
      if (def) out[key] = def.id;
    } else if (decl.type === "completion_model_single") {
      const def = await loadDefaultCompletionModel();
      if (def) out[key] = def.id;
    }
  }
  return out;
}

export type ProvisionTemplateArgs = {
  slug: string;
  name: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
  /**
   * Lifecycle hint. `true` ⇒ provisioned by an upstream integration; the
   * operator UI collapses such rows. Defaults to `false` (operator owns).
   */
  externallyManaged?: boolean;
};

/**
 * Validate `parameterValues` against the template's parameter schema, mint
 * a fresh bearer, and insert the `mcp_server` row. Returns the public row
 * plus the one-shot bearer + endpoint URL.
 *
 * Throws on unknown template (`unknown template`), invalid parameters
 * (zod issue list), or unique-slug collision (postgres 23505 bubbles up).
 */
export async function provisionMcpFromTemplate(
  args: ProvisionTemplateArgs,
  executor: Executor = db,
): Promise<McpServerWithBearer> {
  const template = getMcpTemplate(args.templateId);
  if (!template) {
    throw new Error(`unknown template: ${args.templateId}`);
  }

  // Fall back to deployment-wide defaults for any `embedding_model_single` /
  // `completion_model_single` parameter the caller didn't supply. Lets eneo
  // (and curl smoke tests) provision file-workbench servers without having
  // to hardcode model ids — operators set the defaults once at /providers.
  const withDefaults = await fillModelDefaults(template, args.parameterValues);

  const parsed = buildParameterSchema(template).safeParse(withDefaults);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid parameterValues for template ${args.templateId}: ${msg}`);
  }

  const bearer = await mintBearer();
  const [row] = await executor
    .insert(mcpServer)
    .values({
      slug: args.slug,
      name: args.name,
      mcpTokenHash: bearer.hash,
      mcpTokenPreview: bearer.preview,
      templateId: args.templateId,
      parameterValues: parsed.data,
      externallyManaged: args.externallyManaged ?? false,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");

  const { mcpTokenHash: _drop, ...publicRow } = row;
  return {
    ...publicRow,
    mcpBearerToken: bearer.cleartext,
    mcpEndpoint: mcpEndpointFor(row.slug),
  };
}

/**
 * Paired knowledge MCP for a freshly-created collection. The MCP slug
 * equals the collection slug (intentional — eneo addresses both by the
 * same name). Inherits the collection's `externallyManaged` flag.
 */
export async function provisionKnowledgeMcpForCollection(
  args: { collectionSlug: string; collectionName: string; externallyManaged?: boolean },
  executor: Executor = db,
): Promise<McpServerWithBearer> {
  return provisionMcpFromTemplate(
    {
      slug: args.collectionSlug,
      name: `${args.collectionName} (knowledge)`,
      templateId: "knowledge",
      parameterValues: { collections: [args.collectionSlug] },
      externallyManaged: args.externallyManaged,
    },
    executor,
  );
}
