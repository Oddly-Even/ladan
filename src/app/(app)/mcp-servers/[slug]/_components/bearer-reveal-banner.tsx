"use client";

import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Check, Copy, ShieldCheck, X } from "lucide-react";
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
export function BearerRevealBanner({
  slug,
  endpoint,
}: {
  slug: string;
  endpoint: string;
}) {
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
      toast.success("Bearer copied");
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Copy failed");
    }
  }

  return (
    <div className="relative mb-6 grid gap-3 rounded-xl bg-brand-muted px-4 py-3 ring-1 ring-brand/30">
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="absolute top-2 right-2 text-muted-foreground transition-colors hover:text-foreground"
        aria-label="Dismiss"
      >
        <X className="size-4" strokeWidth={1.75} />
      </button>
      <div className="flex items-start gap-2">
        <ShieldCheck className="mt-0.5 size-4 text-brand" strokeWidth={1.75} aria-hidden />
        <div className="grid gap-0.5">
          <div className="text-[13px] font-medium tracking-[-0.005em] text-foreground">
            Server created — copy the bearer now
          </div>
          <div className="text-[12px] text-muted-foreground">
            This is the only time the cleartext token is shown. Lost it? Delete the server and
            re-create.
          </div>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-center">
        <code className="overflow-x-auto rounded-md border border-border-subtle bg-surface-1 px-2 py-1.5 font-mono text-[11px] text-foreground">
          {token}
        </code>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={copyToken}>
            {copied ? (
              <>
                <Check className="size-3" /> Copied
              </>
            ) : (
              <>
                <Copy className="size-3" /> Copy
              </>
            )}
          </Button>
          <Button size="sm" onClick={() => setDismissed(true)}>
            I&apos;ve saved it
          </Button>
        </div>
      </div>
      <div className="text-[11px] text-muted-foreground">
        Endpoint: <code className="font-mono">{endpoint}</code>
      </div>
    </div>
  );
}
