/**
 * View-side entry for the ask_user MCP App. Runs inside the host's sandboxed
 * iframe. Wires the official `@modelcontextprotocol/ext-apps` `App` (postMessage
 * handshake + tool transport) to the DOM glue in `./view.ts`, then connects.
 * Bundled by `scripts/build-mcp-apps.ts` into a single inlined script the
 * `ui://knowledge/ask_user` resource serves.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachAskUserApp, type AskUserHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "ask_user", version: "0.1.0" });
attachAskUserApp(app as unknown as AskUserHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
