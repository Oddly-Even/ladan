/**
 * The extra-attachments axis end-to-end: the forced upstream check runs the
 * Eneo sweep and finds the channel's server enabled on a space Ladan never
 * put it on, the state raises `extra_attachments` with the refs persisted on
 * the binding, and the acknowledge command settles it back to `ok` — durably,
 * so the next sweep does not re-raise what the operator already approved.
 *
 * Eneo is a stateful fetch stub covering exactly what the probe + sweep read:
 * `GET /mcp-servers/`, `GET /spaces/` (sparse), `GET /spaces/{id}/`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey } from "@/lib/auth/api-keys";
import { createConnection as createEneoConnection } from "@/lib/eneo/connection";
import { findBindingForGrant, recordBinding } from "@/lib/grants/target-bindings";
import { attachServiceChannel, createService } from "@/lib/services/store";
import {
  acknowledgeServiceChannelReachCommand,
  checkServiceChannelUpstreamCommand,
} from "@/lib/commands/services";
import { resolveChannelUpstream } from "@/lib/services/channel-upstream";
import { listEnablements, upsertEnablement } from "@/lib/services/channel-enablements";

const SLUG = "reach-svc";
let connectionId: string;
let apiKeyId: string;
let channelId: string;

function admin(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

/**
 * A read-only Eneo: one server Ladan registered (`e1`) wired to the recorded
 * space `sp1` and assistant `as1`, and a foreign space `sp2` where somebody
 * enabled `e1` by hand. `withCopy` adds a second server entry pointing at the
 * same runtime URL; `spaceDetached` / `assistantDetached` model Eneo's own
 * toggles removing the server from the wiring without deleting anything.
 */
function stubEneo(
  opts: {
    foreignHasServer?: boolean;
    withCopy?: boolean;
    spaceDetached?: boolean;
    assistantDetached?: boolean;
    /** The personal-assistant policy: switch on/off, and whether it lists e1. */
    policy?: { enabled: boolean; listsOurs: boolean };
    /** An Eneo that predates the governance policy (route 404s). */
    noGovernance?: boolean;
  } = {},
) {
  const policy = opts.policy ?? { enabled: false, listsOurs: false };
  const servers = [
    { id: "e1", name: "Ladan · reach", http_url: "https://ladan.example/mcp/runtime/r1" },
    ...(opts.withCopy
      ? [{ id: "e9", name: "Kopia", http_url: "https://ladan.example/mcp/runtime/r1" }]
      : []),
  ];
  const spaces: Record<string, { id: string; name: string; mcp_servers: { id: string }[] }> = {
    sp1: { id: "sp1", name: "Recorded", mcp_servers: opts.spaceDetached ? [] : [{ id: "e1" }] },
    sp2: {
      id: "sp2",
      name: "Ekonomi",
      mcp_servers: opts.foreignHasServer ? [{ id: "e1" }] : [],
    },
  };
  const assistants: Record<string, { id: string; name: string; mcp_servers: { id: string }[] }> = {
    as1: {
      id: "as1",
      name: "Filhanteraren",
      mcp_servers: opts.assistantDetached ? [] : [{ id: "e1" }],
    },
  };
  const fn = vi.fn(async (rawUrl: string) => {
    const rel = new URL(rawUrl).pathname.replace("/api/v1", "");
    const json = (b: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(b) }) as Response;
    if (rel === "/mcp-servers/") return json(servers);
    if (rel === "/admin/governance-policy/") {
      if (opts.noGovernance) return json({ detail: "Not Found" }, 404);
      return json({
        mcp_restriction: {
          enabled: policy.enabled,
          servers: policy.listsOurs ? [{ mcp_server_id: "e1", is_default_enabled: true }] : [],
          disabled_tool_ids: [],
          capabilities: [],
        },
      });
    }
    if (rel === "/spaces/") {
      // The sparse list deliberately omits mcp_servers — like Eneo's SpaceSparse.
      return json(Object.values(spaces).map(({ id, name }) => ({ id, name })));
    }
    const m = rel.match(/^\/spaces\/([^/]+)\/$/);
    if (m) {
      const space = spaces[decodeURIComponent(m[1]!)];
      return space ? json(space) : json({}, 404);
    }
    const a = rel.match(/^\/assistants\/([^/]+)\/$/);
    if (a) {
      const assistant = assistants[decodeURIComponent(a[1]!)];
      return assistant ? json(assistant) : json({}, 404);
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_channel, service_collection, api_key, api_key_collection, grant_target_binding, eneo_connection, audit_log RESTART IDENTITY CASCADE`,
  );
  const conn = await createEneoConnection({
    label: "Prod Eneo",
    baseUrl: "https://eneo.example.org",
    serviceKey: "eneo-service-key-xyz",
  });
  connectionId = conn.id;

  const row = await createService({ slug: SLUG, name: "Reach service" });
  const key = await createApiKey({ name: "Reach service · Eneo · Recorded" });
  apiKeyId = key.id;
  const attached = await attachServiceChannel(
    row.id,
    apiKeyId,
    "Eneo · Recorded",
    "managed_integration",
  );
  channelId = attached.id;
  await recordBinding({
    apiKeyId,
    targetType: "eneo",
    connectionId,
    targetRef: "sp1",
    toolServerUrls: [],
    modelCreated: false,
    targetMeta: {
      spaceId: "sp1",
      spaceName: "Recorded",
      assistantId: "as1",
      assistantName: "Filhanteraren",
      eneoServerIds: ["e1"],
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extra-attachments sweep + acknowledge", () => {
  it("raises extra_attachments as a discovered row, adoption settles it durably", async () => {
    stubEneo({ foreignHasServer: true });

    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("extra_attachments");
    expect(checked.sweep).toEqual({ sweptSpaces: 1, truncated: false });

    // The finding lands as a discovered row on the channel's reach list, and
    // the verdict persists on the binding for cache-served renders.
    const rows = await listEnablements(channelId);
    const found = rows.find((row) => row.origin === "discovered");
    expect(found).toMatchObject({ kind: "space", targetRef: "sp2", name: "Ekonomi" });
    expect((await findBindingForGrant(apiKeyId))?.upstreamState).toBe("extra_attachments");

    const acked = await acknowledgeServiceChannelReachCommand(admin(), SLUG, {
      apiKeyId,
      refIds: [found!.id],
    });
    expect(acked.state).toBe("ok");

    // The next sweep re-finds sp2, but adopted reach is recorded reach: the
    // state stays ok and the row keeps its approval.
    const rechecked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(rechecked.state).toBe("ok");
    const after = await listEnablements(channelId);
    expect(after.find((row) => row.targetRef === "sp2")).toMatchObject({
      origin: "adopted",
      wired: true,
    });

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.service.acknowledge_channel_reach"));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.params).toMatchObject({ apiKeyId, refIds: [found!.id] });
  });

  it("a clean sweep stays ok and still reports how far it looked", async () => {
    stubEneo({ foreignHasServer: false });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("ok");
    expect(checked.sweep).toEqual({ sweptSpaces: 1, truncated: false });
    expect(await listEnablements(channelId)).toEqual([]);
  });

  it("a stale discovery drops off the list once the attachment is gone upstream", async () => {
    stubEneo({ foreignHasServer: true });
    await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect((await listEnablements(channelId)).map((row) => row.targetRef)).toEqual(["sp2"]);

    stubEneo({ foreignHasServer: false });
    const rechecked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(rechecked.state).toBe("ok");
    expect(await listEnablements(channelId)).toEqual([]);
  });

  it("flags a copied server entry on the channel's runtime URL", async () => {
    stubEneo({ withCopy: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("extra_attachments");
    const rows = await listEnablements(channelId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "server_duplicate",
      targetRef: "e9",
      name: "Kopia",
      origin: "discovered",
    });
  });

  it("a space-level toggle-off reads tools_detached, named after the space", async () => {
    stubEneo({ spaceDetached: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("tools_detached");
    expect(checked.detail).toBe("Recorded");
  });

  it("an assistant-level toggle-off reads tools_detached, named after the assistant", async () => {
    // The server stays registered and the space wiring is intact — only the
    // recorded assistant lost it. Existence checks alone would read green.
    stubEneo({ assistantDetached: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("tools_detached");
    expect(checked.detail).toBe("Filhanteraren");
  });

  it("a forced probe-only refresh clears a stale fault without running the sweep", async () => {
    // The post-remedy path: a re-sync reattached the wiring; the stored fault
    // must clear immediately, and the cheap refresh must not pay for a
    // destination enumeration.
    stubEneo({ assistantDetached: true });
    await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect((await findBindingForGrant(apiKeyId))?.upstreamState).toBe("tools_detached");

    const fn = stubEneo();
    const binding = (await findBindingForGrant(apiKeyId))!;
    const refreshed = await resolveChannelUpstream(admin(), binding, {
      force: true,
      sweep: false,
    });
    expect(refreshed.state).toBe("ok");
    expect((await findBindingForGrant(apiKeyId))?.upstreamState).toBe("ok");
    // No sweep: the sparse spaces list is only ever read by the enumeration.
    const sweptListCalls = fn.mock.calls.filter(([url]) =>
      new URL(url as string).pathname.endsWith("/api/v1/spaces/"),
    );
    expect(sweptListCalls).toHaveLength(0);
  });

  it("rejects acknowledging refs the sweep never reported", async () => {
    stubEneo({ foreignHasServer: true });
    await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    await expect(
      acknowledgeServiceChannelReachCommand(admin(), SLUG, {
        apiKeyId,
        refIds: ["00000000-0000-4000-8000-000000000000"],
      }),
    ).rejects.toThrow(/Not a discovered attachment/);
  });
});

describe("personal chat reach", () => {
  /** Re-record the channel as a personal-chat publication (no space, no assistant). */
  async function recordPersonalChat() {
    await recordBinding({
      apiKeyId,
      targetType: "eneo",
      connectionId,
      targetRef: "personal_default_assistant",
      toolServerUrls: [],
      modelCreated: false,
      targetMeta: { eneoServerIds: ["e1"], personalChat: { enabledByDefault: true } },
    });
    await upsertEnablement({
      channelId,
      kind: "personal_chat",
      targetRef: "personal_default_assistant",
      created: false,
      wired: true,
    });
  }

  it("reads ok while the switch is on and our server is allowlisted", async () => {
    await recordPersonalChat();
    // The stub wires e1 to sp1 by default; for a personal-chat-only channel
    // that would be a genuine discovery, so detach it here.
    stubEneo({ policy: { enabled: true, listsOurs: true }, spaceDetached: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("ok");
    const row = (await listEnablements(channelId)).find((r) => r.kind === "personal_chat");
    expect(row?.wired).toBe(true);
  });

  it("reads surface_disabled — not a fault — while the tenant's switch is off", async () => {
    await recordPersonalChat();
    stubEneo({ policy: { enabled: false, listsOurs: false }, spaceDetached: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("surface_disabled");
    const row = (await listEnablements(channelId)).find((r) => r.kind === "personal_chat");
    expect(row?.wired).toBe(false);
    expect((await findBindingForGrant(apiKeyId))?.upstreamState).toBe("surface_disabled");
  });

  it("reads tools_detached when the switch is on but an admin removed our server", async () => {
    await recordPersonalChat();
    stubEneo({ policy: { enabled: true, listsOurs: false }, spaceDetached: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("tools_detached");
    expect(checked.detail).toBe("personal chat");
  });

  it("reads surface_missing on an Eneo without the governance policy", async () => {
    await recordPersonalChat();
    stubEneo({ noGovernance: true });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("surface_missing");
  });

  it("discovers a personal chat an Eneo admin enabled by hand on a space publication", async () => {
    // The channel was published to sp1/as1 only; somebody allowlisted e1 in
    // the personal assistant. One extra read, one discovered row, adoptable.
    stubEneo({ policy: { enabled: true, listsOurs: true } });
    const checked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(checked.state).toBe("extra_attachments");
    const found = (await listEnablements(channelId)).find((r) => r.origin === "discovered");
    expect(found).toMatchObject({ kind: "personal_chat", targetRef: "personal_default_assistant" });

    const acked = await acknowledgeServiceChannelReachCommand(admin(), SLUG, {
      apiKeyId,
      refIds: [found!.id],
    });
    expect(acked.state).toBe("ok");
    const rechecked = await checkServiceChannelUpstreamCommand(admin(), SLUG, apiKeyId);
    expect(rechecked.state).toBe("ok");
    expect(
      (await listEnablements(channelId)).find((r) => r.kind === "personal_chat"),
    ).toMatchObject({ origin: "adopted", wired: true });
  });
});
