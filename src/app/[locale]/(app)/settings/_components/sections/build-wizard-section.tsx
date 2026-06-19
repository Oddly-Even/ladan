"use client";

import { useState } from "react";
import { Info, Plus, Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { updateGoalExamplesAction } from "@/app/actions/goal-settings";
import type { GoalExample } from "@/lib/goal-settings/types";
import { SectionFooter } from "../section-footer";

type Source = "default" | "custom";

const chipClass =
  "bg-surface-2 border-border-soft text-foreground inline-flex shrink-0 items-center rounded-full border px-3.5 py-1.5 text-[13px] font-semibold";

/**
 * Bygg-guiden — the operator-customizable starter examples for the "Bygg från
 * ändamål" wizard. A "Källa för exemplen" segmented toggle switches between
 * Ladan's neutral defaults (read-only) and the operator's own set (editable),
 * with a live preview of how the chips appear in the wizard. Replaces the old
 * goal-examples-editor; saves via the existing goal-examples action.
 */
export function BuildWizardSection({
  effective,
  customized,
  defaults,
}: {
  effective: GoalExample[];
  customized: boolean;
  defaults: GoalExample[];
}) {
  const t = useTranslations("Settings.buildWizard");
  const tf = useTranslations("Settings.footer");
  const tg = useTranslations("GoalExamples");
  const router = useRouter();

  const [saving, setSaving] = useState(false);
  const [source, setSource] = useState<Source>(customized ? "custom" : "default");
  // The editable own-set starts from the saved custom set, or the defaults as a
  // sensible seed when nothing is customized yet.
  const [examples, setExamples] = useState<GoalExample[]>(customized ? effective : defaults);
  const [baseline, setBaseline] = useState({
    source: (customized ? "custom" : "default") as Source,
    examples: JSON.stringify(customized ? effective : defaults),
  });

  const dirty =
    source !== baseline.source ||
    (source === "custom" && JSON.stringify(examples) !== baseline.examples);

  const previewExamples = source === "default" ? defaults : examples;

  function update(i: number, patch: Partial<GoalExample>) {
    setExamples((xs) => xs.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
  }

  function onReset() {
    setSource(baseline.source);
    setExamples(JSON.parse(baseline.examples) as GoalExample[]);
  }

  async function onSave() {
    setSaving(true);
    try {
      const payload =
        source === "custom"
          ? examples.map((x) => ({ label: x.label.trim(), value: x.value.trim() }))
          : null;
      await updateGoalExamplesAction({ goalExamples: payload });
      setBaseline({ source, examples: JSON.stringify(examples) });
      toast.success(tg("toastSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tg("toastFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-6">
      <div className="grid gap-1">
        <h2 className="font-heading text-[22px] font-bold tracking-[-0.01em]">{t("title")}</h2>
        <p className="text-muted-foreground max-w-2xl text-sm">{t("subtitle")}</p>
      </div>

      {/* Info callout */}
      <div className="bg-muted/40 text-foreground flex items-start gap-3 rounded-xl border p-4">
        <Info className="text-muted-foreground mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
        <p className="text-[13px] leading-relaxed">{t("info")}</p>
      </div>

      {/* Source toggle */}
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
          {t("sourceLabel")}
        </span>
        <Tabs value={source} onValueChange={(v) => v && setSource(v as Source)}>
          <TabsList>
            <TabsTrigger value="default">{t("sourceDefault")}</TabsTrigger>
            <TabsTrigger value="custom">{t("sourceCustom")}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <p className="text-muted-foreground flex items-center gap-2 text-[13px]">
        <Info className="size-4 shrink-0" strokeWidth={1.75} />
        {source === "default" ? t("statusDefault") : t("statusCustom")}
      </p>

      {/* Example rows */}
      {source === "default" ? (
        <Card className="gap-0 overflow-hidden p-0">
          {defaults.map((x, i) => (
            <div key={i}>
              {i > 0 ? <Separator /> : null}
              <div className="grid gap-2.5 p-5">
                <div className="flex items-center justify-between gap-3">
                  <span className={chipClass}>{x.label}</span>
                  <Badge variant="soft" className="uppercase">
                    {tg("badgeStandard")}
                  </Badge>
                </div>
                <p className="text-fg-2 text-sm leading-relaxed">{x.value}</p>
              </div>
            </div>
          ))}
        </Card>
      ) : (
        <div className="grid gap-3">
          <Card className="gap-0 overflow-hidden p-0">
            {examples.map((x, i) => (
              <div key={i}>
                {i > 0 ? <Separator /> : null}
                <div className="grid gap-3 p-5">
                  <div className="flex items-center gap-2">
                    <Input
                      value={x.label}
                      onChange={(e) => update(i, { label: e.target.value })}
                      placeholder={tg("labelPlaceholder")}
                      maxLength={80}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => setExamples((xs) => xs.filter((_, idx) => idx !== i))}
                      aria-label={tg("removeExample")}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <Textarea
                    value={x.value}
                    onChange={(e) => update(i, { value: e.target.value })}
                    placeholder={tg("valuePlaceholder")}
                    rows={2}
                    maxLength={2000}
                  />
                </div>
              </div>
            ))}
            {examples.length === 0 ? (
              <p className="text-muted-foreground p-5 text-sm">{tg("emptyHint")}</p>
            ) : null}
          </Card>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setExamples((xs) => [...xs, { label: "", value: "" }])}
            >
              <Plus className="size-4" />
              {tg("addExample")}
            </Button>
          </div>
        </div>
      )}

      {/* Preview */}
      <div className="grid gap-2.5">
        <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
          {t("previewLabel")}
        </span>
        <Card className="gap-0 overflow-hidden p-0">
          <div className="grid gap-4 p-5">
            <div className="flex items-center gap-2.5">
              <span className="bg-brand-muted text-brand-strong grid size-7 place-items-center rounded-lg">
                <Wand2 className="size-4" strokeWidth={1.75} />
              </span>
              <span className="font-heading text-base font-bold">{t("previewTitle")}</span>
            </div>
            <Textarea
              disabled
              placeholder={t("previewPlaceholder")}
              rows={2}
              className="resize-none"
            />
            <div className="grid gap-2">
              <span className="text-muted-foreground text-[13px]">{t("previewExamplesLabel")}</span>
              <div className="flex flex-wrap gap-2">
                {previewExamples
                  .filter((x) => x.label.trim())
                  .map((x, i) => (
                    <span key={i} className={cn(chipClass, "cursor-default")}>
                      {x.label}
                    </span>
                  ))}
              </div>
            </div>
          </div>
        </Card>
      </div>

      <SectionFooter
        dirty={dirty}
        saving={saving}
        onSave={onSave}
        onReset={onReset}
        saveLabel={tf("saveChanges")}
        resetLabel={tf("resetToDefault")}
      />
    </div>
  );
}
