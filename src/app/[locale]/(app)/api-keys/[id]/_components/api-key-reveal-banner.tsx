"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Copy, Check, X } from "lucide-react";

import { Button } from "@/components/ui/button";

const STORAGE_PREFIX = "api-key-bearer:";

function emptySubscribe() {
  return () => {};
}

/**
 * Shows the freshly-minted cleartext exactly once after create / rotate.
 * Reads from sessionStorage on first mount, then immediately removes the
 * entry so revisiting the page won't re-show the banner. The cleartext
 * lives only in component state until the operator dismisses or navigates.
 */
export function ApiKeyRevealBanner({ apiKeyId }: { apiKeyId: string }) {
  const t = useTranslations("ApiKeys.reveal");
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);
  const storageKey = STORAGE_PREFIX + apiKeyId;
  const consumed = useRef(false);
  const cleartext = useSyncExternalStore(
    emptySubscribe,
    () => {
      if (typeof window === "undefined") return null;
      const value = window.sessionStorage.getItem(storageKey);
      if (value && !consumed.current) {
        consumed.current = true;
        window.sessionStorage.removeItem(storageKey);
      }
      return value;
    },
    () => null,
  );

  if (!cleartext || dismissed) return null;

  async function copy() {
    if (!cleartext) return;
    try {
      await navigator.clipboard.writeText(cleartext);
      setCopied(true);
      toast.success(t("copied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("copied"));
    }
  }

  function dismiss() {
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(storageKey);
    }
    setDismissed(true);
  }

  return (
    <div className="border-brand bg-brand-muted/40 mt-5 rounded-md border px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="grid gap-1">
          <span className="text-foreground text-sm font-medium tracking-[-0.005em]">
            {t("title")}
          </span>
          <span className="text-muted-foreground text-[12px]">{t("description")}</span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="text-muted-foreground hover:bg-surface-2 hover:text-foreground inline-flex size-6 items-center justify-center rounded-md transition-colors"
          aria-label={t("dismiss")}
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="bg-surface-1 border-border-subtle mt-3 flex items-center gap-2 rounded-md border px-3 py-2">
        <code className="text-foreground min-w-0 flex-1 truncate font-mono text-[12px]">
          {cleartext}
        </code>
        <Button type="button" size="sm" variant="outline" onClick={copy}>
          {copied ? (
            <>
              <Check className="size-3" /> {t("copied")}
            </>
          ) : (
            <>
              <Copy className="size-3" /> {t("copyButton")}
            </>
          )}
        </Button>
      </div>
      <div className="mt-3 flex justify-end">
        <Button type="button" size="sm" variant="ghost" onClick={dismiss}>
          {t("dismiss")}
        </Button>
      </div>
    </div>
  );
}
