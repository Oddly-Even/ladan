"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "@/lib/openapi/zod";
import { requireCan } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { generateToolDescriptionDraft } from "@/lib/ai-helpers/tool-descriptions";
import { generateServerDescriptionDraft } from "@/lib/ai-helpers/server-descriptions";
import { generateAudienceMetadataDraft } from "@/lib/ai-helpers/audience-metadata";
import { loadCollectionBySlug } from "@/lib/providers/collections";
import { HelperCompletionError } from "@/lib/ai-helpers/helper-completion";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { updateTemplateToolDescriptionOverride } from "@/lib/mcp/mcp-servers";
import {
  getMcpTemplate,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
} from "@/lib/mcp/templates";
import { McpToolOverrideSchema } from "@/lib/schemas/mcp-server";

const PendingCollectionSchema = z.object({
  slug: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  // Empty when reusing a collection that already has sources (no new source URL).
  sourceUrl: z.union([z.url(), z.literal("")]).optional(),
  crawlType: z.enum(["crawl", "sitemap", "open_eplatform", "feed", "dcat"]).optional(),
});

const DraftInputSchema = z.object({
  templateId: z.string().min(1).max(120),
  serverName: z.string().min(1).max(200),
  serverSlug: z.string().min(1).max(200),
  parameterValues: z.record(z.string(), z.unknown()),
  toolName: z.string().min(1).max(120).optional(),
  pendingCollections: z.array(PendingCollectionSchema).optional(),
});

const PersistManualInputSchema = z.object({
  toolName: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9_]+$/),
  override: McpToolOverrideSchema,
});

export async function generateToolDescriptionDraftAction(input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = DraftInputSchema.parse(input);
  const t = await getTranslations("Errors");
  return withAudit(
    {
      action: "admin.ai_helper.generate",
      targetType: "mcp_server",
      // Draft preview runs during template setup before the server is persisted,
      // so there is no resource UUID to link — `serverSlug` is prospective. Keep
      // it in params for context rather than storing a non-UUID in `targetId`.
      params: {
        subtype: "tool_description.draft",
        serverSlug: parsed.serverSlug,
        templateId: parsed.templateId,
      },
    },
    async () => {
      assertToolDescriptionHelperEnabled(
        parsed.templateId,
        parsed.parameterValues,
        parsed.toolName,
        t,
      );
      const draft = await generateToolDescriptionDraft(parsed).catch((err) => {
        throw new Error(toolDescriptionGenerationErrorMessage(t, err));
      });
      if (!draft.ok && draft.reason === "no_helper_model") {
        throw new Error(t("helperModelNotConfigured"));
      }
      return draft;
    },
  );
}

export async function regenerateToolDescriptionAction(serverSlug: string, toolName: string) {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Errors");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server?.templateId) throw new Error(t("toolDescriptionGenerationFailed"));

  return withAudit(
    {
      action: "admin.ai_helper.generate",
      targetType: "mcp_server",
      targetId: server.id,
      params: { subtype: "tool_description.draft", toolName },
    },
    async () => {
      assertToolDescriptionHelperEnabled(
        server.templateId!,
        server.parameterValues ?? {},
        toolName,
        t,
      );
      const draft = await generateToolDescriptionDraft({
        templateId: server.templateId!,
        serverName: server.name,
        serverSlug: server.slug,
        parameterValues: server.parameterValues ?? {},
        toolName,
      }).catch((err) => {
        throw new Error(toolDescriptionGenerationErrorMessage(t, err));
      });
      if (!draft.ok) {
        if (draft.reason === "no_helper_model") throw new Error(t("helperModelNotConfigured"));
        throw new Error(t("toolDescriptionGenerationFailed"));
      }
      return draft;
    },
  );
}

const ServerDescriptionLocaleSchema = z.enum(["sv", "en"]).catch("en");

/**
 * Draft an operator-facing description for an existing MCP server. Works for
 * every server. `locale` is the
 * operator's current UI locale — the draft is human-facing chrome, so it's
 * written in their language rather than the English LLM-facing tool copy.
 */
export async function generateServerDescriptionDraftAction(serverSlug: string, locale: unknown) {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Errors");
  const parsedLocale = ServerDescriptionLocaleSchema.parse(locale);
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`mcp_server ${serverSlug} not found`);

  return withAudit(
    {
      action: "admin.ai_helper.generate",
      targetType: "mcp_server",
      targetId: server.id,
      params: { subtype: "server_description.draft", serverSlug },
    },
    async () => {
      const draft = await generateServerDescriptionDraft({
        server,
        locale: parsedLocale,
      }).catch((err) => {
        throw new Error(serverDescriptionGenerationErrorMessage(t, err));
      });
      if (!draft.ok) throw new Error(t("helperModelNotConfigured"));
      return draft;
    },
  );
}

/**
 * Draft a collection's end-user-facing audience metadata (description +
 * example questions) from its sources and a sample of document titles. The
 * draft fills the audience form for review — it is NOT persisted here; saving
 * goes through the audited `updateCollectionAction`. Written in the ORG's
 * language (the text is relayed to chat users), not the operator's UI locale.
 */
export async function generateCollectionAudienceDraftAction(collectionSlug: string) {
  await requireCan("update", "Collection");
  const t = await getTranslations("Errors");
  const collection = await loadCollectionBySlug(collectionSlug);
  if (!collection) throw new Error(`collection ${collectionSlug} not found`);

  return withAudit(
    {
      action: "admin.ai_helper.generate",
      targetType: "collection",
      targetId: collection.id,
      params: { subtype: "collection_audience.draft", collectionSlug },
    },
    async () => {
      const draft = await generateAudienceMetadataDraft({ collectionSlug }).catch(
        (err: unknown) => {
          if (err instanceof HelperCompletionError && err.reason === "timeout") {
            throw new Error(t("audienceGenerationTimedOut"));
          }
          throw new Error(t("audienceGenerationFailed"));
        },
      );
      if (!draft.ok) {
        if (draft.reason === "no_helper_model") throw new Error(t("helperModelNotConfigured"));
        if (draft.reason === "no_content") throw new Error(t("audienceGenerationNoContent"));
        throw new Error(t("audienceGenerationFailed"));
      }
      return draft;
    },
  );
}

function serverDescriptionGenerationErrorMessage(
  t: Awaited<ReturnType<typeof getTranslations<"Errors">>>,
  err: unknown,
) {
  if (err instanceof HelperCompletionError && err.reason === "timeout") {
    return t("serverDescriptionGenerationTimedOut");
  }
  return t("serverDescriptionGenerationFailed");
}

function assertToolDescriptionHelperEnabled(
  templateId: string,
  parameterValues: Record<string, unknown>,
  toolName: string | undefined,
  t: Awaited<ReturnType<typeof getTranslations<"Errors">>>,
) {
  const target = resolveTemplateToolDescriptionTarget(templateId, parameterValues, toolName);
  if (!target) throw new Error(t("toolDescriptionGenerationFailed"));
  if (!target.policy.enabled) throw new Error(t("toolDescriptionOverridesDisabled"));
  if (!target.policy.helperGeneration) throw new Error(t("toolDescriptionGenerationDisabled"));
}

function assertToolDescriptionOverridesEnabled(
  templateId: string,
  parameterValues: Record<string, unknown>,
  toolName: string,
  t: Awaited<ReturnType<typeof getTranslations<"Errors">>>,
) {
  const target = resolveTemplateToolDescriptionTarget(templateId, parameterValues, toolName);
  if (!target) throw new Error(t("toolDescriptionOverridesDisabled"));
  if (!target.policy.enabled) throw new Error(t("toolDescriptionOverridesDisabled"));
}

function resolveTemplateToolDescriptionTarget(
  templateId: string,
  parameterValues: Record<string, unknown>,
  toolName: string | undefined,
) {
  const template = getMcpTemplate(templateId);
  if (!template) return null;
  let toolDefs: ReturnType<typeof template.materialize>;
  try {
    toolDefs = template.materialize(parameterValues);
  } catch {
    return null;
  }
  const toolDef = toolName
    ? toolDefs.find((candidate) => toolNameForTemplateTool(candidate) === toolName)
    : toolDefs[0];
  if (!toolDef) return null;
  return {
    toolName: toolNameForTemplateTool(toolDef),
    policy: resolveToolDescriptionOverridePolicy(toolDef),
  };
}

function toolDescriptionGenerationErrorMessage(
  t: Awaited<ReturnType<typeof getTranslations<"Errors">>>,
  err: unknown,
) {
  if (err instanceof HelperCompletionError && err.reason === "timeout") {
    return t("toolDescriptionGenerationTimedOut");
  }
  return t("toolDescriptionGenerationFailed");
}

export async function updateTemplateToolDescriptionAction(serverSlug: string, input: unknown) {
  await requireCan("manage", "McpServer");
  const parsed = PersistManualInputSchema.parse(input);
  const t = await getTranslations("Errors");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server?.templateId) throw new Error(t("toolDescriptionOverridesDisabled"));
  assertToolDescriptionOverridesEnabled(
    server.templateId,
    server.parameterValues ?? {},
    parsed.toolName,
    t,
  );
  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: server.id,
      params: { subtype: "tool_description.update", ...parsed },
    },
    async () => {
      const updated = await updateTemplateToolDescriptionOverride(
        serverSlug,
        parsed.toolName,
        parsed.override,
      );
      if (!updated) throw new Error(`mcp_server ${serverSlug} not found`);
      revalidatePath("/mcp-servers");
      revalidatePath(`/mcp-servers/${serverSlug}`);
      return updated;
    },
  );
}

export async function revertTemplateToolDescriptionAction(serverSlug: string, toolName: string) {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Errors");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server?.templateId) throw new Error(t("toolDescriptionOverridesDisabled"));
  assertToolDescriptionOverridesEnabled(
    server.templateId,
    server.parameterValues ?? {},
    toolName,
    t,
  );

  return withAudit(
    {
      action: "admin.mcp_server.update",
      targetType: "mcp_server",
      targetId: server.id,
      params: { subtype: "tool_description.revert", toolName },
    },
    async () => {
      const updated = await updateTemplateToolDescriptionOverride(serverSlug, toolName, {
        description: "",
        source: "manual",
      });
      if (!updated) throw new Error(`mcp_server ${serverSlug} not found`);
      revalidatePath("/mcp-servers");
      revalidatePath(`/mcp-servers/${serverSlug}`);
      return updated;
    },
  );
}
