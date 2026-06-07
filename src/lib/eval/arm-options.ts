/**
 * Options for the eval arm builder. The launch dialog lets an operator pick an
 * arm *source* — a real grant (api_key) or a raw endpoint (mcp_server) — and then
 * a tool from the surface that source actually exposes. To avoid offering tools a
 * grant can't reach, we materialize each endpoint's tool configs (the same way
 * the live MCP surface does) and capability-gate them per grant — mirroring
 * `resolve-arm.ts` but for the whole reachable matrix, returned read-only.
 */
import { listApiKeys } from "@/lib/auth/api-keys";
import { isSystemEndpoint, listMcpServers, type McpServerPublic } from "@/lib/mcp/mcp-servers";
import { materializeServerToolConfigs } from "@/lib/mcp/templates/materialize";
import { materializeUniversalServerToolConfigs } from "@/lib/mcp/templates/universal";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import type { EvalToolKind } from "./types";

const EVAL_TOOLS: EvalToolKind[] = [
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
  /** The grant's collection ceiling (empty ⇒ unrestricted/all). */
  collectionIds: string[];
  /** Endpoints this grant can reach, each with the tools it's allowed to drive. */
  endpoints: EvalEndpointOption[];
};

/** A grant offered in the set-creation "test a grant" picker (eval-capable only). */
export type EvalSetGrantOption = { id: string; name: string; collectionIds: string[] };

export type EvalArmOptions = {
  grants: EvalGrantOption[];
  endpoints: EvalEndpointOption[];
};

/** The eval-relevant tools an endpoint materializes (deduped, ordered). */
async function endpointEvalTools(server: McpServerPublic): Promise<EvalToolKind[]> {
  const configs =
    server.kind === "universal" && server.embeddingModelId
      ? await materializeUniversalServerToolConfigs(server.embeddingModelId)
      : await materializeServerToolConfigs({
          id: server.id,
          templateId: server.templateId ?? "",
          parameterValues: server.parameterValues ?? {},
          toolOverrides: server.toolOverrides ?? null,
        });
  const present = new Set(configs.map((c) => c.kind));
  return EVAL_TOOLS.filter((t) => present.has(t));
}

export async function listEvalArmOptions(): Promise<EvalArmOptions> {
  const [servers, grants] = await Promise.all([listMcpServers(), listApiKeys()]);

  // Data endpoints only (skip the code-seeded management/grounding infra), and
  // only those that materialize at least one eval-relevant tool.
  const dataServers = servers.filter((s) => !isSystemEndpoint(s));
  const toolsByServer = new Map<string, EvalToolKind[]>();
  await Promise.all(
    dataServers.map(async (s) => toolsByServer.set(s.id, await endpointEvalTools(s))),
  );

  const endpoints: EvalEndpointOption[] = dataServers
    .map((s) => ({ id: s.id, name: s.name, slug: s.slug, tools: toolsByServer.get(s.id) ?? [] }))
    .filter((e) => e.tools.length > 0);

  const grantOptions: EvalGrantOption[] = grants
    // Skip revoked keys and provisioning keys (no /mcp access — they can't answer).
    .filter((g) => !g.revokedAt && !g.provisioning)
    .map((g) => {
      const reachable =
        g.scopeKind === "all" ? endpoints : endpoints.filter((e) => g.mcpServerIds.includes(e.id));
      const gated = reachable
        .map((e) => ({
          ...e,
          tools: e.tools.filter((t) => toolKindAllowedByCapabilities(t, g.capabilities)),
        }))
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
 * and drops noise (provisioning keys, keys with no retrieval access).
 */
export async function listEvalSetGrantOptions(): Promise<EvalSetGrantOption[]> {
  const { grants } = await listEvalArmOptions();
  return grants.map((g) => ({ id: g.id, name: g.name, collectionIds: g.collectionIds }));
}
