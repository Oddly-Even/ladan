"use client";

import * as React from "react";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";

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
    <div className={cn("grid gap-0.5", className)}>
      <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
        {Icon ? <Icon aria-hidden className="size-4" strokeWidth={1.75} /> : null}
        {label}
      </span>
      <InputGroup className="bg-background">
        <InputGroupInput
          readOnly
          value={value ?? mask}
          title={value ?? undefined}
          className="font-mono text-[13px]"
        />
        {value !== null ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton size="icon-xs" onClick={handleCopy} aria-label={copyAria}>
              {copied ? <Check /> : <Copy />}
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {hint ? <p className="text-muted-foreground text-[12px]">{hint}</p> : null}
    </div>
  );
}
