"use client";

import { useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { syncRobotsAction } from "@/app/actions/sources";

export function RobotsSyncButton({ sourceId }: { sourceId: string }) {
  const t = useTranslations("Sources.detail.robots");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function onClick() {
    startTransition(async () => {
      try {
        await syncRobotsAction(sourceId);
        router.refresh();
        toast.success(t("syncDone"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("syncFailed"));
      }
    });
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={onClick} disabled={pending}>
      <RefreshCw className={pending ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden />
      {pending ? t("syncing") : t("sync")}
    </Button>
  );
}
