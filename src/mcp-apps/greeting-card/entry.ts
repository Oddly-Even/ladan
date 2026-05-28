/**
 * View-side entry for the apps-demo greeting-card MCP App. Runs inside the
 * host's sandboxed iframe. Wires the official `@modelcontextprotocol/ext-apps`
 * `App` (postMessage handshake + tool transport) to the DOM glue in
 * `./view.ts`, then connects. Bundled by `scripts/build-mcp-apps.ts` into a
 * single inlined script the `ui://` resource serves.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachGreetingApp, type GreetingHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "apps-demo-greeting", version: "0.1.0" });
attachGreetingApp(app as unknown as GreetingHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
