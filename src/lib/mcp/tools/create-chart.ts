/**
 * `create_chart` tool kind — render a chart from data the CALLING MODEL
 * supplies. The model assembles numbers from anywhere (Ladan tool results,
 * other tools in the conversation, documents outside Ladan) and passes them
 * as tool input; the tool validates the spec, echoes it as
 * `structuredContent`, and MCP Apps hosts render it with the shared SVG chart
 * module (`ui://knowledge/chart`). Ladan becomes the conversation's
 * visualization surface.
 *
 * Like `ask_user`, the tool is pure: no collections, no models, no storage —
 * the input IS the data. Unlike `ask_user`, it has no value on a host that
 * can't render the widget (the text fallback would only echo the model's own
 * numbers back at it), so surfaces emit it only when the `resultUi` policy is
 * on. The markdown-table text fallback still ships for the mixed-host case
 * (one service consumed by both Apps-capable and plain clients).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  getUiCapability,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import type { ToolDefinition } from "@/lib/mcp/types";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { CHART_APP_CSS } from "@/lib/mcp/apps/host-css";

export const CREATE_CHART_KIND = "create_chart" as const;

export const CHART_RESOURCE_URI = "ui://knowledge/chart";

const ChartSeriesSchema = z.object({
  name: z.string().min(1).max(80).optional().describe("Series name, shown in the legend."),
  values: z
    .array(z.number().nullable())
    .min(1)
    .max(100)
    .describe("One number per label, in label order. Use null for a missing point."),
});

export const CreateChartInputSchema = z.object({
  type: z
    .enum(["bar", "line", "pie", "scatter"])
    .describe(
      "Chart type. bar: compare categories. line: trend over an ordered axis (years, months). pie: parts of one whole (max 12 slices, single series). scatter: numeric x/y relation.",
    ),
  title: z.string().min(1).max(120).optional().describe("Chart title."),
  x_label: z.string().min(1).max(80).optional().describe("X-axis label."),
  y_label: z.string().min(1).max(80).optional().describe("Y-axis label."),
  labels: z
    .array(z.string().min(1).max(80))
    .min(1)
    .max(100)
    .describe("Category / x-axis labels, one per data point."),
  series: z
    .array(ChartSeriesSchema)
    .min(1)
    .max(8)
    .describe(
      "1–8 data series. Every series must have exactly one value per label. Pie takes exactly one series.",
    ),
  stacked: z.boolean().optional().describe("Bar only: stack the series instead of grouping."),
});

export type CreateChartInput = z.infer<typeof CreateChartInputSchema>;

/** Cross-field rules the wire schema can't carry (registerTool takes a raw shape). */
export function validateChartSpec(input: CreateChartInput): string | null {
  const mismatched = input.series.findIndex((s) => s.values.length !== input.labels.length);
  if (mismatched !== -1) {
    return `series[${mismatched}] has ${input.series[mismatched]!.values.length} values but there are ${input.labels.length} labels — every series needs exactly one value per label`;
  }
  if (input.type === "pie") {
    if (input.series.length !== 1) return "pie takes exactly one series";
    if (input.labels.length > 12)
      return "pie is unreadable past 12 slices — aggregate the tail into an 'other' bucket or use a bar chart";
  }
  if (input.stacked && input.type !== "bar") return "stacked applies to bar charts only";
  return null;
}

const DEFAULT_TITLE = "Render a chart";
const DEFAULT_DESCRIPTION =
  "Render a chart (bar, line, pie, or scatter) from data you supply — use it whenever a visual would communicate numbers better than prose: comparisons, trends, distributions. The data comes from YOUR input, so you can chart anything you have assembled in this conversation, including numbers from multiple documents or tools. Pass labels plus 1–8 series with one value per label. When the result says the chart was rendered, the user already SEES it — reply with a short caption and do not repeat the data as a table. When the result returns a markdown table instead, this client cannot render charts: relay the table.";

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** The self-contained HTML the `ui://` resource serves (bundle inlined). */
export function chartAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Chart</title>
    <style>${CHART_APP_CSS}</style>
  </head>
  <body>
    <main id="chart" data-mcp-app="knowledge/chart">
      <p class="chart-app__waiting">…</p>
    </main>
    <script>${loadAppBundle("chart")}</script>
  </body>
</html>
`;
}

/** Markdown-table text fallback: labels as rows, series as columns. */
function fallbackText(input: CreateChartInput): string {
  const names = input.series.map((s, i) => s.name ?? `Serie ${i + 1}`);
  const lines: string[] = [];
  if (input.title) lines.push(`**${input.title}** (${input.type})`, "");
  lines.push(`| ${input.x_label ?? "label"} | ${names.join(" | ")} |`);
  lines.push(`| --- | ${names.map(() => "---:").join(" | ")} |`);
  input.labels.forEach((label, i) => {
    const cells = input.series.map((s) => {
      const v = s.values[i];
      return v === null || v === undefined ? "–" : String(v);
    });
    lines.push(`| ${label} | ${cells.join(" | ")} |`);
  });
  return lines.join("\n");
}

/**
 * Pure result builder, shared by the registered handler and unit tests.
 * Returns the validated spec verbatim as `structuredContent` (the widget's
 * data), or an `isError` text for a spec that fails the cross-field rules.
 *
 * The TEXT channel adapts to the connected client (the ask_user pattern,
 * checked per call via the ui extension capability): an MCP Apps host renders
 * the widget, so the text is a short confirmation that tells the model NOT to
 * repeat the data — echoing the table under a rendered chart is the failure
 * mode this prevents. A host without the capability gets the markdown table,
 * which is the only rendering its user will see.
 */
export function buildCreateChartResult(
  input: CreateChartInput,
  opts: { hostRendersApps?: boolean } = {},
):
  | {
      content: Array<{ type: "text"; text: string }>;
      structuredContent: CreateChartInput;
    }
  | { content: Array<{ type: "text"; text: string }>; isError: true } {
  const error = validateChartSpec(input);
  if (error) return { content: [{ type: "text", text: error }], isError: true };
  const text = opts.hostRendersApps
    ? `Chart rendered${input.title ? `: "${input.title}"` : ""} (${input.type}, ${input.series.length} series × ${input.labels.length} points). The user sees the interactive chart — reply with a short caption; do NOT repeat the data as a table.`
    : fallbackText(input);
  return {
    content: [{ type: "text", text }],
    structuredContent: input,
  };
}

export type BuildCreateChartArgs = {
  toolName: string;
  title?: string;
  description?: string;
};

export function buildCreateChartTool(args: BuildCreateChartArgs): ToolDefinition {
  const title = args.title ?? DEFAULT_TITLE;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    annotations: ANNOTATIONS,
    inputSchema: CreateChartInputSchema.shape,
    outputSchema: CreateChartInputSchema,
    register(server: McpServer) {
      registerAppResource(
        server,
        "chart",
        CHART_RESOURCE_URI,
        {
          title: "Chart",
          description: "Interactive chart rendering for the create_chart tool.",
        },
        (uri) => ({
          contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: chartAppHtml() }],
        }),
      );
      registerAppTool(
        server,
        args.toolName,
        {
          title,
          description,
          inputSchema: CreateChartInputSchema.shape,
          outputSchema: CreateChartInputSchema.shape,
          annotations: ANNOTATIONS,
          _meta: { ui: { resourceUri: CHART_RESOURCE_URI } },
        },
        async (input: CreateChartInput) =>
          buildCreateChartResult(input, {
            // Per-call: hosts that render MCP Apps declare the ui extension
            // capability at initialize (SEP-1865). Absent ⇒ the markdown
            // table is the only rendering the user gets.
            hostRendersApps: getUiCapability(server.server.getClientCapabilities()) !== undefined,
          }),
      );
    },
  };
}
