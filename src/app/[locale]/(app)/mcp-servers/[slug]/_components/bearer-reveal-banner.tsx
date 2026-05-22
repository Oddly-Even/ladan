"use client";

import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Check, Copy, ShieldCheck, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

const STORAGE_PREFIX = "mcp-bearer:";

// Per-slug cache so getSnapshot is idempotent across re-renders (incl. StrictMode
// double-invoke). On the first read we pull from sessionStorage and clear it;
// subsequent reads return the cached value.
const tokenCache = new Map<string, string | null>();

function noopSubscribe() {
  return () => {};
}

function readInitialToken(slug: string): string | null {
  if (tokenCache.has(slug)) return tokenCache.get(slug) ?? null;
  const key = STORAGE_PREFIX + slug;
  const value = window.sessionStorage.getItem(key);
  tokenCache.set(slug, value);
  if (value) window.sessionStorage.removeItem(key);
  return value;
}

function getServerToken() {
  return null;
}

/**
 * One-shot bearer reveal. After `NewMcpServerDialog` creates the server it
 * writes the cleartext into `sessionStorage[mcp-bearer:{slug}]` and redirects
 * here. We read via useSyncExternalStore (SSR-safe; clears storage on first
 * client read) and let the operator dismiss via local state.
 *
 * Bearer never travels via URL or server — same-tab handoff only.
 */
export function BearerRevealBanner({ slug, endpoint }: { slug: string; endpoint: string }) {
  const t = useTranslations("McpServers.bearerBanner");
  const initialToken = useSyncExternalStore(
    noopSubscribe,
    () => readInitialToken(slug),
    getServerToken,
  );
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);

  const token = dismissed ? null : initialToken;
  if (!token) return null;

  async function copyToken() {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success(t("toastCopied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("toastCopyFailed"));
    }
  }

  return (
    <div className="bg-brand-muted ring-brand/30 relative mb-6 grid gap-3 rounded-xl px-4 py-3 ring-1">
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="text-muted-foreground hover:text-foreground absolute top-2 right-2 transition-colors"
        aria-label={t("dismissAriaLabel")}
      >
        <X className="size-4" strokeWidth={1.75} />
      </button>
      <div className="flex items-start gap-2">
        <ShieldCheck className="text-brand mt-0.5 size-4" strokeWidth={1.75} aria-hidden />
        <div className="grid gap-0.5">
          <div className="text-foreground text-[13px] font-medium tracking-[-0.005em]">
            {t("title")}
          </div>
          <div className="text-muted-foreground text-[12px]">{t("subtitle")}</div>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
        <code className="border-border-subtle bg-surface-1 text-foreground overflow-x-auto rounded-md border px-2 py-1.5 font-mono text-[11px]">
          {token}
        </code>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={copyToken}>
            {copied ? (
              <>
                <Check className="size-3" /> {t("copied")}
              </>
            ) : (
              <>
                <Copy className="size-3" /> {t("copy")}
              </>
            )}
          </Button>
          <Button size="sm" onClick={() => setDismissed(true)}>
            {t("saved")}
          </Button>
        </div>
      </div>
      <div className="text-muted-foreground text-[11px]">
        {t("endpoint")} <code className="font-mono">{endpoint}</code>
      </div>
    </div>
  );
}
