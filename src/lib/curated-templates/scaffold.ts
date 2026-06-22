/**
 * Pure helpers over the curated-template catalog: look templates up, render a
 * section skeleton into markdown, and propose a concept id. No DB, no model —
 * unit-tested directly.
 */
import type { AppLocale } from "@/i18n/routing";
import { slugify } from "@/lib/text/slug";
import { CURATED_TEMPLATE_DEFAULTS } from "./catalog";
import type { CuratedTemplate } from "./types";

export function getCuratedTemplate(id: string): CuratedTemplate | undefined {
  return CURATED_TEMPLATE_DEFAULTS.find((t) => t.id === id);
}

/** All template ids — used to type the suggest op's `templateId` enum. */
export const CURATED_TEMPLATE_IDS = CURATED_TEMPLATE_DEFAULTS.map((t) => t.id) as [
  string,
  ...string[],
];

export type CuratedTemplateSummary = {
  id: string;
  type: string;
  title: string;
  description: string;
  /** Section headings in order, for a compact picker/preview. */
  sectionHeadings: string[];
};

/** Picker-facing projection of the catalog in one locale. */
export function listCuratedTemplates(locale: AppLocale): CuratedTemplateSummary[] {
  return CURATED_TEMPLATE_DEFAULTS.map((t) => ({
    id: t.id,
    type: t.type,
    title: t.title[locale],
    description: t.description[locale],
    sectionHeadings: t.sections.map((s) => s.heading[locale]),
  }));
}

/**
 * The seeded markdown body for a template: each section as a `##` heading
 * followed by its guidance as a blockquote prompt the operator overwrites.
 */
export function renderSkeleton(template: CuratedTemplate, locale: AppLocale): string {
  return template.sections
    .map((s) => `## ${s.heading[locale]}\n\n> ${s.guidance[locale]}\n`)
    .join("\n");
}

/**
 * Propose a concept id `<prefix>/<slug(title)>`. Falls back to the template id
 * as the slug when the title slugifies to empty (so the id always validates).
 */
export function suggestConceptId(template: CuratedTemplate, title: string): string {
  const leaf = slugify(title, template.id);
  return `${template.conceptIdPrefix}/${leaf}`;
}
