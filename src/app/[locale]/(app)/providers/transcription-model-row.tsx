"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useFormatter } from "next-intl";
import { MoreHorizontal, Pencil, Star, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { formatCost } from "@/lib/format";
import type { ModelCostView } from "./model-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteTranscriptionModelAction,
  setTranscriptionModelDefaultAction,
} from "@/app/actions/providers";
import {
  EditTranscriptionModelDialog,
  type EditableTranscriptionModel,
} from "./edit-transcription-model-dialog";

/**
 * One row in a provider's transcription-model table. Whole row opens the edit
 * dialog (display name + pricing). The star toggles the deployment default; the
 * trash button removes the model. Unlike rerank/chat models, transcription
 * models aren't pinned by tool config, so there's no "in use" delete gate.
 */
export function TranscriptionModelRow({
  model,
  cost,
}: {
  model: EditableTranscriptionModel & { isDefault: boolean };
  cost: ModelCostView;
}) {
  const t = useTranslations("Providers.transcription.row");
  const format = useFormatter();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  function onDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy) return;
    if (!confirm(t("deleteConfirm", { name: model.name }))) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteTranscriptionModelAction(model.id);
        toast.success(t("toastDeleted"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  function onToggleDefault(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || model.isDefault) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await setTranscriptionModelDefaultAction(model.id);
        toast.success(t("toastSetDefault", { name: model.name }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastSetDefaultFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <>
      <TableRow
        onClick={() => setOpen(true)}
        className="group/row hover:bg-surface-2 cursor-pointer"
      >
        <TableCell className="px-4">
          <div className="flex items-center gap-2">
            {!model.isDefault ? (
              <button
                type="button"
                onClick={onToggleDefault}
                disabled={busy}
                title={t("setDefault")}
                aria-label={t("ariaSetDefault", { name: model.name })}
                className="text-muted-foreground hover:text-brand inline-flex shrink-0 cursor-pointer items-center transition-colors disabled:cursor-wait disabled:opacity-50"
              >
                <Star aria-hidden strokeWidth={1.75} className="size-4" />
              </button>
            ) : null}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium tracking-[-0.005em]">
                  {model.name}
                </span>
                {model.isDefault ? (
                  <Badge variant="soft" className="shrink-0 text-[10px] tracking-wide uppercase">
                    {t("defaultBadge")}
                  </Badge>
                ) : null}
                <Pencil
                  aria-hidden
                  strokeWidth={1.75}
                  className="text-muted-foreground size-3 shrink-0 opacity-0 transition-opacity duration-150 group-hover/row:opacity-100"
                />
              </div>
              {model.modelName !== model.name ? (
                <div className="text-muted-foreground truncate font-mono text-[11px]">
                  {model.modelName}
                </div>
              ) : null}
            </div>
          </div>
        </TableCell>
        <TableCell className="text-muted-foreground text-right font-mono text-[12px]">
          {cost ? formatCost(cost.costTotal, cost.currency, format) : "—"}
        </TableCell>
        <TableCell className="pr-4 text-right">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("actions")}
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              }
            />
            {/* Portaled, but React events bubble through the component tree —
                stop here so a menu click never opens the row's edit dialog. */}
            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem variant="destructive" disabled={busy} onClick={onDelete}>
                <Trash2 />
                {t("deleteTooltip")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
      <EditTranscriptionModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}
