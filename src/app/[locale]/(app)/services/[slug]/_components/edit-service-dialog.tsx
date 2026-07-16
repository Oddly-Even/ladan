"use client";

/**
 * Edit the service declaration (name / purpose / audience / fine-grained
 * capabilities). Shared by every "ange målgrupp" affordance on the page —
 * header meta, checklist recommendation row, next-step card — via trigger
 * variants (serializable props; the server page can't pass render functions),
 * with optional initial focus on the audience field.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { updateServiceAction } from "@/app/actions/services";
import { SERVICE_CAPABILITIES } from "@/lib/schemas/service";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export function EditServiceDialog({
  slug,
  initialName,
  initialPurpose,
  initialAudience,
  initialCapabilities,
  triggerVariant = "primary",
  triggerLabel,
  focusAudience = false,
}: {
  slug: string;
  initialName: string;
  initialPurpose: string;
  initialAudience: string | null;
  initialCapabilities: Capability[];
  /** How the opener renders; defaults to the primary "Redigera tjänst" button. */
  triggerVariant?: "primary" | "outline" | "link";
  /** Opener text; defaults to the shared "Redigera tjänst" label. */
  triggerLabel?: string;
  /** Land focus on the audience field (the "ange målgrupp" affordances). */
  focusAudience?: boolean;
}) {
  const t = useTranslations("Services.detail");
  const tApiKeys = useTranslations("ApiKeys");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initialName);
  const [purpose, setPurpose] = useState(initialPurpose);
  const [audience, setAudience] = useState(initialAudience ?? "");
  const [capabilities, setCapabilities] = useState<Set<Capability>>(new Set(initialCapabilities));
  const [submitting, setSubmitting] = useState(false);

  function toggle(capability: Capability) {
    const next = new Set(capabilities);
    if (next.has(capability)) next.delete(capability);
    else next.add(capability);
    setCapabilities(next);
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    try {
      await updateServiceAction(slug, {
        name,
        purpose,
        audience: audience.trim() || null,
        capabilities: [...capabilities],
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
        submitDisabled={!name.trim() || !purpose.trim() || capabilities.size === 0}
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
        <fieldset className="grid gap-2">
          <legend className="text-[13px] font-medium">{t("editCapabilities")}</legend>
          <div className="border-border-subtle grid max-h-56 grid-cols-2 gap-1 overflow-y-auto rounded-lg border p-2">
            {SERVICE_CAPABILITIES.map((capability) => (
              <label
                key={capability}
                className="hover:bg-surface-2 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px]"
              >
                <Checkbox
                  checked={capabilities.has(capability)}
                  onCheckedChange={() => toggle(capability)}
                />
                {tApiKeys(`scope.capabilityShort.${capability}`)}
              </label>
            ))}
          </div>
        </fieldset>
      </FormDialog>
    </>
  );
}
