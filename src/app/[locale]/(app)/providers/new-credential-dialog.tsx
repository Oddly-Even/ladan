"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createProviderCredentialAction } from "@/app/actions/providers";

export function NewCredentialDialog() {
  const t = useTranslations("Providers.credential");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setLabel("");
      setBaseUrl("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // The API key isn't collected here: secrets never live in the config
      // document. The provider is staged into the working draft and the key is
      // supplied when the operator reviews & promotes in Config.
      await createProviderCredentialAction({
        kind: "openai-compatible",
        label,
        baseUrl,
      });
      toast.success(t("toastAdded"));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastAddFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>{t("newButton")}</Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("newTitle")}
        description={t("newDescription")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("adding") : t("addButton")}
        submitting={submitting}
        submitDisabled={!label || !baseUrl}
      >
        <div className="grid gap-2">
          <Label htmlFor="label">{t("labelLabel")}</Label>
          <Input
            id="label"
            required
            placeholder={t("labelPlaceholder")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="baseUrl">{t("baseUrlLabel")}</Label>
          <Input
            id="baseUrl"
            type="url"
            required
            placeholder={t("baseUrlPlaceholder")}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">{t("baseUrlHelp")}</p>
        </div>
        <p className="text-muted-foreground text-xs">{t("keyAtPromoteHelp")}</p>
      </FormDialog>
    </>
  );
}
