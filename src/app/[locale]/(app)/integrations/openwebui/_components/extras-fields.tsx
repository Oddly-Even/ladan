"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Checkbox } from "@/components/ui/checkbox";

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
 * The optional-extras controls (curated prompts + announcement banner). Shared by
 * the pair dialog, the post-pairing "manage extras" dialog, and the setup wizard
 * so they never drift. `t` is bound to the `OpenWebUI.pair` namespace by every
 * caller. (Binding a knowledge space to a specific model is the per-grant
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
