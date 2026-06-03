"use client";

import { useState } from "react";
import { Copy, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { usePlaygroundSession } from "@/app/[locale]/(app)/_components/playground-session-context";

/**
 * Shows the shared `Mcp-Session-Id` that every Test dialog on this page
 * uses. Operators regenerate from here when they want a fresh session
 * (e.g. to verify cross-session isolation); copy the id to paste into
 * MCP Inspector or a curl test.
 *
 * Plain styled <div> rather than <Card> — Card forces `flex-col` which
 * fights the inline row layout this bar wants.
 */
export function PlaygroundSessionBar() {
  const t = useTranslations("McpServers.playground.sessionBar");
  const tReset = useTranslations("McpServers.playground.resetConfirm");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const ctx = usePlaygroundSession();
  if (!ctx) return null;

  const { sessionId, regenerate } = ctx;

  function copy() {
    if (!sessionId) return;
    void navigator.clipboard.writeText(sessionId);
    toast.success(t("toastCopied"));
  }

  return (
    <div className="border-border bg-card ring-foreground/10 grid gap-2 rounded-xl border-0 px-4 py-3 ring-1">
      <div className="grid gap-0.5">
        <span className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
          {t("label")}
        </span>
        <code className="truncate font-mono text-[12px]">
          {sessionId || <span className="text-muted-foreground italic">{t("generating")}</span>}
        </code>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={copy}
          disabled={!sessionId}
          aria-label={t("copyAriaLabel")}
          className="flex-1"
        >
          <Copy className="size-3.5" />
          {t("copy")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setConfirmOpen(true)}
          aria-label={t("regenerateAriaLabel")}
          className="flex-1"
        >
          <RotateCcw className="size-3.5" />
          {t("regenerate")}
        </Button>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={tReset("title")}
        description={tReset("description")}
        confirmLabel={tReset("confirm")}
        cancelLabel={tReset("cancel")}
        onConfirm={regenerate}
      />
    </div>
  );
}
