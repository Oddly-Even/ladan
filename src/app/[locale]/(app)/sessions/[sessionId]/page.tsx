import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { CostAmounts } from "@/components/cost-amounts";
import { authorize, requireCan } from "@/lib/auth/authz";
import { getSession as getAuthSession } from "@/lib/auth/session";
import { recordAudit } from "@/lib/audit/recorder";
import { loadConfig } from "@/lib/config";
import { getSession } from "@/lib/sessions/queries";
import { SessionDetail } from "../_components/session-detail";
import { ServiceChip } from "../../_components/service-refs";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sessions");
  return { title: t("detail.metaTitle") };
}

export default async function SessionDetailPage({
  params,
}: {
  params: Promise<{ sessionId: string }>;
}) {
  if (!loadConfig().SESSION_VIEWER_ENABLED) notFound();
  await requireCan("read", "AuditLog");

  const { sessionId } = await params;
  const [t, fmt, detail, { ability }] = await Promise.all([
    getTranslations("Sessions"),
    getFormatter(),
    getSession(sessionId),
    authorize(),
  ]);
  if (!detail) notFound();
  const showGrantLink = ability.can("manage", "ApiKey");

  // Audit the view (fail-open), attributed to the operator.
  const authSession = await getAuthSession();
  await recordAudit({
    action: "admin.sessions.view",
    actorKind: "operator",
    actorRef: authSession?.userId ?? null,
    targetType: "api_key",
    targetId: detail.grant?.id ?? null,
    sessionRef: sessionId,
    params: { sessionId },
    result: "ok",
  });

  return (
    <div>
      <PageHeader
        backHref="/sessions"
        backLabel={t("detail.backLabel")}
        title={t("detail.title")}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
            {detail.service ? <ServiceChip service={detail.service} anchor="quality" /> : null}
            {detail.grant ? (
              showGrantLink ? (
                <Link
                  href={`/api-keys/${detail.grant.id}`}
                  className="text-foreground hover:text-brand font-medium underline-offset-4 hover:underline"
                >
                  {detail.grant.name}
                </Link>
              ) : (
                <span className="text-muted-foreground">{detail.grant.name}</span>
              )
            ) : (
              <span className="text-muted-foreground">{t("noGrant")}</span>
            )}
            <span aria-hidden>·</span>
            <span className="text-muted-foreground">
              {fmt.dateTime(new Date(detail.firstTs), { dateStyle: "medium", timeStyle: "short" })}
            </span>
            <span aria-hidden>·</span>
            <span className="text-muted-foreground">
              {t("detail.callCount", { count: detail.calls.length })}
            </span>
            {detail.cost.length > 0 ? (
              <>
                <span aria-hidden>·</span>
                <CostAmounts amounts={detail.cost} formatter={fmt} inline />
              </>
            ) : null}
          </span>
        }
      />

      <div className="mt-5">
        <SessionDetail calls={detail.calls} />
      </div>
    </div>
  );
}
