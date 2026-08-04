"use client";

/**
 * Step 1 of the service builder: name, purpose, audience, owner. Submitting
 * persists the service as a draft (slug derived server-side) and moves to the
 * resumable /services/[slug]/setup journey.
 */
import { useState, useTransition } from "react";
import { Library, MessagesSquare, Send, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { createServiceDraftAction } from "@/app/actions/services";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function PurposeForm({
  ownerUserId,
  ownerName,
}: {
  ownerUserId: string;
  ownerName: string;
}) {
  const t = useTranslations("Services.builder.purpose");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [audience, setAudience] = useState("");

  const valid = name.trim().length > 0;

  function submit() {
    if (!valid || pending) return;
    startTransition(async () => {
      try {
        const detail = await createServiceDraftAction({
          name: name.trim(),
          ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
          ...(audience.trim() ? { audience: audience.trim() } : {}),
          ownerUserId,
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
          <Label htmlFor="service-name">{t("nameLabel")}</Label>
          <Input
            id="service-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("namePlaceholder")}
            maxLength={200}
            aria-required
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="service-purpose">{t("purposeLabel")}</Label>
          <Textarea
            id="service-purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder={t("purposePlaceholder")}
            rows={3}
            maxLength={2000}
          />
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t("purposeHint")}</p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="service-audience">{t("audienceLabel")}</Label>
          <Input
            id="service-audience"
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
            placeholder={t("audiencePlaceholder")}
            maxLength={500}
          />
        </div>
        <p className="text-muted-foreground text-[12px]">{t("owner", { name: ownerName })}</p>
      </Card>

      {/* What a service is — set expectations before the operator commits. */}
      <Card className="bg-surface-2/60 grid gap-2.5 px-5 py-4">
        <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
          {t("explainerEyebrow")}
        </span>
        <ul className="grid gap-2 text-[12px] leading-relaxed">
          <li className="flex items-start gap-2">
            <Library className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t("explainerKnowledge")}
          </li>
          <li className="flex items-start gap-2">
            <Sparkles className="text-muted-foreground mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t("explainerBehavior")}
          </li>
          <li className="flex items-start gap-2">
            <MessagesSquare
              className="text-muted-foreground mt-0.5 size-3.5 shrink-0"
              aria-hidden
            />
            {t("explainerPublication")}
          </li>
        </ul>
      </Card>

      <div className="flex items-center justify-end gap-3">
        {/* The blocking reason lives beside the button — same pattern as the
            builder's knowledge step, so a disabled CTA is never unexplained. */}
        {!valid ? (
          <p className="text-muted-foreground text-[12px]">{t("nameRequiredHint")}</p>
        ) : null}
        <Button type="submit" disabled={!valid || pending}>
          <Send className="size-3.5" aria-hidden />
          {pending ? t("creating") : t("createCta")}
        </Button>
      </div>
    </form>
  );
}
