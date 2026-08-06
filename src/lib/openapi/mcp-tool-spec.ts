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
  /** Operator-facing server name → OpenAPI `info.title`. */
  name: string;
  /** Operator-facing server description → OpenAPI `info.description`. */
  description: string;
  /**
   * Absolute base URL the operations hang off (`servers[0].url`), e.g.
   * `https://ladan.example/mcp/kunskap` or
   * `https://ladan.example/mcp/runtime/{channelRef}`. Passed explicitly rather
   * than derived from a slug — the projection now serves two URL shapes.
   * Trailing slashes are normalized away.
   */
  basePath: string;
  /** Only `api_key` and `none` reach this surface; `oauth` servers 404 upstream. */
  authMode: "api_key" | "none";
  tools: ListedMcpTool[];
};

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
  const base = input.basePath.replace(/\/+$/, "");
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
            description: "Tool result as Markdown.",
            content: {
              "text/markdown": { schema: { type: "string" } },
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
      title: input.name,
      version: "1.0.0",
      ...(input.description ? { description: input.description } : {}),
    },
    servers: [{ url: base }],
    paths,
    components: useBearer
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
      : {},
    ...(useBearer ? { security: [{ bearerAuth: [] }] } : {}),
  };
}

/**
 * Flatten an MCP `CallToolResult` into the Markdown body the OpenAPI surface
 * returns. This surface is consumed by OpenWebUI (and other OpenAPI tool-server
 * hosts), which stringify the whole HTTP body straight back into the model's
 * context and show it in a raw inspector panel. Returning the bare Markdown —
 * not the full `CallToolResult` object — keeps that context free of the
 * duplicated `structuredContent` blob (the same data our tool text already
 * renders as Markdown) and gives the host clean text to display.
 *
 * Each tool's `text` block, and each `resource` block's embedded `text` (the
 * citation snippet, whose attribution header is already inline), is concatenated
 * verbatim. `resource_link` / `image` / `audio` blocks carry no model-readable
 * text worth inlining (image refs already live in the resource Markdown), so
 * they are dropped. `structuredContent` and `_meta` are dropped too: OpenWebUI
 * does not render citations from OpenAPI tool servers, so the metadata is inert
 * here. The native MCP wire (`/mcp/{slug}`) is unaffected — it still returns the
 * full `CallToolResult` with both channels intact.
 */
export function toRestToolText(result: CallToolResult): string {
  const parts: string[] = [];
  for (const block of result.content ?? []) {
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (block.type === "resource") {
      const text = (block.resource as { text?: unknown } | undefined)?.text;
      if (typeof text === "string") parts.push(text);
    }
  }
  const text = parts.join("\n\n").trim();
  return text.length > 0 ? text : "Done.";
}
