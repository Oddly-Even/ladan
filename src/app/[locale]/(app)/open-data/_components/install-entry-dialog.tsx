"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { Combobox } from "@base-ui/react/combobox";

import { useRouter } from "@/i18n/navigation";
import { installCatalogSourceAction, koladaDatasetOptionsAction } from "@/app/actions/sources";
import {
  allMunicipalities,
  isRegistryEmpty,
  preferredPortalFor,
  type MunicipalityClient,
} from "@/lib/municipalities.client";
import { Checkbox } from "@/components/ui/checkbox";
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
import { DATASET_CADENCE_PRESETS } from "@/lib/data-sources/cadence";
import type { GalleryEntry } from "./open-data-catalog";

export type InstallTarget = { mode: "entry"; entry: GalleryEntry } | { mode: "eservice" };

/** Sentinel value for the target-space select's auto-mint option. */
const AUTO_SPACE = "__auto__";

/** Cadence presets as select values (dataset entries only); shared with the source-row menu. */
const CADENCES = DATASET_CADENCE_PRESETS.map((p) => ({ value: String(p.minutes), key: p.key }));
const DEFAULT_CADENCE = String(DATASET_CADENCE_PRESETS[0].minutes);

type KoladaOptions = {
  kpiGroups: { id: string; title: string }[];
  municipalities: { id: string; title: string }[];
};

function muniKey(m: MunicipalityClient): string {
  return m.orgNumber ?? m.name;
}

/**
 * The minimal catalog install flow: target knowledge space (default:
 * auto-minted per-provider space) + the few parameters the entry genuinely
 * needs. Crawl/feed presets ask nothing else (their settings are the
 * verified catalog data); dataset entries carry the Kolada parameters;
 * e-services ask for the municipality.
 */
export function InstallEntryDialog({
  target,
  onClose,
  collections,
}: {
  target: InstallTarget | null;
  onClose: () => void;
  collections: { slug: string; name: string }[];
}) {
  const t = useTranslations("OpenData.install");
  const router = useRouter();
  const [space, setSpace] = useState<string>(AUTO_SPACE);
  const [runNow, setRunNow] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  // Dataset (Kolada) state. `null` = untouched ⇒ the entry label is the
  // default name (no effect needed to seed it on open).
  const [datasetName, setDatasetName] = useState<string | null>(null);
  const [municipalities, setMunicipalities] = useState<Set<string>>(new Set());
  const [kpiGroups, setKpiGroups] = useState<Set<string>>(new Set());
  const [cadence, setCadence] = useState<string>(DEFAULT_CADENCE);
  const [koladaOptions, setKoladaOptions] = useState<KoladaOptions | null>(null);
  const [koladaError, setKoladaError] = useState(false);
  // E-service state.
  const munis = useMemo(() => allMunicipalities(), []);
  const registryEmpty = useMemo(() => isRegistryEmpty(), []);
  const [selectedMuni, setSelectedMuni] = useState<MunicipalityClient | null>(null);

  const entry = target?.mode === "entry" ? target.entry : null;
  const isDataset = entry?.kind === "dataset";
  const isEservice = target?.mode === "eservice";
  const open = target !== null;

  // The auto-minted space the install would create (or reuse).
  const autoSpaceName = isEservice
    ? selectedMuni
      ? t("spaceAutoEservice", { name: selectedMuni.name })
      : t("spaceAutoEservicePending")
    : (entry?.provider ?? "");

  // Kolada option lists, fetched once per dialog open for dataset entries.
  useEffect(() => {
    if (!open || !isDataset || koladaOptions) return;
    let cancelled = false;
    koladaDatasetOptionsAction()
      .then((res) => {
        if (!cancelled) setKoladaOptions(res);
      })
      .catch(() => {
        if (!cancelled) setKoladaError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isDataset, koladaOptions]);

  function close() {
    onClose();
    setTimeout(() => {
      setSpace(AUTO_SPACE);
      setRunNow(true);
      setDatasetName(null);
      setMunicipalities(new Set());
      setKpiGroups(new Set());
      setCadence(DEFAULT_CADENCE);
      setSelectedMuni(null);
      setSubmitting(false);
    }, 200);
  }

  function toggle(set: Set<string>, id: string, apply: (next: Set<string>) => void) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    apply(next);
  }

  const portalUrl = selectedMuni ? preferredPortalFor(selectedMuni) : null;
  const effectiveDatasetName = datasetName ?? entry?.label ?? "";

  const submitDisabled = isDataset
    ? !effectiveDatasetName.trim() || municipalities.size === 0 || kpiGroups.size === 0
    : isEservice
      ? !selectedMuni || !portalUrl
      : false;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    setSubmitting(true);
    try {
      const collectionSlug = space === AUTO_SPACE ? undefined : space;
      if (isEservice) {
        await installCatalogSourceAction({
          kind: "eservice",
          url: portalUrl!,
          name: selectedMuni!.name,
          collectionSlug,
          runNow,
        });
      } else if (isDataset) {
        await installCatalogSourceAction({
          kind: "dataset",
          entryId: entry!.id,
          name: effectiveDatasetName,
          municipalityCodes: [...municipalities],
          kpiGroupIds: [...kpiGroups],
          refreshIntervalMinutes: Number(cadence),
          collectionSlug,
        });
      } else {
        await installCatalogSourceAction({
          kind: "entry",
          entryId: entry!.id,
          collectionSlug,
          runNow,
        });
      }
      toast.success(t("toastSuccess"));
      close();
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  const cadenceLabel = (value: string) =>
    t(`cadence.${CADENCES.find((c) => c.value === value)?.key ?? "daily"}`);

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? undefined : close())}
      contentClassName="sm:max-w-lg"
      title={isEservice ? t("eserviceTitle") : (entry?.label ?? "")}
      description={isEservice ? t("eserviceDescription") : (entry?.description ?? "")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("submitting") : t("submit")}
      submitting={submitting}
      submitDisabled={submitDisabled}
    >
      {isEservice ? (
        <div className="grid gap-2">
          <Label htmlFor="installMuni">{t("eserviceMuniLabel")}</Label>
          <Combobox.Root
            items={munis}
            value={selectedMuni}
            onValueChange={(m) => setSelectedMuni(m as MunicipalityClient | null)}
            itemToStringLabel={(m) => (m as MunicipalityClient).name}
            isItemEqualToValue={(a, b) =>
              muniKey(a as MunicipalityClient) === muniKey(b as MunicipalityClient)
            }
          >
            <Combobox.Input
              id="installMuni"
              placeholder={t("eserviceMuniPlaceholder")}
              autoComplete="off"
              className="border-border bg-background focus-visible:ring-brand-ring placeholder:text-muted-foreground flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Combobox.Portal>
              <Combobox.Positioner sideOffset={4} className="z-60 w-(--anchor-width)">
                <Combobox.Popup className="border-border bg-popover text-popover-foreground max-h-60 overflow-y-auto rounded-md border text-sm shadow-md">
                  <Combobox.List className="grid">
                    {(item: unknown) => {
                      const m = item as MunicipalityClient;
                      return (
                        <Combobox.Item
                          key={muniKey(m)}
                          value={m}
                          className="data-highlighted:bg-muted flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2 outline-none"
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="font-medium">{m.name}</span>
                            <Combobox.ItemIndicator>
                              <Check className="size-3" />
                            </Combobox.ItemIndicator>
                          </div>
                          {m.portalCandidates[0] ? (
                            <span className="text-muted-foreground font-mono text-xs">
                              {m.portalCandidates[0]}
                            </span>
                          ) : null}
                        </Combobox.Item>
                      );
                    }}
                  </Combobox.List>
                  <Combobox.Empty className="text-muted-foreground px-3 py-2 text-xs">
                    {t("eserviceMuniNoMatches")}
                  </Combobox.Empty>
                </Combobox.Popup>
              </Combobox.Positioner>
            </Combobox.Portal>
          </Combobox.Root>
          {registryEmpty ? (
            <p className="text-muted-foreground text-xs">{t("eserviceRegistryEmpty")}</p>
          ) : null}
          {selectedMuni ? (
            portalUrl ? (
              <p className="text-muted-foreground font-mono text-xs break-all">{portalUrl}</p>
            ) : (
              <p className="text-destructive text-xs">{t("eserviceNoPortal")}</p>
            )
          ) : null}
        </div>
      ) : null}

      {isDataset ? (
        <>
          <div className="grid gap-2">
            <Label htmlFor="installDatasetName">{t("dataset.nameLabel")}</Label>
            <InputGroup>
              <InputGroupInput
                id="installDatasetName"
                required
                value={effectiveDatasetName}
                onChange={(e) => setDatasetName(e.target.value)}
              />
            </InputGroup>
          </div>
          {koladaError ? (
            <p className="text-destructive text-sm">{t("dataset.optionsError")}</p>
          ) : !koladaOptions ? (
            <div className="grid gap-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : (
            <>
              <div className="grid gap-2">
                <Label>{t("dataset.municipalitiesLabel")}</Label>
                <SelectableList
                  items={koladaOptions.municipalities.map((m) => ({
                    id: m.id,
                    label: m.title,
                    sublabel: m.id,
                  }))}
                  selected={municipalities}
                  onToggle={(id) => toggle(municipalities, id, setMunicipalities)}
                  searchPlaceholder={t("dataset.municipalitiesSearch")}
                  emptyText={t("dataset.optionsEmpty")}
                  noMatchText={t("dataset.optionsNoMatch")}
                  countLabel={(count) => t("dataset.selectedCount", { count })}
                />
              </div>
              <div className="grid gap-2">
                <Label>{t("dataset.kpiGroupsLabel")}</Label>
                <SelectableList
                  items={koladaOptions.kpiGroups.map((g) => ({
                    id: g.id,
                    label: g.title,
                    sublabel: g.id,
                  }))}
                  selected={kpiGroups}
                  onToggle={(id) => toggle(kpiGroups, id, setKpiGroups)}
                  searchPlaceholder={t("dataset.kpiGroupsSearch")}
                  emptyText={t("dataset.optionsEmpty")}
                  noMatchText={t("dataset.optionsNoMatch")}
                  countLabel={(count) => t("dataset.selectedCount", { count })}
                />
                <p className="text-muted-foreground text-xs">{t("dataset.kpiGroupsHint")}</p>
              </div>
            </>
          )}
          <div className="grid gap-2">
            <Label htmlFor="installCadence">{t("dataset.cadenceLabel")}</Label>
            <Select value={cadence} onValueChange={(v) => v && setCadence(v as string)}>
              <SelectTrigger id="installCadence" className="w-full">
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
        </>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor="installSpace">{t("spaceLabel")}</Label>
        <Select value={space} onValueChange={(v) => v && setSpace(v as string)}>
          <SelectTrigger id="installSpace" className="w-full">
            {/* Base UI Select.Value renders the raw value — map it to the label. */}
            <SelectValue>
              {(v: unknown) =>
                v === AUTO_SPACE
                  ? t("spaceAuto", { name: autoSpaceName })
                  : (collections.find((c) => c.slug === v)?.name ?? String(v))
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO_SPACE}>{t("spaceAuto", { name: autoSpaceName })}</SelectItem>
            {collections.map((c) => (
              <SelectItem key={c.slug} value={c.slug}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">{t("spaceHint")}</p>
      </div>

      {!isDataset ? (
        <div className="flex items-center gap-2">
          <Checkbox
            id="installRunNow"
            checked={runNow}
            onCheckedChange={(checked) => setRunNow(checked === true)}
          />
          <Label htmlFor="installRunNow" className="cursor-pointer">
            {t("runNowLabel")}
          </Label>
        </div>
      ) : null}
    </FormDialog>
  );
}
