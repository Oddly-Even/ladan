/**
 * View-side entry for the scope-card MCP App. Runs inside the host's sandboxed
 * iframe; wires the `@modelcontextprotocol/ext-apps` `App` to `./view.ts` and
 * connects. Bundled by `scripts/build-mcp-apps.ts` for `ui://knowledge/scope_card`.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachScopeCardApp, type ScopeCardHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "scope_card", version: "0.1.0" });
attachScopeCardApp(app as unknown as ScopeCardHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
