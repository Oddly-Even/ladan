import type { Metadata } from "next";
import { NotebookPen } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authzFromSession } from "@/lib/auth/authz";
import { listCuratedSourcesCommand } from "@/lib/commands/curated";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.curated");
  return { title: t("metaTitle") };
}

export default async function CuratedSourcesPage() {
  const t = await getTranslations("Sources.curated");
  const sources = await listCuratedSourcesCommand(await authzFromSession());

  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      {sources.length === 0 ? (
        <EmptyState
          icon={<NotebookPen className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <div className="grid gap-2">
          {sources.map((s) => (
            <Card key={s.id} className="px-4 py-3">
              <Link
                href={`/sources/curated/${s.id}`}
                className="flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{s.name}</div>
                  <div className="text-muted-foreground truncate text-[11px]">
                    {s.collectionName}
                  </div>
                </div>
                <Badge variant="soft">{t("docCount", { count: s.documentCount })}</Badge>
              </Link>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
