"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { previewBundleRemovalAction, removeBundleAction } from "@/app/actions/bundles";
import type { RemovalPreview } from "@/lib/commands/bundles";

/**
 * Preview-first removal. Nothing is deleted until the operator has seen exactly
 * what goes and what stays, because the two halves are not obvious:
 *
 *  - a resource they edited is KEPT (their work survives the bundle),
 *  - knowledge spaces and curated sets are KEPT (local content inside them was
 *    never the bundle's), and
 *  - sources they installed from the bundle's catalog entries are theirs — the
 *    default is to keep those too, and removing them is a separate, explicit tick.
 */
export function RemoveBundleButton({
  bundleId,
  bundleName,
}: {
  bundleId: string;
  bundleName: string;
}) {
  const t = useTranslations("Bundles");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RemovalPreview | null>(null);
  const [removeSources, setRemoveSources] = useState(false);

  async function onOpen() {
    setBusy(true);
    try {
      setPreview(await previewBundleRemovalAction({ bundleId }));
      setRemoveSources(false);
      setOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("remove.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function onConfirm() {
    setBusy(true);
    try {
      const result = await removeBundleAction({
        bundleId,
        removeInstalledSources: removeSources,
      });
      toast.success(t("remove.done", { deleted: result.deleted, kept: result.kept }));
      setOpen(false);
      router.push("/bundles");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("remove.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" disabled={busy} onClick={() => void onOpen()}>
        <Trash2 className="size-4" aria-hidden />
        {t("remove.trigger")}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("remove.title", { name: bundleName })}</DialogTitle>
            <DialogDescription>{t("remove.description")}</DialogDescription>
          </DialogHeader>

          {preview ? (
            <div className="grid max-h-[50vh] gap-4 overflow-y-auto">
              <PreviewList
                title={t("remove.deleted", { count: preview.deleted.length })}
                items={preview.deleted}
              />
              <PreviewList
                title={t("remove.keptModified", { count: preview.keptModified.length })}
                items={preview.keptModified}
                muted
              />
              <PreviewList
                title={t("remove.keptContainers", { count: preview.keptContainers.length })}
                items={preview.keptContainers}
                muted
              />
              {preview.installedSources > 0 ? (
                <label className="border-border-soft text-fg-2 flex cursor-pointer items-start gap-2.5 rounded-lg border px-4 py-3 text-[13px]">
                  <Checkbox
                    className="mt-0.5"
                    checked={removeSources}
                    onCheckedChange={(c) => setRemoveSources(c === true)}
                  />
                  <span>
                    {t("remove.installedSources", { count: preview.installedSources })}
                    <span className="text-muted-foreground block text-xs">
                      {t("remove.installedSourcesHelp")}
                    </span>
                  </span>
                </label>
              ) : null}
            </div>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {t("remove.cancel")}
            </Button>
            <Button variant="destructive" onClick={onConfirm} disabled={busy}>
              {t("remove.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function PreviewList({
  title,
  items,
  muted = false,
}: {
  title: string;
  items: { resourceKey: string; title: string }[];
  muted?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-1">
      <span
        className={
          muted
            ? "text-muted-foreground text-xs font-medium"
            : "text-foreground text-xs font-medium"
        }
      >
        {title}
      </span>
      <ul className="text-fg-2 grid gap-0.5 text-[13px]">
        {items.map((i) => (
          <li key={i.resourceKey} className="truncate">
            {i.title}
          </li>
        ))}
      </ul>
    </div>
  );
}
