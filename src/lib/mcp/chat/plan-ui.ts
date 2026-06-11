/**
 * Shape of the `data-plan` UI message part the playground chat streams when a
 * turn is planned before execution (a router decided the request changes state).
 * Types only — imported by both the server route and the client chat panel, so
 * keep it free of runtime/server imports.
 */

/** A research tool call the plan pass makes, surfaced live so you see what it does. */
export type PlanStep = {
  /** toolCallId — stable across the call's lifecycle (running → done/error/deferred). */
  id: string;
  /** Wire tool name being called (e.g. `search_docs`, `run_code`). */
  tool: string;
  /** `deferred` = a plan-mode stub recorded the call instead of executing it. */
  state: "running" | "done" | "error" | "deferred";
};

export type PlanUIData = {
  /** `planning` while the plan pass runs; `ready` once its plan text is in. */
  status: "planning" | "ready";
  /** The plan text, streamed as the model writes it (empty until it starts). */
  plan: string;
  /** Research tool calls the plan pass makes, in order, with live state. */
  steps: PlanStep[];
};
