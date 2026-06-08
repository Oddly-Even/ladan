"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createServerFromTemplateAction } from "@/app/actions/mcp-templates";

/** Slugify a label into a valid mcp-server slug (lowercase, hyphens, no edges). */
export function slugify(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `openwebui-${base || "models"}`.slice(0, 80).replace(/-+$/g, "");
}

/**
 * Provision the `openwebui-models` MCP server for a connection, then jump to
 * its detail page (which carries the OpenAPI connect panel to paste into
 * OpenWebUI). The template is hidden from the generic gallery, so this is the
 * one place it's created.
 */
export function ConnectServerButton({
  connectionId,
  connectionLabel,
}: {
  connectionId: string;
  connectionLabel: string;
}) {
  const t = useTranslations("OpenWebUI.connect");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState(() => slugify(connectionLabel));
  const [name, setName] = useState(`OpenWebUI – ${connectionLabel}`);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await createServerFromTemplateAction({
        slug,
        name,
        templateId: "openwebui-models",
        parameterValues: { connection_id: connectionId },
        auth: { mode: "api_key" },
      });
      toast.success(t("toastCreated"));
      router.push(`/mcp-servers/${created.slug}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        {t("button")}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("creating") : t("createButton")}
        submitting={submitting}
        submitDisabled={!slug || !name}
      >
        <div className="grid gap-2">
          <Label htmlFor="ow-server-name">{t("nameLabel")}</Label>
          <Input
            id="ow-server-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="ow-server-slug">{t("slugLabel")}</Label>
          <Input
            id="ow-server-slug"
            required
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">{t("slugHelp")}</p>
        </div>
      </FormDialog>
    </>
  );
}
