"use client";

/**
 * "Lägg till kanal" — publish the service without leaving its page. Two paths:
 *
 *  - **Befintlig åtkomst**: attach an eligible grant (active, not already a
 *    channel, ceiling within the service's knowledge). Unrestricted grants
 *    demand the explicit-approval checkbox, mirroring the command's rule.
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
import { ArrowRight } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createApiKeyAction } from "@/app/actions/api-keys";
import { attachServiceChannelAction } from "@/app/actions/services";
import { stashBearer } from "../../../api-keys/_components/bearer-handoff";

export type EligibleGrant = {
  id: string;
  name: string;
  groupLabel: string | null;
  unrestricted: boolean;
};

export function AddChannelDialog({
  slug,
  serviceName,
  knowledgeCollectionIds,
  eligibleGrants,
}: {
  slug: string;
  serviceName: string;
  /** The service's declared knowledge — the ceiling a minted key is locked to. */
  knowledgeCollectionIds: string[];
  eligibleGrants: EligibleGrant[];
}) {
  const t = useTranslations("Services.addChannel");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const canAttachExisting = eligibleGrants.length > 0;
  const [mode, setMode] = useState<"existing" | "new">(canAttachExisting ? "existing" : "new");
  const [grantId, setGrantId] = useState(eligibleGrants[0]?.id ?? "");
  const [acceptUnrestricted, setAcceptUnrestricted] = useState(false);
  const [keyName, setKeyName] = useState(serviceName);
  const [submitting, setSubmitting] = useState(false);

  const selected = eligibleGrants.find((g) => g.id === grantId);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setMode(canAttachExisting ? "existing" : "new");
      setGrantId(eligibleGrants[0]?.id ?? "");
      setAcceptUnrestricted(false);
      setKeyName(serviceName);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      if (mode === "existing") {
        await attachServiceChannelAction(slug, {
          apiKeyId: grantId,
          acceptUnrestricted: selected?.unrestricted ? acceptUnrestricted : undefined,
        });
        toast.success(t("toastAttached"));
        router.refresh();
        close();
        return;
      }
      // New MCP key: locked to exactly the service's knowledge, attached as a
      // channel, then handed off to the grant page (endpoint URL + one-time key).
      const grant = await createApiKeyAction({
        name: keyName.trim() || serviceName,
        surfaces: ["mcp"],
        collections: knowledgeCollectionIds,
      });
      await attachServiceChannelAction(slug, { apiKeyId: grant.id });
      stashBearer(grant.id, grant.cleartext);
      router.push(`/api-keys/${grant.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  const submitDisabled =
    mode === "existing"
      ? !grantId || (selected?.unrestricted === true && !acceptUnrestricted)
      : !keyName.trim() || knowledgeCollectionIds.length === 0;

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        {t("openButton")}
      </Button>

      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={
          submitting ? t("adding") : mode === "existing" ? t("attach") : t("createAndConnect")
        }
        submitting={submitting}
        submitDisabled={submitDisabled}
      >
        <RadioGroup value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
          <RadioGroupCard
            value="existing"
            disabled={!canAttachExisting}
            title={t("existingTitle")}
            description={canAttachExisting ? t("existingDesc") : t("existingEmpty")}
          />
          <RadioGroupCard value="new" title={t("newTitle")} description={t("newDesc")} />
        </RadioGroup>

        {mode === "existing" && canAttachExisting ? (
          <div className="grid gap-2">
            <Label htmlFor="channel-grant">{t("grantLabel")}</Label>
            <Select value={grantId} onValueChange={(v) => v && setGrantId(v)}>
              <SelectTrigger id="channel-grant" className="w-full min-w-0 overflow-hidden">
                <SelectValue placeholder={t("grantPlaceholder")}>
                  {(value: unknown) =>
                    eligibleGrants.find((g) => g.id === value)?.name ?? t("grantPlaceholder")
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {eligibleGrants.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                    {g.groupLabel ? ` · ${g.groupLabel}` : ""}
                    {g.unrestricted ? ` — ${t("grantUnrestrictedSuffix")}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selected?.unrestricted ? (
              <div className="border-warning/40 bg-warning/5 grid gap-2 rounded-lg border p-3">
                <p className="text-[12.5px]">{t("unrestrictedWarning")}</p>
                <div className="flex items-start gap-2">
                  <Checkbox
                    id="channel-accept-unrestricted"
                    checked={acceptUnrestricted}
                    onCheckedChange={(v) => setAcceptUnrestricted(v === true)}
                  />
                  <Label
                    htmlFor="channel-accept-unrestricted"
                    className="text-[12.5px] font-normal"
                  >
                    {t("acceptUnrestrictedLabel")}
                  </Label>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {mode === "new" ? (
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
        ) : null}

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
