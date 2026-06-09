"use client";

/**
 * Editable configuration card on the Endpoint detail page. Replaces the old
 * string-only settings card with the full `TemplateParameterForm`, so a
 * template-backed endpoint's tools + models (synthesis / judge / rerank /
 * groundedness model, sampling, etc.) are editable in the UI instead of only
 * through `/config` JSON. Saves the whole parameter record through
 * `updateServerParametersAction` (which re-resolves derived models + validates).
 */
import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { updateServerParametersAction, type TemplateForUi } from "@/app/actions/mcp-templates";
import {
  TemplateParameterForm,
  type TemplateCollectionOption,
  type TemplateModelOptions,
} from "../../_components/template-parameter-form";

export function EndpointConfigCard({
  serverSlug,
  template,
  initialValues,
  modelOptions,
  collectionOptions,
}: {
  serverSlug: string;
  template: TemplateForUi;
  initialValues: Record<string, unknown>;
  modelOptions: TemplateModelOptions;
  collectionOptions: TemplateCollectionOption[];
}) {
  const t = useTranslations("McpServers.config");
  const router = useRouter();
  // Seed from the full stored record so hidden/derived params survive the save
  // (the form only mutates the keys it renders).
  const [values, setValues] = useState<Record<string, unknown>>(() => ({ ...initialValues }));
  const [saving, setSaving] = useState(false);

  async function onSave() {
    setSaving(true);
    try {
      await updateServerParametersAction(serverSlug, { parameterValues: values });
      toast.success(t("saved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mt-8">
      <CardHeader>
        <CardTitle className="text-base">{t("title")}</CardTitle>
        <CardDescription>{t("subtitle")}</CardDescription>
      </CardHeader>
      <CardContent>
        <TemplateParameterForm
          template={template}
          section="all"
          values={values}
          onChange={(k, v) => setValues((s) => ({ ...s, [k]: v }))}
          modelOptions={modelOptions}
          collectionOptions={collectionOptions}
          disabled={saving}
        />
      </CardContent>
      <CardFooter className="justify-end">
        <Button onClick={onSave} disabled={saving}>
          {saving ? t("saving") : t("save")}
        </Button>
      </CardFooter>
    </Card>
  );
}
