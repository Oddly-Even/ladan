"use client";

/**
 * The service's end-user access policy — the ABAC bindings on its SSO channels.
 *
 * These bindings are the one part of a service-owned grant that deliberately
 * stays editable (`setApiKeyAccessMappingCommand` skips the ownership guard):
 * mapping verified end-user claims onto a ceiling the service already declared
 * is access administration, not service policy. Until now the command had no
 * operator surface at all — the grant page it lived on is gone — so the only
 * ways to reach it were the management MCP and a server action nothing called.
 *
 * A binding maps a role or group claim to a collection TAG key, and the union of
 * the matching tags is intersected with the channel's ceiling. Bindings only
 * narrow; they can never widen past what the service declared.
 */
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Plus, Trash2, Users } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState } from "@/components/ui/empty-state";
import { setApiKeyAccessMappingAction } from "@/app/actions/api-keys";

export type AccessBinding = { claimType: "role" | "group"; claimValue: string; tagKey: string };

export function ServiceAccessPolicy({
  apiKeyId,
  channelLabel,
  bindings: initial,
  unmappedUserAccess: initialUnmapped,
  tagKeyOptions,
  disabled = false,
}: {
  apiKeyId: string;
  channelLabel: string;
  bindings: AccessBinding[];
  unmappedUserAccess: "none" | "ceiling";
  /** Collection tag keys — the only valid binding targets. */
  tagKeyOptions: { key: string; label: string }[];
  disabled?: boolean;
}) {
  const t = useTranslations("Services.accessPolicy");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [bindings, setBindings] = useState<AccessBinding[]>(initial);
  const [unmapped, setUnmapped] = useState(initialUnmapped);

  function persist(nextBindings: AccessBinding[], nextUnmapped: "none" | "ceiling") {
    startTransition(async () => {
      try {
        await setApiKeyAccessMappingAction(apiKeyId, {
          bindings: nextBindings.filter((b) => b.claimValue.trim() !== "" && b.tagKey !== ""),
          unmappedUserAccess: nextUnmapped,
        });
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  function update(index: number, patch: Partial<AccessBinding>) {
    const next = bindings.map((b, i) => (i === index ? { ...b, ...patch } : b));
    setBindings(next);
    // A half-typed claim value is not a binding yet; persist only complete rows.
    if (patch.claimValue === undefined) persist(next, unmapped);
  }

  return (
    <Card padding="none" className="grid">
      <div className="border-border-subtle grid gap-0.5 border-b px-5 py-3.5">
        <span className="flex items-center gap-2 text-[13px] font-medium">
          <Users className="text-muted-foreground size-3.5" strokeWidth={1.75} aria-hidden />
          {t("title", { channel: channelLabel })}
        </span>
        <p className="text-muted-foreground text-[11.5px] leading-relaxed">{t("lede")}</p>
      </div>

      {bindings.length === 0 ? (
        <div className="px-5 py-4">
          <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
        </div>
      ) : (
        <ul className="divide-border-subtle grid divide-y">
          {bindings.map((binding, index) => (
            <li key={index} className="grid gap-2 px-5 py-3 sm:grid-cols-[120px_1fr_1fr_auto]">
              <Select
                value={binding.claimType}
                onValueChange={(value) => update(index, { claimType: value as "role" | "group" })}
                disabled={disabled || pending}
              >
                <SelectTrigger>
                  <SelectValue>{(v) => t(`claimType.${v as "role" | "group"}`)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="role">{t("claimType.role")}</SelectItem>
                  <SelectItem value="group">{t("claimType.group")}</SelectItem>
                </SelectContent>
              </Select>
              <Input
                value={binding.claimValue}
                placeholder={t("claimValuePlaceholder")}
                onChange={(e) => update(index, { claimValue: e.target.value })}
                onBlur={() => persist(bindings, unmapped)}
                disabled={disabled || pending}
                aria-label={t("claimValueLabel")}
              />
              <Select
                value={binding.tagKey}
                onValueChange={(value) => update(index, { tagKey: value ?? "" })}
                disabled={disabled || pending}
              >
                <SelectTrigger>
                  <SelectValue>
                    {(v) => {
                      const key = typeof v === "string" ? v : "";
                      if (key === "") return t("pickTag");
                      return tagKeyOptions.find((o) => o.key === key)?.label ?? key;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {tagKeyOptions.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("remove")}
                disabled={disabled || pending}
                onClick={() => {
                  const next = bindings.filter((_, i) => i !== index);
                  setBindings(next);
                  persist(next, unmapped);
                }}
              >
                <Trash2 className="size-3.5" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="border-border-subtle flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || pending || tagKeyOptions.length === 0}
          onClick={() =>
            setBindings([
              ...bindings,
              { claimType: "role", claimValue: "", tagKey: tagKeyOptions[0]?.key ?? "" },
            ])
          }
        >
          <Plus className="size-3.5" aria-hidden />
          {t("add")}
        </Button>
        <div className="flex items-center gap-2">
          <Label className="text-muted-foreground text-[11.5px]">{t("unmappedLabel")}</Label>
          <Select
            value={unmapped}
            onValueChange={(value) => {
              const next = value as "none" | "ceiling";
              setUnmapped(next);
              persist(bindings, next);
            }}
            disabled={disabled || pending}
          >
            <SelectTrigger className="w-[200px]">
              <SelectValue>{(v) => t(`unmapped.${v as "none" | "ceiling"}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("unmapped.none")}</SelectItem>
              <SelectItem value="ceiling">{t("unmapped.ceiling")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {tagKeyOptions.length === 0 ? (
        <p className="text-muted-foreground bg-surface-2/50 border-border-subtle border-t px-5 py-2.5 text-[11.5px] leading-relaxed">
          {t("noTags")}
        </p>
      ) : null}
    </Card>
  );
}
