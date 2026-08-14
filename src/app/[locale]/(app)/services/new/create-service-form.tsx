"use client";

/**
 * The one create form on /services/new. The name — the single field EVERY
 * path requires and the one thing a preset cannot supply — sits on top, once.
 * Below it the förlaga choice is a radio-card group (the quickstart presets
 * plus "build from scratch"), the same choice grammar as the builder's
 * destination chooser, with the scratch-only purpose/audience fields disclosed
 * under the group and one CTA whose label follows the choice.
 *
 * A preset whose deployment models are missing cannot be chosen, and a
 * disabled radio card is a dead end that says "no" without saying how — so
 * blocked presets render under the group as plain rows carrying the reason and
 * the link to fix it (the destination chooser's unconfigured-integration
 * treatment).
 */
import { useState, useTransition } from "react";
import {
  AudioLines,
  Blocks,
  FileSpreadsheet,
  Globe2,
  Library,
  MessagesSquare,
  Send,
  Sparkles,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Link, useRouter } from "@/i18n/navigation";
import { createServiceDraftAction } from "@/app/actions/services";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import type { ServicePresetId } from "@/lib/services/preset-ids";

const ICONS: Record<ServicePresetId, typeof FileSpreadsheet> = {
  fileAnalysis: FileSpreadsheet,
  audioTranscription: AudioLines,
  openData: Globe2,
};

export type PresetCard = {
  id: ServicePresetId;
  /** Deployment models this preset needs that are NOT registered. Empty ⇒ ready. */
  missingPrerequisites: string[];
};

type Choice = ServicePresetId | "scratch";

export function CreateServiceForm({
  presets,
  ownerUserId,
  ownerName,
}: {
  presets: PresetCard[];
  ownerUserId: string;
  ownerName: string;
}) {
  const t = useTranslations("Services.builder.presets");
  const tp = useTranslations("Services.builder.purpose");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState("");
  // Scratch is the default because it is the choice that always applies: the
  // presets are shortcuts for the configuration-free services, not the norm.
  const [choice, setChoice] = useState<Choice>("scratch");
  const [purpose, setPurpose] = useState("");
  const [audience, setAudience] = useState("");

  const available = presets.filter((preset) => preset.missingPrerequisites.length === 0);
  const blocked = presets.filter((preset) => preset.missingPrerequisites.length > 0);
  const valid = name.trim().length > 0;
  const scratch = choice === "scratch";

  function submit() {
    if (!valid || pending) return;
    startTransition(async () => {
      try {
        const detail = await createServiceDraftAction({
          name: name.trim(),
          ownerUserId,
          ...(scratch
            ? {
                ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
                ...(audience.trim() ? { audience: audience.trim() } : {}),
              }
            : { preset: choice }),
        });
        router.push(`/services/${detail.slug}/setup`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Card className="grid gap-4 px-5 py-5">
        <div className="grid gap-1.5">
          <Label htmlFor="service-name">{tp("nameLabel")}</Label>
          <Input
            id="service-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={scratch ? tp("namePlaceholder") : t(`card.${choice}.namePlaceholder`)}
            maxLength={200}
            aria-required
          />
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t("nameHint")}</p>
        </div>

        <div className="grid gap-1.5">
          <Label id="service-choice-label">{t("choiceLabel")}</Label>
          <RadioGroup
            aria-labelledby="service-choice-label"
            value={choice}
            onValueChange={(next) => next && setChoice(next as Choice)}
          >
            {available.map((preset) => {
              const Icon = ICONS[preset.id];
              return (
                <RadioGroupCard
                  key={preset.id}
                  value={preset.id}
                  title={
                    <span className="flex items-center gap-2">
                      <Icon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                      {t(`card.${preset.id}.title`)}
                    </span>
                  }
                  description={t(`card.${preset.id}.body`)}
                />
              );
            })}
            <RadioGroupCard
              value="scratch"
              title={
                <span className="flex items-center gap-2">
                  <Blocks className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                  {t("scratch.title")}
                </span>
              }
              description={t("scratch.body")}
            />
          </RadioGroup>

          {blocked.map((preset) => {
            const Icon = ICONS[preset.id];
            return (
              <div
                key={preset.id}
                className="border-input grid gap-1 rounded-lg border border-dashed p-3"
              >
                <span className="text-muted-foreground flex items-center gap-2 text-sm font-medium">
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  {t(`card.${preset.id}.title`)}
                </span>
                <span className="text-muted-foreground text-[11px] leading-relaxed">
                  {t(`card.${preset.id}.body`)}
                </span>
                <p className="text-warning text-[11.5px] leading-relaxed">
                  {t("missingModels", {
                    models: preset.missingPrerequisites
                      .map((kind) => t(`model.${kind}`))
                      .join(", "),
                  })}{" "}
                  <Link href="/providers" className="font-semibold underline underline-offset-4">
                    {t("missingModelsCta")}
                  </Link>
                </p>
              </div>
            );
          })}
        </div>

        {scratch ? (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor="service-purpose">{tp("purposeLabel")}</Label>
              <Textarea
                id="service-purpose"
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder={tp("purposePlaceholder")}
                rows={3}
                maxLength={2000}
              />
              <p className="text-muted-foreground text-[12px] leading-relaxed">
                {tp("purposeHint")}
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="service-audience">{tp("audienceLabel")}</Label>
              <Input
                id="service-audience"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                placeholder={tp("audiencePlaceholder")}
                maxLength={500}
              />
            </div>
          </>
        ) : null}

        <p className="text-muted-foreground text-[12px]">{tp("owner", { name: ownerName })}</p>
      </Card>

      {/* What a service is — set expectations before the operator commits. */}
      <Card className="bg-surface-2/60 grid gap-2.5 px-5 py-4">
        <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
          {tp("explainerEyebrow")}
        </span>
        <ul className="grid gap-2 text-[12px] leading-relaxed">
          <li className="flex items-start gap-2">
            <Library className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            {tp("explainerKnowledge")}
          </li>
          <li className="flex items-start gap-2">
            <Sparkles className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            {tp("explainerBehavior")}
          </li>
          <li className="flex items-start gap-2">
            <MessagesSquare
              className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
              aria-hidden
            />
            {tp("explainerPublication")}
          </li>
        </ul>
      </Card>

      <div className="flex items-center justify-end gap-3">
        {/* The blocking reason lives beside the button — same pattern as the
            builder's knowledge step, so a disabled CTA is never unexplained. */}
        {!valid ? (
          <p className="text-muted-foreground text-[12px]">{tp("nameRequiredHint")}</p>
        ) : null}
        <Button type="submit" disabled={!valid || pending}>
          <Send className="size-3.5" aria-hidden />
          {pending
            ? scratch
              ? tp("creating")
              : t("creating")
            : scratch
              ? tp("createCta")
              : t("createCta")}
        </Button>
      </div>
    </form>
  );
}
