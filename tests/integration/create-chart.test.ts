/**
 * The `create_chart` tool — model-supplied chart rendering:
 *
 *   1. `buildCreateChartResult` — the pure handler: a valid spec echoes as
 *      `structuredContent` with a markdown-table text fallback; cross-field
 *      violations (value/label length mismatch, multi-series pie, stacked
 *      line) return `isError` text the model can act on.
 *   2. Wire contract: the tool exists ONLY when the `resultUi` policy is on,
 *      advertises `_meta.ui.resourceUri`, and serves the chart app at its
 *      `ui://` resource.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  buildCreateChartResult,
  chartAppHtml,
  CHART_RESOURCE_URI,
  validateChartSpec,
  type CreateChartInput,
} from "@/lib/mcp/tools/create-chart";
import { MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { runtimeToolModels } from "@/lib/runtime/policy";
import { closeQueueConnections } from "@/lib/queue/queues";
import { connectRuntimeSurfaceWithModels } from "../helpers/runtime-surface";
// Side-effect: register the bundled templates.
import "@/mcp-templates";

const SPEC: CreateChartInput = {
  type: "bar",
  title: "Ärenden per kanal",
  labels: ["Telefon", "E-post", "Besök"],
  series: [{ name: "2024", values: [120, 80, 30] }],
};

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

describe("buildCreateChartResult — pure handler", () => {
  it("echoes a valid spec as structuredContent with a markdown-table fallback", () => {
    const result = buildCreateChartResult(SPEC);
    if ("isError" in result) throw new Error("expected success");
    expect(result.structuredContent).toEqual(SPEC);
    const text = result.content[0]!.text;
    expect(text).toContain("**Ärenden per kanal** (bar)");
    expect(text).toContain("| Telefon | 120 |");
    expect(text).toContain("| --- | ---: |");
  });

  it("renders null values as a dash in the fallback table", () => {
    const result = buildCreateChartResult({
      ...SPEC,
      series: [{ values: [120, null, 30] }],
    });
    if ("isError" in result) throw new Error("expected success");
    expect(result.content[0]!.text).toContain("| E-post | – |");
  });

  it("returns a caption instead of the table when the host renders MCP Apps", () => {
    const result = buildCreateChartResult(SPEC, { hostRendersApps: true });
    if ("isError" in result) throw new Error("expected success");
    const text = result.content[0]!.text;
    expect(text).toContain("Chart rendered");
    expect(text).toContain("Ärenden per kanal");
    expect(text).toContain("do NOT repeat the data as a table");
    expect(text).not.toContain("| Telefon |");
    // The widget's data channel is identical either way.
    expect(result.structuredContent).toEqual(SPEC);
  });

  it("rejects a series whose length mismatches the labels", () => {
    const result = buildCreateChartResult({
      ...SPEC,
      series: [{ values: [1, 2] }],
    });
    expect("isError" in result && result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("series[0] has 2 values but there are 3 labels");
  });

  it("rejects a multi-series pie and a stacked non-bar", () => {
    expect(
      validateChartSpec({
        ...SPEC,
        type: "pie",
        series: [{ values: [1, 2, 3] }, { values: [4, 5, 6] }],
      }),
    ).toContain("exactly one series");
    expect(validateChartSpec({ ...SPEC, type: "line", stacked: true })).toContain(
      "bar charts only",
    );
  });

  it("rejects a pie past 12 slices", () => {
    const labels = Array.from({ length: 13 }, (_, i) => `l${i}`);
    expect(
      validateChartSpec({
        type: "pie",
        labels,
        series: [{ values: labels.map((_, i) => i + 1) }],
      }),
    ).toContain("12 slices");
  });
});

describe("create_chart — wire contract", () => {
  it("resultUi ON: tool advertised with _meta.ui, result carries the spec, resource serves the app", async () => {
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [] },
      runtimeToolModels({ resultUi: true }),
    );
    try {
      const { tools } = (await client.listTools()) as {
        tools: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>;
      };
      const tool = tools.find((t) => t.name === "create_chart");
      expect(tool).toBeDefined();
      expect(tool!._meta?.ui?.resourceUri).toBe(CHART_RESOURCE_URI);

      const result = (await client.callTool({
        name: "create_chart",
        arguments: SPEC,
      })) as { structuredContent?: unknown };
      expect(result.structuredContent).toEqual(SPEC);

      const resource = await client.readResource({ uri: CHART_RESOURCE_URI });
      const contents = resource.contents.find((c) => c.uri === CHART_RESOURCE_URI);
      const html = contents && "text" in contents ? contents.text : undefined;
      expect(contents?.mimeType).toBe(MCP_APP_MIME_TYPE);
      expect(html).toContain('data-mcp-app="knowledge/chart"');
    } finally {
      await close();
    }
  });

  it("resultUi OFF: the tool is not emitted at all", async () => {
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [] },
      runtimeToolModels(),
    );
    try {
      const { tools } = (await client.listTools()) as { tools: Array<{ name: string }> };
      expect(tools.some((t) => t.name === "create_chart")).toBe(false);
    } finally {
      await close();
    }
  });

  it("an invalid spec over the wire returns isError text, not a protocol error", async () => {
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [] },
      runtimeToolModels({ resultUi: true }),
    );
    try {
      const result = (await client.callTool({
        name: "create_chart",
        arguments: { ...SPEC, series: [{ values: [1] }] },
      })) as { isError?: boolean; content: Array<{ text?: string }> };
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain("exactly one value per label");
    } finally {
      await close();
    }
  });
});

describe("chartAppHtml", () => {
  it("inlines the bundle and the mount point", () => {
    const html = chartAppHtml();
    expect(html).toContain('data-mcp-app="knowledge/chart"');
    expect(html).toContain("<script>");
    expect(html).toContain(".chart__legend-label");
  });
});
