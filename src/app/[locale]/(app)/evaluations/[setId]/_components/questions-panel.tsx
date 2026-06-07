"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog } from "@/components/ui/form-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ExpectedSource, MatchGrain } from "@/lib/eval/types";
import { deleteQuestionAction, upsertQuestionAction } from "@/app/actions/evaluations";
import { ExpectedSourcePicker } from "./expected-source-picker";

export type QuestionView = {
  id: string;
  query: string;
  expectedSourceIds: string[];
  expectedSources: ExpectedSource[];
  referenceAnswer: string | null;
};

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
}: {
  setId: string;
  matchGrain: MatchGrain;
  questions: QuestionView[];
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
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  function openAdd() {
    setEditingId(null);
    setQuery("");
    setExpected([]);
    setReferenceAnswer("");
    setAdvancedRaw("");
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
      await upsertQuestionAction({
        id: editingId ?? undefined,
        evalSetId: setId,
        query: query.trim(),
        expectedSourceIds: expected.map((s) => s.id),
        expectedSources: expected,
        referenceAnswer: referenceAnswer.trim() || null,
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
