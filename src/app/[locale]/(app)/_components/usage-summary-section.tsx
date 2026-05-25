import { Receipt } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCost } from "@/lib/format";
import type { UsageSummary } from "@/lib/usage/summary";

/**
 * Renders a per-phase + per-currency usage table for one entity
 * (collection or MCP server). One row per `(call_phase, cost_currency)`
 * pair; rows with NULL `cost_currency` represent unpriced models —
 * tokens are still counted, cost shown as `—`.
 *
 * Reads its data shape, not the entity — slotted into both the
 * collection detail page and the MCP-server detail page.
 */
export async function UsageSummarySection({ summary }: { summary: UsageSummary }) {
  const [t, format] = await Promise.all([getTranslations("Usage"), getFormatter()]);
  const total = summary.rows.reduce((acc, r) => acc + r.calls, 0);

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          {t("header", { days: summary.sinceDays })}
        </h2>
        <span className="text-muted-foreground text-[12px]">{t("calls", { count: total })}</span>
      </div>
      {summary.rows.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              size="sm"
              icon={<Receipt className="size-4" strokeWidth={1.5} />}
              title={t("emptyTitle")}
              description={t("emptyDescription")}
            />
          </CardContent>
        </Card>
      ) : (
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.phase")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.calls")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.inputTokens")}
                </TableHead>
                <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.outputTokens")}
                </TableHead>
                <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.cost")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {summary.rows.map((r) => (
                <TableRow
                  key={`${r.phase}:${r.currency ?? "none"}`}
                  className="hover:bg-transparent"
                >
                  <TableCell className="px-4 font-mono text-[12px]">{r.phase}</TableCell>
                  <TableCell className="text-right font-mono text-[12px]">
                    {r.calls.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right font-mono text-[12px]">
                    {r.inputTokens.toLocaleString()}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-right font-mono text-[12px]">
                    {r.outputTokens == null ? "—" : r.outputTokens.toLocaleString()}
                  </TableCell>
                  <TableCell className="pr-4 text-right font-mono text-[12px]">
                    {r.costTotal == null || r.currency == null ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      formatCost(Number(r.costTotal), r.currency, format)
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </section>
  );
}
