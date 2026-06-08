"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type BaseModel = { id: string; name: string };

/**
 * Lazy base-model loader shared by the pair dialog and the setup wizard. The
 * caller supplies *how* to fetch — by stored connection id (pair button) or by
 * cleartext credentials (wizard, where the connection isn't persisted yet). The
 * list is fetched once, on first demand, and cached for the dialog's lifetime.
 */
export function useBaseModels(load: () => Promise<BaseModel[]>, fallbackError: string) {
  const [baseModels, setBaseModels] = useState<BaseModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  async function ensure() {
    if (baseModels.length > 0 || loadingModels) return;
    setLoadingModels(true);
    try {
      setBaseModels(await load());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : fallbackError);
    } finally {
      setLoadingModels(false);
    }
  }

  /** Drop the cache so the next `ensure()` re-fetches (creds changed in the wizard). */
  function reset() {
    setBaseModels([]);
  }

  return { baseModels, loadingModels, ensure, reset };
}

/**
 * The three optional-extras controls (curated prompts, turnkey assistant + base
 * model, announcement banner). Shared by the pair dialog, the post-pairing
 * "manage extras" dialog, and the setup wizard so they never drift. `t` is bound
 * to the `OpenWebUI.pair` namespace by every caller.
 */
export function ExtrasFields({
  t,
  prompts,
  onPromptsChange,
  assistant,
  onAssistantToggle,
  baseModelId,
  onBaseModelChange,
  baseModels,
  loadingModels,
  banner,
  onBannerChange,
}: {
  t: (key: string) => string;
  prompts: boolean;
  onPromptsChange: (on: boolean) => void;
  assistant: boolean;
  onAssistantToggle: (on: boolean) => void;
  baseModelId: string;
  onBaseModelChange: (id: string) => void;
  baseModels: BaseModel[];
  loadingModels: boolean;
  banner: boolean;
  onBannerChange: (on: boolean) => void;
}) {
  return (
    <div className="grid gap-2">
      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
        <Checkbox checked={prompts} onCheckedChange={(c) => onPromptsChange(c === true)} />
        <span>
          <span className="font-medium">{t("promptsLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("promptsHelp")}</span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
        <Checkbox checked={assistant} onCheckedChange={(c) => onAssistantToggle(c === true)} />
        <span>
          <span className="font-medium">{t("assistantLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("assistantHelp")}</span>
        </span>
      </label>
      {assistant && (
        <div className="grid gap-1.5 pl-7">
          <Label htmlFor="base-model">{t("baseModelLabel")}</Label>
          <Select
            value={baseModelId}
            onValueChange={(v) => onBaseModelChange(v ?? "")}
            disabled={loadingModels}
          >
            <SelectTrigger id="base-model" className="w-full min-w-0 overflow-hidden">
              <SelectValue
                placeholder={loadingModels ? t("baseModelLoading") : t("baseModelPlaceholder")}
              >
                {(value: unknown) =>
                  baseModels.find((m) => m.id === value)?.name ??
                  (loadingModels ? t("baseModelLoading") : t("baseModelPlaceholder"))
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {baseModels.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
        <Checkbox checked={banner} onCheckedChange={(c) => onBannerChange(c === true)} />
        <span>
          <span className="font-medium">{t("bannerLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("bannerHelp")}</span>
        </span>
      </label>
    </div>
  );
}
