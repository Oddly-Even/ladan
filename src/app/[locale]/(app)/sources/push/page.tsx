import type { Metadata } from "next";
import { ArrowLeft, Webhook } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.push");
  return { title: t("metaTitle") };
}

export default async function PushSourcesPage() {
  const t = await getTranslations("Sources.push");

  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <Card>
        <EmptyState
          icon={<Webhook className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          secondaryAction={
            <Button variant="outline" nativeButton={false} render={<Link href="/sources" />}>
              <ArrowLeft className="size-4" strokeWidth={1.75} />
              {t("backToSources")}
            </Button>
          }
        />
      </Card>
    </div>
  );
}
