"use client";

/**
 * Knowledge attachments on the service page: multi-select attach, a per-row
 * "make primary" action (re-attach with role primary — the command demotes the
 * previous primary), and detach. Detach is server-validated — it fails while a
 * channel's grant still reaches the collection, and the error message says
 * what to do instead.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import {
  attachServiceCollectionAction,
  detachServiceCollectionAction,
} from "@/app/actions/services";

export function AddServiceCollectionDialog({
  slug,
  available,
}: {
  slug: string;
  /** Collections not yet attached to the service. */
  available: { id: string; name: string }[];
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
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={available.length === 0}
        onClick={() => setOpen(true)}
      >
        {t("addCollection")}
      </Button>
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

/** Promote a supporting collection — the command demotes the current primary. */
export function SetPrimaryButton({ slug, collectionId }: { slug: string; collectionId: string }) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onPromote() {
    setBusy(true);
    try {
      await attachServiceCollectionAction(slug, { collectionId, role: "primary" });
      toast.success(t("toastPrimarySet"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onPromote}>
      {t("makePrimary")}
    </Button>
  );
}

export function DetachCollectionButton({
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
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      disabled={busy}
      aria-label={t("detachCollectionAria", { name: collectionName })}
      onClick={onDetach}
    >
      <X className="size-3.5" aria-hidden />
    </Button>
  );
}
