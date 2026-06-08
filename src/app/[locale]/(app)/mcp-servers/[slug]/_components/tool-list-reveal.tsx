"use client";

import { Children, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

// Long tool surfaces (code mode, large templates) flood the page, so we render the
// `pinned` cards (meta-tools + pinned tools — what's actually live on the wire)
// always, but slice the ordinary `collapsible` cards to `limit` behind a toggle.
export function ToolListReveal({
  pinned,
  collapsible,
  limit = 5,
}: {
  pinned?: React.ReactNode;
  collapsible?: React.ReactNode;
  limit?: number;
}) {
  const t = useTranslations("McpServers.detail");
  const [expanded, setExpanded] = useState(false);
  const items = Children.toArray(collapsible);
  const hidden = items.length - limit;
  const shown = expanded ? items : items.slice(0, limit);

  return (
    <div className="grid gap-2">
      {pinned}
      {shown}
      {hidden > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="text-muted-foreground hover:text-foreground border-border-subtle flex items-center justify-center gap-1.5 rounded-md border border-dashed px-3 py-2 text-[12px] transition-colors"
        >
          {expanded ? t("collapseTools") : t("revealMoreTools", { count: hidden })}
          <ChevronDown className={cn("size-4 transition-transform", expanded && "rotate-180")} />
        </button>
      ) : null}
    </div>
  );
}
