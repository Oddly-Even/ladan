/**
 * New `/api/mcp-servers` surface — generic POST creator (template-driven)
 * + bearer rotation. Covers:
 *
 *   1. `provisionMcpFromTemplate` happy path for `file-workbench` with
 *      full parameterValues.
 *   2. Unknown templateId → clean error.
 *   3. Invalid parameterValues (file-workbench without required
 *      `embedding_model_id`) → clean error.
 *   4. `listMcpServers` never leaks `mcpTokenHash` and always carries the
 *      computed `mcpEndpoint`.
 *   5. `rotateMcpServerBearer` mints a new bearer that resolves; the old
 *      bearer is rejected.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import {
  listMcpServers,
  resolveMcpServerByBearer,
  rotateMcpServerBearer,
} from "@/lib/mcp/mcp-servers";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled templates.
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeFileWorkbenchModels() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "FW test",
    apiKey: "sk-test-XXXX",
  });
  const embedding = await createEmbeddingModel({
    name: "Test embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const completion = await createCompletionModel({
    name: "Test completion",
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  return { embedding, completion };
}

describe("provisionMcpFromTemplate (generic POST /api/mcp-servers)", () => {
  it("provisions a file-workbench MCP server with full parameterValues", async () => {
    const { embedding, completion } = await makeFileWorkbenchModels();

    const created = await provisionMcpFromTemplate({
      slug: "fw-tenant-x",
      name: "FW tenant X",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });

    expect(created.slug).toBe("fw-tenant-x");
    expect(created.templateId).toBe("file-workbench");
    const bearer = created.mcpBearerToken;
    if (!bearer) throw new Error("expected static_bearer template server to mint a bearer");
    expect(bearer.length).toBeGreaterThan(20);
    expect(created.mcpEndpoint).toMatch(/\/mcp\/fw-tenant-x$/);

    // Bearer verifies.
    const resolved = await resolveMcpServerByBearer("fw-tenant-x", bearer);
    expect(resolved?.id).toBe(created.id);
  });

  it("rejects unknown template", async () => {
    await expect(
      provisionMcpFromTemplate({
        slug: "no-such-template",
        name: "x",
        templateId: "made-up-template",
        parameterValues: {},
      }),
    ).rejects.toThrow(/unknown template/i);
  });

  it("rejects invalid parameterValues (file-workbench missing required model ids)", async () => {
    await expect(
      provisionMcpFromTemplate({
        slug: "fw-broken",
        name: "broken",
        templateId: "file-workbench",
        parameterValues: {
          // missing embedding_model_id + completion_model_id
        },
      }),
    ).rejects.toThrow(/invalid parameterValues/i);
  });
});

describe("listMcpServers (GET /api/mcp-servers)", () => {
  it("never leaks mcpTokenHash and surfaces a computed mcpEndpoint", async () => {
    const { embedding, completion } = await makeFileWorkbenchModels();
    await provisionMcpFromTemplate({
      slug: "list-test",
      name: "List test",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });

    const items = await listMcpServers();
    expect(items.length).toBe(1);
    const item = items[0]!;
    expect(item).not.toHaveProperty("mcpTokenHash");
    expect(item.mcpEndpoint).toMatch(/\/mcp\/list-test$/);
    expect(item.mcpTokenPreview?.length).toBe(4);
  });
});

describe("rotateMcpServerBearer", () => {
  it("issues a new bearer; old bearer is rejected, new bearer resolves", async () => {
    const { embedding, completion } = await makeFileWorkbenchModels();
    const created = await provisionMcpFromTemplate({
      slug: "rotate-test",
      name: "Rotate test",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });
    const oldBearer = created.mcpBearerToken;
    if (!oldBearer) throw new Error("expected static_bearer template server to mint a bearer");

    const rotated = await rotateMcpServerBearer(created.id);
    expect(rotated).not.toBeNull();
    const newBearer = rotated!.mcpBearerToken;
    if (!newBearer) throw new Error("expected rotate to mint a fresh bearer");
    expect(newBearer).not.toBe(oldBearer);

    const okOld = await resolveMcpServerByBearer("rotate-test", oldBearer);
    expect(okOld).toBeNull();

    const okNew = await resolveMcpServerByBearer("rotate-test", newBearer);
    expect(okNew?.id).toBe(created.id);
  });

  it("returns null for an unknown id", async () => {
    const rotated = await rotateMcpServerBearer("00000000-0000-0000-0000-000000000000");
    expect(rotated).toBeNull();
  });
});
