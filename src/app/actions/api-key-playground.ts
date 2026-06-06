"use server";

/**
 * Read-only actions backing the Access grant's "Effective tools" view: compute
 * exactly the tools a grant's bearer would see at each endpoint it reaches, with
 * its collection + capability ceiling applied — the same materialize + clamp +
 * capability-filter path the wire uses (`createMcpServerInstance`). Operator-gated
 * on `manage ApiKey`; no mutation, so no audit entry.
 */
import { getLocale } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadConfig } from "@/lib/config";
import { loadApiKeyWithScope, resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import { isSystemEndpoint, listMcpServers } from "@/lib/mcp/mcp-servers";
import { toolsForMcpServer } from "@/lib/mcp/tool-registry";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { AppLocale } from "@/i18n/routing";

export type GrantEffectiveTool = {
  name: string;
  title: string;
  description: string;
  kind: string | null;
};

export type GrantEffectiveEndpoint = {
  slug: string;
  name: string;
  tools: GrantEffectiveTool[];
};

/**
 * The tools a grant actually exposes, grouped by the endpoint it reaches. A
 * `scopeKind: "all"` grant reaches every `api_key`-mode endpoint; a restricted
 * grant reaches only its listed ones. Per endpoint, the tool list is the
 * collection-clamped materialization (`toolsForMcpServer({ collectionCeiling })`)
 * minus any kind the grant's capability ceiling drops — mirroring `server.ts`.
 */
export async function apiKeyEffectiveToolsAction(
  apiKeyId: string,
): Promise<GrantEffectiveEndpoint[]> {
  await requireCan("manage", "ApiKey");

  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return [];
  const ceiling = await resolveApiKeyCeiling(apiKeyId);

  // Exclude system endpoints (management, grounding) — infrastructure, not the
  // grant's own data endpoints. Mirrors the grant detail page's reachable list.
  const apiKeyServers = (await listMcpServers()).filter(
    (s) => s.authMode === "api_key" && !isSystemEndpoint(s),
  );
  const reachable =
    grant.scopeKind === "all"
      ? apiKeyServers
      : apiKeyServers.filter((s) => grant.mcpServerIds.includes(s.id));

  const locale = (await getLocale()) as AppLocale;
  const baseUrl = loadConfig().PUBLIC_BASE_URL;

  const out: GrantEffectiveEndpoint[] = [];
  for (const server of reachable) {
    const ctx: ToolContext = {
      mcpServerId: server.id,
      mcpServerSlug: server.slug,
      publicBaseUrl: baseUrl,
      caller: null,
      actor: null,
      supportsElicitation: false,
      locale,
    };
    const tools = await toolsForMcpServer(
      server.id,
      ctx,
      {},
      {
        collectionCeiling: ceiling.collectionIds,
      },
    );
    const effective = tools
      .filter((t) => toolKindAllowedByCapabilities(t.kind ?? "", ceiling.capabilities))
      .map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        kind: t.kind ?? null,
      }));
    out.push({ slug: server.slug, name: server.name, tools: effective });
  }
  return out;
}
