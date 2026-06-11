import { ArrowRight } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import {
  IdentifierDocumentsTable,
  type IdentifierDocumentView,
} from "./identifier-documents-table";

/**
 * Expanded-row preview under a register row: the first documents containing
 * the identifier, with a link to the all-documents page when there are more.
 */
export async function IdentifierDocumentsPanel({
  rows,
  total,
  allDocumentsHref,
}: {
  rows: IdentifierDocumentView[];
  total: number;
  allDocumentsHref: string;
}) {
  const t = await getTranslations("Compliance");

  return (
    <div className="border-border-subtle grid gap-1 border-t px-4 py-3">
      <span className="text-muted-foreground text-[12px]">
        {t("documents.count", { count: total })}
      </span>
      {rows.length > 0 ? <IdentifierDocumentsTable rows={rows} /> : null}
      {total > rows.length ? (
        <Link
          href={allDocumentsHref}
          className="text-muted-foreground hover:text-brand inline-flex items-center gap-1 pt-1 text-[12px] transition-colors"
        >
          {t("documents.showAll", { count: total })}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}
