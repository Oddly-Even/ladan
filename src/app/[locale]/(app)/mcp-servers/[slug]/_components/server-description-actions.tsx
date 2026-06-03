"use client";

import { useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2, Pencil, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { generateServerDescriptionDraftAction } from "@/app/actions/ai-helpers";
import { updateMcpServerAction } from "@/app/actions/mcp-servers";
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
import { DescriptionDiff } from "../../_components/description-diff";

const MAX_CHARS = 2000;

/**
 * Operator-facing server description with an inline editor + ✨ assistant.
 * Shown under the detail-page header for every server type. The description is
 * admin-UI chrome (listing/filtering) and never reaches the MCP wire — see
 * `src/lib/ai-helpers/server-descriptions.ts`.
 */
export function ServerDescriptionActions({
  serverSlug,
  description: persisted,
}: {
  serverSlug: string;
  description: string;
}) {
  const t = useTranslations("McpServers.serverDescription");
  const tCommon = useTranslations("Common");
  const locale = useLocale();
  const router = useRouter();
  const [isGenerating, startGenerateTransition] = useTransition();
  const [isSaving, startSaveTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [draftFromAssistant, setDraftFromAssistant] = useState(false);
  const [value, setValue] = useState(persisted);
  const isBusy = isGenerating || isSaving;

  function openEditor() {
    setValue(persisted);
    setDraftFromAssistant(false);
    setOpen(true);
  }

  function generate() {
    startGenerateTransition(async () => {
      try {
        const draft = await generateServerDescriptionDraftAction(serverSlug, locale);
        setValue(draft.description);
        setDraftFromAssistant(true);
        setOpen(true);
        toast.success(t("toastGenerated"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastGenerateFailed"));
      }
    });
  }

  function save() {
    startSaveTransition(async () => {
      try {
        await updateMcpServerAction(serverSlug, { description: value.trim() });
        toast.success(t("toastSaved"));
        router.refresh();
        setOpen(false);
        setDraftFromAssistant(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastSaveFailed"));
      }
    });
  }

  return (
    <div className="flex items-start justify-between gap-3">
      {persisted ? (
        <p className="text-muted-foreground max-w-prose font-mono text-sm leading-relaxed">
          {persisted}
        </p>
      ) : (
        <p className="text-muted-foreground/70 self-center font-mono text-sm">{t("empty")}</p>
      )}

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={generate}
          disabled={isBusy}
          title={t("generate")}
        >
          {isGenerating ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
          {isGenerating ? t("generating") : t("generate")}
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          onClick={openEditor}
          disabled={isBusy}
          title={t("edit")}
          aria-label={t("edit")}
        >
          <Pencil />
        </Button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {draftFromAssistant ? t("reviewGeneratedTitle") : t("editTitle")}
            </DialogTitle>
            <DialogDescription>{t("editDescription")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="server-description">{t("descriptionLabel")}</Label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={generate}
                disabled={isBusy}
              >
                {isGenerating ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Sparkles className="size-3.5" />
                )}
                {isGenerating ? t("generating") : t("generate")}
              </Button>
            </div>
            <Textarea
              id="server-description"
              value={value}
              maxLength={MAX_CHARS}
              rows={6}
              placeholder={t("placeholder")}
              onChange={(event) => setValue(event.target.value)}
              disabled={isBusy}
            />
            <p className="text-muted-foreground text-[11px]">
              {t("count", { count: value.length })}
            </p>
            {draftFromAssistant ? (
              <p className="text-muted-foreground text-[11px]">{t("unsavedDraft")}</p>
            ) : null}
            <DescriptionDiff
              from={persisted}
              to={value}
              title={t("diffTitle")}
              addedLabel={t("diffAdded")}
              removedLabel={t("diffRemoved")}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={isBusy}>
              {tCommon("cancel")}
            </Button>
            <Button type="button" onClick={save} disabled={isBusy}>
              {isSaving ? tCommon("saving") : tCommon("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
