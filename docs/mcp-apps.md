# MCP Apps (interactive `ui://` widgets)

Ladan tools attach interactive HTML widgets that MCP hosts render inline in the chat (the MCP Apps extension, SEP-1865, via `@modelcontextprotocol/ext-apps`). A host that supports the extension shows the widget. Every other host reads the same tool's text channel and sees no difference.

## App inventory

| App                | `ui://` URI                         | Tools                                                          | Gate                                         |
| ------------------ | ----------------------------------- | -------------------------------------------------------------- | -------------------------------------------- |
| ask-user           | `ui://knowledge/ask_user`           | `ask_user`                                                     | always on (third fallback after elicitation) |
| search-results     | `ui://search-results/cards`         | `search_knowledge`                                             | `resultUi` policy                            |
| tabular-results    | `ui://knowledge/tabular_results`    | the six tabular tools (query, inspect, assert × dataset/table) | `resultUi` policy                            |
| chart              | `ui://knowledge/chart`              | `create_chart`                                                 | `resultUi` policy (tool only emitted then)   |
| dataportal-browser | `ui://knowledge/dataportal_results` | `search_dataportal`                                            | `resultUi` policy                            |
| scope-card         | `ui://knowledge/scope_card`         | `describe_scope`                                               | `resultUi` policy                            |
| lineage-graph      | `ui://knowledge/lineage`            | `get_lineage`                                                  | `resultUi` policy                            |
| citations-panel    | `ui://knowledge/citations`          | `overview`, `research`, `qa`                                   | `resultUi` policy                            |
| transcript-viewer  | `ui://transcript-viewer/transcript` | `get_transcript`                                               | always on                                    |

The dataportal browser is the one widget that calls back: facet clicks and page turns re-invoke `search_dataportal` through the host (`callServerTool`), targeting the wire name stamped into `structuredContent.tool_name` and reproducing the filters from `structuredContent.applied`. The data lives upstream at dataportal.se, so there is no lossless local copy to page over. The scope card, lineage graph, and citations panel are render-only. The citations panel is one app shared by every tool that emits the uniform `structuredContent.citations` contract (`src/lib/mcp/citations.ts`).

The tabular-results grid renders a query result as a sortable table with client-side pagination (50 rows per page over the row-capped result), a truncation banner when the SQL produced more rows than the cap, and a coverage banner when unparseable CSV lines were skipped. An `explain` result renders as the plan text. Chartable results (one label column plus numeric columns, at most 100 rows) get a table/chart toggle.

## Charts

`src/mcp-apps/shared/charts.ts` renders bar, line, pie, and scatter charts as plain SVG: multi-series, legend, axis labels, stacked bars, locale-aware tick formatting. No chart library. Chart chrome inherits the host text color, series marks use a fixed 8-hue cycle that reads on light and dark surfaces (the MCP Apps style variables define no categorical palette).

Two consumers share the module:

- The tabular-results grid's chart mode. The widget picks bar for category labels and line for numeric or date labels. The user toggles table and chart.
- The `create_chart` tool: the calling model supplies the data as tool input (`type`, `labels`, 1 to 8 `series`, optional title and axis labels). The model charts anything it has assembled in the conversation, including numbers from documents outside Ladan. The tool is pure (no collections, no models) and validates the spec server-side. Non-Apps hosts get the data back as a markdown table. Because that fallback only echoes the model's own numbers, surfaces emit the tool only when `resultUi` is on.

## The two channels

Every tool follows one rule: readable text in `content[0].text`, lossless data in `structuredContent`, both rendered from the same capped set. The widget binds to `structuredContent`. The text channel stays byte-identical whether or not a widget is attached, so non-Apps hosts and existing clients see an unchanged tool.

The tabular tools add a `view` discriminator (`"query"`, `"inspect"`, `"checks"`) to `structuredContent` so one shared app serves all six tabular tools: the query grid, a schema card (column types, value profiles, sample rows), and a pass/fail checklist. The text JSON does not carry `view`.

## Host support

Hosts that render the widgets declare the MCP Apps ui extension capability at initialize. A host without it (Eneo today, see [Eneo](eneo.md)) shows the tool's text channel instead: same data, no interactivity. `create_chart` checks the capability per call and adapts its text — a short caption when the host renders the chart (so the model does not echo the data as a table under a visible chart), the full markdown table when the text is the only rendering the user gets.

## The `resultUi` gate

`resultUi` is a per-service runtime-policy axis: attach interactive MCP Apps result UI where a tool has one. It gates the search-result cards and the tabular-results grid together. `ask_user` stays always-on because it has value on every host (elicitation form, text option list). Set it with the `set_service_runtime_policy` management op. See [Services](services.md) for the full policy table.

Only the `_meta.ui.resourceUri` advertisement and the `ui://` resource registration are gated. `structuredContent` and declared output schemas are core MCP and always on.

## Build pipeline

Each app is a directory under `src/mcp-apps/<name>/`:

- `entry.ts` connects the ext-apps `App` client over `PostMessageTransport` and adopts host styles. It is the only file that imports the SDK.
- `view.ts` is pure DOM glue with no SDK imports and no browser globals at module load, so jsdom unit tests drive it directly.
- `generated/bundle.js` is the esbuild output (gitignored).

`scripts/build-mcp-apps.ts` bundles every entry into a self-contained IIFE (`bun run build:mcp-apps`). The `ui://` resource handler inlines the bundle into a single HTML document (`loadAppBundle` in `src/lib/mcp/apps/bundle.ts`, mtime-cached). Per-app CSS lives in `src/lib/mcp/apps/host-css.ts` and keys off the host's injected style variables (`--color-*`, `--font-*`), with `color-mix` fallbacks. Widgets adopt the host theme, never the Ladan palette.

Dev loop: `DEV_MCP_APPS=1 bun run dev` rebuilds bundles on change. Hosts cache a `ui://` resource for the life of the connection, so reconnect the Inspector (or restart the host) after changing an app. See [Local development](development.md) for `bun run mcp:inspect`.

## Adding a widget to a tool

1. Create `src/mcp-apps/<name>/{entry.ts,view.ts}` and add the entry to `MCP_APPS` in `scripts/build-mcp-apps.ts`.
2. Add a `<NAME>_APP_CSS` block in `src/lib/mcp/apps/host-css.ts`.
3. In the tool's `register(server)`: register the `ui://` resource (`mimeType: text/html;profile=mcp-app`) and advertise it with `_meta: { ui: { resourceUri } }` on the tool. Share one resource across tools where the rendering is the same (see `registerTabularResultsApp`).
4. Emit the widget's data as `structuredContent` and declare an `outputSchema`. Error results are `isError` text and exempt from schema validation.
5. Gate the advertisement on `resultUi` unless the tool is useless without a host that renders it.

Localize widget chrome from `app.getHostContext()?.locale` (Swedish and English, `sv` prefix check).

Source: `src/mcp-apps/`, `scripts/build-mcp-apps.ts`, `src/lib/mcp/apps/`, `src/lib/mcp/tools/tabular-results-app.ts`, `src/lib/mcp/tools/tabular-shared.ts`, `src/lib/mcp/tools/ask-user.ts`, `src/lib/mcp/tools/search-knowledge.ts`, `src/lib/runtime/policy.ts`.
