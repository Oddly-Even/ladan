"use client";

import { useState } from "react";
import { toast } from "sonner";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { FormDialog } from "@/components/ui/form-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createEneoConnectionAction, updateEneoConnectionAction } from "@/app/actions/eneo";

export type ConnectionDialogConnection = {
  id: string;
  label: string;
  baseUrl: string;
  serviceKeyPreview: string;
};

/**
 * Create or edit an Eneo connection. With no `connection`, renders a "New
 * connection" button + empty form. With a `connection`, renders an "Edit"
 * button; the service-key field is left blank and only sent when the operator
 * types a new one (the server keeps the stored key otherwise).
 */
export function ConnectionDialog({
  connection,
  returnTo,
}: {
  connection?: ConnectionDialogConnection;
  returnTo?: string;
}) {
  const t = useTranslations("Eneo.connection");
  const router = useRouter();
  const editing = Boolean(connection);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState(connection?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [serviceKey, setServiceKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Save validates the credential against the live instance, so a failure is a
  // property of the form the operator has to fix — it stays in the dialog next
  // to the fields rather than flashing past as a toast behind it.
  const [saveError, setSaveError] = useState<string | null>(null);

  function reset() {
    setLabel(connection?.label ?? "");
    setBaseUrl(connection?.baseUrl ?? "");
    setServiceKey("");
    setSaveError(null);
  }

  function close() {
    setOpen(false);
    setTimeout(reset, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSaveError(null);
    try {
      if (connection) {
        await updateEneoConnectionAction(connection.id, {
          label,
          baseUrl,
          ...(serviceKey ? { serviceKey } : {}),
        });
        toast.success(t("toastUpdated"));
      } else {
        await createEneoConnectionAction({ label, baseUrl, serviceKey });
        toast.success(t("toastAdded"));
      }
      close();
      if (!connection && returnTo) {
        router.push(returnTo);
      } else {
        router.refresh();
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {editing ? (
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          {t("editButton")}
        </Button>
      ) : (
        <Button onClick={() => setOpen(true)}>{t("newButton")}</Button>
      )}
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={editing ? t("editTitle") : t("newTitle")}
        description={editing ? t("editDescription") : t("newDescription")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("saving") : t("saveButton")}
        submitting={submitting}
        submitDisabled={!label || !baseUrl || (!editing && !serviceKey)}
      >
        {saveError ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>{t("validationFailedTitle")}</AlertTitle>
            <AlertDescription>{saveError}</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid gap-2">
          <Label htmlFor="eneo-label">{t("labelLabel")}</Label>
          <Input
            id="eneo-label"
            required
            placeholder={t("labelPlaceholder")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="eneo-base-url">{t("baseUrlLabel")}</Label>
          <Input
            id="eneo-base-url"
            type="url"
            required
            placeholder={t("baseUrlPlaceholder")}
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              setSaveError(null);
            }}
          />
          <p className="text-muted-foreground text-xs">{t("baseUrlHelp")}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="eneo-key">{t("keyLabel")}</Label>
          <Input
            id="eneo-key"
            type="password"
            autoComplete="off"
            required={!editing}
            placeholder={
              editing
                ? t("keyKeepPlaceholder", { preview: connection!.serviceKeyPreview })
                : undefined
            }
            value={serviceKey}
            onChange={(e) => {
              setServiceKey(e.target.value);
              setSaveError(null);
            }}
          />
          <p className="text-muted-foreground text-xs">{t("keyHelp")}</p>
        </div>
      </FormDialog>
    </>
  );
}
