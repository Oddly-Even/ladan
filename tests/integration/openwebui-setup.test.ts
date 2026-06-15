/**
 * OpenWebUI connection setup — the infra-only reverse-direction wiring.
 *
 * `setupConnection` makes a stored OpenWebUI connection provision-ready: it mints
 * an mcp-surface callback api_key (the `rest` surface gated on the file bridge
 * install), pushes the `ladan_file_bridge` tool + its valves, enables forwarded
 * user-info headers, and installs the curated knowledge slash-commands. It does
 * NOT register any connection-wide tool server — getting a knowledge tool onto a
 * model is per-grant provisioning's job. OpenWebUI is stubbed via a stateful
 * fetch mock so the bridge push / valve write / config import are observable.
 * Also asserts the host-uniqueness invariant.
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
import { setupConnection, unpairConnection, updateProvisioning } from "@/lib/openwebui/pairing";
import { loadConfig } from "@/lib/config";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { loadApiKeyWithScope, resolveApiKey } from "@/lib/auth/api-keys";
import { stubOpenWebUi, type ToolServerEntry } from "../helpers/openwebui-stub";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

let connectionId: string;

/** Seed two always-available recipes (requiresTools []) so prompt provisioning
 * yields a deterministic count regardless of which tools the callback key reaches. */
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
    label: "setup-cred",
    apiKey: "sk-test-setup-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "setup-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  // A collection exists in the deployment, but setup wires no tool servers, so it
  // is not part of the callback key's scope (the bridge works on uploaded files).
  await createCollection({ slug: "kb-data", name: "KB data", embeddingModelId: model.id });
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

describe("OpenWebUI setup — callback key + bridge, no connection-wide exposure", () => {
  it("mints an mcp+rest key, pushes the bridge + valves, sets forward-headers, and registers NO tool servers", async () => {
    const stub = stubOpenWebUi();

    const result = await setupConnection(connectionId);

    // (a) the callback key carries mcp + rest (the bridge installed, so OpenWebUI
    // can stage files); it has no collection ceiling and the default (null) caps.
    expect(result.keyReused).toBe(false);
    const scope = await loadApiKeyWithScope(result.callbackApiKeyId);
    expect(scope?.surfaces).toEqual(["mcp", "rest"]);
    expect(scope?.collectionIds).toEqual([]);
    expect(scope?.capabilities).toBeNull();

    // (b) no connection-wide tool server is registered — provisioning owns that.
    expect(stub.current()).toEqual([]);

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

    // (d) forward-headers flag written best-effort, preserving the rest of config.
    expect(stub.importedConfig()).toMatchObject({
      EXISTING: "keep-me",
      ENABLE_FORWARD_USER_INFO_HEADERS: true,
    });
    expect(result.forwardHeadersSet).toBe(true);
  });

  it("is idempotent on re-run: reuses the key, updates the bridge in place, leaves foreign entries", async () => {
    const foreign: ToolServerEntry = {
      url: "https://other.example/api",
      path: "openapi.json",
      auth_type: "bearer",
      key: "foreign-secret",
    };
    const stub = stubOpenWebUi([foreign]);

    const first = await setupConnection(connectionId);
    const second = await setupConnection(connectionId);

    // Same key id, flagged as reused (cleartext was unrecoverable).
    expect(second.callbackApiKeyId).toBe(first.callbackApiKeyId);
    expect(second.keyReused).toBe(true);

    // Setup never touches tool servers → the foreign entry is the only one, intact.
    expect(stub.current()).toEqual([foreign]);

    // Bridge updated in place (not re-created); valves NOT rewritten on reuse
    // (the cleartext is unrecoverable, a partial write would wipe ladan_api_key).
    expect(stub.toolCreates).toHaveLength(1);
    expect(stub.toolUpdates).toContain("ladan_file_bridge");
    expect(stub.valveWrites).toHaveLength(1);
  });

  it("teardown revokes the callback key and removes the bridge, leaving foreign entries", async () => {
    const foreign: ToolServerEntry = { url: "https://other.example/api", path: "openapi.json" };
    const stub = stubOpenWebUi([foreign]);

    const setup = await setupConnection(connectionId);
    const callbackKey = setup.callbackApiKeyId;

    const result = await unpairConnection(connectionId);
    expect(result.revokedApiKeyId).toBe(callbackKey);

    // The bridge is deleted; the foreign tool-server entry remains untouched.
    expect(stub.toolDeletes).toContain("ladan_file_bridge");
    expect(stub.current()).toEqual([foreign]);

    // State cleared on our row; the callback key no longer resolves.
    const conn = await getConnectionPublic(connectionId);
    expect(conn?.callbackApiKeyId).toBeNull();
    expect(conn?.owuiConfig).toBeNull();
    const scope = await loadApiKeyWithScope(callbackKey);
    expect(scope?.revokedAt).not.toBeNull();
  });

  it("installs curated prompts (default-on) and the banner (opt-in); teardown removes them", async () => {
    await seedAlwaysOnRecipes();
    const stub = stubOpenWebUi();

    const result = await setupConnection(connectionId, { provisionBanner: true });

    // Prompts: the curated set is installed (default-on) and recorded.
    expect(result.providedPromptCommands).toHaveLength(2);
    expect(stub.prompts()).toHaveLength(2);

    // Setup creates no model preset (binding a model to a space is provisioning's job).
    expect(stub.models()).toHaveLength(0);

    // Banner: Ladan's single banner is set.
    expect(result.bannerId).toBe("ladan-knowledge-base");
    expect(stub.banners().map((b) => b.id)).toEqual(["ladan-knowledge-base"]);

    // Teardown removes everything Ladan installed.
    await unpairConnection(connectionId);
    expect(stub.prompts()).toHaveLength(0);
    expect(stub.banners()).toHaveLength(0);
  });

  it("updateProvisioning toggles extras without touching the callback key", async () => {
    await seedAlwaysOnRecipes();
    const stub = stubOpenWebUi();

    // Setup installs prompts (default), no banner.
    const setup = await setupConnection(connectionId);
    expect(stub.prompts().length).toBe(2);
    expect(stub.banners()).toHaveLength(0);

    // Turn prompts off, banner on.
    await updateProvisioning(connectionId, { provisionPrompts: false, provisionBanner: true });
    expect(stub.prompts()).toHaveLength(0);
    expect(stub.banners().map((b) => b.id)).toEqual(["ladan-knowledge-base"]);

    // The callback key is untouched by an extras toggle.
    const mid = await getConnectionPublic(connectionId);
    expect(mid?.callbackApiKeyId).toBe(setup.callbackApiKeyId);

    // Turn the banner off again → banner cleared.
    await updateProvisioning(connectionId, { provisionPrompts: false, provisionBanner: false });
    expect(stub.banners()).toHaveLength(0);

    const after = await getConnectionPublic(connectionId);
    expect(after?.owuiConfig?.bannerId ?? null).toBeNull();
    expect(after?.callbackApiKeyId).toBe(setup.callbackApiKeyId);
  });

  it("applies the deployment content overrides (recipes, banner)", async () => {
    await db.insert(openwebuiContent).values({
      id: "singleton",
      bannerContent: "Custom banner.",
      bannerType: "warning",
    });
    // Recipes are the vendor-neutral store (shared with Eneo's MCP prompts).
    // requiresTools [] ⇒ always available regardless of the key's tools.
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

    const result = await setupConnection(connectionId, { provisionBanner: true });

    // Only the single overridden recipe is installed.
    expect(result.providedPromptCommands).toEqual(["/anpassad"]);
    expect(stub.prompts().map((p) => p.command)).toEqual(["/anpassad"]);
    // Banner carries the override content + type.
    const banner = stub.banners()[0] as { content?: string; type?: string } | undefined;
    expect(banner?.content).toBe("Custom banner.");
    expect(banner?.type).toBe("warning");
  });

  it("enforces host uniqueness and resolves the secret by host", async () => {
    // One OpenWebUI host = one connection.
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
