"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { updateRecipesAction } from "@/app/actions/recipes";
import type { StoredRecipe } from "@/lib/recipes/types";

type EditableRecipe = Omit<StoredRecipe, "id">;

/**
 * Editor for the vendor-neutral recipe catalog (the `/prompts` page). Recipes are
 * projected to BOTH Eneo (MCP prompts) and OpenWebUI (presets). A single
 * "Customize" toggle: off shows the coded defaults read-only and submits `null`
 * (reset); on submits the edited set. The stable id is derived server-side from
 * the command, so it isn't edited here.
 */
export function RecipesEditor({
  effective,
  customized,
  gateToolKinds,
}: {
  effective: StoredRecipe[];
  customized: boolean;
  gateToolKinds: string[];
}) {
  const t = useTranslations("Prompts");
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [on, setOn] = useState(customized);
  const [recipes, setRecipes] = useState<EditableRecipe[]>(
    effective.map((r) => ({
      command: r.command,
      title: r.title,
      body: r.body,
      requiresTools: r.requiresTools,
    })),
  );

  function update(i: number, patch: Partial<EditableRecipe>) {
    setRecipes((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  function toggleTool(i: number, kind: string, checked: boolean) {
    update(i, {
      requiresTools: checked
        ? [...new Set([...recipes[i]!.requiresTools, kind])]
        : recipes[i]!.requiresTools.filter((k) => k !== kind),
    });
  }

  async function onSave() {
    setSaving(true);
    try {
      await updateRecipesAction({
        recipes: on
          ? recipes.map((r) => ({
              command: r.command.trim(),
              title: r.title.trim(),
              body: r.body.trim(),
              requiresTools: r.requiresTools,
            }))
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

      {recipes.map((r, i) => (
        <Card key={i}>
          <CardContent className="grid gap-3 pt-6">
            <div className="flex items-center gap-2">
              <Input
                value={r.command}
                onChange={(e) => update(i, { command: e.target.value })}
                placeholder={t("commandPlaceholder")}
                disabled={!on}
                className="font-mono"
              />
              <Input
                value={r.title}
                onChange={(e) => update(i, { title: e.target.value })}
                placeholder={t("titlePlaceholder")}
                disabled={!on}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!on}
                onClick={() => setRecipes((rs) => rs.filter((_, idx) => idx !== i))}
                aria-label={t("removeRecipe")}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
            <Textarea
              value={r.body}
              onChange={(e) => update(i, { body: e.target.value })}
              placeholder={t("bodyPlaceholder")}
              disabled={!on}
              rows={3}
            />
            <div className="grid gap-1.5">
              <Label className="text-xs">{t("requiresToolsLabel")}</Label>
              <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                {gateToolKinds.map((kind) => (
                  <label
                    key={kind}
                    className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-xs"
                  >
                    <Checkbox
                      checked={r.requiresTools.includes(kind)}
                      disabled={!on}
                      onCheckedChange={(c) => toggleTool(i, kind, c === true)}
                    />
                    <span className="font-mono">{kind}</span>
                  </label>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      ))}

      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!on}
          onClick={() =>
            setRecipes((rs) => [...rs, { command: "", title: "", body: "", requiresTools: [] }])
          }
        >
          <Plus className="size-4" />
          {t("addRecipe")}
        </Button>
        <Button onClick={onSave} disabled={saving}>
          {saving ? t("saving") : t("saveButton")}
        </Button>
      </div>
    </div>
  );
}
