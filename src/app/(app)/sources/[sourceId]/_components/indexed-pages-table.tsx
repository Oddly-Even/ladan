import { ExternalLink } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PageRow } from "@/lib/providers/types";

/**
 * Server-rendered table of pages indexed for the source. Pagination is
 * simple: the page route accepts `?page=N` and we render a Load-more link.
 * The detail view is read-only — clicking a row opens the URL in a new
 * tab. Drill-down into chunks/embeddings is Phase 2.
 */
export function IndexedPagesTable({
  pages,
  total,
  page,
  pageSize,
}: {
  pages: PageRow[];
  total: number;
  page: number;
  pageSize: number;
}) {
  if (pages.length === 0) {
    return (
      <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
        No pages indexed yet. Trigger a run to start ingesting.
      </div>
    );
  }

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);

  return (
    <div className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
              Title
            </TableHead>
            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
              URL
            </TableHead>
            <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
              Fetched
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pages.map((p) => (
            <TableRow key={p.id} className="hover:bg-surface-2">
              <TableCell className="max-w-[260px] truncate px-4 font-medium tracking-[-0.005em]">
                {p.title ?? <span className="text-muted-foreground italic">(no title)</span>}
              </TableCell>
              <TableCell className="max-w-[420px]">
                <a
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground hover:text-brand inline-flex max-w-full items-center gap-1 truncate font-mono text-[12px] transition-colors"
                  title={p.url}
                >
                  <span className="truncate">{p.url}</span>
                  <ExternalLink className="size-3 shrink-0" aria-hidden />
                </a>
              </TableCell>
              <TableCell className="text-muted-foreground pr-4 text-right font-mono text-[11px]">
                {formatTimestamp(p.fetchedAt)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="border-border-subtle text-muted-foreground flex items-center justify-between border-t px-4 py-2 text-[11px]">
        <span>
          Showing {start}-{end} of {total}
        </span>
      </div>
    </div>
  );
}

function formatTimestamp(date: Date): string {
  return new Date(date).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
