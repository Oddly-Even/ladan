"use client";

import { useState, useTransition } from "react";
import { Copy, KeyRound, Link2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useFormatter, useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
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
          <span className="text-[14px] font-medium tracking-[-0.005em]">{t("title")}</span>
          <span className="text-muted-foreground text-[12px]">{t("subtitle")}</span>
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

type IconComponent = React.ComponentType<{ className?: string; strokeWidth?: number }>;

function CopyRow({
  icon: Icon,
  label,
  value,
  copyAria,
  hint,
  onCopy,
}: {
  icon: IconComponent;
  label: string;
  value: string | null;
  copyAria: string;
  hint?: string;
  onCopy: (value: string, label: string) => void;
}) {
  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-wide uppercase">
        <Icon aria-hidden className="size-4" strokeWidth={1.75} />
        {label}
      </span>
      <InputGroup className="bg-muted/50">
        <InputGroupInput
          readOnly
          value={value ?? "••••••••••••••••••••••••"}
          title={value ?? undefined}
          className="font-mono text-[12px]"
        />
        {value !== null ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              onClick={() => onCopy(value, label)}
              aria-label={copyAria}
            >
              <Copy />
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {hint ? <p className="text-muted-foreground text-[12px]">{hint}</p> : null}
    </div>
  );
}
