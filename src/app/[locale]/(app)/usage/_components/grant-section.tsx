import { getFormatter, getTranslations } from "next-intl/server";
import { Blocks, CornerDownRight, Eye, KeyRound } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card, CardSectionHeader } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CostAmounts } from "@/components/cost-amounts";
import { cn } from "@/lib/utils";
import type { accessCostData, AccessAmount, AccessGrantRow } from "@/lib/usage/summary";
import { surfaceLabel } from "@/lib/usage/access-labels";

/**
 * "Cost by access (rolling 30 days)" on /costs: which credential spent the
 * budget — aggregated by SERVICE where the credentials are service channels.
 * A service with several channels gets one summed parent row (linked to the
 * service) with its channel grants as indented detail rows, so the spend of an
 * operator-facing service reads as one number. Standalone grants keep one row
 * each; everything unattributed (`apiKeyId IS NULL`: indexing, evaluations,
 * internal jobs) folds into a synthetic "Intern · drift" row so the section
 * sums to the deployment total. `ANDEL` is the row's share of its primary
 * currency's rolling-30 total. Always rolling-30 regardless of the page's
 * reporting period. Data comes from `accessCostData`, shared with the CSV
 * export.
 */
export async function GrantSection({
  data,
  serviceSlug,
}: {
  data: Awaited<ReturnType<typeof accessCostData>>;
  /** `?service=<slug>` — restrict the table to one service's channels. */
  serviceSlug?: string;
}) {
  const [t, format] = await Promise.all([getTranslations("Costs"), getFormatter()]);

  type Row = {
    key: string;
    href: string | null;
    credential: string;
    surface: string;
    amounts: AccessAmount[];
    kind: "service" | "channel" | "grant" | "internal";
  };

  const sumAmounts = (rows: AccessGrantRow[]): AccessAmount[] => {
    const byCurrency = new Map<string, number>();
    for (const r of rows) {
      for (const a of r.amounts) {
        byCurrency.set(a.currency, (byCurrency.get(a.currency) ?? 0) + a.costTotal);
      }
    }
    return [...byCurrency.entries()]
      .map(([currency, costTotal]) => ({ currency, costTotal }))
      .sort((a, b) => b.costTotal - a.costTotal);
  };

  const grants = serviceSlug
    ? data.grants.filter((g) => g.service?.slug === serviceSlug)
    : data.grants;

  // One parent row per service (summed across its channels) + channel detail
  // rows; standalone grants keep the flat treatment.
  const byService = new Map<string, { name: string; slug: string; rows: AccessGrantRow[] }>();
  const standalone: AccessGrantRow[] = [];
  for (const g of grants) {
    if (g.service) {
      const entry = byService.get(g.service.id) ?? {
        name: g.service.name,
        slug: g.service.slug,
        rows: [],
      };
      entry.rows.push(g);
      byService.set(g.service.id, entry);
    } else {
      standalone.push(g);
    }
  }

  const rows: Row[] = [];
  const serviceGroups = [...byService.values()].sort(
    (a, b) => (sumAmounts(b.rows)[0]?.costTotal ?? 0) - (sumAmounts(a.rows)[0]?.costTotal ?? 0),
  );
  for (const group of serviceGroups) {
    rows.push({
      key: `service:${group.slug}`,
      href: `/services/${group.slug}`,
      credential: group.name,
      surface: t("serviceRowSurface", { count: group.rows.length }),
      amounts: sumAmounts(group.rows),
      kind: "service",
    });
    for (const g of group.rows) {
      rows.push({
        key: g.apiKeyId,
        href: g.service ? `/services/${g.service.slug}#channels` : null,
        credential: g.service?.channelLabel ?? g.name ?? t("grantDeleted"),
        surface: surfaceLabel(g.surfaces) ?? "—",
        amounts: g.amounts,
        kind: "channel",
      });
    }
  }
  for (const g of standalone) {
    const surf = surfaceLabel(g.surfaces);
    const name = g.name ?? t("grantDeleted");
    // ÅTKOMSTBEVIS = the integration/connection bucket; YTA = surface · grant.
    // Standalone grants have no operator page of their own — the matrix is
    // the surviving overview of accesses outside services.
    rows.push({
      key: g.apiKeyId,
      href: "/services/matrix",
      credential: g.groupLabel ?? name,
      surface: g.groupLabel ? [surf, name].filter(Boolean).join(" · ") : (surf ?? "—"),
      amounts: g.amounts,
      kind: "grant",
    });
  }
  if (!serviceSlug && data.internal.length > 0) {
    rows.push({
      key: "__internal__",
      href: null,
      credential: t("internalRow.title"),
      surface: t("internalRow.surface"),
      amounts: data.internal,
      kind: "internal",
    });
  }

  const Header = (
    <CardSectionHeader icon={KeyRound} label={t("grantHeading")} meta={t("rollingTag")} />
  );

  if (rows.length === 0) {
    return (
      <Card className="gap-0 overflow-hidden p-0">
        {Header}
        <p className="text-muted-foreground px-4 py-6 text-sm">{t("grantEmpty")}</p>
      </Card>
    );
  }

  return (
    <Card className="gap-0 overflow-hidden p-0">
      {Header}
      <Table>
        <TableHeader className="[&_th]:h-12 [&_th]:align-middle">
          <TableRow>
            <TableHead className="pl-4">{t("colCredential")}</TableHead>
            <TableHead>{t("colSurface")}</TableHead>
            <TableHead className="text-right">{t("colSpend")}</TableHead>
            <TableHead className="w-[28%] pr-4">{t("colShare")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => {
            const primary = r.amounts[0]!;
            const denom = data.totalByCurrency.get(primary.currency) ?? 0;
            const share = denom > 0 ? primary.costTotal / denom : 0;
            const isChannel = r.kind === "channel";
            return (
              <TableRow key={r.key} className={cn(isChannel && "bg-surface-2/40")}>
                <TableCell className={cn("py-3.5 pl-4", isChannel && "py-2 pl-8")}>
                  <span
                    className={cn(
                      "flex items-center gap-2 text-[13px] font-medium",
                      isChannel && "text-muted-foreground text-[12.5px] font-normal",
                    )}
                  >
                    {isChannel ? (
                      <CornerDownRight
                        className="text-faint size-3.5 shrink-0"
                        strokeWidth={1.5}
                        aria-hidden
                      />
                    ) : r.kind === "service" ? (
                      <Blocks
                        className="text-brand-strong size-4 shrink-0"
                        strokeWidth={1.5}
                        aria-hidden
                      />
                    ) : null}
                    {r.href ? (
                      <Link
                        href={r.href}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                        aria-label={t("grantLinkAria", { name: r.credential })}
                      >
                        <Eye className="size-4" strokeWidth={1.5} />
                      </Link>
                    ) : r.kind !== "service" && r.kind !== "channel" ? (
                      <Eye className="text-muted-foreground size-4" strokeWidth={1.5} aria-hidden />
                    ) : null}
                    {r.credential}
                  </span>
                </TableCell>
                <TableCell
                  className={cn(
                    "text-muted-foreground py-3.5 text-[12.5px]",
                    isChannel && "py-2 text-[12px]",
                  )}
                >
                  {r.surface}
                </TableCell>
                <TableCell
                  className={cn(
                    "py-3.5 text-right font-mono text-[12.5px] tabular-nums",
                    isChannel && "text-muted-foreground py-2 text-[12px]",
                  )}
                >
                  <CostAmounts amounts={r.amounts} formatter={format} align="end" />
                </TableCell>
                <TableCell className={cn("py-3.5 pr-4", isChannel && "py-2")}>
                  {isChannel ? null : (
                    <div className="flex items-center gap-2">
                      <div className="bg-muted h-1.5 min-w-16 flex-1 overflow-hidden rounded-full">
                        <div
                          className="bg-brand h-full"
                          style={{ width: `${Math.min(100, share * 100).toFixed(1)}%` }}
                        />
                      </div>
                      <span className="text-muted-foreground shrink-0 text-[12px] tabular-nums">
                        {format.number(share, { style: "percent", maximumFractionDigits: 0 })}
                      </span>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div className="text-muted-foreground flex items-center border-t px-4 py-3.5 text-[12px]">
        {t("grantFootnote")}
      </div>
    </Card>
  );
}
