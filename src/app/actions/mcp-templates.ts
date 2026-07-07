"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "@/lib/schemas/collection";
import { McpToolOverridesSchema } from "@/lib/schemas/mcp-server";
import {
  deriveTemplateToolCapabilities,
  listMcpTemplates,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
  type ResolvedToolDescriptionOverridePolicy,
} from "@/lib/mcp/templates";
import { enrichToolView, type CapabilityToolView } from "@/lib/mcp/templates/tool-view";
import type { McpTemplate, McpTemplateParameter } from "@/lib/mcp/templates";
import type { AppLocale } from "@/i18n/routing";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import {
  createTemplateServerCommand,
  loadMcpServerCommand,
  updateMcpServerParametersCommand,
} from "@/lib/commands/mcp-servers";
import { McpServerAuthSchema } from "@/lib/schemas/mcp-server";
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
  const parsed = CreateInputSchema.parse(input);
  // The shared command owns RBAC, audit, and the resolve/validate pipeline
  // (provisionMcpFromTemplate back-fills default models + derives
  // collection-bound models before validating against the template schema).
  const created = await createTemplateServerCommand(await authzFromSession(), parsed);
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${created.slug}`);
  return created;
}

const UpdateInputSchema = z.object({
  parameterValues: z.record(z.string(), z.unknown()),
  toolOverrides: McpToolOverridesSchema.optional(),
});

export async function updateServerParametersAction(slug: string, input: unknown) {
  const parsed = UpdateInputSchema.parse(input);
  // The shared command owns RBAC, audit, the template/not-found checks, and
  // the same resolve/validate pipeline as provisioning.
  const updated = await updateMcpServerParametersCommand(
    await authzFromSession(),
    slug,
    parsed.parameterValues,
    parsed.toolOverrides,
  );
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${slug}`);
  return updated;
}

const EnableCapabilitySchema = z.object({
  slug: z.string().min(1),
  capability: z.enum(["tabular", "file_workbench"]),
  fileCompletionModelId: z.uuid().optional(),
});

/**
 * Flip the endpoint toggle that materializes a capability's tools — the
 * actionable half of the grant editor's "no endpoint exposes this" warning.
 * `tabular` → `enable_tabular`; `file_workbench` → `enable_file_upload` (+ chat
 * model). Merges onto the current params (full-replace) so nothing is clobbered,
 * and only sets the file model when the endpoint doesn't already have one. The
 * grant's own capability ceiling is unchanged — it already carries the
 * capability; this makes the endpoint actually offer the tool.
 */
export async function enableEndpointCapabilityAction(input: unknown) {
  const { slug, capability, fileCompletionModelId } = EnableCapabilitySchema.parse(input);
  const authz = await authzFromSession();
  const server = await loadMcpServerCommand(authz, slug);
  if (!server) throw new Error(`mcp_server ${slug} not found`);
  const next: Record<string, unknown> = { ...(server.parameterValues ?? {}) };
  if (capability === "tabular") {
    next.enable_tabular = true;
  } else {
    next.enable_file_upload = true;
    if (next.file_completion_model_id == null && fileCompletionModelId) {
      next.file_completion_model_id = fileCompletionModelId;
    }
  }
  const updated = await updateMcpServerParametersCommand(authz, slug, next);
  revalidatePath("/mcp-servers");
  revalidatePath(`/mcp-servers/${slug}`);
  revalidatePath("/api-keys", "layout");
  return updated;
}
