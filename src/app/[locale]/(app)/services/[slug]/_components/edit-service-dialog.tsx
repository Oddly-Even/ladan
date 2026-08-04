"use client";

/**
 * Edit the service declaration: name, purpose, audience. Shared by every
 * "ange målgrupp" affordance on the page — header meta, checklist
 * recommendation row, next-step card — via trigger variants (serializable
 * props; the server page can't pass render functions), with optional initial
 * focus on the audience field.
 *
 * Behaviour is deliberately NOT edited here. It has exactly one home — the
 * three plain-Swedish switches in `ServiceBehaviorSwitches` — because a second,
 * capability-level editor let a service end up with a group half on, reading
 * "på" in one place and off in another, in vocabulary a non-technical operator
 * never sees anywhere else in the console.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { updateServiceAction } from "@/app/actions/services";

export function EditServiceDialog({
  slug,
  initialName,
  initialPurpose,
  initialAudience,
  triggerVariant = "primary",
  triggerLabel,
  focusPurpose = false,
  focusAudience = false,
}: {
  slug: string;
  initialName: string;
  initialPurpose: string | null;
  initialAudience: string | null;
  /** How the opener renders; defaults to the primary "Redigera tjänst" button. */
  triggerVariant?: "primary" | "outline" | "link";
  /** Opener text; defaults to the shared "Redigera tjänst" label. */
  triggerLabel?: string;
  /** Land focus on the purpose field (the "ange syfte" affordances). */
  focusPurpose?: boolean;
  /** Land focus on the audience field (the "ange målgrupp" affordances). */
  focusAudience?: boolean;
}) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initialName);
  const [purpose, setPurpose] = useState(initialPurpose ?? "");
  const [audience, setAudience] = useState(initialAudience ?? "");
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    try {
      await updateServiceAction(slug, {
        name,
        purpose: purpose.trim() || null,
        audience: audience.trim() || null,
      });
      toast.success(t("toastUpdated"));
      setOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  const label = triggerLabel ?? t("edit");
  return (
    <>
      {triggerVariant === "link" ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-foreground/80 hover:text-foreground underline underline-offset-4"
        >
          {label}
        </button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant={triggerVariant === "outline" ? "outline" : "default"}
          onClick={() => setOpen(true)}
        >
          {label}
        </Button>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("editTitle")}
        description={t("editBody")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("saving") : t("save")}
        submitting={submitting}
        submitDisabled={!name.trim()}
      >
        <div className="grid gap-2">
          <Label htmlFor="service-edit-name">{t("editName")}</Label>
          <Input
            id="service-edit-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="service-edit-purpose">{t("editPurpose")}</Label>
          <Textarea
            id="service-edit-purpose"
            rows={3}
            autoFocus={focusPurpose}
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="service-edit-audience">{t("editAudience")}</Label>
          <Input
            id="service-edit-audience"
            autoFocus={focusAudience}
            value={audience}
            onChange={(event) => setAudience(event.target.value)}
          />
        </div>
        <p className="text-muted-foreground text-[12px] leading-relaxed">{t("editBehaviorNote")}</p>
      </FormDialog>
    </>
  );
}
