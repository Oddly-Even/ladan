/**
 * Coded default goal-funnel examples, per locale, plus the resolve helper. Used
 * when the operator hasn't customized them (the `goal_example_setting` row is
 * absent / null). Mirrors `src/lib/recipes/catalog.ts` + `resolve.ts`: bilingual
 * code defaults projected to a single locale, with a wholesale-replace override.
 */
import type { AppLocale } from "@/i18n/routing";
import type { GoalExample } from "./types";

type LocalizedGoalExample = { label: Record<AppLocale, string>; value: Record<AppLocale, string> };

const GOAL_EXAMPLE_DEFAULTS: LocalizedGoalExample[] = [
  {
    label: { sv: "Svara invånare om bygglov", en: "Answer residents about permits" },
    value: {
      sv: "Jag bygger en assistent som svarar invånare på frågor om bygglov och detaljplaner.",
      en: "I'm building an assistant that answers residents' questions about building permits and zoning plans.",
    },
  },
  {
    label: { sv: "Vägleda i upphandlingsregler", en: "Guide on procurement rules" },
    value: {
      sv: "Ett internt stöd som vägleder medarbetare i upphandlingsregler och inköpsrutiner.",
      en: "An internal helper that guides staff on procurement rules and purchasing routines.",
    },
  },
  {
    label: { sv: "Sammanfatta nämndprotokoll", en: "Summarize council minutes" },
    value: {
      sv: "En assistent som söker i och sammanfattar nämndprotokoll och beslutsunderlag.",
      en: "An assistant that searches and summarizes council minutes and decision documents.",
    },
  },
  {
    label: { sv: "Svara på frågor om skolval", en: "Answer school-choice questions" },
    value: {
      sv: "En guide som svarar vårdnadshavare på frågor om skolval och köregler.",
      en: "A guide that answers guardians' questions about school choice and admission rules.",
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
