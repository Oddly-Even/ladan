/**
 * `clarify` tool kind — a model-driven elicitation primitive built on the MCP
 * Apps extension (SEP-1865). When a request is ambiguous, the calling model
 * asks the user a single multiple-choice question instead of guessing: it
 * passes the question text and the option list as tool input, and this tool
 * renders them as an interactive `ui://knowledge/clarify` card. The user's
 * pick is fed back to the model so it can proceed precisely.
 *
 * Like `apps_demo_greeting`, this kind has no backend dependencies (no DB rows,
 * embeddings, models, or object storage): the model supplies everything the
 * widget shows, so the toggle that exposes it (`enable_clarify` on the
 * knowledge template) needs no model-availability gating. Uses the official
 * `@modelcontextprotocol/ext-apps` SDK end to end:
 *   - server side: `registerAppTool` / `registerAppResource` (this file)
 *   - view side: the `App` client, bundled from `src/mcp-apps/clarify/entry.ts`.
 *
 * Flow (mirrors the greeting-card demo): the first call renders the widget; the
 * widget re-invokes this tool with `selected` set when the user picks, and that
 * second result's text ("User selected: …") is what the model reads.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { ToolDefinition } from "@/lib/mcp/types";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { CLARIFY_APP_CSS } from "@/lib/mcp/apps/host-css";
import { CLARIFY_TOOL_NAME } from "@/mcp-apps/clarify/view";

export const CLARIFY_KIND = "clarify" as const;

export { MCP_APP_MIME_TYPE };
export const CLARIFY_RESOURCE_URI = "ui://knowledge/clarify";
export { CLARIFY_TOOL_NAME };

const ClarifyOptionSchema = z.object({
  label: z.string().min(1).max(120).describe("Short choice label shown as a button."),
  value: z
    .string()
    .min(1)
    .max(200)
    .describe("The value returned to you when the user picks this option."),
  description: z.string().max(300).optional().describe("Optional one-line note under the label."),
});

export const ClarifyInputSchema = z.object({
  question: z.string().min(1).max(500).describe("The single clarifying question to ask the user."),
  options: z
    .array(ClarifyOptionSchema)
    .min(2)
    .max(8)
    .describe("The 2–8 choices to present to the user."),
  allowOther: z
    .boolean()
    .default(true)
    .describe("Show a free-text field so the user can answer with something not in the list."),
  selected: z
    .string()
    .optional()
    .describe(
      "Internal: the user's chosen value. The widget sets this when it re-invokes the tool; do not set it on the first call.",
    ),
});

export const ClarifyOutputSchema = z.object({
  question: z.string(),
  options: z.array(ClarifyOptionSchema),
  allowOther: z.boolean(),
  selected: z.string().optional(),
});

const DEFAULT_TITLE = "Ask the user a clarifying question";
const DEFAULT_DESCRIPTION =
  "Ask the user ONE multiple-choice clarifying question when their request is ambiguous or the search results are scattered across unrelated topics. Provide the question and 2–8 options; the user's pick is returned to you so you can search precisely. Prefer this over guessing. In hosts that support MCP Apps it renders as an interactive card; other hosts show the question and options as text.";

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function loadClarifyAppBundle(): string {
  return loadAppBundle("clarify");
}

/** The self-contained HTML the `ui://` resource serves (bundle inlined). */
export function clarifyAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Clarify</title>
    <style>${CLARIFY_APP_CSS}</style>
  </head>
  <body>
    <main id="clarify" data-mcp-app="knowledge/clarify">
      <p class="clarify__waiting">…</p>
    </main>
    <script>${loadClarifyAppBundle()}</script>
  </body>
</html>
`;
}

export type ClarifyOption = z.infer<typeof ClarifyOptionSchema>;
export type ClarifyInput = z.infer<typeof ClarifyInputSchema>;

/** Plain-text fallback for hosts without MCP Apps — the model can still act. */
function fallbackText(question: string, options: ClarifyOption[], allowOther: boolean): string {
  const lines = [question, ""];
  options.forEach((o, i) => {
    lines.push(`${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""} [${o.value}]`);
  });
  if (allowOther)
    lines.push(`${options.length + 1}. (other — the user may type a free-text answer)`);
  return lines.join("\n");
}

/**
 * Pure result builder for the clarify tool, shared by the registered handler
 * and unit tests. On the first call (`selected` unset) it returns the question
 * + options as a text fallback plus the `structuredContent` the widget renders.
 * On the widget's re-invocation (`selected` set) it returns the "User
 * selected: …" text the model reads, resolving the option label.
 */
export function buildClarifyResult(input: ClarifyInput): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: {
    question: string;
    options: ClarifyOption[];
    allowOther: boolean;
    selected?: string;
  };
} {
  const { question, options, allowOther, selected } = input;
  if (selected !== undefined) {
    const match = options.find((o) => o.value === selected);
    const text = match
      ? `User selected: ${match.label} (${selected})`
      : `User answered: ${selected}`;
    return {
      content: [{ type: "text", text }],
      structuredContent: { question, options, allowOther, selected },
    };
  }
  return {
    content: [{ type: "text", text: fallbackText(question, options, allowOther) }],
    structuredContent: { question, options, allowOther },
  };
}

export type BuildClarifyArgs = {
  toolName: string;
  title?: string;
  description?: string;
};

export function buildClarifyTool(args: BuildClarifyArgs): ToolDefinition {
  const title = args.title ?? DEFAULT_TITLE;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    annotations: ANNOTATIONS,
    inputSchema: ClarifyInputSchema.shape,
    register(server: McpServer) {
      registerAppResource(
        server,
        "clarify",
        CLARIFY_RESOURCE_URI,
        {
          title: "Clarify",
          description: "Interactive multiple-choice card for the clarify tool.",
        },
        (uri) => ({
          contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: clarifyAppHtml() }],
        }),
      );
      registerAppTool(
        server,
        args.toolName,
        {
          title,
          description,
          inputSchema: ClarifyInputSchema.shape,
          outputSchema: ClarifyOutputSchema.shape,
          annotations: ANNOTATIONS,
          _meta: { ui: { resourceUri: CLARIFY_RESOURCE_URI } },
        },
        (input) => buildClarifyResult(input),
      );
    },
  };
}
