/**
 * `ingest_documents` — durable URL→collection file ingest (the conformant Eneo
 * "add a file to the knowledge base" path). Verifies, over a collection's
 * paired knowledge endpoint with an injected URL fetcher (no network / SSRF):
 *
 *   - the tool is exposed only when the key grants the `ingest` capability;
 *   - calling it creates a **collection-scoped** `uploaded_file` (durable,
 *     `collectionId` set, `mcpServerId`/`mcpSessionId` null) — NOT an ephemeral
 *     workbench file — and reports success;
 *   - target resolution: a single-collection grant needs no `collection` arg; a
 *     multi-collection grant without one errors.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { createMcpServerInstance, type ToolDeps } from "@/lib/mcp/server";
import type { ApiKeyCeiling } from "@/lib/auth/api-keys";
import type { FetchedFile } from "@/lib/files/url-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;
const DUMMY_KEY_ID = "11111111-1111-1111-1111-111111111111";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, collection_embedding_model, embedding_model, embedding_cache, provider_credential, uploaded_file RESTART IDENTITY CASCADE`,
  );
});

async function makeDefaultEmbeddingModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Ingest test",
    apiKey: "sk-test-XXXX",
  });
  return createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

/** A fetcher returning a small markdown file (supported mime), no network. */
async function fakeFetch(url: string): Promise<FetchedFile> {
  return {
    bytes: Buffer.from("# Onboarding\n\nWelcome to the handbook."),
    mimeType: "text/markdown",
    filename: "handbook.md",
    finalUrl: url,
  };
}

function ceiling(
  collectionIds: string[],
  capabilities: ApiKeyCeiling["capabilities"],
): ApiKeyCeiling {
  return { collectionIds, capabilities };
}

async function connect(
  server: { id: string; slug: string },
  keyCeiling: ApiKeyCeiling,
  toolDeps: ToolDeps = {},
) {
  const instance = await createMcpServerInstance({
    mcpServerId: server.id,
    ctx: {
      mcpServerId: server.id,
      mcpServerSlug: server.slug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    access: { apiKeyId: DUMMY_KEY_ID, identity: null, keyCeiling },
    toolDeps,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverTransport);
  const client = new Client({ name: "ingest-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("ingest_documents — capability exposure", () => {
  it("is exposed only when the key grants the `ingest` capability", async () => {
    const model = await makeDefaultEmbeddingModel();
    const { collection: a, mcpServer } = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
    });

    const withIngest = await connect(mcpServer, ceiling([a.id], ["knowledge", "ingest"]));
    const ingestNames = (await withIngest.listTools()).tools.map((t) => t.name);
    await withIngest.close();
    expect(ingestNames).toContain("ingest_documents");
    expect(ingestNames).toContain("search_knowledge");

    const knowledgeOnly = await connect(mcpServer, ceiling([a.id], ["knowledge"]));
    const names = (await knowledgeOnly.listTools()).tools.map((t) => t.name);
    await knowledgeOnly.close();
    expect(names).not.toContain("ingest_documents");
  });
});

describe("ingest_documents — durable collection ingest", () => {
  it("ingests a URL as a collection-scoped (durable) document", async () => {
    const model = await makeDefaultEmbeddingModel();
    const { collection: a, mcpServer } = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
    });

    const client = await connect(mcpServer, ceiling([a.id], ["knowledge", "ingest"]), {
      ingestDocumentsDeps: { fetchFile: fakeFetch },
    });
    const result = (await client.callTool({
      name: "ingest_documents",
      arguments: { urls: ["https://eneo.example/files/abc/download?token=x"] },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    await client.close();

    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0]!.text!) as { ingested: number; collection: string };
    expect(body.ingested).toBe(1);
    expect(body.collection).toBe("handbook");

    // The durable, collection-scoped shape: collectionId set, no workbench scope.
    const rows = await db
      .select({
        id: uploadedFile.id,
        collectionId: uploadedFile.collectionId,
        mcpServerId: uploadedFile.mcpServerId,
        mcpSessionId: uploadedFile.mcpSessionId,
        expiresAt: uploadedFile.expiresAt,
      })
      .from(uploadedFile)
      .where(and(eq(uploadedFile.collectionId, a.id), isNull(uploadedFile.mcpServerId)));
    expect(rows.length).toBe(1);
    expect(rows[0]!.mcpSessionId).toBeNull();
    expect(rows[0]!.expiresAt).toBeNull();
  });

  it("requires `collection` when the endpoint's tool spans several collections", async () => {
    const model = await makeDefaultEmbeddingModel();
    const a = await createCollectionWithPairedMcp({
      slug: "alpha",
      name: "Alpha",
      embeddingModelId: model.id,
    });
    const b = await createCollectionWithPairedMcp({
      slug: "beta",
      name: "Beta",
      embeddingModelId: model.id,
    });
    // An operator-built endpoint wired to BOTH collections — the ingest tool's
    // target is ambiguous until the caller names one.
    const wide = await provisionMcpFromTemplate({
      slug: "wide-kb",
      name: "Wide KB",
      templateId: "knowledge",
      parameterValues: { collections: ["alpha", "beta"], enable_file_ingest: true },
    });
    const both = ceiling([a.collection.id, b.collection.id], ["knowledge", "ingest"]);

    const client = await connect(wide, both, {
      ingestDocumentsDeps: { fetchFile: fakeFetch },
    });

    const ambiguous = (await client.callTool({
      name: "ingest_documents",
      arguments: { urls: ["https://eneo.example/f/1"] },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content[0]!.text!.toLowerCase()).toContain("multiple");

    const targeted = (await client.callTool({
      name: "ingest_documents",
      arguments: { urls: ["https://eneo.example/f/1"], collection: "beta" },
    })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
    await client.close();
    expect(targeted.isError).toBeFalsy();
    const body = JSON.parse(targeted.content[0]!.text!) as { collection: string; ingested: number };
    expect(body.collection).toBe("beta");
    expect(body.ingested).toBe(1);
  });
});
