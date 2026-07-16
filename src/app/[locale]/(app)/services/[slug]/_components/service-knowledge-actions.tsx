"use client";

/**
 * Knowledge attachments on the service page: multi-select attach and a per-row
 * ⋯ menu with detach. Detach is server-validated — it fails while a channel's
 * grant still reaches the collection, and the error message says what to do
 * instead; the menu item's guard line says what detaching leaves behind.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MoreHorizontal, Plus, Unlink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  attachServiceCollectionAction,
  detachServiceCollectionAction,
} from "@/app/actions/services";

export function AddServiceCollectionDialog({
  slug,
  available,
  variant = "button",
}: {
  slug: string;
  /** Collections not yet attached to the service. */
  available: { id: string; name: string }[];
  /** "link" renders a text trigger (the section footer affordance). */
  variant?: "button" | "link";
}) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => setSelected(new Set()), 200);
  }

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Sequential on purpose: each attach carries its own audit row, and a
      // failure mid-way leaves the already-attached ones visible (not rolled
      // back — attaching knowledge is additive and never widens a grant).
      for (const collectionId of selected) {
        await attachServiceCollectionAction(slug, { collectionId });
      }
      toast.success(t("toastCollectionsAttached", { count: selected.size }));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {variant === "link" ? (
        <button
          type="button"
          disabled={available.length === 0}
          onClick={() => setOpen(true)}
          className="text-foreground/80 hover:text-foreground text-[12.5px] underline underline-offset-4 disabled:opacity-50"
        >
          {t("addCollection")}
        </button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={available.length === 0}
          onClick={() => setOpen(true)}
        >
          <Plus className="size-3.5" aria-hidden />
          {t("addCollection")}
        </Button>
      )}
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("addCollectionTitle")}
        description={t("addCollectionBody")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("attaching") : t("attachCount", { count: selected.size })}
        submitting={submitting}
        submitDisabled={selected.size === 0}
      >
        <div className="border-border-subtle grid max-h-72 gap-0.5 overflow-y-auto rounded-lg border p-1.5">
          {available.map((c) => (
            <label
              key={c.id}
              className="hover:bg-surface-2 flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5"
            >
              <Checkbox checked={selected.has(c.id)} onCheckedChange={() => toggle(c.id)} />
              <span className="min-w-0 truncate text-[13px]">{c.name}</span>
            </label>
          ))}
        </div>
      </FormDialog>
    </>
  );
}

/** Per-row ⋯ menu — detach lives here, not as a bare inline X. */
export function CollectionRowMenu({
  slug,
  collectionId,
  collectionName,
}: {
  slug: string;
  collectionId: string;
  collectionName: string;
}) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onDetach() {
    setBusy(true);
    try {
      await detachServiceCollectionAction(slug, collectionId);
      toast.success(t("toastCollectionDetached"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("collectionMenuAria", { name: collectionName })}
          >
            <MoreHorizontal />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem
          disabled={busy}
          variant="destructive"
          onClick={onDetach}
          className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
        >
          <Unlink aria-hidden className="mt-0.5 size-4" />
          <span className="grid gap-0.5">
            <span className="text-[13.5px] leading-tight font-medium">{t("detachCollection")}</span>
            <span className="text-muted-foreground text-[12px] leading-snug">
              {t("detachCollectionHint")}
            </span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
