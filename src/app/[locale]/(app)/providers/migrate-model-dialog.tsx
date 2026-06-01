"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { startModelMigrationAction } from "@/app/actions/providers";

export type MigrateTarget = { id: string; name: string; dim: number };

/**
 * Start a bulk "retire model A → model B" migration. The operator picks a
 * target model; the engine re-embeds every collection pinned to A under B in
 * the background, cutting each over with zero downtime once its vectors are
 * built. A is kept for rollback until the operator runs cleanup.
 */
export function MigrateModelDialog(props: {
  fromModel: { id: string; name: string; dim: number };
  collectionCount: number;
  targets: MigrateTarget[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { fromModel, collectionCount, targets, open, onOpenChange } = props;
  const t = useTranslations("Providers.migrate");
  const router = useRouter();
  const [toModelId, setToModelId] = useState<string>("");
  const [busy, setBusy] = useState(false);

  function onSubmit() {
    if (!toModelId || busy) return;
    setBusy(true);
    void (async () => {
      try {
        const res = await startModelMigrationAction(fromModel.id, toModelId);
        toast.success(t("toastStarted", { count: res.collectionCount }));
        onOpenChange(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title", { name: fromModel.name })}</DialogTitle>
          <DialogDescription>{t("description", { count: collectionCount })}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-2 py-1">
          <Label htmlFor="migrate-target">{t("targetLabel")}</Label>
          <Select value={toModelId} onValueChange={(v) => setToModelId(v ?? "")}>
            <SelectTrigger id="migrate-target" className="w-full min-w-0 overflow-hidden">
              <SelectValue placeholder={t("targetPlaceholder")}>
                {(value: unknown) => {
                  const selected = targets.find((m) => m.id === value);
                  return selected
                    ? `${selected.name} (${t("dim", { dim: selected.dim })})`
                    : t("targetPlaceholder");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {targets.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name} ({t("dim", { dim: m.dim })})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t("note")}</p>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button type="button" onClick={onSubmit} disabled={!toModelId || busy}>
            {busy ? t("starting") : t("start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
