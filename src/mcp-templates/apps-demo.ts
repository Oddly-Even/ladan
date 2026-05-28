/**
 * apps-demo template — DEV ONLY. Registered only outside production (see
 * `src/mcp-templates/index.ts`). It exposes a single `show_greeting` tool
 * that demonstrates the MCP Apps extension (SEP-1865): the tool declares an
 * associated interactive UI resource (`ui://apps-demo/greeting-card`) and
 * returns `structuredContent` for the host to render in a sandboxed iframe.
 *
 * Purpose: exercise the MCP-apps flow (tool `_meta.ui.resourceUri`, the
 * `ui://` resource, `structuredContent`) without depending on collections,
 * embeddings, models, or object storage. No operator parameters.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

export default defineMcpTemplate({
  id: "apps-demo",
  name: "MCP Apps demo (dev)",
  description:
    "Dev-only demo of the MCP Apps extension. Exposes show_greeting — a tool with an associated interactive ui:// resource — so the apps flow can be tested without backend data.",
  tags: [{ key: "template:apps-demo", label: "MCP Apps demo", kind: "system" }],
  parameters: {},
  setup: {
    kind: "parameter_form",
  },
  materialize() {
    return [{ kind: "apps_demo_greeting" }];
  },
});
