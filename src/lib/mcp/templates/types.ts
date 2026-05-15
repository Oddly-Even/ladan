/**
 * Types for MCP templates. A template is a code-defined recipe that
 * declares (a) the parameters an operator must supply to instantiate it,
 * and (b) a `materialize(params)` function that produces the tool list
 * given resolved parameter values. Operator-managed server instances
 * reference a template by id and carry their parameter values in the DB.
 *
 * Tool definitions returned by `materialize` are kind-discriminated; the
 * runtime translates each into a `ToolDefinition` via the existing
 * tool-registry builders.
 */
import type { z } from "zod";

// ---------------------------------------------------------------------------
// Parameter declarations
// ---------------------------------------------------------------------------

export type CollectionListParam = {
  type: "collection_list";
  label: string;
  description?: string;
  required?: boolean;
  minItems?: number;
};

export type CollectionSingleParam = {
  type: "collection_single";
  label: string;
  description?: string;
  required?: boolean;
};

export type SecretParam = {
  type: "secret";
  label: string;
  description?: string;
  required?: boolean;
};

export type StringParam = {
  type: "string";
  label: string;
  description?: string;
  required?: boolean;
  pattern?: string;
  defaultValue?: string;
};

export type NumberParam = {
  type: "number";
  label: string;
  description?: string;
  required?: boolean;
  min?: number;
  max?: number;
  defaultValue?: number;
};

export type BooleanParam = {
  type: "boolean";
  label: string;
  description?: string;
  defaultValue?: boolean;
};

export type McpTemplateParameter =
  | CollectionListParam
  | CollectionSingleParam
  | SecretParam
  | StringParam
  | NumberParam
  | BooleanParam;

// ---------------------------------------------------------------------------
// Tool declarations — what `materialize` returns
// ---------------------------------------------------------------------------

export type SearchKnowledgeToolDef = {
  kind: "search_knowledge";
  name?: string;
  description?: string;
  /** Collection slugs OR ids. The materialize step resolves to ids before dispatch. */
  collections: string[];
};

export type TemplateToolDef = SearchKnowledgeToolDef;
// Future kinds (`get_document`, `list_sources`, `http_fetch`, `custom`) will
// extend this union as their builders land. v1 ships search_knowledge only.

// ---------------------------------------------------------------------------
// Template definition
// ---------------------------------------------------------------------------

export type McpTemplate = {
  id: string;
  name: string;
  description: string;
  parameters: Record<string, McpTemplateParameter>;
  /**
   * Pure function — called at every /mcp/{slug} request with resolved
   * parameter values. Must be cheap (no I/O); the runtime caches `collections`
   * slug → id resolution outside the template.
   */
  materialize(params: Record<string, unknown>): TemplateToolDef[];
};

// ---------------------------------------------------------------------------
// Custom-handler context (placeholder for v2 — kept here so handler types
// can be referenced once the `custom` tool kind lands)
// ---------------------------------------------------------------------------

export type McpToolResult = {
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
};

export type McpServerContext = {
  searchKnowledge(args: {
    collections: string[];
    query: string;
    topK?: number;
  }): Promise<unknown>;
  env(name: string): string | undefined;
  log: {
    info(msg: string, data?: Record<string, unknown>): void;
    warn(msg: string, data?: Record<string, unknown>): void;
    error(msg: string, data?: Record<string, unknown>): void;
  };
};

// Helper export for templates that need Zod types inline
export type ZodShape = Record<string, z.ZodTypeAny>;
