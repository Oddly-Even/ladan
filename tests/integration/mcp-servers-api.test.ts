/**
 * `/api/mcp-servers` surface — generic POST creator (template-driven) +
 * api_key flow. Covers:
 *
 *   1. `provisionMcpFromTemplate` happy path for `file-workbench` with
 *      full parameterValues.
 *   2. Unknown templateId → clean error.
 *   3. Invalid parameterValues (file-workbench without required
 *      `embedding_model_id`) → clean error.
 *   4. `listMcpServers` carries the computed `mcpEndpoint` and no longer
 *      surfaces any token columns (those moved to the `api_key` table).
 *   5. `createApiKey` + `resolveApiKey` round-trip: bearer authorizes
 *      requests; `rotateApiKey` invalidates the previous cleartext.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { createTemplateServerCommand } from "@/lib/commands/mcp-servers";
import { authzFromActor, AuthzError } from "@/lib/auth/authz-context";
import {
  createApiKey,
  resolveApiKey,
  resolveApiKeyGrant,
  revokeApiKey,
  rotateApiKey,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled templates.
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
    expect(created.authMode).toBe("api_key");
    expect(created.mcpEndpoint).toMatch(/\/mcp\/fw-tenant-x$/);

    // Mint an mcp-surface api_key and verify it resolves (any such key
    // authorizes on any api_key-mode endpoint — no per-server axis).
    const key = await createApiKey({
      name: "tenant-x access",
      surfaces: ["mcp"],
    });
    expect(key.cleartext.length).toBeGreaterThan(20);
    const resolved = await resolveApiKey(key.cleartext);
    expect(resolved?.apiKeyId).toBe(key.id);
    expect(resolved?.surfaces).toContain("mcp");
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

describe("createTemplateServerCommand", () => {
  it("provisions a template-backed server under an admin authz", async () => {
    const { embedding, completion } = await makeFileWorkbenchModels();
    const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });

    const created = await createTemplateServerCommand(admin, {
      slug: "fw-cmd",
      name: "FW via command",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });

    expect(created.slug).toBe("fw-cmd");
    expect(created.templateId).toBe("file-workbench");
    expect(created.mcpEndpoint).toMatch(/\/mcp\/fw-cmd$/);
  });

  it("denies a non-admin before provisioning anything", async () => {
    const viewer = authzFromActor({ kind: "operator", userId: "u2", role: "viewer" });

    // authz.require runs synchronously before the audited body, so the denial
    // throws at call time rather than rejecting a promise.
    expect(() =>
      createTemplateServerCommand(viewer, {
        slug: "denied-server",
        name: "denied",
        templateId: "file-workbench",
        parameterValues: {},
      }),
    ).toThrow(AuthzError);

    const items = await listMcpServers();
    expect(items.find((s) => s.slug === "denied-server")).toBeUndefined();
  });
});

describe("listMcpServers (GET /api/mcp-servers)", () => {
  it("does not leak any token material and surfaces a computed mcpEndpoint", async () => {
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
    expect(item).not.toHaveProperty("mcpTokenPreview");
    expect(item.mcpEndpoint).toMatch(/\/mcp\/list-test$/);
  });
});

describe("rotateApiKey", () => {
  it("issues fresh cleartext; the old cleartext stops resolving, the new one resolves", async () => {
    const { embedding, completion } = await makeFileWorkbenchModels();
    const server = await provisionMcpFromTemplate({
      slug: "rotate-test",
      name: "Rotate test",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });
    void server;
    const original = await createApiKey({ name: "rotate target", surfaces: ["mcp"] });

    const rotated = await rotateApiKey(original.id);
    expect(rotated).not.toBeNull();
    expect(rotated!.cleartext).not.toBe(original.cleartext);

    expect(await resolveApiKey(original.cleartext)).toBeNull();
    const okNew = await resolveApiKey(rotated!.cleartext);
    expect(okNew?.apiKeyId).toBe(original.id);
  });

  it("returns null for an unknown id", async () => {
    const rotated = await rotateApiKey("00000000-0000-0000-0000-000000000000");
    expect(rotated).toBeNull();
  });
});

/**
 * The bearer-auth TTL cache (src/lib/auth/api-key-auth-cache.ts) must never
 * outlive a mutation: each test below WARMS the cache first (a resolve that
 * populates it), mutates, and asserts the very next call sees the new state.
 */
describe("bearer-auth cache invalidation", () => {
  async function makeServerAndKey() {
    const { embedding, completion } = await makeFileWorkbenchModels();
    const server = await provisionMcpFromTemplate({
      slug: "cache-test",
      name: "Cache test",
      templateId: "file-workbench",
      parameterValues: {
        embedding_model_id: embedding.id,
        completion_model_id: completion.id,
      },
    });
    const key = await createApiKey({ name: "cache target", surfaces: ["mcp"] });
    return { server, key, embedding, completion };
  }

  it("rotate busts a warm bearer entry — old cleartext 401s on the very next call", async () => {
    const { key } = await makeServerAndKey();
    // Warm: second resolve is served from the cache.
    expect((await resolveApiKey(key.cleartext))?.apiKeyId).toBe(key.id);
    expect((await resolveApiKey(key.cleartext))?.apiKeyId).toBe(key.id);

    const rotated = await rotateApiKey(key.id);
    expect(await resolveApiKey(key.cleartext)).toBeNull();
    expect((await resolveApiKey(rotated!.cleartext))?.apiKeyId).toBe(key.id);
  });

  it("revoke busts a warm bearer entry — immediate rejection", async () => {
    const { key } = await makeServerAndKey();
    expect((await resolveApiKey(key.cleartext))?.apiKeyId).toBe(key.id);

    await revokeApiKey(key.id);
    expect(await resolveApiKey(key.cleartext)).toBeNull();
  });

  it("scope change busts a warm grant entry — the ceiling flips on the very next call", async () => {
    const { key } = await makeServerAndKey();

    // Warm the grant entry (unscoped: all capabilities).
    expect((await resolveApiKeyGrant(key.id))?.ceiling.capabilities).toBeNull();

    await setApiKeyScope(key.id, { capabilities: ["knowledge"] });

    expect((await resolveApiKeyGrant(key.id))?.ceiling.capabilities).toEqual(["knowledge"]);
  });
});
