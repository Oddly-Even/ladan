"use client";

import { useState, useTransition } from "react";
import { Link2, Plus } from "lucide-react";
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
import {
  InlineCollectionCreate,
  type CreatedCollection,
  type EmbeddingModelOption,
} from "@/components/inline-collection-create";
import { linkSourceToCollectionsAction } from "@/app/actions/sources";

type LinkableCollection = { slug: string; name: string };

/**
 * "Koppla till kunskapsyta" — links this crawl source into one or more
 * collections at once. The candidate list is computed server-side (the
 * source's not-yet-linked collections). When there is nothing to link (or
 * nothing exists yet) the operator can still create a knowledge space inline
 * and link into it in the same step, so the trigger is never disabled.
 */
export function LinkToCollectionDialog({
  sourceId,
  collections,
  embeddingModels = [],
  defaultEmbeddingModelId,
}: {
  sourceId: string;
  collections: LinkableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Sources.detail.linkToCollection");
  const tInline = useTranslations("Collections.inlineCreate");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // Collections created inline, merged ahead of the server-provided candidates
  // and pre-checked so they link in the same submit.
  const [createdCollections, setCreatedCollections] = useState<LinkableCollection[]>([]);
  const [creating, setCreating] = useState(false);
  const [pending, startTransition] = useTransition();

  const options = [...createdCollections, ...collections];

  function reset() {
    setSelected([]);
    setCreatedCollections([]);
    setCreating(false);
  }

  function toggle(slug: string) {
    setSelected((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
  }

  function onCreated(c: CreatedCollection) {
    setCreatedCollections((prev) => [{ slug: c.slug, name: c.name }, ...prev]);
    setSelected((prev) => [...prev, c.slug]);
    setCreating(false);
  }

  function onSubmit() {
    if (selected.length === 0) return;
    startTransition(async () => {
      try {
        const { linked } = await linkSourceToCollectionsAction(sourceId, selected);
        toast.success(t("toastSuccess", { count: linked }));
        reset();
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
        if (!next) reset();
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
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
        {options.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("noneAvailable")}</p>
        ) : (
          <div className="grid max-h-72 gap-0.5 overflow-y-auto">
            {options.map((c) => (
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

        {creating ? (
          <InlineCollectionCreate
            embeddingModels={embeddingModels}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
            onCreated={onCreated}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="justify-start"
            onClick={() => setCreating(true)}
          >
            <Plus strokeWidth={1.75} />
            {tInline("createOption")}
          </Button>
        )}

        {!creating && (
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
