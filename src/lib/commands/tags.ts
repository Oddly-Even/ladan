/**
 * AI-assisted tagging with a controlled vocabulary — shared by the web actions
 * (`src/app/actions/tags.ts`) and the management MCP ops. Mirrors the
 * gap-remediation assistant: read-only `suggest*` asks the deployment helper
 * model for a proposal and HYDRATES it against source-of-truth (slugify keys,
 * drop anything not in the approved vocabulary); `apply*` composes existing
 * audited commands plus, for the vocabulary, one `admin.tag_vocabulary.update`
 * row.
 *
 * The bound on the unique-tag count is structural: `suggestResourceTags`
 * classifies ONLY against the approved vocabulary, and the hydrator drops any
 * key the model invents — so assignment can never grow the tag set.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { Subject } from "@/lib/auth/rbac";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { listCollectionsWithStats, loadCollectionById } from "@/lib/providers/collections";
import { listAllCrawlSources, loadCrawlSource } from "@/lib/sources/crawl-sources";
import {
  consolidateTagKey,
  deleteVocabulary,
  listVocabulary,
  loadApprovedByKeys,
  loadVocabularyByKey,
  tagUsageCounts,
  upsertVocabulary,
  vocabularyKey,
  type TagUsage,
  type TagVocabularyFacet,
  type TagVocabularyRow,
} from "@/lib/tag-vocabulary";
import {
  ResourceTagProposalSchema,
  TagFacetSchema,
  VocabularyProposalSchema,
  type AddVocabularyEntry,
  type ApplyResourceTags,
  type ApplyVocabulary,
  type ResourceTagProposal,
  type SetDocumentTags,
  type SuggestResourceTags,
  type SuggestVocabulary,
  type TaggableResourceType,
  type VocabularyProposal,
} from "@/lib/schemas/tag-vocabulary";
import { partitionApprovedTagKeys, replaceDocumentTags } from "@/lib/document-tags";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { actorFields } from "./audit";
import { setCollectionTagsCommand } from "./collections";
import { setSourceTagsCommand } from "./sources";

/** RBAC subject for assignment on a taggable resource. */
function subjectFor(resourceType: TaggableResourceType): Subject {
  return resourceType === "collection" ? "Collection" : "Source";
}

// ---------------------------------------------------------------------------
// List vocabulary (read)
// ---------------------------------------------------------------------------

export type ListTagVocabularyResult = {
  vocabulary: TagVocabularyRow[];
  usage: TagUsage[];
};

export async function listTagVocabularyCommand(
  authz: AuthzContext,
): Promise<ListTagVocabularyResult> {
  authz.require("read", "Tag");
  const [vocabulary, usage] = await Promise.all([listVocabulary(), tagUsageCounts()]);
  return { vocabulary, usage };
}

const VALID_FACETS = new Set<TagVocabularyFacet>(TagFacetSchema.options);

// ---------------------------------------------------------------------------
// Suggest vocabulary
// ---------------------------------------------------------------------------

export type VocabularyCandidate = {
  key: string;
  label: string;
  description: string | null;
  facet: TagVocabularyFacet | null;
  /** Existing off-vocabulary keys this canonical tag should absorb on approval. */
  mergeFrom: string[];
};

export type SuggestVocabularyResult =
  | { ok: false; reason: "no_helper_model" }
  | { ok: true; candidates: VocabularyCandidate[]; generatedByModelId: string };

const VOCAB_SYSTEM_PROMPT = [
  "You design a SMALL, controlled tag vocabulary for a Swedish public-sector knowledge platform.",
  "You are given the knowledge spaces and web sources in the deployment, plus the free-form tags",
  "already in use. Propose a concise, non-overlapping set of canonical tags that would let an",
  "operator organise and filter this corpus.",
  "",
  "Rules:",
  "- Stay at or below the requested maximum. Fewer, broader, reusable tags beat many narrow ones.",
  "- Prefer Swedish labels that match how a municipal operator speaks.",
  "- Reuse / consolidate the existing free-form tags: when several mean the same thing, propose ONE",
  "  canonical tag and list the others in `mergeFrom` so they get absorbed.",
  "- Give each tag a one-line `description` and, when natural, a `facet`: 'topic' (subject domain),",
  "  'content-type' (e.g. regulation, FAQ, news), or 'audience' (who it serves).",
  "- Do not invent tags for domains absent from the corpus.",
].join("\n");

export async function suggestTagVocabularyCommand(
  authz: AuthzContext,
  input: SuggestVocabulary,
): Promise<SuggestVocabularyResult> {
  authz.require("manage", "Tag");

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const [spaces, sources, approved, usage] = await Promise.all([
    listCollectionsWithStats(),
    listAllCrawlSources(),
    listVocabulary({ status: "approved" }),
    tagUsageCounts(),
  ]);

  const spacesContext = spaces.map((s) => ({
    name: s.name,
    description: s.audienceDescription ?? undefined,
    exampleQuestions: (s.exampleQuestions ?? []).slice(0, 4),
  }));
  const sourcesContext = sources.slice(0, 200).map((s) => ({ url: s.url, crawlType: s.crawlType }));
  const existingTags = usage.map((u) => ({ key: u.key, label: u.label, count: u.count }));
  const approvedKeys = approved.map((a) => a.key);

  const { object, modelId } = await runHelperObject({
    helperModelId: helper.id,
    schema: VocabularyProposalSchema,
    system: VOCAB_SYSTEM_PROMPT,
    prompt: [
      input.goal ? `Operator steer: ${input.goal}` : "",
      `Propose at most ${input.maxTags} canonical tags.`,
      "",
      `Knowledge spaces (JSON):\n${JSON.stringify(spacesContext)}`,
      `Web sources (sample, JSON):\n${JSON.stringify(sourcesContext)}`,
      `Free-form tags already in use (JSON):\n${JSON.stringify(existingTags)}`,
      `Already-approved canonical keys (do not re-propose): ${approvedKeys.join(", ") || "(none)"}`,
    ]
      .filter(Boolean)
      .join("\n"),
    attribution: { phase: "tag-vocabulary" },
    featureKey: "operator-assist",
  });

  const candidates = hydrateVocabulary(object, {
    maxTags: input.maxTags,
    approvedKeys: new Set(approvedKeys),
    knownTagKeys: new Set(usage.map((u) => u.key)),
  });

  return { ok: true, candidates, generatedByModelId: modelId };
}

/**
 * Re-resolve a raw taxonomy proposal: slugify keys, drop blanks / already-approved
 * keys, dedupe, clamp to `maxTags`, validate facets, and keep only `mergeFrom`
 * entries that are real off-vocabulary tag keys. Pure (no DB / no LLM).
 */
export function hydrateVocabulary(
  raw: VocabularyProposal,
  ctx: { maxTags: number; approvedKeys: Set<string>; knownTagKeys: Set<string> },
): VocabularyCandidate[] {
  const out: VocabularyCandidate[] = [];
  const seen = new Set<string>();

  for (const tag of raw.tags) {
    const label = tag.label?.trim();
    if (!label) continue;
    const key = vocabularyKey(tag.key?.trim() || label);
    if (!key || seen.has(key) || ctx.approvedKeys.has(key)) continue;
    seen.add(key);

    const facet =
      tag.facet && VALID_FACETS.has(tag.facet as TagVocabularyFacet)
        ? (tag.facet as TagVocabularyFacet)
        : null;
    const mergeFrom = (tag.mergeFrom ?? [])
      .map((k) => vocabularyKey(k))
      .filter((k) => k && k !== key && ctx.knownTagKeys.has(k));

    out.push({
      key,
      label: label.slice(0, 60),
      description: tag.description?.trim().slice(0, 500) || null,
      facet,
      mergeFrom: [...new Set(mergeFrom)],
    });
    if (out.length >= ctx.maxTags) break;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Add vocabulary entry (manual)
// ---------------------------------------------------------------------------

export type AddVocabularyEntryResult =
  | { ok: true; key: string; label: string }
  | { ok: false; reason: "exists"; key: string };

/**
 * Hand-add one canonical tag straight into the approved vocabulary — the
 * operator path next to the AI suggest→approve flow. The key is derived from
 * the label (same slugging as the hydrator). An existing candidate row is
 * promoted; an existing approved key is reported back instead of silently
 * overwritten.
 */
export async function addTagVocabularyEntryCommand(
  authz: AuthzContext,
  input: AddVocabularyEntry,
): Promise<AddVocabularyEntryResult> {
  authz.require("manage", "Tag");

  const label = input.label.trim();
  const key = vocabularyKey(label);
  const existing = await loadVocabularyByKey(key);
  if (existing && existing.status === "approved") return { ok: false, reason: "exists", key };

  await withAudit(
    {
      action: "admin.tag_vocabulary.update",
      ...actorFields(authz),
      targetType: "tag_vocabulary",
      targetId: null,
      params: { add: key },
    },
    () =>
      upsertVocabulary([
        {
          key,
          label,
          description: input.description?.trim() || null,
          facet: input.facet ?? null,
          status: "approved",
          source: "operator",
        },
      ]),
  );

  return { ok: true, key, label };
}

// ---------------------------------------------------------------------------
// Apply vocabulary
// ---------------------------------------------------------------------------

export type ApplyVocabularyResult = { approved: number; merged: number };

export async function applyTagVocabularyCommand(
  authz: AuthzContext,
  input: ApplyVocabulary,
): Promise<ApplyVocabularyResult> {
  authz.require("manage", "Tag");

  // Labels for merge destinations: prefer an entry in this batch, else the
  // already-approved row.
  const labelByKey = new Map(input.approve.map((e) => [e.key, e.label]));
  const missingTo = input.merges.map((m) => m.to).filter((k) => !labelByKey.has(k));
  if (missingTo.length > 0) {
    const rows = await loadApprovedByKeys(missingTo);
    for (const [k, v] of rows) labelByKey.set(k, v.label);
  }

  let merged = 0;
  await withAudit(
    {
      action: "admin.tag_vocabulary.update",
      ...actorFields(authz),
      targetType: "tag_vocabulary",
      targetId: null,
      params: {
        approve: input.approve.map((e) => e.key),
        merges: input.merges,
      },
    },
    async () => {
      if (input.approve.length > 0) {
        await upsertVocabulary(
          input.approve.map((e) => ({
            key: e.key,
            label: e.label,
            description: e.description ?? null,
            facet: e.facet ?? null,
            status: "approved" as const,
            source: "ai" as const,
          })),
        );
      }
      for (const m of input.merges) {
        const toLabel = labelByKey.get(m.to);
        if (!toLabel) continue; // destination is not (yet) an approved tag — skip
        await consolidateTagKey(m.from, m.to, toLabel);
        merged++;
      }
    },
  );

  return { approved: input.approve.length, merged };
}

export async function deleteTagVocabularyCommand(
  authz: AuthzContext,
  keys: string[],
): Promise<{ deleted: number }> {
  authz.require("manage", "Tag");
  if (keys.length === 0) return { deleted: 0 };
  await withAudit(
    {
      action: "admin.tag_vocabulary.update",
      ...actorFields(authz),
      targetType: "tag_vocabulary",
      targetId: null,
      params: { delete: keys },
    },
    async () => {
      await deleteVocabulary(keys);
    },
  );
  return { deleted: keys.length };
}

// ---------------------------------------------------------------------------
// Suggest resource tags
// ---------------------------------------------------------------------------

export type ResourceTagSuggestion = {
  key: string;
  label: string;
  confidence: string;
  reason: string;
};
export type ResourceTagSuggestionGroup = { resourceId: string; tags: ResourceTagSuggestion[] };

export type SuggestResourceTagsResult =
  | { ok: false; reason: "no_helper_model" | "no_vocabulary" }
  | { ok: true; results: ResourceTagSuggestionGroup[]; generatedByModelId: string };

const RESOURCE_TAG_SYSTEM_PROMPT = [
  "You classify one knowledge resource against a FIXED, controlled tag vocabulary.",
  "You are given the approved tags (key + label + description) and the resource's text.",
  "Return only the tags that genuinely apply — never invent a key that is not in the list.",
  "Prefer precision over recall: 1-5 strong tags beat a long weak list. Give each a confidence",
  "(high/medium/low) and a short reason. Return an empty list if none clearly apply.",
].join("\n");

export async function suggestResourceTagsCommand(
  authz: AuthzContext,
  input: SuggestResourceTags,
): Promise<SuggestResourceTagsResult> {
  authz.require("read", subjectFor(input.resourceType));

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const approved = await listVocabulary({ status: "approved" });
  if (approved.length === 0) return { ok: false, reason: "no_vocabulary" };

  const approvedKeys = new Set(approved.map((a) => a.key));
  const labelByKey = new Map(approved.map((a) => [a.key, a.label]));
  const vocabContext = approved.map((a) => ({
    key: a.key,
    label: a.label,
    description: a.description ?? undefined,
  }));

  let modelId = "";
  const results: ResourceTagSuggestionGroup[] = [];
  for (const resourceId of input.resourceIds) {
    const text = await loadResourceText(input.resourceType, resourceId);
    if (!text) continue;
    const { object, modelId: id } = await runHelperObject({
      helperModelId: helper.id,
      schema: ResourceTagProposalSchema,
      system: RESOURCE_TAG_SYSTEM_PROMPT,
      prompt: [
        `Approved tag vocabulary (JSON):\n${JSON.stringify(vocabContext)}`,
        "",
        `Resource to classify:\n${text}`,
      ].join("\n"),
      attribution: { phase: "tag-assignment" },
      featureKey: "operator-assist",
    });
    modelId = id;
    results.push({
      resourceId,
      tags: hydrateResourceTags(object, approvedKeys, labelByKey),
    });
  }

  return { ok: true, results, generatedByModelId: modelId };
}

/** Drop any key the model returned that is not in the approved vocabulary. Pure. */
export function hydrateResourceTags(
  raw: ResourceTagProposal,
  approvedKeys: Set<string>,
  labelByKey: Map<string, string>,
): ResourceTagSuggestion[] {
  const out: ResourceTagSuggestion[] = [];
  const seen = new Set<string>();
  for (const t of raw.tags) {
    const key = (t.key ?? "").trim();
    if (!approvedKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: labelByKey.get(key) ?? key,
      confidence: t.confidence,
      reason: t.reason?.trim().slice(0, 300) ?? "",
    });
  }
  return out;
}

/** Assemble the classifier input text for one resource. Returns null if missing. */
async function loadResourceText(
  resourceType: TaggableResourceType,
  resourceId: string,
): Promise<string | null> {
  if (resourceType === "collection") {
    const c = await loadCollectionById(resourceId);
    if (!c) return null;
    return [
      `Knowledge space: ${c.name}`,
      c.audienceDescription ? `Purpose: ${c.audienceDescription}` : "",
      (c.exampleQuestions ?? []).length
        ? `Example questions:\n${(c.exampleQuestions ?? []).map((q) => `- ${q}`).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  const s = await loadCrawlSource(resourceId);
  if (!s) return null;
  return [
    `Web source: ${s.url}`,
    `Crawl type: ${s.crawlType}`,
    s.collections.length ? `Belongs to spaces: ${s.collections.map((c) => c.name).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------------------
// Apply resource tags
// ---------------------------------------------------------------------------

export type ApplyResourceTagsResult = { applied: number };

export async function applyResourceTagsCommand(
  authz: AuthzContext,
  input: ApplyResourceTags,
): Promise<ApplyResourceTagsResult> {
  // Resolve keys to approved (key,label) pairs — silently drop non-approved so
  // assignment can never leak an off-vocabulary key.
  const approved = await loadApprovedByKeys(input.keys);
  const pairs = input.keys.flatMap((k) => {
    const row = approved.get(k);
    return row ? [{ key: row.key, label: row.label }] : [];
  });
  if (pairs.length === 0) return { applied: 0 };

  // Compose the existing audited setters (each owns its authz + audit row).
  if (input.resourceType === "collection") {
    const c = await loadCollectionById(input.resourceId);
    if (!c) throw new Error(`collection ${input.resourceId} not found`);
    await setCollectionTagsCommand(authz, c.slug, pairs);
  } else {
    await setSourceTagsCommand(authz, input.resourceId, pairs);
  }

  return { applied: pairs.length };
}

// ---------------------------------------------------------------------------
// Document tags — set (per-document grain)
// ---------------------------------------------------------------------------

export type SetDocumentTagsResult = { applied: number; ignored: string[] };

/**
 * Replace one document's OPERATOR (`user`) tags wholesale — the per-document
 * tag editor and the `set_document_tags` MCP op. Pipeline (`system`) tags from
 * push payloads / curated frontmatter are untouched, so an operator edit and a
 * re-sync never clobber each other. Unapproved keys are dropped and reported.
 */
export async function setDocumentTagsCommand(
  authz: AuthzContext,
  input: SetDocumentTags,
): Promise<SetDocumentTagsResult> {
  authz.require("update", "Source");
  const [doc] = await db
    .select({ id: sourceDocument.id })
    .from(sourceDocument)
    .where(eq(sourceDocument.id, input.documentId))
    .limit(1);
  if (!doc) throw new Error(`document ${input.documentId} not found`);

  const { approved, ignored } = await partitionApprovedTagKeys(input.keys);
  return withAudit(
    {
      action: "data_source.document.set_tags",
      ...actorFields(authz),
      targetType: "source_document",
      targetId: input.documentId,
      params: { documentId: input.documentId, keys: approved, ignored },
    },
    async () => {
      await replaceDocumentTags(input.documentId, approved, "user");
      return { applied: approved.length, ignored };
    },
  );
}

// ---------------------------------------------------------------------------
// Render (MCP chat cards) — structuredContent always carries the raw object.
// ---------------------------------------------------------------------------

export function renderVocabularySuggestion(result: unknown): string {
  const r = result as SuggestVocabularyResult;
  if (!r || r.ok === false) {
    return "No helper completion model is configured — set one at /providers (Modeller) before suggesting a tag vocabulary.";
  }
  if (r.candidates.length === 0) return "No new canonical tags were proposed.";
  const lines = ["## Proposed tag vocabulary", ""];
  for (const c of r.candidates) {
    const facet = c.facet ? ` _(${c.facet})_` : "";
    const merge = c.mergeFrom.length ? ` — merges: ${c.mergeFrom.join(", ")}` : "";
    lines.push(
      `- **${c.label}** \`${c.key}\`${facet}${c.description ? ` — ${c.description}` : ""}${merge}`,
    );
  }
  lines.push("", "To approve, call `apply_tag_vocabulary` with the chosen entries.");
  return lines.join("\n");
}

export function renderResourceTagsSuggestion(result: unknown): string {
  const r = result as SuggestResourceTagsResult;
  if (!r || r.ok === false) {
    if (r && r.reason === "no_vocabulary") {
      return "No approved tags exist yet — build the vocabulary at /tags (or `suggest_tag_vocabulary`) first.";
    }
    return "No helper completion model is configured — set one at /providers (Modeller) first.";
  }
  const lines = ["## Suggested tags", ""];
  for (const group of r.results) {
    lines.push(`### ${group.resourceId}`);
    if (group.tags.length === 0) {
      lines.push("_(no approved tag applies)_");
    } else {
      for (const t of group.tags)
        lines.push(`- **${t.label}** \`${t.key}\` (${t.confidence}) — ${t.reason}`);
    }
    lines.push("");
  }
  lines.push("To apply, call `apply_resource_tags` with the chosen keys.");
  return lines.join("\n");
}
