"use client";

import { useState, useTransition } from "react";
import { Link2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { linkSourceToCollectionsAction } from "@/app/actions/sources";

type LinkableCollection = { slug: string; name: string };

/**
 * "Koppla till kunskapsyta" — links this crawl source into one or more
 * collections at once. The candidate list is computed server-side (the
 * source's not-yet-linked collections), so an empty list means the source is
 * already in every collection and the trigger is disabled.
 */
export function LinkToCollectionDialog({
  sourceId,
  collections,
}: {
  sourceId: string;
  collections: LinkableCollection[];
}) {
  const t = useTranslations("Sources.detail.linkToCollection");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();

  const noneAvailable = collections.length === 0;

  function toggle(slug: string) {
    setSelected((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
  }

  function onSubmit() {
    if (selected.length === 0) return;
    startTransition(async () => {
      try {
        const { linked } = await linkSourceToCollectionsAction(sourceId, selected);
        toast.success(t("toastSuccess", { count: linked }));
        setSelected([]);
        setOpen(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastError"));
      }
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSelected([]);
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm" disabled={noneAvailable}>
            <Link2 className="size-4" strokeWidth={1.75} />
            {t("trigger")}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        {noneAvailable ? (
          <p className="text-muted-foreground text-sm">{t("noneAvailable")}</p>
        ) : (
          <div className="grid max-h-72 gap-0.5 overflow-y-auto">
            {collections.map((c) => (
              <Label
                key={c.slug}
                className="hover:bg-accent flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm font-normal"
              >
                <Checkbox
                  checked={selected.includes(c.slug)}
                  onCheckedChange={() => toggle(c.slug)}
                />
                <span className="truncate">{c.name}</span>
              </Label>
            ))}
          </div>
        )}
        {!noneAvailable && (
          <DialogFooter>
            <Button type="button" onClick={onSubmit} disabled={pending || selected.length === 0}>
              {pending ? t("submitting") : t("submit")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
