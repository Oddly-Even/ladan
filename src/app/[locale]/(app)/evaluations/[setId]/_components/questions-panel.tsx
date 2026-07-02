"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronRight, Info, Pencil, Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { substituteVars } from "@/lib/recipes/args";
import type { EvalExpectedToolOption, EvalRecipeOption } from "@/lib/commands/evaluations";
import type { ExpectedSource, MatchGrain } from "@/lib/eval/types";
import {
  deleteQuestionAction,
  listEvalExpectedToolOptionsAction,
  listEvalRecipeOptionsAction,
  upsertQuestionAction,
} from "@/app/actions/evaluations";
import { ExpectedSourcePicker } from "./expected-source-picker";

export type QuestionView = {
  id: string;
  query: string;
  expectedSourceIds: string[];
  expectedSources: ExpectedSource[];
  referenceAnswer: string | null;
  expectedTools: string[];
  noToolExpected: boolean;
  recipeId: string | null;
  recipeArgs: Record<string, string> | null;
};

/**
 * The operator-facing expectation states for how the assistant should handle a
 * question. Sugar over the stored columns: `lookup` reveals the tool picker
 * (`expectedTools`); `noTool` maps to `noToolExpected`; `none` stores neither.
 */
type AssistantBehavior = "none" | "lookup" | "noTool";

function behaviorOf(q: Pick<QuestionView, "expectedTools" | "noToolExpected">): AssistantBehavior {
  if (q.noToolExpected) return "noTool";
  return q.expectedTools.length > 0 ? "lookup" : "none";
}

/** Split a textarea blob on commas/newlines into a clean id list. */
function parseIds(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** How many expected-source chips to show on a question card before collapsing. */
const CHIP_CAP = 3;

export function QuestionsPanel({
  setId,
  matchGrain,
  questions,
  originGrant,
  toolTitles,
}: {
  setId: string;
  matchGrain: MatchGrain;
  questions: QuestionView[];
  /** The set's origin grant — scopes the expected-tools picker to reachable tools. */
  originGrant: { id: string; name: string } | null;
  /** Server-built kind → localized title map, for the question-card badges. */
  toolTitles: Record<string, string>;
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.detail.questions");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [expected, setExpected] = useState<ExpectedSource[]>([]);
  const [referenceAnswer, setReferenceAnswer] = useState("");
  const [advancedRaw, setAdvancedRaw] = useState("");
  const [behavior, setBehavior] = useState<AssistantBehavior>("none");
  const [expectedTools, setExpectedTools] = useState<string[]>([]);
  const [recipeId, setRecipeId] = useState("");
  const [recipeArgs, setRecipeArgs] = useState<Record<string, string>>({});
  // Lazily fetched on first dialog open; null = not loaded yet.
  const [recipes, setRecipes] = useState<EvalRecipeOption[] | null>(null);
  const [toolOptions, setToolOptions] = useState<EvalExpectedToolOption[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  function loadOptions() {
    if (recipes === null) {
      listEvalRecipeOptionsAction()
        .then(setRecipes)
        .catch(() => setRecipes([]));
    }
    if (toolOptions === null) {
      listEvalExpectedToolOptionsAction(originGrant?.id ?? null)
        .then(setToolOptions)
        .catch(() => setToolOptions([]));
    }
  }

  function openAdd() {
    setEditingId(null);
    setQuery("");
    setExpected([]);
    setReferenceAnswer("");
    setAdvancedRaw("");
    setBehavior("none");
    setExpectedTools([]);
    setRecipeId("");
    setRecipeArgs({});
    loadOptions();
    setOpen(true);
  }

  function openEdit(q: QuestionView) {
    setEditingId(q.id);
    setQuery(q.query);
    // Fall back to bare ids for legacy questions authored before the mirror existed.
    setExpected(
      q.expectedSources.length > 0
        ? q.expectedSources
        : q.expectedSourceIds.map((id) => ({ id, label: id })),
    );
    setReferenceAnswer(q.referenceAnswer ?? "");
    setAdvancedRaw("");
    setBehavior(behaviorOf(q));
    setExpectedTools(q.expectedTools);
    setRecipeId(q.recipeId ?? "");
    setRecipeArgs(q.recipeArgs ?? {});
    loadOptions();
    setOpen(true);
  }

  function close() {
    setOpen(false);
  }

  /** Merge pasted ids into the selection, preserving any labels already chosen. */
  function importIds() {
    const ids = parseIds(advancedRaw);
    if (ids.length === 0) return;
    const known = new Map(expected.map((e) => [e.id, e]));
    const merged = [...expected];
    for (const id of ids) {
      if (!known.has(id)) merged.push({ id, label: id });
    }
    setExpected(merged);
    setAdvancedRaw("");
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const recipe = recipes?.find((r) => r.id === recipeId);
      await upsertQuestionAction({
        id: editingId ?? undefined,
        evalSetId: setId,
        query: query.trim(),
        expectedSourceIds: expected.map((s) => s.id),
        expectedSources: expected,
        referenceAnswer: referenceAnswer.trim() || null,
        expectedTools: behavior === "lookup" ? expectedTools : [],
        noToolExpected: behavior === "noTool",
        recipeId: recipeId || null,
        // Only keep args for the selected recipe's actual vars.
        recipeArgs: recipe
          ? Object.fromEntries(recipe.vars.map((v) => [v, recipeArgs[v] ?? ""]))
          : null,
      });
      toast.success(editingId ? t("toastUpdated") : t("toastAdded"));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onDelete(id: string) {
    setDeletingId(id);
    try {
      await deleteQuestionAction({ id, evalSetId: setId });
      toast.success(t("toastDeleted"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-start justify-between gap-4">
        <p className="text-muted-foreground max-w-2xl text-[13px] leading-5">{t("intro")}</p>
        <Button size="sm" className="shrink-0" onClick={openAdd}>
          <Plus className="size-3.5" />
          {t("add")}
        </Button>
      </div>

      {questions.length === 0 ? (
        <EmptyState size="sm" title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <div className="grid gap-2">
          {questions.map((q) => (
            <Card key={q.id} className="flex-row items-start justify-between gap-4 px-4 py-3">
              <div className="grid min-w-0 gap-1.5">
                <span className="text-foreground text-[13px]">{q.query}</span>
                <ExpectedChips q={q} t={t} />
                <AssistantChips q={q} toolTitles={toolTitles} t={t} />
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => openEdit(q)}
                  aria-label={tCommon("edit")}
                >
                  <Pencil className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-destructive"
                  disabled={deletingId === q.id}
                  onClick={() => onDelete(q.id)}
                  aria-label={tCommon("delete")}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={editingId ? t("editTitle") : t("dialogTitle")}
        description={t("dialogDescription")}
        contentClassName="sm:max-w-xl"
        onSubmit={onSubmit}
        submitLabel={submitting ? tCommon("saving") : editingId ? tCommon("save") : t("add")}
        submitting={submitting}
        submitDisabled={!query.trim()}
      >
        <div className="grid gap-2">
          <Label htmlFor="q-query">{t("queryLabel")}</Label>
          <Textarea
            id="q-query"
            required
            rows={2}
            placeholder={t("queryPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <ExpectedSourcePicker
          setId={setId}
          defaultQuery={query}
          value={expected}
          onChange={setExpected}
        />

        <div className="grid gap-2">
          <Label htmlFor="q-reference">{t("referenceLabel")}</Label>
          <Textarea
            id="q-reference"
            rows={2}
            placeholder={t("referencePlaceholder")}
            value={referenceAnswer}
            onChange={(e) => setReferenceAnswer(e.target.value)}
          />
          <p className="text-muted-foreground text-[11px]">{t("referenceHint")}</p>
        </div>

        <Collapsible>
          <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-[11px] tracking-wide uppercase">
            <ChevronRight className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
            {t("assistant.section")}
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-4 pt-2">
            <p className="text-muted-foreground text-[11px]">{t("assistant.intro")}</p>

            <div className="grid gap-2">
              <span className="text-[13px] font-medium">{t("assistant.behaviorLabel")}</span>
              <RadioGroup
                value={behavior}
                onValueChange={(v) => v && setBehavior(v as AssistantBehavior)}
              >
                {(["none", "lookup", "noTool"] as const).map((b) => (
                  <label key={b} className="flex items-start gap-2">
                    <RadioGroupItem value={b} className="mt-0.5" />
                    <span className="grid gap-0.5">
                      <span className="text-[13px]">{t(`assistant.behavior.${b}`)}</span>
                      <span className="text-muted-foreground text-[11px]">
                        {t(`assistant.behaviorHint.${b}`)}
                      </span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </div>

            {behavior === "lookup" ? (
              <div className="grid gap-2 pl-6">
                <span className="text-[13px] font-medium">{t("assistant.expectedToolsLabel")}</span>
                <div className="grid gap-1.5">
                  {(toolOptions ?? []).map((opt) => (
                    <label key={opt.kind} className="flex items-center gap-2">
                      <Checkbox
                        checked={expectedTools.includes(opt.kind)}
                        onCheckedChange={(c) =>
                          setExpectedTools((prev) =>
                            c === true ? [...prev, opt.kind] : prev.filter((k) => k !== opt.kind),
                          )
                        }
                      />
                      <span className="text-[13px]">{opt.title}</span>
                      {opt.description ? (
                        <Popover>
                          <PopoverTrigger
                            aria-label={t("assistant.toolInfoAria", { tool: opt.title })}
                            className="text-muted-foreground hover:text-foreground inline-flex"
                          >
                            <Info className="size-3.5 opacity-60" aria-hidden />
                          </PopoverTrigger>
                          <PopoverContent align="start" className="w-72">
                            <PopoverTitle className="text-[13px]">{opt.title}</PopoverTitle>
                            <PopoverDescription className="text-[12px] leading-relaxed">
                              {opt.description}
                            </PopoverDescription>
                            <p className="text-muted-foreground pt-1 font-mono text-[10px]">
                              {opt.kind}
                            </p>
                          </PopoverContent>
                        </Popover>
                      ) : null}
                    </label>
                  ))}
                  {toolOptions !== null && toolOptions.length === 0 ? (
                    <p className="text-muted-foreground text-[12px]">
                      {t("assistant.noToolsAvailable")}
                    </p>
                  ) : null}
                </div>
                <p className="text-muted-foreground text-[11px]">
                  {originGrant
                    ? t("assistant.toolScopeGrant", { grant: originGrant.name })
                    : t("assistant.toolScopeAll")}{" "}
                  {t("assistant.expectedToolsHint")}
                </p>
              </div>
            ) : null}

            <div className="grid gap-2">
              <Label htmlFor="q-recipe">{t("assistant.recipeLabel")}</Label>
              <Select value={recipeId} onValueChange={(v) => setRecipeId((v as string) ?? "")}>
                <SelectTrigger id="q-recipe" className="w-full">
                  <SelectValue placeholder={t("assistant.recipeNone")}>
                    {(value: unknown) => {
                      const r = recipes?.find((o) => o.id === value);
                      return r ? `${r.command} · ${r.title}` : t("assistant.recipeNone");
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="">{t("assistant.recipeNone")}</SelectItem>
                  {(recipes ?? []).map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.command} · {r.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-[11px]">{t("assistant.recipeHint")}</p>
              {(() => {
                const recipe = recipes?.find((r) => r.id === recipeId);
                if (!recipe) return null;
                return (
                  <div className="grid gap-2">
                    {recipe.vars.map((v) => (
                      <div key={v} className="grid gap-1">
                        <Label htmlFor={`q-recipe-var-${v}`} className="font-mono text-[11px]">
                          {`{{${v}}}`}
                        </Label>
                        <Input
                          id={`q-recipe-var-${v}`}
                          value={recipeArgs[v] ?? ""}
                          onChange={(e) =>
                            setRecipeArgs((prev) => ({ ...prev, [v]: e.target.value }))
                          }
                        />
                      </div>
                    ))}
                    {recipe.requiresTools.length > 0 ? (
                      <p className="text-muted-foreground text-[11px]">
                        {t("assistant.recipeRequires", {
                          tools: recipe.requiresTools.map((k) => toolTitles[k] ?? k).join(", "),
                        })}
                      </p>
                    ) : null}
                    <div className="grid gap-1">
                      <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
                        {t("assistant.recipePreview")}
                      </span>
                      <p className="text-muted-foreground bg-surface-2 max-h-32 overflow-auto rounded-md p-2 font-mono text-[11px] whitespace-pre-wrap">
                        {substituteVars(recipe.body, recipeArgs)}
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>
          </CollapsibleContent>
        </Collapsible>

        <Collapsible>
          <CollapsibleTrigger className="text-muted-foreground hover:text-foreground group flex items-center gap-1 text-[11px] tracking-wide uppercase">
            <ChevronRight className="size-3 transition-transform group-data-[panel-open]:rotate-90" />
            {t("advanced")}
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-2 pt-2">
            <Textarea
              rows={2}
              className="font-mono text-[12px]"
              placeholder={t("expectedPlaceholder")}
              value={advancedRaw}
              onChange={(e) => setAdvancedRaw(e.target.value)}
            />
            <div className="flex items-center justify-between gap-2">
              <p className="text-muted-foreground text-[11px]">{t(`expectedHint.${matchGrain}`)}</p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={importIds}
                disabled={!advancedRaw.trim()}
              >
                {t("addIds")}
              </Button>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </FormDialog>
    </div>
  );
}

/** Assistant-arm annotations (expected tools / no-tool / recipe), when present. */
function AssistantChips({
  q,
  toolTitles,
  t,
}: {
  q: QuestionView;
  toolTitles: Record<string, string>;
  t: ReturnType<typeof useTranslations>;
}) {
  if (!q.noToolExpected && q.expectedTools.length === 0 && !q.recipeId) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {q.noToolExpected ? (
        <Badge variant="outline" className="text-[10px]">
          {t("assistant.noToolBadge")}
        </Badge>
      ) : null}
      {q.expectedTools.map((kind) => (
        <Badge key={kind} variant="outline" className="text-[10px]">
          {toolTitles[kind] ?? kind}
        </Badge>
      ))}
      {q.recipeId ? (
        <Badge variant="soft" className="font-mono text-[10px]">
          {t("assistant.recipeBadge", { recipe: q.recipeId })}
        </Badge>
      ) : null}
    </div>
  );
}

function ExpectedChips({ q, t }: { q: QuestionView; t: ReturnType<typeof useTranslations> }) {
  if (q.expectedSourceIds.length === 0) {
    return (
      <Badge variant="outline" className="text-warning w-fit text-[10px]">
        {t("noneExpected")}
      </Badge>
    );
  }
  // Prefer human labels; fall back to the count when no mirror was stored.
  const labels =
    q.expectedSources.length > 0
      ? q.expectedSources.map((s) => s.label || s.id)
      : q.expectedSourceIds;
  const shown = labels.slice(0, CHIP_CAP);
  const extra = labels.length - shown.length;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {shown.map((label, i) => (
        <Badge key={i} variant="soft" className="max-w-[220px] text-[10px]" title={label}>
          <span className="min-w-0 truncate">{label}</span>
        </Badge>
      ))}
      {extra > 0 ? (
        <Badge variant="outline" className="font-mono text-[10px]">
          {t("moreCount", { count: extra })}
        </Badge>
      ) : null}
    </div>
  );
}
