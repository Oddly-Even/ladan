import type { Metadata } from "next";
import { Grid3x3 } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";

import { authorize, requireCan } from "@/lib/auth/authz";
import { loadFlowData } from "@/lib/chain/flow-data";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { FlowBoard } from "./flow-board";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Pipeline");
  return { title: t("metaTitle") };
}

/**
 * Flöde — the deployment rendered along the domain pipeline in four fixed
 * lanes: Källor | Kunskapsytor | Åtkomster | Verktyg. Selecting any card dims
 * everything not connected to it (transitively, both directions), which makes
 * "why does the citizen chat answer wrong" a visible path instead of a joins
 * exercise. A lens over the plane pages, not a replacement for them.
 *
 * Also the in-app system map: open to every role read-only (the projection
 * ships names and connectivity, never bearers or config — see
 * `src/lib/chain/flow-data.ts`), with per-lane teaching hints so a new
 * operator learns the källa→yta→åtkomst→verktyg flow here.
 */
export default async function PipelinePage() {
  await requireCan("read", "Health");
  const [{ ability }, t, locale] = await Promise.all([
    authorize(),
    getTranslations("Pipeline"),
    getLocale(),
  ]);

  const data = await loadFlowData({ locale, chatToolLabel: t("chatTool") });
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
            render={<Link href="/api-keys/matrix" />}
          >
            <Grid3x3 className="size-4" strokeWidth={1.75} aria-hidden />
            {t("matrixLink")}
          </Button>
        ) : null}
      </div>
      <FlowBoard data={data} showCtas={canManageGrants} />
    </div>
  );
}
