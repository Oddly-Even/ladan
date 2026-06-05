"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  createOpenWebUiConnectionAction,
  updateOpenWebUiConnectionAction,
} from "@/app/actions/openwebui";

export type ConnectionDialogConnection = {
  id: string;
  label: string;
  baseUrl: string;
  adminTokenPreview: string;
};

/**
 * Create or edit an OpenWebUI connection. With no `connection`, renders a "New
 * connection" button + empty form. With a `connection`, renders an "Edit"
 * button; the token field is left blank and only sent when the operator types
 * a new one (the server keeps the stored token otherwise).
 */
export function ConnectionDialog({ connection }: { connection?: ConnectionDialogConnection }) {
  const t = useTranslations("OpenWebUI.connection");
  const router = useRouter();
  const editing = Boolean(connection);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState(connection?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [adminToken, setAdminToken] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function reset() {
    setLabel(connection?.label ?? "");
    setBaseUrl(connection?.baseUrl ?? "");
    setAdminToken("");
  }

  function close() {
    setOpen(false);
    setTimeout(reset, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      if (connection) {
        await updateOpenWebUiConnectionAction(connection.id, {
          label,
          baseUrl,
          ...(adminToken ? { adminToken } : {}),
        });
        toast.success(t("toastUpdated"));
      } else {
        await createOpenWebUiConnectionAction({ label, baseUrl, adminToken });
        toast.success(t("toastAdded"));
      }
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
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
        submitDisabled={!label || !baseUrl || (!editing && !adminToken)}
      >
        <div className="grid gap-2">
          <Label htmlFor="ow-label">{t("labelLabel")}</Label>
          <Input
            id="ow-label"
            required
            placeholder={t("labelPlaceholder")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="ow-base-url">{t("baseUrlLabel")}</Label>
          <Input
            id="ow-base-url"
            type="url"
            required
            placeholder={t("baseUrlPlaceholder")}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">{t("baseUrlHelp")}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="ow-token">{t("tokenLabel")}</Label>
          <Input
            id="ow-token"
            type="password"
            autoComplete="off"
            required={!editing}
            placeholder={
              editing
                ? t("tokenKeepPlaceholder", { preview: connection!.adminTokenPreview })
                : undefined
            }
            value={adminToken}
            onChange={(e) => setAdminToken(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">{t("tokenHelp")}</p>
        </div>
      </FormDialog>
    </>
  );
}
