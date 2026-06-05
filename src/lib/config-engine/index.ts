/**
 * Public entrypoints for the declarative config engine. The CLI, the management
 * MCP ops, the web actions, and the on-boot path all import from here.
 */
export { LadanConfigSpecSchema, type LadanConfigSpec } from "./spec";
export { plan, type Plan, type PlanAction } from "./plan";
export {
  apply,
  type ApplyResult,
  type ApplyOptions,
  InvalidPlanError,
  PruneNotConfirmedError,
} from "./apply";
export { renderPlan, renderPruneSummary } from "./format";
export { exportSpec } from "./export";
export {
  validateConfig,
  missingCreateSecrets,
  type ConfigValidation,
  type ConfigIssue,
  type ConfigIssueSeverity,
  type ConfigIssueKind,
} from "./validate";
export { configDrift, type ConfigDriftResult } from "./drift";
