"use client";

/**
 * The header's ⋯ menu: archive/unarchive + delete, tucked away from the
 * primary actions per the design review ("destruktivt i topp"). Every item
 * carries a guard line — the description says what the action leaves behind
 * (never credentials or knowledge), and a blocked item shows WHY inline
 * (tooltips never fire on disabled elements).
 *
 * Note the guard direction: it is ARCHIVING that requires every channel to be
 * inactive (the command refuses to hide live delivery); unarchiving is always
 * allowed.
 */
import { useState } from "react";
import { Archive, ArchiveRestore, MoreHorizontal, Trash2 } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  archiveServiceAction,
  deleteServiceAction,
  unarchiveServiceAction,
} from "@/app/actions/services";

export function ServiceManageActions({
  slug,
  archived,
  hasChannels,
  hasActiveChannels,
}: {
  slug: string;
  archived: boolean;
  hasChannels: boolean;
  hasActiveChannels: boolean;
}) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, successKey: "toastArchived" | "toastUnarchived") {
    setBusy(true);
    try {
      await fn();
      toast.success(t(successKey));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    setBusy(true);
    try {
      await deleteServiceAction(slug);
      toast.success(t("toastDeleted"));
      router.push("/services");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
      setBusy(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="outline" size="icon-sm" aria-label={t("manageMenuAria")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-72">
          {archived ? (
            <ManageItem
              icon={<ArchiveRestore />}
              title={t("unarchive")}
              description={t("unarchiveHint")}
              disabled={busy}
              onSelect={() => run(() => unarchiveServiceAction(slug), "toastUnarchived")}
            />
          ) : (
            <ManageItem
              icon={<Archive />}
              title={t("archive")}
              description={hasActiveChannels ? t("archiveBlocked") : t("archiveHint")}
              disabled={busy || hasActiveChannels}
              onSelect={() => run(() => archiveServiceAction(slug), "toastArchived")}
            />
          )}
          <DropdownMenuSeparator />
          <ManageItem
            icon={<Trash2 />}
            title={t("delete")}
            description={hasChannels ? t("deleteBlocked") : t("deleteHint")}
            disabled={busy || hasChannels}
            destructive
            onSelect={() => setConfirmDelete(true)}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("deleteConfirmTitle")}
        description={t("deleteConfirmBody")}
        confirmLabel={t("deleteConfirm")}
        cancelLabel={t("cancel")}
        onConfirm={onDelete}
      />
    </>
  );
}

function ManageItem({
  icon,
  title,
  description,
  disabled,
  destructive = false,
  onSelect,
}: {
  icon: React.ReactNode;
  title: string;
  /** Guard line — swaps to the blocked reason when the item is disabled. */
  description: string;
  disabled: boolean;
  destructive?: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      variant={destructive ? "destructive" : "default"}
      onClick={onSelect}
      className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
    >
      <span aria-hidden className="mt-0.5 [&_svg]:size-4">
        {icon}
      </span>
      <span className="grid gap-0.5">
        <span className="text-[13.5px] leading-tight font-medium">{title}</span>
        <span className="text-muted-foreground text-[12px] leading-snug">{description}</span>
      </span>
    </DropdownMenuItem>
  );
}
