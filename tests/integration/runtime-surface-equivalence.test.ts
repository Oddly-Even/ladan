/**
 * The runtime surface must not be a second implementation of the tool wire.
 *
 * `runtimeToolResolver` (src/lib/runtime/surface.ts) and the template path
 * (`toolsForMcpServer` → `materializeServerTools`) both go through
 * `buildToolDefinitions`, so a tool of the same kind over the same collection
 * has to reach the wire identically: same name, same title, same annotations,
 * same input schema. This test pins that — it is the guard that lets a service
 * channel serve a derived endpoint without an `mcp_server` row and still be the
 * surface operators configured elsewhere.
 *
 * It also pins the two structural properties the pivot depends on:
 *   - the runtime surface is a strict SUPERSET of a knowledge server over the
 *     same corpus (it emits the whole read cluster, not a configured subset);
 *   - with no completion model resolvable, the synthesis ladder and the
 *     uploaded-file qa/summarize tools are simply absent, the same way the
 *     audio tools are absent without a transcription model.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { runtimeToolResolver } from "@/lib/runtime/surface";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { closeQueueConnections } from "@/lib/queue/queues";
import type { RuntimeToolModels } from "@/lib/runtime/policy";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, completion_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

type ListedTool = {
  name: string;
  title?: string;
  annotations?: unknown;
  inputSchema: unknown;
};

async function fixtures() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Runtime equivalence",
    apiKey: "sk-test-XXXX",
  });
  const embedding = await createEmbeddingModel({
    name: "Embed",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const collection = await createCollection({
    slug: "kb",
    name: "Kunskapsyta",
    embeddingModelId: embedding.id,
  });
  return { cred, collection };
}

/** `tools/list` over an in-process client, keyed by wire name. */
async function listTools(
  build: () => ReturnType<typeof createMcpServerInstance>,
): Promise<Map<string, ListedTool>> {
  const instance = await build();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverTransport);
  const client = new Client({ name: "runtime-equivalence", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    return new Map(tools.map((t) => [t.name, t as ListedTool]));
  } finally {
    await client.close();
  }
}

/** The template path: a knowledge server over the collection, no api_key ceiling. */
function templateSurface(serverId: string, slug: string) {
  return listTools(() =>
    createMcpServerInstance({
      mcpServerId: serverId,
      ctx: {
        mcpServerId: serverId,
        mcpServerSlug: slug,
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
      exposure: ["flat"],
    }),
  );
}

/**
 * The runtime path: no `mcp_server` row behind it. The collection ceiling
 * arrives the way the wire delivers it — on `access.keyCeiling` — and
 * `apiKeyId: null` keeps the capability filter out of the comparison.
 */
function runtimeSurface(collectionIds: string[], models: RuntimeToolModels) {
  const surfaceId = "22222222-2222-2222-2222-222222222222";
  return listTools(() =>
    createMcpServerInstance({
      mcpServerId: surfaceId,
      ctx: {
        mcpServerId: surfaceId,
        mcpServerSlug: "runtime-kanal",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
      access: { apiKeyId: null, identity: null, keyCeiling: { collectionIds, capabilities: null } },
      exposure: ["flat"],
      exposureSettings: { modes: ["flat"], pinned: [] },
      resolveTools: runtimeToolResolver(models),
    }),
  );
}

describe("the runtime surface materializes the same tools as the template path", () => {
  it("shared kinds reach the wire identically (name, title, annotations, input schema)", async () => {
    const { collection } = await fixtures();
    const server = await createMcpServerFromTemplate({
      slug: "kunskap",
      name: "Kunskap",
      templateId: "knowledge",
      parameterValues: {
        collections: [collection.slug],
        enable_browse_documents: true,
        enable_get_document: true,
        enable_get_lineage: true,
        enable_expand_context: true,
        enable_recent_changes: true,
        enable_tabular: true,
        enable_estimate_cost: true,
      },
      auth: { mode: "api_key" },
    });

    const template = await templateSurface(server.id, server.slug);
    const runtime = await runtimeSurface([collection.id], {
      completionModelId: null,
      transcriptionModelId: null,
      groundednessModelId: null,
    });

    // Every tool the configured server exposes exists on the runtime surface.
    const missing = [...template.keys()].filter((name) => !runtime.has(name));
    expect(missing).toEqual([]);

    // …and is the same tool on the wire. Descriptions are deliberately excluded:
    // a configured server may carry operator description overrides, which is
    // exactly the per-endpoint knob the runtime surface does not have.
    for (const [name, expected] of template) {
      const actual = runtime.get(name)!;
      expect({
        name: actual.name,
        title: actual.title,
        annotations: actual.annotations,
        inputSchema: actual.inputSchema,
      }).toEqual({
        name: expected.name,
        title: expected.title,
        annotations: expected.annotations,
        inputSchema: expected.inputSchema,
      });
    }
  });

  it("the runtime surface is a superset — it emits the whole read cluster", async () => {
    const { collection } = await fixtures();
    const runtime = await runtimeSurface([collection.id], {
      completionModelId: null,
      transcriptionModelId: null,
      groundednessModelId: null,
    });
    expect([...runtime.keys()].sort()).toEqual(
      [
        // Always-on disambiguation primitive.
        "ask_user",
        // Collection-scoped tabular cluster.
        "assert_dataset",
        "inspect_dataset",
        "list_datasets",
        "query_dataset",
        // Knowledge read cluster.
        "browse_documents",
        // `describe_scope` reaches the wire as the self-description front door.
        "what_i_can_help_with",
        "estimate_cost",
        "expand_context",
        "get_document",
        "get_lineage",
        "ingest_documents",
        "list_recent_changes",
        "search_knowledge",
        // Corpus-free kinds: live dataportal lookups (capability-gated
        // downstream — this surface build has an all-permissive ceiling) and
        // the instance-settings grounding tool. Template parity for these is
        // pinned by runtime-surface-parity.test.ts.
        "find_dataportal_organisations",
        "get_chat_grounding",
        "get_dataportal_dataset",
        "search_dataportal",
        // Ephemeral file workbench (the deployment default embedding model is
        // registered, so it materializes even with no completion model — the
        // qa/summarize half is what the completion model unlocks).
        "assert_table",
        "delete_file",
        "ingest_urls",
        "inspect_table",
        "list_files",
        "query_table",
      ].sort(),
    );
  });

  it("a completion model adds the synthesis ladder and the uploaded-file tools", async () => {
    const { cred, collection } = await fixtures();
    const completion = await createCompletionModel({
      name: "Synthesis",
      providerCredentialId: cred.id,
      modelName: "gpt-test",
    });
    const withoutModel = await runtimeSurface([collection.id], {
      completionModelId: null,
      transcriptionModelId: null,
      groundednessModelId: null,
    });
    const withModel = await runtimeSurface([collection.id], {
      completionModelId: completion.id,
      transcriptionModelId: null,
      groundednessModelId: null,
    });

    const added = [...withModel.keys()].filter((n) => !withoutModel.has(n)).sort();
    expect(added).toContain("deep_retrieve");
    expect(added).toContain("overview");
    expect(added).toContain("research");
    // The file workbench needs a DEFAULT embedding model, which the fixture
    // registers; qa/summarize over uploaded files are the completion-gated half.
    expect(added).toContain("qa");
    expect(added).toContain("summarize");
    // Nothing disappears when a model becomes available.
    expect([...withoutModel.keys()].filter((n) => !withModel.has(n))).toEqual([]);
  });

  it("deployment defaults are what a runtime channel reads (both absent on a bare deployment)", async () => {
    await fixtures();
    expect(await resolveDeploymentRuntimeModels()).toEqual({
      completionModelId: null,
      transcriptionModelId: null,
      groundednessModelId: null,
    });
  });
});
