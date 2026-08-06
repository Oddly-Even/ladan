/**
 * Options for the eval arm builder. The launch dialog lets an operator pick an
 * arm *source* — a real grant (api_key) or a raw endpoint (mcp_server) — and then
 * a tool from the surface that source actually exposes. To avoid offering tools a
 * grant can't reach, we materialize each endpoint's tool configs (the same way
 * the live MCP surface does), capability-gate them per grant, and drop
 * (grant, endpoint) pairs whose collections don't overlap the grant's ceiling
 * (a run there would only fail at resolve). Connection-callback grants (the
 * OpenWebUI pairing bearer) are infrastructure, not integrations — excluded.
 */
import { isNotNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { openwebuiConnection } from "@/lib/db/schema";
import { listApiKeys } from "@/lib/auth/api-keys";
import { isSystemEndpoint, listMcpServers, type McpServerPublic } from "@/lib/mcp/mcp-servers";
import { materializeServerToolConfigs } from "@/lib/mcp/templates/materialize";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import type { EvalToolKind } from "./types";

/** The directly-drivable tools (assistant_chat is offered separately, per grant). */
const EVAL_TOOLS: Exclude<EvalToolKind, "assistant_chat">[] = [
  "search_knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
];

export type EvalEndpointOption = {
  id: string;
  name: string;
  slug: string;
  /** Eval-relevant tools the endpoint materializes (before any grant gating). */
  tools: EvalToolKind[];
};

export type EvalGrantOption = {
  id: string;
  name: string;
  /** The grant's collection ceiling. `null` ⇒ unrestricted; `[]` ⇒ nothing. */
  collectionIds: string[] | null;
  /** Endpoints this grant can reach, each with the tools it's allowed to drive. */
  endpoints: EvalEndpointOption[];
};

/** A grant offered in the set-creation "test a grant" picker (eval-capable only). */
export type EvalSetGrantOption = {
  id: string;
  name: string;
  /** The grant's collection ceiling. `null` ⇒ unrestricted; `[]` ⇒ nothing. */
  collectionIds: string[] | null;
  /** Owning service when the grant is a service channel — the default choice. */
  service: { id: string; slug: string; name: string } | null;
};

export type EvalArmOptions = {
  grants: EvalGrantOption[];
  endpoints: EvalEndpointOption[];
};

/** The eval-relevant tools an endpoint materializes, plus its collection scope. */
async function endpointEvalSurface(
  server: McpServerPublic,
): Promise<{ tools: EvalToolKind[]; collectionIds: string[] }> {
  const configs = await materializeServerToolConfigs({
    id: server.id,
    templateId: server.templateId,
    parameterValues: server.parameterValues ?? {},
    toolOverrides: server.toolOverrides ?? null,
  });
  const present = new Set(configs.map((c) => c.kind));
  const collectionIds = new Set<string>();
  for (const mc of configs) {
    const ids = (mc as { config?: { collectionIds?: string[] } }).config?.collectionIds;
    for (const id of ids ?? []) collectionIds.add(id);
  }
  return { tools: EVAL_TOOLS.filter((t) => present.has(t)), collectionIds: [...collectionIds] };
}

/**
 * Grants that exist as connection plumbing rather than as integrations — the
 * OpenWebUI pairing's callback bearer. It has no collection ceiling (it must
 * serve every provisioned model), so offering it would flood the picker with
 * one option per endpoint, and evaluating it answers no operator question.
 */
async function connectionCallbackGrantIds(): Promise<Set<string>> {
  const rows = await db
    .select({ id: openwebuiConnection.callbackApiKeyId })
    .from(openwebuiConnection)
    .where(isNotNull(openwebuiConnection.callbackApiKeyId));
  return new Set(rows.map((r) => r.id!));
}

export async function listEvalArmOptions(): Promise<EvalArmOptions> {
  const [servers, grants, callbackGrantIds] = await Promise.all([
    listMcpServers(),
    listApiKeys(),
    connectionCallbackGrantIds(),
  ]);

  // Data endpoints only (skip the code-seeded management/grounding infra), and
  // only those that materialize at least one eval-relevant tool.
  const dataServers = servers.filter((s) => !isSystemEndpoint(s));
  const surfaceByServer = new Map<string, { tools: EvalToolKind[]; collectionIds: string[] }>();
  await Promise.all(
    dataServers.map(async (s) => surfaceByServer.set(s.id, await endpointEvalSurface(s))),
  );

  const endpoints: EvalEndpointOption[] = dataServers
    .map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      tools: surfaceByServer.get(s.id)?.tools ?? [],
    }))
    .filter((e) => e.tools.length > 0);

  const grantOptions: EvalGrantOption[] = grants
    // Skip revoked keys, keys without the MCP surface (they can't answer), and
    // connection-callback plumbing grants.
    .filter((g) => !g.revokedAt && g.surfaces.includes("mcp") && !callbackGrantIds.has(g.id))
    .map((g) => {
      const gated = endpoints
        // Only endpoints whose collections overlap the grant's ceiling — a run
        // elsewhere would only fail at resolve ("no collections in scope"). A
        // null ceiling is unrestricted; an endpoint with no collection-carrying
        // configs can't be judged, so it stays.
        .filter((e) => {
          const ceiling = g.collectionIds;
          if (ceiling === null) return true;
          const endpointCollections = surfaceByServer.get(e.id)?.collectionIds ?? [];
          if (endpointCollections.length === 0) return true;
          return endpointCollections.some((id) => ceiling.includes(id));
        })
        .map((e) => {
          const tools: EvalToolKind[] = e.tools.filter((t) =>
            toolKindAllowedByCapabilities(t, g.capabilities),
          );
          // Any endpoint the grant can drive a retrieval tool on can also host
          // an assistant (host-LLM) arm — it needs no materialized config of
          // its own, just the grant's tool surface. Grant sources only: the
          // steering prompt under test is per-grant.
          if (tools.length > 0) tools.push("assistant_chat");
          return { ...e, tools };
        })
        .filter((e) => e.tools.length > 0);
      return { id: g.id, name: g.name, collectionIds: g.collectionIds, endpoints: gated };
    })
    .filter((g) => g.endpoints.length > 0);

  return { grants: grantOptions, endpoints };
}

/**
 * Grants for the set-creation "test a grant" picker — exactly the grants that can
 * actually be run as an eval arm (≥1 reachable endpoint exposing an eval tool, per
 * the grant's capabilities). This keeps the picker consistent with the run dialog
 * and drops noise (keys with no retrieval access).
 */
export async function listEvalSetGrantOptions(): Promise<EvalSetGrantOption[]> {
  const { grants } = await listEvalArmOptions();
  // Label service-backed grants by their service — the dialog offers those
  // first, so "evaluate the service" is the default mental model and the
  // channel grant + collections are derived rather than hand-picked.
  const serviceByGrant = await mapServicesByGrantIds(grants.map((g) => g.id));
  const options = grants.map((g) => {
    const owner = serviceByGrant.get(g.id);
    return {
      id: g.id,
      name: g.name,
      collectionIds: g.collectionIds,
      service: owner ? { id: owner.id, slug: owner.slug, name: owner.name } : null,
    };
  });
  return [...options.filter((o) => o.service), ...options.filter((o) => !o.service)];
}
