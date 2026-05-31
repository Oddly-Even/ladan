/**
 * Server-side helpers for the transcript-viewer MCP App: the `ui://` resource
 * URI, the app name (for the bundle loader), and the HTML document with the
 * compiled view bundle inlined. Split out of `transcribe.ts` so the tool
 * builder and the resource registration share one source of truth — mirrors
 * the apps-demo / search-results pattern.
 */
import { loadAppBundle } from "@/lib/mcp/apps/bundle";
import { TRANSCRIPT_VIEWER_APP_CSS } from "@/lib/mcp/apps/host-css";

export const TRANSCRIPT_VIEWER_RESOURCE_URI = "ui://transcript-viewer/transcript";
export const TRANSCRIPT_VIEWER_APP_NAME = "transcript-viewer";

export function transcriptViewerAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Transcript</title>
    <style>${TRANSCRIPT_VIEWER_APP_CSS}</style>
  </head>
  <body>
    <main id="transcript" data-mcp-app="transcript-viewer/transcript">
      <p class="transcript__empty">Loading…</p>
    </main>
    <script>${loadAppBundle(TRANSCRIPT_VIEWER_APP_NAME)}</script>
  </body>
</html>
`;
}
