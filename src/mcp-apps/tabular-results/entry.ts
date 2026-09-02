/**
 * View-side entry for the tabular-results MCP App. Runs inside the host's
 * sandboxed iframe. Wires the official `@modelcontextprotocol/ext-apps` `App`
 * (postMessage handshake + tool transport) to the DOM glue in `./view.ts`,
 * then connects. Bundled by `scripts/build-mcp-apps.ts` into a single inlined
 * script the `ui://knowledge/tabular_results` resource serves.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachTabularResultsApp, type TabularResultsHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "tabular_results", version: "0.1.0" });
attachTabularResultsApp(app as unknown as TabularResultsHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
