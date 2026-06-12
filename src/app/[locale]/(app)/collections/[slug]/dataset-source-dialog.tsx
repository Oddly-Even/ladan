"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { createDatasetSourceAction, koladaDatasetOptionsAction } from "@/app/actions/sources";
import { CollectionSelect } from "@/components/collection-select";
import type {
  CreatedCollection,
  EmbeddingModelOption,
} from "@/components/inline-collection-create";
import { FormDialog } from "@/components/ui/form-dialog";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SelectableList } from "@/components/ui/selectable-list";
import { Skeleton } from "@/components/ui/skeleton";
import type { AvailableCollection } from "./new-source-dialog";

/** Cadence presets in minutes. */
const CADENCES = [
  { value: String(24 * 60), key: "daily" },
  { value: String(7 * 24 * 60), key: "weekly" },
  { value: String(30 * 24 * 60), key: "monthly" },
] as const;

type Options = {
  kpiGroups: { id: string; title: string }[];
  municipalities: { id: string; title: string }[];
};

/**
 * "Add dataset source" — provisions a scheduled Kolada pull into a collection.
 * The option lists (municipalities + KPI groups) are fetched live from
 * Kolada's open API when the dialog opens, so the picker always matches what
 * the data endpoint accepts.
 */
export function DatasetSourceDialog({
  open,
  onOpenChange,
  collectionSlug,
  availableCollections,
  embeddingModels = [],
  defaultEmbeddingModelId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionSlug?: string;
  availableCollections?: AvailableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Collections.sources.new.dataset");
  const tNew = useTranslations("Collections.sources.new");
  const router = useRouter();
  const [pickedCollectionSlug, setPickedCollectionSlug] = useState(collectionSlug ?? "");
  const [createdCollections, setCreatedCollections] = useState<AvailableCollection[]>([]);
  const [name, setName] = useState("");
  const [municipalities, setMunicipalities] = useState<Set<string>>(new Set());
  const [kpiGroups, setKpiGroups] = useState<Set<string>>(new Set());
  const [cadence, setCadence] = useState<string>(CADENCES[0].value);
  const [options, setOptions] = useState<Options | null>(null);
  const [optionsError, setOptionsError] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const collectionOptions = [...createdCollections, ...(availableCollections ?? [])];
  const effectiveSlug = collectionSlug ?? pickedCollectionSlug;

  // Fetch the Kolada option lists once per dialog open.
  useEffect(() => {
    if (!open || options) return;
    let cancelled = false;
    koladaDatasetOptionsAction()
      .then((res) => {
        if (!cancelled) setOptions(res);
      })
      .catch(() => {
        if (!cancelled) setOptionsError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, options]);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      if (!collectionSlug) setPickedCollectionSlug("");
      setName("");
      setMunicipalities(new Set());
      setKpiGroups(new Set());
      setCadence(CADENCES[0].value);
      setSubmitting(false);
    }, 200);
  }

  function toggle(set: Set<string>, id: string, apply: (next: Set<string>) => void) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    apply(next);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveSlug) {
      toast.error(tNew("pushCollectionRequired"));
      return;
    }
    setSubmitting(true);
    try {
      await createDatasetSourceAction(effectiveSlug, {
        kind: "dataset",
        name,
        provider: "kolada",
        catalogEntryId: "kolada-kpi",
        municipalityCodes: [...municipalities],
        kpiGroupIds: [...kpiGroups],
        refreshIntervalMinutes: Number(cadence),
      });
      toast.success(t("toastSuccess"));
      close();
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tNew("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  const cadenceLabel = (value: string) =>
    t(`cadence.${CADENCES.find((c) => c.value === value)?.key ?? "daily"}`);

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(next) : close())}
      contentClassName="sm:max-w-lg"
      title={t("title")}
      description={t("description")}
      onSubmit={onSubmit}
      submitLabel={submitting ? tNew("submitting") : t("submit")}
      submitting={submitting}
      submitDisabled={
        !effectiveSlug || !name.trim() || municipalities.size === 0 || kpiGroups.size === 0
      }
    >
      {!collectionSlug ? (
        <div className="grid gap-2">
          <Label htmlFor="datasetCollection">{tNew("collectionLabel")}</Label>
          <CollectionSelect
            id="datasetCollection"
            value={pickedCollectionSlug}
            onValueChange={setPickedCollectionSlug}
            collections={collectionOptions}
            onCollectionCreated={(c: CreatedCollection) =>
              setCreatedCollections((prev) => [c, ...prev])
            }
            embeddingModels={embeddingModels}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
          />
        </div>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor="datasetName">{t("nameLabel")}</Label>
        <InputGroup>
          <InputGroupInput
            id="datasetName"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("namePlaceholder")}
          />
        </InputGroup>
      </div>

      {optionsError ? (
        <p className="text-destructive text-sm">{t("optionsError")}</p>
      ) : !options ? (
        <div className="grid gap-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <>
          <div className="grid gap-2">
            <Label>{t("municipalitiesLabel")}</Label>
            <SelectableList
              items={options.municipalities.map((m) => ({
                id: m.id,
                label: m.title,
                sublabel: m.id,
              }))}
              selected={municipalities}
              onToggle={(id) => toggle(municipalities, id, setMunicipalities)}
              searchPlaceholder={t("municipalitiesSearch")}
              emptyText={t("optionsEmpty")}
              noMatchText={t("optionsNoMatch")}
              countLabel={(count) => t("selectedCount", { count })}
            />
          </div>
          <div className="grid gap-2">
            <Label>{t("kpiGroupsLabel")}</Label>
            <SelectableList
              items={options.kpiGroups.map((g) => ({ id: g.id, label: g.title, sublabel: g.id }))}
              selected={kpiGroups}
              onToggle={(id) => toggle(kpiGroups, id, setKpiGroups)}
              searchPlaceholder={t("kpiGroupsSearch")}
              emptyText={t("optionsEmpty")}
              noMatchText={t("optionsNoMatch")}
              countLabel={(count) => t("selectedCount", { count })}
            />
            <p className="text-muted-foreground text-xs">{t("kpiGroupsHint")}</p>
          </div>
        </>
      )}

      <div className="grid gap-2">
        <Label htmlFor="datasetCadence">{t("cadenceLabel")}</Label>
        <Select value={cadence} onValueChange={(v) => v && setCadence(v as string)}>
          <SelectTrigger id="datasetCadence" className="w-full">
            {/* Base UI Select.Value renders the raw value — map it to the label. */}
            <SelectValue>{(v: unknown) => cadenceLabel(String(v))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {CADENCES.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {t(`cadence.${c.key}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </FormDialog>
  );
}
