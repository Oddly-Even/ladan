/**
 * View-side entry for the dataportal-browser MCP App. Runs inside the host's
 * sandboxed iframe. Wires the official `@modelcontextprotocol/ext-apps` `App`
 * (postMessage handshake + tool transport) to the DOM glue in `./view.ts`,
 * then connects. Bundled by `scripts/build-mcp-apps.ts` into a single inlined
 * script the `ui://knowledge/dataportal_results` resource serves.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachDataportalBrowserApp, type DataportalBrowserHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "dataportal_results", version: "0.1.0" });
attachDataportalBrowserApp(app as unknown as DataportalBrowserHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
