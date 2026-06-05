import type { Metadata } from "next";
import { KeyRound } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewApiKeyDialog } from "./new-api-key-dialog";
import { ApiKeysBrowser, type ApiKeyListRow } from "./_components/api-keys-browser";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("ApiKeys.page");
  return { title: t("metaTitle") };
}

export default async function ApiKeysPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCan("manage", "ApiKey");
  const t = await getTranslations("ApiKeys");
  // The Dashboard "Connect an integration" CTA links here with ?new=1 to start the wizard.
  const openWizard = (await searchParams).new === "1";
  const [keys, servers, collections] = await Promise.all([
    listApiKeys(),
    listMcpServers(),
    listCollections(),
  ]);
  const apiKeyServers = servers
    .filter((s) => s.authMode === "api_key")
    .map((s) => ({ id: s.id, slug: s.slug, name: s.name }));
  const collectionOptions = collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name }));

  // Counts + ISO dates only — keeps the client payload small at hundreds of keys.
  const rows: ApiKeyListRow[] = keys.map((k) => ({
    id: k.id,
    name: k.name,
    tokenPreview: k.tokenPreview,
    scopeKind: k.scopeKind,
    mcpServerCount: k.mcpServerIds.length,
    apiAccess: k.apiAccess,
    capabilityCount: k.capabilities?.length ?? null,
    collectionCount: k.collectionIds.length,
    createdAt: k.createdAt.toISOString(),
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    revoked: k.revokedAt !== null,
  }));

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={
          <NewApiKeyDialog
            servers={apiKeyServers}
            collections={collectionOptions}
            initialOpen={openWizard}
          />
        }
      />

      {keys.length === 0 ? (
        <EmptyState
          icon={<KeyRound className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.subtitle")}
          primaryAction={
            <NewApiKeyDialog servers={apiKeyServers} collections={collectionOptions} />
          }
        />
      ) : (
        <ApiKeysBrowser keys={rows} />
      )}
    </div>
  );
}
