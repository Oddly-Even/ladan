"use client";

import { useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { triggerRunAction } from "@/app/actions/sources";

export function TriggerRunButton({
  collectionSlug,
  sourceId,
}: {
  collectionSlug: string | null;
  sourceId: string;
}) {
  const t = useTranslations("Sources.detail");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const disabled = pending || !collectionSlug;

  function trigger(force: boolean) {
    if (!collectionSlug) {
      toast.error(t("noCollectionForRun"));
      return;
    }
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, sourceId, { force });
        toast.success(force ? t("toastForceQueued") : t("toastRunQueued"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRunFailed"));
      }
    });
  }

  return (
    <ButtonGroup>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => trigger(false)}>
        <Play className="size-3" />
        {t("runNow")}
      </Button>
      <ButtonGroupSeparator />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" size="icon-sm" disabled={disabled}>
              <ChevronDown className="size-3.5" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="whitespace-nowrap">
          <DropdownMenuItem onClick={() => trigger(true)}>{t("runForce")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}
