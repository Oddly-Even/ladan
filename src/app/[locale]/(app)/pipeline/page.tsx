import type { Metadata } from "next";
import { Grid3x3 } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { authorize, requireCan } from "@/lib/auth/authz";
import { loadServiceMap } from "@/lib/chain/flow-data";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { ServiceMap } from "./service-map";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Pipeline");
  return { title: t("metaTitle") };
}

/**
 * Flöde — the deployment as its knowledge services. Each service renders its
 * own chain (Inmatning → Beteende → Kanal → Destination), and a closing
 * section lists what belongs to no service at all.
 *
 * Open to every role read-only: the projection ships names and connectivity,
 * never bearers or config (see `src/lib/chain/flow-data.ts`). The per-channel
 * runtime endpoint URL is the one field gated further — to operators who can
 * manage grants.
 */
export default async function PipelinePage() {
  await requireCan("read", "Health");
  const [{ ability }, t] = await Promise.all([authorize(), getTranslations("Pipeline")]);

  const data = await loadServiceMap();
  const canManageGrants = ability.can("manage", "ApiKey");

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        {canManageGrants ? (
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link href="/services/matrix" />}
          >
            <Grid3x3 className="size-4" strokeWidth={1.75} aria-hidden />
            {t("matrixLink")}
          </Button>
        ) : null}
      </div>
      <ServiceMap data={data} showRuntimeUrl={canManageGrants} />
    </div>
  );
}
