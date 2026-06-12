/**
 * Shared types for the MCP tool layer.
 *
 * An MCP server's tool list is resolved from `mcp_server_tool` rows at
 * request time. Each row carries a `toolKind` (the implementation), a
 * `toolName` (wire-format identifier the MCP client sees), and a `config`
 * JSON blob whose shape is validated per kind. The registry pattern lets
 * future tool kinds (map-reduce, MCP-proxy, document summarization, …)
 * register without API-surface churn.
 */
import type { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/**
 * A concrete tool ready to attach to an `McpServer` instance.
 */
export type ToolDefinition = {
  name: string;
  title: string;
  description: string;
  /**
   * The tool KIND (implementation) this def was built from — e.g.
   * `search_knowledge`, `file_workbench_qa`. Stamped by the registry/materialize
   * layer (it's otherwise dropped after materialization). Consumed by the
   * per-request capability filter (`capabilityForToolKind`) so a scoped api_key
   * exposes only the bundles it was granted. Undefined for ad-hoc defs that
   * don't originate from a kind.
   */
  kind?: string;
  annotations?: ToolAnnotations;
  /**
   * How this tool projects onto the REST/OpenAPI surface (the OpenWebUI
   * tool-server projection). Set centrally by the registry/materialize layer
   * from the tool's kind (see `restProjectionForKind`), not by individual
   * builders. Undefined is treated as `"stateless"`.
   *   - `"stateless"` — pure request/response; projects on any api_key/none server.
   *   - `"session"`   — needs per-call session continuity (file-workbench); projects
   *                     only on `api_key` servers, keyed on a derived session id.
   *   - `"excluded"`  — never projected: elicitation (impossible over REST),
   *                     the management control plane, or curated-out heavy tools.
   */
  restProjection?: "stateless" | "session" | "excluded";
  /**
   * Optional catalog grouping label for the discovery surface. When a
   * `search_tools` query matches nothing, the no-match fallback digests the
   * catalog per group (e.g. the management ops' `resource`) instead of
   * dumping every name. Undefined tools fall into a default group.
   */
  group?: string;
  inputSchema: Record<string, z.ZodTypeAny>;
  /**
   * Optional result schema (a full Zod type — object, array, union, …).
   * Consumed only by code mode's `search_docs` to render a tool's `Promise<…>`
   * return type (instead of `Promise<unknown>`); tools that don't declare it
   * stay `unknown`.
   */
  outputSchema?: z.ZodTypeAny;
  register(server: McpServer): void;
};
