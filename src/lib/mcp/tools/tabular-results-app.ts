/**
 * Shared `ui://` resource for the tabular-results MCP App — the interactive
 * grid that renders the tabular tools' `structuredContent` (sortable columns,
 * client-side pagination over the row-capped result, truncation/coverage
 * banners). One resource serves all six tabular tools (both the collection
 * `*_dataset` trio and the workbench `*_table` trio); each opted-in tool
 * advertises it via `_meta.ui.resourceUri`.
 *
 * Attachment is opt-in per service via the `resultUi` runtime-policy axis —
 * the same switch that gates the search-results cards. The tools' wire text
 * and `structuredContent` are emitted regardless; only the app advertisement
 * is gated, so non-Apps hosts see an unchanged tool.
 *
 * View side: `src/mcp-apps/tabular-results/` (bundled by
 * `scripts/build-mcp-apps.ts`).
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { TABULAR_RESULTS_APP_CSS } from "@/lib/mcp/apps/host-css";

export const TABULAR_RESULTS_RESOURCE_URI = "ui://knowledge/tabular_results";

/** The self-contained HTML the `ui://` resource serves (bundle inlined). */
export function tabularResultsAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Tabular results</title>
    <style>${TABULAR_RESULTS_APP_CSS}</style>
  </head>
  <body>
    <main id="tabular-results" data-mcp-app="knowledge/tabular_results">
      <p class="tab-results__waiting">…</p>
    </main>
    <script>${loadAppBundle("tabular-results")}</script>
  </body>
</html>
`;
}

/**
 * Register the shared tabular-results `ui://` resource. A server carries up to
 * six tabular tools that opt into the UI; they share one resource, so a second
 * registration is a harmless duplicate we swallow (search-results pattern).
 */
export function registerTabularResultsApp(server: McpServer): void {
  try {
    registerAppResource(
      server,
      "tabular-results",
      TABULAR_RESULTS_RESOURCE_URI,
      {
        title: "Tabular results",
        description: "Interactive grid for tabular query results.",
      },
      (uri) => ({
        contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: tabularResultsAppHtml() }],
      }),
    );
  } catch {
    // Already registered on this server — identical content, ignore.
  }
}
