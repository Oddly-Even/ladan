"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronRight, ExternalLink } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";

export type QuerySignalRowView = {
  id: string;
  ts: string;
  toolKind: string;
  queryText: string;
  hitCount: number;
  topScore: string | null;
  groundedness: string | null;
  result: "ok" | "error" | "redirected";
  /** Pre-formatted retrieved sources; null for error/zero-hit/pre-feature rows. */
  retrieved: { title: string | null; sourceUrl: string; score: string | null }[] | null;
  /** The asking grant's owning service; null for standalone/unattributed rows. */
  service: ServiceRef | null;
};

export function QueriesTable({ rows }: { rows: QuerySignalRowView[] }) {
  const t = useTranslations("Insights.queries");
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <div className="border-border-subtle overflow-x-auto rounded-lg border">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-muted-foreground border-border border-b text-left text-[12px]">
            <th className="w-8 py-2" />
            <th className="px-3 py-2 font-medium">{t("colTime")}</th>
            <th className="px-3 py-2 font-medium">{t("colService")}</th>
            <th className="px-3 py-2 font-medium">{t("colTool")}</th>
            <th className="px-3 py-2 font-medium">{t("colQuery")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("colHits")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("colTopScore")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("colGroundedness")}</th>
            <th className="px-3 py-2 font-medium">{t("colResult")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const open = openId === row.id;
            const expandable = (row.retrieved?.length ?? 0) > 0;
            return (
              <Fragment key={row.id}>
                <tr
                  className={cn(
                    "border-border/60 border-b last:border-0",
                    expandable && "hover:bg-surface-2 cursor-pointer",
                  )}
                  onClick={() => expandable && setOpenId(open ? null : row.id)}
                >
                  <td className="py-2 pl-3">
                    {expandable ? (
                      <ChevronRight
                        className={cn(
                          "text-muted-foreground size-3.5 transition-transform",
                          open && "rotate-90",
                        )}
                        aria-hidden
                      />
                    ) : null}
                  </td>
                  <td className="text-muted-foreground px-3 py-2 font-mono text-[11px] whitespace-nowrap">
                    {row.ts}
                  </td>
                  <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    {row.service ? (
                      <ServiceChip service={row.service} anchor="quality" />
                    ) : (
                      <span className="text-muted-foreground text-[11px]">–</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {row.toolKind}
                    </Badge>
                  </td>
                  <td className="max-w-[360px] truncate px-3 py-2" title={row.queryText}>
                    {row.queryText}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[12px]">{row.hitCount}</td>
                  <td className="text-muted-foreground px-3 py-2 text-right font-mono text-[12px]">
                    {row.topScore ?? "–"}
                  </td>
                  <td className="text-muted-foreground px-3 py-2 text-right font-mono text-[12px]">
                    {row.groundedness ?? "–"}
                  </td>
                  <td className="px-3 py-2">
                    <Badge
                      // Only a hard error is destructive — a redirect is a
                      // routing correction, not a failure.
                      variant={row.result === "error" ? "destructive" : "secondary"}
                      className="text-[10px]"
                    >
                      {t(`result.${row.result}`)}
                    </Badge>
                  </td>
                </tr>
                {open && row.retrieved ? (
                  <tr className="border-border/60 bg-surface-2/40 border-b">
                    <td />
                    <td colSpan={8} className="px-3 py-2">
                      <p className="text-muted-foreground mb-1.5 text-[11px] font-medium tracking-wide uppercase">
                        {t("retrievedHeading", { count: row.retrieved.length })}
                      </p>
                      <ul className="grid gap-1">
                        {row.retrieved.map((s, i) => (
                          <li
                            key={`${row.id}-${i}`}
                            className="flex items-center gap-2 text-[12px]"
                          >
                            <span className="text-muted-foreground w-10 shrink-0 text-right font-mono text-[11px]">
                              {s.score ?? "–"}
                            </span>
                            <a
                              href={s.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:text-brand inline-flex min-w-0 items-center gap-1 truncate transition-colors"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <span className="truncate">{s.title ?? s.sourceUrl}</span>
                              <ExternalLink className="size-3 shrink-0" aria-hidden />
                            </a>
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
