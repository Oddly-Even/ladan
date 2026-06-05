/**
 * OpenAPI 3.1 document for a single MCP server's REST/OpenAPI projection — the
 * tool-server surface consumed by OpenWebUI (and any other OpenAPI tool-server
 * host). One `mcp_server` row → one `openapi.json`; each REST-safe tool becomes
 * a `POST /tools/{name}` operation.
 *
 * Why hand-built (not the operator-API `OpenApiGeneratorV3` in `./spec.ts`):
 *   - Different audience + version. The operator API is OpenAPI 3.0.3 generated
 *     from Zod. This surface is **3.1.0** so JSON Schema 2020-12 — which the MCP
 *     SDK already emits for each tool's `inputSchema` via `tools/list` — slots
 *     straight into `requestBody` with no re-conversion (the `$ref`/`anyOf`/
 *     `nullable` sharp edges a 3.0.3 conversion would hit are avoided entirely).
 *   - The tool list is per-server and resolved at request time, so the doc is
 *     built dynamically, not registered once at module load.
 *
 * Auth maps 1:1 onto Ladan's `api_key` mode: OpenWebUI sends the operator-minted
 * key as `Authorization: Bearer <token>`, which is exactly what the `/mcp/{slug}`
 * auth resolver already validates. `none`-mode servers omit the security scheme.
 *
 * Source: src/app/mcp/[slug]/openapi.json/route.ts (serves this),
 *         src/app/mcp/[slug]/tools/[toolName]/route.ts (serves the operations).
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** The subset of an MCP `tools/list` entry the spec builder consumes. */
export type ListedMcpTool = {
  name: string;
  title?: string;
  description?: string;
  /** JSON Schema (2020-12) for the tool's arguments, as emitted by the SDK. */
  inputSchema?: unknown;
};

export type McpToolServerSpecInput = {
  slug: string;
  /** Operator-facing server name → OpenAPI `info.title`. */
  name: string;
  /** Operator-facing server description → OpenAPI `info.description`. */
  description: string;
  /** Deployment public base URL (no trailing slash needed — normalized here). */
  publicBaseUrl: string;
  /** Only `api_key` and `none` reach this surface; `oauth` servers 404 upstream. */
  authMode: "api_key" | "none";
  tools: ListedMcpTool[];
};

const RESULT_SCHEMA_REF = "#/components/schemas/McpToolResult";

/**
 * Strip the `$schema` keyword from an embedded JSON Schema. OpenAPI 3.1 declares
 * its dialect at the document level (`jsonSchemaDialect`), so a per-schema
 * `$schema` is redundant and trips some stricter validators. Shallow clone — the
 * rest of the 2020-12 schema (`$ref`/`$defs`/`anyOf`/`type: [..,"null"]`) is
 * valid 3.1 as-is.
 */
function sanitizeInputSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object") {
    return { type: "object", additionalProperties: false };
  }
  const { $schema: _drop, ...rest } = schema as Record<string, unknown>;
  return rest;
}

/** Build the OpenAPI 3.1 document for one MCP server's REST projection. */
export function buildMcpToolServerSpec(input: McpToolServerSpecInput): Record<string, unknown> {
  const base = `${input.publicBaseUrl.replace(/\/+$/, "")}/mcp/${input.slug}`;
  const useBearer = input.authMode === "api_key";

  const paths: Record<string, unknown> = {};
  for (const tool of input.tools) {
    paths[`/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.title || tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: sanitizeInputSchema(tool.inputSchema) },
          },
        },
        responses: {
          "200": {
            description: "Tool result.",
            content: {
              "application/json": { schema: { $ref: RESULT_SCHEMA_REF } },
            },
          },
          "400": { description: "Invalid arguments (failed the tool's input schema)." },
          ...(useBearer ? { "401": { description: "Missing or invalid bearer token." } } : {}),
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: input.name || input.slug,
      version: "1.0.0",
      ...(input.description ? { description: input.description } : {}),
    },
    servers: [{ url: base }],
    paths,
    components: {
      ...(useBearer
        ? {
            securitySchemes: {
              bearerAuth: {
                type: "http",
                scheme: "bearer",
                bearerFormat: "LADAN_API_KEY",
                description: "Operator-minted Ladan API key scoped to this MCP server.",
              },
            },
          }
        : {}),
      schemas: {
        McpToolResult: {
          type: "object",
          description:
            "An MCP `CallToolResult` rendered as JSON. The host feeds this back to the model.",
          properties: {
            content: {
              type: "array",
              description:
                "MCP content blocks (e.g. `type: text` summaries and `type: resource` hits whose text + `_meta.ladan.*` carry citation metadata).",
              items: { type: "object", additionalProperties: true },
            },
            structuredContent: {
              type: "object",
              description: "Structured payload when the tool emits one.",
              additionalProperties: true,
            },
            isError: {
              type: "boolean",
              description: "True when the tool reported a handled error.",
            },
          },
          required: ["content"],
        },
      },
    },
    ...(useBearer ? { security: [{ bearerAuth: [] }] } : {}),
  };
}

/**
 * Render an MCP `CallToolResult` as the JSON body the OpenAPI surface returns.
 * Mirrors the bytes an MCP client would receive (same `content` blocks, same
 * `structuredContent`) so the two transports stay at parity; `_meta` rides along
 * for Ladan-aware hosts. Citation metadata lives inside the `resource` blocks
 * (`_meta.ladan.*`), so it is preserved by passing `content` through verbatim.
 */
export function toRestToolResponse(result: CallToolResult): Record<string, unknown> {
  return {
    content: result.content ?? [],
    ...(result.structuredContent !== undefined
      ? { structuredContent: result.structuredContent }
      : {}),
    isError: result.isError ?? false,
    ...(result._meta !== undefined ? { _meta: result._meta } : {}),
  };
}
