"use client";

/**
 * "Ny tjänst" — creates a bare service declaration (purpose first). Knowledge
 * and channels are attached afterward on the service page; creating a service
 * provisions nothing, so the dialog stays a focused four-field form.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { slugify } from "@/lib/text/slug";
import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createServiceAction } from "@/app/actions/services";

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function NewServiceDialog({
  buttonVariant = "default",
  open: openProp,
  onOpenChange,
  renderTrigger = true,
}: {
  buttonVariant?: "default" | "outline";
  /** Controlled open state (pair with onOpenChange); omit for uncontrolled. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** False when an external control (split-button menu) opens the dialog. */
  renderTrigger?: boolean;
}) {
  const t = useTranslations("Services.newDialog");
  const router = useRouter();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = openProp ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [audience, setAudience] = useState("");
  const [slugError, setSlugError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName("");
      setSlug("");
      setSlugTouched(false);
      setPurpose("");
      setAudience("");
      setSlugError(null);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!SLUG_RE.test(slug)) {
      setSlugError(t("slugInvalid"));
      return;
    }
    setSlugError(null);
    setSubmitting(true);
    try {
      await createServiceAction({
        slug,
        name,
        purpose,
        audience: audience.trim() === "" ? undefined : audience,
      });
      toast.success(t("toastSuccess"));
      router.push(`/services/${slug}`);
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {renderTrigger ? (
        <Button type="button" variant={buttonVariant} onClick={() => setOpen(true)}>
          {t("openButton")}
        </Button>
      ) : null}

      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("creating") : t("create")}
        submitting={submitting}
        submitDisabled={!name || !slug || !purpose}
      >
        <div className="grid gap-2">
          <Label htmlFor="service-name">{t("nameLabel")}</Label>
          <Input
            id="service-name"
            required
            placeholder={t("namePlaceholder")}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!slugTouched) setSlug(slugify(e.target.value, ""));
            }}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="service-slug">{t("slugLabel")}</Label>
          <Input
            id="service-slug"
            required
            value={slug}
            aria-invalid={slugError ? true : undefined}
            aria-describedby={slugError ? "service-slug-error" : undefined}
            onChange={(e) => {
              setSlug(e.target.value);
              setSlugTouched(true);
              if (slugError) setSlugError(null);
            }}
          />
          <FieldError id="service-slug-error" message={slugError} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="service-purpose">{t("purposeLabel")}</Label>
          <Textarea
            id="service-purpose"
            required
            rows={3}
            placeholder={t("purposePlaceholder")}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="service-audience">{t("audienceLabel")}</Label>
          <Input
            id="service-audience"
            placeholder={t("audiencePlaceholder")}
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
          />
        </div>
      </FormDialog>
    </>
  );
}
