/**
 * Bridge a connected MCP `Client` into a Vercel AI SDK `ToolSet` so an LLM can
 * discover and call the server's tools in a `streamText` loop — the chat
 * preview's whole point: exercise the tools the way a real host would, instead
 * of the operator hand-filling args.
 *
 * AI SDK v6 has no MCP integration, so we map each advertised MCP tool to a
 * `dynamicTool` (its input schema is only known at runtime, from `listTools`):
 *   - `inputSchema: jsonSchema(tool.inputSchema)` — MCP advertises JSON Schema,
 *     which `jsonSchema()` accepts verbatim (no Zod reconstruction).
 *   - `execute` → `client.callTool`, returning a structured `AdapterToolOutput`
 *     that preserves BOTH the text blocks and any `resource_link` / embedded
 *     `resource` blocks. The chat UI renders the links; `toModelOutput`
 *     projects them into the model's view as readable, reusable URIs.
 *
 * Why surface resource links to the model (not just text): a tool that ingests
 * a file echoes a `resource_link` whose `uri` is the file's reusable handle.
 * Carrying that URI back into the model's context lets it hand the SAME file to
 * a *different* tool (e.g. on another server, whose own scope
 * can't see the first tool's ingest) without asking the user to re-upload — the
 * by-the-book MCP cross-server reuse flow. A real host receives these blocks;
 * dropping them would make the preview an unfaithful test area.
 *
 * Re-reading `listTools()` per request keeps the discovery flow
 * intact: the catalog starts as just `search_tools` / `load_tools`, and the
 * model activates tools mid-conversation — mirroring production.
 */
import type { JSONSchema7 } from "json-schema";
import { dynamicTool, jsonSchema, type ToolSet } from "ai";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

type McpContentBlock = {
  type: string;
  text?: string;
  uri?: string;
  name?: string;
  mimeType?: string;
  resource?: { uri?: string; name?: string; mimeType?: string; text?: string };
};

/** The uniform citation shape every retrieval/synthesis tool emits (see lib/mcp/citations.ts). */
type StructuredCitation = {
  n?: number;
  title?: string | null;
  source_url?: string;
  section?: string | null;
  score?: number;
};

type McpToolResult = {
  content?: McpContentBlock[];
  structuredContent?: { citations?: StructuredCitation[]; plan_deferred?: boolean };
  isError?: boolean;
};

/** A resource handle surfaced from a tool result — `resource_link` or embedded `resource`. */
export type AdapterResourceRef = {
  uri: string;
  name?: string;
  mimeType?: string;
};

/** A cited source projected from `structuredContent.citations`, for the UI sources list. */
export type AdapterCitation = {
  n: number;
  title: string | null;
  source_url: string;
  score?: number;
};

/**
 * Structured tool output handed to the AI SDK. `execute` returns this verbatim
 * (so the chat UI can render text + link chips + a sources list); `toModelOutput`
 * flattens it to the text the model actually reads. `citations` is UI-only — it
 * mirrors the tool's `structuredContent.citations` and never changes what the
 * model sees (the model grounds on the resource text / `[n]` prose as on the wire).
 */
export type AdapterToolOutput = {
  text: string;
  resources: AdapterResourceRef[];
  citations: AdapterCitation[];
  isError: boolean;
  /** True when a plan-mode stub deferred the call (`plan_deferred` marker, see plan-stub.ts). */
  deferred: boolean;
};

function adaptResult(result: McpToolResult): AdapterToolOutput {
  const content = result.content ?? [];
  const text = content
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n");
  const resources: AdapterResourceRef[] = [];
  for (const c of content) {
    if (c.type === "resource_link" && typeof c.uri === "string") {
      resources.push({ uri: c.uri, name: c.name, mimeType: c.mimeType });
    } else if (c.type === "resource" && typeof c.resource?.uri === "string") {
      // Embedded resource (e.g. search citations) — surface its URI too.
      resources.push({ uri: c.resource.uri, name: c.resource.name, mimeType: c.resource.mimeType });
    }
  }
  const citations: AdapterCitation[] = (result.structuredContent?.citations ?? [])
    .filter((c) => typeof c.source_url === "string")
    .map((c, i) => ({
      n: typeof c.n === "number" ? c.n : i + 1,
      title: c.title ?? null,
      source_url: c.source_url as string,
      score: typeof c.score === "number" ? c.score : undefined,
    }));
  return {
    text,
    resources,
    citations,
    isError: result.isError === true,
    deferred: result.structuredContent?.plan_deferred === true,
  };
}

/**
 * Flatten the structured output into the text the model sees. Reusable resource
 * URIs are appended as an explicit list so the model can route them to other
 * tools (cross-tool / cross-server file reuse).
 */
function toModelText(output: AdapterToolOutput): string {
  const linkLines = output.resources.length
    ? `\n\nLinked resources (reusable URIs — pass to another tool to reuse without re-uploading):\n` +
      output.resources
        .map((r) => `- ${r.name ?? r.uri}: ${r.uri}${r.mimeType ? ` (${r.mimeType})` : ""}`)
        .join("\n")
    : "";
  const body = output.text || (output.resources.length ? "" : "(no content)");
  return `${body}${linkLines}`;
}

export type McpToolDef = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

/**
 * List a server's tools, tolerating the -32601 a tool-less server throws (it has
 * no `tools/list` handler) — return `[]` rather than failing the chat request.
 */
export async function listToolsSafe(client: Client): Promise<McpToolDef[]> {
  try {
    return (await client.listTools()).tools;
  } catch {
    return [];
  }
}

/**
 * Build the AI SDK tool set from explicit tool definitions, executing each via
 * `execClient`. Separating "which tools exist" (defs) from "what runs them"
 * (execClient) lets the chat define a server's full catalog up front — needed
 * so `activeTools` can gate it through the discovery flow — while still running
 * calls against the live discovery connection. The `execute` closures hold
 * `execClient`, so keep it open until the `streamText` run finishes.
 */
export function buildAiSdkToolsFromDefs(execClient: Client, defs: McpToolDef[]): ToolSet {
  const tools: ToolSet = {};
  for (const def of defs) {
    tools[def.name] = dynamicTool({
      // MCP `title` is the human label (e.g. "Ingest files from URLs"); the AI
      // SDK forwards it onto the streamed tool part so the chat can show it.
      title: def.title ?? def.name,
      description: def.description ?? def.name,
      inputSchema: jsonSchema((def.inputSchema ?? { type: "object" }) as JSONSchema7),
      execute: async (input): Promise<AdapterToolOutput> => {
        // The SDK's default per-request timeout is 60s — too tight for tools
        // that legitimately block (get_transcript's bounded `wait` runs up to
        // ~110s). 3 minutes + reset-on-progress is the host-side knob any real
        // MCP host tunes the same way.
        const result = (await execClient.callTool(
          {
            name: def.name,
            arguments: (input ?? {}) as Record<string, unknown>,
          },
          undefined,
          { timeout: 180_000, resetTimeoutOnProgress: true },
        )) as McpToolResult;
        return adaptResult(result);
      },
      // The model reads flattened text (incl. reusable resource URIs); the chat
      // UI renders the structured `execute` output (text + link chips).
      toModelOutput: ({ output }) => {
        const o = output as AdapterToolOutput;
        const text = toModelText(o);
        return o.isError
          ? { type: "error-text", value: `Tool error: ${o.text || "(no message)"}` }
          : { type: "text", value: text };
      },
    });
  }
  return tools;
}
