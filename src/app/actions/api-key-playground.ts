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
import { listCollections } from "@/lib/providers/collections";
import { describeScope } from "@/lib/mcp/tools/describe-scope";
import { buildLaunchKit, type LaunchKit } from "@/lib/mcp/launch-kit";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import { isSystemEndpoint, listMcpServers } from "@/lib/mcp/mcp-servers";
import { getSystemMount } from "@/lib/mcp/system-mounts";
import { toolsForMcpServer } from "@/lib/mcp/tool-registry";
import { toolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import { operatorToolDescription } from "@/lib/mcp/i18n/tool-descriptions";
import { buildAssistantSteeringPrompt } from "@/lib/mcp/steering-prompt";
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
 * The tools a grant actually exposes, grouped by the endpoint it reaches.
 * Every `api_key`-mode data endpoint accepts the grant; per endpoint, the tool
 * list is the collection-clamped materialization
 * (`toolsForMcpServer({ collectionCeiling })`) minus any kind the grant's
 * capability ceiling drops — mirroring `server.ts`. Endpoints whose surface
 * clamps to zero tools are dropped (a ceilinged grant "reaches" them but sees
 * nothing there).
 */
export async function apiKeyEffectiveToolsAction(
  apiKeyId: string,
): Promise<GrantEffectiveEndpoint[]> {
  await requireCan("manage", "ApiKey");

  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) return [];
  const ceiling = await resolveApiKeyCeiling(apiKeyId);

  // Exclude system endpoints (legacy rows) — infrastructure, not the grant's
  // own data endpoints. The management control plane is a code-registered
  // system mount now (no row); a `management`-carrying grant gets it appended
  // below, mirroring `resolveGrantConnections` on the grant detail page.
  const reachable = (await listMcpServers()).filter(
    (s) => s.authMode === "api_key" && !isSystemEndpoint(s),
  );

  const locale = (await getLocale()) as AppLocale;
  const baseUrl = loadConfig().PUBLIC_BASE_URL;

  const out: GrantEffectiveEndpoint[] = [];
  const managementMount =
    (ceiling.capabilities?.includes("management") ?? false) ? getSystemMount("management") : null;
  if (managementMount) {
    const ctx: ToolContext = {
      mcpServerId: managementMount.surfaceId,
      mcpServerSlug: managementMount.slug,
      publicBaseUrl: baseUrl,
      caller: null,
      actor: null,
      supportsElicitation: false,
      locale,
    };
    const tools = await managementMount.resolveTools(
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
        description: operatorToolDescription(t.kind ?? "", locale) ?? t.description,
        kind: t.kind ?? null,
      }));
    if (effective.length > 0) {
      out.push({ slug: managementMount.slug, name: managementMount.name, tools: effective });
    }
  }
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
      { collectionCeiling: ceiling.collectionIds },
    );
    const effective = tools
      .filter((t) => toolKindAllowedByCapabilities(t.kind ?? "", ceiling.capabilities))
      .map((t) => ({
        name: t.name,
        title: t.title,
        // Operator-facing localized blurb for the UI, falling back to the
        // wire description (the LLM prompt) for kinds without one. The wire
        // path keeps the engineered English `description` untouched.
        description: operatorToolDescription(t.kind ?? "", locale) ?? t.description,
        kind: t.kind ?? null,
      }));
    if (effective.length > 0) {
      out.push({ slug: server.slug, name: server.name, tools: effective });
    }
  }
  return out;
}

/**
 * The assistant steering prompt for a grant: a copy-paste system prompt that
 * tells a host LLM to USE this grant's tools instead of answering from memory,
 * with the modular add-ons (files, ask_user, discovery, …) selected from the
 * grant's effective tool kinds. Same prompt the wire emits as the MCP
 * `instructions` field (`src/lib/mcp/server.ts`) — surfaced here for hosts (like
 * Eneo) whose API can't be configured programmatically. Operator-gated on
 * `manage ApiKey`; read-only, no audit.
 */
export async function apiKeySteeringPromptAction(apiKeyId: string): Promise<string> {
  const endpoints = await apiKeyEffectiveToolsAction(apiKeyId);
  const toolKinds = endpoints.flatMap((e) => e.tools.map((t) => t.kind ?? "")).filter(Boolean);
  // Exposure is a connect-time URL choice (`?tools=`), not a grant property, so
  // the copy-paste prompt can't know it — omit the discovery add-on here; hosts
  // that connect at `?tools=discovery` get it via the wire `instructions`.
  return buildAssistantSteeringPrompt({ toolKinds });
}

/**
 * The grant's launch kit: the human-facing adoption artifacts (intranet
 * one-pager + announcement banner) generated from the grant's reachable
 * knowledge spaces — the same per-space records the `describe_scope` tool
 * serves the LLM, rendered in the org's language. `null` when the grant
 * reaches no collections (nothing to announce). Operator-gated on
 * `manage ApiKey`; read-only, no audit.
 */
export async function apiKeyLaunchKitAction(apiKeyId: string): Promise<LaunchKit | null> {
  await requireCan("manage", "ApiKey");

  const ceiling = await resolveApiKeyCeiling(apiKeyId);
  const collectionIds =
    ceiling.collectionIds ?? (await listCollections()).map((collection) => collection.id);
  if (collectionIds.length === 0) return null;

  const [spaces, org] = await Promise.all([describeScope(collectionIds), resolveOrgContext()]);
  if (spaces.length === 0) return null;
  return buildLaunchKit({
    spaces,
    organizationName: org.organizationName,
    language: org.language,
  });
}
