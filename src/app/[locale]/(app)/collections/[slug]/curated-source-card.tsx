import { NotebookPen } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

export async function CuratedSourceCard({ source }: { source: { id: string; name: string } }) {
  const t = await getTranslations("Collections.detail.sourceKind");
  return (
    <Card className="px-4 py-3">
      <Link
        href={`/sources/curated/${source.id}`}
        className="flex items-center justify-between gap-3"
      >
        <div className="flex min-w-0 items-center gap-2">
          <NotebookPen className="text-muted-foreground size-4 shrink-0" strokeWidth={1.75} />
          <span className="truncate text-sm font-medium">{source.name}</span>
        </div>
        <Badge variant="soft">{t("curated")}</Badge>
      </Link>
    </Card>
  );
}
