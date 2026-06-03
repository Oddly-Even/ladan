"use client";

import { useTranslations } from "next-intl";
import { Pencil, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

/**
 * "Tool discovery" panel: on/off badge + the always-visible (pinned) tool chips.
 * Shared by the gateway config panel (editable, via `onEdit`) and the management
 * detail page (read-only — discovery comes from the template, not the row).
 * `help` is caller-supplied so each surface can describe discovery in its own
 * terms (gateway members vs. the management registry).
 */
export function DiscoveryPanel({
  enabled,
  pinned,
  help,
  mode,
  onEdit,
}: {
  enabled: boolean;
  pinned: string[];
  help: string;
  /** Exposure mode when enabled — `"code"` shows a Code badge instead of On. */
  mode?: "discovery" | "code";
  onEdit?: () => void;
}) {
  const t = useTranslations("McpServers.unified");
  const tCommon = useTranslations("Common");
  return (
    <div className="border-border bg-card grid gap-2 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <Search className="text-muted-foreground size-4" />
        <span className="text-sm font-medium">{t("discoveryPanelTitle")}</span>
        <Badge variant={enabled ? "default" : "soft"} className="text-[10px]">
          {!enabled
            ? t("discoveryOff")
            : mode === "code"
              ? t("exposureCodeBadge")
              : t("discoveryOn")}
        </Badge>
        {onEdit ? (
          <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onEdit}>
            <Pencil className="size-3.5" />
            {tCommon("edit")}
          </Button>
        ) : null}
      </div>
      <p className="text-muted-foreground text-[11px] leading-relaxed">{help}</p>
      {enabled && pinned.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-muted-foreground mr-1 text-[11px]">{t("pinnedLabel")}:</span>
          {pinned.map((p) => (
            <Badge key={p} variant="soft" className="font-mono text-[10px] font-normal">
              {p}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}
