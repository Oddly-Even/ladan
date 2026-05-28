/**
 * `apps_demo_greeting` tool kind — a self-contained demo of the MCP Apps
 * extension (SEP-1865). It declares an interactive UI resource and links the
 * tool to it via `_meta.ui.resourceUri`; the host renders the resource in a
 * sandboxed iframe and feeds it the tool's `structuredContent`.
 *
 * Spec: https://modelcontextprotocol.io/extensions/apps
 *   - UI resources use the `ui://` URI scheme.
 *   - They are served with the mimeType below.
 *   - The tool's `_meta.ui.resourceUri` points at the resource.
 *   - The call result carries `content` (model-facing) + `structuredContent`
 *     (the data the rendered UI binds to). The result does NOT echo the
 *     resourceUri — the host already fetched the template from the tool meta.
 *
 * This kind has no backend dependencies (no DB rows, embeddings, models, or
 * object storage) so it can exercise the apps flow in isolation. It's wired
 * up only through the dev-only `apps-demo` template.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";

export const APPS_DEMO_GREETING_KIND = "apps_demo_greeting" as const;

/** Exact mimeType the MCP Apps spec requires for `ui://` HTML resources. */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

export const GREETING_RESOURCE_URI = "ui://apps-demo/greeting-card";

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

/**
 * Minimal MCP App HTML bundle. The host renders this in a sandboxed iframe
 * and delivers `structuredContent` to it. The postMessage/app-bridge
 * handshake is intentionally a thin stub here — the full bridge (and the
 * `@modelcontextprotocol/ext-apps` client glue) is a later increment; this
 * demo proves the server-side declaration + serving contract.
 */
const GREETING_APP_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Greeting card</title>
  </head>
  <body>
    <main id="greeting-card" data-mcp-app="apps-demo/greeting-card">
      <p id="message">Waiting for greeting…</p>
    </main>
    <script>
      // Render the structuredContent the host injects for the associated tool.
      window.addEventListener("message", function (event) {
        var data = event.data && event.data.structuredContent;
        if (data && typeof data.greeting === "string") {
          document.getElementById("message").textContent = data.greeting;
        }
      });
    </script>
  </body>
</html>
`;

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
      server.registerResource(
        "greeting-card",
        GREETING_RESOURCE_URI,
        {
          title: "Greeting card",
          description: "Interactive greeting-card UI for the apps-demo tool.",
          mimeType: MCP_APP_MIME_TYPE,
        },
        async (uri) => ({
          contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: GREETING_APP_HTML }],
        }),
      );
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema: InputSchema.shape,
          outputSchema: OutputSchema.shape,
          annotations: ANNOTATIONS,
          _meta: { ui: { resourceUri: GREETING_RESOURCE_URI } },
        },
        async ({ name }) => {
          const greeting = `Hello, ${name}!`;
          const structuredContent = { name, greeting, greetedAt: new Date().toISOString() };
          return {
            content: [{ type: "text", text: greeting }],
            structuredContent,
          };
        },
      );
    },
  };
}
