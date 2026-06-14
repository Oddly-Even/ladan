"use client";

/**
 * The plain knowledge-space creator — surfaced as "Ny kunskapsyta" on the
 * Kunskapsytor page. A focused artifact action: name + slug + embedding model,
 * sources are added afterward on the collection page. The outcome-led "build a
 * full package from a goal" flow is a separate concept (the goal funnel /
 * package builder), reached from the dashboard, not from here.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

type EmbeddingModelOption = {
  id: string;
  name: string;
  providerLabel: string;
};

const DEPT_PREFIX = "dept:";
// Show domains by their bare department name; the `dept:` key prefix is internal.
const toDomainName = (key: string) =>
  key.startsWith(DEPT_PREFIX) ? key.slice(DEPT_PREFIX.length) : key;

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
  ownedDomains = [],
  knownDomains = [],
}: {
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  /** Non-empty only for a scoped operator — the domains they may file under. */
  ownedDomains?: string[];
  /** Existing `dept:*` domains, for an admin's optional delegation picker. */
  knownDomains?: string[];
}) {
  const t = useTranslations("Collections.newDialog");
  const [manualOpen, setManualOpen] = useState(false);
  const noModels = availableModels.length === 0;

  return (
    <>
      <Button type="button" disabled={noModels} onClick={() => setManualOpen(true)}>
        {t("openButton")}
      </Button>

      <ManualCollectionDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        availableModels={availableModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        ownedDomains={ownedDomains}
        knownDomains={knownDomains}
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
  ownedDomains,
  knownDomains,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  ownedDomains: string[];
  knownDomains: string[];
}) {
  const router = useRouter();
  const t = useTranslations("Collections.newDialog");
  const tCommon = useTranslations("Common");
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  // A scoped operator must pick one of their domains; an admin has no picker.
  const requiresDomain = ownedDomains.length > 0;
  const [domainKey, setDomainKey] = useState(ownedDomains.length === 1 ? ownedDomains[0]! : "");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setSlug("");
      setName("");
      setModelId(defaultEmbeddingModelId ?? "");
      setDomainKey(ownedDomains.length === 1 ? ownedDomains[0]! : "");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Creating a collection also mints its paired knowledge MCP
      // endpoint server-side (idempotent, shared across the model's collections).
      const result = await createCollectionAction({
        slug,
        name,
        embeddingModelId: modelId,
        ...(domainKey.trim() ? { domainKey: domainKey.trim() } : {}),
      });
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

          {requiresDomain && ownedDomains.length === 1 ? (
            // Single domain: nothing to choose — it is pre-filled, so just show
            // where the space will land instead of a one-option dropdown.
            <div className="grid gap-2">
              <Label>{t("domainLabel")}</Label>
              <p className="text-muted-foreground text-[13px]">
                {t("domainSingle", { name: toDomainName(ownedDomains[0]!) })}
              </p>
            </div>
          ) : requiresDomain ? (
            <div className="grid gap-2">
              <Label htmlFor="domain">{t("domainLabel")}</Label>
              <Select value={domainKey} onValueChange={(v) => v && setDomainKey(v)} required>
                <SelectTrigger id="domain" className="w-full">
                  <SelectValue placeholder={t("domainPlaceholder")}>
                    {(value: unknown) =>
                      value ? toDomainName(String(value)) : t("domainPlaceholder")
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {ownedDomains.map((d) => (
                    <SelectItem key={d} value={d}>
                      {toDomainName(d)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            // Admin (unscoped): optional delegation. Pick an existing domain or
            // type a new one; blank leaves the collection shared/global.
            <div className="grid gap-2">
              <Label htmlFor="domain">{t("domainOptionalLabel")}</Label>
              <Input
                id="domain"
                list="known-domains"
                placeholder={t("domainOptionalPlaceholder")}
                value={domainKey}
                onChange={(e) => setDomainKey(e.target.value)}
              />
              <datalist id="known-domains">
                {knownDomains.map((d) => (
                  <option key={d} value={toDomainName(d)} />
                ))}
              </datalist>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              disabled={submitting || !slug || !name || !modelId || (requiresDomain && !domainKey)}
            >
              {submitting ? t("creating") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
