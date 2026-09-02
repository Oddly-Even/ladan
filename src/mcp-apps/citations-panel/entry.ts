/**
 * View-side entry for the citations-panel MCP App. Runs inside the host's
 * sandboxed iframe; wires the `@modelcontextprotocol/ext-apps` `App` to
 * `./view.ts` and connects. Bundled by `scripts/build-mcp-apps.ts` for
 * `ui://knowledge/citations`.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachCitationsPanelApp, type CitationsPanelHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "citations", version: "0.1.0" });
attachCitationsPanelApp(app as unknown as CitationsPanelHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
