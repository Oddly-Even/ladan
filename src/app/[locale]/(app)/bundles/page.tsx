import type { Metadata } from "next";
import { ChevronRight, Package } from "lucide-react";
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
            // The whole card is the link, not just the title: a row that only
            // reveals its target on a 15px-wide word reads as static.
            <Link key={b.id} href={`/bundles/${b.id}`} className="group block">
              <Card className="group-hover:border-border-strong group-focus-visible:ring-brand-ring transition-colors group-focus-visible:ring-2">
                <CardContent className="grid gap-2.5 pt-6">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="min-w-0 flex-1">
                      <span className="text-foreground group-hover:text-brand text-[15px] font-semibold tracking-[-0.01em]">
                        {b.name}
                      </span>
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

                    <ChevronRight
                      className="text-muted-foreground group-hover:text-brand size-4 shrink-0"
                      aria-hidden
                    />
                  </div>

                  {/* What you actually got, in one line — the question the card
                      was silently refusing to answer. */}
                  <div className="text-fg-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                    {Object.entries(b.kindCounts)
                      .sort(([a], [c]) => (a < c ? -1 : 1))
                      .map(([kind, count], index) => (
                        <span key={kind}>
                          {index > 0 ? <span className="text-faint mr-2">·</span> : null}
                          {t(`resources.kinds.${kind}`, { count })}
                        </span>
                      ))}
                    <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                      {t("installedAt", {
                        date: format.dateTime(b.installedAt, { dateStyle: "medium" }),
                      })}
                    </span>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <PublisherKeyring publishers={publishers} />
    </div>
  );
}
