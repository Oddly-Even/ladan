"use client";

import * as React from "react";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { cn } from "@/lib/utils";

type IconComponent = React.ComponentType<{ className?: string; strokeWidth?: number }>;

/**
 * Click-to-copy field: a labelled read-only value with an inline copy button.
 *
 * Self-contained by default — writes to the clipboard and flips the icon to a
 * check for ~1.5s. Pass `onCopy` to delegate the copy + feedback instead (e.g. a
 * parent that funnels several rows through one toast). A `null` value masks the
 * field and hides the copy button (e.g. a one-time secret already consumed).
 */
export function CopyRow({
  label,
  value,
  copyAria,
  icon: Icon,
  hint,
  mask = "••••••••••••",
  onCopy,
  className,
}: {
  label: string;
  value: string | null;
  copyAria: string;
  icon?: IconComponent;
  hint?: string;
  mask?: string;
  onCopy?: (value: string, label: string) => void;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    if (value == null) return;
    if (onCopy) {
      onCopy(value, label);
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable (e.g. insecure origin) */
    }
  }

  return (
    <div className={cn("grid min-w-0 gap-2", className)}>
      <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
        {Icon ? <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} /> : null}
        {label}
      </span>
      {/* min-w-0 at every grid/flex level lets the truncate span shrink instead of
          widening the ancestor dialog past its max-width (long mono URLs/keys). */}
      <div className="bg-background flex min-w-0 items-center gap-2.5 rounded-lg border py-2.5 pr-2.5 pl-3.5">
        <span
          className="text-foreground flex-1 truncate font-mono text-[13px]"
          title={value ?? undefined}
        >
          {value ?? mask}
        </span>
        {value !== null ? (
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copyAria}
            className="border-border bg-card text-muted-foreground hover:border-border-strong hover:bg-surface-2 hover:text-foreground grid size-[30px] shrink-0 place-items-center rounded-md border transition-colors"
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </button>
        ) : null}
      </div>
      {hint ? <p className="text-muted-foreground text-[12px]">{hint}</p> : null}
    </div>
  );
}
