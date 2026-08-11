/**
 * MCP `prompts` primitive — curated recipes derived from a server's effective
 * tool kinds.
 *
 * The gating + message-building logic is asserted against the pure
 * `promptDefsForToolKinds()`; one in-process MCP roundtrip confirms the server
 * advertises the `prompts` capability, that `prompts/list` exposes the recipes
 * with their argument metadata, and that `prompts/get` fills the template.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { connectRuntimeSurface } from "../helpers/runtime-surface";
import { promptDefsForToolKinds } from "@/lib/mcp/prompts";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";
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
    const seeded = await seedCollection("prompts-wire");
    // Runtime surface, `knowledge` capability: search_knowledge +
    // list_recent_changes gate grounded_answer/factcheck + whats_new; with no
    // completion model, research stays hidden.
    // English pinned so the recipe projects `{{question}}` (sv: `{{fråga}}`).
    const { client } = await connectRuntimeSurface({
      collectionIds: [seeded.collectionId],
      capabilities: ["knowledge"],
      locale: "en",
    });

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
