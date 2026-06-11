import { ExternalLink } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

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
 * The documents whose scan matched one identifier. Server component — rows
 * are links, no client state. Shared by the register's expanded-row preview
 * and the all-documents page.
 */
export async function IdentifierDocumentsTable({ rows }: { rows: IdentifierDocumentView[] }) {
  const t = await getTranslations("Compliance");

  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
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
            <TableCell className="text-muted-foreground max-w-0 truncate text-[12px]">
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
  );
}
