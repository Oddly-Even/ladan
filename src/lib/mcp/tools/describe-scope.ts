/**
 * `describe_scope` tool kind — the assistant's self-description, the
 * front-of-house answer to "Vad kan du hjälpa mig med?".
 *
 * End users only ever experience Ladan through their chat assistant, and the
 * single biggest adoption gap is that nobody tells them what the assistant
 * actually knows. This tool lets the model answer that question with live
 * data instead of guesses: per reachable knowledge space it returns the
 * operator-authored audience description + example questions
 * (`collection.audience_description` / `collection.example_questions`) plus
 * derived stats — document count, content-type mix, and freshness. Like
 * `list_recent_changes` it is a metadata listing: no query, no embedding, no
 * model.
 *
 * Scope IS the config: the build step pins `collectionIds` (template
 * collections or the grant's collection ceiling), so the tool can only ever
 * describe what its caller can already search. That is why the kind is
 * always-on / un-bundled in `capabilities.ts`.
 *
 * Wire name defaults to `what_i_can_help_with` — self-descriptive in a host's
 * tool list, which matters more than symmetry with the kind name here.
 */
import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { pageTypeForKind, type SourceDocumentKind } from "@/lib/mcp/page-type-kinds";
import type { ToolDefinition } from "@/lib/mcp/types";

export const DESCRIBE_SCOPE_KIND = "describe_scope";

/** Default wire name — self-descriptive in a host's tool list. */
export const DESCRIBE_SCOPE_DEFAULT_NAME = "what_i_can_help_with";

export const DescribeScopeConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type DescribeScopeConfig = z.infer<typeof DescribeScopeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Describe what this assistant can help with: lists every knowledge space it can search, with a plain-language description of what each covers, example questions to try, document count, content types, and how recently the content was updated. Call this when the user asks what you can do, what you know about, whether you can answer questions on some broad area, or how up to date your knowledge is. Present the result in the user's language — one short sentence per knowledge space plus a few example questions; do not dump the raw JSON. Takes no input.";

const InputSchema = z.object({});

/** One knowledge space in the response. snake_case like the other metadata listings. */
export type KnowledgeSpaceRecord = {
  name: string;
  /** Operator-authored audience description (org language); null when unset. */
  description: string | null;
  /** Operator-authored "try asking" suggestions (org language). */
  example_questions: string[];
  document_count: number;
  /** Document count per `PageType` — what KIND of content lives here. */
  content_types: Partial<Record<PageType, number>>;
  /** Most recent content (re)index across the space (ISO-8601); null when empty. */
  last_updated: string | null;
};

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// Descriptions + a dozen questions per space; generous but bounded.
const RESPONSE_CAP_BYTES = 16_384;

export type BuildDescribeScopeArgs = {
  toolName: string;
  config: DescribeScopeConfig;
  title?: string;
  description?: string;
};

export function buildDescribeScopeTool(args: BuildDescribeScopeArgs): ToolDefinition {
  const title = args.title ?? "What I can help with";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: InputSchema.shape,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema: InputSchema.shape, annotations: READ_ONLY_ANNOTATIONS },
        async () => {
          const spaces = await describeScope(args.config.collectionIds);
          const text = capJson(spaces, RESPONSE_CAP_BYTES);
          return { content: [{ type: "text", text }] };
        },
      );
    },
  };
}

/**
 * The scope query: one row per (collection, document kind) with count +
 * max(indexed_at), aggregated in JS into per-space records. LEFT JOIN so an
 * empty knowledge space still appears — "this space exists but has no content
 * yet" is honest signal, not noise. Only `ready` documents count.
 */
export async function describeScope(collectionIds: string[]): Promise<KnowledgeSpaceRecord[]> {
  const rows = await db
    .select({
      id: collection.id,
      name: collection.name,
      audienceDescription: collection.audienceDescription,
      exampleQuestions: collection.exampleQuestions,
      kind: sourceDocument.kind,
      documentCount: sql<number>`COUNT(${sourceDocument.id})::int`,
      lastIndexedAt: sql<Date | null>`MAX(${sourceDocument.indexedAt})`.mapWith(
        sourceDocument.indexedAt,
      ),
    })
    .from(collection)
    .leftJoin(
      sourceDocument,
      and(eq(sourceDocument.collectionId, collection.id), eq(sourceDocument.status, "ready")),
    )
    .where(inArray(collection.id, collectionIds))
    .groupBy(collection.id, sourceDocument.kind)
    .orderBy(collection.name);

  const bySpace = new Map<string, KnowledgeSpaceRecord>();
  for (const row of rows) {
    let space = bySpace.get(row.id);
    if (!space) {
      space = {
        name: row.name,
        description: row.audienceDescription,
        example_questions: row.exampleQuestions ?? [],
        document_count: 0,
        content_types: {},
        last_updated: null,
      };
      bySpace.set(row.id, space);
    }
    if (row.kind === null || row.documentCount === 0) continue;
    const type = pageTypeForKind(row.kind as SourceDocumentKind);
    space.document_count += row.documentCount;
    space.content_types[type] = (space.content_types[type] ?? 0) + row.documentCount;
    if (row.lastIndexedAt) {
      const iso = row.lastIndexedAt.toISOString();
      if (!space.last_updated || iso > space.last_updated) space.last_updated = iso;
    }
  }
  return [...bySpace.values()];
}

/** Drop example questions, then trailing spaces, until the payload fits the cap. */
function capJson(spaces: KnowledgeSpaceRecord[], cap: number): string {
  let working = spaces;
  while (true) {
    const candidate = JSON.stringify({ count: working.length, knowledge_spaces: working });
    if (Buffer.byteLength(candidate, "utf8") <= cap || working.length === 0) return candidate;
    if (working.some((s) => s.example_questions.length > 0)) {
      working = working.map((s) => ({ ...s, example_questions: [] }));
    } else {
      working = working.slice(0, -1);
    }
  }
}
