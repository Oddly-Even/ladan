"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";

const STORAGE_PREFIX = "mcp-bearer:";

/**
 * One-shot bearer reveal. After `NewMcpServerDialog` creates the server it
 * writes the cleartext into `sessionStorage[mcp-bearer:{slug}]` and redirects
 * here. This component reads + holds the value in React state, then clears
 * the storage key immediately so a refresh or a second tab won't surface it
 * again. The banner stays visible until the operator clicks "I've saved it"
 * or copies the value.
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
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const key = STORAGE_PREFIX + slug;
    const value = window.sessionStorage.getItem(key);
    if (value) {
      setToken(value);
      window.sessionStorage.removeItem(key);
    }
  }, [slug]);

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
        onClick={() => setToken(null)}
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
          <Button size="sm" onClick={() => setToken(null)}>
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
