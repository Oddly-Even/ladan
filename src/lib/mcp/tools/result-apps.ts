/**
 * The render-only result MCP Apps — `ui://` registrations shared by the tools
 * that attach them (all gated on the `resultUi` runtime policy):
 *
 *   - scope-card (`ui://knowledge/scope_card`) — `describe_scope`'s
 *     "what can I help with" answer as knowledge-space cards.
 *   - lineage-graph (`ui://knowledge/lineage`) — `get_lineage`'s provenance
 *     chain as a vertical level-by-level list.
 *   - citations-panel (`ui://knowledge/citations`) — the uniform
 *     `structuredContent.citations` contract (`src/lib/mcp/citations.ts`)
 *     shared by `overview`, `deep_research` (research), and the file
 *     workbench's `qa`, as clickable source cards.
 *
 * All three are render-only: no `callServerTool`, the widget just displays
 * the structured payload the tool already emits. View side:
 * `src/mcp-apps/{scope-card,lineage-graph,citations-panel}/`.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import {
  CITATIONS_PANEL_APP_CSS,
  LINEAGE_GRAPH_APP_CSS,
  SCOPE_CARD_APP_CSS,
} from "@/lib/mcp/apps/host-css";

export const SCOPE_CARD_RESOURCE_URI = "ui://knowledge/scope_card";
export const LINEAGE_GRAPH_RESOURCE_URI = "ui://knowledge/lineage";
export const CITATIONS_PANEL_RESOURCE_URI = "ui://knowledge/citations";

function appHtml(opts: { title: string; css: string; mountId: string; app: string }): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${opts.title}</title>
    <style>${opts.css}</style>
  </head>
  <body>
    <main id="${opts.mountId}" data-mcp-app="knowledge/${opts.app}">
      <p class="app__waiting">…</p>
    </main>
    <script>${loadAppBundle(opts.app)}</script>
  </body>
</html>
`;
}

export function scopeCardAppHtml(): string {
  return appHtml({
    title: "Scope",
    css: SCOPE_CARD_APP_CSS,
    mountId: "scope-card",
    app: "scope-card",
  });
}

export function lineageGraphAppHtml(): string {
  return appHtml({
    title: "Lineage",
    css: LINEAGE_GRAPH_APP_CSS,
    mountId: "lineage",
    app: "lineage-graph",
  });
}

export function citationsPanelAppHtml(): string {
  return appHtml({
    title: "Citations",
    css: CITATIONS_PANEL_APP_CSS,
    mountId: "citations",
    app: "citations-panel",
  });
}

function registerOnce(
  server: McpServer,
  name: string,
  uri: string,
  description: string,
  html: () => string,
): void {
  try {
    registerAppResource(server, name, uri, { title: name, description }, (u) => ({
      contents: [{ uri: u.href, mimeType: MCP_APP_MIME_TYPE, text: html() }],
    }));
  } catch {
    // Already registered on this server — identical content, ignore.
  }
}

export function registerScopeCardApp(server: McpServer): void {
  registerOnce(
    server,
    "scope-card",
    SCOPE_CARD_RESOURCE_URI,
    "Knowledge-space cards for describe_scope.",
    scopeCardAppHtml,
  );
}

export function registerLineageGraphApp(server: McpServer): void {
  registerOnce(
    server,
    "lineage-graph",
    LINEAGE_GRAPH_RESOURCE_URI,
    "Provenance chain for get_lineage.",
    lineageGraphAppHtml,
  );
}

/** Shared by overview / research / qa — several tools, one resource. */
export function registerCitationsPanelApp(server: McpServer): void {
  registerOnce(
    server,
    "citations-panel",
    CITATIONS_PANEL_RESOURCE_URI,
    "Clickable source citations for synthesis tools.",
    citationsPanelAppHtml,
  );
}
