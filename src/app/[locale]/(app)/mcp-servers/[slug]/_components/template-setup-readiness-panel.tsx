import { getTranslations } from "next-intl/server";
import { ArrowUpRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import type { TemplateSetupReadiness } from "@/lib/mcp/template-setup";

export async function TemplateSetupReadinessPanel({
  readiness,
}: {
  readiness: TemplateSetupReadiness;
}) {
  const t = await getTranslations("McpServers.setupReadiness");

  return (
    <section className="mt-8 grid gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <Badge variant={readiness.state === "ready" ? "success" : "outline"} className="font-mono">
          {t(`state.${readiness.state}`)}
        </Badge>
      </div>
      <Card className="grid gap-4 px-4 py-3">
        <p className="text-muted-foreground text-[12px]">
          {readiness.state === "ready" ? t("readyHint") : t("pendingHint")}
        </p>

        <div className="grid gap-3 sm:grid-cols-3">
          <ReadinessItem label={t("collectionLabel")}>
            {readiness.collection ? (
              <Link
                href={`/collections/${readiness.collection.slug}`}
                className="hover:text-brand inline-flex min-w-0 items-center gap-1 transition-colors"
              >
                <span className="truncate">{readiness.collection.name}</span>
                <ArrowUpRight className="size-3 shrink-0" />
              </Link>
            ) : (
              <span className="text-destructive">{t("missing")}</span>
            )}
          </ReadinessItem>

          <ReadinessItem label={t("sourceLabel")}>
            {readiness.source ? (
              <Link
                href={`/crawls/${readiness.source.id}${
                  readiness.collection ? `?from=${readiness.collection.slug}` : ""
                }`}
                className="hover:text-brand inline-flex min-w-0 items-center gap-1 font-mono transition-colors"
              >
                <span className="truncate">{readiness.source.url}</span>
                <ArrowUpRight className="size-3 shrink-0" />
              </Link>
            ) : (
              <span className="text-destructive">{t("missing")}</span>
            )}
          </ReadinessItem>

          <ReadinessItem label={t("indexedLabel")}>
            <span className="font-mono">
              {t("indexedCount", { count: readiness.indexedCount })}
            </span>
          </ReadinessItem>
        </div>

        <div className="border-border-subtle flex flex-wrap items-center gap-2 border-t pt-3 text-[12px]">
          <span className="text-muted-foreground">{t("latestRunLabel")}</span>
          {readiness.latestRun ? (
            <RunStatusPill
              status={readiness.latestRun.status}
              terminationReason={readiness.latestRun.terminationReason}
            />
          ) : (
            <span className="text-muted-foreground italic">{t("noRun")}</span>
          )}
        </div>
      </Card>
    </section>
  );
}

function ReadinessItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1">
      <div className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
        {label}
      </div>
      <div className="min-w-0 text-[12px]">{children}</div>
    </div>
  );
}
