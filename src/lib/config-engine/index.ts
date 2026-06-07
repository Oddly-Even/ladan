/**
 * Public entrypoints for the declarative config engine. The CLI, the management
 * MCP ops, the web actions, and the on-boot path all import from here.
 */
export { LadanConfigSpecSchema, type LadanConfigSpec } from "./spec";
export { plan, type Plan, type PlanAction } from "./plan";
export {
  apply,
  ensureRuntimeAnchors,
  type ApplyResult,
  type ApplyOptions,
  InvalidPlanError,
} from "./apply";
export { renderPlan, renderPruneSummary } from "./format";
export { exportSpec, exportLiveSpec } from "./export";
export {
  validateConfig,
  missingCreateSecrets,
  type ConfigValidation,
  type ConfigIssue,
  type ConfigIssueSeverity,
  type ConfigIssueKind,
} from "./validate";
export { configDrift, type ConfigDriftResult } from "./drift";
export {
  MissingConfigAnchorError,
  resolveEmbeddingModelFromRegistry,
  resolveCompletionModelFromRegistry,
  resolveRerankModelFromRegistry,
  resolveTranscriptionModelFromRegistry,
  defaultEmbeddingModelFromRegistry,
  defaultCompletionModelFromRegistry,
  helperDefaultCompletionModelFromRegistry,
  defaultRerankModelFromRegistry,
  defaultTranscriptionModelFromRegistry,
  resolveCollectionActiveEmbeddingModel,
  type ResolvedEmbeddingModel,
} from "./registry-lookups";
