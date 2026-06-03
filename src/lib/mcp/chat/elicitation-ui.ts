/**
 * Shape of the `data-elicitation` UI message part the playground chat route
 * streams to the browser when a tool (e.g. `ask_user`) sends an
 * `elicitation/create`. Types only — imported by both the server route and the
 * client chat panel, so keep it free of runtime/server imports.
 */
export type ElicitOption = { value: string; label: string };

export type ElicitationUIData = {
  /** Correlates the browser's answer back to the parked server-side promise. */
  elicitationId: string;
  /** The prompt text (ask_user folds per-option descriptions in here). */
  message: string;
  /** Single-select choices reconstructed from the elicitation form schema. */
  options: ElicitOption[];
  /** Whether a free-text "other" answer is accepted. */
  allowOther: boolean;
};
