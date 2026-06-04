/**
 * Shape of the `data-plan` UI message part the playground chat streams when a
 * turn is planned before execution (a router decided the request changes state).
 * Types only — imported by both the server route and the client chat panel, so
 * keep it free of runtime/server imports.
 */
export type PlanUIData = {
  /** `planning` while the plan pass runs; `ready` once its plan text is in. */
  status: "planning" | "ready";
  /** The plan text once ready (empty while planning, or if the plan pass failed). */
  plan: string;
};
