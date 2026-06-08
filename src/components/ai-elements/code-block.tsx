"use client";

/**
 * Shared code/JSON block for the operator UI (playground tool I/O, the grants
 * MCP-config snippet, markdown fenced blocks). Highlights via shiki, lazily and
 * memoized (see src/lib/shiki.ts). Streaming-safe: it renders the raw monospace
 * text immediately and swaps in the highlighted HTML once shiki resolves, so a
 * code block that grows token-by-token never blocks rendering. `language` is the
 * fence language (e.g. "json", "sql"); unknown languages fall back to plain text.
 */
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import { getCachedCodeHtml, highlightCodeToHtml } from "@/lib/shiki";

export type CodeBlockProps = {
  code: string;
  language?: string;
  className?: string;
};

export function CodeBlock({ code, language, className }: CodeBlockProps) {
  // A sync cache read during render: an already-highlighted string paints
  // highlighted immediately (and SSR/first mount stay raw on both sides → no
  // hydration mismatch). State is only ever set from the async resolution.
  const cachedHtml = getCachedCodeHtml(code, language);
  const [resolved, setResolved] = useState<{
    code: string;
    language?: string;
    html: string;
  } | null>(null);
  const html =
    cachedHtml ??
    (resolved && resolved.code === code && resolved.language === language ? resolved.html : null);

  useEffect(() => {
    if (cachedHtml) return; // already highlighted — nothing to do
    let cancelled = false;
    highlightCodeToHtml(code, language)
      .then((h) => {
        if (!cancelled) setResolved({ code, language, html: h });
      })
      .catch(() => {
        // Highlighting is best-effort — the raw fallback stays visible.
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, cachedHtml]);

  return (
    <div
      className={cn(
        "bg-background text-foreground w-full overflow-hidden rounded-md border",
        className,
      )}
      data-language={language}
    >
      {html ? (
        <div
          className="cb-shiki max-h-60 overflow-auto font-mono text-[11px] leading-snug"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="m-0 max-h-60 overflow-auto p-2.5 font-mono text-[11px] leading-snug break-all whitespace-pre-wrap">
          {code}
        </pre>
      )}
    </div>
  );
}
