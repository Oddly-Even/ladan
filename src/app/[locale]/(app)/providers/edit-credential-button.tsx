"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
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
import { updateProviderCredentialAction } from "@/app/actions/providers";

/**
 * Edit-provider control shown in the provider card header. Lets the operator
 * rename the credential, change the base URL, and rotate the API key (the key
 * field is write-only — left blank, the stored key is kept). `kind` is
 * immutable; register a new credential to switch provider surface.
 */
export function EditCredentialButton({
  id,
  label,
  kind,
  baseUrl,
  dataLocality,
}: {
  id: string;
  label: string;
  kind: string;
  baseUrl: string | null;
  dataLocality: DataLocality;
}) {
  const t = useTranslations("Providers.credential");
  const tCommon = useTranslations("Common");
  const tConfidentiality = useTranslations("Confidentiality");
  const localityLabel = useLocalityLabel();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [nextLabel, setNextLabel] = useState(label);
  const [nextBaseUrl, setNextBaseUrl] = useState(baseUrl ?? "");
  const [nextLocality, setNextLocality] = useState<DataLocality>(dataLocality);
  const [apiKey, setApiKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    // Reset after the close animation so the dialog reopens pristine — the
    // key field especially must never retain a typed secret.
    setTimeout(() => {
      setNextLabel(label);
      setNextBaseUrl(baseUrl ?? "");
      setNextLocality(dataLocality);
      setApiKey("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const patch: {
        label?: string;
        baseUrl?: string | null;
        apiKey?: string;
        dataLocality?: DataLocality;
      } = {};
      if (nextLabel !== label) patch.label = nextLabel;
      const trimmedUrl = nextBaseUrl.trim() || null;
      if (trimmedUrl !== baseUrl) patch.baseUrl = trimmedUrl;
      if (nextLocality !== dataLocality) patch.dataLocality = nextLocality;
      if (apiKey) patch.apiKey = apiKey;

      if (Object.keys(patch).length === 0) {
        toast.info(t("toastNothingChanged"));
        close();
        return;
      }
      await updateProviderCredentialAction(id, patch);
      toast.success(t("toastUpdated"));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  const requiresBaseUrl = kind === "openai-compatible";

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("editTooltip")}
        title={t("editTooltip")}
        onClick={() => setOpen(true)}
      >
        <Pencil className="size-4" />
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("editTitle")}
        description={t("editDescription")}
        onSubmit={onSubmit}
        submitLabel={submitting ? tCommon("saving") : tCommon("save")}
        submitting={submitting}
        submitDisabled={!nextLabel || (requiresBaseUrl && !nextBaseUrl.trim())}
      >
        <div className="grid gap-2">
          <Label htmlFor="edit-label">{t("labelLabel")}</Label>
          <Input
            id="edit-label"
            required
            value={nextLabel}
            onChange={(e) => setNextLabel(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-baseUrl">{t("baseUrlLabel")}</Label>
          <Input
            id="edit-baseUrl"
            type="url"
            required={requiresBaseUrl}
            placeholder={t("baseUrlPlaceholder")}
            value={nextBaseUrl}
            onChange={(e) => setNextBaseUrl(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-apiKey">{t("apiKeyLabel")}</Label>
          <Input
            id="edit-apiKey"
            type="password"
            autoComplete="off"
            placeholder={t("apiKeyEditPlaceholder")}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">{t("apiKeyEditHelp")}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-dataLocality">{tConfidentiality("localityLabel")}</Label>
          <Select
            value={nextLocality}
            onValueChange={(v) => v && setNextLocality(v as DataLocality)}
          >
            <SelectTrigger id="edit-dataLocality" className="w-full">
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
