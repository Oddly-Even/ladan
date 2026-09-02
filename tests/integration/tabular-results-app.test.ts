/**
 * The tabular-results MCP App wire contract on the query tools:
 *
 *   1. With the `resultUi` policy ON, `query_dataset` advertises
 *      `_meta.ui.resourceUri` + an output schema on tools/list, its result
 *      carries `structuredContent` (view: "query") the app renders, and the
 *      shared `ui://` resource serves the bundled app HTML.
 *   2. With `resultUi` OFF (default), the tool advertises no `_meta.ui` and
 *      registers no `ui://` resource — but `structuredContent` is still
 *      emitted (core MCP two-channel rule, not an Apps feature) and the text
 *      channel is unchanged.
 *   3. The workbench mirror (`query_table`) rides the same policy axis.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { performUpload } from "@/lib/files/upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import { runtimeToolModels } from "@/lib/runtime/policy";
import {
  registerTabularResultsApp,
  TABULAR_RESULTS_RESOURCE_URI,
  tabularResultsAppHtml,
} from "@/lib/mcp/tools/tabular-results-app";
import { MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { connectRuntimeSurfaceWithModels } from "../helpers/runtime-surface";
// Side-effect: register the bundled templates.
import "@/mcp-templates";

const DIM = 1536;

const CSV_FIXTURE = ["municipality,value", "Ale,42", "Alingsås,7", "Borås,13"].join("\n");

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, data_source, source_document, chunk, uploaded_file, staged_file RESTART IDENTITY CASCADE`,
  );
});

async function seedCollectionCsv(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const col = await createCollection({ slug, name: slug, embeddingModelId: model.id });
  const upload = await performUpload(
    slug,
    new File([CSV_FIXTURE], "kpi.csv", { type: "text/csv" }),
  );
  await processFileIngest(upload.id);
  return { collectionId: col.id };
}

type ListedTool = {
  name: string;
  outputSchema?: unknown;
  _meta?: { ui?: { resourceUri?: string } };
};

describe("tabular-results app — wire contract", () => {
  it("resultUi ON: query_dataset advertises the app, returns structuredContent, serves the resource", async () => {
    const { collectionId } = await seedCollectionCsv("tabres-on");
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [collectionId] },
      runtimeToolModels({ resultUi: true }),
    );
    try {
      const { tools } = (await client.listTools()) as { tools: ListedTool[] };
      const tool = tools.find((t) => t.name === "query_dataset");
      expect(tool).toBeDefined();
      expect(tool!._meta?.ui?.resourceUri).toBe(TABULAR_RESULTS_RESOURCE_URI);
      expect(tool!.outputSchema).toBeDefined();

      // The workbench mirror rides the same axis.
      const workbench = tools.find((t) => t.name === "query_table");
      expect(workbench?._meta?.ui?.resourceUri).toBe(TABULAR_RESULTS_RESOURCE_URI);

      // The dataportal browser rides it too (data lives upstream; no call here).
      const dataportal = tools.find((t) => t.name === "search_dataportal");
      expect(dataportal?._meta?.ui?.resourceUri).toBe("ui://knowledge/dataportal_results");

      // The render-only cards ride the same axis.
      expect(tools.find((t) => t.name === "what_i_can_help_with")?._meta?.ui?.resourceUri).toBe(
        "ui://knowledge/scope_card",
      );
      expect(tools.find((t) => t.name === "get_lineage")?._meta?.ui?.resourceUri).toBe(
        "ui://knowledge/lineage",
      );

      const result = (await client.callTool({
        name: "query_dataset",
        arguments: { file_id: "kpi.csv", sql: "SELECT municipality, value FROM t ORDER BY value" },
      })) as {
        content: Array<{ type: string; text?: string }>;
        structuredContent?: Record<string, unknown>;
      };

      // Text channel: the same JSON as before the app existed — no `view` key.
      const textPayload = JSON.parse(result.content[0]!.text!) as Record<string, unknown>;
      expect(textPayload.view).toBeUndefined();
      expect(textPayload.columns).toEqual(["municipality", "value"]);

      // Structured channel: identical payload + the view discriminator.
      // BIGINT cells arrive as strings (DuckDB getRowsJson serialization).
      expect(result.structuredContent).toMatchObject({
        view: "query",
        columns: ["municipality", "value"],
        rows: [
          ["Alingsås", "7"],
          ["Borås", "13"],
          ["Ale", "42"],
        ],
        truncated: false,
        rejected_rows: 0,
      });

      const resource = await client.readResource({ uri: TABULAR_RESULTS_RESOURCE_URI });
      const contents = resource.contents.find((c) => c.uri === TABULAR_RESULTS_RESOURCE_URI);
      const html = contents && "text" in contents ? contents.text : undefined;
      expect(contents?.mimeType).toBe(MCP_APP_MIME_TYPE);
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("knowledge/tabular_results");
      expect(html).toContain(".tab-results__table");
    } finally {
      await close();
    }
  });

  it("resultUi OFF: no _meta.ui, no ui:// resource — structuredContent still emitted", async () => {
    const { collectionId } = await seedCollectionCsv("tabres-off");
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [collectionId] },
      runtimeToolModels(),
    );
    try {
      const { tools } = (await client.listTools()) as { tools: ListedTool[] };
      const tool = tools.find((t) => t.name === "query_dataset");
      expect(tool).toBeDefined();
      expect(tool!._meta?.ui).toBeUndefined();
      expect(tools.find((t) => t.name === "search_dataportal")?._meta?.ui).toBeUndefined();
      // Output schema is declared regardless — structuredContent is core MCP.
      expect(tool!.outputSchema).toBeDefined();

      const result = (await client.callTool({
        name: "query_dataset",
        arguments: { file_id: "kpi.csv", sql: "SELECT COUNT(*) AS n FROM t" },
      })) as { structuredContent?: Record<string, unknown> };
      expect(result.structuredContent).toMatchObject({ view: "query", rows: [["3"]] });

      const { resources } = await client.listResources();
      expect(resources.some((r) => r.uri === TABULAR_RESULTS_RESOURCE_URI)).toBe(false);
    } finally {
      await close();
    }
  });

  it("inspect and assert ride the same axis: structuredContent views + _meta when resultUi is on", async () => {
    const { collectionId } = await seedCollectionCsv("tabres-views");
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [collectionId] },
      runtimeToolModels({ resultUi: true }),
    );
    try {
      const { tools } = (await client.listTools()) as { tools: ListedTool[] };
      for (const name of ["inspect_dataset", "assert_dataset", "inspect_table", "assert_table"]) {
        const tool = tools.find((t) => t.name === name);
        expect(tool?._meta?.ui?.resourceUri, name).toBe(TABULAR_RESULTS_RESOURCE_URI);
      }

      const inspected = (await client.callTool({
        name: "inspect_dataset",
        arguments: { file_id: "kpi.csv" },
      })) as { structuredContent?: Record<string, unknown> };
      expect(inspected.structuredContent).toMatchObject({
        view: "inspect",
        name: "kpi.csv",
        query_alias: "t",
      });

      const asserted = (await client.callTool({
        name: "assert_dataset",
        arguments: {
          file_id: "kpi.csv",
          checks: [
            { name: "has rows", sql: "SELECT COUNT(*) > 0 FROM t" },
            { name: "impossible", sql: "SELECT COUNT(*) = 999 FROM t" },
          ],
        },
      })) as { structuredContent?: Record<string, unknown> };
      expect(asserted.structuredContent).toMatchObject({
        view: "checks",
        passed: 1,
        failed: 1,
        all_passed: false,
      });
    } finally {
      await close();
    }
  });

  it("EXPLAIN and error paths stay schema-safe (explain in structuredContent; errors text-only)", async () => {
    const { collectionId } = await seedCollectionCsv("tabres-explain");
    const { client, close } = await connectRuntimeSurfaceWithModels(
      { collectionIds: [collectionId] },
      runtimeToolModels({ resultUi: true }),
    );
    try {
      const explained = (await client.callTool({
        name: "query_dataset",
        arguments: { file_id: "kpi.csv", sql: "SELECT * FROM t", explain: true },
      })) as { structuredContent?: Record<string, unknown> };
      expect(typeof explained.structuredContent?.explain).toBe("string");
      expect(explained.structuredContent?.view).toBe("query");

      const errored = (await client.callTool({
        name: "query_dataset",
        arguments: { file_id: "kpi.csv", sql: "SELECT nope FROM t" },
      })) as { isError?: boolean; structuredContent?: unknown };
      expect(errored.isError).toBe(true);
      expect(errored.structuredContent).toBeUndefined();
    } finally {
      await close();
    }
  });
});

describe("tabularResultsAppHtml", () => {
  it("inlines the bundle and the mount point", () => {
    const html = tabularResultsAppHtml();
    expect(html).toContain('data-mcp-app="knowledge/tabular_results"');
    expect(html).toContain("<script>");
    expect(html).not.toContain("</script></script>");
  });

  it("registerTabularResultsApp tolerates duplicate registration (shared by six tools)", async () => {
    const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
    const server = new McpServer({ name: "t", version: "0.0.1" });
    registerTabularResultsApp(server);
    expect(() => registerTabularResultsApp(server)).not.toThrow();
  });
});
