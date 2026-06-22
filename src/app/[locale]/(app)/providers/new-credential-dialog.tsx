"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DATA_LOCALITIES, useLocalityLabel } from "@/components/confidentiality/locality-badge";
import type { DataLocality } from "@/lib/confidentiality/levels";
import { createProviderCredentialAction } from "@/app/actions/providers";

export function NewCredentialDialog({
  variant = "default",
}: {
  /** "outline" when rendered next to the primary add-model button. */
  variant?: "default" | "outline";
}) {
  const t = useTranslations("Providers.credential");
  const tConfidentiality = useTranslations("Confidentiality");
  const localityLabel = useLocalityLabel();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [dataLocality, setDataLocality] = useState<DataLocality>("external");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setLabel("");
      setBaseUrl("");
      setApiKey("");
      setDataLocality("external");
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
        dataLocality,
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
        <div className="grid gap-2">
          <Label htmlFor="dataLocality">{tConfidentiality("localityLabel")}</Label>
          <Select
            value={dataLocality}
            onValueChange={(v) => v && setDataLocality(v as DataLocality)}
          >
            <SelectTrigger id="dataLocality" className="w-full">
              <SelectValue>{(v: unknown) => localityLabel(v as DataLocality)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {DATA_LOCALITIES.map((loc) => (
                <SelectItem key={loc} value={loc}>
                  {localityLabel(loc)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">{tConfidentiality("localityHint")}</p>
        </div>
      </FormDialog>
    </>
  );
}
