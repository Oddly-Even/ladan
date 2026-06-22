/**
 * Curated document templates — the authoring-aid catalog for hand-written OKF
 * knowledge. A template gives an operator a structure to follow (an ordered
 * section skeleton with inline guidance) plus the OKF `type`, a concept-id
 * prefix, and suggested tags, so "New document" is no longer a blank page.
 *
 * Like `src/lib/recipes/types.ts`, this content is END-USER/LLM-facing (section
 * headings the operator reads, guidance the helper model is steered by) shown in
 * the org's language, so it lives here in code per-locale, NOT in the next-intl
 * operator-chrome catalogs. The picker's own chrome (labels, buttons) IS
 * next-intl.
 */
import type { AppLocale } from "@/i18n/routing";

/** One section of a template — rendered `## Heading` + a guidance line. */
export type CuratedTemplateSection = {
  /** Stable key — the draft schema and the `missing[]` completeness check use it. */
  key: string;
  /** Section heading, rendered as a markdown `##` line. */
  heading: Record<AppLocale, string>;
  /** One-line prompt shown under the heading in the skeleton and fed to the model. */
  guidance: Record<AppLocale, string>;
  /** A useful write-up must fill this — an empty one lands in `missing[]`. */
  required: boolean;
};

export type CuratedTemplate = {
  /** Stable id — the picker value and the suggest op's `templateId`. */
  id: string;
  /** OKF frontmatter `type` this template produces, e.g. "Incident", "FAQ". */
  type: string;
  /** Suggested concept-id prefix (directory), e.g. "incidents". No leading slash. */
  conceptIdPrefix: string;
  /** Display name in the picker. */
  title: Record<AppLocale, string>;
  /** One-line description in the picker. */
  description: Record<AppLocale, string>;
  /** Tags pre-applied to a document created from this template. */
  suggestedTags: string[];
  /** Ordered section skeleton. */
  sections: CuratedTemplateSection[];
};
