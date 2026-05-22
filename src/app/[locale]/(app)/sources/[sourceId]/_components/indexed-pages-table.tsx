import { ExternalLink } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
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
export async function IndexedPagesTable({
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
  const [t, format] = await Promise.all([getTranslations("Sources.indexedPages"), getFormatter()]);

  if (pages.length === 0) {
    return (
      <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
        {t("empty")}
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
              {t("columnTitle")}
            </TableHead>
            <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
              {t("columnUrl")}
            </TableHead>
            <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
              {t("columnFetched")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pages.map((p) => (
            <TableRow key={p.id} className="hover:bg-surface-2">
              <TableCell className="max-w-[260px] truncate px-4 font-medium tracking-[-0.005em]">
                {p.title ?? <span className="text-muted-foreground italic">{t("noTitle")}</span>}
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
                {format.dateTime(new Date(p.fetchedAt), {
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="border-border-subtle text-muted-foreground flex items-center justify-between border-t px-4 py-2 text-[11px]">
        <span>
          {t("showingRange", {
            start: format.number(start),
            end: format.number(end),
            total: format.number(total),
          })}
        </span>
      </div>
    </div>
  );
}
