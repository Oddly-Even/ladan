/**
 * OpenWebUI pairing (Phase 2: callback key + tool-server registration).
 *
 * `pairConnection` derives the reverse-direction OpenWebUI config from the
 * stored admin connection: it mints an mcp-surface callback api_key (the `rest`
 * surface gated on the file bridge install; collection ceiling derived from the
 * exposed servers' collections) and registers one OpenAPI tool server per
 * exposed server in OpenWebUI's `TOOL_SERVER_CONNECTIONS`. OpenWebUI is stubbed via a stateful
 * fetch mock that persists the posted tool-server list so re-pair idempotency
 * is observable. Also asserts the Phase 1 host-uniqueness invariant.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, openwebuiConnection, openwebuiContent, recipeOverride } from "@/lib/db/schema";
import { invalidateRecipeOverridesCache } from "@/lib/recipes/store";
import {
  createConnection,
  findConnectionSecretForUrl,
  getConnectionPublic,
} from "@/lib/openwebui/connection";
import { pairConnection, unpairConnection, updateProvisioning } from "@/lib/openwebui/pairing";
import { loadConfig } from "@/lib/config";
import {
  createMcpServerFromTemplate,
  mcpEndpointFor,
  type McpServerAuthInput,
  type McpServerPublic,
} from "@/lib/mcp/mcp-servers";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { loadApiKeyWithScope, resolveApiKey } from "@/lib/auth/api-keys";
import { stubOpenWebUi, type ToolServerEntry } from "../helpers/openwebui-stub";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

let connectionId: string;
let collectionId: string;

/**
 * The exposed endpoints are knowledge-template servers over the one seeded
 * collection (freeform tool-less servers no longer exist) — so the pairing's
 * derived collection ceiling is observable.
 */
async function knowledgeServer(
  slug: string,
  name: string,
  auth: McpServerAuthInput,
): Promise<McpServerPublic> {
  return createMcpServerFromTemplate({
    slug,
    name,
    templateId: "knowledge",
    parameterValues: { collections: ["kb-data"] },
    auth,
  });
}

/** Seed two always-available recipes (requiresTools []) so prompt provisioning
 * yields a deterministic count regardless of the (bare) exposed server's tools. */
async function seedAlwaysOnRecipes(): Promise<void> {
  await db.insert(recipeOverride).values({
    id: "singleton",
    recipes: [
      { id: "r1", command: "/r1", title: "R1", body: "do {{x}}", requiresTools: [] },
      { id: "r2", command: "/r2", title: "R2", body: "do {{y}}", requiresTools: [] },
    ],
  });
  invalidateRecipeOverridesCache();
}

beforeEach(async () => {
  await db.delete(openwebuiConnection);
  await db.delete(openwebuiContent);
  await db.delete(recipeOverride);
  invalidateRecipeOverridesCache();
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: "pairing-cred",
    apiKey: "sk-test-pairing-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "pairing-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const col = await createCollection({
    slug: "kb-data",
    name: "KB data",
    embeddingModelId: model.id,
  });
  collectionId = col.id;
  const conn = await createConnection({
    label: "Prod",
    baseUrl: "https://chat.example.org",
    adminToken: "admin-token-xyz",
  });
  connectionId = conn.id;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete(openwebuiConnection);
  await db.delete(openwebuiContent);
  await db.delete(apiKey);
});

describe("OpenWebUI pairing — callback key + tool servers", () => {
  it("mints an mcp-surface key (rest gated on the bridge) and registers the exposed servers as tool servers", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    const b = await knowledgeServer("svc", "Services", { mode: "api_key" });
    const stub = stubOpenWebUi();

    const result = await pairConnection(connectionId, { exposedServerIds: [a.id, b.id] });

    // (a) the callback key carries the mcp surface plus rest (the bridge
    // installed, so OpenWebUI can stage files); both knowledge servers expose
    // the seeded collection, so the derived ceiling is exactly that collection
    // and no explicit capability is implied.
    expect(result.keyReused).toBe(false);
    const scope = await loadApiKeyWithScope(result.callbackApiKeyId);
    expect(scope?.surfaces).toEqual(["mcp", "rest"]);
    expect(scope?.collectionIds).toEqual([collectionId]);
    expect(scope?.capabilities).toBeNull();

    // (b) one tool-server entry per exposed server, posted with the right
    // URL + bearer, and the installed key resolves back to the minted key.
    const entries = stub.current();
    expect(entries).toHaveLength(2);
    const kb = entries.find((e) => e.url === mcpEndpointFor("kb"))!;
    expect(kb).toMatchObject({ path: "openapi.json", auth_type: "bearer", type: "openapi" });
    expect(typeof kb.key).toBe("string");
    const resolved = await resolveApiKey(kb.key as string);
    expect(resolved?.apiKeyId).toBe(result.callbackApiKeyId);

    expect(result.toolServerUrls.sort()).toEqual(
      [mcpEndpointFor("kb"), mcpEndpointFor("svc")].sort(),
    );

    // (c) the bridge tool is pushed and its valves point Ladan at PUBLIC_BASE_URL
    // and OpenWebUI at the connection's base URL; ladan_api_key is the minted key.
    expect(stub.toolCreates.map((t) => t.id)).toContain("ladan_file_bridge");
    expect(result.bridgeToolId).toBe("ladan_file_bridge");
    expect(stub.valveWrites).toHaveLength(1);
    const valves = stub.valveWrites[0]!.valves;
    expect(valves).toMatchObject({
      ladan_base_url: loadConfig().PUBLIC_BASE_URL,
      owui_files_base_url: "https://chat.example.org",
      mode: "auto",
    });
    expect((await resolveApiKey(valves.ladan_api_key as string))?.apiKeyId).toBe(
      result.callbackApiKeyId,
    );

    // forward-headers flag written best-effort, preserving the rest of the config.
    expect(stub.importedConfig()).toMatchObject({
      EXISTING: "keep-me",
      ENABLE_FORWARD_USER_INFO_HEADERS: true,
    });
    expect(result.forwardHeadersSet).toBe(true);
  });

  it("preserves foreign tool-server entries and is idempotent on re-pair (reuses the key, no dups)", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    const foreign: ToolServerEntry = {
      url: "https://other.example/api",
      path: "openapi.json",
      auth_type: "bearer",
      key: "foreign-secret",
    };
    const stub = stubOpenWebUi([foreign]);

    const first = await pairConnection(connectionId, { exposedServerIds: [a.id] });
    const installedKey = stub.current().find((e) => e.url === mcpEndpointFor("kb"))!.key;

    const second = await pairConnection(connectionId, { exposedServerIds: [a.id] });

    // Same key id, flagged as reused (cleartext was unrecoverable).
    expect(second.callbackApiKeyId).toBe(first.callbackApiKeyId);
    expect(second.keyReused).toBe(true);

    const entries = stub.current();
    // Foreign entry untouched; Ladan entry present exactly once → no duplicates.
    expect(entries).toHaveLength(2);
    expect(entries.find((e) => e.url === foreign.url)).toMatchObject({ key: "foreign-secret" });
    const kb = entries.filter((e) => e.url === mcpEndpointFor("kb"));
    expect(kb).toHaveLength(1);
    // Reuse must not rewrite the already-installed secret.
    expect(kb[0]!.key).toBe(installedKey);

    // Bridge updated in place (not re-created); valves NOT rewritten on reuse
    // (the cleartext is unrecoverable, a partial write would wipe ladan_api_key).
    expect(stub.toolCreates).toHaveLength(1);
    expect(stub.toolUpdates).toContain("ladan_file_bridge");
    expect(stub.valveWrites).toHaveLength(1);
  });

  it("unpair revokes the callback key and removes the tool servers + bridge", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    const foreign: ToolServerEntry = { url: "https://other.example/api", path: "openapi.json" };
    const stub = stubOpenWebUi([foreign]);

    const paired = await pairConnection(connectionId, { exposedServerIds: [a.id] });
    const installedKey = stub.current().find((e) => e.url === mcpEndpointFor("kb"))!.key as string;

    const result = await unpairConnection(connectionId);
    expect(result.revokedApiKeyId).toBe(paired.callbackApiKeyId);

    // Key revoked → it no longer resolves; the bridge is deleted; only the
    // foreign tool-server entry remains.
    expect(await resolveApiKey(installedKey)).toBeNull();
    expect(stub.toolDeletes).toContain("ladan_file_bridge");
    expect(stub.current()).toEqual([foreign]);

    // Pairing state cleared on our row.
    const conn = await getConnectionPublic(connectionId);
    expect(conn?.callbackApiKeyId).toBeNull();
    expect(conn?.owuiConfig).toBeNull();
  });

  it("provisions curated prompts, the knowledge assistant, and the banner; unpair removes them", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    // Recipe provisioning is tool-gated; seed always-available recipes
    // (requiresTools []) so the count is deterministic regardless of the
    // server's tools. (Gating itself is covered in recipes.test.ts.)
    await seedAlwaysOnRecipes();
    const stub = stubOpenWebUi();

    const result = await pairConnection(connectionId, {
      exposedServerIds: [a.id],
      assistantBaseModelId: "gpt-oss",
      provisionBanner: true,
    });

    // Prompts: the curated set is installed (default-on) and recorded.
    expect(result.providedPromptCommands).toHaveLength(2);
    expect(stub.prompts()).toHaveLength(2);

    // Assistant: one preset, bound to the base model, with the bridge (stable id)
    // and the kb tool server (server:0) wired in, plus a system prompt + chips.
    expect(result.assistantModelId).toBe("ladan-knowledge-assistant");
    const assistant = stub.models().find((m) => m.id === "ladan-knowledge-assistant") as
      | { base_model_id?: string; params?: { system?: string }; meta?: { toolIds?: string[] } }
      | undefined;
    expect(assistant?.base_model_id).toBe("gpt-oss");
    expect(assistant?.params?.system).toBeTruthy();
    expect(assistant?.meta?.toolIds).toEqual(["ladan_file_bridge", "server:0"]);

    // Banner: Ladan's single banner is set.
    expect(result.bannerId).toBe("ladan-knowledge-base");
    expect(stub.banners().map((b) => b.id)).toEqual(["ladan-knowledge-base"]);

    // Reachability verified: nothing unreachable when OpenWebUI confirms the spec.
    expect(result.unreachableToolServers).toEqual([]);

    // Teardown removes everything Ladan provisioned.
    await unpairConnection(connectionId);
    expect(stub.prompts()).toHaveLength(0);
    expect(stub.models()).toHaveLength(0);
    expect(stub.banners()).toHaveLength(0);
  });

  it("updateProvisioning toggles extras on a paired connection without touching the pairing", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    await seedAlwaysOnRecipes();
    const stub = stubOpenWebUi();

    // Pair with prompts only (default), no assistant, no banner.
    const paired = await pairConnection(connectionId, { exposedServerIds: [a.id] });
    expect(stub.prompts().length).toBe(2);
    expect(stub.models()).toHaveLength(0);
    expect(stub.banners()).toHaveLength(0);

    // Turn prompts off, assistant + banner on.
    await updateProvisioning(connectionId, {
      provisionPrompts: false,
      assistantEnabled: true,
      assistantBaseModelId: "gpt-oss",
      provisionBanner: true,
    });
    expect(stub.prompts()).toHaveLength(0);
    expect(stub.models().map((m) => m.id)).toEqual(["ladan-knowledge-assistant"]);
    expect(stub.banners().map((b) => b.id)).toEqual(["ladan-knowledge-base"]);

    // The pairing itself is untouched: tool server + callback key intact.
    const mid = await getConnectionPublic(connectionId);
    expect(mid?.callbackApiKeyId).toBe(paired.callbackApiKeyId);
    expect(mid?.owuiConfig?.toolServerUrls).toEqual([mcpEndpointFor("kb")]);
    expect(stub.current().some((e) => e.url === mcpEndpointFor("kb"))).toBe(true);

    // Turn everything off again → assistant deleted, banner cleared.
    await updateProvisioning(connectionId, {
      provisionPrompts: false,
      assistantEnabled: false,
      provisionBanner: false,
    });
    expect(stub.models()).toHaveLength(0);
    expect(stub.banners()).toHaveLength(0);

    const after = await getConnectionPublic(connectionId);
    expect(after?.owuiConfig?.assistantModelId ?? null).toBeNull();
    expect(after?.owuiConfig?.bannerId ?? null).toBeNull();
    expect(after?.callbackApiKeyId).toBe(paired.callbackApiKeyId);
  });

  it("reports tool servers OpenWebUI cannot reach (incomplete pairing)", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    // OpenWebUI's verify says it can't reach the registered kb tool server.
    stubOpenWebUi([], [mcpEndpointFor("kb")]);

    const result = await pairConnection(connectionId, { exposedServerIds: [a.id] });

    expect(result.unreachableToolServers).toEqual([mcpEndpointFor("kb")]);
    // Recorded so the UI can show a persistent "incomplete" warning badge.
    const conn = await getConnectionPublic(connectionId);
    expect(conn?.owuiConfig?.unreachableToolServers).toEqual([mcpEndpointFor("kb")]);
  });

  it("pairing applies the deployment content overrides (recipes, system prompt, banner)", async () => {
    const a = await knowledgeServer("kb", "Knowledge", { mode: "api_key" });
    await db.insert(openwebuiContent).values({
      id: "singleton",
      assistantSystemPrompt: "Custom grounded prompt.",
      bannerContent: "Custom banner.",
      bannerType: "warning",
    });
    // Recipes are the vendor-neutral store now (shared with Eneo's MCP prompts).
    // requiresTools [] ⇒ always available regardless of the pairing's tools.
    await db.insert(recipeOverride).values({
      id: "singleton",
      recipes: [
        {
          id: "anpassad",
          command: "/anpassad",
          title: "Anpassad",
          body: "gör x",
          requiresTools: [],
        },
      ],
    });
    invalidateRecipeOverridesCache();
    const stub = stubOpenWebUi();

    const result = await pairConnection(connectionId, {
      exposedServerIds: [a.id],
      assistantBaseModelId: "gpt-oss",
      provisionBanner: true,
    });

    // Only the single overridden recipe is installed.
    expect(result.providedPromptCommands).toEqual(["/anpassad"]);
    expect(stub.prompts().map((p) => p.command)).toEqual(["/anpassad"]);
    // Assistant carries the override system prompt.
    const assistant = stub.models().find((m) => m.id === "ladan-knowledge-assistant") as
      | { params?: { system?: string } }
      | undefined;
    expect(assistant?.params?.system).toBe("Custom grounded prompt.");
    // Banner carries the override content + type.
    const banner = stub.banners()[0] as { content?: string; type?: string } | undefined;
    expect(banner?.content).toBe("Custom banner.");
    expect(banner?.type).toBe("warning");
  });

  it("rejects exposing an oauth-mode server", async () => {
    const o = await knowledgeServer("secure", "Secure", { mode: "oauth" });
    stubOpenWebUi();
    await expect(pairConnection(connectionId, { exposedServerIds: [o.id] })).rejects.toThrow(
      /oauth-mode/,
    );
  });

  it("enforces host uniqueness and resolves the secret by host", async () => {
    // Phase 1: one OpenWebUI host = one connection.
    await expect(
      createConnection({ label: "Dup", baseUrl: "https://chat.example.org/", adminToken: "x" }),
    ).rejects.toThrow();

    const hit = await findConnectionSecretForUrl(
      "https://chat.example.org/api/v1/files/abc/content",
    );
    expect(hit?.token).toBe("admin-token-xyz");
    expect(await findConnectionSecretForUrl("https://elsewhere.test/x")).toBeNull();
  });
});
