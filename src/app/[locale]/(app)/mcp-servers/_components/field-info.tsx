"use client";

/**
 * A small ⓘ button that reveals a parameter's description in a popover, so the
 * config form's labels stay on one line instead of carrying a paragraph each
 * (the main cause of the form feeling crowded).
 */
import { Info } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function FieldInfo({ ariaLabel, text }: { ariaLabel: string; text?: string }) {
  if (!text) return null;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={ariaLabel}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex size-4 shrink-0 items-center justify-center rounded-sm align-middle outline-none focus-visible:ring-2"
      >
        <Info className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent side="top" className="w-72 text-[12px] leading-relaxed">
        {text}
      </PopoverContent>
    </Popover>
  );
}
