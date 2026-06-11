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

export function NewCredentialDialog({
  variant = "default",
}: {
  /** "outline" when rendered next to the primary add-model button. */
  variant?: "default" | "outline";
}) {
  const t = useTranslations("Providers.credential");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setLabel("");
      setBaseUrl("");
      setApiKey("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await createProviderCredentialAction({
        kind: "openai-compatible",
        label,
        baseUrl,
        apiKey,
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
      <Button variant={variant} onClick={() => setOpen(true)}>
        {t("newButton")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("newTitle")}
        description={t("newDescription")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("adding") : t("addButton")}
        submitting={submitting}
        submitDisabled={!label || !apiKey || !baseUrl}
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
        <div className="grid gap-2">
          <Label htmlFor="apiKey">{t("apiKeyLabel")}</Label>
          <Input
            id="apiKey"
            type="password"
            required
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>
      </FormDialog>
    </>
  );
}
