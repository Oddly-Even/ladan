/**
 * View-side entry for the chart MCP App. Runs inside the host's sandboxed
 * iframe. Wires the official `@modelcontextprotocol/ext-apps` `App`
 * (postMessage handshake + tool transport) to the DOM glue in `./view.ts`,
 * then connects. Bundled by `scripts/build-mcp-apps.ts` into a single inlined
 * script the `ui://knowledge/chart` resource serves.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachChartApp, type ChartAppHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "create_chart", version: "0.1.0" });
attachChartApp(app as unknown as ChartAppHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
