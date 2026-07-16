"use client";

/**
 * "Lägg till kanal" — publish the service without leaving its page.
 * Direct MCP mints a grant owned by this service and locked to its knowledge.
 * Existing grants are deliberately not offered here: adopting legacy control
 * plane objects is reconciliation work, not the normal service workflow.
 *
 *  - **Ny MCP-nyckel**: mint a grant locked to the service's knowledge, attach
 *    it, and hand off to the grant page where the endpoint URL + one-time key
 *    are shown — the manual path for Claude Code / opencode / any MCP client
 *    when no chat integration is configured.
 *
 * Publishing INTO a chat tool (Eneo/OpenWebUI) stays on /integrations — that
 * flow needs the vendor pairing this dialog can't collect.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowRight, Plus } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createApiKeyAction } from "@/app/actions/api-keys";
import { attachServiceChannelAction } from "@/app/actions/services";
import { stashBearer } from "../../../api-keys/_components/bearer-handoff";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export function AddChannelDialog({
  slug,
  serviceName,
  knowledgeCollectionIds,
  capabilities,
  variant = "button",
}: {
  slug: string;
  serviceName: string;
  /** The service's declared knowledge — the ceiling a minted key is locked to. */
  knowledgeCollectionIds: string[];
  capabilities: Capability[];
  /** "link" renders a text trigger (the "fler lägen" footer affordance). */
  variant?: "button" | "link";
}) {
  const t = useTranslations("Services.addChannel");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [keyName, setKeyName] = useState(serviceName);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setKeyName(serviceName);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // New MCP key: locked to exactly the service's knowledge, attached as a
      // channel, then handed off to the grant page (endpoint URL + one-time key).
      const grant = await createApiKeyAction({
        name: keyName.trim() || serviceName,
        surfaces: ["mcp"],
        collections: knowledgeCollectionIds,
        capabilities,
      });
      await attachServiceChannelAction(slug, { apiKeyId: grant.id, mode: "direct_mcp" });
      stashBearer(grant.id, grant.cleartext);
      router.push(`/api-keys/${grant.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  const submitDisabled = !keyName.trim() || knowledgeCollectionIds.length === 0;

  return (
    <>
      {variant === "link" ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-foreground/80 hover:text-foreground text-[12.5px] underline underline-offset-4"
        >
          {t("openButton")}
        </button>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Plus className="size-3.5" aria-hidden />
          {t("openButton")}
        </Button>
      )}

      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? t("adding") : t("createAndConnect")}
        submitting={submitting}
        submitDisabled={submitDisabled}
      >
        <div className="bg-surface-2 border-border-subtle grid gap-1 rounded-lg border p-3">
          <p className="text-[13px] font-medium">{t("newTitle")}</p>
          <p className="text-muted-foreground text-[12.5px]">{t("newDesc")}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="channel-key-name">{t("keyNameLabel")}</Label>
          <Input
            id="channel-key-name"
            required
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
          />
          {knowledgeCollectionIds.length === 0 ? (
            <p className="text-warning text-[12.5px]">{t("newNeedsKnowledge")}</p>
          ) : (
            <p className="text-muted-foreground text-[12.5px]">{t("newHandoffHint")}</p>
          )}
        </div>

        <p className="text-muted-foreground text-[12.5px]">
          {t("chatToolHint")}{" "}
          <Link
            href="/integrations"
            className="text-brand inline-flex items-center gap-0.5 font-medium underline-offset-4 hover:underline"
          >
            {t("chatToolLink")}
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </p>
      </FormDialog>
    </>
  );
}
