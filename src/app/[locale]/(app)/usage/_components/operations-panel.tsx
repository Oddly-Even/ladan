"use client";

import { useState, useTransition } from "react";
import { Wrench } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardSectionHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cleanupOrphansAction, rebuildVectorIndexAction } from "@/app/actions/health";

type Pending = null | "rebuild" | "orphans";

/**
 * The "Driftåtgärder" card: the two safe maintenance operations (rebuild the
 * Tier-2 vector index, recover stuck jobs), each gated by a ConfirmDialog and
 * toasting the result. Both reuse existing background machinery — no destructive
 * one-off SQL — so they are safe to expose to operators.
 */
export function OperationsPanel({ orphanCount }: { orphanCount: number }) {
  const t = useTranslations("Storage.maintenance");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<Pending>(null);

  function run(kind: Exclude<Pending, null>) {
    setConfirm(null);
    startTransition(async () => {
      try {
        if (kind === "rebuild") {
          const res = await rebuildVectorIndexAction();
          toast.success(t("rebuild.toast", { count: res.collections }));
        } else {
          const res = await cleanupOrphansAction();
          toast.success(t("orphans.toast", { count: res.recovered }));
        }
        router.refresh();
      } catch {
        toast.error(t("error"));
      }
    });
  }

  return (
    <Card className="gap-0 overflow-hidden p-0">
      <CardSectionHeader icon={Wrench} label={t("heading")} meta={t("perfNote")} />

      <Row
        title={t("rebuild.title")}
        description={t("rebuild.description")}
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => setConfirm("rebuild")}
          >
            {t("rebuild.button")}
          </Button>
        }
      />
      <Row
        title={t("orphans.title")}
        description={
          orphanCount > 0
            ? t("orphans.description", { count: orphanCount })
            : t("orphans.descriptionZero")
        }
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={pending || orphanCount === 0}
            onClick={() => setConfirm("orphans")}
          >
            {orphanCount > 0
              ? t("orphans.button", { count: orphanCount })
              : t("orphans.buttonZero")}
          </Button>
        }
      />

      <ConfirmDialog
        open={confirm === "rebuild"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t("rebuild.confirmTitle")}
        description={t("rebuild.confirmBody")}
        confirmLabel={t("rebuild.confirm")}
        cancelLabel={tCommon("cancel")}
        onConfirm={() => run("rebuild")}
        destructive={false}
      />
      <ConfirmDialog
        open={confirm === "orphans"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t("orphans.confirmTitle")}
        description={t("orphans.confirmBody")}
        confirmLabel={t("orphans.confirm")}
        cancelLabel={tCommon("cancel")}
        onConfirm={() => run("orphans")}
        destructive={false}
      />
    </Card>
  );
}

function Row({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b px-4 py-3.5 last:border-b-0">
      <div className="min-w-0">
        <div className="text-foreground text-sm font-medium">{title}</div>
        <p className="text-muted-foreground mt-0.5 max-w-xl text-[13px] leading-[1.5]">
          {description}
        </p>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}
