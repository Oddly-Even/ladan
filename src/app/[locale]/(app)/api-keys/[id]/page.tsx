import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import type { Metadata } from "next";

import { KeyRound } from "lucide-react";

import { PageHeader } from "@/components/ui/page-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { requireCan } from "@/lib/auth/authz";
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { ApiKeyRevealBanner } from "./_components/api-key-reveal-banner";
import { ApiKeyDetailEditor } from "./_components/api-key-detail-editor";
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
  const [key, servers, collections] = await Promise.all([
    loadApiKeyWithScope(id),
    listMcpServers(),
    listCollections(),
  ]);
  if (!key) notFound();
  const t = await getTranslations("ApiKeys.detail");
  const tList = await getTranslations("ApiKeys.list");
  const tScope = await getTranslations("ApiKeys.scope");
  const fmt = await getFormatter();

  const apiKeyServers = servers
    .filter((s) => s.authMode === "api_key")
    .map((s) => ({ id: s.id, slug: s.slug, name: s.name }));
  const collectionOptions = collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name }));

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

      <ApiKeyRevealBanner apiKeyId={key.id} />

      <div className="mt-5">
        <ApiKeyDetailEditor
          apiKeyId={key.id}
          scopeKind={key.scopeKind}
          mcpServerIds={key.mcpServerIds}
          apiAccess={key.apiAccess}
          collectionIds={key.collectionIds}
          capabilities={key.capabilities}
          servers={apiKeyServers}
          collections={collectionOptions}
          revoked={key.revokedAt !== null}
        />
      </div>
    </div>
  );
}
