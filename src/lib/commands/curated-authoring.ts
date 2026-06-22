/**
 * Curated-authoring assistant — the controller shared by the web action
 * (`src/app/actions/curated-authoring.ts`) and the management MCP op
 * (`suggest_curated_doc`).
 *
 * `suggestCuratedDocCommand` is read-only: it asks the deployment helper model
 * to fill a chosen template's sections from the operator's brief, then ASSEMBLES
 * the OKF body itself (the model only supplies per-section content — it can't
 * invent the structure) and reports which required sections the brief did not
 * cover. The operator reviews the draft and saves it through the EXISTING
 * `upsertCuratedDocCommand` / `upsert_curated_doc`, so there is no apply command
 * and no new mutating surface here. Mirrors `commands/space-setup.ts`.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { AppLocale } from "@/i18n/routing";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import { getCuratedTemplate, listCuratedTemplates } from "@/lib/curated-templates/scaffold";
import { assembleCuratedDoc } from "@/lib/curated-templates/assemble";
import type { AssembledCuratedDoc } from "@/lib/curated-templates/assemble";
import type { CuratedTemplate } from "@/lib/curated-templates/types";
import { CuratedDocDraftSchema } from "@/lib/schemas/curated-authoring";
import type { SuggestCuratedDoc } from "@/lib/schemas/curated-authoring";

export type SuggestCuratedDocResult =
  | { ok: false; reason: "no_helper_model" }
  | { ok: true; templateId: string; draft: AssembledCuratedDoc; generatedByModelId: string };

function buildSystemPrompt(template: CuratedTemplate, locale: AppLocale): string {
  const sectionLines = template.sections.map(
    (s) =>
      `- key "${s.key}": ${s.heading[locale]} — ${s.guidance[locale]}${s.required ? " (required)" : ""}`,
  );
  return [
    "You help a public-sector operator capture internal knowledge as a structured document in a Swedish RAG platform.",
    `The document follows the "${template.type}" template. Fill each section's content from the operator's brief.`,
    "",
    "Sections (write content keyed by these exact keys):",
    ...sectionLines,
    "",
    "Rules:",
    "- Write a concise title and a 1-2 sentence description.",
    "- For each section, write the content the brief supports. If the brief does not cover a section, return an EMPTY string for its content — do NOT guess or invent facts.",
    "- Suggest a few short tags relevant to the content.",
    "- Use plain markdown inside section content (lists, short paragraphs). Do NOT repeat the section heading inside its content.",
    "- Write the title, description, and all section content in the requested OUTPUT LANGUAGE.",
  ].join("\n");
}

/** The template catalog in the org's language — read-only, for the picker/MCP. */
export async function listCuratedTemplatesCommand(authz: AuthzContext) {
  authz.require("read", "Source");
  const org = await resolveOrgContext();
  return listCuratedTemplates(org.language);
}

export async function suggestCuratedDocCommand(
  authz: AuthzContext,
  input: SuggestCuratedDoc,
): Promise<SuggestCuratedDocResult> {
  authz.require("read", "Source");

  const template = getCuratedTemplate(input.templateId);
  if (!template) throw new Error(`unknown template ${input.templateId}`);

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const org = await resolveOrgContext();
  const locale: AppLocale = input.locale ?? org.language;

  const { object, modelId } = await runHelperObject({
    helperModelId: helper.id,
    schema: CuratedDocDraftSchema,
    system: buildSystemPrompt(template, locale),
    prompt: [
      `Output language: ${locale === "en" ? "English" : "Swedish"}.`,
      `Organization: ${org.organizationName || "(unnamed)"}.`,
      "",
      `Brief:\n${input.brief}`,
    ].join("\n"),
    attribution: { phase: "curated-authoring" },
    featureKey: "operator-assist",
  });

  const draft = assembleCuratedDoc(template, object, locale);
  return { ok: true, templateId: template.id, draft, generatedByModelId: modelId };
}

/**
 * Readable markdown rendering of a suggest result for MCP chat tool cards.
 * structuredContent always carries the raw object regardless.
 */
export function renderCuratedDocSuggestion(result: unknown): string {
  const r = result as SuggestCuratedDocResult;
  if (!r || r.ok === false) {
    return "No helper completion model is configured — set one at /providers (Modeller) before using the curated-authoring assistant.";
  }
  const { draft } = r;
  const lines: string[] = [];
  lines.push(`## Draft: ${draft.frontmatter.title}`);
  lines.push(`- **Concept id:** \`${draft.conceptId}\``);
  lines.push(`- **Type:** ${draft.frontmatter.type}`);
  if (draft.frontmatter.description) {
    lines.push(`- **Description:** ${draft.frontmatter.description}`);
  }
  if (draft.frontmatter.tags?.length) {
    lines.push(`- **Tags:** ${draft.frontmatter.tags.join(", ")}`);
  }
  lines.push("");
  lines.push("### Body");
  lines.push(draft.body);
  lines.push("");
  if (draft.missing.length > 0) {
    lines.push(`### Still needed`);
    lines.push(
      `These required sections were not covered by the brief: ${draft.missing.join(", ")}. Add the detail and re-run, or fill them in when saving.`,
    );
    lines.push("");
  }
  lines.push(
    "To save: call `upsert_curated_doc` with the curated source id, this concept id, the frontmatter (type/title/description/tags), and the body.",
  );
  return lines.join("\n");
}
