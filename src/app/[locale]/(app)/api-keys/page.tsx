import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewApiKeyDialog } from "./new-api-key-dialog";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ApiKeys.page");
  return { title: t("metaTitle") };
}

export default async function ApiKeysPage() {
  await requireCan("manage", "ApiKey");
  const t = await getTranslations("ApiKeys");
  const fmt = await getFormatter();
  const [keys, servers] = await Promise.all([listApiKeys(), listMcpServers()]);
  const apiKeyServers = servers
    .filter((s) => s.authMode === "api_key")
    .map((s) => ({ id: s.id, slug: s.slug, name: s.name }));

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={<NewApiKeyDialog servers={apiKeyServers} />}
      />

      {keys.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.subtitle")}
          primaryAction={<NewApiKeyDialog servers={apiKeyServers} />}
        />
      ) : (
        <div className="grid gap-3">
          {keys.map((k) => (
            <Link key={k.id} href={`/api-keys/${k.id}`} className="block">
              <Card interactive className="px-5 py-4">
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-foreground font-medium tracking-[-0.005em]">
                      {k.name}
                    </span>
                    <div className="flex items-center gap-2">
                      {k.revokedAt ? (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {t("list.revoked")}
                        </Badge>
                      ) : null}
                      <Badge variant="soft" className="font-mono text-[11px]">
                        {k.scopeKind === "all"
                          ? t("list.scopeAll")
                          : t("list.scopeRestrictedCount", { count: k.mcpServerIds.length })}
                      </Badge>
                      {k.apiAccess ? (
                        <Badge variant="soft" className="font-mono text-[11px]">
                          {t("list.scopeApi")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px]">
                    <span>{t("list.preview", { token: k.tokenPreview })}</span>
                    <span aria-hidden>·</span>
                    <span>
                      {t("list.created", {
                        date: fmt.dateTime(k.createdAt, { dateStyle: "short" }),
                      })}
                    </span>
                    <span aria-hidden>·</span>
                    <span>
                      {k.lastUsedAt
                        ? t("list.lastUsed", { date: fmt.relativeTime(k.lastUsedAt) })
                        : t("list.lastUsedNever")}
                    </span>
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
