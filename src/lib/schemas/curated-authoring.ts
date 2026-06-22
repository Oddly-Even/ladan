/**
 * Schemas for the curated-authoring assistant — the operator describes an event
 * or topic in natural language and gets back a structured OKF draft following a
 * chosen template, plus the template's required sections the brief did not
 * cover. Shared by the web action (`src/app/actions/curated-authoring.ts`) and
 * the management MCP op (`suggest_curated_doc`).
 *
 *   - `SuggestCuratedDoc`   — the template + brief (read-only; produces a draft).
 *   - `CuratedDocDraft`     — the raw `generateObject` output. NEVER trusted
 *     directly: the command re-keys sections against the template and assembles
 *     the body itself, so the model can only fill content, not invent structure.
 *
 * Apply is the EXISTING `upsert_curated_doc` — the operator confirms the draft.
 */
import { z } from "@/lib/openapi/zod";
import { CURATED_TEMPLATE_IDS } from "@/lib/curated-templates/scaffold";

export const SuggestCuratedDocShape = {
  templateId: z
    .enum(CURATED_TEMPLATE_IDS)
    .describe(
      "Which curated document template to follow (e.g. 'incident', 'faq', 'howto'). Call list_curated_templates to see the options.",
    ),
  brief: z
    .string()
    .min(20)
    .max(4000)
    .describe(
      "Natural-language description of what to capture, e.g. what happened during an incident. The assistant drafts the document from this and flags what is still missing.",
    ),
  locale: z
    .enum(["sv", "en"])
    .optional()
    .describe("Output language for the draft. Defaults to the deployment's organization language."),
};

export const SuggestCuratedDocSchema = z
  .object(SuggestCuratedDocShape)
  .openapi("SuggestCuratedDoc");
export type SuggestCuratedDoc = z.infer<typeof SuggestCuratedDocSchema>;

/**
 * Raw helper-model output. The model fills `content` per section `key`; the
 * command re-orders against the template and drops unknown keys, so this shape
 * stays permissive (plain strings, no structural guarantees).
 */
export const CuratedDocDraftSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000),
  tags: z.array(z.string().min(1).max(100)).max(16),
  sections: z.array(
    z.object({
      key: z.string(),
      content: z.string(),
    }),
  ),
});
export type CuratedDocDraft = z.infer<typeof CuratedDocDraftSchema>;
