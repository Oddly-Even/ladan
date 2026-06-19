/**
 * Coded default goal-funnel examples, per locale, plus the resolve helper. Used
 * when the operator hasn't customized them (the `goal_example_setting` row is
 * absent / null). Mirrors `src/lib/recipes/catalog.ts` + `resolve.ts`: bilingual
 * code defaults projected to a single locale, with a wholesale-replace override.
 */
import type { AppLocale } from "@/i18n/routing";
import type { GoalExample } from "./types";

type LocalizedGoalExample = { label: Record<AppLocale, string>; value: Record<AppLocale, string> };

// Deliberately business-neutral starter examples (the settings "Bygg-guiden"
// section frames them as such): each works for any organization, and operators
// switch to "Egna exempel" to write ones that match their own activity.
const GOAL_EXAMPLE_DEFAULTS: LocalizedGoalExample[] = [
  {
    label: { sv: "Svara på vanliga frågor", en: "Answer common questions" },
    value: {
      sv: "En assistent som svarar på återkommande frågor utifrån era egna dokument och rutiner.",
      en: "An assistant that answers recurring questions from your own documents and routines.",
    },
  },
  {
    label: { sv: "Vägleda i interna riktlinjer", en: "Guide on internal policies" },
    value: {
      sv: "Ett internt stöd som vägleder medarbetare i era riktlinjer, rutiner och policyer.",
      en: "An internal helper that guides staff through your guidelines, routines, and policies.",
    },
  },
  {
    label: { sv: "Sammanfatta underlag", en: "Summarize source material" },
    value: {
      sv: "En assistent som söker i och sammanfattar långa dokument, protokoll och beslutsunderlag.",
      en: "An assistant that searches and summarizes long documents, minutes, and decision material.",
    },
  },
  {
    label: { sv: "Slå upp i ett regelverk", en: "Look up in a regulatory framework" },
    value: {
      sv: "En assistent som hjälper medarbetare att snabbt hitta rätt i ett omfattande regelverk.",
      en: "An assistant that helps staff quickly find their way in an extensive regulatory framework.",
    },
  },
];

/** The default examples projected to a locale. */
export function defaultGoalExamples(locale: AppLocale): GoalExample[] {
  return GOAL_EXAMPLE_DEFAULTS.map((e) => ({ label: e.label[locale], value: e.value[locale] }));
}

/**
 * The effective examples: the operator override when present (any non-null value,
 * including an empty list = "no examples"), otherwise the defaults for `locale`.
 */
export function resolveGoalExamples(
  locale: AppLocale,
  override: GoalExample[] | null | undefined,
): GoalExample[] {
  return override == null ? defaultGoalExamples(locale) : override;
}
