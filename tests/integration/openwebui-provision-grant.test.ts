/**
 * Per-grant OpenWebUI provisioning — create-time model access (`access_control`).
 *
 * `provisionGrantToModel` creates a model preset scoped to the grant and, on the
 * create branch, sets the preset's `access_control` from the chosen access. This
 * covers the two states the UI offers: "Everyone" (default/absent → public,
 * `access_control: null`) and "Specific groups" (→ `read.group_ids`, with `write`
 * left empty so the groups can use but not edit the preset). OpenWebUI is stubbed
 * with the shared stateful fetch mock, which records the created model body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { createApiKey } from "@/lib/auth/api-keys";
import { createConnection } from "@/lib/openwebui/connection";
import { provisionGrantToModel } from "@/lib/openwebui/provision-grant";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { stubOpenWebUi } from "../helpers/openwebui-stub";
// Side-effect: register the `knowledge` template (paired endpoints are knowledge-template servers).
import "@/mcp-templates";

let connectionId: string;
let collectionId: string;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_channel, service_collection, mcp_server, api_key, api_key_collection, grant_target_binding, collection, embedding_model, provider_credential, openwebui_connection RESTART IDENTITY CASCADE`,
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: "owui-prov-cred",
    apiKey: "sk-test-owui-prov-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "owui-prov-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const c = await createCollectionWithPairedMcp({
    slug: "handbook",
    name: "Handbook",
    embeddingModelId: model.id,
  });
  collectionId = c.collection.id;

  const conn = await createConnection({
    label: "Prod",
    baseUrl: "https://chat.example.org",
    adminToken: "admin-token-xyz",
  });
  connectionId = conn.id;
});

afterEach(async () => {
  vi.unstubAllGlobals();
});

/**
 * A grant that is a published service channel. Only a channel is provisionable
 * now: the tool server OpenWebUI installs is the channel's runtime endpoint, so
 * a standalone grant has no URL to expose.
 */
async function mintGrant(name = "Handbook grant") {
  const grant = await createApiKey({ name, surfaces: ["mcp"], collectionIds: [collectionId] });
  const svc = await createService({ slug: `svc-${grant.id.slice(0, 8)}`, name });
  const channel = await attachServiceChannel(svc.id, grant.id, name, "managed_integration");
  return { ...grant, channelRef: channel.channelRef };
}

describe("provisionGrantToModel — create-time access_control", () => {
  it("scopes a new preset to the chosen groups (read.group_ids, write empty)", async () => {
    const stub = stubOpenWebUi();
    const grant = await mintGrant();

    const result = await provisionGrantToModel(grant.id, {
      type: "openwebui",
      connectionId,
      model: {
        mode: "create",
        id: "kb-bot",
        name: "KB Bot",
        baseModelId: "gpt-4",
        access: { visibility: "groups", groupIds: ["grp-eng", "grp-ops"] },
      },
    });

    expect(result.modelCreated).toBe(true);
    const created = stub.models().find((m) => m.id === "kb-bot");
    expect(created?.access_control).toEqual({
      read: { group_ids: ["grp-eng", "grp-ops"], user_ids: [] },
      write: { group_ids: [], user_ids: [] },
    });
  });

  it("leaves a new preset public when access is omitted (access_control: null)", async () => {
    const stub = stubOpenWebUi();
    const grant = await mintGrant();

    await provisionGrantToModel(grant.id, {
      type: "openwebui",
      connectionId,
      model: { mode: "create", id: "kb-open", name: "KB Open", baseModelId: "gpt-4" },
    });

    const created = stub.models().find((m) => m.id === "kb-open");
    expect(created).toBeDefined();
    expect(created?.access_control).toBeNull();
  });
});

describe("provisionGrantToModel — the tool server is the channel's runtime endpoint", () => {
  it("registers exactly ONE tool server, at the runtime URL, carrying the grant's bearer", async () => {
    const stub = stubOpenWebUi();
    const grant = await mintGrant();

    await provisionGrantToModel(grant.id, {
      type: "openwebui",
      connectionId,
      model: { mode: "create", id: "kb-one", name: "KB One", baseModelId: "gpt-4" },
    });

    const servers = stub.current();
    expect(servers).toHaveLength(1);
    expect(servers[0]!.url).toContain(`/mcp/runtime/${grant.channelRef}`);
    // The bearer is the ROTATED cleartext, never the pre-provision one.
    expect(typeof servers[0]!.key).toBe("string");
    expect(servers[0]!.key).not.toBe(grant.cleartext);
  });

  it("refuses a grant that is not a service channel", async () => {
    stubOpenWebUi();
    const orphan = await createApiKey({
      name: "standalone",
      surfaces: ["mcp"],
      collectionIds: [collectionId],
    });
    await expect(
      provisionGrantToModel(orphan.id, {
        type: "openwebui",
        connectionId,
        model: { mode: "create", id: "kb-orphan", name: "Orphan", baseModelId: "gpt-4" },
      }),
    ).rejects.toThrow(/not a service channel/);
  });
});
