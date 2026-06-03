"use client";

import { useState, useTransition } from "react";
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
import { DescriptionDiff } from "../../_components/description-diff";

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
            <DescriptionDiff
              from={persistedDescription}
              to={description}
              title={t("diffTitle")}
              addedLabel={t("diffAdded")}
              removedLabel={t("diffRemoved")}
            />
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
