/**
 * Per-grant Eneo provisioning: bind one grant to one Eneo space (+ assistant).
 *
 * `provisionGrantToSpace` registers the grant's reachable endpoints at Eneo's
 * tenant root carrying the grant's own (rotated) bearer, enables those servers on
 * the chosen space, enables their tools on the chosen assistant, and records the
 * binding with the Eneo-specific teardown state. Eneo is stubbed with a stateful
 * fetch mock so the wiring (space.mcp_servers, assistant.mcp_tools) and the
 * idempotent teardown are observable. Covers: the happy path + recorded meta, the
 * URL collision guard against an already-provisioned grant, and unprovision
 * (detach + delete + rotate-not-revoke).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { _resetConfigCache } from "@/lib/config";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollectionWithPairedMcp } from "@/lib/providers/collections";
import {
  createApiKey,
  loadApiKeyWithScope,
  revokeApiKey,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { updateMcpServer } from "@/lib/mcp/mcp-servers";
import { createConnection as createEneoConnection } from "@/lib/eneo/connection";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import {
  buildProvisionCanonical,
  computeProvisionFingerprint,
  diffProvisionCanonical,
} from "@/lib/grants/provision-fingerprint";
import { provisionGrantToSpace, unprovisionGrantFromSpace } from "@/lib/eneo/provision-grant";
// Side-effect: register the `knowledge` template (paired endpoints are knowledge-template servers).
import "@/mcp-templates";

/**
 * Stateful in-memory Eneo covering the surface the per-grant provisioner drives:
 * MCP-server registration (create-with-declared-catalog/list/settings/sync/
 * approve/tools/delete) plus spaces + assistants (get/patch/create). The tools
 * listing echoes the catalog declared at create, so assistant tool wiring
 * reflects what the provisioner actually declared. Records the ordered path log
 * so the register→space→assistant sequence is assertable.
 */
function stubEneo() {
  const servers = new Map<string, Record<string, unknown>>();
  const spaces = new Map<string, { id: string; mcp_servers: { id: string }[] }>();
  const assistants = new Map<
    string,
    {
      id: string;
      mcp_servers: { id: string }[];
      mcp_tools: { tool_id: string; is_enabled: boolean }[];
      prompt: { text: string } | null;
    }
  >();
  let seq = 0;
  const log: string[] = [];

  // Seed one space with one existing assistant (the attach-to-existing main path).
  // The assistant carries an operator-authored prompt so we can assert Ladan's
  // fenced section is spliced in without clobbering it.
  spaces.set("sp1", { id: "sp1", mcp_servers: [] });
  assistants.set("as1", {
    id: "as1",
    mcp_servers: [],
    mcp_tools: [],
    prompt: { text: "Operator base prompt." },
  });

  const fn = vi.fn(async (rawUrl: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const json = (b: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(b ?? null) }) as Response;
    const rel = new URL(rawUrl).pathname.replace("/api/v1", "");
    log.push(`${method} ${rel}`);

    // --- MCP servers (root registration) ---
    if (rel === "/mcp-servers/") {
      if (method === "POST") {
        const id = `e${++seq}`;
        const server = { id, ...(body as Record<string, unknown>) };
        servers.set(id, server);
        return json({ server, connection: { success: true, tools_discovered: 1 } });
      }
      return json([...servers.values()]);
    }
    if (/^\/mcp-servers\/settings\/[^/]+\/$/.test(rel) && method === "POST") return json(null);
    if (/^\/mcp-servers\/[^/]+\/tools\/sync\/$/.test(rel) && method === "POST") {
      return json({ new_tools: [{}], unchanged_count: 0 });
    }
    if (/^\/mcp-servers\/[^/]+\/tools\/review\/approve-all\/$/.test(rel) && method === "POST") {
      return json(null);
    }
    const toolsList = rel.match(/^\/mcp-servers\/([^/]+)\/tools\/$/);
    if (toolsList && method === "GET") {
      const sid = decodeURIComponent(toolsList[1]!);
      const declared = (servers.get(sid)?.tools ?? []) as { name: string }[];
      return json({
        items: declared.map((t, i) => ({ id: `tool-${sid}-${i}`, name: t.name })),
        count: declared.length,
      });
    }
    const serverIdOp = rel.match(/^\/mcp-servers\/([^/]+)\/$/);
    if (serverIdOp) {
      const id = decodeURIComponent(serverIdOp[1]!);
      if (method === "POST") {
        servers.set(id, { ...servers.get(id), ...(body as Record<string, unknown>), id });
        return json(servers.get(id));
      }
      if (method === "DELETE") {
        servers.delete(id);
        return json(null);
      }
    }

    // --- Spaces ---
    if (rel === "/spaces/" && method === "GET") return json([...spaces.values()]);
    if (rel === "/spaces/" && method === "POST") {
      const id = `sp${++seq}`;
      const space = { id, mcp_servers: [] };
      spaces.set(id, space);
      return json(space);
    }
    const spaceIdOp = rel.match(/^\/spaces\/([^/]+)\/$/);
    if (spaceIdOp) {
      const id = decodeURIComponent(spaceIdOp[1]!);
      const space = spaces.get(id);
      if (!space) return json({}, 404);
      if (method === "GET") return json(space);
      if (method === "PATCH") {
        const b = body as { mcp_servers?: { id: string }[] };
        if (b.mcp_servers) space.mcp_servers = b.mcp_servers;
        return json(space);
      }
    }

    // --- Assistants ---
    const asstIdOp = rel.match(/^\/assistants\/([^/]+)\/$/);
    if (asstIdOp) {
      const id = decodeURIComponent(asstIdOp[1]!);
      const asst = assistants.get(id);
      if (!asst) return json({}, 404);
      if (method === "GET") return json(asst);
      if (method === "POST") {
        const b = body as {
          mcp_servers?: { id: string }[];
          mcp_tools?: { tool_id: string; is_enabled: boolean }[];
          prompt?: { text: string };
        };
        if (b.mcp_servers) asst.mcp_servers = b.mcp_servers;
        if (b.mcp_tools) asst.mcp_tools = b.mcp_tools;
        if (b.prompt) asst.prompt = { text: b.prompt.text };
        return json(asst);
      }
    }

    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return {
    log,
    servers: () => [...servers.values()],
    space: (id: string) => spaces.get(id),
    assistant: (id: string) => assistants.get(id),
  };
}

let connectionId: string;
let collectionId: string;
let endpointUrlCount: number;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, grant_target_binding, collection, embedding_model, provider_credential, eneo_connection RESTART IDENTITY CASCADE`,
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: "eneo-prov-cred",
    apiKey: "sk-test-eneo-prov-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "eneo-prov-model",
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

  const conn = await createEneoConnection({
    label: "Prod Eneo",
    baseUrl: "https://eneo.example.org",
    serviceKey: "eneo-service-key-xyz",
  });
  connectionId = conn.id;
  endpointUrlCount = 1;
});

afterEach(async () => {
  vi.unstubAllGlobals();
});

async function mintGrant(name = "Handbook grant") {
  return createApiKey({ name, surfaces: ["mcp"], collectionIds: [collectionId] });
}

describe("provisionGrantToSpace", () => {
  it("registers at root, enables on the space + assistant, and records the binding", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();

    const result = await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });

    expect(result.spaceId).toBe("sp1");
    expect(result.assistantId).toBe("as1");
    expect(result.eneoServerIds).toHaveLength(endpointUrlCount);

    // The Eneo server was registered and enabled on both the space and assistant.
    const serverId = result.eneoServerIds[0]!;
    expect(stub.space("sp1")!.mcp_servers).toEqual([{ id: serverId }]);
    expect(stub.assistant("as1")!.mcp_servers).toEqual([{ id: serverId }]);

    // The create call declared the endpoint's real wire catalog (single-call
    // registration) — no post-create sync/approve round-trip.
    const declared = (stub.servers()[0]!.tools ?? []) as { name: string }[];
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.map((t) => t.name)).toContain("search_knowledge");
    expect(stub.log.some((l) => l.includes("/tools/sync/"))).toBe(false);
    expect(stub.log.some((l) => l.includes("/tools/review/approve-all/"))).toBe(false);

    // Every declared tool was enabled on the assistant.
    expect(stub.assistant("as1")!.mcp_tools).toHaveLength(declared.length);
    expect(stub.assistant("as1")!.mcp_tools.every((t) => t.is_enabled)).toBe(true);

    // The steering prompt was spliced into a fenced section without clobbering the
    // operator's base prompt (the shared OWUI/Eneo marker-upsert flow).
    const promptText = stub.assistant("as1")!.prompt!.text;
    expect(promptText).toContain("Operator base prompt.");
    expect(promptText).toContain("LADAN KNOWLEDGE TOOLS");
    expect(promptText).toContain("USING THE AVAILABLE TOOLS");

    // Order: root register → space enable → assistant enable.
    const createIdx = stub.log.indexOf("POST /mcp-servers/");
    const spaceIdx = stub.log.indexOf("PATCH /spaces/sp1/");
    const asstIdx = stub.log.indexOf("POST /assistants/as1/");
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(spaceIdx).toBeGreaterThan(createIdx);
    expect(asstIdx).toBeGreaterThan(spaceIdx);

    // Binding carries the Eneo teardown state.
    const binding = await findBindingForGrant(grant.id);
    expect(binding?.targetType).toBe("eneo");
    expect(binding?.targetRef).toBe("sp1");
    expect(binding?.toolServerUrls).toHaveLength(endpointUrlCount);
    expect(binding?.targetMeta).toMatchObject({
      spaceId: "sp1",
      assistantId: "as1",
      eneoServerIds: [serverId],
    });
    expect(binding?.targetMeta?.toolIds).toHaveLength(declared.length);

    // The grant was rotated (the original cleartext is no longer valid).
    const reloaded = await loadApiKeyWithScope(grant.id);
    expect(reloaded?.revokedAt).toBeNull();
  });

  it("records a fingerprint, detects drift after a scope change, and clears it on re-sync", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();
    await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });

    // Fresh provision is in sync: the recorded fingerprint matches the grant's
    // current state, so drift detection reports no drift.
    const provisioned = await findBindingForGrant(grant.id);
    expect(provisioned?.provisionedFingerprint).toBeTruthy();
    expect(provisioned?.provisionedFingerprint).toBe(
      await computeProvisionFingerprint(grant.id, "eneo"),
    );

    // The structured snapshot is stored alongside the hash, so the grant page can
    // DIFF the change, not just detect inequality.
    expect(provisioned?.provisionedSnapshot?.type).toBe("eneo");

    // Narrow the grant's capabilities — the tools it exposes change, so the
    // freshly computed fingerprint no longer matches what was pushed (drift).
    await setApiKeyScope(grant.id, { capabilities: ["knowledge"] });
    const drifted = await computeProvisionFingerprint(grant.id, "eneo");
    expect(drifted).not.toBe(provisioned?.provisionedFingerprint);

    // Diffing the stored snapshot against the current canonical reports exactly
    // what changed: narrowing capabilities drops tool kinds.
    const current = await buildProvisionCanonical(grant.id, "eneo");
    const changes = diffProvisionCanonical(provisioned!.provisionedSnapshot!, current!);
    expect(changes.toolsRemoved.length).toBeGreaterThan(0);
    expect(changes.toolsAdded).toEqual([]);

    // Re-syncing (re-provision to the same existing target — what the sync
    // command does) re-records the fingerprint so drift clears, and preserves
    // the recorded teardown target.
    await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });
    const resynced = await findBindingForGrant(grant.id);
    expect(resynced?.targetRef).toBe("sp1");
    expect(resynced?.provisionedFingerprint).toBe(drifted);

    // The re-provision reused the Eneo row (update path). Bearer servers
    // converge their tool list headlessly via sync + approve — the create-time
    // declared catalog covers only the first registration.
    expect(stub.log.filter((l) => l.includes("/tools/sync/"))).toHaveLength(1);
    expect(stub.log.filter((l) => l.includes("/tools/review/approve-all/"))).toHaveLength(1);
  });

  it("rejects a second grant that would collide on the same endpoint URL", async () => {
    stubEneo();
    const first = await mintGrant("first");
    await provisionGrantToSpace(first.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
    });

    const second = await mintGrant("second");
    await expect(
      provisionGrantToSpace(second.id, {
        type: "eneo",
        connectionId,
        space: { mode: "existing", spaceId: "sp1" },
      }),
    ).rejects.toThrow(/already exposed/i);
  });

  it("tears down: detaches from assistant + space, deletes servers, rotates, drops binding", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();
    const result = await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });
    const serverId = result.eneoServerIds[0]!;
    expect(stub.servers()).toHaveLength(1);

    const teardown = await unprovisionGrantFromSpace(grant.id);
    expect(teardown.found).toBe(true);
    expect(teardown.rotated).toBe(true);

    // Server deleted; space + assistant cleaned of our wiring.
    expect(stub.servers()).toHaveLength(0);
    expect(stub.space("sp1")!.mcp_servers).toEqual([]);
    expect(stub.assistant("as1")!.mcp_servers).toEqual([]);
    expect(stub.assistant("as1")!.mcp_tools).toEqual([]);
    // Our fenced section was stripped; the operator's base prompt remains.
    expect(stub.assistant("as1")!.prompt!.text).toBe("Operator base prompt.");
    expect(stub.assistant("as1")!.prompt!.text).not.toContain("LADAN KNOWLEDGE TOOLS");
    void serverId;

    // Binding gone; grant still active (rotated, not revoked) → re-provisionable.
    expect(await findBindingForGrant(grant.id)).toBeNull();
    const reloaded = await loadApiKeyWithScope(grant.id);
    expect(reloaded?.revokedAt).toBeNull();
  });
});

describe("SSO provisioning (enterprise_oauth endpoints)", () => {
  const IDP_ISSUER = "https://idp.example.test";
  const PAIRED_SLUG = "knowledge-handbook";

  beforeEach(async () => {
    process.env.IDJAG_TRUSTED_ISSUER = IDP_ISSUER;
    _resetConfigCache();
    await updateMcpServer(PAIRED_SLUG, { auth: { mode: "enterprise_oauth" } });
  });

  afterEach(() => {
    delete process.env.IDJAG_TRUSTED_ISSUER;
    _resetConfigCache();
  });

  async function pairedRow() {
    const [row] = await db.select().from(mcpServer).where(eq(mcpServer.slug, PAIRED_SLUG));
    return row;
  }

  it("registers an SSO server without a credential and wires the backing grant", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();

    const result = await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });

    // The Eneo registration is per-user SSO via ID-JAG — no stored credential.
    const registered = stub.servers()[0]!;
    expect(registered).toMatchObject({
      http_auth_type: "bearer",
      auth_scope: "per_user",
      exchange_protocol: "id_jag",
      expected_idp_issuer: IDP_ISSUER,
    });
    expect(String(registered.target_resource_or_scope)).toContain(`/mcp/${PAIRED_SLUG}`);
    expect(registered.http_auth_config_schema).toBeUndefined();
    expect(stub.log.some((l) => l.startsWith("POST /mcp-servers/settings/"))).toBe(false);

    // The create call carried the declared catalog — the whole registration is
    // one call; Eneo never probes or syncs the SSO server.
    const declared = (registered.tools ?? []) as { name: string }[];
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.map((t) => t.name)).toContain("search_knowledge");
    expect(stub.log.some((l) => l.includes("/tools/sync/"))).toBe(false);
    expect(stub.log.some((l) => l.includes("/tools/review/approve-all/"))).toBe(false);

    // The grant became the endpoint's backing scope instead of a wire credential.
    expect((await pairedRow())?.grantId).toBe(grant.id);

    // Space + assistant wiring is unchanged from the bearer path.
    const serverId = result.eneoServerIds[0]!;
    expect(stub.space("sp1")!.mcp_servers).toEqual([{ id: serverId }]);
    expect(stub.assistant("as1")!.mcp_servers).toEqual([{ id: serverId }]);

    // Re-provision reuses the row (update path). SSO servers have no headless
    // sync — the create-time catalog stays in force, still without sync/approve.
    await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });
    expect(stub.log.some((l) => l.includes("/tools/sync/"))).toBe(false);
    expect(stub.log.some((l) => l.includes("/tools/review/approve-all/"))).toBe(false);
  });

  it("refuses an endpoint backed by an active grant, but overwrites a revoked backer's seat", async () => {
    stubEneo();
    const other = await mintGrant("other backer");
    await updateMcpServer(PAIRED_SLUG, {
      auth: { mode: "enterprise_oauth", grantId: other.id },
    });

    const grant = await mintGrant();
    await expect(
      provisionGrantToSpace(grant.id, {
        type: "eneo",
        connectionId,
        space: { mode: "existing", spaceId: "sp1" },
      }),
    ).rejects.toThrow(/already scoped by another grant/i);

    // A revoked backer no longer occupies the endpoint (the leaked-seat case:
    // a failed publish left its since-revoked channel grant on the endpoint).
    // Note revocation itself detaches, so re-pin the stale id to simulate the
    // pre-fix leak before retrying.
    await revokeApiKey(other.id);
    await updateMcpServer(PAIRED_SLUG, {
      auth: { mode: "enterprise_oauth", grantId: other.id },
    });
    await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
    });
    expect((await pairedRow())?.grantId).toBe(grant.id);
  });

  it("revoking a grant detaches it as any endpoint's backing grant", async () => {
    const backer = await mintGrant("backer");
    await updateMcpServer(PAIRED_SLUG, {
      auth: { mode: "enterprise_oauth", grantId: backer.id },
    });
    expect((await pairedRow())?.grantId).toBe(backer.id);

    await revokeApiKey(backer.id);
    expect((await pairedRow())?.grantId).toBeNull();
  });

  it("teardown detaches the backing grant and drops the binding", async () => {
    stubEneo();
    const grant = await mintGrant();
    await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
      assistant: { mode: "existing", assistantId: "as1" },
    });
    expect((await pairedRow())?.grantId).toBe(grant.id);

    const teardown = await unprovisionGrantFromSpace(grant.id);
    expect(teardown.found).toBe(true);
    expect((await pairedRow())?.grantId).toBeNull();
    expect(await findBindingForGrant(grant.id)).toBeNull();
  });

  it("mixes bearer and SSO registrations for a grant spanning both endpoint modes", async () => {
    const stub = stubEneo();
    // Second collection whose paired endpoint stays api_key-mode.
    const cred = await createProviderCredential({
      kind: "openai",
      label: "eneo-sso-mixed-cred",
      apiKey: "sk-test-eneo-mixed-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "eneo-sso-mixed-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 3,
    });
    const wiki = await createCollectionWithPairedMcp({
      slug: "wiki",
      name: "Wiki",
      embeddingModelId: model.id,
    });
    const grant = await createApiKey({
      name: "mixed grant",
      surfaces: ["mcp"],
      collectionIds: [collectionId, wiki.collection.id],
    });

    const result = await provisionGrantToSpace(grant.id, {
      type: "eneo",
      connectionId,
      space: { mode: "existing", spaceId: "sp1" },
    });
    expect(result.eneoServerIds).toHaveLength(2);

    const registered = stub.servers();
    const sso = registered.find((s) => s.auth_scope === "per_user");
    const bearer = registered.find((s) => s.auth_scope === "static_bearer");
    expect(String(sso?.target_resource_or_scope)).toContain(`/mcp/${PAIRED_SLUG}`);
    expect(sso?.http_auth_config_schema).toBeUndefined();
    // The bearer endpoint got the rotated cleartext installed as usual.
    expect(bearer?.http_auth_config_schema).toMatchObject({ token: expect.any(String) });
    expect(stub.log.filter((l) => l.startsWith("POST /mcp-servers/settings/"))).toHaveLength(1);
    // Both creates declared their catalogs.
    expect(((sso?.tools ?? []) as unknown[]).length).toBeGreaterThan(0);
    expect(((bearer?.tools ?? []) as unknown[]).length).toBeGreaterThan(0);
  });

  it("fails clearly when no trusted issuer is configured", async () => {
    stubEneo();
    const prevOauthIssuer = process.env.OAUTH_ISSUER;
    delete process.env.IDJAG_TRUSTED_ISSUER;
    delete process.env.OAUTH_ISSUER;
    _resetConfigCache();
    try {
      const grant = await mintGrant();
      await expect(
        provisionGrantToSpace(grant.id, {
          type: "eneo",
          connectionId,
          space: { mode: "existing", spaceId: "sp1" },
        }),
      ).rejects.toThrow(/IDJAG_TRUSTED_ISSUER/);
    } finally {
      if (prevOauthIssuer !== undefined) process.env.OAUTH_ISSUER = prevOauthIssuer;
    }
  });
});
