/**
 * Pure assembly of a raw helper-model draft into an OKF document following a
 * template's section order, with the missing-required computation. No DB, no
 * model — split out of `commands/curated-authoring.ts` so it is unit-tested
 * directly (the command just resolves the model and calls this).
 */
import type { AppLocale } from "@/i18n/routing";
import type { CuratedDocDraft } from "@/lib/schemas/curated-authoring";
import { suggestConceptId } from "./scaffold";
import type { CuratedTemplate } from "./types";

/** The assembled draft the operator reviews before saving. */
export type AssembledCuratedDoc = {
  /** Suggested concept id (`prefix/slug(title)`); the operator can rename. */
  conceptId: string;
  /** OKF frontmatter for the upsert. */
  frontmatter: { type: string; title: string; description?: string; tags?: string[] };
  /** Assembled markdown body (template section order). */
  body: string;
  /** Headings (in the output locale) of required sections the brief left empty. */
  missing: string[];
};

/**
 * An empty required section keeps its guidance prompt in the body AND is
 * reported in `missing`. Sections the model returned for unknown keys are
 * ignored — the template, not the model, owns the structure.
 */
export function assembleCuratedDoc(
  template: CuratedTemplate,
  raw: CuratedDocDraft,
  locale: AppLocale,
): AssembledCuratedDoc {
  const byKey = new Map(raw.sections.map((s) => [s.key, s.content.trim()]));

  const body = template.sections
    .map((s) => {
      const content = byKey.get(s.key) ?? "";
      return `## ${s.heading[locale]}\n\n${content || `> ${s.guidance[locale]}`}\n`;
    })
    .join("\n");

  const missing = template.sections
    .filter((s) => s.required && !(byKey.get(s.key) ?? ""))
    .map((s) => s.heading[locale]);

  const title = raw.title.trim() || template.title[locale];
  const description = raw.description.trim();
  const tags = [...new Set([...template.suggestedTags, ...raw.tags.map((t) => t.trim())])].filter(
    Boolean,
  );

  return {
    conceptId: suggestConceptId(template, title),
    frontmatter: {
      type: template.type,
      title,
      ...(description ? { description } : {}),
      ...(tags.length ? { tags } : {}),
    },
    body,
    missing,
  };
}
