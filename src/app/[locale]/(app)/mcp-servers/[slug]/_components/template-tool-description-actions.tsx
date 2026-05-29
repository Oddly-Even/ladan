"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { Loader2, Pencil, RotateCcw, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import {
  regenerateToolDescriptionAction,
  revertTemplateToolDescriptionAction,
  updateTemplateToolDescriptionAction,
} from "@/app/actions/ai-helpers";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { ResolvedToolDescriptionOverridePolicy } from "@/lib/mcp/templates";

export function TemplateToolDescriptionActions({
  serverSlug,
  toolName,
  currentDescription,
  defaultDescription,
  hasOverride,
  policy,
}: {
  serverSlug: string;
  toolName: string;
  currentDescription: string | null;
  defaultDescription: string | null;
  hasOverride: boolean;
  policy: ResolvedToolDescriptionOverridePolicy;
}) {
  const t = useTranslations("McpServers.toolDescriptions");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [isGenerating, startGenerateTransition] = useTransition();
  const [isSaving, startSaveTransition] = useTransition();
  const [isReverting, startRevertTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<"edit" | "generated">("edit");
  const [description, setDescription] = useState(currentDescription ?? "");
  const [generatedDraft, setGeneratedDraft] = useState<{
    description: string;
    generatedAt: string;
    modelId: string;
  } | null>(null);
  const persistedDescription = currentDescription ?? "";
  const diffSegments = useMemo(
    () => buildDescriptionDiff(persistedDescription, description),
    [persistedDescription, description],
  );
  const hasDiff = persistedDescription.trim() !== description.trim();
  const isBusy = isGenerating || isSaving || isReverting;

  if (!policy.enabled) return null;

  function regenerate() {
    startGenerateTransition(async () => {
      try {
        const draft = await regenerateToolDescriptionAction(serverSlug, toolName);
        setDialogMode("generated");
        setGeneratedDraft({
          description: draft.description,
          generatedAt: draft.generatedAt,
          modelId: draft.modelId,
        });
        setDescription(draft.description);
        setOpen(true);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastGenerateFailed"));
      }
    });
  }

  function saveDescription() {
    const trimmed = description.trim();
    if (!trimmed) return;
    const generatedUnchanged =
      dialogMode === "generated" && generatedDraft && trimmed === generatedDraft.description;
    startSaveTransition(async () => {
      try {
        await updateTemplateToolDescriptionAction(serverSlug, {
          toolName,
          override: generatedUnchanged
            ? {
                description: trimmed,
                source: "generated",
                generatedAt: generatedDraft.generatedAt,
                modelId: generatedDraft.modelId,
              }
            : { description: trimmed, source: "manual" },
        });
        toast.success(t("toastSaved"));
        router.refresh();
        setOpen(false);
        setGeneratedDraft(null);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastSaveFailed"));
      }
    });
  }

  function revertDescription() {
    startRevertTransition(async () => {
      try {
        await revertTemplateToolDescriptionAction(serverSlug, toolName);
        toast.success(t("toastReverted"));
        router.refresh();
        setDescription(defaultDescription ?? "");
        setGeneratedDraft(null);
        setOpen(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRevertFailed"));
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        title={t("edit")}
        aria-label={t("edit")}
        onClick={() => {
          setDialogMode("edit");
          setGeneratedDraft(null);
          setDescription(currentDescription ?? "");
          setOpen(true);
        }}
        disabled={isBusy}
      >
        <Pencil />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {dialogMode === "generated" ? t("reviewGeneratedTitle") : t("editTitle")}
            </DialogTitle>
            <DialogDescription>
              {dialogMode === "generated"
                ? t("reviewGeneratedDescription", { toolName })
                : t("editDescription", { toolName })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="tool-description">{t("descriptionLabel")}</Label>
              {policy.helperGeneration ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={regenerate}
                  disabled={isBusy}
                >
                  {isGenerating ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="size-3.5" />
                  )}
                  {isGenerating ? t("generating") : t("regenerate")}
                </Button>
              ) : null}
            </div>
            <Textarea
              id="tool-description"
              value={description}
              maxLength={1000}
              rows={8}
              onChange={(event) => setDescription(event.target.value)}
              disabled={isBusy}
            />
            <p className="text-muted-foreground text-[11px]">
              {t("descriptionCount", { count: description.length })}
            </p>
            {generatedDraft ? (
              <p className="text-muted-foreground text-[11px]">{t("unsavedDraft")}</p>
            ) : null}
            {hasDiff ? (
              <div className="border-border bg-muted/30 grid gap-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-medium">{t("diffTitle")}</h3>
                  <div className="text-muted-foreground flex items-center gap-3 text-[11px]">
                    <span className="inline-flex items-center gap-1">
                      <span className="size-2 rounded-full bg-emerald-500/20 ring-1 ring-emerald-500/25" />
                      {t("diffAdded")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="bg-destructive/20 ring-destructive/25 size-2 rounded-full ring-1" />
                      {t("diffRemoved")}
                    </span>
                  </div>
                </div>
                <p className="text-foreground max-h-44 overflow-y-auto text-sm leading-6 whitespace-pre-wrap">
                  {diffSegments.map((segment, index) => {
                    if (segment.kind === "added") {
                      return (
                        <ins
                          key={index}
                          className="rounded bg-emerald-500/15 px-0.5 text-emerald-900 no-underline dark:text-emerald-200"
                        >
                          {segment.text}
                        </ins>
                      );
                    }
                    if (segment.kind === "removed") {
                      return (
                        <del
                          key={index}
                          className="bg-destructive/15 text-destructive rounded px-0.5"
                        >
                          {segment.text}
                        </del>
                      );
                    }
                    return <span key={index}>{segment.text}</span>;
                  })}
                </p>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            {hasOverride ? (
              <Button
                type="button"
                variant="outline"
                onClick={revertDescription}
                disabled={isBusy}
                className="mr-auto"
              >
                {isReverting ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="size-3.5" />
                )}
                {isReverting ? t("reverting") : t("revert")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                setGeneratedDraft(null);
              }}
              disabled={isBusy}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              onClick={saveDescription}
              disabled={isBusy || !description.trim()}
            >
              {isSaving ? tCommon("saving") : tCommon("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

type DescriptionDiffSegment = {
  kind: "same" | "added" | "removed";
  text: string;
};

function buildDescriptionDiff(from: string, to: string): DescriptionDiffSegment[] {
  const oldTokens = tokenizeDescription(from);
  const newTokens = tokenizeDescription(to);
  const lcs: number[][] = Array.from({ length: oldTokens.length + 1 }, () =>
    Array(newTokens.length + 1).fill(0),
  );

  for (let i = oldTokens.length - 1; i >= 0; i -= 1) {
    for (let j = newTokens.length - 1; j >= 0; j -= 1) {
      const oldToken = oldTokens[i]!;
      const newToken = newTokens[j]!;
      lcs[i]![j] =
        oldToken === newToken
          ? lcsValue(lcs, i + 1, j + 1) + 1
          : Math.max(lcsValue(lcs, i + 1, j), lcsValue(lcs, i, j + 1));
    }
  }

  const segments: DescriptionDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < oldTokens.length && j < newTokens.length) {
    const oldToken = oldTokens[i]!;
    const newToken = newTokens[j]!;
    if (oldToken === newToken) {
      pushDiffSegment(segments, "same", oldToken);
      i += 1;
      j += 1;
    } else if (lcsValue(lcs, i + 1, j) >= lcsValue(lcs, i, j + 1)) {
      pushDiffSegment(segments, "removed", oldToken);
      i += 1;
    } else {
      pushDiffSegment(segments, "added", newToken);
      j += 1;
    }
  }
  while (i < oldTokens.length) {
    pushDiffSegment(segments, "removed", oldTokens[i]!);
    i += 1;
  }
  while (j < newTokens.length) {
    pushDiffSegment(segments, "added", newTokens[j]!);
    j += 1;
  }
  return segments;
}

function lcsValue(matrix: number[][], i: number, j: number): number {
  return matrix[i]?.[j] ?? 0;
}

function tokenizeDescription(value: string): string[] {
  return value.match(/\s+|[^\s]+/g) ?? [];
}

function pushDiffSegment(
  segments: DescriptionDiffSegment[],
  kind: DescriptionDiffSegment["kind"],
  text: string,
) {
  const last = segments.at(-1);
  if (last?.kind === kind) {
    last.text += text;
  } else {
    segments.push({ kind, text });
  }
}
