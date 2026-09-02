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
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { pageTypeForKind, type SourceDocumentKind } from "@/lib/mcp/page-type-kinds";
import { humanizeTimestamp } from "@/lib/mcp/render-text";
import type { ToolDefinition } from "@/lib/mcp/types";
import { registerScopeCardApp, SCOPE_CARD_RESOURCE_URI } from "./result-apps";
import { TOOL_KIND_METADATA } from "./tool-metadata";
import {
  summarizeCollectionDatasets,
  type DatasetDimension,
  type DatasetSummary,
} from "./collection-tables/summary";

export const DESCRIBE_SCOPE_KIND = "describe_scope";

/** Default wire name — self-descriptive in a host's tool list. */
export const DESCRIBE_SCOPE_DEFAULT_NAME = "what_i_can_help_with";

export const DescribeScopeConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type DescribeScopeConfig = z.infer<typeof DescribeScopeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Describe what this assistant can help with: lists every knowledge space it can search, with a plain-language description of what each covers, example questions to try, document count, content types, how recently the content was updated, and any structured datasets it can query (each dataset's name, columns, and what its key columns actually cover — the distinct values or the min–max range). Call this when the user asks what you can do, what you know about, whether you can answer questions on some broad area, or how up to date your knowledge is. Present the result in the user's language — one short sentence per knowledge space plus a few example questions; when a space has datasets, name them, the columns they hold, and the values they cover (e.g. which municipalities, which metrics, which years). Describe only what is listed: do not claim to cover an entire external source, database, or topic when only specific datasets or documents are present — if a dataset's column has a single value, say it covers only that. Do not dump the raw JSON. Takes no input.";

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
  /**
   * Structured (csv/xlsx) datasets the space can query, each with its columns.
   * Their own dimension — NOT folded into `document_count`/`content_types`,
   * which stay searchable-document metrics. Empty when the space has no tables.
   */
  datasets: DatasetSummary[];
};

// Descriptions + a dozen questions per space; generous but bounded.
const RESPONSE_CAP_BYTES = 16_384;

export type BuildDescribeScopeArgs = {
  toolName: string;
  config: DescribeScopeConfig;
  title?: string;
  description?: string;
  /**
   * Opt-in (`resultUi` runtime policy): attach the scope-card MCP App. Only
   * the `_meta.ui.resourceUri` advertisement and the `ui://` resource are
   * gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export function buildDescribeScopeTool(args: BuildDescribeScopeArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[DESCRIBE_SCOPE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema: InputSchema.shape,
    register(server: McpServer) {
      if (args.resultUi) registerScopeCardApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema: InputSchema.shape,
          annotations,
          ...(args.resultUi ? { _meta: { ui: { resourceUri: SCOPE_CARD_RESOURCE_URI } } } : {}),
        },
        async () => {
          const spaces = capSpaces(
            await describeScope(args.config.collectionIds),
            RESPONSE_CAP_BYTES,
          );
          // Two channels: readable markdown in the text block (what chat hosts
          // render verbatim and the model reads first), lossless data in
          // structuredContent. Mirrors the management/metadata tools — never
          // dump raw JSON into the text block.
          return {
            content: [{ type: "text", text: presentSpaces(spaces) }],
            structuredContent: { count: spaces.length, knowledge_spaces: spaces },
          };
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

  // Datasets are `uploaded_file` rows (not `source_document`), so they need a
  // second pass — without it a dataset-only space looks empty and the model
  // overclaims the upstream source.
  const datasetsByCollection = await summarizeCollectionDatasets(collectionIds);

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
        datasets: datasetsByCollection.get(row.id) ?? [],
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

/**
 * Shed detail until the JSON payload fits the cap: example questions first,
 * then dataset columns (keep the dataset NAMES — cheap and high-value), then
 * drop trailing spaces.
 */
function capSpaces(spaces: KnowledgeSpaceRecord[], cap: number): KnowledgeSpaceRecord[] {
  let working = spaces;
  while (true) {
    const size = Buffer.byteLength(
      JSON.stringify({ count: working.length, knowledge_spaces: working }),
      "utf8",
    );
    if (size <= cap || working.length === 0) return working;
    if (working.some((s) => s.example_questions.length > 0)) {
      working = working.map((s) => ({ ...s, example_questions: [] }));
    } else if (working.some((s) => s.datasets.some((d) => d.dimensions !== undefined))) {
      // Drop the (queried) value profiles before the cheaper name/columns.
      working = working.map((s) => ({
        ...s,
        datasets: s.datasets.map(({ dimensions: _drop, ...d }) => d),
      }));
    } else if (working.some((s) => s.datasets.some((d) => d.columns.length > 0))) {
      working = working.map((s) => ({
        ...s,
        datasets: s.datasets.map((d) => ({ ...d, columns: [] })),
      }));
    } else {
      working = working.slice(0, -1);
    }
  }
}

/** Plural English labels for the content-type mix. Tool output is English-only (see CLAUDE.md i18n scope). */
const CONTENT_TYPE_LABELS: Record<PageType, [singular: string, plural: string]> = {
  web_page: ["web page", "web pages"],
  file: ["file", "files"],
  e_service: ["e-service", "e-services"],
  document: ["document", "documents"],
  feed_entry: ["feed entry", "feed entries"],
  curated: ["curated document", "curated documents"],
};

function contentTypeSummary(types: Partial<Record<PageType, number>>): string {
  const parts = (Object.entries(types) as [PageType, number][])
    .filter(([, n]) => n > 0)
    .map(([type, n]) => {
      const [singular, plural] = CONTENT_TYPE_LABELS[type];
      return `${n} ${n === 1 ? singular : plural}`;
    });
  return parts.join(", ");
}

/** `Name — N rows (col1, col2, …)` — the name + columns carry "what's in it". */
function datasetSummaryLine(d: DatasetSummary): string {
  const rows = `${d.rows.toLocaleString("en-US")} row${d.rows === 1 ? "" : "s"}`;
  const cols = d.columns.length > 0 ? ` (${d.columns.join(", ")})` : "";
  return `${d.name} — ${rows}${cols}`;
}

/** Values shown inline in the text block before eliding (full set stays in JSON). */
const MAX_SHOWN_VALUES = 12;

/** `column: a, b, c` for a value list, or `column: min–max` for a range. */
function dimensionLine(dim: DatasetDimension): string {
  if ("range" in dim) return `${dim.column}: ${dim.range.min}–${dim.range.max}`;
  const shown = dim.values.slice(0, MAX_SHOWN_VALUES);
  const more = dim.values.length > shown.length ? `, … (${dim.distinct_count} values)` : "";
  return `${dim.column}: ${shown.join(", ")}${more}`;
}

/**
 * Render the knowledge spaces as compact markdown for the text block. The model
 * reads this first and reformats into the user's language; chat hosts show it
 * verbatim in their tool-output panel. Labels stay English — MCP tool output is
 * out of i18n scope.
 */
function presentSpaces(spaces: KnowledgeSpaceRecord[]): string {
  if (spaces.length === 0) {
    return "No knowledge spaces are reachable yet — nothing to search.";
  }
  const blocks = spaces.map((space) => {
    const lines = [`### ${space.name}`];
    lines.push(space.description ?? "_No description provided._");
    const stats: string[] = [];
    if (space.document_count > 0) {
      const mix = contentTypeSummary(space.content_types);
      stats.push(
        `${space.document_count} document${space.document_count === 1 ? "" : "s"}${mix ? ` (${mix})` : ""}`,
      );
    } else {
      stats.push("no content yet");
    }
    if (space.last_updated) stats.push(`updated ${humanizeTimestamp(space.last_updated)}`);
    lines.push("", stats.join(" · "));
    if (space.datasets.length > 0) {
      lines.push("", "Datasets:");
      for (const d of space.datasets) {
        lines.push(`- ${datasetSummaryLine(d)}`);
        // The value profile (what each key column actually covers) — the signal
        // that stops the assistant offering values the dataset can't resolve.
        for (const dim of d.dimensions ?? []) lines.push(`  - ${dimensionLine(dim)}`);
      }
    }
    if (space.example_questions.length > 0) {
      lines.push("", "Example questions:");
      lines.push(...space.example_questions.map((q) => `- ${q}`));
    }
    return lines.join("\n");
  });
  const heading = `I can help with ${spaces.length} knowledge space${spaces.length === 1 ? "" : "s"}:`;
  return [heading, "", blocks.join("\n\n")].join("\n");
}
