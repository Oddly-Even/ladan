import type { AuthzContext } from "@/lib/auth/authz-context";
import { createEneoClient } from "@/lib/eneo/client";
import { getConnectionPublic, loadConnectionSecret } from "@/lib/eneo/connection";
import type {
  ServiceAccessBoundaryGuidance,
  ServiceIntegrationAdapter,
  ServiceLaunchTarget,
} from "@/lib/integrations/service-adapter";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { guardProbe, isNotFound } from "@/lib/integrations/probe-errors";
import { findChannelForGrant } from "@/lib/runtime/resolve";
import { listEnablements } from "@/lib/services/channel-enablements";
import { classifyExtraAttachments, EXTRA_SWEEP_SPACE_CAP } from "./extra-attachments";

function isEneoTarget(
  target: ProvisionGrantTarget,
): target is Extract<ProvisionGrantTarget, { type: "eneo" }> {
  return target.type === "eneo";
}

async function clientFor(authz: AuthzContext, connectionId: string) {
  authz.require("manage", "McpServer");
  const secret = await loadConnectionSecret(connectionId);
  if (!secret) throw new Error(`eneo_connection ${connectionId} not found`);
  return createEneoClient(secret);
}

export const eneoServiceAdapter: ServiceIntegrationAdapter = {
  userSurface: "required-unless-overridden",
  // Static bearer for api_key endpoints; per-user SSO (ID-JAG broker) for
  // enterprise_oauth endpoints.
  endpointAuthModes: ["api_key", "enterprise_oauth"],

  async discoverDestinations(authz, connectionId) {
    const spaces = await (await clientFor(authz, connectionId)).listSpaces();
    return spaces.map((space) => ({
      id: space.id,
      name: typeof space.name === "string" ? space.name : space.id,
    }));
  },

  async discoverUserSurfaces(authz, connectionId, destinationId) {
    const space = await (await clientFor(authz, connectionId)).getSpace(destinationId);
    const assistants = new Map<string, string>();
    if (space.default_assistant?.id) {
      assistants.set(
        space.default_assistant.id,
        space.default_assistant.name ?? space.default_assistant.id,
      );
    }
    for (const assistant of space.applications?.assistants?.items ?? []) {
      if (assistant.id) {
        assistants.set(assistant.id, assistant.name ?? assistant.id);
      }
    }
    return [...assistants.entries()].map(([id, name]) => ({ id, name }));
  },

  /**
   * The delivery path has to hold at every level, and each break fails
   * differently: every enabled space exists, Ladan's servers are still
   * registered at the tenant root, each space's WIRING still carries them,
   * each enabled assistant still exists, and each assistant's wiring still
   * carries them. The wiring checks matter because Eneo's per-space and
   * per-assistant toggles detach the server without deleting anything —
   * existence checks alone read green while no user can reach the tools.
   *
   * The reach list is walked row by row, and every row gets a wiring verdict
   * (`rowWiring`) so the operator surface shows WHERE the path broke, not just
   * that it broke. The channel verdict is the worst finding across `ladan`
   * rows; `discovered`/`adopted` rows only update their own flag — a removed
   * side-attachment is news, not a fault.
   */
  probeProvisionedTarget(authz, binding) {
    return guardProbe(async () => {
      const meta = binding.targetMeta;
      const client = await clientFor(authz, binding.connectionId);
      const channel = await findChannelForGrant(binding.apiKeyId);
      const rows = channel ? await listEnablements(channel.channelId) : [];
      // Legacy bindings recorded before the reach list existed fall back to
      // the binding meta's single space + assistant pair.
      const spaceRows = rows.filter((row) => row.kind === "space");
      const assistantRows = rows.filter((row) => row.kind === "assistant");

      // The servers Ladan registered, by id. Gone ⇒ somebody removed the MCP
      // server on the Eneo side; the spaces are fine and a re-sync reattaches.
      const expected = meta?.eneoServerIds ?? [];
      if (expected.length > 0) {
        const present = new Set((await client.listMcpServers()).map((server) => server.id));
        const missing = expected.filter((id) => !present.has(id));
        if (missing.length === expected.length) {
          return { state: "tools_detached", detail: null };
        }
        if (missing.length > 0) {
          return { state: "tools_detached", detail: `${missing.length}/${expected.length}` };
        }
      }

      const rowWiring: { id: string; wired: boolean }[] = [];
      let fault: {
        state: "target_missing" | "tools_detached" | "surface_missing";
        detail: string | null;
      } | null = null;

      const spaceTargets =
        spaceRows.length > 0
          ? spaceRows.map((row) => ({ row, ref: row.targetRef, name: row.name }))
          : [{ row: null, ref: meta?.spaceId ?? binding.targetRef, name: meta?.spaceName ?? null }];
      for (const target of spaceTargets) {
        let wired = false;
        try {
          const space = await client.getSpace(target.ref);
          const inSpace = new Set((space.mcp_servers ?? []).map((server) => server.id));
          wired = expected.length > 0 && expected.every((id) => inSpace.has(id));
          if (!wired && target.row?.origin !== "discovered" && target.row?.origin !== "adopted") {
            fault ??= {
              state: "tools_detached",
              detail: (typeof space.name === "string" ? space.name : null) ?? target.name,
            };
          }
        } catch (err) {
          if (!isNotFound(err)) throw err;
          if (target.row?.origin === "discovered" || target.row?.origin === "adopted") {
            wired = false;
          } else {
            fault ??= { state: "target_missing", detail: target.name ?? target.ref };
          }
        }
        if (target.row) rowWiring.push({ id: target.row.id, wired });
      }

      const assistantTargets =
        assistantRows.length > 0
          ? assistantRows.map((row) => ({ row, ref: row.targetRef, name: row.name }))
          : meta?.assistantId
            ? [{ row: null, ref: meta.assistantId, name: meta.assistantName ?? null }]
            : [];
      for (const target of assistantTargets) {
        let wired = false;
        try {
          const assistant = await client.getAssistant(target.ref);
          const onAssistant = new Set((assistant.mcp_servers ?? []).map((server) => server.id));
          wired = expected.length > 0 && expected.every((id) => onAssistant.has(id));
          if (!wired && target.row?.origin !== "discovered" && target.row?.origin !== "adopted") {
            fault ??= {
              state: "tools_detached",
              detail: (typeof assistant.name === "string" ? assistant.name : null) ?? target.name,
            };
          }
        } catch (err) {
          if (!isNotFound(err)) throw err;
          if (target.row?.origin === "discovered" || target.row?.origin === "adopted") {
            wired = false;
          } else {
            fault ??= { state: "surface_missing", detail: target.name ?? target.ref };
          }
        }
        if (target.row) rowWiring.push({ id: target.row.id, wired });
      }

      if (fault) return { ...fault, rowWiring };
      return { state: "ok", detail: null, rowWiring };
    });
  },

  /**
   * The inverse sweep. `GET /spaces` (sparse, member-scoped) drives which
   * spaces get read in full — the sweep sees exactly what the connection's
   * credential can see, and reports how far it looked (`sweptSpaces`,
   * `truncated`) so a clean result never overclaims. Best-effort by contract:
   * any failure returns null and the caller keeps the stored answer.
   */
  async probeExtraAttachments(authz, binding, recordedSpaceRefs) {
    try {
      const meta = binding.targetMeta;
      const ourServerIds = meta?.eneoServerIds ?? [];
      if (ourServerIds.length === 0) return null;

      const client = await clientFor(authz, binding.connectionId);
      // The binding's own recorded space is ALWAYS expected reach, even for a
      // legacy binding whose reach list has no ladan rows yet — without it the
      // sweep would flag the channel's primary destination as a discovery.
      const recorded = new Set([...recordedSpaceRefs, meta?.spaceId ?? binding.targetRef]);

      const [servers, sparseSpaces] = await Promise.all([
        client.listMcpServers(),
        client.listSpaces(),
      ]);
      const foreign = sparseSpaces.filter((space) => !recorded.has(space.id));
      const capped = foreign.slice(0, EXTRA_SWEEP_SPACE_CAP);
      // A space we can list but not read (membership changed mid-sweep) drops
      // out instead of failing the whole sweep; sweptSpaces counts real reads.
      const spaces = (
        await Promise.all(capped.map((space) => client.getSpace(space.id).catch(() => null)))
      ).filter((space): space is NonNullable<typeof space> => space !== null);

      const candidates = classifyExtraAttachments({
        ourServerIds,
        servers,
        recordedSpaceRefs: recorded,
        spaces,
      });
      return {
        candidates,
        stats: {
          sweptSpaces: spaces.length,
          truncated: foreign.length > capped.length || spaces.length < capped.length,
        },
      };
    } catch {
      return null;
    }
  },

  async resolveLaunchTarget(target): Promise<ServiceLaunchTarget | null> {
    // `target` is persisted JSON crossing schema versions — a legacy row may
    // lack `space` entirely, so degrade to "no launch action" over crashing.
    if (!isEneoTarget(target) || target.space?.mode !== "existing") return null;
    const connection = await getConnectionPublic(target.connectionId);
    if (!connection) return null;
    const origin = connection.baseUrl.replace(/\/api\/v\d+\/?$/, "").replace(/\/$/, "");
    if (target.assistant?.mode === "existing") {
      return {
        kind: "test",
        href: `${origin}/spaces/${target.space.spaceId}/chat/?type=assistant&id=${target.assistant.assistantId}&tab=chat`,
      };
    }
    return { kind: "open-space", href: `${origin}/spaces/${target.space.spaceId}` };
  },

  accessBoundaryGuidance(target): ServiceAccessBoundaryGuidance | null {
    if (!isEneoTarget(target)) return null;
    return {
      kind: "external-membership",
      messageKey: "Services.builder.destination.accessBoundary",
    };
  },
};
