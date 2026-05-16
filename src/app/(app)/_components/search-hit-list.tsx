/**
 * Presentational list of `search_knowledge` hits. Used inside the operator
 * playground dialog's "Hits (debug)" tab; future surfaces (Collection-scoped
 * playground, audit-log replay) reuse without modification.
 *
 * Renders each hit as a self-contained card with:
 *   - monospace score badge on the left
 *   - title (falls back to the source_url's hostname)
 *   - per-hit locator badges (pageRange / section) — only when set
 *   - full chunk text in `whitespace-pre-wrap`
 *   - the source_url as a small monospaced link
 */
import type { SearchHit } from "@/lib/mcp/search-service";
import { Badge } from "@/components/ui/badge";

export function SearchHitList({
  hits,
  emptyLabel = "No matches.",
}: {
  hits: SearchHit[];
  emptyLabel?: string;
}) {
  if (hits.length === 0) {
    return (
      <p className="text-muted-foreground py-6 text-center text-sm" role="status">
        {emptyLabel}
      </p>
    );
  }

  return (
    <ul className="grid min-w-0 gap-3">
      {hits.map((hit, idx) => (
        <li
          key={`${hit.source_url}-${idx}`}
          className="border-border bg-surface-1 grid min-w-0 gap-2 overflow-hidden rounded-md border p-3"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge variant="soft" className="font-mono">
              {hit.score.toFixed(3)}
            </Badge>
            <span className="min-w-0 truncate text-sm font-medium">
              {hit.title ?? hostnameOf(hit.source_url)}
            </span>
            {hit.pageRange ? (
              <Badge variant="outline" className="font-mono text-[10px]">
                page {hit.pageRange}
              </Badge>
            ) : null}
            {hit.section ? (
              <Badge variant="outline" className="font-mono text-[10px]">
                {hit.section}
              </Badge>
            ) : null}
          </div>
          {/*
            `[overflow-wrap:anywhere]` is stronger than Tailwind's
            `break-words` — it lets the browser break inside long URLs
            (e.g. markdown image links) that have no whitespace break
            opportunity, so a single long line can't push the card wider
            than the dialog. The `whitespace-pre-wrap` still preserves
            newlines and runs of spaces in the chunk text.
          */}
          <p className="text-foreground/90 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
            {hit.text}
          </p>
          <a
            href={hit.source_url}
            target="_blank"
            rel="noreferrer"
            title={hit.source_url}
            className="text-muted-foreground hover:text-foreground min-w-0 truncate font-mono text-[11px] underline-offset-2 transition-colors hover:underline"
          >
            {hit.source_url}
          </a>
        </li>
      ))}
    </ul>
  );
}

function hostnameOf(url: string): string {
  try {
    return new URL(url, "http://placeholder.local").hostname;
  } catch {
    return url;
  }
}
