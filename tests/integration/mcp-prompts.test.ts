/**
 * MCP `prompts` primitive — curated recipes derived from a server's effective
 * tool kinds.
 *
 * The gating + message-building logic is asserted against the pure
 * `promptDefsForToolKinds()`; one in-process MCP roundtrip confirms the server
 * advertises the `prompts` capability, that `prompts/list` exposes the recipes
 * with their argument metadata, and that `prompts/get` fills the template.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { addToolToMcpServer, createMcpServer } from "@/lib/mcp/mcp-servers";
import { SEARCH_KNOWLEDGE_KIND } from "@/lib/mcp/tools/search-knowledge";
import { LIST_RECENT_CHANGES_KIND } from "@/lib/mcp/tools/list-recent-changes";
import { promptDefsForToolKinds } from "@/lib/mcp/prompts";
import { invalidateRecipeOverridesCache } from "@/lib/recipes/store";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

describe("promptDefsForToolKinds (adapter over the recipe catalog)", () => {
  // Exhaustive gating/locale/override behavior is unit-tested in tests/unit/recipes.test.ts;
  // here we just confirm the MCP adapter projects the shared catalog by tool kind.
  it("offers the knowledge recipes whenever search_knowledge is present", () => {
    const names = promptDefsForToolKinds(["search_knowledge"]).map((p) => p.name);
    expect(names).toContain("grounded_answer");
    expect(names).toContain("factcheck");
    expect(names).not.toContain("whats_new");
  });

  it("offers research when a synthesis/deep tool is present", () => {
    expect(promptDefsForToolKinds(["overview"]).map((p) => p.name)).toContain("research");
    expect(promptDefsForToolKinds(["deep_retrieve"]).map((p) => p.name)).toContain("research");
    expect(promptDefsForToolKinds(["browse_documents"]).map((p) => p.name)).not.toContain(
      "research",
    );
  });

  it("offers whats_new only with list_recent_changes or search_feeds", () => {
    expect(promptDefsForToolKinds(["list_recent_changes"]).map((p) => p.name)).toEqual([
      "whats_new",
    ]);
  });

  it("returns no prompts for a server with no qualifying tools", () => {
    expect(promptDefsForToolKinds(["grounding", "ask_user"])).toEqual([]);
  });
});

type Seeded = { collectionId: string };

async function seedCollection(slug: string): Promise<Seeded> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const collection = await createCollection({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
  return { collectionId: collection.id };
}

describe("MCP prompts over the wire", () => {
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, recipe_override RESTART IDENTITY CASCADE`,
    );
    // The recipe override is cached module-side; reset so a row left by another
    // test in the same worker DB can't leak the override into these defaults.
    invalidateRecipeOverridesCache();
  });

  it("advertises prompts/list and fills prompts/get from the effective tools", async () => {
    const c = await seedCollection("prompts-wire");
    const server = await createMcpServer({ slug: "prompts-server", name: "Prompts server" });
    await addToolToMcpServer({
      mcpServerId: server.id,
      toolKind: SEARCH_KNOWLEDGE_KIND,
      toolName: "search_knowledge",
      config: { collectionIds: [c.collectionId] },
    });
    await addToolToMcpServer({
      mcpServerId: server.id,
      toolKind: LIST_RECENT_CHANGES_KIND,
      toolName: "list_recent_changes",
      config: { collectionIds: [c.collectionId] },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "prompts-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
        // Pin English so the recipe projects `{{question}}` (sv would be `{{fråga}}`).
        locale: "en",
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { prompts } = await client.listPrompts();
    const names = prompts.map((p) => p.name);
    // search_knowledge → grounded_answer + factcheck; list_recent_changes → whats_new.
    // No deep/overview tool → research stays hidden.
    expect(names).toContain("grounded_answer");
    expect(names).toContain("whats_new");
    expect(names).not.toContain("research");

    // The `{{question}}` placeholder in the body becomes a required prompt argument.
    const grounded = prompts.find((p) => p.name === "grounded_answer")!;
    expect(grounded.arguments?.find((a) => a.name === "question")?.required).toBe(true);

    const got = await client.getPrompt({
      name: "grounded_answer",
      arguments: { question: "When is the library open?" },
    });
    const text = got.messages
      .map((m) => (m.content.type === "text" ? m.content.text : ""))
      .join("\n");
    expect(text).toContain("search_knowledge");
    expect(text).toContain("When is the library open?");

    await client.close();
  });
});
