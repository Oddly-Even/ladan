import { getFormatter, getTranslations } from "next-intl/server";
import { Eye, KeyRound } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CostAmounts } from "@/components/cost-amounts";
import type { accessCostData, AccessAmount } from "@/lib/usage/summary";
import { surfaceLabel } from "@/lib/usage/access-labels";

/**
 * "Cost by access (rolling 30 days)" on /costs: which credential spent the
 * budget. Grant-attributed serving cost (`api_key.id` — MCP wire +
 * completion-endpoint chat) gets one row each; everything else (indexing,
 * evaluations, internal jobs — `apiKeyId IS NULL`) folds into a synthetic
 * "Intern · drift" row so the section sums to the deployment total. `ANDEL` is
 * the row's share of its primary currency's rolling-30 total. Always rolling-30
 * regardless of the page's reporting period. Data comes from `accessCostData`,
 * shared with the CSV export.
 */
export async function GrantSection({ data }: { data: Awaited<ReturnType<typeof accessCostData>> }) {
  const [t, format] = await Promise.all([getTranslations("Costs"), getFormatter()]);

  type Row = {
    key: string;
    href: string | null;
    credential: string;
    surface: string;
    amounts: AccessAmount[];
  };

  const rows: Row[] = data.grants.map((g) => {
    const surf = surfaceLabel(g.surfaces);
    const name = g.name ?? t("grantDeleted");
    // ÅTKOMSTBEVIS = the integration/connection bucket; YTA = surface · grant.
    return {
      key: g.apiKeyId,
      href: g.name ? `/api-keys/${g.apiKeyId}` : null,
      credential: g.groupLabel ?? name,
      surface: g.groupLabel ? [surf, name].filter(Boolean).join(" · ") : (surf ?? "—"),
      amounts: g.amounts,
    };
  });
  if (data.internal.length > 0) {
    rows.push({
      key: "__internal__",
      href: null,
      credential: t("internalRow.title"),
      surface: t("internalRow.surface"),
      amounts: data.internal,
    });
  }

  const Header = (
    <div className="text-muted-foreground flex h-14 items-center justify-between gap-2 border-b px-4 text-[11px] tracking-wide uppercase">
      <span className="flex items-center gap-1.5">
        <KeyRound className="size-3.5" strokeWidth={1.5} />
        {t("grantHeading")}
      </span>
      <span className="normal-case">{t("rollingTag")}</span>
    </div>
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
            return (
              <TableRow key={r.key}>
                <TableCell className="py-3.5 pl-4">
                  <span className="flex items-center gap-2 text-[13px] font-medium">
                    {r.href ? (
                      <Link
                        href={r.href}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                        aria-label={t("grantLinkAria", { name: r.credential })}
                      >
                        <Eye className="size-4" strokeWidth={1.5} />
                      </Link>
                    ) : (
                      <Eye className="text-muted-foreground size-4" strokeWidth={1.5} aria-hidden />
                    )}
                    {r.credential}
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground py-3.5 text-[12.5px]">
                  {r.surface}
                </TableCell>
                <TableCell className="py-3.5 text-right font-mono text-[12.5px] tabular-nums">
                  <CostAmounts amounts={r.amounts} formatter={format} align="end" />
                </TableCell>
                <TableCell className="py-3.5 pr-4">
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
