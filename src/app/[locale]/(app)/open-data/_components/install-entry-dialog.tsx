"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, Database } from "lucide-react";
import { Combobox } from "@base-ui/react/combobox";

import { useRouter } from "@/i18n/navigation";
import { installCatalogSourceAction, updateDatasetSourceAction } from "@/app/actions/sources";
import {
  allMunicipalities,
  isRegistryEmpty,
  preferredPortalFor,
  type MunicipalityClient,
} from "@/lib/municipalities.client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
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
import {
  WizardRail,
  WizardReviewRow,
  WizardStepHeader,
  type WizardStepItem,
} from "@/app/[locale]/(app)/_components/wizard";
import { ChainStrip, type ChainCellDef } from "@/app/[locale]/(app)/_components/chain-strip";
import { Link } from "@/i18n/navigation";
import type { DatasetProviderId } from "@/lib/source-catalog";
import type { GalleryEntry } from "./open-data-catalog";
import { KoladaParams } from "./dataset-params/kolada";
import { ScbParams } from "./dataset-params/scb";
import { SocialstyrelsenParams } from "./dataset-params/socialstyrelsen";
import type { DatasetParamsPayload, DatasetParamsState } from "./dataset-params/types";

/** Install target for the non-dataset flows (feed/crawl preset or e-service). */
export type InstallTarget = { mode: "entry"; entry: GalleryEntry } | { mode: "eservice" };

/** Pre-loaded dataset source for the edit flow (from loadDatasetSourceForEditAction). */
export type EditDatasetTarget = {
  sourceId: string;
  collectionSlug: string;
  title: string;
  provider: DatasetProviderId;
  name: string;
  refreshIntervalMinutes: number;
  initial: DatasetParamsPayload;
};

/** Sentinel value for the target-space select's auto-mint option. */
const AUTO_SPACE = "__auto__";

/** What the completion step needs from `installCatalogSourceAction`'s result. */
type InstallDoneResult = { collectionSlug: string; collectionName: string; title: string };

/**
 * Terminal step after a successful install — closes the loop that used to end
 * in a bare toast: names the target kunskapsyta, places the new source on the
 * källa→yta→åtkomst→verktyg chain, and hands the operator to the space page,
 * whose chain strip owns the "Gör den sökbar" continuation. Routing there
 * (instead of nesting the grant wizard here) keeps this dialog single-modal.
 */
function InstallDoneStep({
  result,
  isDataset,
  onDone,
  returnTo,
}: {
  result: InstallDoneResult;
  isDataset: boolean;
  onDone: () => void;
  /** Set when a source picker linked here — the primary action goes back. */
  returnTo?: string;
}) {
  const t = useTranslations("OpenData.install.done");
  const cells: ChainCellDef[] = [
    { key: "source", tone: "ok", line: result.title },
    { key: "space", tone: "ok", line: result.collectionName },
    { key: "access", tone: "muted", line: t("cellAccess") },
    { key: "tools", tone: "muted", line: t("cellTools") },
  ];
  return (
    <div className="grid content-start gap-5">
      <div className="grid gap-2">
        <div className="flex items-center gap-2.5">
          <div className="bg-success-muted flex size-8 shrink-0 items-center justify-center rounded-full">
            <Check className="text-success size-[18px]" aria-hidden />
          </div>
          <h2 className="font-heading text-lg leading-tight font-medium">{t("title")}</h2>
        </div>
        <p className="text-muted-foreground text-[14px] leading-[1.55]">
          {t("body", { space: result.collectionName })}
        </p>
      </div>

      <div className="border-border bg-card rounded-lg border px-3.5 py-2.5">
        <ChainStrip variant="compact" aria-label={t("chainLabel")} cells={cells} />
      </div>

      <div className="grid gap-1.5">
        {isDataset ? (
          <p className="text-muted-foreground text-[13px] leading-snug">{t("datasetPending")}</p>
        ) : null}
        <p className="text-muted-foreground text-[13px] leading-snug">{t("nextHint")}</p>
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("close")}
        </Button>
        <Button
          variant={returnTo ? "outline" : "default"}
          nativeButton={false}
          render={<Link href={`/collections/${result.collectionSlug}`} />}
        >
          {t("openSpace")}
        </Button>
        {returnTo ? (
          <Button nativeButton={false} render={<Link href={returnTo} />}>
            {t("backTo")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Cadence presets in minutes (dataset entries only). */
const CADENCES = [
  { value: String(24 * 60), key: "daily" },
  { value: String(7 * 24 * 60), key: "weekly" },
  { value: String(30 * 24 * 60), key: "monthly" },
] as const;

const DATASET_PARAMS = {
  kolada: KoladaParams,
  scb: ScbParams,
  socialstyrelsen: SocialstyrelsenParams,
} as const;

const EMPTY_PARAMS: DatasetParamsState = { complete: false, payload: {} };

function muniKey(m: MunicipalityClient): string {
  return m.orgNumber ?? m.name;
}

type SpaceOption = { slug: string; name: string };

/** Shared target-space picker (auto-mint sentinel + existing spaces). */
function TargetSpaceField({
  value,
  onChange,
  collections,
  autoSpaceName,
}: {
  value: string;
  onChange: (value: string) => void;
  collections: SpaceOption[];
  autoSpaceName: string;
}) {
  const t = useTranslations("OpenData.install");
  return (
    <div className="grid gap-2">
      <Label htmlFor="installSpace">{t("spaceLabel")}</Label>
      <Select value={value} onValueChange={(v) => v && onChange(v as string)}>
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
  );
}

/**
 * The non-dataset install flows as a single polished pane: a feed/crawl preset
 * (just target space + run-now — the entry IS the verified config) or an
 * e-service portal (municipality picker + space). Dataset entries get their own
 * step wizard (`DatasetWizardDialog`).
 */
export function SimpleInstallDialog({
  target,
  onClose,
  collections,
  defaultCollectionSlug,
  returnTo,
}: {
  target: InstallTarget | null;
  onClose: () => void;
  collections: SpaceOption[];
  defaultCollectionSlug?: string;
  returnTo?: string;
}) {
  const t = useTranslations("OpenData.install");
  const router = useRouter();
  const [space, setSpace] = useState<string>(defaultCollectionSlug ?? AUTO_SPACE);
  const [runNow, setRunNow] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<InstallDoneResult | null>(null);
  const munis = useMemo(() => allMunicipalities(), []);
  const registryEmpty = useMemo(() => isRegistryEmpty(), []);
  const [selectedMuni, setSelectedMuni] = useState<MunicipalityClient | null>(null);

  const entry = target?.mode === "entry" ? target.entry : null;
  const isEservice = target?.mode === "eservice";
  const open = target !== null;

  const autoSpaceName = isEservice
    ? selectedMuni
      ? t("spaceAutoEservice", { name: selectedMuni.name })
      : t("spaceAutoEservicePending")
    : (entry?.provider ?? "");

  function close() {
    onClose();
    setTimeout(() => {
      setSpace(defaultCollectionSlug ?? AUTO_SPACE);
      setRunNow(true);
      setSelectedMuni(null);
      setSubmitting(false);
      setDone(null);
    }, 200);
  }

  const portalUrl = selectedMuni ? preferredPortalFor(selectedMuni) : null;
  const submitDisabled = isEservice ? !selectedMuni || !portalUrl : false;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    setSubmitting(true);
    try {
      const collectionSlug = space === AUTO_SPACE ? undefined : space;
      const result = isEservice
        ? await installCatalogSourceAction({
            kind: "eservice",
            url: portalUrl!,
            name: selectedMuni!.name,
            collectionSlug,
            runNow,
          })
        : await installCatalogSourceAction({
            kind: "entry",
            entryId: entry!.id,
            collectionSlug,
            runNow,
          });
      // Swap to the completion step instead of closing on a toast — the step
      // names the target space and points at the expose continuation there.
      setDone(result);
      setSubmitting(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
        <DialogContent className="sm:max-w-lg">
          <InstallDoneStep result={done} isDataset={false} onDone={close} returnTo={returnTo} />
        </DialogContent>
      </Dialog>
    );
  }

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
              className="border-border bg-background focus-visible:ring-brand-ring placeholder:text-muted-foreground flex h-(--control-h) w-full rounded-lg border px-(--control-px) py-1 text-(length:--control-text) transition-colors focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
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

      <TargetSpaceField
        value={space}
        onChange={setSpace}
        collections={collections}
        autoSpaceName={autoSpaceName}
      />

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
    </FormDialog>
  );
}

/**
 * Dataset install + edit as a step wizard (Urval → Namn & uppdatering →
 * Kunskapsyta). Edit mode pre-seeds the provider params, drops the target-space
 * step (the space is fixed), and saves via `updateDatasetSourceAction`. The body
 * unmounts with the dialog, so its step state resets per open.
 */
export function DatasetWizardDialog({
  install,
  edit,
  onClose,
  collections,
  defaultCollectionSlug,
  returnTo,
}: {
  install: GalleryEntry | null;
  edit: EditDatasetTarget | null;
  onClose: () => void;
  collections: SpaceOption[];
  defaultCollectionSlug?: string;
  returnTo?: string;
}) {
  const open = install !== null || edit !== null;
  // Held here (not in the body) so the dialog can swap the tall wizard frame
  // for the compact completion card after a successful install.
  const [done, setDone] = useState<InstallDoneResult | null>(null);

  function close() {
    onClose();
    setTimeout(() => setDone(null), 200);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        className={
          done
            ? "sm:max-w-lg"
            : "flex h-[min(90vh,720px)] max-h-[90vh] flex-col overflow-hidden p-0 sm:max-w-2xl"
        }
      >
        {open ? (
          done ? (
            <InstallDoneStep result={done} isDataset onDone={close} returnTo={returnTo} />
          ) : (
            <DatasetWizardBody
              install={install}
              edit={edit}
              onClose={close}
              onInstalled={setDone}
              collections={collections}
              defaultCollectionSlug={defaultCollectionSlug}
            />
          )
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DatasetWizardBody({
  install,
  edit,
  onClose,
  onInstalled,
  collections,
  defaultCollectionSlug,
}: {
  install: GalleryEntry | null;
  edit: EditDatasetTarget | null;
  onClose: () => void;
  /** Successful install → the dialog swaps to the completion step. */
  onInstalled: (result: InstallDoneResult) => void;
  collections: SpaceOption[];
  defaultCollectionSlug?: string;
}) {
  const t = useTranslations("OpenData.install");
  const tw = useTranslations("OpenData.install.wizard");
  const td = useTranslations("OpenData.install.dataset");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const isEdit = edit !== null;
  const providerId = (edit ? edit.provider : install?.providerId) as DatasetProviderId;
  const DatasetParamsSection = DATASET_PARAMS[providerId];
  const title = edit ? edit.title : (install?.label ?? "");

  const totalSteps = isEdit ? 2 : 3;
  const [step, setStep] = useState(1);
  const [params, setParams] = useState<DatasetParamsState>(() =>
    edit ? { complete: true, payload: edit.initial } : EMPTY_PARAMS,
  );
  const [name, setName] = useState(() => (edit ? edit.name : (install?.label ?? "")));
  const [cadence, setCadence] = useState(() =>
    edit ? String(edit.refreshIntervalMinutes) : CADENCES[0].value,
  );
  const [space, setSpace] = useState(defaultCollectionSlug ?? AUTO_SPACE);
  const [submitting, setSubmitting] = useState(false);

  const nameValid = name.trim().length > 0;
  const canSubmit = params.complete && nameValid;

  const cadenceLabel = (value: string) =>
    t(`cadence.${CADENCES.find((c) => c.value === value)?.key ?? "daily"}`);
  const spaceName =
    space === AUTO_SPACE
      ? (install?.provider ?? "")
      : (collections.find((c) => c.slug === space)?.name ?? space);

  const railSteps: WizardStepItem[] = [
    { value: 1, title: tw("stepParams"), description: tw("stepParamsShort") },
    { value: 2, title: tw("stepSchedule"), description: tw("stepScheduleShort") },
    ...(isEdit ? [] : [{ value: 3, title: tw("stepSpace"), description: tw("stepSpaceShort") }]),
  ];

  function goNext() {
    if (step === 1 && !params.complete) return;
    if (step === 2 && !nameValid) return;
    setStep(step + 1);
  }

  async function submit() {
    setSubmitting(true);
    try {
      if (isEdit) {
        await updateDatasetSourceAction(
          {
            id: edit!.sourceId,
            provider: edit!.provider,
            name: name.trim(),
            refreshIntervalMinutes: Number(cadence),
            ...params.payload,
          },
          edit!.collectionSlug,
        );
        toast.success(tw("toastUpdated"));
        onClose();
        router.refresh();
      } else {
        const result = await installCatalogSourceAction({
          kind: "dataset",
          entryId: install!.id,
          name: name.trim(),
          refreshIntervalMinutes: Number(cadence),
          collectionSlug: space === AUTO_SPACE ? undefined : space,
          ...params.payload,
        });
        // Swap to the completion step instead of closing on a toast — the
        // step names the target space and points at the expose continuation.
        router.refresh();
        onInstalled(result);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
      setSubmitting(false);
    }
  }

  const isFinal = step === totalSteps;

  return (
    <div className="grid min-h-0 flex-1 md:grid-cols-[220px_minmax(0,1fr)]">
      <aside className="bg-surface-2/55 border-border flex min-h-0 flex-col gap-5 border-b p-5 md:border-r md:border-b-0">
        <div className="grid gap-2 pr-8 md:pr-0">
          <div className="bg-background ring-border flex size-9 items-center justify-center rounded-lg ring-1">
            <Database className="text-brand size-4" />
          </div>
          <div className="grid gap-1">
            <div className="font-heading text-base leading-tight font-medium">
              {isEdit ? tw("editTitle") : title}
            </div>
            <p className="text-muted-foreground text-xs leading-relaxed">
              {isEdit ? tw("editSubtitle") : tw("installCreateSubtitle")}
            </p>
          </div>
        </div>
        <WizardRail steps={railSteps} current={step} onStepSelect={(s) => setStep(s)} />
      </aside>

      <div className="grid min-h-0 grid-rows-[1fr_auto]">
        <div className="min-h-0 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
          {step === 1 ? (
            <div className="grid gap-5">
              <WizardStepHeader
                title={tw("stepParams")}
                description={tw("stepParamsDesc")}
                indicator={tw("stepIndicator", { current: 1, total: totalSteps })}
              />
              {DatasetParamsSection ? (
                <DatasetParamsSection open onChange={setParams} initial={edit?.initial} />
              ) : null}
            </div>
          ) : null}

          {step === 2 ? (
            <div className="grid gap-5">
              <WizardStepHeader
                title={tw("stepSchedule")}
                description={tw("stepScheduleDesc")}
                indicator={tw("stepIndicator", { current: 2, total: totalSteps })}
              />
              <div className="grid gap-2">
                <Label htmlFor="installDatasetName">{td("nameLabel")}</Label>
                <InputGroup>
                  <InputGroupInput
                    id="installDatasetName"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </InputGroup>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="installCadence">{td("cadenceLabel")}</Label>
                <Select value={cadence} onValueChange={(v) => v && setCadence(v as string)}>
                  <SelectTrigger id="installCadence" className="w-full">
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
              {isEdit ? (
                <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                  <WizardReviewRow label={tw("reviewName")} value={name.trim() || "—"} />
                  <WizardReviewRow label={tw("reviewCadence")} value={cadenceLabel(cadence)} />
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 3 && !isEdit ? (
            <div className="grid gap-5">
              <WizardStepHeader
                title={tw("stepSpace")}
                description={tw("stepSpaceDesc")}
                indicator={tw("stepIndicator", { current: 3, total: totalSteps })}
              />
              <TargetSpaceField
                value={space}
                onChange={setSpace}
                collections={collections}
                autoSpaceName={install?.provider ?? ""}
              />
              <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
                <WizardReviewRow label={tw("reviewName")} value={name.trim() || "—"} />
                <WizardReviewRow label={tw("reviewCadence")} value={cadenceLabel(cadence)} />
                <WizardReviewRow label={tw("reviewSpace")} value={spaceName} />
              </div>
            </div>
          ) : null}
        </div>

        <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            onClick={() => (step === 1 ? onClose() : setStep(step - 1))}
            disabled={submitting}
          >
            {step === 1 ? tCommon("cancel") : tw("back")}
          </Button>
          {isFinal ? (
            <Button type="button" onClick={submit} disabled={submitting || !canSubmit}>
              {submitting
                ? isEdit
                  ? tw("saving")
                  : t("submitting")
                : isEdit
                  ? tw("save")
                  : t("submit")}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={goNext}
              disabled={(step === 1 && !params.complete) || (step === 2 && !nameValid)}
            >
              {tw("next")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
