"use client";

/**
 * Review banner for a migrated service — adopted from a live grant, so its
 * declaration is imported, not authored. It stays in `attention` until an
 * operator confirms that purpose, audience, access, and destination are
 * right. Confirming is one audited operation.
 */
import { useState } from "react";
import { CircleCheck, Import } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { confirmServiceMigrationAction } from "@/app/actions/services";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function MigrationReviewCard({ slug }: { slug: string }) {
  const t = useTranslations("Services.detail.migration");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  function confirm() {
    if (busy) return;
    setBusy(true);
    void (async () => {
      try {
        await confirmServiceMigrationAction(slug);
        toast.success(t("confirmed"));
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <Card className="border-warning/30 bg-warning-muted/40 flex flex-row flex-wrap items-center justify-between gap-4 px-5 py-4">
      <div className="flex min-w-0 items-start gap-3">
        <Import className="text-warning mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="grid gap-0.5">
          <span className="text-[13.5px] font-medium">{t("title")}</span>
          <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("body")}</p>
        </div>
      </div>
      <Button size="sm" variant="outline" onClick={confirm} disabled={busy}>
        <CircleCheck className="size-3.5" aria-hidden />
        {t("confirmCta")}
      </Button>
    </Card>
  );
}
