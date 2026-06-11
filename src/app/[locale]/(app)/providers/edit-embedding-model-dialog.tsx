"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ArrowLeftRight } from "lucide-react";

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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  setEmbeddingModelDefaultAction,
  updateEmbeddingModelAction,
} from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import { CUSTOM_PREFIX_ID, PREFIX_PRESETS, matchPrefixPreset } from "./embedding-prefix-presets";
import { formatPriceForInput } from "./format-price";
import { StandbyProviderSection, type StandbyCredentialOption } from "./standby-provider-section";

export type EditableEmbeddingModel = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
  chunkSize: number;
  chunkOverlap: number;
  passagePrefix: string;
  queryPrefix: string;
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
  providerCredentialId: string;
  standbyProviderCredentialId: string | null;
  standbyModelName: string | null;
};

export function EditEmbeddingModelDialog(props: {
  model: EditableEmbeddingModel & { isDefault: boolean };
  credentials: StandbyCredentialOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, shows the migrate section; closes this dialog and opens the migration flow. */
  onRequestMigrate?: () => void;
}) {
  const { model, open, onOpenChange } = props;
  // Mount the form only while open + key on model.id so reopening / switching
  // model gives a fresh state slate seeded from current props.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Wide two-column dialog: this form has enough sections that the
          default narrow dialog scrolls forever. Capped to the viewport with
          internal scroll so small screens never clip the header/footer. */}
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        {open ? <EditEmbeddingModelForm key={model.id} {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditEmbeddingModelForm({
  model,
  credentials,
  onOpenChange,
  onRequestMigrate,
}: {
  model: EditableEmbeddingModel & { isDefault: boolean };
  credentials: StandbyCredentialOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRequestMigrate?: () => void;
}) {
  const t = useTranslations("Providers.embedding");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [settingDefault, setSettingDefault] = useState(false);
  const [name, setName] = useState(model.name);
  const [chunkSize, setChunkSize] = useState(model.chunkSize);
  const [chunkOverlap, setChunkOverlap] = useState(model.chunkOverlap);
  const [prefixPreset, setPrefixPreset] = useState(() =>
    matchPrefixPreset(model.passagePrefix, model.queryPrefix),
  );
  const [passagePrefix, setPassagePrefix] = useState(model.passagePrefix);
  const [queryPrefix, setQueryPrefix] = useState(model.queryPrefix);
  // Pricing block — empty string in the input means "no price set" and
  // translates to null when patching. The currency dropdown defaults to
  // USD only so an operator who fills in a price has a sensible starting
  // currency; if they leave the price blank we send null + null.
  const [pricingCurrency, setPricingCurrency] = useState<string>(model.pricingCurrency ?? "USD");
  const [inputPrice, setInputPrice] = useState<string>(
    formatPriceForInput(model.inputPricePerMillion),
  );
  const [submitting, setSubmitting] = useState(false);

  function applyPrefixPreset(id: string) {
    setPrefixPreset(id);
    if (id === CUSTOM_PREFIX_ID) return;
    const preset = PREFIX_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPassagePrefix(preset.passagePrefix);
    setQueryPrefix(preset.queryPrefix);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const patch: Record<string, unknown> = {};
      if (name !== model.name) patch.name = name;
      if (chunkSize !== model.chunkSize) patch.chunkSize = chunkSize;
      if (chunkOverlap !== model.chunkOverlap) patch.chunkOverlap = chunkOverlap;
      if (passagePrefix !== model.passagePrefix) patch.passagePrefix = passagePrefix;
      if (queryPrefix !== model.queryPrefix) patch.queryPrefix = queryPrefix;
      // Pricing: empty input → null + null (both fields together). Filled →
      // currency + decimal string. We only include the keys when they
      // changed so unrelated patches stay narrow. The stored value is
      // padded to 8 fractional digits; normalize before comparing so a
      // no-op open + save doesn't generate a spurious patch.
      const nextPrice = inputPrice.trim() || null;
      const nextCurrency = nextPrice ? pricingCurrency : null;
      const trimmedStored = formatPriceForInput(model.inputPricePerMillion) || null;
      if (nextPrice !== trimmedStored) patch.inputPricePerMillion = nextPrice;
      if (nextCurrency !== model.pricingCurrency) patch.pricingCurrency = nextCurrency;
      if (Object.keys(patch).length === 0) {
        toast.info(t("toastNothingChanged"));
        onOpenChange(false);
        return;
      }
      await updateEmbeddingModelAction(model.id, patch);
      toast.success(t("toastUpdated"));
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  // Default is exclusive and set-only — toggling on promotes this model; there
  // is no "un-default" (you make another model the default instead). Fires the
  // dedicated action immediately, independent of the form's Save button.
  async function onSetDefault() {
    if (model.isDefault || settingDefault) return;
    setSettingDefault(true);
    try {
      await setEmbeddingModelDefaultAction(model.id);
      toast.success(t("row.toastSetDefault", { name: model.name }));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("row.toastSetDefaultFailed"));
    } finally {
      setSettingDefault(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("editTitle")}</DialogTitle>
        <DialogDescription>
          {t.rich("editDescription", {
            modelName: model.modelName,
            dim: model.dim,
            code: (chunks) => <code className="font-mono">{chunks}</code>,
          })}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={onSubmit} className="grid gap-4">
        <div className="flex items-center justify-between gap-4">
          <div className="grid gap-0.5">
            <Label htmlFor="edit-default">{t("row.setDefault")}</Label>
            <p className="text-muted-foreground text-xs">{t("setDefaultHelp")}</p>
          </div>
          <Switch
            id="edit-default"
            checked={model.isDefault}
            disabled={model.isDefault || settingDefault}
            onCheckedChange={(checked) => {
              if (checked) void onSetDefault();
            }}
          />
        </div>
        <div className="grid items-start gap-4 sm:grid-cols-2 sm:gap-x-6">
          <div className="grid content-start gap-4">
            <div className="grid gap-2">
              <Label htmlFor="edit-name">{t("displayNameLabel")}</Label>
              <Input
                id="edit-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="grid gap-2">
                <Label htmlFor="edit-chunkSize">{t("chunkSizeLabel")}</Label>
                <Input
                  id="edit-chunkSize"
                  type="number"
                  min={64}
                  max={8000}
                  value={chunkSize}
                  onChange={(e) => setChunkSize(Number.parseInt(e.target.value, 10))}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="edit-chunkOverlap">{t("chunkOverlapLabel")}</Label>
                <Input
                  id="edit-chunkOverlap"
                  type="number"
                  min={0}
                  max={2000}
                  value={chunkOverlap}
                  onChange={(e) => setChunkOverlap(Number.parseInt(e.target.value, 10))}
                />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>{t("pricingLabel")}</Label>
              <div className="grid grid-cols-[6rem_1fr] gap-2">
                <Select value={pricingCurrency} onValueChange={(v) => v && setPricingCurrency(v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRICING_CURRENCIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  type="text"
                  inputMode="decimal"
                  placeholder={t("pricingPlaceholder")}
                  value={inputPrice}
                  onChange={(e) => setInputPrice(e.target.value)}
                />
              </div>
              <p className="text-muted-foreground text-xs">{t("editPricingHelp")}</p>
            </div>
          </div>

          <div className="grid content-start gap-4">
            <div className="grid gap-2">
              <Label htmlFor="edit-prefixPreset">{t("prefixPresetLabel")}</Label>
              <Select value={prefixPreset} onValueChange={(v) => v && applyPrefixPreset(v)}>
                <SelectTrigger id="edit-prefixPreset" className="w-full">
                  <SelectValue placeholder={t("prefixPresetPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {PREFIX_PRESETS.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_PREFIX_ID}>{t("prefixCustom")}</SelectItem>
                </SelectContent>
              </Select>
              {prefixPreset === CUSTOM_PREFIX_ID ? (
                <p className="text-muted-foreground text-xs">{t("prefixCustomHelp")}</p>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {PREFIX_PRESETS.find((p) => p.id === prefixPreset)?.description}
                </p>
              )}
            </div>

            {prefixPreset === CUSTOM_PREFIX_ID ? (
              <>
                <div className="grid gap-2">
                  <Label htmlFor="edit-passagePrefix">{t("passagePrefixLabel")}</Label>
                  <Textarea
                    id="edit-passagePrefix"
                    rows={2}
                    placeholder={t("passagePrefixPlaceholder")}
                    value={passagePrefix}
                    onChange={(e) => setPassagePrefix(e.target.value)}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-queryPrefix">{t("queryPrefixLabel")}</Label>
                  <Textarea
                    id="edit-queryPrefix"
                    rows={2}
                    placeholder={t("queryPrefixPlaceholder")}
                    value={queryPrefix}
                    onChange={(e) => setQueryPrefix(e.target.value)}
                  />
                  <p className="text-muted-foreground text-xs">{t("queryPrefixHelp")}</p>
                </div>
              </>
            ) : null}
          </div>
        </div>

        <StandbyProviderSection
          kind="embedding"
          modelId={model.id}
          modelName={model.modelName}
          activeCredentialId={model.providerCredentialId}
          standbyCredentialId={model.standbyProviderCredentialId}
          standbyModelName={model.standbyModelName}
          credentials={credentials}
        />

        {onRequestMigrate ? (
          <div className="flex items-center justify-between gap-4 border-t pt-4">
            <p className="text-muted-foreground text-xs">{t("row.migrate")}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={onRequestMigrate}
            >
              <ArrowLeftRight />
              {t("row.migrateAction")}
            </Button>
          </div>
        ) : null}

        <p className="text-muted-foreground text-xs">{t("editFootnote")}</p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" disabled={submitting || !name}>
            {submitting ? tCommon("saving") : tCommon("save")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
