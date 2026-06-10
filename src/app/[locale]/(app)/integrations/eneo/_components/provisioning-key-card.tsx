"use client";

import { useState, useTransition } from "react";
import { KeyRound, Link2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useFormatter, useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { CopyRow } from "@/components/ui/copy-row";
import { mintEneoProvisioningKeyAction, revokeEneoProvisioningKeyAction } from "@/app/actions/eneo";

type ProvisioningKey = {
  id: string;
  name: string;
  tokenPreview: string;
  createdAt: string;
};

/**
 * "Use Ladan as an external knowledge provider" card. Surfaces the two values an
 * Eneo operator pastes into Eneo's env (`EXTERNAL_KNOWLEDGE_PROVIDER_URL` +
 * `EXTERNAL_KNOWLEDGE_PROVIDER_API_KEY`), mints provisioning keys (cleartext
 * shown once, right after generation), and revokes them. Independent of stored
 * Eneo connections — this direction is Eneo-driven.
 */
export function ProvisioningKeyCard({
  providerUrl,
  keys,
}: {
  providerUrl: string;
  keys: ProvisioningKey[];
}) {
  const t = useTranslations("Eneo.provider");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // The just-minted cleartext — shown once, here, then never again.
  const [revealed, setRevealed] = useState<string | null>(null);

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value);
    toast.success(t("copied", { label }));
  }

  function onGenerate() {
    if (pending) return;
    startTransition(async () => {
      try {
        const key = await mintEneoProvisioningKeyAction({});
        setRevealed(key.cleartext);
        toast.success(t("generated"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("generateFailed"));
      }
    });
  }

  function onRevoke(key: ProvisioningKey) {
    if (pending) return;
    if (!confirm(t("revokeConfirm", { name: key.name }))) return;
    startTransition(async () => {
      try {
        await revokeEneoProvisioningKeyAction(key.id);
        toast.success(t("revoked"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("revokeFailed"));
      }
    });
  }

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-border bg-surface-sunken flex flex-row items-center justify-between gap-3 rounded-t-xl border-b py-4">
        <div className="grid min-w-0 gap-1 pl-2">
          <span className="flex items-center gap-2 text-[14px] font-medium tracking-[-0.005em]">
            {t("title")}
            <Badge variant="warning" className="text-[10px]">
              {tCommon("experimental")}
            </Badge>
          </span>
          <span className="text-muted-foreground text-[12px]">{t("subtitle")}</span>
          <span className="text-warning text-[12px] leading-snug">{t("experimentalNote")}</span>
        </div>
        <Button type="button" size="sm" onClick={onGenerate} disabled={pending}>
          <Plus className="size-4" />
          {t("generate")}
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 py-4">
        <CopyRow
          icon={Link2}
          label="EXTERNAL_KNOWLEDGE_PROVIDER_URL"
          value={providerUrl}
          copyAria={t("copyAria", { label: t("urlLabel") })}
          onCopy={copy}
        />
        <CopyRow
          icon={KeyRound}
          label="EXTERNAL_KNOWLEDGE_PROVIDER_API_KEY"
          value={revealed}
          copyAria={t("copyAria", { label: t("keyLabel") })}
          hint={revealed ? t("keyRevealHint") : t("keyGoneHint")}
          mask="••••••••••••••••••••••••"
          onCopy={copy}
        />
        <p className="text-muted-foreground text-[12px] leading-snug">{t("instructions")}</p>

        <div className="grid gap-2">
          <div className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
            {t("activeKeysTitle")}
          </div>
          {keys.length === 0 ? (
            <p className="text-muted-foreground text-[12px]">{t("noKeys")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {keys.map((k) => (
                <div
                  key={k.id}
                  className="border-border flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[13px]"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-medium">{k.name}</span>
                    <span className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
                      <span>{t("keyPreview", { preview: k.tokenPreview })}</span>
                      <span aria-hidden>·</span>
                      <span>
                        {format.dateTime(new Date(k.createdAt), {
                          dateStyle: "medium",
                        })}
                      </span>
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("revoke")}
                    title={t("revoke")}
                    onClick={() => onRevoke(k)}
                    disabled={pending}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
