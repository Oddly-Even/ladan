import { getFormatter, getTranslations } from "next-intl/server";
import { AlertTriangle, PiggyBank } from "lucide-react";

import { cn } from "@/lib/utils";
import { CapScopeIcon } from "@/components/model-kind-icon";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCost } from "@/lib/format";
import { CostAmounts } from "@/components/cost-amounts";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import { CAP_SCOPE_ORDER, type CapScope, type CapStatus } from "@/lib/usage/cost-caps";
import type { TotalCostSummary } from "@/lib/usage/summary";
import { CostCapEditButton } from "./cost-cap-dialog";

/**
 * "Cost (last 30 days)" section on /usage: rolling-30-day spend per scope
 * (total + the four model kinds) with cap progress, warning at >= 80% and a
 * blocked state at >= 100%. Cap editing is gated on `manage Usage`.
 */
export async function CostSection({
  caps,
  summary,
  canManage,
}: {
  caps: CapStatus[];
  summary: TotalCostSummary;
  canManage: boolean;
}) {
  const [t, format] = await Promise.all([getTranslations("Costs"), getFormatter()]);
  // Prefill for new caps: the currency with the most recorded spend.
  const prefillCurrency = summary.totalsByCurrency[0]?.currency;

  /** All of a scope's spend, one entry per currency (never summed together). */
  function scopeSpend(scope: CapScope): Array<{ currency: string; costTotal: number }> {
    if (scope === "total") return summary.totalsByCurrency;
    const byCurrency = new Map<string, number>();
    for (const b of summary.buckets) {
      if (b.modelKind !== scope) continue;
      byCurrency.set(b.currency, (byCurrency.get(b.currency) ?? 0) + b.costTotal);
    }
    return [...byCurrency.entries()]
      .map(([currency, costTotal]) => ({ currency, costTotal }))
      .sort((a, b) => b.costTotal - a.costTotal);
  }

  // One row per cap (a scope can hold one cap per currency), plus a trailing
  // row per scope for spend in currencies no cap covers — which doubles as
  // the "add a cap" affordance. Fully-capped scopes get a compact plus
  // button on their last cap row instead.
  type Row = {
    key: string;
    scope: CapScope;
    showLabel: boolean;
    cap: CapStatus | null;
    spend: Array<{ currency: string; costTotal: number }>;
    compactAddCurrency: string | null;
  };
  const rows: Row[] = CAP_SCOPE_ORDER.flatMap((scope) => {
    const scopeCaps = caps.filter((c) => c.scope === scope);
    const covered = new Set(scopeCaps.map((c) => c.currency));
    const uncovered = scopeSpend(scope).filter((s) => !covered.has(s.currency));
    const hasRestRow = scopeCaps.length === 0 || uncovered.length > 0;
    const out: Row[] = scopeCaps.map((cap, i) => ({
      key: `${scope}:${cap.currency}`,
      scope,
      showLabel: i === 0,
      cap,
      spend: [{ currency: cap.currency, costTotal: cap.spend }],
      compactAddCurrency:
        !hasRestRow && i === scopeCaps.length - 1
          ? (PRICING_CURRENCIES.find((c) => !covered.has(c)) ?? null)
          : null,
    }));
    if (hasRestRow) {
      out.push({
        key: `${scope}:rest`,
        scope,
        showLabel: scopeCaps.length === 0,
        cap: null,
        spend: uncovered,
        compactAddCurrency: null,
      });
    }
    return out;
  });

  return (
    <Card className="gap-0 overflow-hidden p-0">
      <div className="text-muted-foreground flex h-14 items-center justify-between gap-2 border-b px-4 text-[11px] tracking-wide uppercase">
        <span className="flex items-center gap-1.5">
          <PiggyBank className="size-3.5" strokeWidth={1.5} />
          {t("heading")}
        </span>
        <span className="normal-case">{t("rollingTag")}</span>
      </div>
      <Table>
        <TableHeader className="[&_th]:h-12 [&_th]:align-middle">
          <TableRow>
            <TableHead className="pl-4">{t("colScope")}</TableHead>
            <TableHead className="text-right">{t("colSpend")}</TableHead>
            <TableHead className="text-right">{t("colCap")}</TableHead>
            <TableHead className="w-[30%]">{t("colUsed")}</TableHead>
            {canManage ? <TableHead className="pr-4 text-right" /> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ key, scope, showLabel, cap, spend, compactAddCurrency }) => {
            const tone = !cap ? "ok" : cap.ratio >= 1 ? "danger" : cap.ratio >= 0.8 ? "warn" : "ok";
            return (
              <TableRow key={key}>
                <TableCell className="py-3.5 pl-4">
                  {showLabel ? (
                    <span className="flex items-center gap-2 text-[13px] font-medium">
                      <CapScopeIcon
                        scope={scope}
                        className="text-muted-foreground size-4"
                        strokeWidth={1.5}
                      />
                      {t(`scope.${scope}`)}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="py-3.5 text-right font-mono text-[12.5px] tabular-nums">
                  <CostAmounts amounts={spend} formatter={format} align="end" />
                </TableCell>
                <TableCell className="text-muted-foreground py-3.5 text-right font-mono text-[12.5px] tabular-nums">
                  {cap ? formatCost(cap.amount, cap.currency, format) : t("noCap")}
                </TableCell>
                <TableCell className="py-3.5">
                  {cap ? (
                    <div className="flex items-center gap-2">
                      <div className="bg-muted h-1.5 min-w-16 flex-1 overflow-hidden rounded-full">
                        <div
                          className={cn(
                            "h-full",
                            tone === "danger"
                              ? "bg-destructive"
                              : tone === "warn"
                                ? "bg-warning"
                                : "bg-brand",
                          )}
                          style={{ width: `${Math.min(100, cap.ratio * 100).toFixed(1)}%` }}
                        />
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-[12px] tabular-nums",
                          tone === "danger"
                            ? "text-destructive"
                            : tone === "warn"
                              ? "text-warning"
                              : "text-muted-foreground",
                        )}
                      >
                        {format.number(cap.ratio, { style: "percent", maximumFractionDigits: 0 })}
                      </span>
                      {cap.exceeded ? (
                        <Badge variant="destructive" className="shrink-0 gap-1">
                          <AlertTriangle className="size-3" strokeWidth={1.75} />
                          {t("blockedBadge")}
                        </Badge>
                      ) : null}
                    </div>
                  ) : (
                    <span className="text-muted-foreground text-[12px]">—</span>
                  )}
                </TableCell>
                {canManage ? (
                  <TableCell className="py-3.5 pr-4 text-right">
                    <span className="inline-flex items-center gap-1">
                      {compactAddCurrency ? (
                        <CostCapEditButton
                          scope={scope}
                          cap={null}
                          defaultCurrency={compactAddCurrency}
                          compact
                        />
                      ) : null}
                      <CostCapEditButton
                        scope={scope}
                        cap={
                          cap
                            ? { amount: cap.amount, currency: cap.currency, warnAt80: cap.warnAt80 }
                            : null
                        }
                        defaultCurrency={
                          cap?.currency ?? spend[0]?.currency ?? prefillCurrency ?? "SEK"
                        }
                      />
                    </span>
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {summary.unpricedCalls > 0 ? (
        <div className="text-muted-foreground flex items-center border-t px-4 py-3.5 text-[12px]">
          {t.rich("unpriced", {
            count: summary.unpricedCalls,
            b: (chunks) => <span className="text-foreground font-semibold">{chunks}</span>,
          })}
        </div>
      ) : null}
    </Card>
  );
}
