"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Star, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteEmbeddingModelAction,
  setEmbeddingModelDefaultAction,
} from "@/app/actions/providers";
import {
  EditEmbeddingModelDialog,
  type EditableEmbeddingModel,
} from "./edit-embedding-model-dialog";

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
 * The leading star toggles the deployment-wide default — filled when this
 * row is the default, empty otherwise. The trailing trash button removes
 * the model when nothing references it; in-use models keep the icon disabled
 * with a tooltip naming the consumers so the operator knows what to clean
 * up first.
 */
export function ModelRow({
  model,
  usage,
}: {
  model: EditableEmbeddingModel & { isDefault: boolean };
  usage: EmbeddingModelUsageView;
}) {
  const t = useTranslations("Providers.embedding.row");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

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

  function onDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || inUse) return;
    if (!confirm(t("deleteConfirm", { name: model.name }))) return;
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
      <TableRow
        onClick={() => setOpen(true)}
        className="group/row hover:bg-surface-2 cursor-pointer"
      >
        <TableCell className="px-4 font-medium tracking-[-0.005em]">
          <span className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleDefault}
              disabled={busy}
              title={model.isDefault ? t("defaultActive") : t("setDefault")}
              aria-label={
                model.isDefault
                  ? t("ariaIsDefault", { name: model.name })
                  : t("ariaSetDefault", { name: model.name })
              }
              aria-pressed={model.isDefault}
              className="text-muted-foreground hover:text-brand inline-flex cursor-pointer items-center transition-colors disabled:cursor-wait disabled:opacity-50"
            >
              <Star
                aria-hidden
                strokeWidth={1.75}
                className={model.isDefault ? "text-brand size-4 fill-current" : "size-4"}
              />
            </button>
            {model.name}
            {model.isDefault ? (
              <Badge variant="soft" className="text-[10px] tracking-wide uppercase">
                {t("defaultBadge")}
              </Badge>
            ) : null}
            <Pencil
              aria-hidden
              strokeWidth={1.75}
              className="text-muted-foreground size-3 opacity-0 transition-opacity duration-150 group-hover/row:opacity-100"
            />
          </span>
        </TableCell>
        <TableCell className="text-muted-foreground font-mono text-[12px]">
          {model.modelName}
        </TableCell>
        <TableCell className="font-mono text-[12px]">{model.dim}</TableCell>
        <TableCell className="text-muted-foreground font-mono text-[12px]">
          {model.chunkSize} · {model.chunkOverlap}
        </TableCell>
        <TableCell>
          {model.passagePrefix || model.queryPrefix ? (
            <Badge variant="soft" className="font-mono">
              {t("prefixedBadge")}
            </Badge>
          ) : (
            <span className="text-muted-foreground text-[11px]">{t("noPrefixes")}</span>
          )}
        </TableCell>
        <TableCell className="pr-4 text-right">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={deleteDisabledTitle}
            title={deleteDisabledTitle}
            onClick={onDelete}
            disabled={busy || inUse}
          >
            <Trash2 className="size-4" />
          </Button>
        </TableCell>
      </TableRow>
      <EditEmbeddingModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}
