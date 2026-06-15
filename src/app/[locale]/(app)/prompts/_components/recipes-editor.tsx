"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
                className="text-brand max-w-[12rem] font-mono"
              />
              <Input
                value={r.title}
                onChange={(e) => update(i, { title: e.target.value })}
                placeholder={t("titlePlaceholder")}
                disabled={!on}
              />
              {/* Per-template state: which model is in effect (coded default vs
                  operator-customized). Reflects the global Customize toggle. */}
              <Badge variant={on ? "soft" : "outline"} className="shrink-0">
                {on ? t("badgeCustom") : t("badgeStandard")}
              </Badge>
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
              className="font-mono text-[13px]"
            />
            <ToolGate
              kinds={gateToolKinds}
              selected={r.requiresTools}
              disabled={!on}
              label={t("requiresToolsLabel")}
              addLabel={t("addTool")}
              noneLabel={t("noToolsGate")}
              removeAria={(kind) => t("removeTool", { tool: kind })}
              onAdd={(kind) => toggleTool(i, kind, true)}
              onRemove={(kind) => toggleTool(i, kind, false)}
            />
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

/**
 * Tool-gating control: the selected tools as removable chips + a "+ tool" picker
 * for the rest, replacing a long static checkbox grid. The recipe is offered to
 * a client only when it exposes one of these tools.
 */
function ToolGate({
  kinds,
  selected,
  disabled,
  label,
  addLabel,
  noneLabel,
  removeAria,
  onAdd,
  onRemove,
}: {
  kinds: string[];
  selected: string[];
  disabled: boolean;
  label: string;
  addLabel: string;
  noneLabel: string;
  removeAria: (kind: string) => string;
  onAdd: (kind: string) => void;
  onRemove: (kind: string) => void;
}) {
  const available = kinds.filter((k) => !selected.includes(k));
  return (
    <div className="grid gap-1.5">
      <Label className="text-xs">{label}</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        {selected.map((kind) => (
          <Badge key={kind} variant="soft" className="gap-1 font-mono text-[11px]">
            {kind}
            {!disabled ? (
              <button
                type="button"
                onClick={() => onRemove(kind)}
                aria-label={removeAria(kind)}
                className="hover:text-brand text-muted-foreground -mr-0.5 inline-flex"
              >
                <X className="size-3" aria-hidden />
              </button>
            ) : null}
          </Badge>
        ))}
        {selected.length === 0 && disabled ? (
          <span className="text-muted-foreground text-xs">{noneLabel}</span>
        ) : null}
        {!disabled && available.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className="border-border-strong text-muted-foreground hover:text-foreground hover:bg-surface-2 focus-visible:ring-brand-ring inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-0.5 font-mono text-[11px] outline-none focus-visible:ring-2"
                />
              }
            >
              <Plus className="size-3" aria-hidden />
              {addLabel}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {available.map((kind) => (
                <DropdownMenuItem
                  key={kind}
                  className="font-mono text-xs"
                  onClick={() => onAdd(kind)}
                >
                  {kind}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  );
}
