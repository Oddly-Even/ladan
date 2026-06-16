"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { updateGoalExamplesAction } from "@/app/actions/goal-settings";
import type { GoalExample } from "@/lib/goal-settings/types";

/**
 * Editor for the goal-funnel starter examples (the "Bygg från ändamål" wizard
 * chips), shown as a section on the /settings page. A single "Customize" toggle:
 * off shows the coded defaults read-only and submits `null` (reset); on submits
 * the edited set. `label` is the chip text, `value` the goal prefilled on click.
 */
export function GoalExamplesEditor({
  effective,
  customized,
}: {
  effective: GoalExample[];
  customized: boolean;
}) {
  const t = useTranslations("GoalExamples");
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [on, setOn] = useState(customized);
  const [examples, setExamples] = useState<GoalExample[]>(effective);

  function update(i: number, patch: Partial<GoalExample>) {
    setExamples((xs) => xs.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
  }

  async function onSave() {
    setSaving(true);
    try {
      await updateGoalExamplesAction({
        goalExamples: on
          ? examples.map((x) => ({ label: x.label.trim(), value: x.value.trim() }))
          : null,
      });
      toast.success(t("toastSaved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl text-sm">{t("help")}</p>
        <label className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-2 text-xs">
          <Checkbox checked={on} onCheckedChange={(c) => setOn(c === true)} />
          {on ? t("customized") : t("usingDefault")}
        </label>
      </div>

      {examples.map((x, i) => (
        <Card key={i}>
          <CardContent className="grid gap-3 pt-6">
            {on ? (
              <>
                <div className="flex items-center gap-2">
                  <Input
                    value={x.label}
                    onChange={(e) => update(i, { label: e.target.value })}
                    placeholder={t("labelPlaceholder")}
                  />
                  <Badge variant="soft" className="shrink-0">
                    {t("badgeCustom")}
                  </Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setExamples((xs) => xs.filter((_, idx) => idx !== i))}
                    aria-label={t("removeExample")}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                <Textarea
                  value={x.value}
                  onChange={(e) => update(i, { value: e.target.value })}
                  placeholder={t("valuePlaceholder")}
                  rows={2}
                />
              </>
            ) : (
              <>
                <div className="flex items-center gap-2.5">
                  <span className="bg-surface-2 border-border-soft text-foreground shrink-0 rounded-full border px-3.5 py-1.5 text-[13px]">
                    {x.label}
                  </span>
                  <Badge variant="outline" className="ml-auto shrink-0">
                    {t("badgeStandard")}
                  </Badge>
                </div>
                <p className="text-fg-2 text-sm leading-relaxed">{x.value}</p>
              </>
            )}
          </CardContent>
        </Card>
      ))}

      {on && examples.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("emptyHint")}</p>
      ) : null}

      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!on}
          onClick={() => setExamples((xs) => [...xs, { label: "", value: "" }])}
        >
          <Plus className="size-4" />
          {t("addExample")}
        </Button>
        <Button onClick={onSave} disabled={saving}>
          {saving ? t("saving") : t("saveButton")}
        </Button>
      </div>
    </div>
  );
}
