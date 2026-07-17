"use client";

import { useState, useTransition } from "react";
import { Library, X } from "lucide-react";
import { toast } from "sonner";

import { Link, useRouter } from "@/i18n/navigation";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { useTranslations } from "next-intl";
import { unlinkSourceAction } from "@/app/actions/sources";
import type { ServiceRef } from "@/lib/services/relations";
import { AffectedServicesWarning } from "@/app/[locale]/(app)/_components/service-refs";

/**
 * A linked-kunskapsyta pill on the source overview: icon + name (links to the
 * collection) + a remove affordance. Unlinking the source's last collection
 * cascade-deletes the source, so the remove goes through a confirm.
 */
export function CollectionChip({
  sourceId,
  collection,
  isLast,
  services,
}: {
  sourceId: string;
  collection: { slug: string; name: string };
  /** True when this is the source's only collection — unlink deletes the source. */
  isLast: boolean;
  services: ServiceRef[];
}) {
  const t = useTranslations("Sources.detail.collectionChip");
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      try {
        await unlinkSourceAction(collection.slug, sourceId);
        toast.success(t("toastRemoved", { name: collection.name }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastFailed"));
      } finally {
        setConfirmOpen(false);
      }
    });
  }

  return (
    <>
      <span className="border-border bg-card inline-flex items-center gap-1.5 rounded-full border py-1 pr-1.5 pl-2.5 text-[13px]">
        <Library className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
        <Link
          href={`/collections/${collection.slug}`}
          className="hover:text-brand font-medium tracking-[-0.005em] transition-colors"
        >
          {collection.name}
        </Link>
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          aria-label={t("removeAria", { name: collection.name })}
          className="text-muted-foreground hover:bg-surface-2 hover:text-destructive rounded-full p-0.5 transition-colors"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </span>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        contentClassName="sm:max-w-md"
        title={t("title", { name: collection.name })}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>
              {isLast ? t("descriptionLast") : t("description", { name: collection.name })}
            </span>
            <AffectedServicesWarning services={services} anchor="knowledge" />
          </>
        }
        destructive
        pending={pending}
        confirmLabel={pending ? t("removing") : t("confirm")}
        onConfirm={onConfirm}
      />
    </>
  );
}
