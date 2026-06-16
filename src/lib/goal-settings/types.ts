/**
 * The operator-customizable starter examples for the goal-funnel ("Bygg från
 * ändamål") wizard. Each is a clickable chip: `label` is the short chip text,
 * `value` is the fuller goal sentence prefilled into the textarea when clicked.
 *
 * These are END-USER-facing helper content (like the recipe catalog and the
 * OpenWebUI defaults), so the coded defaults live in `defaults.ts` per locale —
 * not in the next-intl operator-chrome catalogs — and operators replace them
 * wholesale via the goal_example_setting singleton.
 */
export type GoalExample = { label: string; value: string };
