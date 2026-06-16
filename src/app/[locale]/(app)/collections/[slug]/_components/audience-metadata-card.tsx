"use client";

import { useState, useTransition } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { updateCollectionAction } from "@/app/actions/collections";
import { generateCollectionAudienceDraftAction } from "@/app/actions/ai-helpers";

const MAX_QUESTIONS = 12;

/**
 * Editor for the collection's END-USER-FACING audience metadata
 * (`audience_description` + `example_questions`) — the text the
 * `describe_scope` tool and the per-grant launch kit relay to chat users.
 * Authored in the org's language, so the inputs are free text, not localized
 * content. Questions are edited one-per-line (a plain textarea beats a
 * hand-rolled list editor for a dozen short strings).
 */
export function AudienceMetadataCard({
  slug,
  audienceDescription,
  exampleQuestions,
}: {
  slug: string;
  audienceDescription: string | null;
  exampleQuestions: string[] | null;
}) {
  const t = useTranslations("Collections.detail.audience");
  const router = useRouter();

  const [description, setDescription] = useState(audienceDescription ?? "");
  const [questions, setQuestions] = useState((exampleQuestions ?? []).join("\n"));
  const [saving, setSaving] = useState(false);
  const [isGenerating, startGenerateTransition] = useTransition();

  // ✨ helper-model draft: fills the form for review, never saves directly.
  function generate() {
    startGenerateTransition(async () => {
      try {
        const draft = await generateCollectionAudienceDraftAction(slug);
        setDescription(draft.audienceDescription);
        setQuestions(draft.exampleQuestions.join("\n"));
        toast.success(t("generated"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("generateFailed"));
      }
    });
  }

  async function onSave() {
    setSaving(true);
    const trimmedDescription = description.trim();
    const parsedQuestions = questions
      .split("\n")
      .map((q) => q.trim())
      .filter((q) => q.length > 0)
      .slice(0, MAX_QUESTIONS);
    try {
      await updateCollectionAction(slug, {
        audienceDescription: trimmedDescription === "" ? null : trimmedDescription,
        exampleQuestions: parsedQuestions.length === 0 ? null : parsedQuestions,
      });
      toast.success(t("saved"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex items-start justify-between gap-3">
        <div className="grid gap-1.5">
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription className="max-w-2xl text-pretty">{t("subtitle")}</CardDescription>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={generate}
          disabled={saving || isGenerating}
          title={t("generate")}
        >
          {isGenerating ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Sparkles className="size-3.5" />
          )}
          {isGenerating ? t("generating") : t("generate")}
        </Button>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-1.5">
          <label htmlFor="audience-description" className="text-sm font-medium">
            {t("descriptionLabel")}
          </label>
          <Textarea
            id="audience-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("descriptionPlaceholder")}
            rows={2}
            maxLength={2000}
          />
          <span className="text-muted-foreground text-[11px]">{t("descriptionHelp")}</span>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="audience-questions" className="text-sm font-medium">
            {t("questionsLabel")}
          </label>
          <Textarea
            id="audience-questions"
            value={questions}
            onChange={(e) => setQuestions(e.target.value)}
            placeholder={t("questionsPlaceholder")}
            rows={5}
          />
          <span className="text-muted-foreground text-[11px]">
            {t("questionsHelp", { max: MAX_QUESTIONS })}
          </span>
        </div>
      </CardContent>
      <CardFooter className="border-border-subtle justify-end bg-transparent">
        <Button onClick={onSave} disabled={saving || isGenerating}>
          {saving ? t("saving") : t("saveButton")}
        </Button>
      </CardFooter>
    </Card>
  );
}
