"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Star, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFormatter } from "next-intl";

import { formatCost } from "@/lib/format";
import { Check, Minus } from "lucide-react";

import { matchPrefixPreset, PREFIX_PRESETS } from "./embedding-prefix-presets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteEmbeddingModelAction,
  setEmbeddingModelDefaultAction,
} from "@/app/actions/providers";
import {
  EditEmbeddingModelDialog,
  type EditableEmbeddingModel,
} from "./edit-embedding-model-dialog";
import { MigrateModelDialog, type MigrateTarget } from "./migrate-model-dialog";
import { ProvidersCell } from "./providers-cell";
import type { StandbyCredentialOption } from "./standby-provider-section";

export type EmbeddingModelUsageView = {
  collectionCount: number;
  uploadedFileCount: number;
  toolCount: number;
};

/**
 * One row in a provider's model table. Whole row is a click target that
 * opens the edit dialog. The mutable fields (display name, chunking,
 * prefixes) can be edited; the immutable identity (wire model id, dim) is
 * shown but not editable — see EmbeddingModelUpdateSchema for the rationale.
 *
 * The leading star toggles the deployment-wide default only when this row is
 * not already active; active state is shown as a badge. The trailing trash
 * button removes the model when nothing references it; in-use models keep the
 * icon disabled with a tooltip naming the consumers so the operator knows
 * what to clean up first.
 */
export type ModelCostView = { costTotal: number; currency: string } | null;

export function ModelRow({
  model,
  usage,
  cost,
  migrateTargets,
  credentials,
  providerLabel,
  standbyProviderLabel,
  standbyDuplicate,
}: {
  model: EditableEmbeddingModel & { isDefault: boolean };
  usage: EmbeddingModelUsageView;
  cost: ModelCostView;
  /** Other embedding models this one can be migrated to (retire A → B). */
  migrateTargets: MigrateTarget[];
  /** All provider credentials, for the standby-provider picker. */
  credentials: StandbyCredentialOption[];
  /** Active credential label. */
  providerLabel: string;
  /** Standby credential label, when one is configured. */
  standbyProviderLabel: string | null;
  /** The standby wire id is also a separate model row under the standby credential. */
  standbyDuplicate: boolean;
}) {
  const t = useTranslations("Providers.embedding.row");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();
  // Migration retires a model that backs collections; only meaningful when it
  // has collection usage and there is another model to move to.
  const canMigrate = usage.collectionCount > 0 && migrateTargets.length > 0;

  const inUseParts: string[] = [];
  if (usage.collectionCount > 0)
    inUseParts.push(t("collectionCount", { count: usage.collectionCount }));
  if (usage.uploadedFileCount > 0)
    inUseParts.push(t("uploadedFileCount", { count: usage.uploadedFileCount }));
  if (usage.toolCount > 0) inUseParts.push(t("toolCount", { count: usage.toolCount }));
  const inUse = inUseParts.length > 0;
  const deleteDisabledTitle = inUse
    ? t("deleteInUse", { parts: inUseParts.join(", ") })
    : t("deleteTooltip");

  function onToggleDefault(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || model.isDefault) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await setEmbeddingModelDefaultAction(model.id);
        toast.success(t("toastSetDefault", { name: model.name }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastSetDefaultFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  function doDelete() {
    if (busy || inUse) return;
    setConfirmOpen(false);
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteEmbeddingModelAction(model.id);
        toast.success(t("toastDeleted"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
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
                    kind: "embedding",
                    modelDisplayName: model.name,
                    activeModelName: model.modelName,
                    standbyModelName: model.standbyModelName,
                    duplicateRegistration: standbyDuplicate,
                  }
                : null
            }
          />
        </TableCell>
        <TableCell className="font-mono text-[12px]">{model.dim}</TableCell>
        <TableCell className="text-muted-foreground font-mono text-[12px]">
          {model.chunkSize} ({model.chunkOverlap})
        </TableCell>
        <TableCell>
          {model.passagePrefix || model.queryPrefix ? (
            (() => {
              const presetId = matchPrefixPreset(model.passagePrefix, model.queryPrefix);
              const preset = PREFIX_PRESETS.find((p) => p.id === presetId);
              return preset ? (
                <Badge variant="soft" className="font-mono text-[10px]">
                  {preset.shortLabel ?? preset.label}
                </Badge>
              ) : (
                <Check className="text-muted-foreground size-4" strokeWidth={1.75} />
              );
            })()
          ) : (
            <Minus className="text-muted-foreground size-4" strokeWidth={1.75} />
          )}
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
                  // Stop the row's edit-dialog click from firing when opening the menu.
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              }
            />
            {/* Menu content is portaled, but React events bubble through the
                component tree — stop here so a menu click never reaches the
                row's edit-dialog onClick. */}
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
              {inUse ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      // Not `disabled`: that sets pointer-events-none and kills
                      // the hover tooltip explaining why deletion is blocked.
                      <DropdownMenuItem
                        variant="destructive"
                        aria-disabled
                        className="opacity-50"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Trash2 />
                        {t("deleteTooltip")}
                      </DropdownMenuItem>
                    }
                  />
                  <TooltipContent side="left">{deleteDisabledTitle}</TooltipContent>
                </Tooltip>
              ) : (
                <DropdownMenuItem
                  variant="destructive"
                  disabled={busy}
                  onClick={() => setConfirmOpen(true)}
                >
                  <Trash2 />
                  {t("deleteTooltip")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
      <EditEmbeddingModelDialog
        model={model}
        credentials={credentials}
        open={open}
        onOpenChange={setOpen}
        onRequestMigrate={
          canMigrate
            ? () => {
                setOpen(false);
                setMigrateOpen(true);
              }
            : undefined
        }
      />
      {canMigrate ? (
        <MigrateModelDialog
          fromModel={{ id: model.id, name: model.name, dim: model.dim }}
          collectionCount={usage.collectionCount}
          targets={migrateTargets}
          open={migrateOpen}
          onOpenChange={setMigrateOpen}
        />
      ) : null}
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
