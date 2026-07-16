"use client";

/**
 * "Ta över som tjänst" — turns a Stage-1 candidate into a persistent service.
 * Prefills name from the grant and derives the slug; the operator states the
 * purpose (the one field only a human can supply). Unrestricted candidates
 * must tick the explicit-approval checkbox — the command rejects them
 * otherwise, mirroring the ceiling-subset invariant.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { slugify } from "@/lib/text/slug";
import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field-error";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { adoptServiceCandidateAction } from "@/app/actions/services";

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function AdoptServiceDialog({
  apiKeyId,
  grantName,
  unrestricted,
}: {
  apiKeyId: string;
  grantName: string;
  unrestricted: boolean;
}) {
  const t = useTranslations("Services.adoptDialog");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(grantName);
  const [slug, setSlug] = useState(slugify(grantName, "tjanst"));
  const [slugTouched, setSlugTouched] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [audience, setAudience] = useState("");
  const [acceptUnrestricted, setAcceptUnrestricted] = useState(false);
  const [slugError, setSlugError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName(grantName);
      setSlug(slugify(grantName, "tjanst"));
      setSlugTouched(false);
      setPurpose("");
      setAudience("");
      setAcceptUnrestricted(false);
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
      await adoptServiceCandidateAction({
        apiKeyId,
        slug,
        name,
        purpose,
        audience: audience.trim() === "" ? undefined : audience,
        acceptUnrestricted: unrestricted ? acceptUnrestricted : undefined,
      });
      toast.success(t("toastSuccess"));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {t("openButton")}
      </Button>

      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("title")}
        description={t("description", { grant: grantName })}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("adopting") : t("adopt")}
        submitting={submitting}
        submitDisabled={!name || !slug || !purpose || (unrestricted && !acceptUnrestricted)}
      >
        <div className="grid gap-2">
          <Label htmlFor="adopt-name">{t("nameLabel")}</Label>
          <Input
            id="adopt-name"
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (!slugTouched) setSlug(slugify(e.target.value, "tjanst"));
            }}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="adopt-slug">{t("slugLabel")}</Label>
          <Input
            id="adopt-slug"
            required
            value={slug}
            aria-invalid={slugError ? true : undefined}
            aria-describedby={slugError ? "adopt-slug-error" : undefined}
            onChange={(e) => {
              setSlug(e.target.value);
              setSlugTouched(true);
              if (slugError) setSlugError(null);
            }}
          />
          <FieldError id="adopt-slug-error" message={slugError} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="adopt-purpose">{t("purposeLabel")}</Label>
          <Textarea
            id="adopt-purpose"
            required
            rows={3}
            placeholder={t("purposePlaceholder")}
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="adopt-audience">{t("audienceLabel")}</Label>
          <Input
            id="adopt-audience"
            placeholder={t("audiencePlaceholder")}
            value={audience}
            onChange={(e) => setAudience(e.target.value)}
          />
        </div>
        {unrestricted ? (
          <div className="border-warning/40 bg-warning/5 grid gap-2 rounded-lg border p-3">
            <p className="text-[12.5px]">{t("unrestrictedWarning")}</p>
            <div className="flex items-start gap-2">
              <Checkbox
                id="adopt-accept-unrestricted"
                checked={acceptUnrestricted}
                onCheckedChange={(v) => setAcceptUnrestricted(v === true)}
              />
              <Label htmlFor="adopt-accept-unrestricted" className="text-[12.5px] font-normal">
                {t("acceptUnrestrictedLabel")}
              </Label>
            </div>
          </div>
        ) : null}
      </FormDialog>
    </>
  );
}
