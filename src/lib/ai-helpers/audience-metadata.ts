/**
 * Drafts a collection's END-USER-FACING audience metadata
 * (`audience_description` + `example_questions`) with the deployment helper
 * model, so the operator gets a good starting point instead of a blank form.
 *
 * Unlike server descriptions (operator chrome, written in the UI locale),
 * this text is relayed verbatim to chat users by `describe_scope` and the
 * launch kit — so it is drafted in the ORG's language (`resolveOrgContext`,
 * the same convention as the launch kit) regardless of the operator's UI
 * locale. The draft is a suggestion: it fills the form, the operator reviews
 * and saves.
 *
 * Grounding context: the collection's name, its sources (types + URLs), and a
 * sample of ready document titles — enough for the model to say what the
 * space actually covers without reading bodies.
 */
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import {
  type HelperCompletionDeps,
  runHelperCompletion,
  sanitizeDescription,
} from "@/lib/ai-helpers/helper-completion";
import { loadCollectionContexts } from "@/lib/ai-helpers/tool-descriptions";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import {
  summarizeCollectionDatasets,
  type DatasetSummary,
} from "@/lib/mcp/tools/collection-tables/summary";

const MAX_DESCRIPTION_CHARS = 2000;
const MAX_QUESTIONS = 5;
const MAX_QUESTION_CHARS = 300;
const TITLE_SAMPLE_SIZE = 40;
const AUDIENCE_DRAFT_MAX_TOKENS = 500;

export type AudienceMetadataDraft =
  | {
      ok: true;
      audienceDescription: string;
      exampleQuestions: string[];
      modelId: string;
      generatedAt: string;
    }
  | { ok: false; reason: "no_helper_model" | "collection_not_found" | "no_content" };

/** The strict JSON shape the prompt asks for. */
const DraftJsonSchema = z.object({
  description: z.string().min(1),
  questions: z.array(z.string().min(1)).max(MAX_QUESTIONS).default([]),
});

export async function generateAudienceMetadataDraft(
  input: { collectionSlug: string },
  deps: HelperCompletionDeps = {},
): Promise<AudienceMetadataDraft> {
  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const [row] = await db
    .select({ id: collection.id, slug: collection.slug, name: collection.name })
    .from(collection)
    .where(eq(collection.slug, input.collectionSlug))
    .limit(1);
  if (!row) return { ok: false, reason: "collection_not_found" };

  const [contexts, titles, datasetsByCollection, org] = await Promise.all([
    loadCollectionContexts([row.slug]),
    sampleDocumentTitles(row.id),
    summarizeCollectionDatasets([row.id]),
    resolveOrgContext(),
  ]);
  const sources = contexts[0];
  const datasets = datasetsByCollection.get(row.id) ?? [];
  if (titles.length === 0 && datasets.length === 0 && (sources?.sourceUrls.length ?? 0) === 0) {
    return { ok: false, reason: "no_content" };
  }

  const language = org.language === "sv" ? "Swedish" : "English";
  const system =
    `You draft end-user-facing copy for a knowledge space inside an organization's AI assistant. ` +
    `The audience is non-technical employees. Write in ${language}, plain and concrete, no jargon. ` +
    `Return ONLY a JSON object, no markdown fences, no preamble, with exactly these keys: ` +
    `"description" (1-2 sentences: what questions this knowledge space helps answer) and ` +
    `"questions" (2-${MAX_QUESTIONS} short example questions a real employee or citizen would ask, ` +
    `answerable from the listed content). Base everything on the provided context — do not invent ` +
    `topics the titles and sources do not support, and do not imply the space covers an entire ` +
    `external source or database when only the specific datasets and documents listed are present.`;

  const lines = [
    `Knowledge space: ${row.name}`,
    org.organizationName ? `Organization: ${org.organizationName}` : null,
    sources && sources.sourceUrls.length > 0
      ? `Sources (${sources.crawlTypes.join(", ") || "unknown type"}): ${sources.sourceUrls.join(", ")}`
      : null,
    "",
    titles.length > 0 ? `Sample of document titles (${titles.length}):` : "No documents yet.",
    ...titles.map((t) => `- ${t}`),
    ...datasetLines(datasets),
  ].filter((l): l is string => l !== null);

  const completion = await runHelperCompletion(
    {
      helperModelId: helper.id,
      system,
      prompt: lines.join("\n"),
      attribution: { phase: "helper-draft" },
      featureKey: "operator-assist",
      maxOutputTokens: AUDIENCE_DRAFT_MAX_TOKENS,
    },
    deps,
  );

  const parsed = parseDraftJson(completion.text);
  return {
    ok: true,
    audienceDescription: sanitizeDescription(parsed.description, MAX_DESCRIPTION_CHARS),
    exampleQuestions: parsed.questions
      .map((q) => q.trim())
      .filter((q) => q.length > 0)
      .map((q) => q.slice(0, MAX_QUESTION_CHARS))
      .slice(0, MAX_QUESTIONS),
    modelId: completion.modelId,
    generatedAt: completion.generatedAt,
  };
}

/**
 * Grounding lines for the space's structured datasets (name + columns) — what
 * tabular content the space actually holds. Empty when there are no datasets,
 * so it contributes nothing to the prompt for prose-only spaces.
 */
function datasetLines(datasets: DatasetSummary[]): string[] {
  if (datasets.length === 0) return [];
  return [
    "",
    `Datasets (${datasets.length}):`,
    ...datasets.map((d) =>
      d.columns.length > 0 ? `- ${d.name} (columns: ${d.columns.join(", ")})` : `- ${d.name}`,
    ),
  ];
}

/** Recent ready documents, deduped by title — what the space actually contains. */
async function sampleDocumentTitles(collectionId: string): Promise<string[]> {
  const rows = await db
    .select({ title: sourceDocument.title })
    .from(sourceDocument)
    .where(and(eq(sourceDocument.collectionId, collectionId), eq(sourceDocument.status, "ready")))
    .orderBy(desc(sourceDocument.indexedAt))
    .limit(TITLE_SAMPLE_SIZE * 2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    const title = r.title?.trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    out.push(title);
    if (out.length >= TITLE_SAMPLE_SIZE) break;
  }
  return out;
}

/**
 * Tolerant JSON extraction: models occasionally wrap the object in fences or
 * prose despite instructions. Find the outermost object and validate it.
 */
export function parseDraftJson(text: string): z.infer<typeof DraftJsonSchema> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("helper returned no JSON object");
  return DraftJsonSchema.parse(JSON.parse(text.slice(start, end + 1)));
}
