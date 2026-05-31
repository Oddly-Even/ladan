/**
 * View-side entry for the transcript-viewer MCP App. Runs inside the host's
 * sandboxed iframe. Wires the official `@modelcontextprotocol/ext-apps` `App`
 * (postMessage handshake + tool transport) to the DOM glue in `./view.ts`,
 * then connects. Bundled by `scripts/build-mcp-apps.ts` into a single inlined
 * script the `ui://` resource serves.
 */
import { App, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { attachTranscriptViewerApp, type TranscriptViewerHost } from "./view";
import { syncHostStyles } from "../shared/host-styles";

const app = new App({ name: "transcript-viewer", version: "0.1.0" });
attachTranscriptViewerApp(app as unknown as TranscriptViewerHost, document);
void app.connect(new PostMessageTransport(window.parent, window.parent)).then(() => {
  syncHostStyles(app);
});
