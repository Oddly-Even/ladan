/**
 * View-side entry for the lineage-graph MCP App. Runs inside the host's
 * sandboxed iframe; wires the `@modelcontextprotocol/ext-apps` `App` to
 * `./view.ts` and connects. Bundled by `scripts/build-mcp-apps.ts` for
 * `ui://knowledge/lineage`.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachLineageGraphApp, type LineageGraphHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "lineage", version: "0.1.0" });
attachLineageGraphApp(app as unknown as LineageGraphHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
