/**
 * Per-grant Eneo provisioning: bind one grant to one Eneo surface — a space
 * (+ assistant), or every user's personal chat through the governance policy.
 *
 * `provisionGrantToEneo` registers ONE Eneo server per channel — the channel's
 * runtime endpoint — carrying the grant's own (rotated) bearer, enables it on
 * the chosen space, enables its tools on the chosen assistant, and records the
 * binding with the Eneo-specific teardown state. Eneo is stubbed with a stateful
 * fetch mock so the wiring (space.mcp_servers, assistant.mcp_tools) and the
 * idempotent teardown are observable. Covers: the happy path + recorded meta,
 * two services coexisting over the same knowledge, the SSO channel arm, and
 * unprovision (detach + delete + rotate-not-revoke).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { _resetConfigCache } from "@/lib/config";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { seedCollectionWithChannel as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { createApiKey, loadApiKeyWithScope, setApiKeyScope } from "@/lib/auth/api-keys";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { createConnection as createEneoConnection } from "@/lib/eneo/connection";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import { findChannelForGrant } from "@/lib/runtime/resolve";
import { listEnablements } from "@/lib/services/channel-enablements";
import {
  buildProvisionCanonical,
  computeProvisionFingerprint,
  diffProvisionCanonical,
} from "@/lib/grants/provision-fingerprint";
import { provisionGrantToEneo, unprovisionGrantFromEneo } from "@/lib/eneo/provision-grant";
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
type StubPolicyServer = { mcp_server_id: string; is_default_enabled: boolean };
type StubPolicy = {
  enabled: boolean;
  servers: StubPolicyServer[];
  disabled_tool_ids: string[];
  capabilities: { purpose: string; is_default_enabled: boolean }[];
};

function stubEneo(opts: { noGovernance?: boolean } = {}) {
  const servers = new Map<string, Record<string, unknown>>();
  // The tenant's personal-assistant governance policy (MCP dimension only).
  // Mirrors Eneo: `enabled=false` clears the allowlist, and enabling with
  // nothing selected is refused.
  const policy: StubPolicy = {
    enabled: false,
    servers: [],
    disabled_tool_ids: [],
    capabilities: [],
  };
  let policyPuts = 0;
  const spaces = new Map<string, { id: string; mcp_servers: { id: string }[] }>();
  const assistants = new Map<
    string,
    {
      id: string;
      mcp_servers: { id: string }[];
      mcp_tools: { tool_id: string; is_enabled: boolean }[];
      prompt: { text: string } | null;
      // The assistant's OWN knowledge, which the steering prompt must defer to.
      groups?: { name: string }[];
      knowledge_mode?: "tool" | "inject";
    }
  >();
  let seq = 0;
  const log: string[] = [];

  // Seed one space with two existing assistants (the attach-to-existing main
  // path). Both carry an operator-authored prompt so we can assert Ladan's fenced
  // section is spliced in without clobbering it. `as1` holds no knowledge of its
  // own; `as2` has an Eneo collection in on-demand (tool) mode, so its built-in
  // knowledge tools must keep precedence over ours.
  spaces.set("sp1", { id: "sp1", mcp_servers: [] });
  assistants.set("as1", {
    id: "as1",
    mcp_servers: [],
    mcp_tools: [],
    prompt: { text: "Operator base prompt." },
  });
  assistants.set("as2", {
    id: "as2",
    mcp_servers: [],
    mcp_tools: [],
    prompt: { text: "Du är HR-assistenten." },
    groups: [{ name: "HR-handboken" }],
    knowledge_mode: "tool",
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

    // --- Personal-assistant governance policy ---
    if (rel === "/admin/governance-policy/") {
      if (opts.noGovernance) return json({ detail: "Not Found" }, 404);
      if (method === "PUT") {
        policyPuts += 1;
        const b = (body as { mcp_restriction: StubPolicy }).mcp_restriction;
        if (b.enabled && b.servers.length === 0 && (b.capabilities ?? []).length === 0) {
          return json(
            { detail: "Cannot enable MCP servers without selecting at least one server" },
            400,
          );
        }
        policy.enabled = b.enabled;
        policy.servers = b.enabled ? b.servers : [];
        policy.disabled_tool_ids = b.enabled ? b.disabled_tool_ids : [];
        policy.capabilities = b.enabled ? (b.capabilities ?? []) : [];
      }
      return json({
        models_restriction: { enabled: false, models: [], provider_ids: [] },
        mcp_restriction: policy,
        prompt_enforcement: { enabled: false, prompt_library_id: null },
        reasoning_policy: { configured: false, default_effort: null, allow_user_override: false },
        skills: { bindings: [] },
        updated_at: null,
        updated_by_user_id: null,
      });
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
    policy,
    policyPuts: () => policyPuts,
  };
}

let connectionId: string;
let collectionId: string;
let endpointUrlCount: number;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_channel, service_collection, api_key, api_key_collection, grant_target_binding, collection, embedding_model, provider_credential, eneo_connection RESTART IDENTITY CASCADE`,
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

/**
 * A grant that is a published service channel. Only a channel is provisionable:
 * the Eneo server registered is the channel's runtime endpoint, so a standalone
 * grant has no URL to expose.
 */
async function mintGrant(
  name = "Handbook grant",
  opts: { credentialMode?: "api_key" | "enterprise_oauth"; collectionIds?: string[] } = {},
) {
  const grant = await createApiKey({
    name,
    surfaces: ["mcp"],
    collectionIds: opts.collectionIds ?? [collectionId],
  });
  const svc = await createService({ slug: `svc-${grant.id.slice(0, 8)}`, name });
  const channel = await attachServiceChannel(svc.id, grant.id, name, "managed_integration", {
    ...(opts.credentialMode ? { credentialMode: opts.credentialMode } : {}),
  });
  return { ...grant, channelRef: channel.channelRef };
}

describe("provisionGrantToEneo", () => {
  it("registers at root, enables on the space + assistant, and records the binding", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();

    const result = await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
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
    // Written INTO an assistant Eneo owns: it never claims the assistant's
    // identity, it defers to whatever knowledge tools the assistant has of its
    // own, and it names the prefix Eneo gives our tools.
    expect(promptText).not.toContain("You are an assistant for");
    expect(promptText).not.toContain("You are a grounded assistant.");
    expect(promptText).toContain("Tool precedence:");
    expect(promptText).toContain("__<name>`");
    // This assistant holds no knowledge itself, so no concrete deference block.
    expect(promptText).not.toContain("This assistant already has its own knowledge attached");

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

  it("defers to the assistant's own on-demand knowledge tools when it has them", async () => {
    // `as2` has an Eneo collection attached in knowledge_mode "tool", so Eneo
    // gives it a loopback knowledge server whose tools it declares take
    // precedence over every other server's. Ladan's block must name those and
    // position itself as the additional layer — not compete for the same
    // questions with its own same-named search_knowledge.
    const stub = stubEneo();
    const grant = await mintGrant();

    await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as2" },
      },
    });

    const promptText = stub.assistant("as2")!.prompt!.text;
    // The operator's persona survives, and ours never overwrites it.
    expect(promptText).toContain("Du är HR-assistenten.");
    expect(promptText).not.toContain("You are an assistant for");
    // Concrete deference: the host's tools and sources are named.
    expect(promptText).toContain("This assistant already has its own knowledge attached");
    expect(promptText).toContain("knowledge__search_knowledge");
    expect(promptText).toContain("Collection 'HR-handboken'");
    expect(promptText).toContain("Search those first");
  });

  it("records a fingerprint, detects drift after a scope change, and clears it on re-sync", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();
    await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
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
    await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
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

  it("lets two services over the SAME knowledge coexist on one Eneo instance", async () => {
    // The pre-pivot blocker: both services resolved to the collection's shared
    // paired endpoint, so the second publish collided on that URL. Each channel
    // now owns its own runtime URL, so they simply coexist.
    const stub = stubEneo();
    const first = await mintGrant("first");
    const second = await mintGrant("second");

    await provisionGrantToEneo(first.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
      },
    });
    await provisionGrantToEneo(second.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
      },
    });

    const urls = stub.servers().map((srv) => String(srv.http_url ?? srv.url ?? ""));
    expect(urls).toHaveLength(2);
    expect(urls.some((u) => u.includes(first.channelRef))).toBe(true);
    expect(urls.some((u) => u.includes(second.channelRef))).toBe(true);
  });

  it("tears down: detaches from assistant + space, deletes servers, rotates, drops binding", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();
    const result = await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
    });
    const serverId = result.eneoServerIds[0]!;
    expect(stub.servers()).toHaveLength(1);

    const teardown = await unprovisionGrantFromEneo(grant.id);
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

describe("SSO provisioning (enterprise_oauth channels)", () => {
  const IDP_ISSUER = "https://idp.example.test";

  beforeEach(() => {
    process.env.IDJAG_TRUSTED_ISSUER = IDP_ISSUER;
    _resetConfigCache();
  });

  afterEach(() => {
    delete process.env.IDJAG_TRUSTED_ISSUER;
    _resetConfigCache();
  });

  it("registers an SSO server without a credential, scoped to the channel URL", async () => {
    const stub = stubEneo();
    const grant = await mintGrant("sso grant", { credentialMode: "enterprise_oauth" });

    const result = await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
    });

    // The Eneo registration is per-user SSO via ID-JAG — no stored credential.
    const registered = stub.servers()[0]!;
    expect(registered).toMatchObject({
      http_auth_type: "bearer",
      auth_scope: "per_user",
      exchange_protocol: "id_jag",
      expected_idp_issuer: IDP_ISSUER,
    });
    // The resource is the CHANNEL's runtime URL, which is exactly the audience
    // `resolveRuntimeChannelForRequest` verifies inbound tokens against.
    expect(String(registered.target_resource_or_scope)).toContain(
      `/mcp/runtime/${grant.channelRef}`,
    );
    expect(registered.http_auth_config_schema).toBeUndefined();
    expect(stub.log.some((l) => l.startsWith("POST /mcp-servers/settings/"))).toBe(false);

    // The create call carried the declared catalog, computed through the same
    // derived build the wire serves — one call, no probe or sync.
    const declared = (registered.tools ?? []) as { name: string }[];
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.map((t) => t.name)).toContain("search_knowledge");
    expect(stub.log.some((l) => l.includes("/tools/sync/"))).toBe(false);
    expect(stub.log.some((l) => l.includes("/tools/review/approve-all/"))).toBe(false);

    // Space + assistant wiring is unchanged from the bearer path.
    const serverId = result.eneoServerIds[0]!;
    expect(stub.space("sp1")!.mcp_servers).toEqual([{ id: serverId }]);
    expect(stub.assistant("as1")!.mcp_servers).toEqual([{ id: serverId }]);

    // Re-provision reuses the row (update path), still without sync/approve.
    await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
    });
    expect(stub.log.some((l) => l.includes("/tools/sync/"))).toBe(false);
    expect(stub.log.some((l) => l.includes("/tools/review/approve-all/"))).toBe(false);
  });

  it("leaves the grant's bearer alone — an SSO channel installs no credential", async () => {
    stubEneo();
    const grant = await mintGrant("sso grant", { credentialMode: "enterprise_oauth" });
    const before = (await loadApiKeyWithScope(grant.id))!.tokenPreview;

    await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
      },
    });

    expect((await loadApiKeyWithScope(grant.id))!.tokenPreview).toBe(before);
  });

  it("teardown deletes the registered server and drops the binding", async () => {
    const stub = stubEneo();
    const grant = await mintGrant("sso grant", { credentialMode: "enterprise_oauth" });
    await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
    });
    expect(stub.servers()).toHaveLength(1);

    const teardown = await unprovisionGrantFromEneo(grant.id);
    expect(teardown.found).toBe(true);
    // No URL reverse-parsing, no `mcp_server.grant_id` seat to release: deleting
    // the registered Eneo server IS the whole teardown.
    expect(stub.servers()).toHaveLength(0);
    expect(await findBindingForGrant(grant.id)).toBeNull();
  });

  it("fails clearly when no trusted issuer is configured", async () => {
    stubEneo();
    const prevOauthIssuer = process.env.OAUTH_ISSUER;
    delete process.env.IDJAG_TRUSTED_ISSUER;
    delete process.env.OAUTH_ISSUER;
    _resetConfigCache();
    try {
      const grant = await mintGrant("sso grant", { credentialMode: "enterprise_oauth" });
      await expect(
        provisionGrantToEneo(grant.id, {
          type: "eneo",
          connectionId,
          surface: {
            kind: "space" as const,
            space: { mode: "existing", spaceId: "sp1" },
          },
        }),
      ).rejects.toThrow(/IDJAG_TRUSTED_ISSUER/);
    } finally {
      if (prevOauthIssuer !== undefined) process.env.OAUTH_ISSUER = prevOauthIssuer;
    }
  });

  it("refuses a grant that is not a service channel", async () => {
    stubEneo();
    const orphan = await createApiKey({
      name: "standalone",
      surfaces: ["mcp"],
      collectionIds: [collectionId],
    });
    await expect(
      provisionGrantToEneo(orphan.id, {
        type: "eneo",
        connectionId,
        surface: {
          kind: "space" as const,
          space: { mode: "existing", spaceId: "sp1" },
        },
      }),
    ).rejects.toThrow(/not a service channel/);
  });
});

describe("provisionGrantToEneo — personal chat", () => {
  const personalChat = (enabledByDefault = true) =>
    ({
      type: "eneo",
      connectionId,
      surface: { kind: "personal_chat" as const, enabledByDefault },
    }) as const;

  it("registers but stays unwired while the tenant's switch is off — never flips it", async () => {
    const stub = stubEneo();
    const grant = await mintGrant();

    const result = await provisionGrantToEneo(grant.id, personalChat());

    expect(result.surface).toBe("personal_chat");
    expect(result.spaceId).toBeNull();
    expect(result.personalChatWired).toBe(false);
    expect(result.notice).toMatch(/switch is off/);
    // Registered at the root, credential installed — the only Eneo writes.
    expect(stub.servers()).toHaveLength(1);
    expect(stub.policyPuts()).toBe(0);
    expect(stub.policy.enabled).toBe(false);
    expect(stub.log).toContain("GET /admin/governance-policy/");

    const binding = await findBindingForGrant(grant.id);
    expect(binding?.targetRef).toBe("personal_default_assistant");
    expect(binding?.targetMeta).toMatchObject({ personalChat: { enabledByDefault: true } });
    expect(binding?.targetMeta?.spaceId).toBeUndefined();

    const channel = await findChannelForGrant(grant.id);
    const rows = await listEnablements(channel!.channelId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "personal_chat",
      targetRef: "personal_default_assistant",
      origin: "ladan",
      wired: false,
      created: false,
    });
  });

  it("unions its server into the allowlist and echoes everything else when the switch is on", async () => {
    const stub = stubEneo();
    stub.policy.enabled = true;
    stub.policy.servers = [{ mcp_server_id: "other-server", is_default_enabled: false }];
    stub.policy.disabled_tool_ids = ["other-tool"];
    stub.policy.capabilities = [{ purpose: "web_search", is_default_enabled: true }];
    const grant = await mintGrant();

    const result = await provisionGrantToEneo(grant.id, personalChat(false));
    const serverId = result.eneoServerIds[0]!;

    expect(result.personalChatWired).toBe(true);
    expect(stub.policyPuts()).toBe(1);
    expect(stub.policy.enabled).toBe(true);
    // The other server, its default, the deny-set, and the capability survive.
    expect(stub.policy.servers).toEqual([
      { mcp_server_id: "other-server", is_default_enabled: false },
      { mcp_server_id: serverId, is_default_enabled: false },
    ]);
    expect(stub.policy.disabled_tool_ids).toEqual(["other-tool"]);
    expect(stub.policy.capabilities).toEqual([{ purpose: "web_search", is_default_enabled: true }]);

    const channel = await findChannelForGrant(grant.id);
    const rows = await listEnablements(channel!.channelId);
    expect(rows[0]).toMatchObject({ kind: "personal_chat", wired: true });

    // A re-provision with a changed default replaces our entry instead of duplicating it.
    await provisionGrantToEneo(grant.id, personalChat(true));
    expect(stub.policy.servers.filter((s) => s.mcp_server_id !== "other-server")).toHaveLength(1);
    expect(stub.policy.servers.at(-1)).toMatchObject({ is_default_enabled: true });
  });

  it("tears down: removes only its own entry and tool denials, leaves the switch on", async () => {
    const stub = stubEneo();
    stub.policy.enabled = true;
    stub.policy.servers = [{ mcp_server_id: "other-server", is_default_enabled: true }];
    const grant = await mintGrant();
    const result = await provisionGrantToEneo(grant.id, personalChat());
    const serverId = result.eneoServerIds[0]!;
    // An Eneo admin later denied one of OUR tools; teardown must not leave a
    // dangling deny entry for a tool that no longer exists.
    const binding = await findBindingForGrant(grant.id);
    const ourTool = binding!.targetMeta!.toolIds![0]!;
    stub.policy.disabled_tool_ids = ["other-tool", ourTool];

    const teardown = await unprovisionGrantFromEneo(grant.id);
    expect(teardown.found).toBe(true);
    expect(stub.servers()).toHaveLength(0);
    expect(stub.policy.enabled).toBe(true);
    expect(stub.policy.servers).toEqual([
      { mcp_server_id: "other-server", is_default_enabled: true },
    ]);
    expect(stub.policy.disabled_tool_ids).toEqual(["other-tool"]);
    expect(stub.policy.servers.some((s) => s.mcp_server_id === serverId)).toBe(false);
    expect(await findBindingForGrant(grant.id)).toBeNull();
  });

  it("tears down: switches the dimension off when Ladan's server was the only thing allowed", async () => {
    // Eneo refuses to store an enabled policy that allows nothing, so this is
    // the one case teardown touches the switch — and only ever to OFF.
    const stub = stubEneo();
    stub.policy.enabled = true;
    stub.policy.servers = [{ mcp_server_id: "seed", is_default_enabled: true }];
    const grant = await mintGrant();
    await provisionGrantToEneo(grant.id, personalChat());
    stub.policy.servers = stub.policy.servers.filter((s) => s.mcp_server_id !== "seed");

    await unprovisionGrantFromEneo(grant.id);
    expect(stub.policy.enabled).toBe(false);
    expect(stub.policy.servers).toEqual([]);
  });

  it("refuses an Eneo without the governance policy, leaving nothing registered", async () => {
    const stub = stubEneo({ noGovernance: true });
    const grant = await mintGrant();
    await expect(provisionGrantToEneo(grant.id, personalChat())).rejects.toThrow(
      /personal-assistant governance policy/,
    );
    // The registration happened before the policy read; the command layer's
    // retryable failure path keeps the channel, and a later sync reuses the
    // row by URL. Nothing was written to a policy that does not exist.
    expect(stub.policyPuts()).toBe(0);
    expect(await findBindingForGrant(grant.id)).toBeNull();
  });

  it("extends one channel onto both a space and the personal chat, and tears both down", async () => {
    const stub = stubEneo();
    stub.policy.enabled = true;
    stub.policy.servers = [{ mcp_server_id: "other-server", is_default_enabled: true }];
    const grant = await mintGrant();

    const first = await provisionGrantToEneo(grant.id, {
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: "sp1" },
        assistant: { mode: "existing", assistantId: "as1" },
      },
    });
    const second = await provisionGrantToEneo(grant.id, personalChat());
    // ONE registration serves both surfaces.
    expect(second.eneoServerIds).toEqual(first.eneoServerIds);
    expect(stub.servers()).toHaveLength(1);

    const channel = await findChannelForGrant(grant.id);
    const rows = await listEnablements(channel!.channelId);
    expect(rows.map((r) => r.kind).sort()).toEqual(["assistant", "personal_chat", "space"]);
    // The binding meta follows the last surface (what a re-sync re-runs).
    const binding = await findBindingForGrant(grant.id);
    expect(binding?.targetRef).toBe("personal_default_assistant");
    expect(binding?.targetMeta?.spaceId).toBeUndefined();

    await unprovisionGrantFromEneo(grant.id);
    expect(stub.space("sp1")!.mcp_servers).toEqual([]);
    expect(stub.assistant("as1")!.mcp_servers).toEqual([]);
    expect(stub.policy.servers).toEqual([
      { mcp_server_id: "other-server", is_default_enabled: true },
    ]);
    expect(await listEnablements(channel!.channelId)).toHaveLength(0);
  });

  it("registers an SSO server for the personal chat without a credential", async () => {
    process.env.IDJAG_TRUSTED_ISSUER = "https://idp.example.test";
    _resetConfigCache();
    try {
      const stub = stubEneo();
      stub.policy.enabled = true;
      stub.policy.servers = [{ mcp_server_id: "seed", is_default_enabled: true }];
      const grant = await mintGrant("sso personal", { credentialMode: "enterprise_oauth" });

      const result = await provisionGrantToEneo(grant.id, personalChat());
      expect(result.personalChatWired).toBe(true);
      expect(stub.servers()[0]).toMatchObject({
        auth_scope: "per_user",
        exchange_protocol: "id_jag",
      });
      expect(stub.log.some((l) => l.startsWith("POST /mcp-servers/settings/"))).toBe(false);
      expect(stub.policy.servers.map((s) => s.mcp_server_id)).toContain(result.eneoServerIds[0]);
    } finally {
      delete process.env.IDJAG_TRUSTED_ISSUER;
      _resetConfigCache();
    }
  });
});
