"use client";

/**
 * The one editable surface kept on the otherwise read-only Endpoint detail: a
 * focused settings form for a template-backed server's **string** parameters
 * (e.g. the seeded `grounding` endpoint's org name / language / timezone, or
 * `openwebui-models`' connection id). Universal endpoints and parameter-less
 * templates (`management`) get no card.
 *
 * Saves through `updateServerParametersAction`, which **replaces** the whole
 * parameterValues record — so we merge the edited string fields over the current
 * values (preserving any non-string params untouched).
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateServerParametersAction } from "@/app/actions/mcp-templates";
import { getTemplateParameterOperatorCopy } from "../../_components/template-operator-copy";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export type EndpointSettingsField = {
  key: string;
  label: string;
  description?: string;
  value: string;
};

export function EndpointSettingsCard({
  serverSlug,
  templateId,
  fields,
  parameterValues,
}: {
  serverSlug: string;
  templateId: string;
  fields: EndpointSettingsField[];
  /** Full current parameterValues — string edits are merged over this. */
  parameterValues: Record<string, unknown>;
}) {
  const t = useTranslations("McpServers.settings");
  const tp = useTranslations("McpServers.templateParameters");
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, f.value])),
  );
  const [saving, setSaving] = useState(false);

  async function onSave() {
    setSaving(true);
    try {
      await updateServerParametersAction(serverSlug, {
        parameterValues: { ...parameterValues, ...values },
      });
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
      <CardContent className="grid gap-4">
        {fields.map((f) => {
          // Only `label`/`description` are read; the minimal decl is enough.
          const copy = getTemplateParameterOperatorCopy(tp, templateId, f.key, {
            label: f.label,
            description: f.description,
          } as McpTemplateParameter);
          return (
            <div key={f.key} className="grid gap-1.5">
              <Label htmlFor={`p-${f.key}`}>{copy.label}</Label>
              {copy.description ? (
                <p className="text-muted-foreground text-[11px] leading-snug">{copy.description}</p>
              ) : null}
              <Input
                id={`p-${f.key}`}
                value={values[f.key] ?? ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </div>
          );
        })}
      </CardContent>
      <CardFooter className="justify-end">
        <Button onClick={onSave} disabled={saving}>
          {saving ? t("saving") : t("save")}
        </Button>
      </CardFooter>
    </Card>
  );
}
