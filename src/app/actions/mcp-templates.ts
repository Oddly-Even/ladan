"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "@/lib/schemas/collection";
import { McpToolOverridesSchema } from "@/lib/schemas/mcp-server";
import {
  buildParameterSchema,
  deriveTemplateToolCapabilities,
  getMcpTemplate,
  listMcpTemplates,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
  type ResolvedToolDescriptionOverridePolicy,
} from "@/lib/mcp/templates";
import { enrichToolView, type CapabilityToolView } from "@/lib/mcp/templates/tool-view";
import { resolveTemplateParameterValues } from "@/lib/mcp/provisioning";
import type { McpTemplate, McpTemplateParameter } from "@/lib/mcp/templates";
import type { AppLocale } from "@/i18n/routing";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import {
  createMcpServerFromTemplate,
  loadMcpServerBySlug,
  updateMcpServerParameters,
} from "@/lib/mcp/mcp-servers";
import { McpServerAuthSchema } from "@/lib/schemas/mcp-server";
import { createTemplateBackedMcpSetup, TemplateSetupError } from "@/lib/mcp/template-setup";
import { withAudit } from "@/lib/audit/audited";
// Side-effect: register templates so listMcpTemplates returns them.
import "@/mcp-templates";

export type TemplateToolForUi = {
  toolName: string;
  title: string;
  description: string | null;
};

type ParamEntry = [string, McpTemplateParameter];

/** A tool-gating flag + the tool(s) it exposes, serialized for the wizard. */
export type TemplateToggleForUi = {
  flagKey: string;
  flagDecl: McpTemplateParameter;
  tools: CapabilityToolView[];
  dependents: ParamEntry[];
  requiredToEnableKeys: string[];
  requiresConfig: boolean;
  locked: boolean;
};

/**
 * The capability surface (data source + always-on core tool + toggleable tools)
 * a template exposes, derived server-side so the client wizard — which can't run
 * the template's `materialize` function — can render the per-tool card UI. The
 * volatile `enabled` per toggle is omitted: the wizard computes it from its live
 * form values.
 */
export type TemplateCapabilitiesForUi = {
  dataSourceParams: ParamEntry[];
  coreTools: CapabilityToolView[];
  coreSettings: ParamEntry[];
  toggles: TemplateToggleForUi[];
};

export type TemplateForUi = {
  id: string;
  name: string;
  description: string;
  parameters: Record<string, McpTemplateParameter>;
  setup: McpTemplate["setup"];
  /** Every tool the template exposes (with default params), for the wizard. */
  tools: TemplateToolForUi[];
  toolDescription: {
    toolName: string;
    defaultDescription: string | null;
    policy: ResolvedToolDescriptionOverridePolicy;
  } | null;
  /**
   * Per-tool capability surface for the create wizard's card UI. Optional so
   * the detail page / collections panel can build a `TemplateForUi` literal
   * without it (they derive capabilities separately).
   */
  capabilities?: TemplateCapabilitiesForUi;
};

function toolForUi(tool: ReturnType<McpTemplate["materialize"]>[number]): TemplateToolForUi {
  const toolName = toolNameForTemplateTool(tool);
  return {
    toolName,
    title: tool.title ?? TOOL_KIND_METADATA[tool.kind]?.defaultTitle ?? toolName,
    description: tool.description ?? TOOL_KIND_METADATA[tool.kind]?.defaultDescription ?? null,
  };
}

function templateCapabilitiesForUi(t: McpTemplate, locale: AppLocale): TemplateCapabilitiesForUi {
  const caps = deriveTemplateToolCapabilities(t, {});
  return {
    dataSourceParams: caps.dataSourceParams,
    coreTools: caps.coreToolDefs.map((def) => enrichToolView(def, { locale })),
    coreSettings: caps.coreSettings,
    toggles: caps.toggles.map((tg) => ({
      flagKey: tg.flagKey,
      flagDecl: tg.flagDecl,
      tools: tg.toolDefs.map((def) => enrichToolView(def, { locale })),
      dependents: tg.dependents,
      requiredToEnableKeys: tg.requiredToEnableKeys,
      requiresConfig: tg.requiresConfig,
      locked: tg.flagDecl.type === "boolean" && tg.flagDecl.locked === true,
    })),
  };
}

function toUi(t: McpTemplate, locale: AppLocale): TemplateForUi {
  const tools = previewTemplateTools(t);
  // The first tool is the "primary" one the step-3 description editor targets.
  const primary = tools[0] ?? null;
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    setup: t.setup,
    tools: tools.map(toolForUi),
    toolDescription: primary
      ? {
          toolName: toolNameForTemplateTool(primary),
          defaultDescription:
            primary.description ?? TOOL_KIND_METADATA[primary.kind]?.defaultDescription ?? null,
          policy: resolveToolDescriptionOverridePolicy(primary),
        }
      : null,
    capabilities: templateCapabilitiesForUi(t, locale),
  };
}

/**
 * Materialize a template's tool list against the operator's *actual* entered
 * parameters (not the defaults `toUi` uses), so the step-3 review reflects
 * conditional tools — e.g. knowledge's `deep_retrieve` only appears when the
 * operator enabled it. Returns `[]` if the template is unknown or the params
 * don't satisfy `materialize` (the wizard falls back to the preview list).
 */
export async function previewTemplateToolsAction(
  templateId: string,
  parameterValues: Record<string, unknown>,
): Promise<TemplateToolForUi[]> {
  await requireCan("manage", "McpServer");
  const template = getMcpTemplate(templateId);
  if (!template) return [];
  try {
    return template.materialize(parameterValues).map(toolForUi);
  } catch {
    return [];
  }
}

function previewTemplateTools(template: McpTemplate) {
  try {
    return template.materialize(previewParameterValues(template));
  } catch {
    return [];
  }
}

function previewParameterValues(template: McpTemplate): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(template.parameters).map(([key, param]) => {
      if ("defaultValue" in param && param.defaultValue !== undefined)
        return [key, param.defaultValue];
      switch (param.type) {
        case "collection_list":
          return [key, []];
        case "number":
          return [key, 0];
        case "boolean":
          return [key, false];
        case "collection_single":
        case "completion_model_single":
        case "embedding_model_single":
        case "rerank_model_single":
        case "transcription_model_single":
        case "municipality":
        case "secret":
        case "string":
          return [key, ""];
      }
    }),
  );
}

export async function listTemplatesAction(): Promise<TemplateForUi[]> {
  await requireCan("manage", "McpServer");
  const locale = (await getLocale()) as AppLocale;
  // `hidden` templates (e.g. the openwebui-models integration) are provisioned
  // from their own dedicated admin surface, not this generic gallery.
  return listMcpTemplates()
    .filter((t) => !t.hidden)
    .map((t) => toUi(t, locale));
}

const CreateInputSchema = z.object({
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  templateId: z.string().min(1),
  parameterValues: z.record(z.string(), z.unknown()),
  toolOverrides: McpToolOverridesSchema.optional(),
  auth: McpServerAuthSchema.optional(),
});

export async function createServerFromTemplateAction(input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = CreateInputSchema.parse(input);
  const template = getMcpTemplate(parsed.templateId);
  if (!template) throw new Error(`unknown template id: ${parsed.templateId}`);

  // Resolve parameter values BEFORE validation: back-fill deployment-default
  // models for omitted picks, then derive collection-bound models (uploaded-file
  // embedding model = collections' shared model). Same pipeline the programmatic
  // provisioning path runs, so the UI never drifts. Then re-validate against the
  // template's own schema (the generic Zod above only enforces shape).
  const resolvedParams = await resolveTemplateParameterValues(template, parsed.parameterValues);
  const paramSchema = buildParameterSchema(template);
  const validatedParams = paramSchema.parse(resolvedParams);

  return withAudit(
    {
      action: "admin.mcp_server.create",
      targetType: "mcp_server",
      resolveTargetId: (c) => c.id,
      params: { subtype: "template.direct", ...parsed, parameterValues: validatedParams },
    },
    async () => {
      const created = await createMcpServerFromTemplate({
        slug: parsed.slug,
        name: parsed.name,
        templateId: parsed.templateId,
        parameterValues: validatedParams,
        toolOverrides: parsed.toolOverrides,
        auth: parsed.auth,
      });
      revalidatePath("/mcp-servers");
      revalidatePath(`/mcp-servers/${created.slug}`);
      return created;
    },
  );
}

const UpdateInputSchema = z.object({
  parameterValues: z.record(z.string(), z.unknown()),
  toolOverrides: McpToolOverridesSchema.optional(),
});

export async function updateServerParametersAction(slug: string, input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = UpdateInputSchema.parse(input);
  const server = await loadMcpServerBySlug(slug);
  if (!server) throw new Error(`mcp_server ${slug} not found`);
  if (!server.templateId) {
    throw new Error(
      `cannot update parameters: mcp_server ${slug} is not template-backed (legacy/freeform server)`,
    );
  }
  const template = getMcpTemplate(server.templateId);
  if (!template) throw new Error(`template ${server.templateId} not registered`);
  const resolved = await resolveTemplateParameterValues(template, parsed.parameterValues);
  const validated = buildParameterSchema(template).parse(resolved);
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: server.id,
      params: { slug, parameterValues: validated, toolOverrides: parsed.toolOverrides },
    },
    async () => {
      const updated = await updateMcpServerParameters(slug, validated, parsed.toolOverrides);
      if (!updated) throw new Error(`mcp_server ${slug} not found`);
      revalidatePath("/mcp-servers");
      revalidatePath(`/mcp-servers/${slug}`);
      return updated;
    },
  );
}

const TemplateSetupCreateInputSchema = z.object({
  templateId: z.string().min(1).max(120),
  parameterValues: z.record(z.string(), z.unknown()),
  source: z.object({ url: z.url() }).optional(),
  collection: z
    .discriminatedUnion("mode", [
      z.object({
        mode: z.literal("create"),
        slug: CollectionSlugSchema,
        name: z.string().min(1).max(200),
        embeddingModelId: z.uuid(),
      }),
      z.object({
        mode: z.literal("reuse"),
        slug: CollectionSlugSchema,
      }),
    ])
    .optional(),
  runOnCreate: z.boolean().optional(),
  mcp: z.object({
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    toolOverrides: McpToolOverridesSchema.optional(),
    auth: McpServerAuthSchema.optional(),
  }),
});

function revalidateTemplateSetupPaths(collectionSlug: string | null, serverSlug: string): void {
  revalidatePath("/");
  revalidatePath("/collections");
  if (collectionSlug) revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${serverSlug}`);
}

export async function createTemplateBackedMcpSetupAction(input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = TemplateSetupCreateInputSchema.parse(input);
  const t = await getTranslations("Errors");

  try {
    // The engine writes through the command layer, so each created resource is
    // audited individually — no extra wrapper audit here.
    const result = await createTemplateBackedMcpSetup(await authzFromSession(), parsed);
    revalidateTemplateSetupPaths(result.collection?.slug ?? null, result.mcpServer.slug);
    return result;
  } catch (err) {
    if (err instanceof TemplateSetupError) {
      switch (err.code) {
        case "template_not_found":
          throw new Error(t("templateNotFound"));
        case "template_has_no_setup":
          throw new Error(t("templateSetupUnsupported"));
        case "collection_required":
          throw new Error(t("templateSetupCollectionRequired"));
        case "source_required":
          throw new Error(t("templateSetupSourceRequired"));
        case "collection_not_found":
          throw new Error(t("templateSetupCollectionNotFound"));
        case "collection_mixed_sources":
          throw new Error(t("templateSetupCollectionMixedSources"));
        case "source_type_conflict":
          throw new Error(t("templateSetupSourceTypeConflict"));
        case "embedding_model_not_found":
          throw new Error(t("embeddingModelNotFound"));
      }
    }
    throw err;
  }
}
