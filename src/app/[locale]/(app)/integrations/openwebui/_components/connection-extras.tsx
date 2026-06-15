"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { updateOpenWebUiProvisioningAction } from "@/app/actions/openwebui";
import { ExtrasFields } from "./extras-fields";

export type ConnectionExtrasRow = {
  id: string;
  label: string;
  prompts: boolean;
  banner: boolean;
};

/**
 * Per-connection install toggles for the optional OpenWebUI extras (the curated
 * knowledge slash-commands and the announcement banner). The extras' TEXT is
 * deployment-wide (edited in the cards above); whether to push them into a given
 * OpenWebUI instance is per-connection, so it lives here next to that text.
 * Toggling reconciles the connection via `updateProvisioning` (callback key +
 * bridge untouched).
 */
export function ConnectionExtras({ connections }: { connections: ConnectionExtrasRow[] }) {
  const t = useTranslations("OpenWebUI.content");
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("extrasSection")}</CardTitle>
        <p className="text-muted-foreground text-xs">{t("extrasHelp")}</p>
      </CardHeader>
      <CardContent className="grid gap-4">
        {connections.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("extrasNoConnections")}</p>
        ) : (
          connections.map((c) => <ConnectionExtrasRowEditor key={c.id} connection={c} />)
        )}
      </CardContent>
    </Card>
  );
}

function ConnectionExtrasRowEditor({ connection }: { connection: ConnectionExtrasRow }) {
  const t = useTranslations("OpenWebUI.content");
  const te = useTranslations("OpenWebUI.extras");
  const router = useRouter();
  const [prompts, setPrompts] = useState(connection.prompts);
  const [banner, setBanner] = useState(connection.banner);
  const [saving, setSaving] = useState(false);

  const dirty = prompts !== connection.prompts || banner !== connection.banner;

  async function onSave() {
    setSaving(true);
    try {
      await updateOpenWebUiProvisioningAction(connection.id, {
        provisionPrompts: prompts,
        provisionBanner: banner,
      });
      toast.success(t("extrasToastSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border-border grid gap-3 rounded-lg border p-4">
      <div className="text-sm font-medium">{connection.label}</div>
      <ExtrasFields
        t={te}
        prompts={prompts}
        onPromptsChange={setPrompts}
        banner={banner}
        onBannerChange={setBanner}
      />
      <div className="flex justify-end">
        <Button size="sm" onClick={onSave} disabled={!dirty || saving}>
          {saving ? t("saving") : t("saveButton")}
        </Button>
      </div>
    </div>
  );
}
