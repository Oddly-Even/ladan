/**
 * `apps_demo_greeting` tool kind — a self-contained demo of the MCP Apps
 * extension (SEP-1865). It declares an interactive UI resource and links the
 * tool to it via `_meta.ui.resourceUri`; the host renders the resource in a
 * sandboxed iframe and drives it over the app-bridge postMessage protocol.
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

export const GREETING_TOOL_NAME = "show_greeting";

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

/**
 * View-side app-bridge (the JS that runs inside the host's sandboxed iframe).
 * Implements the MCP Apps postMessage protocol by hand in dependency-free,
 * ES5-compatible vanilla JS: the official `@modelcontextprotocol/ext-apps`
 * client would have to be bundled into this inlined string, which needs a
 * build pipeline we don't have for a single dev-only asset. The protocol is
 * small enough to mirror faithfully — see the spec link in the file header.
 *
 * Flow:
 *   1. on load → send `ui/initialize` request to the host (window.parent)
 *   2. on the init result → send `ui/notifications/initialized`
 *   3. on `ui/notifications/tool-input` → show a pending line
 *   4. on `ui/notifications/tool-result` → render structuredContent.greeting
 *   5. on the "Greet" button → send a `tools/call` request back to the host
 *      and render the returned structuredContent (View → Host direction)
 */
export const GREETING_APP_BRIDGE_SCRIPT = `(function () {
  var nextId = 1;
  function post(msg) { window.parent.postMessage(msg, "*"); }
  function request(method, params) {
    var id = nextId++;
    post({ jsonrpc: "2.0", id: id, method: method, params: params || {} });
    return id;
  }
  function notify(method, params) {
    post({ jsonrpc: "2.0", method: method, params: params || {} });
  }
  function setMessage(text) {
    var el = document.getElementById("message");
    if (el) el.textContent = text;
  }
  function renderResult(result) {
    if (result && result.structuredContent && typeof result.structuredContent.greeting === "string") {
      setMessage(result.structuredContent.greeting);
      return;
    }
    if (result && result.content) {
      for (var i = 0; i < result.content.length; i++) {
        if (result.content[i].type === "text") { setMessage(result.content[i].text); return; }
      }
    }
  }
  var initId = -1;
  window.addEventListener("message", function (event) {
    var msg = event.data;
    if (!msg || msg.jsonrpc !== "2.0") return;
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      if (msg.id === initId && !msg.error) { notify("ui/notifications/initialized", {}); return; }
      if (!msg.error) renderResult(msg.result);
      return;
    }
    if (msg.method === "ui/notifications/tool-input") {
      var args = (msg.params || {}).arguments || {};
      if (args.name) setMessage("Greeting " + args.name + "…");
      return;
    }
    if (msg.method === "ui/notifications/tool-result") {
      renderResult(msg.params || {});
      return;
    }
  });
  // The <script> runs at end of <body>, so these elements already exist.
  var btn = document.getElementById("greet");
  if (btn) {
    btn.addEventListener("click", function () {
      var input = document.getElementById("name");
      var name = input && input.value ? input.value : "world";
      request("tools/call", { name: "${GREETING_TOOL_NAME}", arguments: { name: name } });
    });
  }
  // Kick off the handshake last, after listeners are wired.
  initId = request("ui/initialize", {
    appInfo: { name: "apps-demo-greeting", version: "0.1.0" },
    appCapabilities: {}
  });
})();`;

/**
 * Minimal MCP App HTML bundle: a self-contained interactive greeting card.
 * The host renders this in a sandboxed iframe and drives it over the bridge
 * above.
 */
export const GREETING_APP_HTML = `<!doctype html>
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
    <script>${GREETING_APP_BRIDGE_SCRIPT}</script>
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
          const greeting = greetingFor(name);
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
