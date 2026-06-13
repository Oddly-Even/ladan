"use client";

/**
 * Create-collection entry point. A single "Ny kunskapsyta ▾" dropdown offers
 * two ways to start: "Från ett ändamål" (the goal-first space-setup wizard) and
 * "Tom kunskapsyta" (the manual 3-field form). One click goes straight into the
 * chosen flow — both dialogs are controlled by this menu, neither has its own
 * trigger.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronDown, Plus, Sparkles } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createCollectionAction } from "@/app/actions/collections";
import { SpaceSetupWizard } from "./collections/space-setup-wizard";

type EmbeddingModelOption = {
  id: string;
  name: string;
  providerLabel: string;
};

function groupByProvider(models: EmbeddingModelOption[]): [string, EmbeddingModelOption[]][] {
  const map = new Map<string, EmbeddingModelOption[]>();
  for (const m of models) {
    const list = map.get(m.providerLabel) ?? [];
    list.push(m);
    map.set(m.providerLabel, list);
  }
  return Array.from(map.entries());
}

export function NewCollectionDialog({
  availableModels,
  defaultEmbeddingModelId,
  helperModelConfigured = true,
}: {
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  /** Gates the "from a goal" item — the goal flow needs a helper model. */
  helperModelConfigured?: boolean;
}) {
  const t = useTranslations("Collections.newDialog");
  const [manualOpen, setManualOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const noModels = availableModels.length === 0;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" disabled={noModels}>
              {t("openButton")}
              <ChevronDown className="size-4" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem
            className="items-start gap-2"
            disabled={!helperModelConfigured}
            onClick={() => setGoalOpen(true)}
          >
            <Sparkles className="mt-0.5" />
            <span className="grid gap-0.5">
              <span className="font-medium">{t("menuGoal")}</span>
              <span className="text-muted-foreground text-xs">
                {helperModelConfigured ? t("menuGoalDescription") : t("menuGoalUnavailable")}
              </span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem className="items-start gap-2" onClick={() => setManualOpen(true)}>
            <Plus className="mt-0.5" />
            <span className="grid gap-0.5">
              <span className="font-medium">{t("menuManual")}</span>
              <span className="text-muted-foreground text-xs">{t("menuManualDescription")}</span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ManualCollectionDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        availableModels={availableModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
      />
      <SpaceSetupWizard
        open={goalOpen}
        onOpenChange={setGoalOpen}
        availableModels={availableModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
      />
    </>
  );
}

/** The manual "blank collection" form — controlled by the create menu. */
function ManualCollectionDialog({
  open,
  onOpenChange,
  availableModels,
  defaultEmbeddingModelId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const router = useRouter();
  const t = useTranslations("Collections.newDialog");
  const tCommon = useTranslations("Common");
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setSlug("");
      setName("");
      setModelId(defaultEmbeddingModelId ?? "");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Creating a collection also mints its paired knowledge MCP
      // endpoint server-side (idempotent, shared across the model's collections).
      const result = await createCollectionAction({ slug, name, embeddingModelId: modelId });
      toast.success(t("toastSuccess"));
      router.push(`/collections/${result.collection.slug}`);
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="name">{t("nameLabel")}</Label>
            <Input
              id="name"
              required
              placeholder={t("namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="slug">{t("slugLabel")}</Label>
            <Input
              id="slug"
              required
              pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
              placeholder={t("slugPlaceholder")}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="model">{t("modelLabel")}</Label>
            <Select value={modelId} onValueChange={(v) => v && setModelId(v)} required>
              <SelectTrigger id="model" className="w-full min-w-0 overflow-hidden">
                <SelectValue placeholder={t("modelPlaceholder")}>
                  {(value: unknown) => {
                    const selected = availableModels.find((m) => m.id === value);
                    return selected?.name ?? t("modelPlaceholder");
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {groupByProvider(availableModels).map(([provider, models]) => (
                  <SelectGroup key={provider}>
                    <SelectLabel>{provider}</SelectLabel>
                    {models.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting || !slug || !name || !modelId}>
              {submitting ? t("creating") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
