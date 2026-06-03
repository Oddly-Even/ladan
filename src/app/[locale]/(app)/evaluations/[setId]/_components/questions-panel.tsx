"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormDialog } from "@/components/ui/form-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { MatchGrain } from "@/lib/eval/types";
import { deleteQuestionAction, upsertQuestionAction } from "@/app/actions/evaluations";

export type QuestionView = {
  id: string;
  query: string;
  expectedSourceIds: string[];
};

/** Split a textarea blob on commas/newlines into a clean id list. */
function parseIds(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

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
  const [query, setQuery] = useState("");
  const [expectedRaw, setExpectedRaw] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setQuery("");
      setExpectedRaw("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await upsertQuestionAction({
        evalSetId: setId,
        query: query.trim(),
        expectedSourceIds: parseIds(expectedRaw),
      });
      toast.success(t("toastAdded"));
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
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setOpen(true)}>
          <Plus className="size-3.5" />
          {t("add")}
        </Button>
      </div>

      {questions.length === 0 ? (
        <EmptyState size="sm" title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <div className="grid gap-2">
          {questions.map((q) => (
            <Card key={q.id} className="flex items-start justify-between gap-4 px-4 py-3">
              <div className="grid min-w-0 gap-1">
                <span className="text-foreground text-[13px]">{q.query}</span>
                <Badge variant="outline" className="w-fit font-mono text-[10px]">
                  {t("expectedCount", { count: q.expectedSourceIds.length })}
                </Badge>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-destructive shrink-0"
                disabled={deletingId === q.id}
                onClick={() => onDelete(q.id)}
                aria-label={tCommon("delete")}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </Card>
          ))}
        </div>
      )}

      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("dialogTitle")}
        description={t("dialogDescription")}
        onSubmit={onSubmit}
        submitLabel={submitting ? tCommon("saving") : t("add")}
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
        <div className="grid gap-2">
          <Label htmlFor="q-expected">{t("expectedLabel")}</Label>
          <Textarea
            id="q-expected"
            rows={3}
            className="font-mono text-[12px]"
            placeholder={t("expectedPlaceholder")}
            value={expectedRaw}
            onChange={(e) => setExpectedRaw(e.target.value)}
          />
          <p className="text-muted-foreground text-[11px]">{t(`expectedHint.${matchGrain}`)}</p>
        </div>
      </FormDialog>
    </div>
  );
}
