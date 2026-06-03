/**
 * Drafts an operator-facing description of an MCP server with the deployment
 * helper model. Unlike tool descriptions (LLM-facing, English, per-tool), this
 * is human-facing chrome for the admin UI — written in the operator's UI
 * locale and summarising the *whole* server. Works for all three server
 * shapes: template-backed, unified gateways, and freeform tool lists.
 *
 * The output is never sent over the `/mcp/{slug}` wire — it only feeds the
 * server listing, filtering, and detail page.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import { listToolsForMcpServer, type McpServerRow } from "@/lib/mcp/mcp-servers";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import {
  type HelperCompletionDeps,
  runHelperCompletion,
  sanitizeDescription,
} from "@/lib/ai-helpers/helper-completion";
import {
  collectionRefsForTool,
  loadCollectionContexts,
  type CollectionContext,
} from "@/lib/ai-helpers/tool-descriptions";

const MAX_SERVER_DESCRIPTION_CHARS = 2000;
const SERVER_DESCRIPTION_MAX_TOKENS = 400;

export type ServerDescriptionLocale = "sv" | "en";

export type ServerDescriptionDraft =
  | { ok: true; description: string; modelId: string; generatedAt: string }
  | { ok: false; reason: "no_helper_model" };

type ServerDescriptionContext = {
  serverName: string;
  serverSlug: string;
  kind: "template" | "gateway" | "freeform";
  templateName?: string;
  templateDescription?: string;
  tools: Array<{ name: string; title: string; kind: string; description: string }>;
  members: Array<{ name: string; prefix: string; templateId: string | null }>;
  collections: CollectionContext[];
};

export async function generateServerDescriptionDraft(
  input: { server: McpServerRow; locale: ServerDescriptionLocale },
  deps: HelperCompletionDeps = {},
): Promise<ServerDescriptionDraft> {
  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const context = await buildServerDescriptionContext(input.server);
  const { system, prompt } = buildServerDescriptionPrompt(context, input.locale);
  const completion = await runHelperCompletion(
    {
      helperModelId: helper.id,
      system,
      prompt,
      attribution: { phase: "helper-generate" },
      maxOutputTokens: SERVER_DESCRIPTION_MAX_TOKENS,
    },
    deps,
  );

  return {
    ok: true,
    description: sanitizeDescription(completion.text, MAX_SERVER_DESCRIPTION_CHARS),
    modelId: completion.modelId,
    generatedAt: completion.generatedAt,
  };
}

export async function buildServerDescriptionContext(
  server: McpServerRow,
): Promise<ServerDescriptionContext> {
  const base = {
    serverName: server.name,
    serverSlug: server.slug,
    tools: [] as ServerDescriptionContext["tools"],
    members: [] as ServerDescriptionContext["members"],
    collections: [] as CollectionContext[],
  };

  // Unified gateway: summarise the member servers it re-exposes.
  if (server.members && server.members.length > 0) {
    const ids = server.members.map((m) => m.serverId);
    const rows = await db
      .select({ id: mcpServer.id, name: mcpServer.name, templateId: mcpServer.templateId })
      .from(mcpServer)
      .where(inArray(mcpServer.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return {
      ...base,
      kind: "gateway",
      members: server.members.map((m) => ({
        name: byId.get(m.serverId)?.name ?? m.serverId,
        prefix: m.prefix,
        templateId: byId.get(m.serverId)?.templateId ?? null,
      })),
    };
  }

  // Template-backed: materialize the tool surface from the operator's params.
  if (server.templateId) {
    const template = getMcpTemplate(server.templateId);
    if (template) {
      let toolDefs: ReturnType<typeof template.materialize> = [];
      try {
        toolDefs = template.materialize(server.parameterValues ?? {});
      } catch {
        toolDefs = [];
      }
      const refs = new Set<string>();
      const tools = toolDefs.map((def) => {
        const name = def.name ?? def.kind;
        const meta = TOOL_KIND_METADATA[def.kind];
        for (const ref of collectionRefsForTool(def)) refs.add(ref);
        return {
          name,
          title: def.title ?? meta?.defaultTitle ?? name,
          kind: def.kind,
          description: meta?.defaultDescription ?? def.description ?? "",
        };
      });
      return {
        ...base,
        kind: "template",
        templateName: template.name,
        templateDescription: template.description,
        tools,
        collections: await loadCollectionContexts([...refs]),
      };
    }
  }

  // Freeform: read the persisted tool rows directly.
  const rows = await listToolsForMcpServer(server.id);
  const refs = new Set<string>();
  for (const row of rows) {
    const collectionId = (row.config as { collectionId?: unknown } | null)?.collectionId;
    if (typeof collectionId === "string") refs.add(collectionId);
  }
  return {
    ...base,
    kind: "freeform",
    tools: rows.map((row) => {
      const meta = TOOL_KIND_METADATA[row.toolKind];
      return {
        name: row.toolName,
        title: row.title ?? meta?.defaultTitle ?? row.toolName,
        kind: row.toolKind,
        description: row.description || meta?.defaultDescription || "",
      };
    }),
    collections: await loadCollectionContexts([...refs]),
  };
}

export function buildServerDescriptionPrompt(
  ctx: ServerDescriptionContext,
  locale: ServerDescriptionLocale,
): { system: string; prompt: string } {
  const language = locale === "sv" ? "Swedish" : "English";
  const system =
    `You write a short operator-facing description of an MCP server for a self-hosted admin console. ` +
    `Write in ${language}. Return only the description — one short paragraph (1-3 sentences), ` +
    `plain prose, no markdown, no quotes, no preamble. Describe what the server is for and what ` +
    `it lets a connected AI client do, so an operator can recognise and filter it in a list.`;

  const toolLines =
    ctx.tools.length === 0
      ? ["- (no tools materialized)"]
      : ctx.tools.map((tool) => `- ${tool.title} (${tool.name}): ${tool.description}`);

  const collectionLines =
    ctx.collections.length === 0
      ? ["- No collection/source context."]
      : ctx.collections.map((c) => {
          const types = c.crawlTypes.length ? c.crawlTypes.join(", ") : "unknown source type";
          const urls = c.sourceUrls.length ? c.sourceUrls.join(", ") : "no source URL yet";
          return `- ${c.name} (${c.slug}); source types: ${types}; sources: ${urls}`;
        });

  const lines = [`Server: ${ctx.serverName} (/mcp/${ctx.serverSlug})`, `Type: ${ctx.kind}`];
  if (ctx.templateName) {
    lines.push(`Template: ${ctx.templateName} — ${ctx.templateDescription ?? ""}`);
  }
  if (ctx.kind === "gateway") {
    lines.push("", "Member servers re-exposed under this gateway:");
    lines.push(
      ...(ctx.members.length === 0
        ? ["- (none)"]
        : ctx.members.map(
            (m) => `- ${m.name} (prefix ${m.prefix}${m.templateId ? `, ${m.templateId}` : ""})`,
          )),
    );
  } else {
    lines.push(
      "",
      "Tools exposed:",
      ...toolLines,
      "",
      "Knowledge/source context:",
      ...collectionLines,
    );
  }
  lines.push(
    "",
    "Requirements:",
    `- Write in ${language}.`,
    "- Say what content/domain the server covers and when an operator would reach for it.",
    `- Keep it under ${MAX_SERVER_DESCRIPTION_CHARS} characters; aim for 1-3 sentences.`,
  );

  return { system, prompt: lines.join("\n") };
}
