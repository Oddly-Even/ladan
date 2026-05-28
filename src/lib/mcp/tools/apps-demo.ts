/**
 * `apps_demo_greeting` tool kind — a self-contained demo of the MCP Apps
 * extension (SEP-1865). It declares an interactive UI resource and links the
 * tool to it via `_meta.ui.resourceUri`; the host renders the resource in a
 * sandboxed iframe and drives it over the app-bridge postMessage protocol.
 *
 * Uses the official `@modelcontextprotocol/ext-apps` SDK end to end:
 *   - server side: `registerAppTool` / `registerAppResource` (this file)
 *   - view side: the `App` client, bundled from
 *     `src/mcp-apps/greeting-card/entry.ts` into an inlined script (see
 *     `scripts/build-mcp-apps.ts`).
 *
 * This kind has no backend dependencies (no DB rows, embeddings, models, or
 * object storage) so it can exercise the apps flow in isolation. It's wired
 * up only through the dev-only `apps-demo` template.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { ToolDefinition } from "@/lib/mcp/types";
import { GREETING_TOOL_NAME } from "@/mcp-apps/greeting-card/view";

export const APPS_DEMO_GREETING_KIND = "apps_demo_greeting" as const;

/** MimeType the MCP Apps spec requires for `ui://` HTML resources. */
export const MCP_APP_MIME_TYPE = RESOURCE_MIME_TYPE;

export const GREETING_RESOURCE_URI = "ui://apps-demo/greeting-card";
export { GREETING_TOOL_NAME };

const InputSchema = z.object({
  name: z.string().min(1).max(100).describe("The name of the person to greet."),
});

const OutputSchema = z.object({
  name: z.string().describe("The greeted name, echoed back."),
  greeting: z.string().describe("The full greeting line shown in the UI."),
  greetedAt: z.string().describe("ISO-8601 timestamp of when the greeting was produced."),
});

const DEFAULT_TITLE = "Greeting card (MCP App demo)";
const DEFAULT_DESCRIPTION =
  "Demo of the MCP Apps flow: returns a greeting and renders it in an interactive greeting-card UI. Pass a name; the response carries both a text greeting and structured data the bundled ui:// resource displays.";

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function greetingFor(name: string): string {
  return `Hello, ${name}!`;
}

const BUNDLE_PATH = path.join(process.cwd(), "src/mcp-apps/greeting-card/generated/bundle.js");

let cached: { mtimeMs: number; code: string } | null = null;

/**
 * The compiled View bundle (the `App` client). Cached by file mtime so a dev
 * rebuild (via `scripts/dev.ts`) is picked up on the next call without a
 * server restart, while repeated reads stay cheap. Only reached on dev/test
 * (apps-demo is dev-only). Throws a clear message if the artifact is missing.
 */
export function loadGreetingAppBundle(): string {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(BUNDLE_PATH).mtimeMs;
  } catch {
    throw new Error(
      `greeting-card app bundle missing at ${BUNDLE_PATH} — run \`bun run build:mcp-apps\``,
    );
  }
  if (cached === null || cached.mtimeMs !== mtimeMs) {
    cached = { mtimeMs, code: readFileSync(BUNDLE_PATH, "utf8") };
  }
  return cached.code;
}

/** The self-contained HTML the `ui://` resource serves (bundle inlined). */
export function greetingAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Greeting card</title>
  </head>
  <body>
    <main id="greeting-card" data-mcp-app="apps-demo/greeting-card">
      <p id="message">Waiting for greeting…</p>
      <input id="name" type="text" placeholder="Name" />
      <button id="greet" type="button">Greet</button>
    </main>
    <script>${loadGreetingAppBundle()}</script>
  </body>
</html>
`;
}

export type BuildAppsDemoGreetingArgs = {
  toolName: string;
  title?: string;
  description?: string;
};

export function buildAppsDemoGreetingTool(args: BuildAppsDemoGreetingArgs): ToolDefinition {
  const title = args.title ?? DEFAULT_TITLE;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    annotations: ANNOTATIONS,
    inputSchema: InputSchema.shape,
    register(server: McpServer) {
      registerAppResource(
        server,
        "greeting-card",
        GREETING_RESOURCE_URI,
        {
          title: "Greeting card",
          description: "Interactive greeting-card UI for the apps-demo tool.",
        },
        (uri) => ({
          contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: greetingAppHtml() }],
        }),
      );
      registerAppTool(
        server,
        args.toolName,
        {
          title,
          description,
          inputSchema: InputSchema.shape,
          outputSchema: OutputSchema.shape,
          annotations: ANNOTATIONS,
          _meta: { ui: { resourceUri: GREETING_RESOURCE_URI } },
        },
        ({ name }) => {
          const greeting = greetingFor(name);
          return {
            content: [{ type: "text", text: greeting }],
            structuredContent: { name, greeting, greetedAt: new Date().toISOString() },
          };
        },
      );
    },
  };
}
