import { ExternalLink, X } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PiiKind } from "@/lib/pii/kinds";

export type IdentifierDocumentView = {
  id: string;
  title: string | null;
  uri: string | null;
  /** `source_document.kind` (web_page / e_service / file / push / …). */
  docKind: string;
  collectionName: string;
  updatedAt: string;
  /** Best in-app surface for the document: crawl source, push source, or collection. */
  detailHref: string;
};

/**
 * Drill-down panel: the documents whose scan matched one identifier. Server
 * component — rows are links, no client state.
 */
export async function IdentifierDocumentsCard({
  kind,
  value,
  total,
  rows,
  clearHref,
  pagination,
}: {
  kind: PiiKind;
  value: string;
  total: number;
  rows: IdentifierDocumentView[];
  clearHref: string;
  pagination: {
    currentPage: number;
    pageCount: number;
    hrefFor: (page: number) => string;
    labels: { previous: string; next: string; page: (page: number) => string };
  };
}) {
  const t = await getTranslations("Compliance");

  return (
    <Card className="grid gap-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary" className="text-[10px]">
          {t(`kinds.${kind}`)}
        </Badge>
        <span className="font-mono text-[13px] font-medium">{value}</span>
        <span className="text-muted-foreground text-[12px]">
          {t("documents.count", { count: total })}
        </span>
        <Link
          href={clearHref}
          aria-label={t("documents.clear")}
          className="text-muted-foreground hover:text-foreground ml-auto inline-flex items-center gap-1 text-[12px] transition-colors"
        >
          {t("documents.clear")}
          <X className="size-3.5" aria-hidden />
        </Link>
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[40%]">{t("documents.columnTitle")}</TableHead>
            <TableHead>{t("documents.columnCollection")}</TableHead>
            <TableHead className="w-32">{t("documents.columnKind")}</TableHead>
            <TableHead className="w-32 text-right">{t("documents.columnUpdated")}</TableHead>
            <TableHead className="w-12" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((doc) => (
            <TableRow key={doc.id} className="hover:bg-surface-2">
              <TableCell className="max-w-0 truncate">
                <Link
                  href={doc.detailHref}
                  className="hover:text-brand font-medium transition-colors"
                  title={doc.title ?? undefined}
                >
                  {doc.title ?? (
                    <span className="text-muted-foreground italic">{t("documents.noTitle")}</span>
                  )}
                </Link>
              </TableCell>
              <TableCell className="text-muted-foreground text-[12px]">
                {doc.collectionName}
              </TableCell>
              <TableCell>
                <Badge variant="secondary" className="text-[10px]">
                  {t(`docKinds.${doc.docKind}`)}
                </Badge>
              </TableCell>
              <TableCell className="text-muted-foreground text-right font-mono text-[11px]">
                {doc.updatedAt}
              </TableCell>
              <TableCell className="text-right">
                {doc.uri ? (
                  <a
                    href={doc.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("documents.open")}
                    className="text-muted-foreground hover:text-brand inline-flex transition-colors"
                  >
                    <ExternalLink className="size-3.5" aria-hidden />
                  </a>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {pagination.pageCount > 1 ? (
        <nav
          aria-label={t("documents.paginationLabel")}
          className="flex items-center justify-end gap-1 text-[12px]"
        >
          <PagerLink
            href={pagination.hrefFor(pagination.currentPage - 1)}
            disabled={pagination.currentPage <= 1}
          >
            {pagination.labels.previous}
          </PagerLink>
          <span className="text-muted-foreground px-2 tabular-nums">
            {pagination.labels.page(pagination.currentPage)} / {pagination.pageCount}
          </span>
          <PagerLink
            href={pagination.hrefFor(pagination.currentPage + 1)}
            disabled={pagination.currentPage >= pagination.pageCount}
          >
            {pagination.labels.next}
          </PagerLink>
        </nav>
      ) : null}
    </Card>
  );
}

function PagerLink({
  href,
  disabled,
  children,
}: {
  href: string;
  disabled: boolean;
  children: React.ReactNode;
}) {
  if (disabled) {
    return <span className="text-muted-foreground/60 px-2 py-1">{children}</span>;
  }
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground px-2 py-1 transition-colors"
    >
      {children}
    </Link>
  );
}
