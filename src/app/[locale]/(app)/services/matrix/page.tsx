import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AlertTriangle, Check, Users } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listCollections } from "@/lib/providers/collections";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Services.matrix");
  return { title: t("metaTitle") };
}

/**
 * The access matrix — kunskapsytor × tjänstekanaler in one grid, the audit
 * answer to "who can reach what". Rows are the live channel grants, labeled by
 * their owning service when one exists (the ceiling is service policy there,
 * so cells link to the service's knowledge); standalone grants keep their own
 * label and link until the endpoint generation is removed. ABAC rows carry a
 * badge: their end-users see a narrowed subset of the marked spaces.
 */
export default async function AccessMatrixPage() {
  await requireCan("manage", "ApiKey");
  const t = await getTranslations("Services.matrix");

  const [grants, collections] = await Promise.all([listApiKeys(), listCollections()]);
  const deliveries = grants.filter((g) => g.revokedAt === null);
  // Service owner per delivery row — one batched service_channel lookup.
  const serviceByGrant = await mapServicesByGrantIds(deliveries.map((d) => d.id));
  const spaces = collections
    .filter((c) => !c.externallyManaged)
    .sort((a, b) => a.name.localeCompare(b.name, "sv"));
  // Column-level confidentiality signal: a space whose embedding model fails
  // the clearance gate is flagged in its header regardless of grants.
  const clearances = await Promise.all(spaces.map((s) => collectionEmbeddingClearance(s.id)));
  const clearanceBySpace = new Map(spaces.map((s, i) => [s.id, clearances[i]!]));

  if (deliveries.length === 0 || spaces.length === 0) {
    return (
      <div className="px-6 py-6">
        <EmptyState title={t("emptyTitle")} description={t("emptyDescription")} />
      </div>
    );
  }

  return (
    <div className="grid gap-4 px-6 py-6">
      <div className="grid gap-1">
        <h1 className="text-foreground text-[16px] font-semibold tracking-[-0.01em]">
          {t("title")}
        </h1>
        <p className="text-muted-foreground max-w-[60ch] text-[12.5px]">{t("subtitle")}</p>
      </div>

      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-0 text-[12px]">
          <thead>
            <tr>
              <th className="bg-background sticky left-0 z-10 min-w-[14rem] border-b py-2 pr-3 text-left align-bottom font-medium">
                {t("deliveryColumn")}
              </th>
              {/* Rotated headers keep columns ~2.5rem wide, so dozens of spaces
                  fit before the pane needs to h-scroll. Name + slug live in the
                  tooltip since the rotated label truncates. */}
              {spaces.map((space) => {
                const clearance = clearanceBySpace.get(space.id);
                const blocked = clearance ? !clearance.ok : false;
                return (
                  <th key={space.id} className="w-10 border-b px-1 pb-2 font-medium">
                    <div className="flex h-36 flex-col items-center justify-end gap-1">
                      <Link
                        href={`/collections/${space.slug}`}
                        title={`${space.name} · ${space.slug}`}
                        className="hover:text-brand max-h-32 rotate-180 truncate underline-offset-4 [writing-mode:vertical-rl] hover:underline"
                      >
                        {space.name}
                      </Link>
                      {blocked ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <AlertTriangle
                                className="text-warning size-3 shrink-0"
                                strokeWidth={1.75}
                              />
                            }
                          />
                          <TooltipContent>{t("clearanceBlocked")}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {deliveries.map((delivery) => {
              const unrestricted = delivery.collectionIds === null;
              const hasAbac = delivery.bindings.length > 0;
              const owner = serviceByGrant.get(delivery.id);
              return (
                <tr key={delivery.id} className="group/row">
                  <th className="bg-background group-hover/row:bg-surface-1 sticky left-0 z-10 border-b py-1.5 pr-3 text-left font-normal">
                    <span className="flex items-center gap-1.5">
                      {owner ? (
                        <Link
                          href={`/services/${owner.slug}#channels`}
                          className="text-foreground hover:text-brand max-w-[12rem] truncate font-medium underline-offset-4 hover:underline"
                        >
                          {owner.name}
                        </Link>
                      ) : (
                        <span className="text-foreground max-w-[12rem] truncate font-medium">
                          {delivery.name}
                        </span>
                      )}
                      {hasAbac ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Badge variant="outline" className="h-4 gap-0.5 px-1 text-[9.5px]">
                                <Users className="size-2.5" strokeWidth={1.75} />
                                ABAC
                              </Badge>
                            }
                          />
                          <TooltipContent>{t("abacHint")}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </span>
                  </th>
                  {spaces.map((space) => {
                    const inCeiling = unrestricted || delivery.collectionIds!.includes(space.id);
                    return (
                      <td
                        key={space.id}
                        className="group-hover/row:bg-surface-1 border-b px-1 py-1.5 text-center"
                      >
                        {inCeiling ? (
                          owner ? (
                            <Link
                              href={`/services/${owner.slug}#knowledge`}
                              aria-label={t("cellReaches", {
                                delivery: delivery.name,
                                space: space.name,
                              })}
                              className={cn(
                                "inline-flex size-5 items-center justify-center rounded-full",
                                unrestricted
                                  ? "text-muted-foreground bg-surface-2"
                                  : "text-success bg-success-muted/40",
                              )}
                            >
                              <Check className="size-3" strokeWidth={2} aria-hidden />
                            </Link>
                          ) : (
                            <span
                              aria-label={t("cellReaches", {
                                delivery: delivery.name,
                                space: space.name,
                              })}
                              className={cn(
                                "inline-flex size-5 items-center justify-center rounded-full",
                                unrestricted
                                  ? "text-muted-foreground bg-surface-2"
                                  : "text-success bg-success-muted/40",
                              )}
                            >
                              <Check className="size-3" strokeWidth={2} aria-hidden />
                            </span>
                          )
                        ) : (
                          <span aria-hidden className="text-faint select-none">
                            —
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px]">
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-success-muted/40 text-success inline-flex size-4 items-center justify-center rounded-full">
            <Check className="size-2.5" strokeWidth={2} aria-hidden />
          </span>
          {t("legendExplicit")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="bg-surface-2 text-muted-foreground inline-flex size-4 items-center justify-center rounded-full">
            <Check className="size-2.5" strokeWidth={2} aria-hidden />
          </span>
          {t("legendUnrestricted")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <AlertTriangle className="text-warning size-3" strokeWidth={1.75} aria-hidden />
          {t("legendClearance")}
        </span>
      </div>
    </div>
  );
}
