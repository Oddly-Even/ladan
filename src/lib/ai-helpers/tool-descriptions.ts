import { generateText } from "ai";
import { eq, inArray, or, type SQL } from "drizzle-orm";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import { collection, collectionSource, crawlSource } from "@/lib/db/schema";
import { getMcpTemplate } from "@/lib/mcp/templates";
import type { TemplateToolDef } from "@/lib/mcp/templates";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { usageMetadata } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { UsageAttribution } from "@/lib/usage/types";

const MAX_DESCRIPTION_CHARS = 1000;
const HELPER_GENERATE_TIMEOUT_MS = 45_000;
const MAX_CONTEXT_COLLECTIONS = 8;
const MAX_CONTEXT_SOURCE_ROWS = 40;
const MAX_CONTEXT_SOURCE_URLS_PER_COLLECTION = 5;
const MAX_CONTEXT_SOURCE_URL_CHARS = 180;

export type PendingCollectionContext = {
  slug: string;
  name: string;
  sourceUrl?: string;
  crawlType?: "crawl" | "sitemap" | "open_eplatform";
};

export type ToolDescriptionContextInput = {
  templateId: string;
  serverName: string;
  serverSlug: string;
  parameterValues: Record<string, unknown>;
  toolName?: string;
  pendingCollections?: PendingCollectionContext[];
};

export type ToolDescriptionDraft =
  | {
      ok: true;
      toolName: string;
      description: string;
      modelId: string;
      generatedAt: string;
    }
  | { ok: false; reason: "no_helper_model" | "template_not_found" | "tool_not_found" };

export type ToolDescriptionContext = {
  templateId: string;
  templateName: string;
  serverName: string;
  serverSlug: string;
  toolName: string;
  toolKind: string;
  toolTitle: string;
  defaultDescription: string;
  parameterValues: Record<string, unknown>;
  collections: Array<{
    slug: string;
    name: string;
    crawlTypes: string[];
    sourceUrls: string[];
  }>;
};

export class ToolDescriptionGenerationError extends Error {
  constructor(
    public readonly reason: "timeout" | "provider_error",
    options?: ErrorOptions,
  ) {
    super(
      reason === "timeout"
        ? "Tool description generation timed out"
        : "Tool description generation failed",
      options,
    );
    this.name = "ToolDescriptionGenerationError";
  }
}

export function buildToolDescriptionPrompt(ctx: ToolDescriptionContext): {
  system: string;
  prompt: string;
} {
  const collectionLines =
    ctx.collections.length === 0
      ? ["- No collection/source context is available."]
      : ctx.collections.map((c) => {
          const types = c.crawlTypes.length ? c.crawlTypes.join(", ") : "unknown source type";
          const urls = c.sourceUrls.length ? c.sourceUrls.join(", ") : "no source URL yet";
          return `- ${c.name} (${c.slug}); source types: ${types}; sources: ${urls}`;
        });

  const system =
    "You write MCP tool descriptions for other LLMs. " +
    "Return only the final English description, no markdown, no quotes, no preamble. " +
    "Be specific about the tool's knowledge boundary and when the LLM should use it.";

  const prompt = [
    "Write a concise LLM-facing MCP tool description.",
    "",
    `Server: ${ctx.serverName} (/mcp/${ctx.serverSlug})`,
    `Template: ${ctx.templateName} (${ctx.templateId})`,
    `Tool: ${ctx.toolTitle} (${ctx.toolName}, kind: ${ctx.toolKind})`,
    "",
    "Default tool contract:",
    ctx.defaultDescription,
    "",
    "Available knowledge/source context:",
    ...collectionLines,
    "",
    "Operator parameters:",
    JSON.stringify(ctx.parameterValues, null, 2),
    "",
    "Requirements:",
    "- Mention what domain/source content this tool searches or operates on.",
    "- Say when to use it and when not to use it.",
    "- Mention the response shape only if useful for tool choice.",
    `- Keep it under ${MAX_DESCRIPTION_CHARS} characters.`,
  ].join("\n");

  return { system, prompt };
}

export async function generateToolDescriptionDraft(
  input: ToolDescriptionContextInput,
  deps: {
    buildChatModel?: (providerCredentialId: string, modelName: string) => Promise<LanguageModelV3>;
  } = {},
): Promise<ToolDescriptionDraft> {
  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const context = await buildToolDescriptionContext(input);
  if (!context) {
    const template = getMcpTemplate(input.templateId);
    return { ok: false, reason: template ? "tool_not_found" : "template_not_found" };
  }

  const resolved = await resolveCompletionModel(helper.id);
  const chatModel = deps.buildChatModel
    ? await deps.buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);
  const { system, prompt } = buildToolDescriptionPrompt(context);
  const attribution: UsageAttribution = {
    phase: "helper-generate",
    toolName: context.toolName,
  };

  return withLlmSpan("helper-generate", async () => {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HELPER_GENERATE_TIMEOUT_MS);
    const result = await generateText({
      model: chatModel,
      system,
      prompt,
      temperature: 0.2,
      maxOutputTokens: 220,
      abortSignal: controller.signal,
      experimental_telemetry: {
        isEnabled: true,
        functionId: "helper-generate",
        metadata: usageMetadata(attribution),
      },
    })
      .catch((err: unknown) => {
        throw new ToolDescriptionGenerationError(
          controller.signal.aborted || isAbortError(err) ? "timeout" : "provider_error",
          { cause: err },
        );
      })
      .finally(() => clearTimeout(timeout));
    const latencyMs = Date.now() - startedAt;
    await recordLlmUsage({
      kind: "complete",
      provider: resolved.providerKind,
      modelKind: "completion",
      modelId: resolved.completionModelId,
      modelName: resolved.modelName,
      pricing: resolved.pricing,
      tokens: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cachedInputTokens: result.usage.inputTokenDetails?.cacheReadTokens,
        reasoningTokens: result.usage.outputTokenDetails?.reasoningTokens,
      },
      latencyMs,
      attribution,
    });

    return {
      ok: true,
      toolName: context.toolName,
      description: sanitizeDescription(result.text),
      modelId: resolved.completionModelId,
      generatedAt: new Date().toISOString(),
    };
  });
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

export async function buildToolDescriptionContext(
  input: ToolDescriptionContextInput,
): Promise<ToolDescriptionContext | null> {
  const template = getMcpTemplate(input.templateId);
  if (!template) return null;
  const toolDefs = template.materialize(input.parameterValues);
  const selected =
    (input.toolName
      ? toolDefs.find((tool) => (tool.name ?? tool.kind) === input.toolName)
      : null) ?? toolDefs[0];
  if (!selected) return null;

  const toolName = selected.name ?? selected.kind;
  const meta = TOOL_KIND_METADATA[selected.kind];
  const collectionRefs = collectionRefsForTool(selected);
  const collections = await loadCollectionContexts(collectionRefs, input.pendingCollections ?? []);

  return {
    templateId: template.id,
    templateName: template.name,
    serverName: input.serverName,
    serverSlug: input.serverSlug,
    toolName,
    toolKind: selected.kind,
    toolTitle: selected.title ?? meta?.defaultTitle ?? toolName,
    defaultDescription: meta?.defaultDescription ?? selected.description ?? "",
    parameterValues: input.parameterValues,
    collections,
  };
}

function collectionRefsForTool(tool: TemplateToolDef): string[] {
  if ("collections" in tool && Array.isArray(tool.collections)) return tool.collections;
  if ("pinnedCollectionIds" in tool && Array.isArray(tool.pinnedCollectionIds)) {
    return tool.pinnedCollectionIds;
  }
  return [];
}

async function loadCollectionContexts(
  refs: string[],
  pending: PendingCollectionContext[],
): Promise<ToolDescriptionContext["collections"]> {
  const pendingBySlug = new Map(pending.map((p) => [p.slug, p]));
  const out = new Map<string, ToolDescriptionContext["collections"][number]>();
  for (const p of pending.slice(0, MAX_CONTEXT_COLLECTIONS)) {
    out.set(p.slug, {
      slug: p.slug,
      name: p.name,
      crawlTypes: p.crawlType ? [p.crawlType] : [],
      sourceUrls: p.sourceUrl ? [trimContextUrl(p.sourceUrl)] : [],
    });
  }
  const lookup = refs.filter((ref) => !pendingBySlug.has(ref)).slice(0, MAX_CONTEXT_COLLECTIONS);
  if (lookup.length === 0) return [...out.values()];

  const uuidRefs = lookup.filter((ref) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(ref));
  const slugRefs = lookup.filter((ref) => !uuidRefs.includes(ref));
  const filters: SQL[] = [
    uuidRefs.length ? inArray(collection.id, uuidRefs) : undefined,
    slugRefs.length ? inArray(collection.slug, slugRefs) : undefined,
  ].filter((v): v is SQL => Boolean(v));
  if (filters.length === 0) return [...out.values()];

  const rows = await db
    .select({
      slug: collection.slug,
      name: collection.name,
      crawlType: crawlSource.crawlType,
      sourceUrl: crawlSource.url,
    })
    .from(collection)
    .leftJoin(collectionSource, eq(collectionSource.collectionId, collection.id))
    .leftJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(filters.length === 1 ? filters[0]! : or(...filters))
    .limit(MAX_CONTEXT_SOURCE_ROWS);

  for (const row of rows) {
    const existing =
      out.get(row.slug) ??
      ({
        slug: row.slug,
        name: row.name,
        crawlTypes: [],
        sourceUrls: [],
      } satisfies ToolDescriptionContext["collections"][number]);
    if (row.crawlType && !existing.crawlTypes.includes(row.crawlType)) {
      existing.crawlTypes.push(row.crawlType);
    }
    const sourceUrl = row.sourceUrl ? trimContextUrl(row.sourceUrl) : null;
    if (
      sourceUrl &&
      existing.sourceUrls.length < MAX_CONTEXT_SOURCE_URLS_PER_COLLECTION &&
      !existing.sourceUrls.includes(sourceUrl)
    ) {
      existing.sourceUrls.push(sourceUrl);
    }
    out.set(row.slug, existing);
  }
  return [...out.values()];
}

function trimContextUrl(url: string): string {
  return url.length > MAX_CONTEXT_SOURCE_URL_CHARS
    ? `${url.slice(0, MAX_CONTEXT_SOURCE_URL_CHARS - 3)}...`
    : url;
}

function sanitizeDescription(text: string): string {
  return text
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, MAX_DESCRIPTION_CHARS)
    .trim();
}

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}
