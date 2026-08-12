import type { Metadata } from "next";
import { Package } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { listBundlePublishersAction, listBundlesAction } from "@/app/actions/bundles";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { ImportBundleDialog } from "./_components/import-bundle-dialog";
import { PublisherKeyring } from "./_components/publisher-keyring";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Bundles");
  return { title: t("metaTitle"), description: t("subtitle") };
}

export default async function BundlesPage() {
  await requireCan("manage", "Bundle");
  const [t, format, bundles, publishers] = await Promise.all([
    getTranslations("Bundles"),
    getFormatter(),
    listBundlesAction(),
    listBundlePublishersAction(),
  ]);

  return (
    <div className="grid gap-8">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={<ImportBundleDialog label={t("import.trigger")} />}
      />

      {bundles.length === 0 ? (
        <EmptyState
          icon={<Package className="size-5" aria-hidden />}
          title={t("empty.title")}
          description={t("empty.description")}
          primaryAction={<ImportBundleDialog label={t("import.trigger")} />}
        />
      ) : (
        <div className="grid gap-3">
          {bundles.map((b) => (
            <Card key={b.id}>
              <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-6">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/bundles/${b.id}`}
                    className="text-foreground hover:text-brand text-[15px] font-semibold tracking-[-0.01em]"
                  >
                    {b.name}
                  </Link>
                  <p className="text-muted-foreground truncate text-[13px]">
                    {b.key} · {b.publisherName}
                  </p>
                </div>

                <Badge variant="outline" className="font-mono text-[11px]">
                  {b.installedVersion}
                </Badge>

                {b.signatureState === "verified" ? (
                  <StatusBadge tone="positive">{t("signature.verified")}</StatusBadge>
                ) : (
                  <StatusBadge tone="warning">{t("signature.unverified")}</StatusBadge>
                )}

                {b.availableVersion ? (
                  <StatusBadge tone="warning">
                    {b.needsReview > 0
                      ? t("status.needsReview", { count: b.needsReview })
                      : t("status.updateAvailable", { version: b.availableVersion })}
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="neutral" indicator="none">
                    {t("status.upToDate")}
                  </StatusBadge>
                )}

                <span className="text-muted-foreground shrink-0 text-xs">
                  {t("installedAt", { date: format.dateTime(b.installedAt, "short") })}
                </span>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <PublisherKeyring publishers={publishers} />
    </div>
  );
}
