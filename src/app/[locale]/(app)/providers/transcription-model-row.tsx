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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteTranscriptionModelAction,
  setTranscriptionModelDefaultAction,
} from "@/app/actions/providers";
import {
  EditTranscriptionModelDialog,
  type EditableTranscriptionModel,
} from "./edit-transcription-model-dialog";
import { ProvidersCell } from "./providers-cell";
import type { StandbyCredentialOption } from "./standby-provider-section";

/**
 * One row in a provider's transcription-model table. Whole row opens the edit
 * dialog (display name + pricing). The star toggles the deployment default; the
 * trash button removes the model. Unlike rerank/chat models, transcription
 * models aren't pinned by tool config, so there's no "in use" delete gate.
 */
export function TranscriptionModelRow({
  model,
  cost,
  credentials,
  providerLabel,
  standbyProviderLabel,
  standbyDuplicate,
}: {
  model: EditableTranscriptionModel & { isDefault: boolean };
  cost: ModelCostView;
  /** All provider credentials, for the standby-provider picker. */
  credentials: StandbyCredentialOption[];
  /** Active credential label. */
  providerLabel: string;
  /** Standby credential label, when one is configured. */
  standbyProviderLabel: string | null;
  /** The standby wire id is also a separate model row under the standby credential. */
  standbyDuplicate: boolean;
}) {
  const t = useTranslations("Providers.transcription.row");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  function doDelete() {
    if (busy) return;
    setConfirmOpen(false);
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
      <TableRow>
        <TableCell className="px-4">
          <div className="flex items-center gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">
                  {model.name}
                </span>
                {model.isDefault ? (
                  <Badge variant="soft" className="shrink-0 text-[10px] tracking-wide uppercase">
                    {t("defaultBadge")}
                  </Badge>
                ) : null}
              </div>
              {model.modelName !== model.name ? (
                <div className="text-muted-foreground truncate font-mono text-[11px]">
                  {model.modelName}
                </div>
              ) : null}
            </div>
          </div>
        </TableCell>
        <TableCell>
          <ProvidersCell
            providerLabel={providerLabel}
            standby={
              standbyProviderLabel
                ? {
                    label: standbyProviderLabel,
                    kind: "transcription",
                    modelDisplayName: model.name,
                    activeModelName: model.modelName,
                    standbyModelName: model.standbyModelName,
                    duplicateRegistration: standbyDuplicate,
                  }
                : null
            }
          />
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
                  className="bg-surface-2 text-muted-foreground ring-foreground/10 hover:text-foreground ring-1"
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
              <DropdownMenuItem onClick={() => setOpen(true)}>
                <Pencil />
                {tCommon("edit")}
              </DropdownMenuItem>
              {!model.isDefault ? (
                <DropdownMenuItem disabled={busy} onClick={onToggleDefault}>
                  <Star />
                  {t("setDefault")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={busy}
                onClick={() => setConfirmOpen(true)}
              >
                <Trash2 />
                {t("deleteTooltip")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
      <EditTranscriptionModelDialog
        model={model}
        credentials={credentials}
        open={open}
        onOpenChange={setOpen}
      />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("deleteTooltip")}
        description={t("deleteConfirm", { name: model.name })}
        confirmLabel={tCommon("delete")}
        onConfirm={doDelete}
        pending={busy}
        destructive
      />
    </>
  );
}
