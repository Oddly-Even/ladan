/**
 * Public surface for MCP templates. Operator-authored template files import
 * `defineMcpTemplate` from here; the rest of the app uses the registry +
 * materialize helpers.
 */
export {
  defineMcpTemplate,
  registerMcpTemplate,
  getMcpTemplate,
  listMcpTemplates,
} from "./registry";
export { buildParameterSchema } from "./schema";
export { materializeServerTools, invalidateResolutionCache } from "./materialize";
export {
  assertUniqueTemplateToolNames,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
  validateToolDescriptionOverridesForTemplate,
} from "./description-policy";
export type { ResolvedToolDescriptionOverridePolicy } from "./description-policy";
export { deriveTemplateToolCapabilities } from "./tool-capabilities";
export type {
  TemplateToolCapabilities,
  ToggleToolCapability,
  ParamEntry as ToolCapabilityParamEntry,
} from "./tool-capabilities";
export type {
  McpTemplate,
  McpTemplateResourceTag,
  McpTemplateSetupResourceTags,
  McpTemplateSetup,
  CollectionSourceTemplateSetup,
  McpTemplateParameter,
  ToolDescriptionOverridePolicy,
  CollectionListParam,
  CollectionSingleParam,
  SecretParam,
  StringParam,
  NumberParam,
  BooleanParam,
  CompletionModelSingleParam,
  EmbeddingModelSingleParam,
  TemplateToolDef,
  SearchKnowledgeToolDef,
  FileWorkbenchIngestUrlToolDef,
  FileWorkbenchQaToolDef,
  FileWorkbenchSummarizeToolDef,
  FileWorkbenchListFilesToolDef,
  FileWorkbenchDeleteFileToolDef,
  ToolContext,
  McpToolResult,
} from "./types";
