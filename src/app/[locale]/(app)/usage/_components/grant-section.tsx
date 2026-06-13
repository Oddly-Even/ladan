import { getFormatter, getTranslations } from "next-intl/server";
import { inArray } from "drizzle-orm";
import { KeyRound } from "lucide-react";

import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { db } from "@/lib/db/client";
import { apiKey } from "@/lib/db/schema";
import { formatCost } from "@/lib/format";
import { grantUsageCostSummary } from "@/lib/usage/summary";
import type { CostPeriod } from "@/lib/usage/period";

/**
 * "Serving cost by grant" on /costs: which integration (`api_key`) spent the
 * serving budget over the selected reporting period. Read-only — the actionable
 * lever is the grant's own model/cap config on /api-keys. Only rows carrying an
 * `apiKeyId` (MCP wire + completion-endpoint chat) appear; internal/indexing
 * cost does not.
 */
export async function GrantSection({ period }: { period: CostPeriod }) {
  const [t, format, summary] = await Promise.all([
    getTranslations("Costs"),
    getFormatter(),
    grantUsageCostSummary(period),
  ]);

  if (summary.buckets.length === 0) {
    return (
      <Card className="overflow-hidden">
        <div className="text-muted-foreground flex items-center gap-1.5 border-b px-4 py-2 text-[11px] tracking-wide uppercase">
          <KeyRound className="size-3.5" strokeWidth={1.5} />
          {t("grantHeading")}
        </div>
        <p className="text-muted-foreground px-4 py-6 text-sm">{t("grantEmpty")}</p>
      </Card>
    );
  }

  const ids = [...new Set(summary.buckets.map((b) => b.apiKeyId))];
  const rows = await db
    .select({ id: apiKey.id, name: apiKey.name, groupLabel: apiKey.groupLabel })
    .from(apiKey)
    .where(inArray(apiKey.id, ids));
  const labelFor = new Map(rows.map((r) => [r.id, { name: r.name, groupLabel: r.groupLabel }]));

  return (
    <Card className="overflow-hidden">
      <div className="text-muted-foreground flex items-center gap-1.5 border-b px-4 py-2 text-[11px] tracking-wide uppercase">
        <KeyRound className="size-3.5" strokeWidth={1.5} />
        {t("grantHeading")}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">{t("colGrant")}</TableHead>
            <TableHead className="text-right">{t("colCalls")}</TableHead>
            <TableHead className="pr-4 text-right">{t("colSpendPeriod")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {summary.buckets.map((b) => {
            const label = labelFor.get(b.apiKeyId);
            return (
              <TableRow key={`${b.apiKeyId}:${b.currency}`}>
                <TableCell className="py-2 pl-4 text-[13px]">
                  {label?.name ?? t("grantDeleted")}
                  {label?.groupLabel ? (
                    <span className="text-muted-foreground"> · {label.groupLabel}</span>
                  ) : null}
                </TableCell>
                <TableCell className="text-muted-foreground py-2 text-right text-[12px] tabular-nums">
                  {format.number(b.calls)}
                </TableCell>
                <TableCell className="py-2 pr-4 text-right font-mono text-[12px] tabular-nums">
                  {formatCost(b.costTotal, b.currency, format)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </Card>
  );
}
