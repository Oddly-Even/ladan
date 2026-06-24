"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Checkbox } from "@/components/ui/checkbox";
import type { ProvisionLoad, ProvisionLoadFailure } from "@/lib/net/integration-fetch";

export type BaseModel = { id: string; name: string };

/**
 * Lazy base-model loader for the provisioning picker. The list is fetched once,
 * on first demand, and cached for the dialog's lifetime. An unreachable-target
 * load surfaces as a structured `loadError` (inline alert) rather than a toast;
 * any other thrown error still falls back to a toast.
 */
export function useBaseModels(
  load: () => Promise<ProvisionLoad<BaseModel>>,
  fallbackError: string,
) {
  const [baseModels, setBaseModels] = useState<BaseModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [loadError, setLoadError] = useState<ProvisionLoadFailure | null>(null);

  async function ensure() {
    if (baseModels.length > 0 || loadingModels) return;
    setLoadingModels(true);
    setLoadError(null);
    try {
      const res = await load();
      if (res.ok) setBaseModels(res.items);
      else setLoadError(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : fallbackError);
    } finally {
      setLoadingModels(false);
    }
  }

  /** Drop the cache so the next `ensure()` re-fetches (connection changed). */
  function reset() {
    setBaseModels([]);
    setLoadError(null);
  }

  return { baseModels, loadingModels, loadError, ensure, reset };
}

/**
 * The optional-extras controls (curated prompts + announcement banner). Used by
 * the Edit-content page's per-connection install toggles. `t` is bound to the
 * `OpenWebUI.extras` namespace (keys: promptsLabel/promptsHelp/bannerLabel/
 * bannerHelp). (Binding a knowledge space to a specific model is the per-grant
 * provisioning funnel's job, not a connection-wide extra.)
 */
export function ExtrasFields({
  t,
  prompts,
  onPromptsChange,
  banner,
  onBannerChange,
}: {
  t: (key: string) => string;
  prompts: boolean;
  onPromptsChange: (on: boolean) => void;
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
        <Checkbox checked={banner} onCheckedChange={(c) => onBannerChange(c === true)} />
        <span>
          <span className="font-medium">{t("bannerLabel")}</span>
          <span className="text-muted-foreground block text-xs">{t("bannerHelp")}</span>
        </span>
      </label>
    </div>
  );
}
