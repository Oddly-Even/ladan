import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import type { Metadata } from "next";

import { KeyRound } from "lucide-react";

import { PageHeader } from "@/components/ui/page-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { requireCan } from "@/lib/auth/authz";
import {
  loadApiKeyWithScope,
  listApiKeyGroupLabels,
  listApiKeyTagOptions,
} from "@/lib/auth/api-keys";
import { isSystemEndpoint, listMcpServers } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { loadConfig } from "@/lib/config";
import {
  apiKeyEffectiveToolsAction,
  apiKeySteeringPromptAction,
} from "@/app/actions/api-key-playground";
import { ApiKeyConnectPanel } from "./_components/api-key-connect-panel";
import { ApiKeySteeringPromptPanel } from "./_components/api-key-steering-prompt-panel";
import { ApiKeyEffectiveToolsPanel } from "./_components/api-key-effective-tools-panel";
import { ApiKeyPlaygroundPanel } from "./_components/api-key-playground-panel";
import { ApiKeyDetailEditor } from "./_components/api-key-detail-editor";
import { ApiKeyGroupingCard } from "./_components/api-key-grouping-card";
import { ApiKeyNameEditor } from "./_components/api-key-name-editor";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const key = await loadApiKeyWithScope(id);
  const t = await getTranslations("ApiKeys.page");
  return { title: key ? `${key.name} · ${t("title")}` : t("title") };
}

export default async function ApiKeyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireCan("manage", "ApiKey");
  const { id } = await params;
  const [key, servers, collections, completionModelRows, tagOptions, groupLabels] =
    await Promise.all([
      loadApiKeyWithScope(id),
      listMcpServers(),
      listCollections(),
      listCompletionModels(),
      listApiKeyTagOptions(),
      listApiKeyGroupLabels(),
    ]);
  if (!key) notFound();
  const effectiveEndpoints = await apiKeyEffectiveToolsAction(id);
  const steeringPrompt = await apiKeySteeringPromptAction(id);
  const t = await getTranslations("ApiKeys.detail");
  const tList = await getTranslations("ApiKeys.list");
  const tScope = await getTranslations("ApiKeys.scope");
  const fmt = await getFormatter();

  // System endpoints (management, grounding) are deployment infrastructure, not
  // a grant's data endpoints — keep them out of every reachable-endpoint list.
  const apiKeyServers = servers
    .filter((s) => s.authMode === "api_key" && !isSystemEndpoint(s))
    .map((s) => ({ id: s.id, slug: s.slug, name: s.name }));
  const collectionOptions = collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name }));

  // Endpoints this grant can reach: every api_key-mode endpoint for a global grant,
  // else just the ones it's restricted to. All are api_key-mode, so each also
  // projects an OpenAPI tool-server URL. Base URL matches the server detail page.
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const reachableServers =
    key.scopeKind === "all"
      ? apiKeyServers
      : apiKeyServers.filter((s) => key.mcpServerIds.includes(s.id));
  const completionModels = completionModelRows.map((m) => ({ id: m.id, name: m.name }));
  const playgroundEndpoints = reachableServers.map((s) => ({ slug: s.slug, name: s.name }));
  const connectEndpoints = reachableServers.map((s) => ({
    slug: s.slug,
    name: s.name,
    mcpUrl: `${baseUrl}/mcp/${s.slug}`,
    openApiUrl: `${baseUrl}/mcp/${s.slug}/openapi.json`,
  }));

  return (
    <div>
      <PageHeader
        backHref="/api-keys"
        backLabel={t("backLabel")}
        title={<ApiKeyNameEditor apiKeyId={key.id} name={key.name} />}
        media={
          <Avatar size="lg" className="rounded-md">
            <AvatarFallback className="bg-brand-muted text-foreground rounded-md">
              <KeyRound className="size-5" strokeWidth={1.75} aria-hidden />
            </AvatarFallback>
          </Avatar>
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
            <span>{tList("preview", { token: key.tokenPreview })}</span>
            <span aria-hidden>·</span>
            <Badge variant="soft" className="font-mono text-[11px]">
              {key.scopeKind === "all"
                ? tList("scopeAll")
                : tList("scopeRestrictedCount", { count: key.mcpServerIds.length })}
            </Badge>
            {key.capabilities !== null ? (
              <Badge variant="soft" className="font-mono text-[11px]">
                {tScope("capabilitiesCount", { count: key.capabilities.length })}
              </Badge>
            ) : null}
            {key.collectionIds.length > 0 ? (
              <Badge variant="soft" className="font-mono text-[11px]">
                {tScope("collectionsCount", { count: key.collectionIds.length })}
              </Badge>
            ) : null}
            {key.apiAccess ? (
              <Badge variant="soft" className="font-mono text-[11px]">
                {tList("scopeApi")}
              </Badge>
            ) : null}
            {key.revokedAt ? (
              <>
                <span aria-hidden>·</span>
                <Badge variant="outline" className="font-mono text-[11px]">
                  {tList("revoked")}
                </Badge>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <span>
              {key.lastUsedAt
                ? tList("lastUsed", { date: fmt.relativeTime(key.lastUsedAt) })
                : tList("lastUsedNever")}
            </span>
          </span>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <ApiKeyConnectPanel
          apiKeyId={key.id}
          scopeKind={key.scopeKind}
          endpoints={connectEndpoints}
        />
        <ApiKeyGroupingCard
          apiKeyId={key.id}
          origin={key.origin}
          groupLabel={key.groupLabel}
          tags={key.tags.map((t) => t.label)}
          tagSuggestions={tagOptions.map((o) => o.label)}
          groupSuggestions={groupLabels}
          className="mt-5"
        />
      </div>

      <ApiKeySteeringPromptPanel prompt={steeringPrompt} />

      {/* Tools panel goes in the playground's left column when there's a
          playground (so file uploads sit in the right sidebar beside it), else
          stands alone full-width. */}
      <div className="mt-8">
        {playgroundEndpoints.length > 0 ? (
          <ApiKeyPlaygroundPanel
            apiKeyId={key.id}
            endpoints={playgroundEndpoints}
            completionModels={completionModels}
            toolsSlot={
              <ApiKeyEffectiveToolsPanel apiKeyId={key.id} endpoints={effectiveEndpoints} />
            }
          />
        ) : (
          <ApiKeyEffectiveToolsPanel apiKeyId={key.id} endpoints={effectiveEndpoints} />
        )}
      </div>

      <div className="mt-5">
        <ApiKeyDetailEditor
          apiKeyId={key.id}
          scopeKind={key.scopeKind}
          mcpServerIds={key.mcpServerIds}
          apiAccess={key.apiAccess}
          collectionIds={key.collectionIds}
          capabilities={key.capabilities}
          toolExposure={key.toolExposure}
          servers={apiKeyServers}
          collections={collectionOptions}
          revoked={key.revokedAt !== null}
        />
      </div>
    </div>
  );
}
